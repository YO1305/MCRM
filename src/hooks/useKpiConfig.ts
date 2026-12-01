import { useEffect, useState } from 'react'
import { subscribeToDocument, setDocument } from '@/firebase/firestore'

export interface KpiConfig {
  aygulUid?: string | null
  kunduzUid?: string | null
}

export function useKpiConfig() {
  const [config, setConfig] = useState<KpiConfig>({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    return subscribeToDocument<KpiConfig & { id: string }>(
      'kpi_config',
      'settings',
      (data) => {
        setConfig({
          aygulUid: data?.aygulUid || null,
          kunduzUid: data?.kunduzUid || null,
        })
        setLoading(false)
      },
      () => setLoading(false),
    )
  }, [])

  async function save(next: Partial<KpiConfig>) {
    await setDocument('kpi_config', 'settings', next)
  }

  return { config, loading, save }
}

export function useKpiMonthLock(month: string) {
  const [locked, setLocked] = useState(false)

  useEffect(() => {
    return subscribeToDocument<{ locked?: boolean; id: string }>(
      'kpi_month_lock',
      month,
      (data) => setLocked(Boolean(data?.locked)),
      () => setLocked(false),
    )
  }, [month])

  return locked
}
