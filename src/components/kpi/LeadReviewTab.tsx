import { useCallback, useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import {
  leadReviewApi,
  type LeadDecisionKind,
  type LeadReviewApi,
  type LeadReviewMeta,
  type LeadReviewRow,
} from '@/firebase/callable'

const CATEGORY_LABEL: Record<LeadReviewRow['category'], string> = {
  fabric: 'Ткань',
  finished: 'ГП',
  europe: 'Европа',
  unset: 'Не указана',
}
const CATEGORIES: LeadReviewRow['category'][] = ['fabric', 'finished', 'europe', 'unset']

const STATUS_STYLE: Record<LeadReviewRow['status'], string> = {
  Активный: 'bg-emerald-100 text-emerald-800',
  'Ждём клиента': 'bg-sky-100 text-sky-800',
  Пассивный: 'bg-gray-100 text-gray-700',
  'На паузе': 'bg-amber-100 text-amber-800',
  Закрыт: 'bg-red-100 text-red-800',
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Ошибка'
}

export function monthOptionsFrom(start: string, now = new Date()): string[] {
  const out: string[] = []
  const end = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  let [y, m] = start.split('-').map(Number)
  while (`${y}-${String(m).padStart(2, '0')}` <= end) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  return out.reverse()
}

function prevMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

function group(row: LeadReviewRow): 'in' | 'check' | 'out' {
  if (row.qualified) return 'in'
  return row.review ? 'check' : 'out'
}

const GROUP_LABEL = { in: 'В KPI', check: 'Проверить', out: 'Не в KPI' } as const

async function loadAll(api: LeadReviewApi, month: string): Promise<LeadReviewRow[]> {
  const rows: LeadReviewRow[] = []
  let after: string | null = null
  do {
    const page = await api.page(month, after)
    rows.push(...page.rows)
    after = page.nextAfterId
  } while (after)
  return rows
}

function Chip({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={`rounded px-1.5 py-0.5 text-xs ${className}`}>{children}</span>
}

function LeadItem({
  row,
  canDecide,
  locked,
  onDecide,
}: {
  row: LeadReviewRow
  canDecide: boolean
  locked: boolean
  onDecide: (row: LeadReviewRow, decision: LeadDecisionKind, reason: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<LeadDecisionKind | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit() {
    if (!pending) return
    if (reason.trim().length < 3) {
      setError('Причина обязательна')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onDecide(row, pending, reason.trim())
      setPending(null)
      setReason('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const buttons: [LeadDecisionKind, string, boolean][] = [
    ['include', 'Засчитать', !row.qualified],
    ['exclude', 'Убрать', row.qualified],
    ['confirm_cycle', 'Подтвердить новый цикл', row.review === 'new_cycle'],
  ]

  return (
    <li className="rounded-lg border border-gray-200 bg-surface p-3">
      <button type="button" className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => setOpen(!open)}>
        <span className="font-medium text-text">{row.name || row.clientId}</span>
        <Chip className="bg-gray-100 text-gray-700">{CATEGORY_LABEL[row.category]}</Chip>
        <Chip className={STATUS_STYLE[row.status]}>{row.status}</Chip>
        {row.manual && <Chip className="bg-violet-100 text-violet-800">Решение начальника</Chip>}
        {row.needsRecalc && <Chip className="bg-red-100 text-red-800">Нужен пересчёт</Chip>}
        <span className="ml-auto text-xs text-muted">{row.manager?.name || 'Менеджер не указан'}</span>
      </button>
      <p className="mt-1 text-sm text-text">{row.reason}</p>
      {open && (
        <div className="mt-2 space-y-2 text-sm">
          {row.manager && !row.manager.exact && row.manager.note && (
            <p className="text-xs text-amber-700">{row.manager.note}</p>
          )}
          {row.manual && (
            <p className="text-xs text-violet-700">
              {row.manual.decision === 'exclude' ? 'Убран' : 'Засчитан'}: {row.manual.byName || row.manual.by},{' '}
              {row.manual.at.slice(0, 10)}. Причина: {row.manual.reason}
            </p>
          )}
          <div>
            <p className="font-medium text-muted">События в месяце</p>
            {row.events.length === 0 ? (
              <p className="text-xs text-muted">Нет событий, которые считаются</p>
            ) : (
              <ul className="space-y-1">
                {row.events.map((e, i) => (
                  <li key={i} className="text-xs">
                    <span className="font-medium">{e.date}</span> · {e.kind}: «{e.quote}»
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="font-medium text-muted">Не засчитано ({row.ignoredCount})</p>
            {row.ignored.length === 0 ? (
              <p className="text-xs text-muted">Нет</p>
            ) : (
              <ul className="space-y-1">
                {row.ignored.map((e, i) => (
                  <li key={i} className="text-xs text-muted">
                    {e.date} · {e.kind}: «{e.quote}»
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {canDecide && (
        <div className="mt-2 space-y-2">
          {!pending && (
            <div className="flex flex-wrap gap-2">
              {buttons
                .filter(([, , show]) => show)
                .map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    disabled={locked}
                    className="rounded-lg border border-gray-300 px-2 py-1 text-xs text-text hover:bg-background disabled:opacity-50"
                    onClick={() => setPending(kind)}
                  >
                    {label}
                  </button>
                ))}
            </div>
          )}
          {pending && (
            <div className="space-y-2">
              <textarea
                className="w-full rounded-lg border border-gray-200 bg-surface px-2 py-1 text-sm"
                rows={2}
                placeholder="Причина (обязательно)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="flex gap-2">
                <Button onClick={() => void submit()} disabled={busy}>
                  {busy ? 'Сохраняю…' : 'Сохранить решение'}
                </Button>
                <Button onClick={() => setPending(null)} disabled={busy}>
                  Отмена
                </Button>
              </div>
            </div>
          )}
          {error && <p className="text-xs text-danger">{error}</p>}
        </div>
      )}
    </li>
  )
}

export function LeadReviewTab({
  month: initialMonth,
  canDecide,
  api = leadReviewApi,
}: {
  month?: string
  canDecide: boolean
  api?: LeadReviewApi
}) {
  const months = useMemo(() => monthOptionsFrom('2026-12'), [])
  const [month, setMonth] = useState(initialMonth && months.includes(initialMonth) ? initialMonth : months[0] || '2026-12')
  const [meta, setMeta] = useState<LeadReviewMeta | null>(null)
  const [rows, setRows] = useState<LeadReviewRow[]>([])
  const [prevRows, setPrevRows] = useState<LeadReviewRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const m = await api.meta(month)
      setMeta(m)
      if (m.calculated) {
        const [cur, prev] = await Promise.all([loadAll(api, month), loadAll(api, prevMonth(month))])
        setRows(cur)
        setPrevRows(prev)
      } else {
        setRows([])
        setPrevRows([])
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [api, month])

  useEffect(() => {
    void load()
  }, [load])

  async function decide(row: LeadReviewRow, decision: LeadDecisionKind, reason: string) {
    const res = await api.decide({ clientId: row.clientId, month, decision, reason })
    setRows((prev) => prev.map((r) => (r.clientId === row.clientId ? res.row : r)))
  }

  const lists = useMemo(() => {
    const out = { in: [] as LeadReviewRow[], check: [] as LeadReviewRow[], out: [] as LeadReviewRow[] }
    for (const r of rows) out[group(r)].push(r)
    return out
  }, [rows])

  const summary = useMemo(() => {
    const byManager = new Map<string, Record<string, { in: number; check: number; out: number }>>()
    for (const r of rows) {
      const name = r.manager?.name || 'Менеджер не указан'
      const cell = byManager.get(name) ?? {}
      const c = cell[r.category] ?? { in: 0, check: 0, out: 0 }
      c[group(r)] += 1
      cell[r.category] = c
      byManager.set(name, cell)
    }
    return [...byManager.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru'))
  }, [rows])

  const dropped = useMemo(() => {
    const now = new Map(rows.map((r) => [r.clientId, r]))
    return prevRows
      .filter((p) => p.qualified)
      .map((p) => ({ prev: p, cur: now.get(p.clientId) }))
      .filter((x) => !x.cur || !x.cur.qualified)
  }, [rows, prevRows])

  function exportExcel() {
    const data = rows.map((r) => ({
      Лид: r.name,
      Менеджер: r.manager?.name || '',
      Категория: CATEGORY_LABEL[r.category],
      Решение: GROUP_LABEL[group(r)],
      Причина: r.reason,
      Статус: r.status,
      Даты: r.events.map((e) => e.date).join('; '),
      Цитаты: r.events.map((e) => `${e.date}: ${e.quote}`).join('\n'),
      'Не засчитано': r.ignored.map((e) => `${e.date}: ${e.quote}`).join('\n'),
    }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Новый отбор')
    XLSX.writeFile(wb, `new-kpi-selection-${month}.xlsx`)
  }

  const recalc = rows.filter((r) => r.needsRecalc).length

  return (
    <div className="space-y-4">
      <Card className="space-y-2">
        <h3 className="font-semibold">Новый отбор (проверка)</h3>
        <p className="text-sm text-muted">
          Проверка новых правил рядом со старыми. На зарплату не влияет, суммы здесь не показываются.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm"
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <Button onClick={() => void load()} disabled={loading}>
            {loading ? 'Загружаю…' : 'Обновить'}
          </Button>
          {meta?.calculated && rows.length > 0 && <Button onClick={exportExcel}>Выгрузка в Excel</Button>}
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
        {meta?.closed && <p className="text-sm text-muted">Месяц закрыт: решения менять нельзя.</p>}
        {recalc > 0 && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            Нужен пересчёт: {recalc} лидов. Запустите расчёт месяца на вкладке «Новый отбор: запуск».
          </p>
        )}
      </Card>

      {meta && !meta.calculated && (
        <Card>
          <p className="text-base font-medium text-text">
            {meta.inProgress ? 'Расчёт идёт или остановлен на лимите чтений' : 'Расчёт не выполнен'}
          </p>
          <p className="text-sm text-muted">За {month} нет результата. Это не ноль: расчёт просто не запускался.</p>
        </Card>
      )}

      {meta?.calculated && (
        <>
          <Card className="space-y-2">
            <p className="text-sm text-muted">
              Расчёт на {meta.asOf}. Лидов в KPI: {lists.in.length}, проверить: {lists.check.length}, не в KPI:{' '}
              {lists.out.length}.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-muted">
                    <th className="py-1 pr-3">Менеджер</th>
                    {CATEGORIES.map((c) => (
                      <th key={c} className="py-1 pr-3">
                        {CATEGORY_LABEL[c]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {summary.map(([name, cells]) => (
                    <tr key={name}>
                      <td className="py-1 pr-3">{name}</td>
                      {CATEGORIES.map((c) => (
                        <td key={c} className="py-1 pr-3">
                          {cells[c] ? (
                            <>
                              <b>{cells[c].in}</b> в KPI
                              {cells[c].check > 0 && <> · {cells[c].check} проверить</>}
                              {cells[c].out > 0 && <span className="text-muted"> · {cells[c].out} не в KPI</span>}
                            </>
                          ) : (
                            <span className="text-muted">-</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {(['in', 'check', 'out'] as const).map((g) => (
            <Card key={g} className="space-y-2">
              <h4 className="font-semibold">
                {GROUP_LABEL[g]} ({lists[g].length})
              </h4>
              <ul className="space-y-2">
                {lists[g].map((r) => (
                  <LeadItem key={r.clientId} row={r} canDecide={canDecide} locked={Boolean(meta.closed)} onDecide={decide} />
                ))}
              </ul>
            </Card>
          ))}

          <Card className="space-y-2">
            <h4 className="font-semibold">Выбыли с прошлого месяца ({dropped.length})</h4>
            {dropped.length === 0 ? (
              <p className="text-sm text-muted">Нет</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {dropped.map(({ prev, cur }) => (
                  <li key={prev.clientId}>
                    <b>{prev.name || prev.clientId}</b> ({prev.manager?.name || 'менеджер не указан'}):{' '}
                    {cur ? cur.reason : 'нет в расчёте этого месяца'}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="space-y-2">
            <h4 className="font-semibold">Без стартового счётчика ({meta.needsStartCount})</h4>
            <p className="text-sm text-muted">
              Эти лиды не посчитаны. Заполните их на вкладке «Новый отбор: запуск» и пересчитайте месяц.
            </p>
            {meta.needsStart.length > 0 && (
              <ul className="space-y-1 text-sm">
                {meta.needsStart.map((l) => (
                  <li key={l.clientId}>
                    {l.name || l.clientId} <span className="text-muted">({l.manager})</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
