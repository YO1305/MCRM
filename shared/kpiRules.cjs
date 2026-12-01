'use strict'

const KPI_RULES_VERSION = 2
const ABANDONED_SILENCE_DAYS = 10
const DEFAULT_MIN_MOMENTS = 3

const SKIP_TYPES = new Set(['created', 'system', 'auto'])
const STRONG_TYPES = new Set(['call', 'visit', 'samples_sent', 'stage_change', 'next_step'])
const SUBSTANCE_RE =
  /кп|коммерческ|прайс|каталог|образц|тз|техническ|спецификац|договор|сч[её]т|инвойс|артикул|созвон|звонок|визит|выкрас|плотн|ширин|отправ|предложени/i
const STRONG_TEXT_RE = /кп|коммерческ|прайс|образц|тз|договор|созвон|звонок|визит/i

const STEP_TYPE_LABELS = {
  note: 'комментарий по клиенту',
  call: 'итог звонка',
  sales_note: 'комментарий продаж',
  sales_assigned: 'передача в продажи',
  stage_change: 'сдвиг этапа',
  next_step: 'следующий шаг',
  visit: 'визит',
  samples_sent: 'отправка образцов',
}

const STAGE_ORDER = {
  contact: 10,
  negotiation: 20,
  proposal: 30,
  brief: 40,
  contract: 50,
  deal: 60,
  rejected: 90,
  failed: 91,
  abandoned: 92,
}

const EUROPE_CODES = new Set([
  'DE', 'FR', 'IT', 'ES', 'PL', 'NL', 'BE', 'AT', 'CH', 'GB', 'CZ', 'SE', 'NO',
  'FI', 'DK', 'PT', 'GR', 'RO', 'HU', 'BG', 'HR', 'SK', 'SI', 'LT', 'LV', 'EE',
  'IE', 'OTHER_EU',
])

const FINAL_STAGES = new Set(['deal', 'rejected', 'failed', 'abandoned'])

function isPauseText(value) {
  return String(value || '').toLowerCase().includes('на паузе')
}

function isWonStage(stage) {
  return String(stage || '') === 'deal'
}

function stageRank(stage) {
  const key = String(stage || '')
  if (key in STAGE_ORDER) return STAGE_ORDER[key]
  return 40
}

function isForwardStageChange(fromStage, toStage) {
  if (!toStage) return false
  if (!fromStage) return true
  return stageRank(toStage) > stageRank(fromStage)
}

function toDate(value) {
  if (value == null || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof value === 'string') {
    const isoDay = value.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return new Date(`${isoDay}T12:00:00+05:00`)
    const d = new Date(isoDay)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') {
      try {
        const d = value.toDate()
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
      } catch {
        return null
      }
    }
    const seconds = value.seconds ?? value._seconds
    if (typeof seconds === 'number') return new Date(seconds * 1000)
  }
  return null
}

function tashkentDay(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim().slice(0, 10)
  }
  const d = toDate(value)
  if (!d) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tashkent',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

function tashkentToday(today) {
  if (typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today)) return today
  return tashkentDay(today instanceof Date ? today : new Date())
}

function monthCutoffDay(month, today) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return ''
  const [y, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0))
  const end = `${y}-${String(m).padStart(2, '0')}-${String(last.getUTCDate()).padStart(2, '0')}`
  const todayStr = tashkentToday(today)
  if (todayStr.startsWith(month) && todayStr < end) return todayStr
  return end
}

function daysBetweenIso(from, to) {
  if (!from || from.length < 10 || !to || to.length < 10) return 0
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00+05:00`)
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00+05:00`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.round((b - a) / 86400000)
}

function isEuropeanCountry(countryCode) {
  return EUROPE_CODES.has(String(countryCode || ''))
}

function leadCategories(client) {
  const country = client?.country || ''
  if (isEuropeanCountry(country)) return ['europe']
  const list = Array.isArray(client?.products) ? client.products : []
  const cats = []
  if (list.includes('fabric')) cats.push('fabric')
  if (list.includes('finished')) cats.push('finished')
  if (cats.length) return cats
  const fromCats = (Array.isArray(client?.categories) ? client.categories : []).filter(
    (c) => c === 'fabric' || c === 'finished' || c === 'europe',
  )
  if (fromCats.includes('europe')) return ['europe']
  if (fromCats.length) return fromCats.filter((c) => c !== 'europe')
  if (client?.category === 'fabric' || client?.category === 'finished') return [client.category]
  return []
}

function classifyEntry(entry) {
  const type = String(entry?.type || '')
  const text = String(entry?.text || '').trim()
  const typeLabel = STEP_TYPE_LABELS[type] || type || 'запись'

  if (SKIP_TYPES.has(type)) {
    return {
      isStep: false,
      kpiCounted: false,
      countsAsWork: false,
      kind: 'noise',
      why: 'Системная запись / «клиент создан» — не шаг по лиду.',
      reason: 'Системная запись / «клиент создан» — не шаг по лиду.',
      label: typeLabel,
      strong: false,
    }
  }

  if (type === 'wait_status' && isPauseText(text)) {
    return {
      isStep: false,
      kpiCounted: false,
      countsAsWork: false,
      kind: 'noise',
      why: 'Только «на паузе».',
      reason: 'Только «на паузе».',
      label: 'пауза',
      strong: false,
    }
  }

  if (type === 'wait_status') {
    return {
      isStep: false,
      kpiCounted: false,
      countsAsWork: true,
      kind: 'wait',
      why: 'Ожидание — не шаг KPI.',
      reason: 'Ожидание — не шаг KPI.',
      label: 'ожидание',
      strong: false,
    }
  }

  if (type === 'sales_assigned') {
    return {
      isStep: false,
      kpiCounted: false,
      countsAsWork: true,
      kind: 'light',
      why: 'Передача в продажи — активность, не шаг KPI.',
      reason: 'Передача в продажи — активность, не шаг KPI.',
      label: typeLabel,
      strong: false,
    }
  }

  if (type === 'stage_change') {
    const forward = isForwardStageChange(entry?.fromStage, entry?.toStage)
    if (!forward) {
      return {
        isStep: false,
        kpiCounted: false,
        countsAsWork: true,
        kind: 'light',
        why: 'Откат этапа назад — не шаг KPI.',
        reason: 'Откат этапа назад — не шаг KPI.',
        label: typeLabel,
        strong: false,
      }
    }
  }

  if (STRONG_TYPES.has(type) || SUBSTANCE_RE.test(text)) {
    const strong = STRONG_TYPES.has(type) || STRONG_TEXT_RE.test(text)
    return {
      isStep: true,
      kpiCounted: true,
      countsAsWork: true,
      kind: 'manager',
      why: `Содержательный шаг: ${typeLabel}.`,
      reason: `Содержательный шаг: ${typeLabel}.`,
      label: typeLabel,
      strong,
    }
  }

  return {
    isStep: false,
    kpiCounted: false,
    countsAsWork: true,
    kind: 'light',
    why: 'Короткий комментарий без сути. Активный, в KPI не идёт.',
    reason: 'Короткий комментарий без сути. Активный, в KPI не идёт.',
    label: typeLabel,
    strong: false,
  }
}

const classifyLeadHistoryEntry = classifyEntry

function entryDay(entry) {
  if (typeof entry?.date === 'string' && entry.date.length >= 10) return entry.date.slice(0, 10)
  const fromTs = tashkentDay(entry?.createdAt)
  if (fromTs) return fromTs
  return ''
}

function kpiResumeDay(client, history) {
  if (isPauseText(client?.waitStatus)) return null
  const saved = String(client?.workResumedDate || '').slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(saved)) return saved
  const rows = (history || []).map((e) => ({
    type: String(e.type || ''),
    text: String(e.text || ''),
    day: entryDay(e),
  }))
  const pauseDays = rows
    .filter((r) => r.type === 'wait_status' && isPauseText(r.text) && r.day.length >= 10)
    .map((r) => r.day)
    .sort()
  const lastPause = pauseDays[pauseDays.length - 1]
  if (!lastPause) return null
  const after = rows
    .filter((r) => r.day > lastPause && classifyEntry(r).countsAsWork)
    .map((r) => r.day)
    .sort()
  return after[0] || null
}

function kpiClockStart(client, history) {
  if (isPauseText(client?.waitStatus)) return null
  const resume = kpiResumeDay(client, history)
  if (resume) return resume
  return String(client?.openedDate || '').slice(0, 10) || null
}

function historyForKpiClock(client, history) {
  if (isPauseText(client?.waitStatus)) return []
  const start = kpiResumeDay(client, history)
  if (!start) return history || []
  return (history || []).filter((e) => {
    const day = entryDay(e)
    return !day || day >= start
  })
}

function historyForKpiMonth(client, history, month) {
  return historyForKpiClock(client, history).filter((e) => {
    const day = entryDay(e)
    return day.length >= 10 && day.startsWith(month)
  })
}

function dedupeStageChanges(entries) {
  const usedDay = new Set()
  const out = []
  const sorted = (entries || []).slice().sort((a, b) => {
    const da = entryDay(a)
    const db = entryDay(b)
    if (da !== db) return da.localeCompare(db)
    return 0
  })
  for (const entry of sorted) {
    if (String(entry?.type || '') !== 'stage_change') {
      out.push(entry)
      continue
    }
    const day = entryDay(entry)
    const cls = classifyEntry(entry)
    if (!cls.isStep) {
      out.push({ ...entry, _kpiSkip: true, _kpiSkipWhy: cls.why })
      continue
    }
    if (day && usedDay.has(day)) {
      out.push({
        ...entry,
        _kpiSkip: true,
        _kpiSkipWhy: 'Несколько смен этапа в один день = 1 шаг.',
      })
      continue
    }
    if (day) usedDay.add(day)
    out.push(entry)
  }
  return out
}

function activeMonthsFromOpened(client, month) {
  const raw = String(client?.openedDate || client?.openedMonth || '').slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(raw) || !/^\d{4}-\d{2}$/.test(String(month || ''))) return 1
  const [oy, om] = raw.split('-').map(Number)
  const [ty, tm] = String(month).split('-').map(Number)
  return Math.min(99, Math.max(1, (ty - oy) * 12 + (tm - om) + 1))
}

function emptyResult(extra) {
  return {
    qualified: false,
    qualifies: false,
    steps: 0,
    significantMoments: 0,
    days: 0,
    types: 0,
    kinds: 0,
    lastStepDay: '',
    silenceDays: 0,
    abandoned: false,
    failReason: extra.failReason || '',
    reason: extra.reason || '',
    version: KPI_RULES_VERSION,
    autoDeal: false,
    activeMonthsCount: extra.activeMonthsCount || 1,
    categories: extra.categories || [],
    hasStrong: false,
    hasLive: false,
    hasOffer: false,
    ...extra,
  }
}

function evaluateLeadMonth(client, history, month, options = {}) {
  const minMoments = Math.max(3, Number(options.minKpiMoments) || DEFAULT_MIN_MOMENTS)
  const today = options.today
  const months = activeMonthsFromOpened(client, month)
  const cats = leadCategories(client)

  if (options.historyError) {
    return emptyResult({
      failReason: 'error',
      reason: 'Ошибка загрузки истории — лид не засчитан.',
      activeMonthsCount: months,
      categories: cats,
    })
  }

  if (client?.kpiManualMonth === month && client.kpiManualIncluded === false) {
    return emptyResult({
      failReason: 'admin_exclude',
      skipped: 'admin_exclude',
      reason: 'Админ снял лид из KPI вручную',
      activeMonthsCount: months,
      categories: cats,
    })
  }

  if (client?.kpiManualMonth === month && client.kpiManualIncluded === true) {
    const moments = Number(client.kpiSignificantMoments) || minMoments
    return {
      qualified: true,
      qualifies: true,
      steps: moments,
      significantMoments: moments,
      days: 2,
      types: 2,
      kinds: 2,
      lastStepDay: '',
      silenceDays: 0,
      abandoned: false,
      failReason: '',
      reason: 'Админ засчитал лид вручную',
      version: KPI_RULES_VERSION,
      autoDeal: false,
      skipped: 'admin_include',
      activeMonthsCount: months,
      categories: cats.length ? cats : ['unset'],
      hasStrong: true,
      hasLive: true,
      hasOffer: true,
    }
  }

  if (isPauseText(client?.waitStatus)) {
    return emptyResult({
      failReason: 'paused',
      skipped: 'paused',
      reason: 'На паузе — не трогаем. KPI начнётся с дня, когда снимут паузу и снова начнут работу.',
      activeMonthsCount: months,
      categories: cats,
    })
  }

  if (months > 3) {
    return emptyResult({
      failReason: 'month4',
      reason: 'Лид на 4-м месяце — максимальный срок истёк',
      activeMonthsCount: months,
      categories: cats,
    })
  }

  if (isWonStage(client?.stage) && months === 1) {
    return {
      qualified: true,
      qualifies: true,
      steps: 999,
      significantMoments: 999,
      days: 1,
      types: 1,
      kinds: 1,
      lastStepDay: '',
      silenceDays: 0,
      abandoned: false,
      failReason: '',
      reason: 'Сделка в 1-м месяце — зачёт в KPI автоматически',
      version: KPI_RULES_VERSION,
      autoDeal: true,
      activeMonthsCount: months,
      categories: cats,
      hasStrong: true,
      hasLive: true,
      hasOffer: true,
    }
  }

  if (FINAL_STAGES.has(String(client?.stage || ''))) {
    return emptyResult({
      failReason: 'final',
      skipped: 'final',
      reason: `Этап «${client.stage}» — закрытая воронка, в KPI этого месяца не разбирается`,
      activeMonthsCount: months,
      categories: cats,
    })
  }

  if (!cats.length) {
    return emptyResult({
      failReason: 'category_missing',
      reason: 'Категория не указана (нет страны Европы и нет ткани/ГП) — в KPI не считаем.',
      activeMonthsCount: months,
    })
  }

  const monthEntries = dedupeStageChanges(historyForKpiMonth(client, history || [], month))
  const rows = monthEntries.map((e) => {
    const cls = e._kpiSkip
      ? {
          isStep: false,
          kpiCounted: false,
          countsAsWork: true,
          kind: 'light',
          why: e._kpiSkipWhy,
          strong: false,
        }
      : classifyEntry(e)
    return {
      ...cls,
      type: String(e.type || ''),
      day: entryDay(e),
      text: String(e.text || ''),
    }
  })
  const stepRows = rows.filter((r) => r.isStep || r.kpiCounted)
  const n = stepRows.length
  const days = new Set(stepRows.map((s) => s.day).filter((d) => d.length >= 10)).size
  const kinds = new Set(stepRows.map((s) => s.type).filter(Boolean)).size
  const hasCallOrVisit = stepRows.some(
    (s) => s.type === 'call' || s.type === 'visit' || /созвон|позвон|визит/i.test(s.text),
  )
  const hasCommercial = stepRows.some(
    (s) =>
      s.type === 'samples_sent' ||
      s.type === 'stage_change' ||
      s.type === 'next_step' ||
      /кп|коммерческ|прайс|образц/i.test(s.text),
  )
  const lastStepDay =
    stepRows
      .map((s) => s.day)
      .filter((d) => d.length >= 10)
      .sort()
      .slice(-1)[0] || ''
  const cutoff = monthCutoffDay(month, today)
  const silenceDays = lastStepDay && cutoff ? daysBetweenIso(lastStepDay, cutoff) : 0
  const abandoned = Boolean(lastStepDay) && silenceDays >= ABANDONED_SILENCE_DAYS

  const parts = []
  if (n < minMoments) parts.push(`содержательных шагов ${n} из ${minMoments}`)
  if (days < 2) parts.push(`дней с работой ${days} из 2`)
  if (kinds < 2) parts.push(`видов работы ${kinds} из 2`)
  if (abandoned) {
    parts.push(`тишина ${silenceDays} дн. после последней работы (лимит ${ABANDONED_SILENCE_DAYS})`)
  }

  const qualifies = n >= minMoments && days >= 2 && kinds >= 2 && !abandoned
  const failReason = qualifies ? '' : abandoned ? 'abandoned' : 'steps'
  const reason = qualifies
    ? `KPI-лид: ${n} шагов за ${days} дн., ${kinds} вида работы. Последняя работа ${lastStepDay}, тишины ${silenceDays} дн.`
    : `Не KPI-лид: ${parts.join('; ') || 'нет содержательных шагов'}. Активный клиент (есть запись в истории) сам по себе в зарплату не идёт.`

  return {
    qualified: qualifies,
    qualifies,
    steps: n,
    significantMoments: n,
    days,
    types: kinds,
    kinds,
    lastStepDay,
    silenceDays,
    abandoned,
    failReason,
    reason,
    version: KPI_RULES_VERSION,
    autoDeal: false,
    activeMonthsCount: months,
    categories: cats,
    hasStrong: hasCallOrVisit && hasCommercial,
    hasLive: hasCallOrVisit,
    hasOffer: hasCommercial,
  }
}

function evaluateKpiLead(entries, minMoments, month, today) {
  return evaluateLeadMonth(
    { waitStatus: null, openedDate: month ? `${month}-01` : '2026-11-01', products: ['fabric'] },
    entries,
    month || '2026-11',
    { minKpiMoments: minMoments, today },
  )
}

function countKpiLeadSteps(entries) {
  return (entries || []).filter((e) => classifyEntry(e).isStep).length
}

function hasCrmWork(entries) {
  return (entries || []).some((e) => classifyEntry(e).countsAsWork)
}

function describeKpiSteps(entries, minMoments, month) {
  return evaluateKpiLead(entries, minMoments, month).reason
}

module.exports = {
  ABANDONED_SILENCE_DAYS,
  DEFAULT_MIN_MOMENTS,
  EUROPE_CODES,
  FINAL_STAGES,
  KPI_RULES_VERSION,
  KPI_SKIP_TYPES: SKIP_TYPES,
  SKIP_TYPES,
  STEP_TYPE_LABELS,
  KPI_STEP_TYPE_LABELS: STEP_TYPE_LABELS,
  activeMonthsFromOpened,
  classifyEntry,
  classifyLeadHistoryEntry,
  countKpiLeadSteps,
  describeKpiSteps,
  entryDay,
  evaluateKpiLead,
  evaluateLeadMonth,
  hasCrmWork,
  historyForKpiClock,
  historyForKpiMonth,
  isEuropeanCountry,
  isForwardStageChange,
  isPauseText,
  isWonStage,
  kpiClockStart,
  leadCategories,
  tashkentDay,
  tashkentToday,
  toDate,
}
