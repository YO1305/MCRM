'use strict'
/**
 * Адаптер: запись из базы -> вход для decideLeadMonth (shared/leadRules.cjs).
 * Чистые функции, без базы и без текущего времени.
 */

const TASHKENT_OFFSET_MS = 5 * 3600 * 1000
const PAUSE_RE = /^\s*на паузе/i
const PAUSE_LIFTED_RE = /^\s*пауза снята/i
const STATUS_CLEARED_RE = /^\s*статус снят/i
const STATUS_RE = /^\s*статус:\s*(.+?)\.\s*сами напишем/i

function toMillis(value) {
  if (value == null) return null
  if (typeof value.toMillis === 'function') return value.toMillis()
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? ms : null
  }
  if (typeof value.seconds === 'number') return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6)
  return null
}

/** Дата 'YYYY-MM-DD' по времени Ташкента. */
function tashkentDate(value) {
  const ms = toMillis(value)
  if (ms == null) return null
  return new Date(ms + TASHKENT_OFFSET_MS).toISOString().slice(0, 10)
}

function monthOf(date) {
  return String(date).slice(0, 7)
}

function nextMonth(month) {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

function monthEndDate(month) {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

/** Начало месяца по Ташкенту, в миллисекундах UTC. */
function monthStartMs(month) {
  const [y, m] = month.split('-').map(Number)
  return Date.UTC(y, m - 1, 1) - TASHKENT_OFFSET_MS
}

/** Начало следующих за датой суток по Ташкенту (исключающая граница). */
function dayAfterMs(date) {
  const [y, m, d] = date.split('-').map(Number)
  return Date.UTC(y, m - 1, d + 1) - TASHKENT_OFFSET_MS
}

/** Разбор текста записи wait_status: пауза / статус X / снят. */
function parseWaitText(text) {
  const t = String(text || '')
  if (PAUSE_LIFTED_RE.test(t) || STATUS_CLEARED_RE.test(t)) return { kind: 'cleared', status: null }
  if (PAUSE_RE.test(t)) return { kind: 'pause', status: 'На паузе' }
  const m = t.match(STATUS_RE)
  if (m) return { kind: 'status', status: m[1].trim() }
  return { kind: 'unknown', status: null }
}

/** Запись client_history -> запись для правил. createdAt в Ташкенте. */
function entryFromHistory(id, data) {
  const createdAtMs = toMillis(data.createdAt)
  const date = tashkentDate(data.createdAt)
  if (!date) return null
  return {
    id,
    date,
    createdAtMs,
    type: data.type || '',
    text: data.text || '',
    fromStage: data.fromStage ?? null,
    toStage: data.toStage ?? null,
  }
}

const byTime = (a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Этап на конец месяца из записей stage_change, а не сегодняшний. */
function stageAtMonthEnd(entries, monthEnd, currentStage) {
  const changes = entries.filter((e) => e.type === 'stage_change' && e.toStage).sort(byTime)
  const upto = changes.filter((e) => e.date <= monthEnd)
  if (upto.length) return upto[upto.length - 1].toStage
  const after = changes.find((e) => e.date > monthEnd)
  if (after) return after.fromStage || currentStage || null
  return currentStage || null
}

/**
 * Статус ожидания на конец месяца из последней записи wait_status.
 * Записи позже конца месяца месяц не меняют: пауза, поставленная в январе, на декабрь не влияет.
 * «Пауза снята» после конца месяца значит, что на конец месяца пауза была.
 */
function waitStatusAtMonthEnd(entries, monthEnd, currentWaitStatus) {
  const waits = entries.filter((e) => e.type === 'wait_status').sort(byTime)
  const upto = waits.filter((e) => e.date <= monthEnd)
  if (upto.length) return parseWaitText(upto[upto.length - 1].text).status
  const after = waits.find((e) => e.date > monthEnd)
  if (after) return PAUSE_LIFTED_RE.test(after.text) ? 'На паузе' : null
  return currentWaitStatus || null
}

/**
 * @param client { stage, waitStatus } — сегодняшние значения, нужны только если записей не было
 * @param entries записи из entryFromHistory, уже не позже asOf
 * @param o { month, asOf, state }
 */
function buildLeadMonthInput(client, entries, o) {
  const monthEnd = monthEndDate(o.month)
  const usable = entries.filter((e) => !o.asOf || e.date <= o.asOf)
  return {
    month: o.month,
    asOf: o.asOf,
    state: o.state,
    stage: stageAtMonthEnd(usable, monthEnd, client?.stage),
    waitStatus: waitStatusAtMonthEnd(usable, monthEnd, client?.waitStatus),
    history: usable.map((e) => ({
      id: e.id,
      date: e.date,
      type: e.type,
      text: e.text,
      fromStage: e.fromStage,
      toStage: e.toStage,
    })),
  }
}

module.exports = {
  toMillis,
  tashkentDate,
  monthOf,
  nextMonth,
  monthEndDate,
  monthStartMs,
  dayAfterMs,
  parseWaitText,
  entryFromHistory,
  stageAtMonthEnd,
  waitStatusAtMonthEnd,
  buildLeadMonthInput,
}
