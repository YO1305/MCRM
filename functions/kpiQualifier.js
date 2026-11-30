const { FieldValue } = require('firebase-admin/firestore')
const {
  evaluateKpiLead,
  historyForKpiMonth,
  isPauseText,
  kpiClockStart,
} = require('./kpiLeadSteps')
const { leadCategories } = require('./kpiLeadCategories')

const FINAL_STAGES = new Set(['deal', 'rejected', 'failed', 'abandoned'])
const DEFAULT_MIN_MOMENTS = 3

const DEFAULT_KPI_PROMPT = `Отбор KPI считает программа, не ИИ. Смотрит всю Историю за месяц, не один удачный день.

1) Активный = любая работа в Истории за месяц.
2) KPI-лид = активный, 1–3 месяц, и:
   — 3 содержательных шага менеджера;
   — 2 разных дня;
   — 2 разных вида работы;
   — лид не заброшен (нет 10+ дней тишины после последней работы);
   — не на паузе. Сняли паузу — отсчёт с этого дня.
   КП отправили, «ждём ответа», 10+ дней тишины — это не KPI-лид.
3) Сделка в 1-м месяце = сразу.
4) «Написала» без сути не шаг.`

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

function resolveActiveMonths(client, month, history) {
  const clock = kpiClockStart(client, history || [])
  const raw = clock || client.openedDate || client.openedMonth || ''
  const openedMonth = String(raw).slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(openedMonth) || !/^\d{4}-\d{2}$/.test(month)) return 1
  const [oy, om] = openedMonth.split('-').map(Number)
  const [ty, tm] = month.split('-').map(Number)
  return Math.min(99, Math.max(1, (ty - oy) * 12 + (tm - om) + 1))
}


async function loadClientHistory(db, clientId) {
  let snap
  try {
    snap = await withQuotaRetry(() =>
      db
        .collection('client_history')
        .where('clientId', '==', clientId)
        .orderBy('createdAt', 'desc')
        .limit(80)
        .get(),
    )
  } catch (err) {
    if (isQuotaError(err)) throw err
    snap = await withQuotaRetry(() =>
      db.collection('client_history').where('clientId', '==', clientId).limit(80).get(),
    )
  }
  return snap.docs.map((d) => {
    const data = d.data() || {}
    let date = ''
    const createdAt = data.createdAt
    if (typeof createdAt === 'string' && createdAt.length >= 10) date = createdAt.slice(0, 10)
    else if (createdAt && typeof createdAt.toDate === 'function') {
      try {
        date = createdAt.toDate().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' })
      } catch {
        date = ''
      }
    } else {
      const seconds = createdAt?.seconds || createdAt?._seconds
      if (typeof seconds === 'number') {
        date = new Date(seconds * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' })
      }
    }
    return {
      date,
      type: data.type || '',
      text: data.text || '',
      createdAt,
    }
  })
}

function scoreFromHistory(client, history, minMoments, month) {
  if (isPauseText(client?.waitStatus)) {
    return evaluateKpiLead([], minMoments, month)
  }
  return evaluateKpiLead(historyForKpiMonth(client, history || [], month), minMoments, month)
}

function kpiLogId(clientId, month) {
  return `kl_${clientId}_${month}`
}

async function findMonthLog(db, clientId, month) {
  const named = await withQuotaRetry(() =>
    db.collection('kpi_lead_log').doc(kpiLogId(clientId, month)).get(),
  )
  if (named.exists) return named
  try {
    const snap = await withQuotaRetry(() =>
      db
        .collection('kpi_lead_log')
        .where('clientId', '==', clientId)
        .where('month', '==', month)
        .limit(1)
        .get(),
    )
    return snap.empty ? null : snap.docs[0]
  } catch (err) {
    if (isQuotaError(err)) throw err
    return null
  }
}

async function updateClientKpi(db, client, fields) {
  const same =
    client.kpiQualified === fields.kpiQualified &&
    client.kpiQualifiedMonth === fields.kpiQualifiedMonth &&
    String(client.kpiQualificationReason || '') === String(fields.kpiQualificationReason || '') &&
    Number(client.kpiSignificantMoments) === Number(fields.kpiSignificantMoments)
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
  } catch {
    /* named doc is enough */
  }
  for (const existing of refs.values()) {
    const data = existing.data() || {}
    if (!options.force && data.source === 'admin') continue
    await withQuotaRetry(() => existing.ref.delete())
  }
}

async function writeKpiLeadLog(db, client, significantMoments, month, activeMonthsCount, source = 'journal_steps') {
  const existing = await findMonthLog(db, client.id, month)
  const cats = leadCategories(client)
  if (existing && existing.exists) {
    const data = existing.data() || {}
    if (data.source === 'admin' && source !== 'admin') return { wrote: false }
    const sameCats = JSON.stringify(data.categories || []) === JSON.stringify(cats)
    if (
      sameCats &&
      data.source === source &&
      Number(data.significantMoments) === Number(significantMoments) &&
      data.assignedTo === (client.assignedTo || '')
    ) {
      return { wrote: false }
    }
  }
  const payload = {
    clientId: client.id,
    clientName: client.name || '',
    assignedTo: client.assignedTo || '',
    assignedToName: client.assignedToName || '',
    category: cats[0] || 'fabric',
    categories: cats,
    country: client.country || null,
    month,
    significantMoments,
    qualifiedAt: FieldValue.serverTimestamp(),
    fixedAt: FieldValue.serverTimestamp(),
    stage: client.stage || '',
    activeMonthsCount,
    source,
  }
  const ref =
    existing && existing.ref
      ? existing.ref
      : db.collection('kpi_lead_log').doc(kpiLogId(client.id, month))
  await withQuotaRetry(() => ref.set(payload, { merge: true }))
  return { wrote: true }
}

/**
 * Level 2 KPI: after the lead is active this month (or fast deal in month 1).
 * Counts manager steps on the lead from CRM history. Groq is not used.
 */
async function qualifyLeadForKpi(db, _groq, client, history, config, month, _options = {}) {
  const minMoments = Math.max(3, Number(config.minKpiMoments) || DEFAULT_MIN_MOMENTS)
  const months = resolveActiveMonths(client, month, history)

  if (client.kpiManualMonth === month && client.kpiManualIncluded === false) {
    await deleteMonthLog(db, client.id, month, { force: true })
    await updateClientKpi(db, client, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: client.kpiSignificantMoments ?? 0,
      kpiQualificationReason: 'Админ снял лид из KPI вручную',
      kpiManualIncluded: false,
      kpiManualMonth: month,
    })
    return { qualifies: false, skipped: 'admin_exclude', activeMonthsCount: months }
  }

  if (client.kpiManualMonth === month && client.kpiManualIncluded === true) {
    const moments = Number(client.kpiSignificantMoments) || minMoments
    await updateClientKpi(db, client, {
      kpiQualified: true,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: moments,
      kpiQualificationReason: 'Админ засчитал лид вручную',
      kpiManualIncluded: true,
      kpiManualMonth: month,
    })
    await writeKpiLeadLog(db, client, moments, month, months, 'admin')
    return { qualifies: true, skipped: 'admin_include', activeMonthsCount: months }
  }

  if (isPauseText(client.waitStatus)) {
    await deleteMonthLog(db, client.id, month)
    await updateClientKpi(db, client, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: 0,
      kpiQualificationReason:
        'На паузе — не трогаем. KPI начнётся с дня, когда снимут паузу и снова начнут работу.',
    })
    return { qualifies: false, skipped: 'paused', activeMonthsCount: months }
  }

  if (months > 3) {
    await deleteMonthLog(db, client.id, month)
    await updateClientKpi(db, client, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: client.kpiSignificantMoments ?? 0,
      kpiQualificationReason: 'Лид на 4-м месяце — максимальный срок истёк',
    })
    return { qualifies: false, reason: 'month4', activeMonthsCount: months }
  }

  if (client.stage === 'deal' && months === 1) {
    await updateClientKpi(db, client, {
      kpiQualified: true,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: 999,
      kpiQualificationReason: 'Сделка в 1-м месяце — зачёт в KPI автоматически',
    })
    await writeKpiLeadLog(db, client, 999, month, months)
    return { qualifies: true, autoDeal: true, significantMoments: 999, activeMonthsCount: months }
  }

  if (FINAL_STAGES.has(client.stage)) {
    await deleteMonthLog(db, client.id, month)
    await updateClientKpi(db, client, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: client.kpiSignificantMoments ?? 0,
      kpiQualificationReason: `Этап «${client.stage}» — закрытая воронка, в KPI этого месяца не разбирается`,
    })
    return { skipped: 'final', activeMonthsCount: months }
  }

  const parsed = scoreFromHistory(client, history || [], minMoments, month)
  const qualifies = Boolean(parsed.qualifies)
  const reason = parsed.reason
  const moments = parsed.significantMoments
  const source = 'journal_steps'

  await updateClientKpi(db, client, {
    kpiQualified: qualifies,
    kpiQualifiedMonth: month,
    kpiSignificantMoments: moments,
    kpiQualificationReason: reason,
  })
  if (qualifies) {
    await writeKpiLeadLog(db, client, moments, month, months, source)
  } else {
    await deleteMonthLog(db, client.id, month)
  }
  return { qualifies, reason, significantMoments: moments, source, activeMonthsCount: months }
}

async function rebuildKpiMonth(db, month, options = {}) {
  const config = {
    minKpiMoments: Math.max(3, Number(options.minKpiMoments) || DEFAULT_MIN_MOMENTS),
  }
  const snap = await withQuotaRetry(() => db.collection('clients').get())
  const start = Number(options.offset) || 0
  const max = Number(options.maxClients) || 4
  const docs = snap.docs.slice(start, start + max)
  let processed = 0
  let wrote = 0
  let stoppedEarly = false
  for (const docSnap of docs) {
    const client = { id: docSnap.id, ...docSnap.data() }
    let history = []
    try {
      history = await loadClientHistory(db, client.id)
    } catch (err) {
      if (isQuotaError(err)) {
        stoppedEarly = true
        break
      }
      console.error(`history load failed for ${client.id}`, err)
    }
    try {
      const result = await qualifyLeadForKpi(db, null, client, history, config, month, options)
      processed += 1
      if (result.qualifies) wrote += 1
    } catch (err) {
      if (isQuotaError(err)) {
        stoppedEarly = true
        break
      }
      console.error(`KPI rebuild failed for ${client.id}`, err)
      processed += 1
    }
    await sleep(450)
  }
  const remaining = Math.max(0, snap.size - start - processed)
  return {
    ok: true,
    month,
    processed,
    wrote,
    remaining,
    offset: start + processed,
    total: snap.size,
    paused: stoppedEarly,
  }
}

async function testKpiQualification(_db, _groq, client, history, config, month) {
  const minMoments = Math.max(3, Number(config.minKpiMoments) || DEFAULT_MIN_MOMENTS)
  const months = resolveActiveMonths(client, month, history)
  const parsed = scoreFromHistory(client, history || [], minMoments, month)
  return {
    ...parsed,
    activeMonthsCount: months,
    minKpiMoments: minMoments,
    clientName: client.name,
    prompt: DEFAULT_KPI_PROMPT.split('{minKpiMoments}').join(String(minMoments)),
  }
}

module.exports = {
  DEFAULT_KPI_PROMPT,
  DEFAULT_MIN_MOMENTS,
  qualifyLeadForKpi,
  testKpiQualification,
  resolveActiveMonths,
  rebuildKpiMonth,
}
