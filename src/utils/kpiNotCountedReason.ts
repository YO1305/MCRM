import type { Client } from '@/types/client.types'
import { KPI_RULES_VERSION } from '@/utils/kpiLeadSteps'

export function isRulesCurrent(client: Pick<Client, 'kpiRulesVersion'>): boolean {
  return Number(client.kpiRulesVersion) === KPI_RULES_VERSION
}

export function monthWasRebuilt(clients: Client[], month: string): boolean {
  return clients.some((c) => c.kpiQualifiedMonth === month && isRulesCurrent(c))
}

/**
 * Причина «не засчитан» только по оценке этого месяца и текущих правил.
 * Старые причины прошлых месяцев и прошлых версий правил не показываем.
 */
export function notCountedReason(client: Client, month: string, rebuilt: boolean): {
  text: string
  manual: boolean
} {
  if (client.kpiManualMonth === month && client.kpiManualIncluded === false) {
    return { text: 'Снят из KPI вручную админом. Пересчёт месяца его не вернёт.', manual: true }
  }
  if (client.kpiQualifiedMonth === month && isRulesCurrent(client)) {
    return { text: client.kpiQualificationReason || 'Не набрал шагов по правилам KPI.', manual: false }
  }
  if (rebuilt) {
    return {
      text: 'В Истории за этот месяц нет рабочих записей по этому лиду, поэтому KPI не считается.',
      manual: false,
    }
  }
  return {
    text: 'Нет разбора за этот месяц по текущим правилам. Нажмите «Пересчитать KPI за месяц».',
    manual: false,
  }
}
