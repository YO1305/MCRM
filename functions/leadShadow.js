'use strict'
/**
 * Теневой расчёт KPI-лидов по shared/leadRules.cjs.
 *
 * Пишет ТОЛЬКО в lead_events, lead_month, lead_kpi_state, job_runs
 * (и notifications для предупреждения о сбое). Поля kpi* в clients не трогает.
 *
 * Расчёт идёт срезами: один вызов читает не больше maxReads (5000) документов,
 * останавливается и при следующем вызове продолжает с того же места (job_runs/{runId}).
 */
const crypto = require('node:crypto')
const { FieldValue, FieldPath } = require('firebase-admin/firestore')
const { decideLeadMonth, extractEvents, initialState } = require('../shared/leadRules.cjs')
const A = require('./leadMonthInput.js')

const START_MONTH = '2026-11'
const RUN_READ_LIMIT = 5000
const STALE_HOURS = 26
const RULES_VERSION = 'lead-rules-v3'
const CLOSED_STAGES = new Set(['rejected', 'failed', 'abandoned'])
const EVENTS_PAGE = 300
const STATE_PAGE = 400
const LEAD_CHUNK = 20

function httpError(status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

function isQuotaError(err) {
  return /RESOURCE_EXHAUSTED|Quota exceeded/i.test(String(err?.message || err || ''))
}

const hashOf = (e) =>
  crypto
    .createHash('sha1')
    .update([e.type, e.text, e.fromStage ?? '', e.toStage ?? '', e.date].join('\u0001'))
    .digest('hex')

function fromStart(start) {
  return {
    ...initialState(),
    paidMonths: Math.max(0, Math.min(3, Number(start.monthsCounted) || 0)),
    countedPrev: Boolean(start.inKpiMonth),
    contractCounted: Boolean(start.contractCounted),
  }
}

function trimEvent(e) {
  return { kind: e.kind, strength: e.strength, date: e.date, quote: String(e.quote || '').slice(0, 400), entryId: e.entryId ?? null }
}

/** Решение по одному лиду: чистая часть, без базы. Возвращает документ lead_month. */
function computeLeadMonth({ clientId, client, entries, month, asOf, base, runId }) {
  const input = A.buildLeadMonthInput(client, entries, { month, asOf, state: base })
  const d = decideLeadMonth(input)
  return {
    clientId,
    month,
    qualified: d.qualified,
    review: d.review,
    rule: d.rule,
    reason: d.reason,
    events: d.events.slice(0, 40).map(trimEvent),
    ignored: d.ignored.slice(0, 40).map(trimEvent),
    ignoredCount: d.ignored.length,
    stage: input.stage,
    waitStatus: input.waitStatus,
    asOf,
    stateBefore: base,
    stateAfter: d.state,
    rulesVersion: RULES_VERSION,
    runId,
  }
}

async function runLeadMonth(db, opts = {}) {
  const month = String(opts.month || '')
  if (!/^\d{4}-\d{2}$/.test(month) || month <= START_MONTH) {
    throw httpError(400, 'BAD_MONTH', `Расчёт возможен с ${A.nextMonth(START_MONTH)}`)
  }
  const maxReads = Number(opts.maxReads) || RUN_READ_LIMIT
  const now = opts.now ? opts.now() : new Date()
  const ctx = { reads: 0, writes: 0 }
  const read = (n) => {
    ctx.reads += n
  }
  const timeUp = () => Boolean(opts.deadlineMs) && Date.now() > opts.deadlineMs
  const jobs = db.collection('job_runs')
  const pointerRef = jobs.doc(`active_${month}`)

  const pointer = await pointerRef.get()
  read(1)
  let runId = opts.runId || (pointer.exists ? pointer.data().runId : null)
  let job = null
  if (runId) {
    const snap = await jobs.doc(runId).get()
    read(1)
    const d = snap.exists ? snap.data() : null
    if (d && d.kind === 'lead-month' && d.month === month && d.status !== 'done') job = d
    else runId = null
  }

  if (!job) {
    let asOf = String(opts.asOf || A.tashkentDate(now))
    const lock = await db.collection('kpi_month_lock').doc(month).get()
    read(1)
    const lockedAt = lock.exists && lock.data().locked ? A.tashkentDate(lock.data().lockedAt) : null
    if (!opts.asOf && lockedAt && lockedAt < asOf) asOf = lockedAt

    if (month === A.nextMonth(START_MONTH)) {
      const any = await db.collection('lead_kpi_state').limit(1).get()
      read(1)
      if (any.empty) {
        throw httpError(400, 'NO_START_COUNTERS', 'Стартовые счётчики не заполнены: декабрь не считаем')
      }
    }

    const cursorSnap = await jobs.doc('ingest_cursor').get()
    read(1)
    const saved = cursorSnap.exists ? cursorSnap.data()[`m${month}`] : null
    runId = `lm-${month}-${now.getTime()}-${crypto.randomBytes(3).toString("hex")}`
    job = {
      kind: 'lead-month',
      month,
      asOf,
      status: 'running',
      phase: 'ingest',
      ingest: saved ? { ms: saved.ms, id: saved.id } : { ms: A.monthStartMs(month), id: '' },
      incremental: Boolean(saved),
      touched: [],
      stateScan: { afterId: null, ids: [], done: false },
      queue: null,
      index: 0,
      counters: { entries: 0, skippedEntries: 0, decided: 0, qualified: 0, review: 0, notQualified: 0, needsStart: 0, needsPrev: 0, missing: 0 },
      needsStartIds: [],
      needsPrevIds: [],
      startedAt: now.toISOString(),
      startedBy: opts.uid || null,
      slices: 0,
      readsTotal: 0,
      writesTotal: 0,
      error: null,
    }
  }
  job.slices = (job.slices || 0) + 1
  job.status = 'running'
  job.error = null
  const touched = new Set(job.touched || [])

  const save = async () => {
    job.touched = [...touched]
    job.readsTotal = (job.readsTotal || 0) + (ctx.reads - (job._savedReads || 0))
    job._savedReads = ctx.reads
    job.writesTotal = (job.writesTotal || 0) + (ctx.writes - (job._savedWrites || 0))
    job._savedWrites = ctx.writes
    const doc = { ...job }
    delete doc._savedReads
    delete doc._savedWrites
    await jobs.doc(runId).set({ ...doc, updatedAt: FieldValue.serverTimestamp() })
    await pointerRef.set({ runId, month, updatedAt: FieldValue.serverTimestamp() })
    ctx.writes += 2
  }

  const summary = (status) => ({
    ok: true,
    status,
    complete: status === 'done',
    runId,
    month,
    asOf: job.asOf,
    phase: job.phase,
    incremental: job.incremental,
    reads: ctx.reads,
    readsTotal: (job.readsTotal || 0) + (ctx.reads - (job._savedReads || 0)),
    writes: ctx.writes,
    slices: job.slices,
    counters: job.counters,
    needsStartCount: job.counters.needsStart,
    needsStartIds: job.needsStartIds.slice(0, 50),
    needsPrevCount: job.counters.needsPrev,
    processed: job.index,
    total: job.queue ? job.queue.length : null,
  })

  try {
    await save()

    // 1. Новые записи истории: разбираются один раз, хранятся в lead_events/{historyId}
    if (job.phase === 'ingest') {
      const endMs = A.dayAfterMs(job.asOf)
      for (;;) {
        const budget = maxReads - ctx.reads
        if (budget < 2 || timeUp()) {
          await save()
          return summary('partial')
        }
        const limit = Math.min(EVENTS_PAGE, budget)
        const snap = await db
          .collection('client_history')
          .where('createdAt', '>=', new Date(job.ingest.ms))
          .where('createdAt', '<', new Date(endMs))
          .orderBy('createdAt')
          .limit(limit)
          .get()
        read(Math.max(1, snap.size))
        const batch = db.batch()
        let last = null
        let fresh = 0
        for (const doc of snap.docs) {
          const data = doc.data() || {}
          const ms = A.toMillis(data.createdAt)
          if (ms === job.ingest.ms && doc.id <= job.ingest.id) continue
          last = { ms, id: doc.id }
          fresh += 1
          const entry = data.clientId ? A.entryFromHistory(doc.id, data) : null
          if (!entry) {
            job.counters.skippedEntries += 1
            continue
          }
          const parsed = extractEvents(entry).map(trimEvent)
          batch.set(db.collection('lead_events').doc(doc.id), {
            historyId: doc.id,
            clientId: String(data.clientId),
            ym: A.monthOf(entry.date),
            date: entry.date,
            createdAtMs: entry.createdAtMs,
            type: entry.type,
            text: entry.text,
            fromStage: entry.fromStage,
            toStage: entry.toStage,
            hash: hashOf(entry),
            events: parsed,
            runId,
            ingestedAt: FieldValue.serverTimestamp(),
          })
          ctx.writes += 1
          job.counters.entries += 1
          touched.add(String(data.clientId))
        }
        await batch.commit()
        if (last) job.ingest = last
        await save()
        if (snap.size < limit || fresh === 0) break
      }
      await jobs.doc('ingest_cursor').set({ [`m${month}`]: { ms: job.ingest.ms, id: job.ingest.id, asOf: job.asOf } }, { merge: true })
      ctx.writes += 1
      job.phase = 'decide'
      await save()
    }

    // 2. Очередь: лиды с новыми записями + все, у кого есть состояние
    if (job.phase === 'decide' && !job.queue) {
      while (!job.stateScan.done) {
        if (maxReads - ctx.reads < 2 || timeUp()) {
          await save()
          return summary('partial')
        }
        let q = db.collection('lead_kpi_state').orderBy(FieldPath.documentId())
        if (job.stateScan.afterId) q = q.startAfter(job.stateScan.afterId)
        const limit = Math.min(STATE_PAGE, maxReads - ctx.reads)
        const snap = await q.limit(limit).get()
        read(Math.max(1, snap.size))
        for (const d of snap.docs) job.stateScan.ids.push(d.id)
        if (snap.size) job.stateScan.afterId = snap.docs[snap.size - 1].id
        if (snap.size < limit) job.stateScan.done = true
        await save()
      }
      job.queue = [...new Set([...touched, ...job.stateScan.ids])].sort()
      job.stateScan = { afterId: null, ids: [], done: true }
      await save()
    }

    // 3. Решения по лидам
    if (job.phase === 'decide') {
      const monthStartDate = `${month}-01`
      const firstMonth = month === A.nextMonth(START_MONTH)
      while (job.index < job.queue.length) {
        const left = maxReads - ctx.reads
        if (left < 6 || timeUp()) {
          await save()
          return summary('partial')
        }
        const size = Math.max(1, Math.min(LEAD_CHUNK, Math.floor(left / 6), job.queue.length - job.index))
        const ids = job.queue.slice(job.index, job.index + size)
        const refs = [
          ...ids.map((id) => db.collection('clients').doc(id)),
          ...ids.map((id) => db.collection('lead_kpi_state').doc(id)),
        ]
        const snaps = await db.getAll(...refs)
        read(refs.length)
        const batch = db.batch()
        let done = 0
        for (let i = 0; i < ids.length; i++) {
          if (i > 0 && ctx.reads >= maxReads) break
          const id = ids[i]
          const clientSnap = snaps[i]
          const stSnap = snaps[ids.length + i]
          done += 1
          if (!clientSnap.exists) {
            job.counters.missing += 1
            continue
          }
          const client = clientSnap.data() || {}
          const st = stSnap.exists ? stSnap.data() || {} : null
          const createdDate = A.tashkentDate(client.createdAt) || (typeof client.openedDate === 'string' ? client.openedDate : null)
          const isNew = createdDate && createdDate >= monthStartDate
          let base = st?.before?.[month] || null
          if (!base && isNew) base = initialState()
          if (!base && st?.start && firstMonth) base = fromStart(st.start)
          if (!base) {
            if (firstMonth) {
              job.counters.needsStart += 1
              if (job.needsStartIds.length < 500) job.needsStartIds.push(id)
            } else {
              job.counters.needsPrev += 1
              if (job.needsPrevIds.length < 500) job.needsPrevIds.push(id)
            }
            continue
          }
          const evSnap = await db.collection('lead_events').where('clientId', '==', id).get()
          read(Math.max(1, evSnap.size))
          const entries = evSnap.docs
            .map((d) => d.data())
            .filter((e) => e.ym >= month && e.date <= job.asOf)
            .map((e) => ({
              id: e.historyId,
              date: e.date,
              createdAtMs: e.createdAtMs,
              type: e.type,
              text: e.text,
              fromStage: e.fromStage ?? null,
              toStage: e.toStage ?? null,
            }))
          const doc = computeLeadMonth({ clientId: id, client, entries, month, asOf: job.asOf, base, runId })
          batch.set(db.collection('lead_month').doc(`${id}_${month}`), { ...doc, computedAt: FieldValue.serverTimestamp() })
          batch.set(db.collection('lead_kpi_state').doc(id), {
            clientId: id,
            ...(st?.start ? { start: st.start } : {}),
            before: { ...(st?.before || {}), [month]: base, [A.nextMonth(month)]: doc.stateAfter },
            after: { ...(st?.after || {}), [month]: doc.stateAfter },
            updatedAt: FieldValue.serverTimestamp(),
          })
          ctx.writes += 2
          job.counters.decided += 1
          if (doc.qualified) job.counters.qualified += 1
          else if (doc.review) job.counters.review += 1
          else job.counters.notQualified += 1
        }
        await batch.commit()
        job.index += done
        await save()
      }
      job.phase = 'done'
    }

    job.status = 'done'
    job.finishedAt = now.toISOString()
    await save()
    await jobs.doc('last_success').set({
      runId,
      kind: 'lead-month',
      month,
      finishedAt: now.toISOString(),
      reads: job.readsTotal,
      writes: job.writesTotal,
      decided: job.counters.decided,
    })
    await pointerRef.set({ runId: null, doneRunId: runId, month, updatedAt: FieldValue.serverTimestamp() })
    ctx.writes += 2
    return summary('done')
  } catch (err) {
    const quota = isQuotaError(err)
    try {
      job.status = quota ? 'interrupted' : 'error'
      job.error = String(err?.message || err).slice(0, 500)
      job.errorAt = now.toISOString()
      await save()
    } catch {
      /* база недоступна: ошибка уйдёт вызывающему */
    }
    const out = err instanceof Error ? err : new Error(String(err))
    out.runId = runId
    out.reads = ctx.reads
    out.quota = quota
    throw out
  }
}

/** Сколько чтений займёт месяц: считаем агрегатами (count), сами документы не читаем. */
async function estimateLeadMonth(db, month, opts = {}) {
  const now = opts.now ? opts.now() : new Date()
  const asOf = String(opts.asOf || A.tashkentDate(now))
  const count = async (q) => {
    if (typeof q.count !== 'function') return null
    const snap = await q.count().get()
    return snap.data().count
  }
  const history = await count(
    db
      .collection('client_history')
      .where('createdAt', '>=', new Date(A.monthStartMs(month)))
      .where('createdAt', '<', new Date(A.dayAfterMs(asOf))),
  )
  const clients = await count(db.collection('clients'))
  const states = await count(db.collection('lead_kpi_state'))
  if (history == null || clients == null || states == null) {
    throw httpError(501, 'NO_COUNT', 'Агрегатный подсчёт недоступен')
  }
  const touchedMax = Math.min(history, clients)
  const leads = states + touchedMax
  const ingest = history
  const scan = Math.max(1, states)
  const perLead = 2 * leads
  const events = history + leads
  const total = ingest + scan + perLead + events
  return {
    ok: true,
    month,
    asOf,
    counts: { clients, history, states },
    leadsUpperBound: leads,
    reads: { ingest, stateScan: scan, clientsAndStates: perLead, eventsPerLead: events, total },
    runsOfLimit: Math.max(1, Math.ceil(total / RUN_READ_LIMIT)),
    limitPerRun: RUN_READ_LIMIT,
    note: 'Верхняя оценка. Подсчёт самим агрегатом стоит около одного чтения на 1000 документов.',
  }
}

/** Стартовые счётчики на конец ноября 2026, вводит начальник. */
async function saveStartCounters(db, { items, uid, now }) {
  if (!Array.isArray(items) || !items.length) throw httpError(400, 'NO_ITEMS', 'Нет лидов для сохранения')
  if (items.length > 400) throw httpError(400, 'TOO_MANY', 'Не больше 400 лидов за раз')
  const batch = db.batch()
  const seen = new Set()
  for (const raw of items) {
    const clientId = String(raw.clientId || '').trim()
    const monthsCounted = Number(raw.monthsCounted)
    if (!clientId || seen.has(clientId)) throw httpError(400, 'BAD_ITEM', 'Лид не указан или повторяется')
    if (!Number.isInteger(monthsCounted) || monthsCounted < 0 || monthsCounted > 3) {
      throw httpError(400, 'BAD_MONTHS', 'Засчитано месяцев: от 0 до 3')
    }
    seen.add(clientId)
    batch.set(db.collection('lead_kpi_state').doc(clientId), {
      clientId,
      start: {
        month: START_MONTH,
        monthsCounted,
        inKpiMonth: Boolean(raw.inKpiMonth),
        contractCounted: Boolean(raw.contractCounted),
        by: uid || null,
        at: (now ? now() : new Date()).toISOString(),
      },
      before: {},
      after: {},
      updatedAt: FieldValue.serverTimestamp(),
    })
  }
  await batch.commit()
  return { ok: true, saved: items.length }
}

/** Страница лидов для экрана стартовых счётчиков (читаются порциями). */
async function listStartCandidates(db, { afterId, limit } = {}) {
  const size = Math.max(1, Math.min(300, Number(limit) || 200))
  let q = db.collection('clients').orderBy(FieldPath.documentId())
  if (afterId) q = q.startAfter(String(afterId))
  const snap = await q.limit(size).get()
  const cutoff = `${A.nextMonth(START_MONTH)}-01`
  const rows = []
  for (const d of snap.docs) {
    const c = d.data() || {}
    if (CLOSED_STAGES.has(c.stage)) continue
    const created = A.tashkentDate(c.createdAt) || (typeof c.openedDate === 'string' ? c.openedDate : null)
    if (created && created >= cutoff) continue
    rows.push({ id: d.id, name: c.name || '', stage: c.stage || '', assignedToName: c.assignedToName || '' })
  }
  let states = []
  if (rows.length) states = await db.getAll(...rows.map((r) => db.collection('lead_kpi_state').doc(r.id)))
  const leads = rows.map((r, i) => {
    const s = states[i]?.exists ? states[i].data().start : null
    return { ...r, start: s ? { monthsCounted: s.monthsCounted, inKpiMonth: s.inKpiMonth, contractCounted: s.contractCounted } : null }
  })
  return {
    ok: true,
    leads,
    nextAfterId: snap.size === size ? snap.docs[snap.size - 1].id : null,
    reads: Math.max(1, snap.size) + rows.length,
  }
}

/** Состояние ночного расчёта: красная полоса, если успешного запуска не было больше 26 часов. */
async function leadJobHealth(db, opts = {}) {
  const now = opts.now ? opts.now() : new Date()
  const snap = await db.collection('job_runs').doc('last_success').get()
  if (!snap.exists) return { ok: true, everSucceeded: false, stale: false, hours: null, lastSuccessAt: null }
  const at = snap.data().finishedAt
  const hours = (now.getTime() - Date.parse(at)) / 3600000
  return { ok: true, everSucceeded: true, stale: hours > STALE_HOURS, hours: Math.round(hours * 10) / 10, lastSuccessAt: at, lastMonth: snap.data().month }
}

/** Уведомление админам и начальникам, не чаще раза в сутки. */
async function notifyStaleLeadJob(db, health, opts = {}) {
  if (!health.stale) return { notified: 0 }
  const now = opts.now ? opts.now() : new Date()
  const day = A.tashkentDate(now)
  const users = await db.collection('users').limit(200).get()
  let notified = 0
  for (const u of users.docs) {
    const d = u.data() || {}
    if (d.isActive === false) continue
    if (d.role !== 'admin' && d.role !== 'head' && d.position !== 'head') continue
    const ref = db.collection('notifications').doc(`lead-job-stale-${day}-${u.id}`)
    const doc = {
      userId: u.id,
      type: 'lead_job_stale',
      title: 'Расчёт KPI-лидов давно не выполнялся',
      body: `Последний успешный запуск был ${Math.round(health.hours)} ч назад. Откройте KPI и запустите расчёт.`,
      read: false,
      createdAt: FieldValue.serverTimestamp(),
    }
    try {
      if (typeof ref.create === 'function') await ref.create(doc)
      else await ref.set(doc)
      notified += 1
    } catch (err) {
      if (!/ALREADY_EXISTS|already exists/i.test(String(err?.message || err))) throw err
    }
  }
  return { notified }
}

module.exports = {
  START_MONTH,
  RUN_READ_LIMIT,
  STALE_HOURS,
  isQuotaError,
  computeLeadMonth,
  runLeadMonth,
  estimateLeadMonth,
  saveStartCounters,
  listStartCandidates,
  leadJobHealth,
  notifyStaleLeadJob,
}
