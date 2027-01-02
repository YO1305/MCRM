import { useEffect, useMemo, useState } from 'react'
import { where } from 'firebase/firestore'
import { subscribeToCollection } from '@/firebase/firestore'
import type { KpiLeadCounts, KpiLeadLog, LeadCategory } from '@/types/kpiLead.types'
import { getCurrentMonth } from '@/utils/dates'

function leadCategories(lead: KpiLeadLog): LeadCategory[] {
  const raw = lead.categories?.length
    ? lead.categories
    : lead.category && lead.category !== 'unset'
      ? [lead.category]
      : []
  return raw.filter((c): c is LeadCategory => c === 'fabric' || c === 'finished' || c === 'europe')
}

export function kpiLeadCounts(leads: KpiLeadLog[]): KpiLeadCounts {
  let fabric = 0
  let finished = 0
  let europe = 0
  for (const lead of leads) {
    const cats = leadCategories(lead)
    if (cats.includes('fabric')) fabric += 1
    if (cats.includes('finished')) finished += 1
    if (cats.includes('europe')) europe += 1
  }
  return { fabric, finished, europe, total: leads.length }
}

/**
 * Журнал KPI за месяц. Всегда читаем по одному полю `month` (без составного индекса).
 * Фильтр по менеджеру — в памяти, иначе пустой assignedTo/чужой uid даёт фейковый ноль.
 */
export function useKpiLeads(userId: string, month: string = getCurrentMonth()) {
  const [monthLeads, setMonthLeads] = useState<KpiLeadLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setLoading(true)
    setError('')
    const unsubscribe = subscribeToCollection<KpiLeadLog>(
      'kpi_lead_log',
      [where('month', '==', month)],
      (data) => {
        setMonthLeads(data)
        setLoading(false)
        setError('')
      },
      (err) => {
        setMonthLeads([])
        setLoading(false)
        setError(err.message || 'Не удалось прочитать журнал KPI')
      },
    )

    return unsubscribe
  }, [month])

  const leads = useMemo(() => {
    if (!userId || userId === 'all') return monthLeads
    const byId = monthLeads.filter((l) => l.assignedTo === userId)
    return byId
  }, [monthLeads, userId])

  const counts = useMemo(() => kpiLeadCounts(leads), [leads])

  return { counts, leads, monthLeads, loading, error }
}
