import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import type { Client } from '@/types/client.types'
import type { KpiLeadLog } from '@/types/kpiLead.types'
import { adminCountKpiLead, adminUncountKpiLead } from '@/utils/kpiLeadOverride'

function isBusyError(err: unknown) {
  const e = err as Error & { code?: string }
  const text = `${e?.message || ''} ${e?.code || ''}`
  if (/QUOTA_EXCEEDED|Исчерпан дневной лимит/i.test(text)) return false
  return /RESOURCE_EXHAUSTED|Quota|перегруж|занят|http\/504|http\/502|http\/503|Сервер не успел/i.test(
    text,
  )
}

export function KpiOverrideButtons({
  client,
  month,
  log,
  counted,
  locked,
  onDone,
}: {
  client: Client
  month: string
  log?: KpiLeadLog | null
  counted: boolean
  locked?: boolean
  onDone?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const tries = 3

  async function run(kind: 'include' | 'exclude') {
    setBusy(true)
    setErr('')
    let last = ''
    for (let i = 0; i < tries; i += 1) {
      try {
        if (kind === 'exclude') await adminUncountKpiLead({ client, month, log })
        else await adminCountKpiLead({ client, month, log })
        onDone?.()
        setBusy(false)
        return
      } catch (e) {
        last = e instanceof Error ? e.message : 'Не удалось сохранить'
        if (!isBusyError(e) || i === tries - 1) break
        setErr(`База занята, попытка ${i + 2} из ${tries}…`)
        await new Promise((r) => setTimeout(r, 2500 * (i + 1)))
      }
    }
    setErr(last)
    setBusy(false)
  }

  return (
    <div className="flex max-w-full shrink-0 flex-col items-end gap-1 sm:max-w-xs">
      {counted ? (
        <Button
          type="button"
          size="sm"
          variant="danger"
          disabled={busy || locked}
          onClick={() => run('exclude')}
        >
          {busy ? 'Снимаю…' : 'Убрать из KPI'}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy || locked}
          onClick={() => run('include')}
        >
          {busy ? 'Засчитываю…' : 'Засчитать'}
        </Button>
      )}
      {locked ? (
        <p className="text-right text-xs text-muted">Месяц утверждён — журнал не трогаем</p>
      ) : err ? (
        <p
          role="alert"
          className="w-full whitespace-normal break-words text-right text-xs leading-snug text-rose-600"
        >
          {err}
        </p>
      ) : null}
    </div>
  )
}
