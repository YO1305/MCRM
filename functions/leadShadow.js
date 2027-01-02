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
const { decideLeadMonth, extractEvents, initialState, WAIT_STATUSES, FULL_PAUSE } = require('../shared/leadRules.cjs')
const { leadCategories } = require('../shared/kpiRules.cjs')
const A = require('./leadMonthInput.js')

const START_MONTH = '2026-11'
const RUN_READ_LIMIT = 5000
const STALE_HOURS = 26
const RULES_VERSION = 'lead-rules-v3'
const CLOSED_STAGES = new Set(['rejected', 'failed', 'abandoned'])
const EVENTS_PAGE = 300
const STATE_PAGE = 400
const LEAD_CHUNK = 20
const LOCK_STALE_MS = 5 * 60 * 1000
const VISIT_LOOKBACK_MS = 90 * 24 * 3600 * 1000
const PER_LEAD_READS = 8
// lead_events хранит историю только с первого рассчитанного месяца; что было раньше, ищем в client_history один раз
const INGEST_FROM_MONTH = A.nextMonth(START_MONTH)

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

/** Менеджер на конец месяца: история передач не хранится, поэтому точно его знаем только пока месяц идёт. */
function managerOf(client, month, calcDate) {
  const exact = calcDate <= A.monthEndDate(month)
  return {
    id: client.assignedTo || null,
    name: client.assignedToName || '',
    exact,
    note: exact
      ? null
      : 'Менеджер на конец месяца восстановить нельзя: история передач не хранится, взят текущий менеджер лида',
  }
}

function categoryOf(client) {
  const categories = leadCategories(client)
  return { category: categories[0] || 'unset', categories }
}

/** Решение по одному лиду: чистая часть, без базы. Возвращает документ lead_month. */
function computeLeadMonth({ clientId, client, entries, priorEntries, priorContract, month, asOf, base, runId, manual, calcDate }) {
  const input = A.buildLeadMonthInput(client, entries, { month, asOf, state: base })
  if (priorEntries?.length) input.priorHistory = priorEntries
  if (priorContract) input.priorContract = priorContract
  if (manual) input.manual = manual.decision === 'exclude' ? 'exclude' : 'include'
  const d = decideLeadMonth(input)
  return {
    clientId,
    clientName: client.name || '',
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
    manager: managerOf(client, month, calcDate || A.tashkentDate(new Date())),
    ...categoryOf(client),
    manual: manual
      ? { decision: manual.decision, reason: manual.reason, by: manual.by, byName: manual.byName || '', at: manual.at }
      : null,
    asOf,
    stateBefore: base,
    stateAfter: d.state,
    rulesVersion: RULES_VERSION,
    runId,
  }
}

/** Записи lead_events -> вход правил. Визиты, записанные до 90 дней до месяца, тоже берутся. */
function entriesForMonth(eventDocs, month, asOf) {
  const visitFrom = A.monthStartMs(month) - VISIT_LOOKBACK_MS
  return eventDocs
    .filter((e) => (e.ym >= month || (e.type === 'visit' && e.createdAtMs >= visitFrom)) && e.date <= asOf)
    .map((e) => ({
      id: e.historyId,
      date: e.date,
      createdAtMs: e.createdAtMs,
      type: e.type,
      text: e.text,
      fromStage: e.fromStage ?? null,
      toStage: e.toStage ?? null,
    }))
}

/** Записи до месяца (для поиска подписанного договора); stage и пауза по ним не считаются. */
function priorEntriesOf(eventDocs, month) {
  return eventDocs
    .filter((e) => e.ym < month)
    .map((e) => ({ id: e.historyId, date: e.date, createdAtMs: e.createdAtMs, type: e.type, text: e.text, fromStage: e.fromStage ?? null, toStage: e.toStage ?? null }))
}

/**
 * Договор, подписанный до первого рассчитанного месяца: читаем историю лида один раз
 * (client_history по clientId, без составного индекса) и сохраняем результат в lead_kpi_state.priorContract.
 */
async function findPriorContract(db, clientId, read) {
  const cutoffMs = A.monthStartMs(INGEST_FROM_MONTH)
  const snap = await db.collection('client_history').where('clientId', '==', clientId).get()
  read(Math.max(1, snap.size))
  let found = null
  for (const doc of snap.docs) {
    const data = doc.data() || {}
    const ms = A.toMillis(data.createdAt)
    if (ms == null || ms >= cutoffMs) continue
    const entry = A.entryFromHistory(doc.id, data)
    if (!entry) continue
    for (const e of extractEvents(entry)) {
      if ((e.kind === 'contract_signed' || e.kind === 'deal') && (!found || e.date < found)) found = e.date
    }
  }
  return { date: found, checkedAt: new Date().toISOString() }
}

function baseStateFor({ st, client, month }) {
  const createdDate = A.tashkentDate(client.createdAt) || (typeof client.openedDate === 'string' ? client.openedDate : null)
  const isNew = createdDate && createdDate >= `${month}-01`
  let base = st?.before?.[month] || null
  if (!base && isNew) base = initialState()
  if (!base && st?.start && month === A.nextMonth(START_MONTH)) base = fromStart(st.start)
  return base
}

function isAlreadyExists(err) {
  return err?.code === 6 || /ALREADY_EXISTS|already exists/i.test(String(err?.message || err))
}

async function acquireMonthLock(db, month, now, read) {
  const ref = db.collection('job_runs').doc(`lock_${month}`)
  const snap = await ref.get()
  read(1)
  const nowMs = now.getTime()
  const busy = () =>
    httpError(409, 'ALREADY_RUNNING', `Расчёт ${month} уже идёт. Подождите или повторите через 5 минут, если он завис.`)
  const doc = { month, heartbeatMs: nowMs, startedAt: now.toISOString() }
  if (snap.exists) {
    if (nowMs - Number(snap.data().heartbeatMs || 0) < LOCK_STALE_MS) throw busy()
    await ref.set(doc)
  } else {
    try {
      await ref.create(doc)
    } catch (err) {
      if (isAlreadyExists(err)) throw busy()
      throw err
    }
  }
  return {
    beat: (ms) => ref.set({ ...doc, heartbeatMs: ms }),
    release: async () => {
      try {
        await ref.delete()
      } catch {
        /* зависшая блокировка снимется сама через 5 минут */
      }
    },
  }
}

async function closedMonths(db, months, read) {
  if (!months.length) return []
  const snaps = await db.getAll(...months.map((m) => db.collection('job_runs').doc(`closed_${m}`)))
  read(months.length)
  return months.filter((_, i) => snaps[i].exists && snaps[i].data().closed !== false)
}

function monthsAfter(month, now) {
  const out = []
  const last = A.tashkentDate(now).slice(0, 7)
  for (let m = A.nextMonth(month); m <= last && out.length < 24; m = A.nextMonth(m)) out.push(m)
  return out
}

function sameState(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null)
}

async function runLeadMonth(db, opts = {}) {
  const month = String(opts.month || '')
  if (!/^\d{4}-\d{2}$/.test(month) || month <= START_MONTH) {
    throw httpError(400, 'BAD_MONTH', `Расчёт возможен с ${A.nextMonth(START_MONTH)}`)
  }
  const now = opts.now ? opts.now() : new Date()
  const lockReads = { n: 0 }
  const closed = await closedMonths(db, [month], (n) => {
    lockReads.n += n
  })
  if (closed.length) throw httpError(409, 'MONTH_CLOSED', `Месяц ${month} закрыт, пересчёт невозможен`)
  const lock = await acquireMonthLock(db, month, now, (n) => {
    lockReads.n += n
  })
  try {
    return await runLeadMonthLocked(db, { ...opts, month }, lock, now, lockReads.n)
  } finally {
    await lock.release()
  }
}

async function runLeadMonthLocked(db, opts, lock, now, prepaidReads) {
  const month = opts.month
  const maxReads = Number(opts.maxReads) || RUN_READ_LIMIT
  const ctx = { reads: prepaidReads || 0, writes: 0 }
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
    const monthLock = await db.collection('kpi_month_lock').doc(month).get()
    read(1)
    const lockedAt = monthLock.exists && monthLock.data().locked ? A.tashkentDate(monthLock.data().lockedAt) : null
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
    runId = `lm-${month}-${now.getTime()}-${crypto.randomBytes(3).toString('hex')}`
    const closedLater = await closedMonths(db, monthsAfter(month, now), read)
    job = {
      kind: 'lead-month',
      month,
      asOf,
      status: 'running',
      phase: saved ? 'ingest' : 'visits',
      visits: { ms: A.monthStartMs(month) - VISIT_LOOKBACK_MS, id: '', scan: false, afterId: null },
      closedLater,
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
    await lock.beat(now.getTime())
    ctx.writes += 3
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

    const storeEntry = (batch, doc, data) => {
      const entry = data.clientId ? A.entryFromHistory(doc.id, data) : null
      if (!entry) {
        job.counters.skippedEntries += 1
        return false
      }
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
        events: extractEvents(entry).map(trimEvent),
        runId,
        ingestedAt: FieldValue.serverTimestamp(),
      })
      ctx.writes += 1
      job.counters.entries += 1
      touched.add(String(data.clientId))
      return true
    }

    // 0. Приезды клиента, записанные до 90 дней до начала месяца (дата приезда может быть в месяце)
    if (job.phase === 'visits') {
      const fromMs = A.monthStartMs(month) - VISIT_LOOKBACK_MS
      const toMs = A.monthStartMs(month)
      for (;;) {
        const budget = maxReads - ctx.reads
        if (budget < 2 || timeUp()) {
          await save()
          return summary('partial')
        }
        const limit = Math.min(EVENTS_PAGE, budget)
        let snap
        if (!job.visits.scan) {
          try {
            snap = await db
              .collection('client_history')
              .where('type', '==', 'visit')
              .where('createdAt', '>=', new Date(job.visits.ms))
              .where('createdAt', '<', new Date(toMs))
              .orderBy('createdAt')
              .limit(limit)
              .get()
          } catch (err) {
            if (!/FAILED_PRECONDITION|requires an index|index/i.test(String(err?.message || err))) throw err
            job.visits = { ms: fromMs, id: '', scan: true, afterId: null }
            continue
          }
        } else {
          let q = db.collection('client_history').where('type', '==', 'visit').orderBy(FieldPath.documentId())
          if (job.visits.afterId) q = q.startAfter(job.visits.afterId)
          snap = await q.limit(limit).get()
        }
        read(Math.max(1, snap.size))
        const batch = db.batch()
        let last = null
        let fresh = 0
        for (const doc of snap.docs) {
          const data = doc.data() || {}
          const ms = A.toMillis(data.createdAt)
          if (job.visits.scan) {
            last = { afterId: doc.id }
            fresh += 1
            if (ms == null || ms < fromMs || ms >= toMs) continue
          } else {
            if (ms === job.visits.ms && doc.id <= job.visits.id) continue
            last = { ms, id: doc.id }
            fresh += 1
          }
          storeEntry(batch, doc, data)
        }
        await batch.commit()
        if (last) job.visits = { ...job.visits, ...last }
        await save()
        if (snap.size < limit || fresh === 0) break
      }
      job.phase = 'ingest'
      await save()
    }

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
          storeEntry(batch, doc, data)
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
        if (left < PER_LEAD_READS || timeUp()) {
          await save()
          return summary('partial')
        }
        const size = Math.max(1, Math.min(LEAD_CHUNK, Math.floor(left / PER_LEAD_READS), job.queue.length - job.index))
        const ids = job.queue.slice(job.index, job.index + size)
        const refs = [
          ...ids.map((id) => db.collection('clients').doc(id)),
          ...ids.map((id) => db.collection('lead_kpi_state').doc(id)),
          ...ids.map((id) => db.collection('lead_manual').doc(`${id}_${month}`)),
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
          const manualSnap = snaps[ids.length * 2 + i]
          const manual = manualSnap.exists ? manualSnap.data() : null
          const base = baseStateFor({ st, client, month })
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
          const evDocs = evSnap.docs.map((d) => d.data())
          const entries = entriesForMonth(evDocs, month, job.asOf)
          const priorEntries = priorEntriesOf(evDocs, month)
          const common = { clientId: id, client, entries, priorEntries, month, asOf: job.asOf, base, runId, manual, calcDate: A.tashkentDate(now) }
          let priorCache = st?.priorContract || null
          let doc = computeLeadMonth({ ...common, priorContract: priorCache?.date || null })
          const createdDate = A.tashkentDate(client.createdAt) || (typeof client.openedDate === 'string' ? client.openedDate : null)
          const hasOldHistory = !createdDate || createdDate < `${INGEST_FROM_MONTH}-01`
          if (!priorCache && hasOldHistory && doc.rule !== 'closed' && doc.rule !== 'manual') {
            priorCache = await findPriorContract(db, id, read)
            if (priorCache.date) doc = computeLeadMonth({ ...common, priorContract: priorCache.date })
          }
          batch.set(db.collection('lead_month').doc(`${id}_${month}`), { ...doc, computedAt: FieldValue.serverTimestamp() })
          batch.set(db.collection('lead_kpi_state').doc(id), {
            clientId: id,
            ...(st?.start ? { start: st.start } : {}),
            ...(priorCache ? { priorContract: priorCache } : {}),
            before: { ...(st?.before || {}), [month]: base, [A.nextMonth(month)]: doc.stateAfter },
            after: { ...(st?.after || {}), [month]: doc.stateAfter },
            updatedAt: FieldValue.serverTimestamp(),
          })
          ctx.writes += 2
          if (st?.after?.[month] && !sameState(st.after[month], doc.stateAfter)) {
            for (const later of Object.keys(st.after || {})) {
              if (later > month && !(job.closedLater || []).includes(later)) {
                batch.set(
                  db.collection('lead_month').doc(`${id}_${later}`),
                  { needsRecalc: true, needsRecalcReason: `Пересчитан ${month}: состояние после него изменилось` },
                  { merge: true },
                )
                ctx.writes += 1
              }
            }
          }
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

async function countOf(q) {
  if (typeof q.count !== 'function') return null
  const snap = await q.count().get()
  return snap.data().count
}

/** Сколько чтений займёт месяц: считаем агрегатами (count), сами документы не читаем. */
async function estimateLeadMonth(db, month, opts = {}) {
  const now = opts.now ? opts.now() : new Date()
  const asOf = String(opts.asOf || A.tashkentDate(now))
  const history = await countOf(
    db
      .collection('client_history')
      .where('createdAt', '>=', new Date(A.monthStartMs(month)))
      .where('createdAt', '<', new Date(A.dayAfterMs(asOf))),
  )
  const clients = await countOf(db.collection('clients'))
  const states = await countOf(db.collection('lead_kpi_state'))
  if (history == null || clients == null || states == null) {
    throw httpError(501, 'NO_COUNT', 'Агрегатный подсчёт недоступен')
  }
  let visits = 0
  try {
    visits =
      (await countOf(
        db
          .collection('client_history')
          .where('type', '==', 'visit')
          .where('createdAt', '>=', new Date(A.monthStartMs(month) - VISIT_LOOKBACK_MS))
          .where('createdAt', '<', new Date(A.monthStartMs(month))),
      )) || 0
  } catch {
    visits = 0
  }
  let priorContracts = 0
  try {
    const older = await countOf(db.collection('client_history').where('createdAt', '<', new Date(A.monthStartMs(INGEST_FROM_MONTH))))
    priorContracts = older || 0
  } catch {
    priorContracts = 0
  }
  const touchedMax = Math.min(history + visits, clients)
  const leads = states + touchedMax
  const ingest = history + visits
  const scan = Math.max(1, states)
  const perLead = 3 * leads
  const events = history + visits + leads
  const total = ingest + scan + perLead + events + priorContracts
  return {
    ok: true,
    month,
    asOf,
    counts: { clients, history, states, visitsBefore: visits, historyBeforeIngest: priorContracts },
    leadsUpperBound: leads,
    reads: { ingest, stateScan: scan, clientsStatesManual: perLead, eventsPerLead: events, priorContracts, total },
    runsOfLimit: Math.max(1, Math.ceil(total / RUN_READ_LIMIT)),
    limitPerRun: RUN_READ_LIMIT,
    note: 'Верхняя оценка. Поиск договоров, подписанных до первого месяца, читает старую историю лидов один раз (priorContracts), результат сохраняется. Подсчёт самим агрегатом стоит около одного чтения на 1000 документов.',
  }
}

/** Месяцы после стартового, по которым уже есть расчёт. */
async function calculatedMonths(db, now) {
  const out = []
  for (const m of [A.nextMonth(START_MONTH), ...monthsAfter(A.nextMonth(START_MONTH), now)]) {
    if (m > A.tashkentDate(now).slice(0, 7)) break
    const snap = await db.collection('lead_month').where('month', '==', m).limit(1).get()
    if (!snap.empty) out.push(m)
  }
  return out
}

/** Стартовые счётчики на конец ноября 2026, вводит начальник. */
async function saveStartCounters(db, { items, uid, now, confirmRecalc }) {
  if (!Array.isArray(items) || !items.length) throw httpError(400, 'NO_ITEMS', 'Нет лидов для сохранения')
  if (items.length > 400) throw httpError(400, 'TOO_MANY', 'Не больше 400 лидов за раз')
  const clock = now ? now() : new Date()
  const done = await calculatedMonths(db, clock)
  if (done.length && !confirmRecalc) {
    throw httpError(409, 'MONTH_CALCULATED', `Месяц уже рассчитан (${done.join(', ')}). После изменения счётчиков расчёт этих лидов нужно повторить.`)
  }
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
        at: clock.toISOString(),
      },
      before: {},
      after: {},
      updatedAt: FieldValue.serverTimestamp(),
    })
  }
  await batch.commit()

  let flagged = 0
  if (done.length) {
    const closed = await closedMonths(db, done, () => {})
    const open = done.filter((m) => !closed.includes(m))
    const refs = []
    for (const id of seen) for (const m of open) refs.push(db.collection('lead_month').doc(`${id}_${m}`))
    for (let i = 0; i < refs.length; i += 300) {
      const chunk = refs.slice(i, i + 300)
      const snaps = await db.getAll(...chunk)
      const fix = db.batch()
      snaps.forEach((snap, j) => {
        if (!snap.exists) return
        fix.set(chunk[j], { needsRecalc: true, needsRecalcReason: 'Изменены стартовые счётчики' }, { merge: true })
        flagged += 1
      })
      await fix.commit()
    }
  }
  return { ok: true, saved: items.length, flaggedForRecalc: flagged, calculatedMonths: done }
}

/** Страница лидов для экрана стартовых счётчиков (читаются порциями). */
async function listStartCandidates(db, { afterId, limit, now } = {}) {
  const size = Math.max(1, Math.min(300, Number(limit) || 200))
  let q = db.collection('clients').orderBy(FieldPath.documentId())
  if (afterId) q = q.startAfter(String(afterId))
  const snap = await q.limit(size).get()
  const cutoff = `${A.nextMonth(START_MONTH)}-01`
  const rows = []
  for (const d of snap.docs) {
    const c = d.data() || {}
    const created = A.tashkentDate(c.createdAt) || (typeof c.openedDate === 'string' ? c.openedDate : null)
    if (created && created >= cutoff) continue
    const closed = CLOSED_STAGES.has(c.stage)
    if (closed) {
      // дата закрытия не хранится: берём дату последнего обновления, закрытые до декабря не показываем
      const touched = A.tashkentDate(c.updatedAt)
      if (touched && touched < cutoff) continue
    }
    rows.push({ id: d.id, name: c.name || '', stage: c.stage || '', closed, assignedToName: c.assignedToName || '' })
  }
  let states = []
  if (rows.length) states = await db.getAll(...rows.map((r) => db.collection('lead_kpi_state').doc(r.id)))
  const leads = rows.map((r, i) => {
    const s = states[i]?.exists ? states[i].data().start : null
    return { ...r, start: s ? { monthsCounted: s.monthsCounted, inKpiMonth: s.inKpiMonth, contractCounted: s.contractCounted } : null }
  })
  const out = {
    ok: true,
    leads,
    nextAfterId: snap.size === size ? snap.docs[snap.size - 1].id : null,
    reads: Math.max(1, snap.size) + rows.length,
  }
  if (!afterId) out.calculatedMonths = await calculatedMonths(db, now ? now() : new Date())
  return out
}

/**
 * Состояние ночного расчёта. Красная полоса и уведомление работают только когда ночной запуск
 * включён (job_runs/nightly_config.enabled). Пока он выключен, stale всегда false.
 */
async function leadJobHealth(db, opts = {}) {
  const now = opts.now ? opts.now() : new Date()
  const cfg = await db.collection('job_runs').doc('nightly_config').get()
  const nightlyEnabled = Boolean(cfg.exists && cfg.data().enabled === true)
  const snap = await db.collection('job_runs').doc('last_success').get()
  if (!snap.exists) return { ok: true, nightlyEnabled, everSucceeded: false, stale: false, hours: null, lastSuccessAt: null }
  const at = snap.data().finishedAt
  const hours = (now.getTime() - Date.parse(at)) / 3600000
  return {
    ok: true,
    nightlyEnabled,
    everSucceeded: true,
    stale: nightlyEnabled && hours > STALE_HOURS,
    hours: Math.round(hours * 10) / 10,
    lastSuccessAt: at,
    lastMonth: snap.data().month,
  }
}

/** Уведомление админам и начальникам, не чаще раза в сутки. */
async function notifyStaleLeadJob(db, health, opts = {}) {
  if (!health.stale || !health.nightlyEnabled) return { notified: 0 }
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
      await ref.create(doc)
      notified += 1
    } catch (err) {
      if (!isAlreadyExists(err)) throw err
    }
  }
  return { notified }
}

/** Пересчёт лида с месяца fromMonth и дальше по уже рассчитанным месяцам (состояние переходит вперёд). */
async function recomputeLeadChain(db, { clientId, fromMonth, now, runId }) {
  const clientRef = db.collection('clients').doc(clientId)
  const stRef = db.collection('lead_kpi_state').doc(clientId)
  const [clientSnap, stSnap] = await db.getAll(clientRef, stRef)
  if (!clientSnap.exists) throw httpError(404, 'NO_CLIENT', 'Лид не найден')
  if (!stSnap.exists) throw httpError(409, 'NO_STATE', 'Для лида нет состояния: расчёт не выполнялся')
  const client = clientSnap.data() || {}
  const st = stSnap.data() || {}
  const evSnap = await db.collection('lead_events').where('clientId', '==', clientId).get()
  const events = evSnap.docs.map((d) => d.data())
  const before = { ...(st.before || {}) }
  const after = { ...(st.after || {}) }
  const calcDate = A.tashkentDate(now)
  let first = null
  let months = 0
  let prevAfter = null
  for (let m = fromMonth; months < 24; m = A.nextMonth(m)) {
    const mSnap = await db.collection('lead_month').doc(`${clientId}_${m}`).get()
    if (!mSnap.exists) break
    if (m !== fromMonth) {
      const closed = await closedMonths(db, [m], () => {})
      if (closed.length) break
    }
    const prev = mSnap.data()
    const base = m === fromMonth ? before[m] : prevAfter
    if (!base) throw httpError(409, 'NO_STATE', `Нет состояния на начало ${m}`)
    const manualSnap = await db.collection('lead_manual').doc(`${clientId}_${m}`).get()
    const manual = manualSnap.exists ? manualSnap.data() : null
    const doc = computeLeadMonth({
      clientId,
      client,
      entries: entriesForMonth(events, m, prev.asOf),
      priorEntries: priorEntriesOf(events, m),
      priorContract: st.priorContract?.date || null,
      month: m,
      asOf: prev.asOf,
      base,
      runId,
      manual,
      calcDate,
    })
    await db.collection('lead_month').doc(`${clientId}_${m}`).set({ ...doc, computedAt: FieldValue.serverTimestamp() })
    before[m] = base
    after[m] = doc.stateAfter
    before[A.nextMonth(m)] = doc.stateAfter
    prevAfter = doc.stateAfter
    if (!first) first = doc
    months += 1
  }
  if (!first) throw httpError(409, 'NOT_CALCULATED', 'Расчёт не выполнен: сначала запустите расчёт месяца')
  await stRef.set({ ...st, clientId, before, after, updatedAt: FieldValue.serverTimestamp() })
  return { doc: first, recomputedMonths: months }
}

/**
 * Ручное решение начальника. Хранится отдельно (lead_manual), пересчёт его не стирает.
 * decision: include | exclude | confirm_cycle (подтверждение нового цикла = засчитать).
 */
async function saveManualDecision(db, { clientId, month, decision, reason, uid, userName, now }) {
  const clock = now ? now() : new Date()
  const kind = String(decision || '')
  if (!['include', 'exclude', 'confirm_cycle'].includes(kind)) throw httpError(400, 'BAD_DECISION', 'Неизвестное решение')
  const why = String(reason || '').trim()
  if (why.length < 3) throw httpError(400, 'REASON_REQUIRED', 'Причина обязательна')
  if (!clientId || !/^\d{4}-\d{2}$/.test(String(month || '')) || month <= START_MONTH) {
    throw httpError(400, 'BAD_INPUT', 'Нужны лид и месяц')
  }
  const closed = await closedMonths(db, [month], () => {})
  if (closed.length) throw httpError(409, 'MONTH_CLOSED', `Месяц ${month} закрыт, менять решения нельзя`)
  const lock = await acquireMonthLock(db, month, clock, () => {})
  try {
    const mSnap = await db.collection('lead_month').doc(`${clientId}_${month}`).get()
    if (!mSnap.exists) throw httpError(409, 'NOT_CALCULATED', 'Расчёт не выполнен: сначала запустите расчёт месяца')
    const ref = db.collection('lead_manual').doc(`${clientId}_${month}`)
    const prevSnap = await ref.get()
    const entry = { kind, decision: kind === 'exclude' ? 'exclude' : 'include', reason: why, by: uid || null, byName: userName || '', at: clock.toISOString() }
    const log = [...(prevSnap.exists ? prevSnap.data().log || [] : []), entry].slice(-20)
    await ref.set({ clientId, month, ...entry, log })
    const { doc, recomputedMonths } = await recomputeLeadChain(db, { clientId, fromMonth: month, now: clock, runId: `manual-${clock.getTime()}` })
    return { ok: true, row: reviewRow(doc), recomputedMonths }
  } finally {
    await lock.release()
  }
}

const UNIFIED_STATUSES = ['Активный', 'Ждём клиента', 'Пассивный', 'На паузе', 'Закрыт']

/** Один статус вместо двух. Активный = событие за 14 дней. */
function unifiedStatus(doc) {
  if (CLOSED_STAGES.has(doc.stage)) return 'Закрыт'
  if (doc.waitStatus === FULL_PAUSE) return 'На паузе'
  if (WAIT_STATUSES.includes(doc.waitStatus)) return 'Ждём клиента'
  const end = A.monthEndDate(doc.month)
  const ref = doc.asOf && doc.asOf < end ? doc.asOf : end
  const last = (doc.events || []).map((e) => e.date).sort().pop()
  if (last) {
    const days = (Date.parse(ref) - Date.parse(last)) / 86400000
    if (days <= 14) return 'Активный'
  }
  return 'Пассивный'
}

function reviewRow(doc) {
  return {
    clientId: doc.clientId,
    name: doc.clientName || '',
    month: doc.month,
    manager: doc.manager || null,
    category: doc.category || 'unset',
    categories: doc.categories || [],
    qualified: Boolean(doc.qualified),
    review: doc.review || null,
    rule: doc.rule,
    reason: doc.reason,
    status: unifiedStatus(doc),
    prevQualified: Boolean(doc.stateBefore?.countedPrev),
    paidMonths: doc.stateAfter?.paidMonths ?? 0,
    cycle: doc.stateAfter?.cycle ?? 1,
    events: doc.events || [],
    ignored: doc.ignored || [],
    ignoredCount: doc.ignoredCount || 0,
    stage: doc.stage || null,
    waitStatus: doc.waitStatus || null,
    asOf: doc.asOf,
    manual: doc.manual || null,
    needsRecalc: Boolean(doc.needsRecalc),
    needsRecalcReason: doc.needsRecalcReason || null,
  }
}

/** Сводка по месяцу для экрана: был ли расчёт, закрыт ли месяц, лиды без стартового счётчика. */
async function reviewMeta(db, { month }) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw httpError(400, 'BAD_MONTH', 'Укажите месяц YYYY-MM')
  const pointer = await db.collection('job_runs').doc(`active_${month}`).get()
  const p = pointer.exists ? pointer.data() : {}
  const closedSnap = await db.collection('job_runs').doc(`closed_${month}`).get()
  const out = {
    ok: true,
    month,
    calculated: false,
    inProgress: Boolean(p.runId),
    closed: Boolean(closedSnap.exists && closedSnap.data().closed !== false),
    asOf: null,
    finishedAt: null,
    counters: null,
    needsStart: [],
    needsStartCount: 0,
    needsPrevCount: 0,
  }
  if (p.doneRunId) {
    const job = await db.collection('job_runs').doc(p.doneRunId).get()
    if (job.exists) {
      const j = job.data()
      out.calculated = true
      out.asOf = j.asOf
      out.finishedAt = j.finishedAt || null
      out.counters = j.counters || null
      out.needsStartCount = j.counters?.needsStart || 0
      out.needsPrevCount = j.counters?.needsPrev || 0
      const ids = (j.needsStartIds || []).slice(0, 200)
      if (ids.length) {
        const snaps = await db.getAll(...ids.map((id) => db.collection('clients').doc(id)))
        out.needsStart = snaps.map((s, i) => ({
          clientId: ids[i],
          name: s.exists ? s.data().name || '' : '',
          manager: s.exists ? s.data().assignedToName || '' : '',
          stage: s.exists ? s.data().stage || '' : '',
        }))
      }
    }
  }
  return out
}

async function reviewPage(db, { month, afterId, limit }) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw httpError(400, 'BAD_MONTH', 'Укажите месяц YYYY-MM')
  const size = Math.max(1, Math.min(300, Number(limit) || 200))
  let q = db.collection('lead_month').where('month', '==', month).orderBy(FieldPath.documentId())
  if (afterId) q = q.startAfter(String(afterId))
  const snap = await q.limit(size).get()
  return {
    ok: true,
    rows: snap.docs.map((d) => reviewRow(d.data())),
    nextAfterId: snap.size === size ? snap.docs[snap.size - 1].id : null,
    reads: Math.max(1, snap.size),
  }
}

module.exports = {
  START_MONTH,
  RUN_READ_LIMIT,
  STALE_HOURS,
  LOCK_STALE_MS,
  UNIFIED_STATUSES,
  isQuotaError,
  computeLeadMonth,
  runLeadMonth,
  estimateLeadMonth,
  saveStartCounters,
  listStartCandidates,
  leadJobHealth,
  notifyStaleLeadJob,
  saveManualDecision,
  recomputeLeadChain,
  unifiedStatus,
  reviewRow,
  reviewMeta,
  reviewPage,
}
