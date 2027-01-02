'use strict'
/**
 * Единственный источник правил KPI-лидов BAHMAL CRM.
 * Чистые функции: без базы, без сети, без текущего времени внутри.
 *
 * Запись истории на входе: { id, date:'YYYY-MM-DD' (Ташкент), type, text, fromStage?, toStage? }
 * Месяц: 'YYYY-MM'.
 */

const MAX_PAID_MONTHS = 3
const CLOSED_STAGES = ['rejected', 'failed', 'abandoned']
const FULL_PAUSE = 'На паузе'
const WAIT_STATUSES = [
  'Ждём выкрас', 'Ждём почту с образцами', 'Образцы отправлены', 'Ждём прайс от экономиста',
  'В разработке шаблона', 'Ждём решения клиента', 'Ждём спецификацию', 'Ждём ответа', 'Ждём оплаты',
]
const SERVICE_TYPES = ['created', 'sales_assigned', 'wait_status']

/** Сила события: milestone > strong > normal > half (полшага) > weak > none */
const KIND_STRENGTH = {
  contract_signed: 'milestone', deal: 'milestone', client_visit: 'milestone',
  price_sent: 'strong', samples: 'strong', brief_received: 'strong', contract_work: 'strong', call_result: 'strong', stage_forward: 'strong',
  client_reply: 'normal', step_done: 'normal',
  catalog_sent: 'half',
  message_sent: 'weak', note: 'weak',
  plan: 'none', waiting: 'none', internal: 'none', negative: 'none', refusal: 'none',
}
const STAGE_ORDER = ['contact', 'negotiation', 'proposal', 'brief', 'contract', 'deal']

// \b в JS не работает с кириллицей, поэтому границы слова заданы явно.
const L = '(?<![а-яёa-z])'
const R = '(?![а-яёa-z])'
const re = (s) => new RegExp(s, 'i')

const NEGATIVE = re(`${L}не\\s+(?:был[аио]?\\s+)?(?:отправ|направ|высла|получ|ответ|отвеч|подпис|приш|присл|дозвон|приех|посет|состоя)|${L}нет\\s+(?:отзыв|ответ|связ|новост)|${L}без\\s+ответ`)
const PLAN = re(`^\\s*(?:следующий шаг|план|нужно|надо|написать|позвонить|подготовить|отправить|направить|уточнить|напомнить|связаться)${R}`)
const REFUSAL = re(`отказал(?:ся|ись|ась)${R}|выбрали друг|${L}не\\s+интерес|неактуальн|${L}не\\s+актуальн`)

// «договор», но не «договорились» и не «договорённость»
const CONTRACT = `(?:контракт[а-яё]*|договор(?![иё])[а-яё]*)`
const FUTURE = re(`${L}(?:направлю|отправлю|вышлю|пришлю|скину|предоставлю|подготовлю|направим|отправим|вышлем)${R}`)
const DONE_VERB = re(`${L}(?:отправил|направил|выслал|скинул|передал|предоставил|получил)[аи]?${R}`)

const TEXT_RULES = [
  // наша сторона подписала: клиент ещё не подписал, это работа по договору
  ['contract_work', re(`подписан[а-яё]*\\s+(?:нашей\\s+стороной|с\\s+нашей\\s+стороны)|наша\\s+сторона\\s+подписал[аи]?${R}`)],
  ['contract_signed', re(`${CONTRACT}[^.]*${L}(?:был[аио]?\\s+)?подписан[аы]?${R}|${CONTRACT}[^.]*${L}подписан[аы]?\\s+(?:обеими|двумя|с обеих)|(?:обе стороны|обеими сторонами)[^.]*подписа|клиент[^.,]*${L}подписал[аи]?\\s+${CONTRACT}`)],
  ['client_visit', re(`(?:клиент|заказчик|гост|делегац)[^.]*(?:посетил|приехал|побывал)|(?:посетил|приехал)[аи]?[^.]*(?:фабрик|производств|шоурум|офис)|встретились${R}`)],
  ['contract_work', re(`${L}${CONTRACT}|протокол\\s+разногласий|согласовани[ея][^.]*условиям?\\s+оплат|направлен[а-яё]*\\s+на\\s+согласование\\s+в\\s+головной\\s+офис`)],
  ['message_sent', re(`(?:отправил|направил|выслал|скинул)[аи]?\\s+(?:нам\\s+|клиенту\\s+)?(?:видео|фото)[а-яё]*\\s+с\\s+образц`)],
  ['price_sent', re(`(?:отправил|направил|выслал|скинул|предоставил)[аи]?${R}[^.]*(?:прайс|цен|расч[её]т|${L}кп${R}|коммерческ)|(?:прайс|расч[её]т|${L}кп${R})[^.]*(?:отправлен|направлен|выслан)`)],
  ['samples', re(`(?:отправил|направил|выслал|передал|получил)[аи]?${R}[^.]*(?:образ[е]?ц|выкрас)|(?:образ[е]?ц|выкрас)[^.]*(?:отправлен|получен|доставлен|передан)`)],
  ['brief_received', re(`(?:прислал|получил|отправил)[аи]?${R}[^.]*(?:${L}тз${R}|заявк|техзадани|спецификаци)|(?:${L}тз${R}|заявк|спецификаци)[^.]*получен`)],
  ['catalog_sent', re(`(?:отправил|направил|выслал|скинул|переслал|предоставил)[аи]?${R}[^.]*(?:каталог|дизайн)|(?:каталог|дизайн)[а-яё]*[^.]*(?:отправлен|направлен|выслан)`)],
  ['call_result', re('созвонил|поговорили|обсудил|провели (?:звонок|встречу|переговоры)')],
  ['client_reply', re('(?:клиент|заказчик)[а-яё]*[^.]*(?:уточнил|запросил|прислал|подтвердил|ответил|вернул|сообщил|попросил|согласил|предложил)')],
  ['message_sent', re(`${L}(?:написал|напомнил|отправил|направил|спросил|ответил)[аи]?${R}`)],
]

const pad = (n) => String(n).padStart(2, '0')
const validDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate()

/** Делит запись на куски по датам из текста. Без даты берётся день записи. */
function splitByDates(text, entryDate) {
  const src = String(text || '')
  const entryYear = Number(entryDate.slice(0, 4))
  const rx = /(?<![\d.,])(\d{2})(?:\s?[-–]\s?(\d{2}))?\.(\d{2})(?:\.(\d{4}))?(?![\d]|[.,]\d|\s*(?:%|\$|€|см|м²|г\/|кг|м\s|сум|руб|usd|eur))/gi
  const marks = []
  for (const m of src.matchAll(rx)) {
    const month = Number(m[3])
    const dates = []
    for (const day of [m[1], m[2]].filter(Boolean).map(Number)) {
      let year = m[4] ? Number(m[4]) : entryYear
      if (!validDate(year, month, day)) continue
      // «28.12» в январской записи относится к прошлому году
      if (!m[4] && `${year}-${pad(month)}-${pad(day)}` > entryDate && month - Number(entryDate.slice(5, 7)) >= 6) year -= 1
      const iso = `${year}-${pad(month)}-${pad(day)}`
      if (iso <= entryDate) dates.push(iso)
    }
    if (dates.length) marks.push({ at: m.index, dates })
  }
  if (!marks.length) return [{ text: src, dates: [entryDate] }]
  const parts = []
  if (src.slice(0, marks[0].at).trim()) parts.push({ text: src.slice(0, marks[0].at), dates: [entryDate] })
  marks.forEach((mk, i) => parts.push({ text: src.slice(mk.at, marks[i + 1]?.at ?? src.length), dates: mk.dates }))
  return parts
}

function classifyText(text) {
  const t = String(text || '').trim()
  if (!t) return 'internal'
  if (REFUSAL.test(t)) return 'refusal'
  if (PLAN.test(t)) return 'plan'
  if (NEGATIVE.test(t)) return 'negative'
  if (FUTURE.test(t) && !DONE_VERB.test(t)) return 'plan'
  const hit = TEXT_RULES.find(([, rx]) => rx.test(t))
  return hit ? hit[0] : 'note'
}

const mk = (entry, kind, date, quote) => ({ entryId: entry.id ?? null, kind, strength: KIND_STRENGTH[kind], date, quote: String(quote || '').trim() })

/**
 * Запасной разбор без ИИ. На этапе 3 события из текста будет давать ИИ
 * в том же формате { entryId, kind, strength, date, quote }.
 */
function extractEvents(entry) {
  const text = String(entry.text || '')
  if (SERVICE_TYPES.includes(entry.type)) return []
  if (entry.type === 'stage_change') {
    if (entry.toStage === 'deal') return [mk(entry, 'deal', entry.date, text)]
    const from = STAGE_ORDER.indexOf(entry.fromStage)
    const to = STAGE_ORDER.indexOf(entry.toStage)
    return to > from && from >= 0 ? [mk(entry, 'stage_forward', entry.date, text)] : []
  }
  if (entry.type === 'visit') {
    if (/отмен/i.test(text)) return []
    const iso = text.match(/\d{4}-\d{2}-\d{2}/)
    return [mk(entry, 'client_visit', iso ? iso[0] : entry.date, text)]
  }
  if (entry.type === 'samples_sent') return [mk(entry, 'samples', entry.date, text)]
  if (entry.type === 'next_step') {
    return /^\s*шаг выполнен/i.test(text) ? [mk(entry, 'step_done', entry.date, text)] : [mk(entry, 'plan', entry.date, text)]
  }
  const out = []
  for (const part of splitByDates(text, entry.date)) {
    for (const sentence of part.text.split(/(?<=[а-яёa-z)»"]{2})[.!?;]\s+|\n+/i)) {
      if (!/[а-яёa-z]{2}/i.test(sentence)) continue
      // план проверяем без даты в начале фразы
      const kind = classifyText(sentence.replace(/^[\s\d.,–-]+/, ''))
      for (const date of part.dates) out.push(mk(entry, kind, date, sentence))
    }
  }
  return out
}

/**
 * Дата подписания договора ДО расчётного месяца (в текущем цикле): из текста записей
 * (contract_signed) или перехода в «Сделка». Этап «Договор» сам по себе не считается.
 * input.priorHistory – записи до месяца, input.priorContract – дата, найденная раньше и сохранённая.
 */
function priorContractDate(input, state) {
  const monthStart = `${input.month}-01`
  const from = state.cycleFrom || '0000-00-00'
  const dates = []
  if (input.priorContract) dates.push(input.priorContract)
  for (const entry of [...(input.priorHistory || []), ...(input.history || [])]) {
    for (const e of extractEvents(entry)) {
      if ((e.kind === 'contract_signed' || e.kind === 'deal') && e.date < monthStart) dates.push(e.date)
    }
  }
  const found = dates.filter((d) => d >= from).sort()
  return found[0] || null
}

function collectEvents(history, month, asOf) {
  const sorted = [...history].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  let list = []
  for (const entry of sorted) {
    if (asOf && entry.date > asOf) continue
    // отмена приезда убирает запланированный приезд
    if (entry.type === 'visit' && /отмен/i.test(entry.text || '')) { list = list.filter((e) => e.fromVisit !== true || e.date < entry.date); continue }
    for (const e of extractEvents(entry)) list.push(entry.type === 'visit' ? { ...e, fromVisit: true } : e)
  }
  const seen = new Set()
  return list.filter((e) => {
    if (!e.date.startsWith(month) || (asOf && e.date > asOf)) return false
    const key = `${e.date}|${e.kind}|${e.quote}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const initialState = () => ({ cycle: 1, paidMonths: 0, countedPrev: false, waitUsed: false, contractCounted: false, gapAfterLimit: false })

/**
 * @param input { stage, waitStatus, history, month, asOf?, state?, manual?: 'include'|'exclude', priorHistory?, priorContract? }
 *   stage и waitStatus – на КОНЕЦ месяца, а не сегодняшние.
 * @returns { qualified, review, rule, reason, events, ignored, state }
 */
function decideLeadMonth(input) {
  const state = { ...initialState(), ...(input.state || {}) }
  const all = collectEvents(input.history || [], input.month, input.asOf)
  const events = all.filter((e) => ['milestone', 'strong', 'normal', 'half'].includes(e.strength))
  const real = events.filter((e) => e.strength !== 'half')
  const ignored = all.filter((e) => !events.includes(e))
  const silent = all.filter((e) => e.kind !== 'plan').length === 0
  const milestone = events.find((e) => e.strength === 'milestone')
  const contract = events.find((e) => e.kind === 'contract_signed' || e.kind === 'deal')
  const days = new Set(events.map((e) => e.date)).size
  const signedBefore = priorContractDate(input, state)
  const limit = state.paidMonths >= MAX_PAID_MONTHS || state.contractCounted || Boolean(signedBefore)

  const no = (rule, reason, review = null) => ({
    qualified: false, review, rule, reason, events, ignored,
    state: { ...state, countedPrev: false, waitUsed: false, gapAfterLimit: limit && (state.gapAfterLimit || silent) },
  })
  const yes = (rule, reason, extra = {}) => {
    const base = extra.newCycle ? { ...initialState(), cycle: state.cycle + 1, cycleFrom: `${input.month}-01` } : state
    const paidMonths = Math.min(MAX_PAID_MONTHS, base.paidMonths + 1)
    return {
      qualified: true, review: extra.review || null, rule, events, ignored,
      reason: `${reason} · ${paidMonths}-й из ${MAX_PAID_MONTHS}, цикл ${base.cycle}`,
      state: { ...base, paidMonths, countedPrev: true, waitUsed: !!extra.wait, contractCounted: base.contractCounted || !!contract, gapAfterLimit: false },
    }
  }
  const meets = milestone || (events.some((e) => e.strength === 'strong') && days >= 2)
  const limitReason = signedBefore
    ? `Договор подписан ${signedBefore.slice(8)}.${signedBefore.slice(5, 7)}.${signedBefore.slice(0, 4)}, платим только за месяц подписания`
    : state.contractCounted ? 'Договор уже засчитан раньше' : '3 месяца уже засчитаны'

  if (input.manual === 'exclude') return no('manual', 'Убран начальником')
  if (input.manual === 'include') return yes('manual', 'Засчитан начальником', { newCycle: limit && state.gapAfterLimit })

  if (CLOSED_STAGES.includes(input.stage)) return no('closed', 'Лид закрыт: отказ, провалено или заброшено')
  if (limit) {
    if (state.gapAfterLimit && meets) return no('new_cycle', 'Клиент вернулся после перерыва: подтвердите новый цикл', 'new_cycle')
    return no('limit', limitReason)
  }
  if (milestone) return yes('result', `Результат ${milestone.date}: «${milestone.quote}»`)
  if (input.waitStatus === FULL_PAUSE) return no('pause', 'Полная пауза')
  if (state.countedPrev) {
    if (real.length) return yes('continue', `Работа продолжается: событий ${events.length}, дней ${days}`)
    if (WAIT_STATUSES.includes(input.waitStatus)) {
      return state.waitUsed ? no('wait_over', 'Второй месяц подряд только ожидание') : yes('wait', `${input.waitStatus}: первый месяц ожидания`, { wait: true })
    }
    if (events.length) return no('catalog_only', 'Отправлен только каталог или дизайны: для продолжения нужно ещё одно событие')
    return no('silent', silent ? 'Записей о работе нет, причина ожидания не указана' : 'Есть только слабые записи')
  }
  if (meets) return yes('criteria', `Критерии выполнены: событий ${events.length}, дней ${days}`)
  const missing = []
  if (!events.some((e) => e.strength === 'strong')) missing.push('сильного события')
  if (days < 2) missing.push('работы в 2 разных дня')
  return no('criteria', `Не хватило: ${missing.join(' и ')}`)
}

module.exports = { MAX_PAID_MONTHS, KIND_STRENGTH, WAIT_STATUSES, FULL_PAUSE, initialState, splitByDates, classifyText, extractEvents, collectEvents, decideLeadMonth }
