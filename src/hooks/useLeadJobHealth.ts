import { useEffect, useState } from 'react'
import { leadShadow, type LeadShadowHealth } from '@/firebase/callable'

/** Раз при открытии KPI: состояние ночного расчёта (и уведомление начальнику, если он давно не шёл). */
export function useLeadJobHealth(enabled: boolean): LeadShadowHealth | null {
  const [health, setHealth] = useState<LeadShadowHealth | null>(null)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    leadShadow
      .health()
      .then((h) => {
        if (!cancelled) setHealth(h)
      })
      .catch(() => {
        if (!cancelled) setHealth(null)
      })
    return () => {
      cancelled = true
    }
  }, [enabled])
  return health
}
