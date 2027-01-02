const { randomUUID } = require('crypto')
const { FieldValue, FieldPath, Timestamp } = require('firebase-admin/firestore')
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

async function withQuotaRetry(fn, tries = 2) {
  let last
  for (let i = 0; i < tries; i += 1) {
    try {
      return await fn()
    } catch (err) {
      last = err
      if (!isQuotaError(err)) throw err
      if (i < tries - 1) await sleep(600 * (i + 1) + Math.floor(Math.random() * 300))
    }
  }
  throw last
}

function tally(ctx, n) {
  if (ctx && typeof ctx.reads === 'number') ctx.reads += Math.max(0, Number(n) || 0)
}

function quotaResetTashkentLabel(now = new Date()) {
  const hourFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Los_Angeles',
    hour: '2-digit',
    hour12: false,
  })
  let t = Math.ceil(now.getTime() / 3600000) * 3600000
  for (let i = 0; i < 30; i += 1, t += 3600000) {
    if (Number(hourFmt.format(new Date(t))) % 24 === 0) break
  }
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Asia/Tashkent',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(t))
}

function quotaErrorMessage(now = new Date()) {
  return `Исчерпан дневной лимит базы, повторите после ${quotaResetTashkentLabel(now)}`
}

function toQuotaError(err, reads) {
  const out = new Error(quotaErrorMessage())
  out.status = 429
  out.code = 'QUOTA_EXCEEDED'
  out.reads = reads
  out.cause = err
  return out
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

async function loadClientHistory(db, clientId, month, ctx) {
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
    tally(ctx, Math.max(1, snap.size))
    snap.docs.forEach((d) => rows.push(mapHistoryDoc(d)))
    if (snap.size < 200) return rows
    last = snap.docs[snap.docs.length - 1]
  }
  return rows
}

function kpiLogId(clientId, month) {
  return `kl_${clientId}_${month}`
}

async function findMonthLogs(db, clientId, month, ctx) {
  if (ctx?.knownLogs) {
    return (ctx.knownLogs[clientId] || []).map((l) => ({
      id: l.id,
      ref: db.collection('kpi_lead_log').doc(l.id),
      source: l.source || '',
    }))
  }
  try {
    const snap = await withQuotaRetry(() =>
      db
        .collection('kpi_lead_log')
        .where('clientId', '==', clientId)
        .where('month', '==', month)
        .limit(20)
        .get(),
    )
    tally(ctx, Math.max(1, snap.size))
    return snap.docs.map((d) => ({ id: d.id, ref: d.ref, source: (d.data() || {}).source || '' }))
  } catch (err) {
    if (isQuotaError(err)) throw err
    const named = await withQuotaRetry(() =>
      db.collection('kpi_lead_log').doc(kpiLogId(clientId, month)).get(),
    )
    tally(ctx, 1)
    return named.exists
      ? [{ id: named.id, ref: named.ref, source: (named.data() || {}).source || '' }]
      : []
  }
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
  const logs = await findMonthLogs(db, clientId, month, options.ctx)
  let removed = 0
  for (const existing of logs) {
    if (!options.force && existing.source === 'admin') continue
    await withQuotaRetry(() => existing.ref.delete())
    removed += 1
  }
  return removed
}

async function writeKpiLeadLog(db, client, parsed, month, source = 'journal_steps', ctx = null) {
  const logs = await findMonthLogs(db, client.id, month, ctx)
  const adminKeep = logs.find((l) => l.source === 'admin')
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
    if (extra.id !== ref.id && extra.source !== 'admin') {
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
    const removed = await deleteMonthLog(db, client.id, month, { force: true, ctx: options.ctx })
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
    await writeKpiLeadLog(db, client, parsed, month, 'admin', options.ctx)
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
    const write = await writeKpiLeadLog(db, client, parsed, month, parsed.autoDeal ? 'deal_first_month' : 'journal_steps', options.ctx)
    return { qualifies: true, activeMonthsCount: months, parsed, wrote: write.wrote }
  }

  const removed = await deleteMonthLog(db, client.id, month, { ctx: options.ctx })
  return { qualifies: false, reason: parsed.failReason, activeMonthsCount: months, parsed, removed }
}

const STALE_LOCK_MS = 2 * 60 * 1000
const APPLY_BATCH = 25
const EVAL_BATCH_MAX = 20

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

async function monthIsLocked(db, month, ctx) {
  const snap = await db.collection('kpi_month_lock').doc(month).get()
  tally(ctx, 1)
  return Boolean(snap.exists && snap.data()?.locked)
}

/**
 * Кандидаты = клиенты с записью в Истории за месяц ∪ клиенты из kpi_lead_log за месяц.
 * Только поле clientId (select), с where по createdAt и limit. Один раз за прогон.
 */
async function collectCandidates(db, month, ctx) {
  const ids = new Set()
  const knownLogs = {}
  const { start, end } = tashkentMonthUtcRange(month)
  let last = null
  for (let page = 0; page < 60; page += 1) {
    let query = db
      .collection('client_history')
      .where('createdAt', '>=', start)
      .where('createdAt', '<', end)
      .orderBy('createdAt', 'asc')
      .select('clientId')
      .limit(500)
    if (last) query = query.startAfter(last)
    const snap = await withQuotaRetry(() => query.get())
    tally(ctx, Math.max(1, snap.size))
    snap.docs.forEach((d) => {
      const id = String((d.data() || {}).clientId || '')
      if (id) ids.add(id)
    })
    if (snap.size < 500) break
    last = snap.docs[snap.docs.length - 1]
  }
  last = null
  for (let page = 0; page < 20; page += 1) {
    let query = db
      .collection('kpi_lead_log')
      .where('month', '==', month)
      .select('clientId', 'source')
      .limit(500)
    if (last) query = query.startAfter(last)
    const snap = await withQuotaRetry(() => query.get())
    tally(ctx, Math.max(1, snap.size))
    snap.docs.forEach((d) => {
      const data = d.data() || {}
      const id = String(data.clientId || '')
      if (!id) return
      ids.add(id)
      if (!knownLogs[id]) knownLogs[id] = []
      knownLogs[id].push({ id: d.id, source: data.source || '' })
    })
    if (snap.size < 500) break
    last = snap.docs[snap.docs.length - 1]
  }
  return { ids: [...ids], knownLogs }
}

async function claimRebuildLock(db, month, runId, uid, force, ctx) {
  const ref = db.collection('kpi_rebuild_lock').doc(month)
  const snap = await ref.get()
  tally(ctx, 1)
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
      startedAt:
        data.runId === runId
          ? data.startedAt || FieldValue.serverTimestamp()
          : FieldValue.serverTimestamp(),
      heartbeatAt: FieldValue.serverTimestamp(),
      ownerUid: uid || null,
    },
    { merge: true },
  )
}

async function heartbeatLock(db, month, runId) {
  await db
    .collection('kpi_rebuild_lock')
    .doc(month)
    .set({ runId, heartbeatAt: FieldValue.serverTimestamp() }, { merge: true })
}

async function releaseRebuildLock(db, month, runId, ctx) {
  const ref = db.collection('kpi_rebuild_lock').doc(month)
  const snap = await ref.get()
  tally(ctx, 1)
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

const CLIENT_SNAPSHOT_FIELDS = [
  'name',
  'assignedTo',
  'assignedToName',
  'country',
  'stage',
  'kpiQualified',
  'kpiQualifiedMonth',
  'kpiQualificationReason',
  'kpiSignificantMoments',
  'kpiRulesVersion',
  'kpiManualIncluded',
  'kpiManualMonth',
]

function snapshotClient(client) {
  const out = {}
  for (const key of CLIENT_SNAPSHOT_FIELDS) out[key] = client[key] === undefined ? null : client[key]
  return out
}

async function applyOneResult(db, month, client, packed, config, ctx) {
  const parsed = { ...packed, qualifies: packed.qualified }
  if (
    packed.skipped === 'admin_include' ||
    (client.kpiManualMonth === month && client.kpiManualIncluded === true)
  ) {
    const hasAdminLog = (ctx?.knownLogs?.[client.id] || []).some((l) => l.source === 'admin')
    if (hasAdminLog) return { wrote: 1, removed: 0 }
    await qualifyLeadForKpi(db, null, client, [], config, month, { ctx })
    return { wrote: 1, removed: 0 }
  }
  if (
    packed.skipped === 'admin_exclude' ||
    (client.kpiManualMonth === month && client.kpiManualIncluded === false)
  ) {
    const removed = await deleteMonthLog(db, client.id, month, { force: true, ctx })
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
      ctx,
    )
    return { wrote: 1, removed: 0 }
  }
  const removed = await deleteMonthLog(db, client.id, month, { ctx })
  return { wrote: 0, removed }
}

function baseResponse(month, runId, run, total, timings) {
  return {
    ok: true,
    month,
    runId,
    wrote: Number(run.wrote) || 0,
    removed: Number(run.removed) || 0,
    errors: Number(run.errors) || 0,
    total,
    paused: false,
    timings,
    rulesVersion: KPI_RULES_VERSION,
  }
}

async function rebuildKpiMonth(db, month, options = {}) {
  const ctx = { reads: 0 }
  try {
    return await rebuildKpiMonthInner(db, month, options, ctx)
  } catch (err) {
    if (isQuotaError(err)) throw toQuotaError(err, ctx.reads)
    err.reads = ctx.reads
    throw err
  }
}

async function rebuildKpiMonthInner(db, month, options, ctx) {
  const timings = {}
  const t0 = Date.now()
  const mark = (k) => {
    timings[k] = Date.now() - t0
  }
  const finish = (payload, prevReads) => {
    const readsTotal = (Number(prevReads) || 0) + ctx.reads
    timings.reads = ctx.reads
    timings.readsTotal = readsTotal
    return { ...payload, reads: ctx.reads, readsTotal, timings }
  }
  const deadline = t0 + (Number(options.timeBudgetMs) || 52000)

  const config = {
    minKpiMoments: Math.max(3, Number(options.minKpiMoments) || DEFAULT_MIN_MOMENTS),
  }
  const uid = options.uid || null
  let runId = String(options.runId || '').trim()
  let offset = Number(options.offset) || 0
  const max = Math.min(EVAL_BATCH_MAX, Math.max(1, Number(options.maxClients) || 10))

  if (!runId) {
    if ((await monthIsLocked(db, month, ctx)) && !options.forceUnlock) {
      const err = new Error('Месяц закрыт. Повторный пересчёт только с подтверждением админа.')
      err.status = 423
      err.code = 'MONTH_LOCKED'
      throw err
    }
    mark('monthLock')
    runId = randomUUID()
    await claimRebuildLock(db, month, runId, uid, Boolean(options.forceUnlock), ctx)
    mark('lock')
    const { ids, knownLogs } = await collectCandidates(db, month, ctx)
    mark('collectIds')
    await db.collection('kpi_rebuild_runs').doc(runId).set({
      month,
      ids,
      knownLogs,
      total: ids.length,
      status: 'running',
      phase: 'eval',
      processed: 0,
      wrote: 0,
      removed: 0,
      errors: 0,
      applyCursor: '',
      applied: 0,
      reads: ctx.reads,
      ownerUid: uid,
      startedAt: FieldValue.serverTimestamp(),
      heartbeatAt: FieldValue.serverTimestamp(),
      rulesVersion: KPI_RULES_VERSION,
    })
    mark('saveRun')
    return finish(
      {
        ...baseResponse(month, runId, {}, ids.length, timings),
        status: 'listed',
        phase: 'eval',
        processed: 0,
        remaining: ids.length,
        offset: 0,
        nextOffset: 0,
      },
      0,
    )
  }

  await claimRebuildLock(db, month, runId, uid, Boolean(options.forceUnlock), ctx)
  mark('lock')
  const runRef = db.collection('kpi_rebuild_runs').doc(runId)
  const runSnap = await runRef.get()
  tally(ctx, 1)
  if (!runSnap.exists) {
    const err = new Error('Прогон пересчёта не найден. Запустите заново.')
    err.status = 404
    throw err
  }
  const run = runSnap.data() || {}
  const prevReads = Number(run.reads) || 0
  const ids = Array.isArray(run.ids) ? run.ids : []
  const total = ids.length
  const phase = run.phase || 'eval'

  if (phase === 'eval') {
    const already = Number(run.processed) || 0
    if (offset < already) offset = already
    const slice = ids.slice(offset, offset + max)
    if (slice.length === 0) {
      await runRef.set(
        {
          phase: 'apply',
          reads: FieldValue.increment(ctx.reads),
          heartbeatAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      )
      return finish(
        {
          ...baseResponse(month, runId, run, total, timings),
          status: 'applying',
          phase: 'apply',
          processed: total,
          remaining: 0,
          offset: total,
          nextOffset: total,
        },
        prevReads,
      )
    }

    const refs = slice.map((id) => db.collection('clients').doc(id))
    const clientSnaps = await withQuotaRetry(() => db.getAll(...refs))
    tally(ctx, clientSnaps.length)
    mark('loadClients')

    let processed = 0
    let errors = 0
    for (const clientSnap of clientSnaps) {
      if (processed >= 1 && Date.now() > deadline - 2000) break
      const clientId = clientSnap.id
      if (!clientSnap.exists) {
        await runRef
          .collection('results')
          .doc(clientId)
          .set({ clientId, missing: true, qualified: false, reason: 'Карточка не найдена' })
        processed += 1
        continue
      }
      const client = { id: clientSnap.id, ...clientSnap.data() }
      let history = []
      let historyError = false
      try {
        history = await loadClientHistory(db, clientId, month, ctx)
      } catch (err) {
        if (isQuotaError(err)) throw err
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
        client: snapshotClient(client),
      })
      processed += 1
      if (historyError) errors += 1
    }
    mark('evalBatch')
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
    const nextPhase = nextOffset >= total ? 'apply' : 'eval'
    await runRef.set(
      {
        processed: nextOffset,
        errors: Number(run.errors || 0) + errors,
        phase: nextPhase,
        reads: FieldValue.increment(ctx.reads),
        heartbeatAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    )
    await heartbeatLock(db, month, runId)
    return finish(
      {
        ...baseResponse(month, runId, { ...run, errors: Number(run.errors || 0) + errors }, total, timings),
        status: nextPhase === 'apply' ? 'applying' : 'running',
        phase: nextPhase,
        processed: nextOffset,
        remaining: Math.max(0, total - nextOffset),
        offset: nextOffset,
        nextOffset,
      },
      prevReads,
    )
  }

  ctx.knownLogs = run.knownLogs && typeof run.knownLogs === 'object' ? run.knownLogs : {}
  const cursor = String(run.applyCursor || '')
  let resultsQuery = runRef
    .collection('results')
    .orderBy(FieldPath.documentId())
    .limit(APPLY_BATCH)
  if (cursor) resultsQuery = resultsQuery.startAfter(cursor)
  const resultSnap = await withQuotaRetry(() => resultsQuery.get())
  tally(ctx, Math.max(1, resultSnap.size))
  mark('loadResults')

  let wrote = 0
  let removed = 0
  let applied = 0
  let lastId = cursor
  for (const doc of resultSnap.docs) {
    if (applied >= 1 && Date.now() > deadline - 2000) break
    const packed = doc.data() || {}
    lastId = doc.id
    applied += 1
    if (packed.missing || !packed.client) continue
    const client = { id: doc.id, ...packed.client }
    try {
      const out = await applyOneResult(db, month, client, packed, config, ctx)
      wrote += out.wrote
      removed += Number(out.removed) || 0
    } catch (err) {
      if (isQuotaError(err)) throw err
      timings[`apply_${doc.id.slice(0, 6)}`] = String(err?.message || err).slice(0, 120)
    }
  }
  mark('apply')
  const exhausted = resultSnap.size < APPLY_BATCH && applied >= resultSnap.size
  const done = exhausted
  await runRef.set(
    {
      applyCursor: lastId,
      applied: FieldValue.increment(applied),
      wrote: FieldValue.increment(wrote),
      removed: FieldValue.increment(removed),
      status: done ? 'done' : 'running',
      phase: done ? 'done' : 'apply',
      reads: FieldValue.increment(ctx.reads),
      heartbeatAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  )
  if (done) await releaseRebuildLock(db, month, runId, ctx)
  else await heartbeatLock(db, month, runId)
  const merged = {
    ...run,
    wrote: Number(run.wrote || 0) + wrote,
    removed: Number(run.removed || 0) + removed,
  }
  return finish(
    {
      ...baseResponse(month, runId, merged, total, timings),
      status: done ? 'done' : 'applying',
      phase: done ? 'done' : 'apply',
      processed: total,
      remaining: done ? 0 : Math.max(1, total - (Number(run.applied || 0) + applied)),
      offset: total,
      nextOffset: total,
      applied: Number(run.applied || 0) + applied,
    },
    prevReads,
  )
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
  isQuotaError,
  quotaErrorMessage,
  toQuotaError,
}
