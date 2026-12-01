export type LeadCategory = 'fabric' | 'finished' | 'europe'

export interface KpiLeadLog {
  id: string
  clientId: string
  clientName: string
  assignedTo: string
  assignedToName: string
  /** Основная категория (для старых записей и отображения) */
  category: LeadCategory | 'unset'
  /** Все категории лида (europe ИЛИ fabric/finished) */
  categories?: LeadCategory[]
  country?: string | null
  month: string
  significantMoments?: number
  steps?: number
  days?: number
  kinds?: number
  lastStepDay?: string
  silenceDays?: number
  reason?: string
  rulesVersion?: number
  failReason?: string
  qualifiedAt?: unknown
  activeMonthsCount?: number
  source?: string
  overrideBy?: string | null
  overrideByName?: string | null
  overrideAt?: unknown
  fixedAt: unknown
  stage: string
}

export interface KpiLeadCounts {
  fabric: number
  finished: number
  europe: number
  total: number
}
