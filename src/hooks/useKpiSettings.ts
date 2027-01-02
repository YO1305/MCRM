import { useCallback, useEffect, useState } from 'react'
import { subscribeToDocument, setDocument } from '@/firebase/firestore'
import {
  getKpiSettings,
  kpiSettingsHaveValues,
  normalizeKpiSettings,
  setLiveKpiSettings,
  type KpiPayrollSettings,
} from '@/constants/kpiSettings'

/**
 * Суммы выплат из kpi_settings/payroll. Подписка только для админа и начальника:
 * у остальных правила Firestore всё равно откажут, поэтому запроса не делаем.
 */
export function useKpiSettings(enabled: boolean, user?: { id: string; name: string } | null) {
  const [settings, setSettings] = useState<KpiPayrollSettings>(getKpiSettings)
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setLiveKpiSettings(null)
      setLoading(false)
      return
    }
    setLoading(true)
    const unsub = subscribeToDocument<Record<string, unknown>>(
      'kpi_settings',
      'payroll',
      (data) => {
        const next = normalizeKpiSettings(data)
        setLiveKpiSettings(next)
        setSettings(next)
        setError('')
        setLoading(false)
      },
      () => {
        setError('Не удалось загрузить суммы выплат')
        setLoading(false)
      },
    )
    return () => {
      unsub()
      setLiveKpiSettings(null)
    }
  }, [enabled])

  const save = useCallback(
    async (next: KpiPayrollSettings) => {
      setSaving(true)
      setError('')
      try {
        await setDocument('kpi_settings', 'payroll', {
          ...normalizeKpiSettings(next),
          updatedBy: user?.id || '',
          updatedByName: user?.name || '',
        })
      } catch (err) {
        setError('Не удалось сохранить суммы выплат')
        throw err
      } finally {
        setSaving(false)
      }
    },
    [user?.id, user?.name],
  )

  return { settings, loading, error, saving, save, configured: kpiSettingsHaveValues(settings) }
}
