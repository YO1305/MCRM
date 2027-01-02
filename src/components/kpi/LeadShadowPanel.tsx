import { useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import {
  leadShadow,
  type LeadShadowEstimate,
  type LeadShadowRunResult,
  type StartCounterItem,
  type StartCounterLead,
} from '@/firebase/callable'

const FIRST_MONTH = '2026-12'

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Ошибка'
}

type Row = StartCounterItem & {
  name: string
  stage: string
  manager: string
  closed: boolean
  hasStart: boolean
  touched: boolean
}

const isNonZero = (r: Row) => r.monthsCounted > 0 || r.inKpiMonth || r.contractCounted

function StartCounters() {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [calculated, setCalculated] = useState<string[]>([])
  const [ask, setAsk] = useState<'zero' | 'save' | null>(null)

  async function load() {
    setLoading(true)
    setError('')
    setMessage('')
    try {
      const all: StartCounterLead[] = []
      let after: string | null = null
      let months: string[] = []
      do {
        const page = await leadShadow.startList(after)
        all.push(...page.leads)
        if (page.calculatedMonths) months = page.calculatedMonths
        after = page.nextAfterId
      } while (after)
      setCalculated(months)
      setRows(
        all.map((l) => ({
          clientId: l.id,
          name: l.name,
          stage: l.stage,
          manager: l.assignedToName,
          closed: Boolean(l.closed),
          hasStart: Boolean(l.start),
          monthsCounted: l.start?.monthsCounted ?? 0,
          inKpiMonth: l.start?.inKpiMonth ?? false,
          contractCounted: l.start?.contractCounted ?? false,
          touched: false,
        })),
      )
      setMessage(`Загружено лидов: ${all.length}`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }

  function patch(id: string, p: Partial<Row>) {
    setRows((prev) => prev.map((r) => (r.clientId === id ? { ...r, ...p, touched: true } : r)))
  }

  const restToZero = () => rows.filter((r) => !r.hasStart && !r.touched && !isNonZero(r))

  function zeroTheRest() {
    if (!restToZero().length) {
      setMessage('Все лиды уже заполнены')
      return
    }
    setAsk('zero')
  }

  function doZero() {
    const rest = restToZero()
    const ids = new Set(rest.map((r) => r.clientId))
    setRows((prev) => prev.map((r) => (ids.has(r.clientId) ? { ...r, touched: true } : r)))
    setMessage(`Отмечено к сохранению: ${rest.length}`)
    setAsk(null)
  }

  function save() {
    if (!rows.some((r) => r.touched)) {
      setMessage('Нет изменений')
      return
    }
    if (calculated.length) setAsk('save')
    else void doSave()
  }

  async function doSave() {
    setAsk(null)
    const items = rows.filter((r) => r.touched)
    setSaving(true)
    setError('')
    try {
      for (let i = 0; i < items.length; i += 300) {
        await leadShadow.startSave(
          items.slice(i, i + 300).map(({ clientId, monthsCounted, inKpiMonth, contractCounted }) => ({
            clientId,
            monthsCounted,
            inKpiMonth,
            contractCounted,
          })),
          calculated.length > 0,
        )
      }
      const saved = new Set(items.map((r) => r.clientId))
      setRows((prev) => prev.map((r) => (saved.has(r.clientId) ? { ...r, touched: false, hasStart: true } : r)))
      setMessage(`Сохранено: ${items.length}`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  const needle = search.trim().toLowerCase()
  const visible = rows
    .filter((r) => !needle || r.name.toLowerCase().includes(needle) || r.manager.toLowerCase().includes(needle))
    .sort((a, b) => Number(isNonZero(b)) - Number(isNonZero(a)))

  return (
    <Card className="space-y-3">
      <h3 className="font-semibold">Стартовые счётчики на конец ноября 2026</h3>
      <p className="text-sm text-muted">
        По каждому лиду укажите, сколько месяцев уже засчитано (0–3), был ли он в KPI в ноябре и
        засчитан ли договор. Пока счётчики не заполнены, декабрь не считается. Лиды, созданные в
        декабре, вводить не нужно. Лиды, закрытые после 30.11.2026, тоже в списке (помечены).
      </p>
      {calculated.length > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Уже рассчитано: {calculated.join(', ')}. Изменение счётчиков потребует повторить расчёт.
        </p>
      )}
      {ask && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>
            {ask === 'zero'
              ? `Всем лидам без сохранённого счётчика (${restToZero().length}) поставить 0 месяцев, «не был в KPI», «договор не засчитан»? Потом нажмите «Сохранить».`
              : `Месяц уже рассчитан (${calculated.join(', ')}). После изменения счётчиков эти лиды получат пометку «нужен пересчёт», и расчёт надо повторить. Сохранить?`}
          </p>
          <div className="flex gap-2">
            <Button onClick={() => (ask === 'zero' ? doZero() : void doSave())} disabled={saving}>
              {ask === 'zero' ? 'Да, поставить 0' : 'Да, сохранить'}
            </Button>
            <Button onClick={() => setAsk(null)}>Отмена</Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void load()} disabled={loading}>
          {loading ? 'Загружаю…' : rows.length ? 'Загрузить заново' : 'Загрузить лиды'}
        </Button>
        {rows.length > 0 && (
          <>
            <Button onClick={zeroTheRest} disabled={saving}>
              Остальным поставить 0
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? 'Сохраняю…' : 'Сохранить'}
            </Button>
            <input
              type="search"
              placeholder="Поиск по имени или менеджеру"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm"
            />
          </>
        )}
        {message && <span className="text-sm text-emerald-600">{message}</span>}
        {error && <span className="text-sm text-danger">{error}</span>}
      </div>
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1 pr-3">Лид</th>
                <th className="py-1 pr-3">Менеджер</th>
                <th className="py-1 pr-3">Засчитано месяцев</th>
                <th className="py-1 pr-3">Был в KPI в ноябре</th>
                <th className="py-1 pr-3">Договор засчитан</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.clientId} className={r.touched ? 'bg-amber-50' : ''}>
                  <td className="py-1 pr-3">
                    {r.name || r.clientId}
                    {r.closed && <span className="ml-2 rounded bg-gray-100 px-1.5 text-xs text-muted">закрыт</span>}
                  </td>
                  <td className="py-1 pr-3 text-muted">{r.manager}</td>
                  <td className="py-1 pr-3">
                    <select
                      className="rounded border border-gray-200 bg-surface px-2 py-1"
                      value={r.monthsCounted}
                      onChange={(e) => patch(r.clientId, { monthsCounted: Number(e.target.value) })}
                    >
                      {[0, 1, 2, 3].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-1 pr-3">
                    <input
                      type="checkbox"
                      checked={r.inKpiMonth}
                      onChange={(e) => patch(r.clientId, { inKpiMonth: e.target.checked })}
                    />
                  </td>
                  <td className="py-1 pr-3">
                    <input
                      type="checkbox"
                      checked={r.contractCounted}
                      onChange={(e) => patch(r.clientId, { contractCounted: e.target.checked })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function ShadowRun() {
  const [month, setMonth] = useState(FIRST_MONTH)
  const [busy, setBusy] = useState(false)
  const [estimate, setEstimate] = useState<LeadShadowEstimate | null>(null)
  const [result, setResult] = useState<LeadShadowRunResult | null>(null)
  const [error, setError] = useState('')

  async function doEstimate() {
    setBusy(true)
    setError('')
    try {
      setEstimate(await leadShadow.estimate(month))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  async function doRun() {
    setBusy(true)
    setError('')
    try {
      setResult(await leadShadow.run(month, result && !result.complete ? result.runId : undefined))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="space-y-3">
      <h3 className="font-semibold">Теневой расчёт (на зарплату не влияет)</h3>
      <p className="text-sm text-muted">
        Пишет только в новые коллекции. Один запуск читает не больше 5 000 документов; если не
        хватило, нажмите «Запустить» ещё раз: расчёт продолжится с того же места.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="month"
          value={month}
          min={FIRST_MONTH}
          onChange={(e) => setMonth(e.target.value)}
          className="rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm"
        />
        <Button onClick={() => void doEstimate()} disabled={busy}>
          Оценить чтения
        </Button>
        <Button onClick={() => void doRun()} disabled={busy}>
          {busy ? 'Считаю…' : result && !result.complete ? 'Продолжить' : 'Запустить'}
        </Button>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {estimate && (
        <p className="text-sm">
          Лидов: {estimate.counts.clients}, записей истории за период: {estimate.counts.history}.
          Оценка чтений: до {estimate.reads.total} ({estimate.runsOfLimit} запуск(а) по{' '}
          {estimate.limitPerRun}).
        </p>
      )}
      {result && (
        <p className="text-sm">
          {result.complete ? 'Готово' : 'Остановлено на лимите, нажмите «Продолжить»'}: прочитано{' '}
          {result.readsTotal}, записей {result.counters.entries}, решений {result.counters.decided},
          в KPI {result.counters.qualified}, проверить {result.counters.review}, не в KPI{' '}
          {result.counters.notQualified}. Нужны стартовые счётчики: {result.needsStartCount}.
        </p>
      )}
    </Card>
  )
}

export function LeadShadowPanel() {
  return (
    <div className="space-y-4">
      <StartCounters />
      <ShadowRun />
    </div>
  )
}
