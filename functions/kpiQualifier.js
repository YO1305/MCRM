const { randomUUID } = require('crypto')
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
    const snap = await withQuotaRetry(() => query.get(), 2)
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

const STALE_LOCK_MS = 2 * 60 * 1000
const APPLY_BATCH = 25

function msOf(value) {
  if (!value) return 0
  if (typeof value.toMillis === 'function') return value.toMillis()
  if (typeof value.toDate === 'function') return value.toDate().getTime()
  const seconds = value.seconds ?? value._seconds
  if (typeof seconds === 'number') return seconds * 1000
  const n = Date.parse(String(value))
  return Number.isFinite(n) ? n : 0
}

function isHeartbeatStale(data, now = Date.now()) {
  const beat = msOf(data?.heartbeatAt) || msOf(data?.startedAt)
  if (!beat) return true
  return now - beat > STALE_LOCK_MS
}

async function monthIsLocked(db, month) {
  const snap = await db.collection('kpi_month_lock').doc(month).get()
  return Boolean(snap.exists && snap.data()?.locked)
}

async function collectCandidateIds(db, month) {
  const ids = new Set()
  const { start, end } = tashkentMonthUtcRange(month)
  let last = null
  for (let page = 0; page < 40; page += 1) {
    let query = db
      .collection('client_history')
      .where('createdAt', '>=', start)
      .where('createdAt', '<', end)
      .orderBy('createdAt', 'asc')
      .limit(300)
    if (last) query = query.startAfter(last)
    const snap = await query.get()
    snap.docs.forEach((d) => {
      const id = String((d.data() || {}).clientId || '')
      if (id) ids.add(id)
    })
    if (snap.size < 300) break
    last = snap.docs[snap.docs.length - 1]
  }
  const logs = await db.collection('kpi_lead_log').where('month', '==', month).limit(500).get()
  logs.docs.forEach((d) => {
    const id = String((d.data() || {}).clientId || '')
    if (id) ids.add(id)
  })
  return [...ids]
}

async function claimRebuildLock(db, month, runId, uid, force) {
  const ref = db.collection('kpi_rebuild_lock').doc(month)
  const snap = await ref.get()
  const data = snap.exists ? snap.data() || {} : {}
  if (snap.exists && data.runId && data.runId !== runId && !isHeartbeatStale(data) && !force) {
    const err = new Error('Пересчёт уже идёт')
    err.status = 409
    err.code = 'REBUILD_BUSY'
    err.runId = data.runId
    throw err
  }
  await ref.set(
    {
      month,
      runId,
      startedAt: data.runId === runId ? data.startedAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
      heartbeatAt: FieldValue.serverTimestamp(),
      ownerUid: uid || null,
    },
    { merge: true },
  )
}

async function heartbeatLock(db, month, runId) {
  await db.collection('kpi_rebuild_lock').doc(month).set(
    { runId, heartbeatAt: FieldValue.serverTimestamp() },
    { merge: true },
  )
}

async function releaseRebuildLock(db, month, runId) {
  const ref = db.collection('kpi_rebuild_lock').doc(month)
  const snap = await ref.get()
  if (!snap.exists) return
  if (snap.data()?.runId && snap.data().runId !== runId) return
  await ref.delete()
}

function packParsed(parsed) {
  return {
    qualified: Boolean(parsed.qualified),
    reason: parsed.reason || '',
    steps: parsed.steps || 0,
    days: parsed.days || 0,
    kinds: parsed.kinds || 0,
    significantMoments: parsed.significantMoments || 0,
    lastStepDay: parsed.lastStepDay || '',
    silenceDays: parsed.silenceDays || 0,
    failReason: parsed.failReason || '',
    autoDeal: Boolean(parsed.autoDeal),
    activeMonthsCount: parsed.activeMonthsCount || 1,
    categories: parsed.categories || [],
    skipped: parsed.skipped || '',
  }
}

async function applyOneResult(db, month, client, packed, config) {
  const parsed = {
    ...packed,
    qualifies: packed.qualified,
  }
  if (
    packed.skipped === 'admin_include' ||
    (client.kpiManualMonth === month && client.kpiManualIncluded === true)
  ) {
    await qualifyLeadForKpi(db, null, client, [], config, month, {})
    return { wrote: 1, removed: 0 }
  }
  if (
    packed.skipped === 'admin_exclude' ||
    (client.kpiManualMonth === month && client.kpiManualIncluded === false)
  ) {
    const removed = await deleteMonthLog(db, client.id, month, { force: true })
    await updateClientKpi(db, client, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: 0,
      kpiQualificationReason: packed.reason,
      kpiRulesVersion: KPI_RULES_VERSION,
      kpiManualIncluded: false,
      kpiManualMonth: month,
    })
    return { wrote: 0, removed }
  }
  await updateClientKpi(db, client, {
    kpiQualified: Boolean(packed.qualified),
    kpiQualifiedMonth: month,
    kpiSignificantMoments: packed.significantMoments,
    kpiQualificationReason: packed.reason,
    kpiRulesVersion: KPI_RULES_VERSION,
  })
  if (packed.qualified) {
    await writeKpiLeadLog(
      db,
      client,
      parsed,
      month,
      packed.autoDeal ? 'deal_first_month' : 'journal_steps',
    )
    return { wrote: 1, removed: 0 }
  }
  const removed = await deleteMonthLog(db, client.id, month)
  return { wrote: 0, removed }
}

async function rebuildKpiMonth(db, month, options = {}) {
  const timings = {}
  const t0 = Date.now()
  const mark = (k) => {
    timings[k] = Date.now() - t0
  }
  const deadline = t0 + (Number(options.timeBudgetMs) || 52000)

  if (await monthIsLocked(db, month) && !options.forceUnlock) {
    const err = new Error('Месяц закрыт. Повторный пересчёт только с подтверждением админа.')
    err.status = 423
    err.code = 'MONTH_LOCKED'
    throw err
  }
  mark('payrollLock')

  const config = {
    minKpiMoments: Math.max(3, Number(options.minKpiMoments) || DEFAULT_MIN_MOMENTS),
  }
  const uid = options.uid || null
  let runId = String(options.runId || '').trim()
  let offset = Number(options.offset) || 0
  const max = Math.min(20, Math.max(1, Number(options.maxClients) || 10))

  if (!runId) {
    runId = randomUUID()
    await claimRebuildLock(db, month, runId, uid, Boolean(options.forceUnlock))
    mark('lock')
    let ids
    try {
      ids = await collectCandidateIds(db, month)
    } catch (err) {
      const logs = await db.collection('kpi_lead_log').where('month', '==', month).limit(500).get()
      ids = [...new Set(logs.docs.map((d) => String((d.data() || {}).clientId || '')).filter(Boolean))]
      timings.collectFallback = String(err?.message || err).slice(0, 180)
    }
    mark('collectIds')
    await db.collection('kpi_rebuild_runs').doc(runId).set({
      month,
      ids,
      total: ids.length,
      status: 'running',
      phase: 'eval',
      processed: 0,
      wrote: 0,
      removed: 0,
      errors: 0,
      applyOffset: 0,
      ownerUid: uid,
      startedAt: FieldValue.serverTimestamp(),
      heartbeatAt: FieldValue.serverTimestamp(),
      rulesVersion: KPI_RULES_VERSION,
    })
    mark('saveRun')
    return {
      ok: true,
      month,
      runId,
      status: 'listed',
      phase: 'eval',
      processed: 0,
      wrote: 0,
      removed: 0,
      errors: 0,
      remaining: ids.length,
      offset: 0,
      nextOffset: 0,
      total: ids.length,
      paused: false,
      timings,
      rulesVersion: KPI_RULES_VERSION,
    }
  }

  await claimRebuildLock(db, month, runId, uid, Boolean(options.forceUnlock))
  mark('lock')
  const runRef = db.collection('kpi_rebuild_runs').doc(runId)
  const runSnap = await runRef.get()
  if (!runSnap.exists) {
    const err = new Error('Прогон пересчёта не найден. Запустите заново.')
    err.status = 404
    throw err
  }
  const run = runSnap.data() || {}
  const ids = Array.isArray(run.ids) ? run.ids : []
  const total = ids.length
  const phase = run.phase || 'eval'

  if (phase === 'eval') {
    const already = Number(run.processed) || 0
    if (offset < already) offset = already
    const slice = ids.slice(offset, offset + max)
    if (slice.length === 0) {
      await runRef.set({ phase: 'apply', heartbeatAt: FieldValue.serverTimestamp() }, { merge: true })
      mark('evalDone')
      return {
        ok: true,
        month,
        runId,
        status: 'applying',
        phase: 'apply',
        processed: total,
        wrote: Number(run.wrote) || 0,
        removed: Number(run.removed) || 0,
        errors: Number(run.errors) || 0,
        remaining: 0,
        offset: total,
        nextOffset: total,
        total,
        paused: false,
        timings,
        rulesVersion: KPI_RULES_VERSION,
      }
    }

    let processed = 0
    let errors = 0
    for (const clientId of slice) {
      if (processed >= 1 && Date.now() > deadline - 2000) break
      const clientSnap = await db.collection('clients').doc(clientId).get()
      if (!clientSnap.exists) {
        await runRef.collection('results').doc(clientId).set({
          clientId,
          missing: true,
          qualified: false,
          reason: 'Карточка не найдена',
        })
        processed += 1
        continue
      }
      const client = { id: clientSnap.id, ...clientSnap.data() }
      let history = []
      let historyError = false
      try {
        history = await loadClientHistory(db, clientId, month)
      } catch (err) {
        historyError = true
        timings[`hist_${clientId.slice(0, 6)}`] = String(err?.message || err).slice(0, 120)
      }
      const parsed = evaluateLeadMonth(client, history, month, {
        minKpiMoments: config.minKpiMoments,
        historyError,
      })
      await runRef.collection('results').doc(clientId).set({
        clientId,
        ...packParsed(parsed),
        historyError,
      })
      processed += 1
      if (historyError) errors += 1
    }
    if (processed < 1) {
      const err = new Error('Пересчёт не продвинулся: пачка пустая')
      err.status = 500
      throw err
    }
    const nextOffset = offset + processed
    if (nextOffset <= offset) {
      const err = new Error('Пересчёт не продвинулся: offset не вырос')
      err.status = 500
      throw err
    }
    await runRef.set(
      {
        processed: nextOffset,
        errors: Number(run.errors || 0) + errors,
        phase: nextOffset >= total ? 'apply' : 'eval',
        heartbeatAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    )
    await heartbeatLock(db, month, runId)
    mark('batch')
    return {
      ok: true,
      month,
      runId,
      status: nextOffset >= total ? 'applying' : 'running',
      phase: nextOffset >= total ? 'apply' : 'eval',
      processed: nextOffset,
      wrote: Number(run.wrote) || 0,
      removed: Number(run.removed) || 0,
      errors: Number(run.errors || 0) + errors,
      remaining: Math.max(0, total - nextOffset),
      offset: nextOffset,
      nextOffset,
      total,
      paused: false,
      timings,
      rulesVersion: KPI_RULES_VERSION,
    }
  }

  let applyOffset = Number(run.applyOffset) || 0
  const resultSnap = await runRef.collection('results').get()
  const resultDocs = resultSnap.docs
  mark('loadResults')
  let wrote = 0
  let removed = 0
  let applied = 0
  const chunk = resultDocs.slice(applyOffset, applyOffset + APPLY_BATCH)
  for (const doc of chunk) {
    if (applied >= 1 && Date.now() > deadline - 2000) break
    const packed = doc.data() || {}
    const clientSnap = await db.collection('clients').doc(doc.id).get()
    if (!clientSnap.exists) {
      applied += 1
      continue
    }
    const client = { id: clientSnap.id, ...clientSnap.data() }
    try {
      const out = await applyOneResult(db, month, client, packed, config)
      wrote += out.wrote
      removed += Number(out.removed) || 0
    } catch (err) {
      timings[`apply_${doc.id.slice(0, 6)}`] = String(err?.message || err).slice(0, 120)
    }
    applied += 1
  }
  const nextApply = applyOffset + applied
  const done = nextApply >= resultDocs.length
  await runRef.set(
    {
      applyOffset: nextApply,
      wrote: Number(run.wrote || 0) + wrote,
      removed: Number(run.removed || 0) + removed,
      status: done ? 'done' : 'running',
      phase: done ? 'done' : 'apply',
      heartbeatAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  )
  if (done) await releaseRebuildLock(db, month, runId)
  else await heartbeatLock(db, month, runId)
  mark('apply')
  return {
    ok: true,
    month,
    runId,
    status: done ? 'done' : 'applying',
    phase: done ? 'done' : 'apply',
    processed: total,
    wrote: Number(run.wrote || 0) + wrote,
    removed: Number(run.removed || 0) + removed,
    errors: Number(run.errors) || 0,
    remaining: done ? 0 : Math.max(1, resultDocs.length - nextApply),
    offset: total,
    nextOffset: total,
    applyOffset: nextApply,
    total,
    paused: false,
    timings,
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
  isHeartbeatStale,
}
