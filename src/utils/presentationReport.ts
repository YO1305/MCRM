/**
 * Отчёт для презентации. Все цифры считаются по журналу Истории и карточкам, без ИИ.
 * Файл не зависит от Firebase и алиасов: данные и справочники приходят параметрами.
 */

export type Cell = string | number | null | { date: string }

export interface ReportClient {
  id: string
  name: string
  company: string
  country: string | null
  stage: string
  source: string
  exhibitionName: string
  assignedTo: string
  assignedToName: string
  createdMs: number | null
  salesManagerName: string
  salesHandoverDate: string | null
  expectedAmount: number | null
  expectedCurrency: string
  expectedQty: number | null
  expectedUnit: string
  salesStatus: string
  orderAmount: number | null
  probability: number | null
  rejectReason: string
  dealAmount: number | null
  nextStep: string
  nextStepDeadline: string | null
  waitStatus: string
  lastTouchDate: string | null
  lastStageChangeDate: string | null
}

export interface ReportEvent {
  id: string
  clientId: string
  type: string
  text: string
  fromStage: string | null
  toStage: string | null
  authorId: string
  createdMs: number | null
  sentDate: string | null
}

export interface NamedOption {
  value: string
  label: string
}

export interface ReportConfig {
  funnelStages: NamedOption[]
  closedStages: NamedOption[]
  wonStage: string
  directions: NamedOption[]
  directionsOf(client: ReportClient): string[]
  countryName(code: string | null | undefined): string
  isEuropeCountry(code: string | null | undefined): boolean
  cisCodes: string[]
  /** Группа из справочника: Выставка, Почта, Telegram, WhatsApp, MAX, Сайт, Рекомендация, Другое */
  sourceLabel(value: string): string
  /** Название источника в CRM (для «Другое») */
  sourceDetail(value: string): string
  interestOf(client: ReportClient): string
  isPause(text: string | null | undefined): boolean
  dealToUsd(amount: number | null | undefined): number | null
  usdRates: Record<string, number>
  rejectReasonLabel(value: string | null | undefined): string
  salesStatusLabel(value: string | null | undefined): string
  unitLabel(value: string | null | undefined): string
  stuckStageDays: number
  idleDays: number
  /** YYYY-MM-DD, по умолчанию сегодня по Ташкенту */
  today?: string
}

export interface ReportFilters {
  managerId?: string
  direction?: string
}

export interface OnlineSales {
  cur: number | null
  prev: number | null
}

export interface ReportSheet {
  name: string
  headers: string[]
  rows: Cell[][]
}

export type MetricKind = 'count' | 'percent' | 'hours' | 'usd' | 'uzs'

export interface SummaryRow {
  id: string
  label: string
  unit: string
  kind: MetricKind
  cur: number | null
  prev: number | null
  delta: number | null
}

export interface FunnelRow {
  stage: string
  label: string
  reached: number
  convPrev: number | null
  convFirst: number | null
  avgDays: number | null
  flowIn: number
}

export interface FunnelBlock {
  key: string
  label: string
  rows: FunnelRow[]
}

export interface PresentationReport {
  month: string
  prevMonth: string
  summary: SummaryRow[]
  funnel: FunnelBlock
  funnelByDirection: FunnelBlock[]
  sheets: ReportSheet[]
}

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tashkent',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function dayOfMs(ms: number): string {
  return dayFmt.format(new Date(ms))
}

export function prevMonthOf(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

export function monthStartDay(month: string): string {
  return `${month}-01`
}

export function monthEndDay(month: string): string {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${month}-${String(last).padStart(2, '0')}`
}

function inMonth(day: string | null | undefined, month: string): boolean {
  return Boolean(day) && String(day).slice(0, 7) === month
}

function dayDiff(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  return Math.round((b - a) / 86_400_000)
}

function isDay(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

const KP_RE = /(^|[^а-яёa-z])кп([^а-яёa-z]|$)|коммерческ[а-яё]*\s+предложени/i
const KP_TEXT_TYPES = new Set(['note', 'call', 'next_step', 'sales_note'])

interface StageEvent {
  id: string
  day: string
  ms: number
  from: string | null
  to: string
}

interface ClientIndex {
  c: ReportClient
  createdDay: string
  stageEvents: StageEvent[]
  events: ReportEvent[]
  dirs: string[]
  firstSalesAssignedDay: string | null
}

interface Ctx {
  cfg: ReportConfig
  index: ClientIndex[]
  rank: Map<string, number>
  closed: Set<string>
  labelOf(stage: string | null | undefined): string
  today: string
}

function eventDay(e: ReportEvent): string | null {
  return e.createdMs != null ? dayOfMs(e.createdMs) : null
}

function buildIndex(clients: ReportClient[], events: ReportEvent[], cfg: ReportConfig): ClientIndex[] {
  const byClient = new Map<string, ReportEvent[]>()
  for (const e of events) {
    const list = byClient.get(e.clientId)
    if (list) list.push(e)
    else byClient.set(e.clientId, [e])
  }
  return clients.map((c) => {
    const list = (byClient.get(c.id) || [])
      .slice()
      .sort((a, b) => (a.createdMs ?? 0) - (b.createdMs ?? 0))
    const stageEvents: StageEvent[] = []
    let firstSalesAssignedDay: string | null = null
    for (const e of list) {
      const day = eventDay(e)
      if (!day) continue
      if (e.type === 'stage_change' && e.toStage) {
        stageEvents.push({ id: e.id, day, ms: e.createdMs ?? 0, from: e.fromStage, to: e.toStage })
      }
      if (e.type === 'sales_assigned' && !firstSalesAssignedDay) firstSalesAssignedDay = day
    }
    return {
      c,
      createdDay: c.createdMs != null ? dayOfMs(c.createdMs) : '1970-01-01',
      stageEvents,
      events: list,
      dirs: cfg.directionsOf(c),
      firstSalesAssignedDay,
    }
  })
}

function stageAt(ix: ClientIndex, day: string): string | null {
  if (ix.createdDay > day) return null
  let last: StageEvent | null = null
  for (const e of ix.stageEvents) {
    if (e.day <= day) last = e
    else break
  }
  if (last) return last.to
  if (ix.stageEvents.length) return ix.stageEvents[0].from || ix.c.stage
  return ix.c.stage
}

function stageEnterDay(ix: ClientIndex, day: string): string {
  let last: StageEvent | null = null
  for (const e of ix.stageEvents) {
    if (e.day <= day) last = e
    else break
  }
  if (last) return last.day
  if (ix.stageEvents.length) return ix.createdDay
  const changed = ix.c.lastStageChangeDate
  if (isDay(changed) && changed.slice(0, 10) <= day && changed.slice(0, 10) >= ix.createdDay) {
    return changed.slice(0, 10)
  }
  return ix.createdDay
}

function reachedRank(ctx: Ctx, ix: ClientIndex, day: string): number {
  const at = stageAt(ix, day)
  if (at === null) return -1
  let best = ctx.rank.get(at) ?? -1
  for (const e of ix.stageEvents) {
    if (e.day > day) break
    const a = ctx.rank.get(e.to) ?? -1
    const b = e.from ? (ctx.rank.get(e.from) ?? -1) : -1
    best = Math.max(best, a, b)
  }
  return Math.max(best, 0)
}

interface Stay {
  stage: string
  enter: string
  exit: string
}

function completedStays(ix: ClientIndex): Stay[] {
  const out: Stay[] = []
  const ev = ix.stageEvents
  if (!ev.length) return out
  const first = ev[0].from
  if (first) out.push({ stage: first, enter: ix.createdDay, exit: ev[0].day })
  for (let i = 0; i < ev.length - 1; i += 1) {
    out.push({ stage: ev[i].to, enter: ev[i].day, exit: ev[i + 1].day })
  }
  return out
}

function isWork(e: ReportEvent): boolean {
  return e.type !== 'created'
}

function workDays(ix: ClientIndex, month: string): ReportEvent[] {
  return ix.events.filter((e) => isWork(e) && inMonth(eventDay(e), month))
}

type Status = 'active' | 'passive' | 'paused' | 'unrated'

function statusAt(ctx: Ctx, ix: ClientIndex, month: string): Status | null {
  const end = monthEndDay(month)
  if (ix.createdDay > end) return null
  const stage = stageAt(ix, end)
  if (stage && ctx.closed.has(stage)) return 'unrated'

  let waitText: string | null | undefined = null
  let sawWaitBefore = false
  let sawWaitAfter = false
  for (const e of ix.events) {
    if (e.type !== 'wait_status') continue
    const d = eventDay(e)
    if (!d) continue
    if (d <= end) {
      waitText = e.text
      sawWaitBefore = true
    } else sawWaitAfter = true
  }
  if (!sawWaitBefore && !sawWaitAfter) waitText = ix.c.waitStatus
  if (ctx.cfg.isPause(waitText)) return 'paused'

  const worked = workDays(ix, month).some(
    (e) => !(e.type === 'wait_status' && ctx.cfg.isPause(e.text)),
  )
  if (worked) return 'active'
  if (inMonth(ix.createdDay, month)) return 'unrated'
  return 'passive'
}

function eventsInMonth(ix: ClientIndex, month: string, type?: string): ReportEvent[] {
  return ix.events.filter((e) => (!type || e.type === type) && inMonth(eventDay(e), month))
}

function stageEventsInMonth(ix: ClientIndex, month: string): StageEvent[] {
  return ix.stageEvents.filter((e) => inMonth(e.day, month))
}

function rankOf(ctx: Ctx, stage: string | null): number {
  return stage ? (ctx.rank.get(stage) ?? -1) : -1
}

function movedForward(ctx: Ctx, ix: ClientIndex, month: string): boolean {
  return stageEventsInMonth(ix, month).some((e) => {
    const to = rankOf(ctx, e.to)
    const from = rankOf(ctx, e.from)
    return to >= 0 && to > from
  })
}

function kpSent(ctx: Ctx, ix: ClientIndex, month: string): boolean {
  const proposal = ctx.cfg.funnelStages.find((s) => s.value === 'proposal')?.value || 'proposal'
  if (stageEventsInMonth(ix, month).some((e) => e.to === proposal)) return true
  return eventsInMonth(ix, month).some((e) => KP_TEXT_TYPES.has(e.type) && KP_RE.test(e.text || ''))
}

function samplesDay(e: ReportEvent): string | null {
  if (isDay(e.sentDate)) return e.sentDate.slice(0, 10)
  return eventDay(e)
}

function samplesCount(ix: ClientIndex, month: string): number {
  return ix.events.filter((e) => e.type === 'samples_sent' && inMonth(samplesDay(e), month)).length
}

function handoverDay(ix: ClientIndex): string | null {
  if (isDay(ix.c.salesHandoverDate)) return ix.c.salesHandoverDate.slice(0, 10)
  return ix.firstSalesAssignedDay
}

function dealHappened(ctx: Ctx, ix: ClientIndex, month: string): boolean {
  return stageEventsInMonth(ix, month).some((e) => e.to === ctx.cfg.wonStage)
}

function closedEvents(ctx: Ctx, ix: ClientIndex, month: string): StageEvent[] {
  return stageEventsInMonth(ix, month).filter((e) => ctx.closed.has(e.to))
}

interface MonthMetrics {
  total: number
  created: number
  status: Record<Status, number>
  forward: number
  kp: number
  samples: number
  visits: number
  handovers: number
  deals: number
  dealsUsd: number
  rejects: number
  responsePct: number | null
  firstResponseHours: number | null
  touches: number
}

function computeMonth(ctx: Ctx, month: string): MonthMetrics {
  const end = monthEndDay(month)
  const status: Record<Status, number> = { active: 0, passive: 0, paused: 0, unrated: 0 }
  let total = 0
  let created = 0
  let forward = 0
  let kp = 0
  let samples = 0
  let visits = 0
  let handovers = 0
  let deals = 0
  let dealsUsd = 0
  let rejects = 0
  let touches = 0
  let answered = 0
  const hours: number[] = []

  for (const ix of ctx.index) {
    if (ix.createdDay <= end) {
      total += 1
      const st = statusAt(ctx, ix, month)
      if (st) status[st] += 1
    }
    const isNew = inMonth(ix.createdDay, month)
    if (isNew) {
      created += 1
      const first = ix.events.find((e) => isWork(e) && (e.createdMs ?? 0) >= (ix.c.createdMs ?? 0))
      if (first) {
        answered += 1
        if (ix.c.createdMs != null && first.createdMs != null) {
          hours.push(Math.max(0, (first.createdMs - ix.c.createdMs) / 3_600_000))
        }
      }
    }
    if (movedForward(ctx, ix, month)) forward += 1
    if (kpSent(ctx, ix, month)) kp += 1
    samples += samplesCount(ix, month)
    visits += eventsInMonth(ix, month, 'visit').length
    if (inMonth(handoverDay(ix), month)) handovers += 1
    if (dealHappened(ctx, ix, month)) {
      deals += 1
      dealsUsd += ctx.cfg.dealToUsd(ix.c.dealAmount) || 0
    }
    if (closedEvents(ctx, ix, month).length) rejects += 1
    touches += eventsInMonth(ix, month).filter(isWork).length
  }

  return {
    total,
    created,
    status,
    forward,
    kp,
    samples,
    visits,
    handovers,
    deals,
    dealsUsd: Math.round(dealsUsd),
    rejects,
    responsePct: created ? round1((answered / created) * 100) : null,
    firstResponseHours: hours.length ? round1(hours.reduce((s, h) => s + h, 0) / hours.length) : null,
    touches,
  }
}

function delta(cur: number | null, prev: number | null): number | null {
  if (cur == null || prev == null) return null
  return round1(cur - prev)
}

function buildSummary(cur: MonthMetrics, prev: MonthMetrics, online: OnlineSales): SummaryRow[] {
  const row = (
    id: string,
    label: string,
    unit: string,
    kind: MetricKind,
    a: number | null,
    b: number | null,
  ): SummaryRow => ({ id, label, unit, kind, cur: a, prev: b, delta: delta(a, b) })
  return [
    row('total', 'Всего лидов в базе на конец месяца', 'шт', 'count', cur.total, prev.total),
    row('created', 'Новых лидов за месяц', 'шт', 'count', cur.created, prev.created),
    row('active', 'Активные', 'шт', 'count', cur.status.active, prev.status.active),
    row('passive', 'Пассивные', 'шт', 'count', cur.status.passive, prev.status.passive),
    row('paused', 'На паузе', 'шт', 'count', cur.status.paused, prev.status.paused),
    row('unrated', 'Не оценены', 'шт', 'count', cur.status.unrated, prev.status.unrated),
    row('forward', 'Лидов, сменивших стадию вперёд за месяц', 'шт', 'count', cur.forward, prev.forward),
    row('kp', 'Отправлено КП за месяц (лидов)', 'шт', 'count', cur.kp, prev.kp),
    row('samples', 'Отправлено образцов за месяц (отправок)', 'шт', 'count', cur.samples, prev.samples),
    row('visits', 'Визитов на производство за месяц', 'шт', 'count', cur.visits, prev.visits),
    row('handovers', 'Передано в отдел продаж за месяц', 'шт', 'count', cur.handovers, prev.handovers),
    row('deals', 'Сделок за месяц', 'шт', 'count', cur.deals, prev.deals),
    row('dealsUsd', 'Сумма сделок за месяц', 'USD', 'usd', cur.dealsUsd, prev.dealsUsd),
    row('rejects', 'Отказов / в архив за месяц', 'шт', 'count', cur.rejects, prev.rejects),
    row('response', 'Ответ на запросы (ответили на новых лидов)', '%', 'percent', cur.responsePct, prev.responsePct),
    row('firstResponse', 'Среднее время первого ответа', 'часы', 'hours', cur.firstResponseHours, prev.firstResponseHours),
    row('touches', 'Всего касаний за месяц (записей активности)', 'шт', 'count', cur.touches, prev.touches),
    row('online', 'Онлайн-продажи Instagram / Telegram (ввод вручную)', 'сум', 'uzs', online.cur, online.prev),
  ]
}

function computeFunnel(ctx: Ctx, indexes: ClientIndex[], month: string, key: string, label: string): FunnelBlock {
  const end = monthEndDay(month)
  const stages = ctx.cfg.funnelStages
  const reached = stages.map(() => 0)
  const flow = stages.map(() => 0)
  const stayDays = stages.map(() => [] as number[])

  for (const ix of indexes) {
    if (ix.createdDay <= end) {
      const r = reachedRank(ctx, ix, end)
      for (let i = 0; i < stages.length; i += 1) if (r >= i) reached[i] += 1
    }
    const entered = new Set(stageEventsInMonth(ix, month).map((e) => e.to))
    stages.forEach((s, i) => {
      if (entered.has(s.value)) flow[i] += 1
    })
    for (const stay of completedStays(ix)) {
      if (!inMonth(stay.exit, month)) continue
      const i = ctx.rank.get(stay.stage)
      if (i == null || i < 0) continue
      stayDays[i].push(Math.max(0, dayDiff(stay.enter, stay.exit)))
    }
  }

  const rows: FunnelRow[] = stages.map((s, i) => ({
    stage: s.value,
    label: s.label,
    reached: reached[i],
    convPrev: i === 0 ? null : reached[i - 1] ? round1((reached[i] / reached[i - 1]) * 100) : null,
    convFirst: i === 0 ? null : reached[0] ? round1((reached[i] / reached[0]) * 100) : null,
    avgDays: stayDays[i].length
      ? round1(stayDays[i].reduce((a, b) => a + b, 0) / stayDays[i].length)
      : null,
    flowIn: flow[i],
  }))
  return { key, label, rows }
}

function directionLabels(ctx: Ctx, ix: ClientIndex): string {
  const names = ix.dirs.map((d) => ctx.cfg.directions.find((x) => x.value === d)?.label || d)
  return names.join(' + ')
}

function dir(ctx: Ctx, ix: ClientIndex): string {
  return directionLabels(ctx, ix) || '—'
}

function companyOf(ix: ClientIndex): string {
  return ix.c.company || ix.c.name || '—'
}

function country(ctx: Ctx, ix: ClientIndex): string {
  return ctx.cfg.countryName(ix.c.country)
}

function d(day: string | null | undefined): Cell {
  return isDay(day) ? { date: day.slice(0, 10) } : null
}

function leadManager(ix: ClientIndex): string {
  return ix.c.assignedToName || '—'
}

function matrixColumns(ctx: Ctx, indexes: ClientIndex[]): { value: string; label: string }[] {
  const cols = ctx.cfg.directions.map((x) => ({ value: x.value, label: x.label }))
  if (indexes.some((ix) => ix.dirs.length === 0)) cols.push({ value: '_none', label: 'Не указано' })
  return cols
}

function inColumn(ix: ClientIndex, col: string): boolean {
  return col === '_none' ? ix.dirs.length === 0 : ix.dirs.includes(col)
}

function usdOf(ctx: Ctx, amount: number | null, currency: string): number {
  if (amount == null) return 0
  const rate = ctx.cfg.usdRates[currency || 'USD'] ?? 1
  return amount * rate
}

function sheetStatusDirection(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const present = ctx.index.filter((ix) => ix.createdDay <= end)
  const cols = matrixColumns(ctx, present)
  const rows: { key: Status; label: string }[] = [
    { key: 'active', label: 'Активные' },
    { key: 'passive', label: 'Пассивные' },
    { key: 'paused', label: 'На паузе' },
    { key: 'unrated', label: 'Не оценены' },
  ]
  const status = new Map(present.map((ix) => [ix.c.id, statusAt(ctx, ix, month)]))
  const out: Cell[][] = rows.map((r) => {
    const list = present.filter((ix) => status.get(ix.c.id) === r.key)
    return [r.label, ...cols.map((c) => list.filter((ix) => inColumn(ix, c.value)).length), list.length]
  })
  out.push(['Итого', ...cols.map((c) => present.filter((ix) => inColumn(ix, c.value)).length), present.length])
  return { name: 'Статус × Направление', headers: ['Статус', ...cols.map((c) => c.label), 'Итого'], rows: out }
}

function sheetStageDirection(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const present = ctx.index.filter((ix) => ix.createdDay <= end)
  const cols = matrixColumns(ctx, present)
  const stageOf = new Map(present.map((ix) => [ix.c.id, stageAt(ix, end) || '']))
  const out: Cell[][] = []
  for (const s of ctx.cfg.funnelStages) {
    const list = present.filter((ix) => stageOf.get(ix.c.id) === s.value)
    out.push([s.label, ...cols.map((c) => list.filter((ix) => inColumn(ix, c.value)).length), list.length])
  }
  const archived = present.filter((ix) => ctx.closed.has(stageOf.get(ix.c.id) || ''))
  out.push(['Отказ / Архив', ...cols.map((c) => archived.filter((ix) => inColumn(ix, c.value)).length), archived.length])
  out.push(['Итого', ...cols.map((c) => present.filter((ix) => inColumn(ix, c.value)).length), present.length])
  return { name: 'Стадия × Направление', headers: ['Стадия', ...cols.map((c) => c.label), 'Итого'], rows: out }
}

function sheetFunnel(blocks: FunnelBlock[]): ReportSheet {
  const rows: Cell[][] = []
  for (const b of blocks) {
    for (const r of b.rows) {
      rows.push([b.label, r.label, r.reached, r.convPrev, r.convFirst, r.avgDays, r.flowIn])
    }
  }
  return {
    name: 'Воронка',
    headers: [
      'Направление',
      'Стадия',
      'Дошли до этапа (накопительно)',
      'Конверсия из предыдущего этапа, %',
      'Конверсия от первого этапа, %',
      'Среднее время в стадии, дней',
      'Перешли в стадию за месяц',
    ],
    rows,
  }
}

function sheetMovement(ctx: Ctx, month: string): ReportSheet {
  const rows: { sort: number; row: Cell[] }[] = []
  for (const ix of ctx.index) {
    for (const e of stageEventsInMonth(ix, month)) {
      rows.push({
        sort: e.ms,
        row: [
          d(e.day),
          ix.c.name || '—',
          ix.c.company || '—',
          country(ctx, ix),
          dir(ctx, ix),
          e.from ? ctx.labelOf(e.from) : '—',
          ctx.labelOf(e.to),
          leadManager(ix),
        ],
      })
    }
  }
  rows.sort((a, b) => a.sort - b.sort)
  return {
    name: 'Движение за месяц',
    headers: ['Дата', 'Контакт', 'Компания', 'Страна', 'Направление', 'Из стадии', 'В стадию', 'Менеджер по лидам'],
    rows: rows.map((r) => r.row),
  }
}

function sourceText(ctx: Ctx, ix: ClientIndex): string {
  const base = ctx.cfg.sourceLabel(ix.c.source)
  if (base === 'Выставка' && ix.c.exhibitionName) return `Выставка: ${ix.c.exhibitionName}`
  if (base === 'Другое') {
    const detail = ctx.cfg.sourceDetail(ix.c.source)
    if (detail && detail !== 'Другое') return `Другое (${detail})`
  }
  return base
}

function sheetNewLeads(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const list = ctx.index
    .filter((ix) => inMonth(ix.createdDay, month))
    .sort((a, b) => (a.c.createdMs ?? 0) - (b.c.createdMs ?? 0))
  const labels: Record<Status, string> = {
    active: 'Активный',
    passive: 'Пассивный',
    paused: 'На паузе',
    unrated: 'Не оценён',
  }
  return {
    name: 'Новые лиды',
    headers: [
      'Дата создания',
      'Контакт',
      'Компания',
      'Страна',
      'Направление',
      'Источник',
      'Интерес',
      'Текущая стадия',
      'Статус',
      'Менеджер по лидам',
    ],
    rows: list.map((ix) => [
      d(ix.createdDay),
      ix.c.name || '—',
      ix.c.company || '—',
      country(ctx, ix),
      dir(ctx, ix),
      sourceText(ctx, ix),
      ctx.cfg.interestOf(ix.c) || '—',
      ctx.labelOf(stageAt(ix, end) || ix.c.stage),
      labels[statusAt(ctx, ix, month) || 'unrated'],
      leadManager(ix),
    ]),
  }
}

function sheetHandovers(ctx: Ctx, month: string): ReportSheet {
  const list = ctx.index
    .map((ix) => ({ ix, day: handoverDay(ix) }))
    .filter((x) => inMonth(x.day, month))
    .sort((a, b) => String(a.day).localeCompare(String(b.day)))
  const rows: Cell[][] = list.map(({ ix, day }) => [
    d(day),
    ix.c.company || '—',
    ix.c.name || '—',
    country(ctx, ix),
    dir(ctx, ix),
    leadManager(ix),
    ix.c.salesManagerName || '—',
    ctx.cfg.interestOf(ix.c) || '—',
    ix.c.expectedQty,
    ctx.cfg.unitLabel(ix.c.expectedUnit) || null,
    ix.c.expectedAmount,
    ix.c.expectedCurrency || null,
    ctx.cfg.salesStatusLabel(ix.c.salesStatus) || '—',
    ix.c.orderAmount,
    ix.c.orderAmount != null ? ix.c.expectedCurrency || null : null,
  ])

  const groups = new Map<string, { manager: string; currency: string; count: number; expected: number; order: number }>()
  for (const { ix } of list) {
    const manager = ix.c.salesManagerName || '—'
    const currency = ix.c.expectedCurrency || ''
    const key = `${manager}\u0000${currency}`
    const g = groups.get(key) || { manager, currency, count: 0, expected: 0, order: 0 }
    g.count += 1
    g.expected += ix.c.expectedAmount || 0
    g.order += ix.c.orderAmount || 0
    groups.set(key, g)
  }
  if (groups.size) {
    rows.push([])
    rows.push([
      'Итого по менеджерам отдела продаж',
      'Менеджер отдела продаж',
      'Валюта',
      'Передач',
      'Ожидаемая сумма',
      'Сумма заказов',
    ])
    for (const g of [...groups.values()].sort((a, b) => a.manager.localeCompare(b.manager, 'ru'))) {
      rows.push(['', g.manager, g.currency || null, g.count, g.expected, g.order])
    }
  }
  return {
    name: 'Переданы в отдел продаж',
    headers: [
      'Дата передачи',
      'Компания',
      'Контакт',
      'Страна',
      'Направление',
      'Менеджер по лидам',
      'Менеджер отдела продаж',
      'Что интересует',
      'Ожидаемый объём',
      'Ед. изм.',
      'Ожидаемая сумма',
      'Валюта',
      'Статус у продаж',
      'Сумма первого заказа',
      'Валюта заказа',
    ],
    rows,
  }
}

function sheetTop(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const wanted = new Set(['proposal', 'brief', 'contract'])
  const list = ctx.index
    .filter((ix) => ix.createdDay <= end && wanted.has(stageAt(ix, end) || ''))
    .map((ix) => ({ ix, usd: usdOf(ctx, ix.c.expectedAmount, ix.c.expectedCurrency) }))
    .sort((a, b) => b.usd - a.usd)
    .slice(0, 10)
  return {
    name: 'Перспективные клиенты (топ-10)',
    headers: [
      'Компания',
      'Страна',
      'Направление',
      'Стадия',
      'Ожидаемая сумма',
      'Валюта',
      'Вероятность, %',
      'Следующий шаг',
      'Срок шага',
      'Ответственный',
    ],
    rows: list.map(({ ix }) => [
      companyOf(ix),
      country(ctx, ix),
      dir(ctx, ix),
      ctx.labelOf(stageAt(ix, end)),
      ix.c.expectedAmount,
      ix.c.expectedCurrency || null,
      ix.c.probability,
      ix.c.nextStep || '—',
      d(ix.c.nextStepDeadline),
      leadManager(ix),
    ]),
  }
}

function lastTouchAt(ix: ClientIndex, end: string): string | null {
  let last: string | null = null
  for (const e of ix.events) {
    if (!isWork(e)) continue
    const day = eventDay(e)
    if (day && day <= end && (!last || day > last)) last = day
  }
  if (last) return last
  const t = ix.c.lastTouchDate
  if (isDay(t) && t.slice(0, 10) <= end) return t.slice(0, 10)
  return null
}

function sheetStuck(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const list: { ix: ClientIndex; days: number; touch: string | null }[] = []
  for (const ix of ctx.index) {
    if (ix.createdDay > end) continue
    const stage = stageAt(ix, end)
    if (!stage || ctx.closed.has(stage) || stage === ctx.cfg.wonStage) continue
    const days = dayDiff(stageEnterDay(ix, end), end)
    const touch = lastTouchAt(ix, end)
    const idle = dayDiff(touch || ix.createdDay, end)
    if (days > ctx.cfg.stuckStageDays || idle >= ctx.cfg.idleDays) list.push({ ix, days, touch })
  }
  list.sort((a, b) => b.days - a.days)
  return {
    name: 'Зависшие',
    headers: [
      'Компания',
      'Стадия',
      'Дней в стадии',
      'Последнее касание',
      'Статус ожидания',
      'Следующий шаг',
      'Менеджер',
    ],
    rows: list.map(({ ix, days, touch }) => [
      companyOf(ix),
      ctx.labelOf(stageAt(ix, end)),
      days,
      d(touch),
      ix.c.waitStatus || '—',
      ix.c.nextStep || '—',
      leadManager(ix),
    ]),
  }
}

function sheetRejects(ctx: Ctx, month: string): ReportSheet {
  const rows: { ms: number; row: Cell[] }[] = []
  for (const ix of ctx.index) {
    for (const e of closedEvents(ctx, ix, month)) {
      rows.push({
        ms: e.ms,
        row: [
          d(e.day),
          companyOf(ix),
          country(ctx, ix),
          dir(ctx, ix),
          e.from ? ctx.labelOf(e.from) : '—',
          ctx.cfg.rejectReasonLabel(ix.c.rejectReason) || 'Не указана',
        ],
      })
    }
  }
  rows.sort((a, b) => a.ms - b.ms)
  return {
    name: 'Отказы',
    headers: ['Дата', 'Компания', 'Страна', 'Направление', 'Стадия на момент отказа', 'Причина'],
    rows: rows.map((r) => r.row),
  }
}

function regionOf(ctx: Ctx, code: string | null): string {
  if (!code) return 'Другое'
  if (code === 'RU') return 'Россия'
  if (code === 'UZ') return 'Узбекистан'
  if (ctx.cfg.isEuropeCountry(code)) return 'Европа'
  if (ctx.cfg.cisCodes.includes(code)) return 'СНГ'
  return 'Другое'
}

function sheetGeo(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const present = ctx.index.filter((ix) => ix.createdDay <= end)
  const rankAtEnd = new Map(present.map((ix) => [ix.c.id, reachedRank(ctx, ix, end)]))
  const stages = ctx.cfg.funnelStages
  const idx = (value: string) => stages.findIndex((s) => s.value === value)
  const briefI = idx('brief')
  const contractI = idx('contract')
  const dealI = idx(ctx.cfg.wonStage)

  const metrics = (list: ClientIndex[]): Cell[] => {
    const at = (i: number) => (i < 0 ? 0 : list.filter((ix) => (rankAtEnd.get(ix.c.id) ?? -1) >= i).length)
    const deals = at(dealI)
    return [
      list.length,
      list.filter((ix) => inMonth(ix.createdDay, month)).length,
      at(briefI),
      at(contractI),
      deals,
      list.length ? round1((deals / list.length) * 100) : null,
    ]
  }

  const rows: Cell[][] = []
  const group = (section: string, keyOf: (ix: ClientIndex) => string, order?: string[]) => {
    const map = new Map<string, ClientIndex[]>()
    for (const ix of present) {
      const k = keyOf(ix)
      const list = map.get(k)
      if (list) list.push(ix)
      else map.set(k, [ix])
    }
    const keys = order
      ? [...order.filter((k) => map.has(k)), ...[...map.keys()].filter((k) => !order.includes(k))]
      : [...map.keys()].sort((a, b) => (map.get(b)?.length || 0) - (map.get(a)?.length || 0))
    for (const k of keys) rows.push([section, k, ...metrics(map.get(k) || [])])
  }
  group('Страна', (ix) => country(ctx, ix))
  group('Регион', (ix) => regionOf(ctx, ix.c.country), ['Россия', 'СНГ', 'Европа', 'Узбекистан', 'Другое'])
  group('Источник', (ix) => {
    const s = ctx.cfg.sourceLabel(ix.c.source)
    return s
  })
  const exhibitions = present.filter((ix) => ctx.cfg.sourceLabel(ix.c.source) === 'Выставка')
  const byName = new Map<string, ClientIndex[]>()
  for (const ix of exhibitions) {
    const name = ix.c.exhibitionName || 'без названия'
    const list = byName.get(name)
    if (list) list.push(ix)
    else byName.set(name, [ix])
  }
  for (const [name, list] of [...byName.entries()].sort((a, b) => b[1].length - a[1].length)) {
    rows.push(['Выставка', name, ...metrics(list)])
  }
  return {
    name: 'География и источники',
    headers: [
      'Раздел',
      'Название',
      'Всего лидов',
      'Новых за месяц',
      'Дошли до ТЗ',
      'Дошли до Договора',
      'Сделка',
      'Конверсия в сделку, %',
    ],
    rows,
  }
}

function sheetManagers(ctx: Ctx, month: string): ReportSheet {
  const end = monthEndDay(month)
  const map = new Map<string, { name: string; list: ClientIndex[] }>()
  for (const ix of ctx.index) {
    const key = ix.c.assignedTo || '—'
    const g = map.get(key) || { name: ix.c.assignedToName || '—', list: [] }
    g.list.push(ix)
    map.set(key, g)
  }
  const rows: Cell[][] = [...map.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    .map(({ name, list }) => {
      const inWork = list.filter((ix) => {
        if (ix.createdDay > end) return false
        const st = stageAt(ix, end)
        return Boolean(st) && !ctx.closed.has(st as string) && st !== ctx.cfg.wonStage
      }).length
      return [
        name,
        inWork,
        list.filter((ix) => inMonth(ix.createdDay, month)).length,
        list.reduce((s, ix) => s + eventsInMonth(ix, month).filter(isWork).length, 0),
        list.filter((ix) => movedForward(ctx, ix, month)).length,
        list.filter((ix) => kpSent(ctx, ix, month)).length,
        list.reduce((s, ix) => s + samplesCount(ix, month), 0),
        list.filter((ix) => inMonth(handoverDay(ix), month)).length,
        list.filter((ix) => dealHappened(ctx, ix, month)).length,
      ]
    })
  return {
    name: 'Менеджеры по лидам',
    headers: [
      'Менеджер',
      'Лидов в работе',
      'Новых за месяц',
      'Касаний',
      'Продвинуто по стадиям',
      'КП',
      'Образцы',
      'Передано в продажи',
      'Сделки',
    ],
    rows,
  }
}

function sheetSummary(rows: SummaryRow[]): ReportSheet {
  return {
    name: 'Сводка',
    headers: ['Показатель', 'Этот месяц', 'Пред. месяц', 'Δ', 'Ед. изм.'],
    rows: rows.map((r) => [r.label, r.cur, r.prev, r.delta, r.unit]),
  }
}

const NOTES: [string, string][] = [
  ['Источник данных', 'Журнал Истории (client_history) и карточки клиентов. ИИ не используется.'],
  ['Даты и месяцы', 'Границы месяца и даты событий — по часовому поясу Asia/Tashkent.'],
  ['Срез на конец месяца', 'Стадия на последний день месяца восстанавливается по датам смены стадий; если смен не было — берётся стадия карточки.'],
  ['Всего лидов', 'Карточки, созданные не позже последнего дня месяца. Удалённые карточки в отчёт не попадают.'],
  ['Статус активности', 'На паузе — последний статус ожидания «пауза». Активный — в месяце есть хотя бы одна запись работы по лиду. Пассивный — записей нет. Не оценён — лид закрыт (отказ/архив) на конец месяца либо создан в этом месяце без единой записи.'],
  ['Направления', 'Ткань, ГП, Европа по стране и продукции карточки. Лид с двумя направлениями попадает в обе колонки, в «Итого» считается один раз.'],
  ['Новые лиды', 'Дата создания карточки внутри месяца.'],
  ['Стадия вперёд', 'Лиды, у которых в месяце была смена стадии на более позднюю этапа воронки (один лид — один раз).'],
  ['КП', 'Лиды, у которых в месяце была смена стадии на «КП отправлено» либо запись, где упомянуто КП / коммерческое предложение.'],
  ['Образцы', 'Количество записей «Отправка образцов» (по дате отправки, если она указана).'],
  ['Визиты', 'Количество записей «Визит» в Истории, созданных в месяце.'],
  ['Передано в продажи', 'Лиды, у которых «Дата передачи» (или первая запись о подключении менеджера продаж) попадает в месяц.'],
  ['Сделки и отказы', 'Лиды, у которых в месяце была смена стадии на «Сделка» либо на Отказ / Провалено / Заброшено. Сумма сделок — поле «Сумма сделки», суммы от 100 000 считаются в сумах по курсу 12 500 (как в KPI), итог в USD.'],
  ['Ответ на запросы', 'Новые лиды месяца, по которым есть хотя бы одна запись после создания карточки, делённые на все новые лиды.'],
  ['Время первого ответа', 'Среднее время от создания карточки до первой записи в Истории, в часах.'],
  ['Касания', 'Все записи Истории за месяц, кроме служебной «создан».'],
  ['Воронка', '«Дошли до этапа» — лиды, которые были на этой стадии или дальше (по всем сменам стадий в Истории). Время в стадии — по завершённым пребываниям, которые закончились в месяце.'],
  ['Топ-10 и вероятность', 'Вероятность и ожидаемая сумма вводятся в карточке. Сортировка по сумме в USD по приблизительному курсу (EUR 1.1, RUB 1/90, UZS 1/12 500); в листе суммы остаются в своей валюте.'],
  ['Зависшие', 'Открытые лиды, у которых на конец месяца стадия длится дольше порога либо нет записей работы 10 и более дней.'],
  ['Менеджеры по лидам', 'Все цифры привязаны к текущему менеджеру по лидам в карточке.'],
  ['Источники', 'Источники из CRM сведены к справочнику: Выставка, Почта, Telegram, WhatsApp, MAX, Сайт, Рекомендация, Другое. Instagram, Textile Finds, звонок, шоурум и т.п. попадают в «Другое»; в листе «Новые лиды» название источника сохранено в скобках.'],
  ['Онлайн-продажи', 'В CRM нет данных по продажам Instagram / Telegram, значение вводится вручную на странице отчёта.'],
]

function sheetNotes(): ReportSheet {
  return { name: 'Пояснения', headers: ['Тема', 'Как считаем'], rows: NOTES.map(([a, b]) => [a, b]) }
}

function applyFilters(clients: ReportClient[], cfg: ReportConfig, filters: ReportFilters): ReportClient[] {
  return clients.filter((c) => {
    if (filters.managerId && filters.managerId !== 'all' && c.assignedTo !== filters.managerId) return false
    if (filters.direction && filters.direction !== 'all') {
      const dirs = cfg.directionsOf(c)
      if (filters.direction === '_none' ? dirs.length > 0 : !dirs.includes(filters.direction)) return false
    }
    return true
  })
}

export function buildPresentationReport(input: {
  clients: ReportClient[]
  events: ReportEvent[]
  month: string
  config: ReportConfig
  filters?: ReportFilters
  onlineSales?: OnlineSales
}): PresentationReport {
  const { month, config } = input
  const clients = applyFilters(input.clients, config, input.filters || {})
  const ids = new Set(clients.map((c) => c.id))
  const events = input.events.filter((e) => ids.has(e.clientId))
  const rank = new Map<string, number>()
  config.funnelStages.forEach((s, i) => rank.set(s.value, i))
  const closed = new Set(config.closedStages.map((s) => s.value))
  const labels = new Map([...config.funnelStages, ...config.closedStages].map((s) => [s.value, s.label]))
  const ctx: Ctx = {
    cfg: config,
    index: buildIndex(clients, events, config),
    rank,
    closed,
    labelOf: (stage) => (stage ? labels.get(stage) || stage : '—'),
    today: config.today || dayOfMs(Date.now()),
  }

  const prevMonth = prevMonthOf(month)
  const cur = computeMonth(ctx, month)
  const prev = computeMonth(ctx, prevMonth)
  const summary = buildSummary(cur, prev, input.onlineSales || { cur: null, prev: null })

  const funnel = computeFunnel(ctx, ctx.index, month, 'all', 'Все направления')
  const funnelByDirection = config.directions.map((x) =>
    computeFunnel(
      ctx,
      ctx.index.filter((ix) => ix.dirs.includes(x.value)),
      month,
      x.value,
      x.label,
    ),
  )

  const sheets: ReportSheet[] = [
    sheetSummary(summary),
    sheetStatusDirection(ctx, month),
    sheetStageDirection(ctx, month),
    sheetFunnel([funnel, ...funnelByDirection]),
    sheetMovement(ctx, month),
    sheetNewLeads(ctx, month),
    sheetHandovers(ctx, month),
    sheetTop(ctx, month),
    sheetStuck(ctx, month),
    sheetRejects(ctx, month),
    sheetGeo(ctx, month),
    sheetManagers(ctx, month),
    sheetNotes(),
  ]
  return { month, prevMonth, summary, funnel, funnelByDirection, sheets }
}
