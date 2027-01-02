import kpiRules from '../../shared/kpiRules.cjs'

export const KPI_RULES_VERSION: number = kpiRules.KPI_RULES_VERSION
export const ABANDONED_SILENCE_DAYS: number = kpiRules.ABANDONED_SILENCE_DAYS
export const KPI_SKIP_TYPES: Set<string> = kpiRules.KPI_SKIP_TYPES
export const KPI_STEP_TYPE_LABELS: Record<string, string> = kpiRules.KPI_STEP_TYPE_LABELS

export type LeadStepKind = 'manager' | 'wait' | 'noise' | 'light'

export interface LeadStepClass {
  kpiCounted: boolean
  isStep: boolean
  countsAsWork: boolean
  kind: LeadStepKind
  why: string
  reason?: string
  label: string
  strong: boolean
}

export interface KpiLeadScore {
  significantMoments: number
  steps: number
  qualifies: boolean
  qualified: boolean
  reason: string
  days: number
  types: number
  kinds: number
  hasStrong: boolean
  hasLive: boolean
  hasOffer: boolean
  silenceDays: number
  abandoned: boolean
  failReason?: string
  version?: number
  lastStepDay?: string
  autoDeal?: boolean
  activeMonthsCount?: number
  categories?: string[]
}

type Hist = { type?: string; text?: string | null; date?: string; createdAt?: unknown; fromStage?: string | null; toStage?: string | null }

export function isPauseText(value: string | null | undefined): boolean {
  return kpiRules.isPauseText(value)
}

export function tashkentDay(value: unknown): string {
  return kpiRules.tashkentDay(value)
}

export function classifyLeadHistoryEntry(entry: {
  type?: string
  text?: string | null
  fromStage?: string | null
  toStage?: string | null
}): LeadStepClass {
  return kpiRules.classifyEntry(entry) as LeadStepClass
}

export function countKpiLeadSteps(entries: { type?: string; text?: string | null }[]): number {
  return kpiRules.countKpiLeadSteps(entries)
}

export function hasCrmWork(entries: { type?: string; text?: string | null }[]): boolean {
  return kpiRules.hasCrmWork(entries)
}

export function entryDay(entry: Hist): string {
  return kpiRules.entryDay(entry)
}

export function evaluateKpiLead(
  entries: Hist[],
  minMoments: number,
  month?: string,
): KpiLeadScore {
  return kpiRules.evaluateKpiLead(entries, minMoments, month) as KpiLeadScore
}

export function evaluateLeadMonth(
  client: Record<string, unknown>,
  history: Hist[],
  month: string,
  options?: Record<string, unknown>,
): KpiLeadScore {
  return kpiRules.evaluateLeadMonth(client, history, month, options) as KpiLeadScore
}

export function describeKpiSteps(entries: Hist[], minMoments: number, month?: string): string {
  return kpiRules.describeKpiSteps(entries, minMoments, month)
}

export function kpiClockStart(
  client: { waitStatus?: string | null; workResumedDate?: string | null; openedDate?: string | null },
  history: Hist[],
): string | null {
  return kpiRules.kpiClockStart(client, history)
}

export function historyForKpiClock(
  client: { waitStatus?: string | null; workResumedDate?: string | null; openedDate?: string | null },
  history: Hist[],
): Hist[] {
  return kpiRules.historyForKpiClock(client, history)
}

export function historyForKpiMonth(
  client: { waitStatus?: string | null; workResumedDate?: string | null; openedDate?: string | null },
  history: Hist[],
  month: string,
): Hist[] {
  return kpiRules.historyForKpiMonth(client, history, month)
}

export function activeMonthsFromOpened(
  client: { openedDate?: string | null; openedMonth?: string | null },
  month: string,
): number {
  return kpiRules.activeMonthsFromOpened(client, month)
}

export function leadCategories(client: Record<string, unknown>): string[] {
  return kpiRules.leadCategories(client)
}
