declare module '../../shared/kpiRules.cjs' {
  const kpiRules: {
    KPI_RULES_VERSION: number
    ABANDONED_SILENCE_DAYS: number
    KPI_SKIP_TYPES: Set<string>
    KPI_STEP_TYPE_LABELS: Record<string, string>
    isPauseText: (value: unknown) => boolean
    tashkentDay: (value: unknown) => string
    classifyEntry: (entry: unknown) => Record<string, unknown>
    countKpiLeadSteps: (entries: unknown[]) => number
    hasCrmWork: (entries: unknown[]) => boolean
    entryDay: (entry: unknown) => string
    evaluateKpiLead: (...args: unknown[]) => Record<string, unknown>
    evaluateLeadMonth: (...args: unknown[]) => Record<string, unknown>
    describeKpiSteps: (...args: unknown[]) => string
    kpiClockStart: (...args: unknown[]) => string | null
    historyForKpiClock: (...args: unknown[]) => unknown[]
    historyForKpiMonth: (...args: unknown[]) => unknown[]
    activeMonthsFromOpened: (...args: unknown[]) => number
    leadCategories: (client: unknown) => string[]
  }
  export default kpiRules
}
