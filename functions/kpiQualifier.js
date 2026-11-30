const { FieldValue } = require('firebase-admin/firestore')
const {
  evaluateKpiLead,
  hasCrmWork,
  historyForKpiClock,
  isPauseText,
  kpiClockStart,
} = require('./kpiLeadSteps')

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
   КП отправили, «ждём ответа», две недели пусто — это не KPI-лид.
3) Сделка в 1-м месяце = сразу.
4) «Написала» без сути не шаг.`

function resolveActiveMonths(client, month, history) {
  const clock = kpiClockStart(client, history || [])
  const raw = clock || client.openedDate || client.openedMonth || ''
  const openedMonth = String(raw).slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(openedMonth) || !/^\d{4}-\d{2}$/.test(month)) return 1
  const [oy, om] = openedMonth.split('-').map(Number)
  const [ty, tm] = month.split('-').map(Number)
  return Math.min(99, Math.max(1, (ty - oy) * 12 + (tm - om) + 1))
}

function leadCategories(client) {
  if (Array.isArray(client.categories) && client.categories.length) {
    return client.categories.filter(Boolean)
  }
  return client.category ? [client.category] : ['fabric']
}

function previousYearMonth(month) {
  const [y, m] = String(month).split('-').map(Number)
  const d = new Date(y, (m || 1) - 2, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function entryMonth(entry) {
  const date = String(entry?.date || '')
  if (date.length >= 7) return date.slice(0, 7)
  return ''
}

function workedInMonth(history, month) {
  return (history || []).some((e) => {
    const m = entryMonth(e)
    if (m && m !== month) return false
    if (!m) return false
    return hasCrmWork([e])
  })
}

async function loadClientHistory(db, clientId) {
  let snap
  try {
    snap = await db
      .collection('client_history')
      .where('clientId', '==', clientId)
      .orderBy('createdAt', 'desc')
      .limit(120)
      .get()
  } catch {
    snap = await db.collection('client_history').where('clientId', '==', clientId).limit(120).get()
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
  return evaluateKpiLead(historyForKpiClock(client, history || []), minMoments, month)
}

function kpiLogId(clientId, month) {
  return `kl_${clientId}_${month}`
}

async function findMonthLog(db, clientId, month) {
  const named = await db.collection('kpi_lead_log').doc(kpiLogId(clientId, month)).get()
  if (named.exists) return named
  try {
    const snap = await db
      .collection('kpi_lead_log')
      .where('clientId', '==', clientId)
      .where('month', '==', month)
      .limit(1)
      .get()
    return snap.empty ? null : snap.docs[0]
  } catch {
    return null
  }
}

async function updateClientKpi(db, clientId, fields) {
  await db.collection('clients').doc(clientId).update({
    ...fields,
    kpiQualifiedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  })
}

async function deleteMonthLog(db, clientId, month, options = {}) {
  const refs = new Map()
  const named = await db.collection('kpi_lead_log').doc(kpiLogId(clientId, month)).get()
  if (named.exists) refs.set(named.id, named)
  try {
    const snap = await db
      .collection('kpi_lead_log')
      .where('clientId', '==', clientId)
      .where('month', '==', month)
      .limit(20)
      .get()
    snap.docs.forEach((doc) => refs.set(doc.id, doc))
  } catch {
    /* named doc is enough */
  }
  for (const existing of refs.values()) {
    const data = existing.data() || {}
    const moments = Number(data.significantMoments) || 0
    if (!options.force) {
      if (moments >= 900) continue
      if (data.source === 'admin') continue
    }
    await existing.ref.delete()
  }
}

async function writeKpiLeadLog(db, client, significantMoments, month, activeMonthsCount, source = 'journal_steps') {
  const existing = await findMonthLog(db, client.id, month)
  if (existing) return { wrote: false }
  const cats = leadCategories(client)
  await db.collection('kpi_lead_log').doc(kpiLogId(client.id, month)).set({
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
  })
  return { wrote: true }
}

/**
 * Level 2 KPI: after the lead is active this month (or fast deal in month 1).
 * Counts manager steps on the lead from CRM history. Groq is not used.
 */
async function qualifyLeadForKpi(db, _groq, client, history, config, month, options = {}) {
  const minMoments = Math.max(3, Number(config.minKpiMoments) || DEFAULT_MIN_MOMENTS)
  const months = resolveActiveMonths(client, month, history)

  if (client.kpiManualMonth === month && client.kpiManualIncluded === false) {
    await deleteMonthLog(db, client.id, month, { force: true })
    await updateClientKpi(db, client.id, {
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
    await updateClientKpi(db, client.id, {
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
    await updateClientKpi(db, client.id, {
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
    await updateClientKpi(db, client.id, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: client.kpiSignificantMoments ?? 0,
      kpiQualificationReason: 'Лид на 4-м месяце — максимальный срок истёк',
    })
    return { qualifies: false, reason: 'month4', activeMonthsCount: months }
  }

  if (client.stage === 'deal' && months === 1) {
    await updateClientKpi(db, client.id, {
      kpiQualified: true,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: 999,
      kpiQualificationReason: 'Сделка в 1-м месяце — зачёт в KPI автоматически',
    })
    await writeKpiLeadLog(db, client, 999, month, months)
    return { qualifies: true, autoDeal: true, significantMoments: 999, activeMonthsCount: months }
  }

  if (FINAL_STAGES.has(client.stage)) {
    await updateClientKpi(db, client.id, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiSignificantMoments: client.kpiSignificantMoments ?? 0,
      kpiQualificationReason: `Этап «${client.stage}» — закрытая воронка, в KPI этого месяца не разбирается`,
    })
    return { skipped: 'final', activeMonthsCount: months }
  }

  const parsed = scoreFromHistory(client, history || [], minMoments, month)
  const worked = workedInMonth(history || [], month)
  const prevMonth = previousYearMonth(month)
  const prevLog = await findMonthLog(db, client.id, prevMonth)

  let qualifies = Boolean(parsed.qualifies && worked)
  let reason = parsed.reason
  let moments = parsed.significantMoments
  let source = 'journal_steps'

  if (!qualifies && worked && months <= 3) {
    qualifies = true
    source = 'month_work'
    moments = Math.max(1, Number(parsed.significantMoments) || 0)
    reason = `Засчитан: ${months}-й месяц работы, в ${month} есть записи в истории CRM.`
  } else if (!qualifies && prevLog && months <= 3) {
    qualifies = true
    source = 'carry'
    const prevMoments = Number(prevLog.data()?.significantMoments) || 0
    moments = Math.max(1, prevMoments, Number(parsed.significantMoments) || 0)
    reason = `Засчитан: лид уже был в KPI за ${prevMonth}, сейчас ${months}-й месяц ведения.`
  } else if (!qualifies && !worked && !prevLog) {
    reason = parsed.reason || `Нет работы в ${month} и не было в KPI прошлого месяца.`
  }

  await updateClientKpi(db, client.id, {
    kpiQualified: qualifies,
    kpiQualifiedMonth: month,
    kpiSignificantMoments: moments,
    kpiQualificationReason: reason,
  })
  if (qualifies) {
    await writeKpiLeadLog(db, client, moments, month, months, source)
  } else if ((history || []).length > 0) {
    await deleteMonthLog(db, client.id, month)
  }
  return { qualifies, reason, significantMoments: moments, source, activeMonthsCount: months }
}

async function rebuildKpiMonth(db, month, options = {}) {
  const config = {
    minKpiMoments: Math.max(3, Number(options.minKpiMoments) || DEFAULT_MIN_MOMENTS),
  }
  const snap = await db.collection('clients').get()
  const start = Number(options.offset) || 0
  const max = Number(options.maxClients) || 60
  const docs = snap.docs.slice(start, start + max)
  let processed = 0
  let wrote = 0
  for (const docSnap of docs) {
    const client = { id: docSnap.id, ...docSnap.data() }
    let history = []
    try {
      history = await loadClientHistory(db, client.id)
    } catch (err) {
      console.error(`history load failed for ${client.id}`, err)
    }
    try {
      const result = await qualifyLeadForKpi(db, null, client, history, config, month, options)
      processed += 1
      if (result.qualifies) wrote += 1
    } catch (err) {
      console.error(`KPI rebuild failed for ${client.id}`, err)
      processed += 1
    }
  }
  const remaining = Math.max(0, snap.size - start - docs.length)
  return {
    ok: true,
    month,
    processed,
    wrote,
    remaining,
    offset: start + docs.length,
    total: snap.size,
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
