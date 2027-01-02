import { funnelStages, closedStages } from '@/constants/clientStages'
import { countryName, isEuropeanCountry, resolveKpiCategories, FABRIC_TYPES, GP_TYPES } from '@/constants/leadProducts'
import { DEFAULT_CLIENT_SOURCE } from '@/constants/optionLists'
import {
  CIS_COUNTRY_CODES,
  EXPECTED_UNITS,
  REJECT_REASONS,
  SALES_STATUSES,
  USD_RATES,
  optionLabel,
} from '@/constants/salesHandover'
import { isPauseText } from '@/utils/kpiLeadSteps'
import type { Client } from '@/types/client.types'
import type { ReportClient, ReportConfig } from '@/utils/presentationReport'

export const REPORT_DIRECTIONS = [
  { value: 'fabric', label: 'Ткань' },
  { value: 'finished', label: 'ГП' },
  { value: 'europe', label: 'Европа' },
]

const SOURCE_GROUPS: Record<string, string> = {
  exhibition: 'Выставка',
  email: 'Почта',
  mail: 'Почта',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  max: 'MAX',
  website: 'Сайт',
  site: 'Сайт',
  referral: 'Рекомендация',
}

const UZS_THRESHOLD = 100_000
const UZS_PER_USD = 12_500

function tsMs(value: unknown): number | null {
  const v = value as { toMillis?: () => number; seconds?: number } | null | undefined
  if (v && typeof v.toMillis === 'function') return v.toMillis()
  if (v && typeof v.seconds === 'number') return v.seconds * 1000
  return null
}

export function toReportClient(c: Client): ReportClient {
  return {
    id: c.id,
    name: c.name || '',
    company: c.company || '',
    country: c.country ?? null,
    stage: c.stage,
    source: c.source || '',
    exhibitionName: c.exhibitionName || '',
    assignedTo: c.assignedTo || '',
    assignedToName: c.assignedToName || '',
    createdMs: tsMs(c.createdAt),
    salesManagerName: c.salesManagerName || '',
    salesHandoverDate: c.salesHandoverDate || null,
    expectedAmount: c.expectedAmount ?? null,
    expectedCurrency: c.expectedCurrency || '',
    expectedQty: c.expectedQty ?? null,
    expectedUnit: c.expectedUnit || '',
    salesStatus: c.salesStatus || '',
    orderAmount: c.orderAmount ?? null,
    probability: c.probability ?? null,
    rejectReason: c.rejectReason || '',
    dealAmount: c.dealAmount ?? null,
    nextStep: c.nextStep || '',
    nextStepDeadline: c.nextStepDeadline || null,
    waitStatus: c.waitStatus || '',
    lastTouchDate: c.lastTouchDate || null,
    lastStageChangeDate: c.lastStageChangeDate || null,
  }
}

export function buildReportConfig(
  clients: Client[],
  opts: { stuckStageDays: number; today?: string },
): ReportConfig {
  const byId = new Map(clients.map((c) => [c.id, c]))

  return {
    funnelStages: funnelStages().map((s) => ({ value: s.value, label: s.label })),
    closedStages: closedStages().map((s) => ({ value: s.value, label: s.label })),
    wonStage: 'deal',
    directions: REPORT_DIRECTIONS,
    directionsOf: (rc) => {
      const c = byId.get(rc.id)
      if (!c) return []
      return c.categories?.length ? c.categories : resolveKpiCategories(c.country, c.products || [])
    },
    countryName: (code) => countryName(code),
    isEuropeCountry: (code) => isEuropeanCountry(code),
    cisCodes: CIS_COUNTRY_CODES,
    sourceLabel: (v) => SOURCE_GROUPS[String(v || '').toLowerCase()] || 'Другое',
    sourceDetail: (v) => optionLabel(DEFAULT_CLIENT_SOURCE, v),
    interestOf: (rc) => {
      const c = byId.get(rc.id)
      if (!c) return ''
      const parts = [
        ...(c.fabricTypes || []).map((t) => FABRIC_TYPES[t] || t),
        ...(c.gpTypes || []).map((t) => GP_TYPES[t] || t),
      ]
      if (parts.length) return parts.join(', ')
      return (c.products || []).map((p) => (p === 'fabric' ? 'Ткань' : 'ГП')).join(', ')
    },
    isPause: (t) => isPauseText(t),
    dealToUsd: (a) => {
      if (a == null) return null
      return a >= UZS_THRESHOLD ? a / UZS_PER_USD : a
    },
    usdRates: USD_RATES,
    rejectReasonLabel: (v) => optionLabel(REJECT_REASONS, v),
    salesStatusLabel: (v) => optionLabel(SALES_STATUSES, v),
    unitLabel: (v) => optionLabel(EXPECTED_UNITS, v),
    stuckStageDays: opts.stuckStageDays,
    idleDays: 10,
    today: opts.today,
  }
}
