import { useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { useClientStages } from '@/hooks/useClientStages'
import {
  loadPresentationReportData,
  type LoadedReportData,
} from '@/firebase/presentationReportData'
import {
  buildPresentationReport,
  dayOfMs,
  prevMonthOf,
  type FunnelBlock,
  type MetricKind,
  type OnlineSales,
  type SummaryRow,
} from '@/utils/presentationReport'
import {
  REPORT_DIRECTIONS,
  buildReportConfig,
  toReportClient,
} from '@/utils/presentationReportConfig'
import { downloadPresentationReport } from '@/utils/presentationReportExcel'

const STUCK_KEY = 'presentation_report_stuck_days'
const onlineKey = (month: string) => `presentation_report_online_${month}`

function monthOptions(count = 18): string[] {
  const out: string[] = []
  const now = new Date()
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
}

function formatValue(v: number | null, kind: MetricKind): string {
  if (v === null) return '—'
  const n = v.toLocaleString('ru-RU', { maximumFractionDigits: kind === 'count' ? 0 : 1 })
  if (kind === 'percent') return `${n}%`
  if (kind === 'hours') return `${n} ч`
  if (kind === 'usd') return `$${n}`
  if (kind === 'uzs') return `${n} сум`
  return n
}

function formatDelta(v: number | null, kind: MetricKind): string {
  if (v === null) return '—'
  const sign = v > 0 ? '+' : ''
  if (kind === 'percent') {
    return `${sign}${v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} п.п.`
  }
  return `${sign}${formatValue(v, kind)}`
}

function readOnline(month: string): OnlineSales {
  const prev = prevMonthOf(month)
  const read = (m: string): number | null => {
    const raw = localStorage.getItem(onlineKey(m))
    if (raw === null || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  return { cur: read(month), prev: read(prev) }
}

function SummaryTable({ rows }: { rows: SummaryRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-100 text-left text-xs text-muted">
            <th className="py-2 pr-3 font-medium">Показатель</th>
            <th className="px-3 py-2 text-right font-medium">Этот месяц</th>
            <th className="px-3 py-2 text-right font-medium">Пред. месяц</th>
            <th className="py-2 pl-3 text-right font-medium">Δ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const tone =
              r.delta === null || r.delta === 0
                ? 'text-muted'
                : r.delta > 0
                  ? 'text-emerald-600'
                  : 'text-red-600'
            return (
              <tr key={r.id} className="border-b border-gray-50">
                <td className="py-2 pr-3">{r.label}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums">
                  {formatValue(r.cur, r.kind)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-muted">
                  {formatValue(r.prev, r.kind)}
                </td>
                <td className={`py-2 pl-3 text-right tabular-nums ${tone}`}>
                  {formatDelta(r.delta, r.kind)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function FunnelView({ block }: { block: FunnelBlock }) {
  const top = Math.max(1, ...block.rows.map((r) => r.reached))
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-100 text-left text-xs text-muted">
            <th className="py-2 pr-3 font-medium">Этап</th>
            <th className="w-1/3 px-3 py-2 font-medium">Дошли до этапа</th>
            <th className="px-3 py-2 text-right font-medium">Конв. от пред.</th>
            <th className="px-3 py-2 text-right font-medium">Конв. от первого</th>
            <th className="px-3 py-2 text-right font-medium">Дней на этапе</th>
            <th className="py-2 pl-3 text-right font-medium">Приток за месяц</th>
          </tr>
        </thead>
        <tbody>
          {block.rows.map((r) => (
            <tr key={r.stage} className="border-b border-gray-50">
              <td className="py-2 pr-3">{r.label}</td>
              <td className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <div className="h-3 flex-1 overflow-hidden rounded bg-gray-100">
                    <div
                      className="h-full rounded bg-primary"
                      style={{ width: `${Math.round((r.reached / top) * 100)}%` }}
                    />
                  </div>
                  <span className="w-10 text-right font-semibold tabular-nums">{r.reached}</span>
                </div>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {r.convPrev === null ? '—' : `${r.convPrev}%`}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {r.convFirst === null ? '—' : `${r.convFirst}%`}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {r.avgDays === null ? '—' : r.avgDays}
              </td>
              <td className="py-2 pl-3 text-right tabular-nums">{r.flowIn}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const selectClass = 'w-full rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm'

export function PresentationReport() {
  useClientStages()
  const months = useMemo(() => monthOptions(), [])
  const [month, setMonth] = useState(() => prevMonthOf(months[0]))
  const [managerId, setManagerId] = useState('all')
  const [direction, setDirection] = useState('all')
  const [stuckDays, setStuckDays] = useState(() => {
    const saved = Number(localStorage.getItem(STUCK_KEY))
    return Number.isFinite(saved) && saved > 0 ? saved : 14
  })
  const [onlineCur, setOnlineCur] = useState(() => localStorage.getItem(onlineKey(prevMonthOf(months[0]))) || '')
  const [onlinePrev, setOnlinePrev] = useState(() =>
    localStorage.getItem(onlineKey(prevMonthOf(prevMonthOf(months[0])))) || '',
  )
  const [data, setData] = useState<LoadedReportData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [funnelTab, setFunnelTab] = useState('all')

  function changeMonth(next: string) {
    setMonth(next)
    setOnlineCur(localStorage.getItem(onlineKey(next)) || '')
    setOnlinePrev(localStorage.getItem(onlineKey(prevMonthOf(next))) || '')
  }

  function saveOnline(target: 'cur' | 'prev', value: string) {
    const key = onlineKey(target === 'cur' ? month : prevMonthOf(month))
    if (target === 'cur') setOnlineCur(value)
    else setOnlinePrev(value)
    if (value === '') localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  }

  async function generate() {
    setLoading(true)
    setError('')
    try {
      setData(await loadPresentationReportData(month))
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      setError(
        /resource-exhausted|quota/i.test(text)
          ? 'Дневная квота чтений Firestore исчерпана. Отчёт можно сформировать после сброса квоты (или после повышения лимита).'
          : `Не удалось загрузить данные: ${text}`,
      )
    } finally {
      setLoading(false)
    }
  }

  const managers = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of data?.clients || []) {
      if (c.assignedTo) map.set(c.assignedTo, c.assignedToName || c.assignedTo)
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru'))
  }, [data])

  const report = useMemo(() => {
    if (!data || data.month !== month) return null
    const online = readOnline(month)
    const cur = onlineCur === '' ? online.cur : Number(onlineCur)
    const prev = onlinePrev === '' ? online.prev : Number(onlinePrev)
    return buildPresentationReport({
      clients: data.clients.map(toReportClient),
      events: data.events,
      month,
      config: buildReportConfig(data.clients, {
        stuckStageDays: stuckDays,
        today: dayOfMs(Date.now()),
      }),
      filters: { managerId, direction },
      onlineSales: {
        cur: Number.isFinite(cur) ? cur : null,
        prev: Number.isFinite(prev) ? prev : null,
      },
    })
  }, [data, month, managerId, direction, stuckDays, onlineCur, onlinePrev])

  const funnelBlock =
    funnelTab === 'all' ? report?.funnel : report?.funnelByDirection.find((b) => b.key === funnelTab)

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Отчёт для презентации</h1>
        <p className="text-sm text-muted">
          Считается по журналу Истории и карточкам клиентов, без ИИ. Excel содержит все листы отчёта.
        </p>
      </div>

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">Месяц</span>
            <select className={selectClass} value={month} onChange={(e) => changeMonth(e.target.value)}>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">Менеджер по лидам</span>
            <select className={selectClass} value={managerId} onChange={(e) => setManagerId(e.target.value)}>
              <option value="all">Все</option>
              {managers.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">Направление</span>
            <select className={selectClass} value={direction} onChange={(e) => setDirection(e.target.value)}>
              <option value="all">Все</option>
              {REPORT_DIRECTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">«Зависшие»: дней на стадии</span>
            <input
              type="number"
              min={1}
              className={selectClass}
              value={stuckDays}
              onChange={(e) => {
                const n = Math.max(1, Number(e.target.value) || 14)
                setStuckDays(n)
                localStorage.setItem(STUCK_KEY, String(n))
              }}
            />
          </label>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">
              Онлайн-продажи Instagram/Telegram за {monthLabel(month)}, сум
            </span>
            <input
              type="number"
              min={0}
              className={selectClass}
              value={onlineCur}
              placeholder="вводится вручную"
              onChange={(e) => saveOnline('cur', e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">
              То же за {monthLabel(prevMonthOf(month))}, сум
            </span>
            <input
              type="number"
              min={0}
              className={selectClass}
              value={onlinePrev}
              placeholder="вводится вручную"
              onChange={(e) => saveOnline('prev', e.target.value)}
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button onClick={() => void generate()} disabled={loading}>
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            {loading ? 'Загружаю данные…' : data?.month === month ? 'Обновить данные' : 'Сформировать отчёт'}
          </Button>
          <Button
            variant="secondary"
            disabled={!report}
            onClick={() => report && downloadPresentationReport(report)}
          >
            <Download size={16} />
            Скачать Excel
          </Button>
          {data && (
            <span className="text-xs text-muted">
              Прочитано документов Firestore: {data.reads.toLocaleString('ru-RU')}. Фильтры и порог
              пересчитываются без повторной загрузки.
            </span>
          )}
        </div>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        {data && data.month !== month && (
          <p className="mt-3 text-sm text-amber-600">
            Месяц изменён: нажмите «Сформировать отчёт», чтобы загрузить данные за {monthLabel(month)}.
          </p>
        )}
      </Card>

      {!data && !loading && (
        <Card>
          <p className="text-sm text-muted">
            Данные загружаются по нажатию кнопки: отчёту нужна вся база клиентов и журнал Истории,
            поэтому он не читает Firestore в фоне.
          </p>
        </Card>
      )}

      {report && (
        <>
          <Card>
            <h2 className="mb-3 text-base font-semibold">
              Сводка: {monthLabel(month)} к {monthLabel(prevMonthOf(month))}
            </h2>
            <SummaryTable rows={report.summary} />
          </Card>

          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Воронка</h2>
              <div className="flex flex-wrap gap-1">
                {[{ key: 'all', label: 'Все' }, ...report.funnelByDirection].map((b) => (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => setFunnelTab(b.key)}
                    className={`rounded-lg px-3 py-1 text-xs font-medium ${
                      funnelTab === b.key ? 'bg-primary text-white' : 'bg-gray-100 text-muted'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>
            {funnelBlock && <FunnelView block={funnelBlock} />}
          </Card>

          <p className="text-xs text-muted">
            В Excel ещё {report.sheets.length - 2} листов: статус и стадия по направлениям, движение за
            месяц, новые лиды, передачи в продажи, топ-10, зависшие, отказы, география и источники,
            менеджеры, пояснения.
          </p>
        </>
      )}
    </div>
  )
}
