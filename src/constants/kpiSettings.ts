import type { DealBandId, InstagramTierId } from '@/types/kpiPayroll.types'

/**
 * Суммы выплат KPI. В коде значений нет: они лежат в Firestore (kpi_settings/payroll),
 * читать и менять могут только админ и начальник (правила Firestore).
 * Все суммы в тысячах сум, как в Excel.
 */
export interface KpiPayrollSettings {
  salaries: { aygul: number; kunduz: number; head: number; designer: number; assistant: number }
  kpiFunds: { aygul: number; kunduz: number; head: number }
  dealBonuses: Record<DealBandId, number>
  instagramBonuses: Record<InstagramTierId, number>
  instagramDirectFix: number
  /** Доля от онлайн-продаж по ступеням (0.04 = 4 %), в порядке ONLINE_SALES_TIERS */
  onlineSalesRates: number[]
  certTariffs: { iso: number; betterWork: number; oekoFabric: number; oekoGp: number; bsci: number }
  exhibitionBonuses: { international: number; regional: number }
  designerRates: { video: number; catalog: number; mpCards: number; site: number }
  /** Бизнес-план компании (основа оценки вклада начальника), тысяч сум */
  bizPlan: number
}

export const DEAL_BAND_IDS: DealBandId[] = [
  'fabric_1_10',
  'fabric_10_50',
  'fabric_50',
  'finished_1_10',
  'finished_10_50',
  'finished_50',
]

export const INSTAGRAM_TIER_IDS: InstagramTierId[] = ['t170', 't170_200', 't200_225', 't225_250', 't250']

export const ONLINE_SALES_TIER_COUNT = 4

export function emptyKpiSettings(): KpiPayrollSettings {
  return {
    salaries: { aygul: 0, kunduz: 0, head: 0, designer: 0, assistant: 0 },
    kpiFunds: { aygul: 0, kunduz: 0, head: 0 },
    dealBonuses: {
      fabric_1_10: 0,
      fabric_10_50: 0,
      fabric_50: 0,
      finished_1_10: 0,
      finished_10_50: 0,
      finished_50: 0,
    },
    instagramBonuses: { t170: 0, t170_200: 0, t200_225: 0, t225_250: 0, t250: 0 },
    instagramDirectFix: 0,
    onlineSalesRates: Array.from({ length: ONLINE_SALES_TIER_COUNT }, () => 0),
    certTariffs: { iso: 0, betterWork: 0, oekoFabric: 0, oekoGp: 0, bsci: 0 },
    exhibitionBonuses: { international: 0, regional: 0 },
    designerRates: { video: 0, catalog: 0, mpCards: 0, site: 0 },
    bizPlan: 0,
  }
}

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

function pick<T extends string>(raw: unknown, keys: readonly T[]): Record<T, number> {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return Object.fromEntries(keys.map((k) => [k, num(src[k])])) as Record<T, number>
}

/** Приводит документ Firestore к полной структуре; отсутствующие значения становятся нулём. */
export function normalizeKpiSettings(raw: unknown): KpiPayrollSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rates = Array.isArray(src.onlineSalesRates) ? src.onlineSalesRates : []
  return {
    salaries: pick(src.salaries, ['aygul', 'kunduz', 'head', 'designer', 'assistant'] as const),
    kpiFunds: pick(src.kpiFunds, ['aygul', 'kunduz', 'head'] as const),
    dealBonuses: pick(src.dealBonuses, DEAL_BAND_IDS),
    instagramBonuses: pick(src.instagramBonuses, INSTAGRAM_TIER_IDS),
    instagramDirectFix: num(src.instagramDirectFix),
    onlineSalesRates: Array.from({ length: ONLINE_SALES_TIER_COUNT }, (_, i) => num(rates[i])),
    certTariffs: pick(src.certTariffs, ['iso', 'betterWork', 'oekoFabric', 'oekoGp', 'bsci'] as const),
    exhibitionBonuses: pick(src.exhibitionBonuses, ['international', 'regional'] as const),
    designerRates: pick(src.designerRates, ['video', 'catalog', 'mpCards', 'site'] as const),
    bizPlan: num(src.bizPlan),
  }
}

let live: KpiPayrollSettings | null = null

export function setLiveKpiSettings(next: KpiPayrollSettings | null) {
  live = next
}

/** Текущие суммы. Пока они не загружены (или не заданы) — нули. */
export function getKpiSettings(): KpiPayrollSettings {
  return live ?? emptyKpiSettings()
}

export function kpiSettingsLoaded(): boolean {
  return live !== null
}

export function kpiSettingsHaveValues(s: KpiPayrollSettings): boolean {
  return (
    Object.values(s.salaries).some((v) => v > 0) || Object.values(s.kpiFunds).some((v) => v > 0)
  )
}
