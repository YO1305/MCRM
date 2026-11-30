/** KPI lead: substantial manager work, not every comment. Plan should land ~80–90%, not 150%. */

export const KPI_SKIP_TYPES = new Set<string>(['created', 'system', 'auto'])

export const KPI_STEP_TYPE_LABELS: Record<string, string> = {
  note: 'комментарий по клиенту',
  call: 'итог звонка',
  sales_note: 'комментарий продаж',
  sales_assigned: 'передача в продажи',
  stage_change: 'сдвиг этапа',
  next_step: 'следующий шаг',
  visit: 'визит',
  samples_sent: 'отправка образцов',
}

/** Always a KPI moment if the record exists. */
const STRONG_TYPES = new Set(['call', 'visit', 'samples_sent', 'stage_change', 'next_step'])

/** Comment counts as a KPI moment only with commercial substance. */
const SUBSTANCE_RE =
  /кп|коммерческ|прайс|каталог|образц|тз|техническ|спецификац|договор|сч[её]т|инвойс|артикул|созвон|звонок|визит|выкрас|плотн|ширин|отправ|предложени/i

export type LeadStepKind = 'manager' | 'wait' | 'noise' | 'light'

export interface LeadStepClass {
  kpiCounted: boolean
  countsAsWork: boolean
  kind: LeadStepKind
  why: string
  label: string
  strong: boolean
}

export interface KpiLeadScore {
  significantMoments: number
  qualifies: boolean
  reason: string
  days: number
  types: number
  hasStrong: boolean
  hasLive: boolean
  hasOffer: boolean
  silenceDays: number
  abandoned: boolean
}

export function isPauseText(value: string | null | undefined): boolean {
  return String(value || '').toLowerCase().includes('на паузе')
}

function hasSubstance(text: string): boolean {
  return SUBSTANCE_RE.test(text)
}

export function classifyLeadHistoryEntry(entry: {
  type?: string
  text?: string | null
}): LeadStepClass {
  const type = String(entry.type || '')
  const text = String(entry.text || '').trim()
  const typeLabel = KPI_STEP_TYPE_LABELS[type] || type || 'запись'

  if (KPI_SKIP_TYPES.has(type)) {
    return {
      kpiCounted: false,
      countsAsWork: false,
      kind: 'noise',
      why: 'Системная запись / «клиент создан» — не шаг по лиду.',
      label: typeLabel,
      strong: false,
    }
  }

  if (type === 'wait_status' && isPauseText(text)) {
    return {
      kpiCounted: false,
      countsAsWork: false,
      kind: 'noise',
      why: 'Только «на паузе». Лид не активный и в KPI не идёт.',
      label: 'пауза',
      strong: false,
    }
  }

  if (type === 'wait_status') {
    return {
      kpiCounted: false,
      countsAsWork: true,
      kind: 'wait',
      why: 'Ожидание. Клиент может быть активным, но это не шаг KPI.',
      label: 'ожидание',
      strong: false,
    }
  }

  if (type === 'sales_assigned') {
    return {
      kpiCounted: false,
      countsAsWork: true,
      kind: 'light',
      why: 'Передача в продажи — активность, не коммерческий шаг по клиенту.',
      label: typeLabel,
      strong: false,
    }
  }

  if (STRONG_TYPES.has(type) || hasSubstance(text)) {
    const strong = STRONG_TYPES.has(type) || /кп|коммерческ|прайс|образц|тз|договор|созвон|звонок|визит/i.test(text)
    return {
      kpiCounted: true,
      countsAsWork: true,
      kind: 'manager',
      why: strong
        ? `Содержательный шаг: ${typeLabel}. Идёт в KPI.`
        : `Шаг по сути работы (${typeLabel}). Идёт в KPI.`,
      label: typeLabel,
      strong,
    }
  }

  return {
    kpiCounted: false,
    countsAsWork: true,
    kind: 'light',
    why: 'Короткий комментарий без сути (типа «написала»). Лид активный, в KPI эта строка не идёт.',
    label: typeLabel,
    strong: false,
  }
}

export function countKpiLeadSteps(
  entries: { type?: string; text?: string | null }[],
): number {
  return entries.filter((e) => classifyLeadHistoryEntry(e).kpiCounted).length
}

export function hasCrmWork(entries: { type?: string; text?: string | null }[]): boolean {
  return entries.some((e) => classifyLeadHistoryEntry(e).countsAsWork)
}

function tashkentDay(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' })
}

export function entryDay(entry: { date?: string; createdAt?: unknown }): string {
  if (typeof entry.date === 'string' && entry.date.length >= 10) return entry.date.slice(0, 10)
  const raw = entry.createdAt
  if (typeof raw === 'string' && raw.length >= 10) return raw.slice(0, 10)
  if (typeof raw === 'object' && raw !== null) {
    const withToDate = raw as { toDate?: () => Date }
    if (typeof withToDate.toDate === 'function') {
      try {
        return tashkentDay(withToDate.toDate())
      } catch {
        /* ignore */
      }
    }
    const seconds = (raw as { seconds?: number }).seconds ?? (raw as { _seconds?: number })._seconds
    if (typeof seconds === 'number') {
      return tashkentDay(new Date(seconds * 1000))
    }
  }
  return ''
}

/** KPI «заброшен»: 10+ дней тишины после последнего шага до конца месяца. Не путать с CRM-касанием 14 дней. */
export const ABANDONED_SILENCE_DAYS = 10

function monthCutoffDay(month: string, today = new Date()): string {
  if (!/^\d{4}-\d{2}$/.test(month)) return ''
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0)
  const end = `${y}-${String(m).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}`
  const todayStr = tashkentDay(today)
  if (todayStr.startsWith(month) && todayStr < end) return todayStr
  return end
}

function daysBetweenIso(from: string, to: string): number {
  if (from.length < 10 || to.length < 10) return 0
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00`)
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.round((b - a) / 86400000)
}

export function evaluateKpiLead(
  entries: { type?: string; text?: string | null; date?: string; createdAt?: unknown }[],
  minMoments: number,
  month?: string,
): KpiLeadScore {
  const rows = (entries || []).map((e) => ({
    ...classifyLeadHistoryEntry(e),
    type: String(e.type || ''),
    day: entryDay(e),
    text: String(e.text || ''),
  }))
  const steps = rows.filter((r) => r.kpiCounted)
  const n = steps.length
  const days = new Set(steps.map((s) => s.day).filter((d) => d.length >= 10)).size
  const types = new Set(steps.map((s) => s.type).filter(Boolean)).size
  const hasCallOrVisit = steps.some(
    (s) => s.type === 'call' || s.type === 'visit' || /созвон|позвон|визит/i.test(s.text),
  )
  const hasCommercial = steps.some(
    (s) =>
      s.type === 'samples_sent' ||
      s.type === 'stage_change' ||
      s.type === 'next_step' ||
      /кп|коммерческ|прайс|образц/i.test(s.text),
  )

  const lastKpiDay = steps
    .map((s) => s.day)
    .filter((d) => d.length >= 10)
    .sort()
    .at(-1) || ''
  const inferredMonth = month || lastKpiDay.slice(0, 7)
  const cutoff = monthCutoffDay(inferredMonth)
  const silenceDays = lastKpiDay && cutoff ? daysBetweenIso(lastKpiDay, cutoff) : 0
  const abandoned = Boolean(lastKpiDay) && silenceDays >= ABANDONED_SILENCE_DAYS

  const parts: string[] = []
  if (n < minMoments) parts.push(`содержательных шагов ${n} из ${minMoments}`)
  if (days < 2) parts.push(`дней с работой ${days} из 2`)
  if (types < 2) parts.push(`видов работы ${types} из 2`)
  if (abandoned) {
    parts.push(`тишина ${silenceDays} дн. после последней работы (лимит ${ABANDONED_SILENCE_DAYS})`)
  }

  const qualifies = n >= minMoments && days >= 2 && types >= 2 && !abandoned
  const reason = qualifies
    ? `KPI-лид: ${n} шагов за ${days} дн., ${types} вида работы. Последняя работа ${lastKpiDay}, тишины ${silenceDays} дн.`
    : `Не KPI-лид: ${parts.join('; ') || 'нет содержательных шагов'}. Активный клиент (есть запись в истории) сам по себе в зарплату не идёт.`

  return {
    significantMoments: n,
    qualifies,
    reason,
    days,
    types,
    hasStrong: hasCallOrVisit && hasCommercial,
    hasLive: hasCallOrVisit,
    hasOffer: hasCommercial,
    silenceDays,
    abandoned,
  }
}

export function describeKpiSteps(
  entries: { type?: string; text?: string | null; date?: string; createdAt?: unknown }[],
  minMoments: number,
  month?: string,
): string {
  return evaluateKpiLead(entries, minMoments, month).reason
}

type Hist = { type?: string; text?: string | null; date?: string; createdAt?: unknown }

export function kpiClockStart(
  client: { waitStatus?: string | null; workResumedDate?: string | null; openedDate?: string | null },
  history: Hist[],
): string | null {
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
  const lastPause = pauseDays.at(-1)
  if (!lastPause) return String(client?.openedDate || '').slice(0, 10) || null
  const after = rows
    .filter((r) => r.day > lastPause && classifyLeadHistoryEntry(r).countsAsWork)
    .map((r) => r.day)
    .sort()
  return after[0] || null
}

export function historyForKpiClock(client: { waitStatus?: string | null; workResumedDate?: string | null; openedDate?: string | null }, history: Hist[]): Hist[] {
  if (isPauseText(client?.waitStatus)) return []
  const start = kpiClockStart(client, history)
  if (!start) {
    const hadPause = (history || []).some(
      (e) => String(e.type || '') === 'wait_status' && isPauseText(e.text),
    )
    return hadPause ? [] : history || []
  }
  return (history || []).filter((e) => {
    const day = entryDay(e)
    return !day || day >= start
  })
}

/** Шаги KPI считаются только в выбранном месяце, не за всё время ведения. */
export function historyForKpiMonth(
  client: { waitStatus?: string | null; workResumedDate?: string | null; openedDate?: string | null },
  history: Hist[],
  month: string,
): Hist[] {
  return historyForKpiClock(client, history).filter((e) => {
    const day = entryDay(e)
    return day.length >= 10 && day.startsWith(month)
  })
}
