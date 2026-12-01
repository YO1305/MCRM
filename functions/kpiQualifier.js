const { FieldValue, Timestamp } = require('firebase-admin/firestore')
const {
  evaluateLeadMonth,
  KPI_RULES_VERSION,
  DEFAULT_MIN_MOMENTS,
  tashkentDay,
  isPauseText,
} = require('../shared/kpiRules.cjs')

const DEFAULT_KPI_PROMPT = `Отбор KPI считает программа, не ИИ. Смотрит всю Историю за месяц, не один удачный день.

1) Активный = любая работа в Истории за месяц.
2) KPI-лид = активный, 1–3 месяц, и:
   — 3 содержательных шага менеджера;
   — 2 разных дня;
   — 2 разных вида работы;
   — лид не заброшен (нет 10+ дней тишины после последней работы);
   — не на паузе. Сняли паузу — дни паузы не считаются, месяц ведения от даты открытия.
3) Сделка в 1-м месяце = сразу.
4) «Написала» без сути не шаг.
5) Несколько смен этапа в один день = 1 шаг. Откат этапа — не шаг.`

function isQuotaError(err) {
  return /RESOURCE_EXHAUSTED|Quota exceeded/i.test(String(err?.message || err || ''))
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function withQuotaRetry(fn, tries = 5) {
  let last
  for (let i = 0; i < tries; i += 1) {
    try {
      return await fn()
    } catch (err) {
      last = err
      if (!isQuotaError(err)) throw err
      await sleep(800 * (i + 1) + Math.floor(Math.random() * 400))
    }
  }
  throw last
}

function tashkentMonthUtcRange(month) {
  const [y, m] = String(month).split('-').map(Number)
  const start = new Date(Date.parse(`${month}-01T00:00:00+05:00`))
  const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  const end = new Date(Date.parse(`${nextMonth}-01T00:00:00+05:00`))
  return { start: Timestamp.fromDate(start), end: Timestamp.fromDate(end) }
}

function mapHistoryDoc(doc) {
  const data = doc.data() || {}
  return {
    date: tashkentDay(data.createdAt) || tashkentDay(data.date),
    type: data.type || '',
    text: data.text || '',
    createdAt: data.createdAt,
    fromStage: data.fromStage || null,
    toStage: data.toStage || null,
  }
}

async function loadClientHistory(db, clientId, month) {
  const { start, end } = tashkentMonthUtcRange(month)
  const rows = []
  let last = null
  for (let page = 0; page < 20; page += 1) {
    let query = db
      .collection('client_history')
      .where('clientId', '==', clientId)
      .where('createdAt', '>=', start)
      .where('createdAt', '<', end)
      .orderBy('createdAt', 'asc')
      .limit(200)
    if (last) query = query.startAfter(last)
    const snap = await withQuotaRetry(() => query.get())
    snap.docs.forEach((d) => rows.push(mapHistoryDoc(d)))
    if (snap.size < 200) return rows
    last = snap.docs[snap.docs.length - 1]
  }
  return rows
}

function kpiLogId(clientId, month) {
  return `kl_${clientId}_${month}`
}

async function findMonthLogs(db, clientId, month) {
  const refs = new Map()
  const named = await withQuotaRetry(() =>
    db.collection('kpi_lead_log').doc(kpiLogId(clientId, month)).get(),
  )
  if (named.exists) refs.set(named.id, named)
  try {
    const snap = await withQuotaRetry(() =>
      db
        .collection('kpi_lead_log')
        .where('clientId', '==', clientId)
        .where('month', '==', month)
        .limit(20)
        .get(),
    )
    snap.docs.forEach((doc) => refs.set(doc.id, doc))
  } catch (err) {
    if (isQuotaError(err)) throw err
  }
  return [...refs.values()]
}

async function updateClientKpi(db, client, fields) {
  const same =
    client.kpiQualified === fields.kpiQualified &&
    client.kpiQualifiedMonth === fields.kpiQualifiedMonth &&
    String(client.kpiQualificationReason || '') === String(fields.kpiQualificationReason || '') &&
    Number(client.kpiSignificantMoments) === Number(fields.kpiSignificantMoments) &&
    Number(client.kpiRulesVersion) === Number(fields.kpiRulesVersion)
  if (same && fields.kpiManualIncluded == null) return
  await withQuotaRetry(() =>
    db.collection('clients').doc(client.id).update({
      ...fields,
      kpiQualifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }),
  )
}

async function deleteMonthLog(db, clientId, month, options = {}) {
  const logs = await findMonthLogs(db, clientId, month)
  let removed = 0
  for (const existing of logs) {
    const data = existing.data() || {}
    if (!options.force && data.source === 'admin') continue
    await withQuotaRetry(() => existing.ref.delete())
    removed += 1
  }
  return removed
}

async function writeKpiLeadLog(db, client, parsed, month, source = 'journal_steps') {
  const logs = await findMonthLogs(db, client.id, month)
  const adminKeep = logs.find((l) => (l.data() || {}).source === 'admin')
  if (adminKeep && source !== 'admin') return { wrote: false, keptAdmin: true }
  const cats = parsed.categories || []
  const payload = {
    clientId: client.id,
    clientName: client.name || '',
    assignedTo: client.assignedTo || '',
    assignedToName: client.assignedToName || '',
    category: cats[0] || 'unset',
    categories: cats,
    country: client.country || null,
    month,
    significantMoments: parsed.significantMoments,
    steps: parsed.steps,
    days: parsed.days,
    kinds: parsed.kinds,
    lastStepDay: parsed.lastStepDay || '',
    silenceDays: parsed.silenceDays || 0,
    reason: parsed.reason || '',
    rulesVersion: KPI_RULES_VERSION,
    failReason: parsed.failReason || '',
    qualifiedAt: FieldValue.serverTimestamp(),
    fixedAt: FieldValue.serverTimestamp(),
    stage: client.stage || '',
    activeMonthsCount: parsed.activeMonthsCount,
    source,
  }
  const ref = db.collection('kpi_lead_log').doc(kpiLogId(client.id, month))
  await withQuotaRetry(() => ref.set(payload, { merge: true }))
  for (const extra of logs) {
    if (extra.id !== ref.id && (extra.data() || {}).source !== 'admin') {
      await withQuotaRetry(() => extra.ref.delete())
    }
  }
  return { wrote: true }
}

async function qualifyLeadForKpi(db, _groq, client, history, config, month, options = {}) {
  const minMoments = Math.max(3, Number(config.minKpiMoments) || DEFAULT_MIN_MOMENTS)
  const parsed = evaluateLeadMonth(client, history || [], month, {
    minKpiMoments: minMoments,
    historyError: Boolean(options.historyError),
    today: options.today,
  })
  const months = parsed.activeMonthsCount

  if (parsed.skipped === 'admin_exclude') {
    const removed = await deleteMonthLog(db, client.id, month, { force: true })
    await updateClientKpi(db, client, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: 0,
      kpiQualificationReason: parsed.reason,
      kpiRulesVersion: KPI_RULES_VERSION,
      kpiManualIncluded: false,
      kpiManualMonth: month,
    })
    return { qualifies: false, skipped: 'admin_exclude', activeMonthsCount: months, removed, parsed }
  }

  if (parsed.skipped === 'admin_include') {
    await updateClientKpi(db, client, {
      kpiQualified: true,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: parsed.significantMoments,
      kpiQualificationReason: parsed.reason,
      kpiRulesVersion: KPI_RULES_VERSION,
      kpiManualIncluded: true,
      kpiManualMonth: month,
    })
    await writeKpiLeadLog(db, client, parsed, month, 'admin')
    return { qualifies: true, skipped: 'admin_include', activeMonthsCount: months, parsed }
  }

  await updateClientKpi(db, client, {
    kpiQualified: Boolean(parsed.qualified),
    kpiQualifiedMonth: month,
    kpiSignificantMoments: parsed.significantMoments,
    kpiQualificationReason: parsed.reason,
    kpiRulesVersion: KPI_RULES_VERSION,
  })

  if (parsed.qualified) {
    const write = await writeKpiLeadLog(db, client, parsed, month, parsed.autoDeal ? 'deal_first_month' : 'journal_steps')
    return { qualifies: true, activeMonthsCount: months, parsed, wrote: write.wrote }
  }

  const removed = await deleteMonthLog(db, client.id, month)
  return { qualifies: false, reason: parsed.failReason, activeMonthsCount: months, parsed, removed }
}

async function monthIsLocked(db, month) {
  const snap = await db.collection('kpi_month_lock').doc(month).get()
  return Boolean(snap.exists && snap.data()?.locked)
}

async function sweepOrphanLogs(db, month, clients) {
  const byId = new Map(clients.map((c) => [c.id, c]))
  const snap = await withQuotaRetry(() =>
    db.collection('kpi_lead_log').where('month', '==', month).limit(500).get(),
  )
  let removed = 0
  for (const doc of snap.docs) {
    const data = doc.data() || {}
    if (data.source === 'admin') continue
    const client = byId.get(data.clientId)
    if (client && client.kpiQualified === true && client.kpiQualifiedMonth === month) continue
    await withQuotaRetry(() => doc.ref.delete())
    removed += 1
  }
  return removed
}

async function rebuildKpiMonth(db, month, options = {}) {
  if (await monthIsLocked(db, month) && !options.forceUnlock) {
    const err = new Error('Месяц закрыт. Повторный пересчёт только с подтверждением админа.')
    err.status = 423
    err.code = 'MONTH_LOCKED'
    throw err
  }

  const config = {
    minKpiMoments: Math.max(3, Number(options.minKpiMoments) || DEFAULT_MIN_MOMENTS),
  }
  const snap = await withQuotaRetry(() => db.collection('clients').get())
  const start = Number(options.offset) || 0
  const max = Number(options.maxClients) || 4
  const docs = snap.docs.slice(start, start + max)
  let processed = 0
  let wrote = 0
  let removed = 0
  let unchanged = 0
  let stoppedEarly = false
  const clientsAll = snap.docs.map((d) => ({ id: d.id, ...d.data() }))

  for (const docSnap of docs) {
    const client = { id: docSnap.id, ...docSnap.data() }
    let history = []
    let historyError = false
    try {
      history = await loadClientHistory(db, client.id, month)
    } catch (err) {
      if (isQuotaError(err)) {
        stoppedEarly = true
        break
      }
      historyError = true
    }
    try {
      const result = await qualifyLeadForKpi(db, null, client, history, config, month, {
        historyError,
      })
      processed += 1
      if (result.qualifies) wrote += 1
      else if (result.removed) removed += Number(result.removed) || 1
      else unchanged += 1
    } catch (err) {
      if (isQuotaError(err)) {
        stoppedEarly = true
        break
      }
      try {
        await qualifyLeadForKpi(db, null, client, [], config, month, { historyError: true })
      } catch {
        /* fail closed already attempted */
      }
      processed += 1
    }
    await sleep(450)
  }

  const remaining = Math.max(0, snap.size - start - processed)
  let swept = 0
  if (remaining === 0 && !stoppedEarly) {
    try {
      swept = await sweepOrphanLogs(db, month, clientsAll)
      removed += swept
    } catch (err) {
      if (isQuotaError(err)) stoppedEarly = true
      else console.error('KPI sweep failed', err)
    }
  }

  return {
    ok: true,
    month,
    processed,
    wrote,
    removed,
    unchanged,
    remaining,
    offset: start + processed,
    total: snap.size,
    paused: stoppedEarly,
    rulesVersion: KPI_RULES_VERSION,
  }
}

async function lockKpiMonth(db, month, uid, locked) {
  await db.collection('kpi_month_lock').doc(month).set(
    {
      month,
      locked: Boolean(locked),
      lockedAt: FieldValue.serverTimestamp(),
      lockedBy: uid || null,
    },
    { merge: true },
  )
  return { ok: true, month, locked: Boolean(locked) }
}

async function testKpiQualification(_db, _groq, client, history, config, month) {
  const minMoments = Math.max(3, Number(config.minKpiMoments) || DEFAULT_MIN_MOMENTS)
  const parsed = evaluateLeadMonth(client, history || [], month, { minKpiMoments: minMoments })
  return {
    ...parsed,
    minKpiMoments: minMoments,
    clientName: client.name,
    prompt: DEFAULT_KPI_PROMPT.split('{minKpiMoments}').join(String(minMoments)),
  }
}

module.exports = {
  DEFAULT_KPI_PROMPT,
  DEFAULT_MIN_MOMENTS,
  KPI_RULES_VERSION,
  isPauseText,
  qualifyLeadForKpi,
  testKpiQualification,
  rebuildKpiMonth,
  lockKpiMonth,
  monthIsLocked,
}
