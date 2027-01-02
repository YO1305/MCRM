import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { useUsers } from '@/hooks/useUsers'
import { useClients } from '@/hooks/useClients'
import { kpiLeadCounts, useKpiLeads } from '@/hooks/useKpiLeads'
import { useKpiPayroll } from '@/hooks/useKpiPayroll'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { KpiExplanation } from '@/components/kpi/KpiExplanation'
import { KpiTeamGuide } from '@/components/kpi/KpiTeamGuide'
import { KpiSettingsPanel } from '@/components/kpi/KpiSettingsPanel'
import { useKpiSettings } from '@/hooks/useKpiSettings'
import { useLeadJobHealth } from '@/hooks/useLeadJobHealth'
import { LeadShadowPanel } from '@/components/kpi/LeadShadowPanel'
import { LeadReviewTab } from '@/components/kpi/LeadReviewTab'
import { getKpiSettings } from '@/constants/kpiSettings'
import { KpiHeadPanel } from '@/components/kpi/KpiHeadPanel'
import { KpiDesignerPanel } from '@/components/kpi/KpiDesignerPanel'
import { KpiAssistantPanel } from '@/components/kpi/KpiAssistantPanel'
import { KpiLeadAudit } from '@/components/kpi/KpiLeadAudit'
import { KpiOverrideButtons } from '@/components/kpi/KpiOverrideButtons'
import { KpiApprovalBar } from '@/components/kpi/KpiApprovalBar'
import { LEAD_CATEGORIES } from '@/constants/clientMeta'
import {
  KPI_ROLE_TEMPLATES,
  INSTAGRAM_TIERS,
  applySuggestedDealCounts,
  calculatePayroll,
  filterKpiLeadsForManager,
  findPayrollManager,
  formatKpiMoney,
  formatPercent,
  suggestDealsForMonth,
} from '@/constants/kpiPayroll'
import { exportKpiLeadsExcel } from '@/utils/exportKpiLeadsExcel'
import { getPayrollMonth } from '@/utils/dates'
import { lockKpiMonthNow, rebuildKpiMonthUntilDone } from '@/firebase/callable'
import { resolveActiveMonthsForMonth } from '@/utils/kpiLeadExplain'
import { monthWasRebuilt, notCountedReason } from '@/utils/kpiNotCountedReason'
import { KPI_RULES_VERSION } from '@/utils/kpiLeadSteps'
import { useKpiConfig, useKpiMonthLock, useKpiRebuildBusy } from '@/hooks/useKpiConfig'
import type { DealBandId, KpiPayrollInputs, KpiPayrollRole } from '@/types/kpiPayroll.types'
import type { LeadCategory } from '@/types/kpiLead.types'

function monthOptions(count = 8) {
  const result: string[] = []
  const now = new Date()
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    result.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return result
}

function formatMonthLabel(month: string) {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString('ru-RU', {
    month: 'long',
    year: 'numeric',
  })
}

function formatOverrideAt(value: unknown): string {
  const seconds = (value as { seconds?: number } | null)?.seconds
  if (typeof seconds !== 'number') return ''
  return new Date(seconds * 1000).toLocaleString('ru-RU', {
    timeZone: 'Asia/Tashkent',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function leadCats(lead: { categories?: LeadCategory[]; category?: LeadCategory | 'unset' }) {
  const raw = lead.categories?.length
    ? lead.categories
    : lead.category && lead.category !== 'unset'
      ? [lead.category]
      : []
  return raw.filter((c): c is LeadCategory => c === 'fabric' || c === 'finished' || c === 'europe')
}

type DeptTab = 'leads' | 'audit' | 'head' | 'designer' | 'assistant' | 'settings' | 'shadow' | 'review'

export function KPI() {
  const { user, isAdmin, isHead, canWrite } = useAuth()
  const canSeeAmounts = isAdmin || isHead
  const { users } = useUsers(true)
  const kpiSettings = useKpiSettings(canSeeAmounts, user)
  const leadJob = useLeadJobHealth(canSeeAmounts)
  const { clients } = useClients()
  const [month, setMonth] = useState(getPayrollMonth())
  const [role, setRole] = useState<KpiPayrollRole>('aygul')
  const [deptTab, setDeptTab] = useState<DeptTab>(canSeeAmounts ? 'leads' : 'audit')
  const activeTab: DeptTab = canSeeAmounts ? deptTab : 'audit'

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-text">KPI отдела маркетинга</h1>
        <p className="mt-1 text-sm text-muted">
          {canSeeAmounts
            ? 'Раздел виден начальнику, админу и наблюдателю. Наблюдатель видит только разбор лидов, без сумм.'
            : 'Разбор KPI-лидов. Суммы выплат для наблюдателя недоступны.'}
        </p>
      </div>
      <select
        value={month}
        onChange={(e) => setMonth(e.target.value)}
        className="rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm outline-none focus:border-secondary"
      >
        {monthOptions().map((m) => (
          <option key={m} value={m}>
            {formatMonthLabel(m)}
          </option>
        ))}
      </select>
      {canSeeAmounts && !kpiSettings.loading && !kpiSettings.configured && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Суммы выплат не заданы, расчёты зарплаты показывают нули. Откройте вкладку «Настройки
          выплат» и введите значения.
        </p>
      )}
      {canSeeAmounts && leadJob?.stale && (
        <p className="rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white">
          Расчёт KPI-лидов не выполнялся более 26 часов (последний успешный запуск: {leadJob.lastSuccessAt}).
          Откройте вкладку «Новый отбор: запуск».
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {(
          (canSeeAmounts
            ? [
                ['leads', 'Айгуль / Кундуз'],
                ['audit', 'Разбор лидов'],
                ['review', 'Новый отбор (проверка)'],
                ['head', 'Начальник'],
                ['designer', 'Дизайнер'],
                ['assistant', 'Ассистент'],
                ['settings', 'Настройки выплат'],
                ['shadow', 'Новый отбор: запуск'],
              ]
            : [['audit', 'Разбор лидов']]) as readonly (readonly [DeptTab, string])[]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`rounded-lg px-3 py-1.5 text-sm ${
              activeTab === id ? 'bg-secondary text-white' : 'bg-background text-muted'
            }`}
            onClick={() => setDeptTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'audit' && <KpiLeadAudit clients={clients} initialMonth={month} />}
      {canSeeAmounts && activeTab === 'head' && <KpiHeadPanel month={month} />}
      {canSeeAmounts && activeTab === 'designer' && <KpiDesignerPanel month={month} />}
      {canSeeAmounts && activeTab === 'assistant' && <KpiAssistantPanel month={month} />}
      {canSeeAmounts && activeTab === 'review' && <LeadReviewTab month={month} canDecide={canSeeAmounts} />}
      {canSeeAmounts && activeTab === 'shadow' && <LeadShadowPanel />}
      {canSeeAmounts && activeTab === 'settings' && (
        <KpiSettingsPanel
          settings={kpiSettings.settings}
          configured={kpiSettings.configured}
          saving={kpiSettings.saving}
          error={kpiSettings.error}
          onSave={kpiSettings.save}
        />
      )}
      {canSeeAmounts && activeTab === 'leads' && (
        <KpiPayrollPage
          month={month}
          setMonth={setMonth}
          role={role}
          setRole={setRole}
          users={users}
          clients={clients}
          adminId={user?.id || ''}
          adminName={user?.name || ''}
          isAdmin={isAdmin && canWrite}
          canWrite={canWrite}
        />
      )}
    </div>
  )
}

function KpiPayrollPage({
  month,
  setMonth,
  role,
  setRole,
  users,
  clients,
  adminId,
  adminName,
  isAdmin,
  canWrite,
}: {
  month: string
  setMonth: (v: string) => void
  role: KpiPayrollRole
  setRole: (v: KpiPayrollRole) => void
  users: ReturnType<typeof useUsers>['users']
  clients: ReturnType<typeof useClients>['clients']
  adminId: string
  adminName: string
  isAdmin: boolean
  canWrite: boolean
}) {
  const tpl = KPI_ROLE_TEMPLATES[role]
  const { config, save: saveKpiConfig } = useKpiConfig()
  const monthLocked = useKpiMonthLock(month)
  const rebuildBusy = useKpiRebuildBusy(month)
  const managerUid = role === 'aygul' ? config.aygulUid : config.kunduzUid
  const manager = useMemo(
    () => findPayrollManager(users, role, managerUid),
    [users, role, managerUid],
  )
  const managerId = manager?.id || ''
  const {
    monthLeads: allLeads,
    loading: leadsLoading,
    error: journalError,
  } = useKpiLeads('all', month)
  const picked = useMemo(
    () => filterKpiLeadsForManager(allLeads, manager, role, users),
    [allLeads, manager, role, users],
  )
  const leads = picked.leads
  const counts = useMemo(() => kpiLeadCounts(leads), [leads])
  const { inputs: savedInputs, saved, loading, saving, error, save, approved } = useKpiPayroll(
    role,
    month,
    true,
  )
  const [draft, setDraft] = useState<KpiPayrollInputs>(savedInputs)
  const [savedOk, setSavedOk] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportErr, setExportErr] = useState('')
  const [tab, setTab] = useState<'pay' | 'guide'>('pay')
  const [recounting, setRecounting] = useState(false)
  const [recountMsg, setRecountMsg] = useState('')

  const savedStamp =
    saved && typeof saved === 'object'
      ? String((saved as { updatedAt?: { seconds?: number } }).updatedAt?.seconds ?? saved.id)
      : 'none'

  useEffect(() => {
    if (loading) return
    setDraft(savedInputs)
    setSavedOk('')
  }, [role, month, loading, savedStamp])

  const leadFacts = useMemo(
    () => ({
      fabric: counts.fabric,
      finished: counts.finished,
      europe: counts.europe,
    }),
    [counts],
  )
  const calc = useMemo(() => calculatePayroll(role, draft, leadFacts), [role, draft, leadFacts])

  const suggestions = useMemo(
    () => suggestDealsForMonth(clients, managerId, month),
    [clients, managerId, month],
  )

  const countedIds = useMemo(() => new Set(leads.map((l) => l.clientId)), [leads])

  const notCounted = useMemo(() => {
    const hint = tpl.nameHint
    const managerName = (manager?.name || '').toLowerCase()
    return clients
      .filter((c) => {
        if (countedIds.has(c.id)) return false
        if (resolveActiveMonthsForMonth(c, month) > 3) return false
        if (managerId && c.assignedTo === managerId) return true
        const n = (c.assignedToName || '').toLowerCase()
        if (hint && n.includes(hint)) return true
        if (managerName.length >= 3 && n.includes(managerName)) return true
        return false
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  }, [clients, manager, managerId, month, countedIds, tpl.nameHint])

  const rebuilt = useMemo(() => monthWasRebuilt(clients, month), [clients, month])

  function patch(partial: Partial<KpiPayrollInputs>) {
    setDraft((prev) => ({ ...prev, ...partial }))
    setSavedOk('')
  }

  async function handleSave() {
    setSavedOk('')
    try {
      await save(draft, { id: adminId, name: adminName }, { mode: 'draft' })
      setSavedOk('Черновик сохранён')
    } catch {
      /* error in hook */
    }
  }

  async function handleApprove() {
    setSavedOk('')
    try {
      const frozen = draft.leadOverride ?? { ...leadFacts }
      const next = { ...draft, leadOverride: frozen }
      setDraft(next)
      await save(next, { id: adminId, name: adminName }, {
        mode: 'approve',
        approvedHandsTotal: calc.handsTotal,
      })
      setSavedOk('Утверждено. Это финальная цифра после подписи директора.')
    } catch {
      /* error in hook */
    }
  }

  async function handleUnapprove() {
    setSavedOk('')
    try {
      await save(draft, { id: adminId, name: adminName }, { mode: 'unapprove' })
      setSavedOk('Снова черновик — можно править')
    } catch {
      /* error in hook */
    }
  }

  const dutiesDone = tpl.duties.filter((d) => draft.dutyDone[d.id]).length

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-text">KPI · зарплата менеджеров по лидам</h1>
        <p className="mt-1 text-sm text-muted">
          Цифры ткань / ГП / Европа берутся из списка лидов ниже за выбранный месяц. «Сохранить» —
          черновик. «Утверждено» — после подписи директора, цифра больше не плывёт. Засчитать и Убрать
          идут по одной: Firebase режет пачку записей лимитом, из‑за этого раньше было «база занята».
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          className="rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm outline-none focus:border-secondary"
        >
          {monthOptions().map((m) => (
            <option key={m} value={m}>
              {formatMonthLabel(m)}
            </option>
          ))}
        </select>
        {(['aygul', 'kunduz'] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setRole(key)}
            className={`rounded-lg px-3 py-2 text-sm font-medium ${
              role === key ? 'bg-secondary text-white' : 'bg-surface text-text shadow-sm'
            }`}
          >
            {KPI_ROLE_TEMPLATES[key].shortName}
          </button>
        ))}
        {isAdmin ? (
          <select
            value={managerUid || ''}
            onChange={(e) => {
              const uid = e.target.value || null
              void saveKpiConfig(role === 'aygul' ? { aygulUid: uid } : { kunduzUid: uid })
            }}
            className="rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm outline-none focus:border-secondary"
          >
            <option value="">Менеджер: по имени</option>
            {users
              .filter((u) => u.isActive !== false)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
          </select>
        ) : null}
        {(['guide', 'pay'] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-lg px-3 py-2 text-sm font-medium ${
              tab === key ? 'bg-primary text-white' : 'bg-surface text-text shadow-sm'
            }`}
          >
            {key === 'guide' ? 'Для команды' : 'Расчёт зарплаты'}
          </button>
        ))}
      </div>

      {tab === 'guide' ? (
        <KpiTeamGuide month={month} clients={clients} leads={allLeads} />
      ) : (
        <>
      <p className="text-sm text-muted">
        Сотрудник в CRM:{' '}
        <span className="font-medium text-text">{manager?.name || 'не найден по имени'}</span>
        {manager ? ` · ${tpl.title}` : ` · ищем «${tpl.nameHint}» или должность «${tpl.position}»`}
      </p>

      <KpiExplanation role={role} />

      <p className="rounded-lg border border-gray-100 bg-background px-3 py-2 text-xs text-muted">
        Почему не параллельно: разбор и кнопки пишут в одну облачную базу Google. У неё лимит записей
        в секунду. Если жать всё сразу — отказ Quota exceeded / «занято». Очередь: одно изменение, пауза,
        следующее. Полный разбор лидов не запускайте в ту же минуту, что Засчитать / Убрать /
        Утверждено.
      </p>

      <fieldset disabled={approved} className="min-w-0 space-y-4 border-0 p-0 disabled:opacity-80">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatChip label="На руки" value={formatKpiMoney(calc.handsTotal)} tone="secondary" />
        <StatChip label="Фикса" value={formatKpiMoney(calc.fixa)} />
        <StatChip label="KPI блок 2" value={formatKpiMoney(calc.block2Total)} />
        <StatChip label="Бонусы блок 3" value={formatKpiMoney(calc.block3Total)} />
      </div>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-text">Блок 1 — фикса</h2>
        <p className="text-xs text-muted">
          Оклад {formatKpiMoney(calc.salary)}. Начислено = оклад × дни факт / дни план.
        </p>
        <div className="flex flex-wrap gap-3">
          <NumField
            label="Раб. дни план"
            value={draft.workDaysPlan}
            onChange={(v) => patch({ workDaysPlan: v })}
          />
          <NumField
            label="Раб. дни факт"
            value={draft.workDaysFact}
            onChange={(v) => patch({ workDaysFact: v })}
          />
        </div>
        <p className="text-sm font-semibold text-text">
          {formatPercent(calc.workRatio)} · {formatKpiMoney(calc.fixa)}
        </p>
      </Card>

      <Card className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-text">Блок 2 — KPI</h2>
            <p className="text-xs text-muted">
              Фонд {formatKpiMoney(calc.kpiFund)}. Сумма = фонд × вес × коэффициент. Журнал сейчас:
              ткань {leadFacts.fabric}, ГП {leadFacts.finished}, Европа {leadFacts.europe}.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={Boolean(draft.leadOverride)}
                onChange={(e) =>
                  patch({
                    leadOverride: e.target.checked
                      ? { fabric: leadFacts.fabric, finished: leadFacts.finished, europe: leadFacts.europe }
                      : null,
                  })
                }
              />
              Заморозить цифру (не из журнала)
            </label>
            {draft.leadOverride && (
              <button
                type="button"
                className="text-xs text-secondary underline"
                onClick={() => patch({ leadOverride: null })}
              >
                Взять факт из журнала
              </button>
            )}
          </div>
        </div>
        {draft.leadOverride && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Цифра заморожена вручную (ткань {draft.leadOverride.fabric}, ГП {draft.leadOverride.finished},
            Европа {draft.leadOverride.europe}). Переанализ и кнопки «Засчитать» журнал меняют, а эту
            таблицу — нет, пока не нажмёте «Взять факт из журнала» и не сохраните расчёт.
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-muted">
                <th className="py-2 pr-2 font-medium">Показатель</th>
                <th className="py-2 pr-2 font-medium">Вес</th>
                <th className="py-2 pr-2 font-medium">План</th>
                <th className="py-2 pr-2 font-medium">Факт</th>
                <th className="py-2 pr-2 font-medium">%</th>
                <th className="py-2 pr-2 font-medium">Коэфф.</th>
                <th className="py-2 font-medium">Сумма</th>
              </tr>
            </thead>
            <tbody>
              {calc.block2Rows.map((row) => (
                <tr key={row.id} className="border-b border-gray-50 align-top">
                  <td className="py-2 pr-2">
                    <p className="font-medium text-text">{row.label}</p>
                    <p className="text-[11px] text-muted">{row.hint}</p>
                  </td>
                  <td className="py-2 pr-2">{Math.round(row.weight * 100)} %</td>
                  <td className="py-2 pr-2">{row.plan}</td>
                  <td className="py-2 pr-2">
                    {row.id === 'smm' ? (
                      <select
                        value={String(draft.smmFact)}
                        onChange={(e) => patch({ smmFact: Number(e.target.value) })}
                        className="rounded-md border border-gray-200 px-2 py-1 text-sm"
                      >
                        <option value="0">0 — не выполнено</option>
                        <option value="0.5">0,5 — частично (&lt;60% = 0 ₽)</option>
                        <option value="1">1 — выполнено</option>
                      </select>
                    ) : row.id === 'showroom' ? (
                      <select
                        value={String(draft.showroomFact)}
                        onChange={(e) => patch({ showroomFact: Number(e.target.value) })}
                        className="rounded-md border border-gray-200 px-2 py-1 text-sm"
                      >
                        <option value="0">0 — не в норме</option>
                        <option value="1">1 — в норме</option>
                      </select>
                    ) : draft.leadOverride ? (
                      <input
                        type="number"
                        min={0}
                        className="w-20 rounded-md border border-gray-200 px-2 py-1 text-sm"
                        value={draft.leadOverride[row.id as 'fabric' | 'finished' | 'europe']}
                        onChange={(e) =>
                          patch({
                            leadOverride: {
                              ...draft.leadOverride!,
                              [row.id]: Number(e.target.value) || 0,
                            },
                          })
                        }
                      />
                    ) : (
                      <span className="font-semibold">{leadsLoading ? '…' : row.fact}</span>
                    )}
                  </td>
                  <td className="py-2 pr-2">{formatPercent(row.ratio)}</td>
                  <td className="py-2 pr-2 font-semibold">{row.coefficient}</td>
                  <td className="py-2 font-semibold text-text">{formatKpiMoney(row.amount)}</td>
                </tr>
              ))}
              <tr>
                <td className="py-2.5 font-semibold" colSpan={6}>
                  Итого блок 2
                </td>
                <td className="py-2.5 font-bold text-secondary">{formatKpiMoney(calc.block2Total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-text">Засчитанные KPI-лиды</h2>
            <p className="text-xs text-muted">
              Почему засчитан: шаги в Истории + категории (ткань / ГП / Европа). Excel для
              начальника: клиент, компания, этап и живой комментарий, что сделали по лиду — без
              ленты истории и без «3 шага / 2 дня».
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                recounting ||
                rebuildBusy ||
                approved ||
                !canWrite ||
                (monthLocked && !isAdmin)
              }
              onClick={() => {
                if (monthLocked && isAdmin) {
                  const ok = window.confirm(
                    `Месяц ${formatMonthLabel(month)} закрыт. Пересчитать всё равно? Цифра зарплаты изменится.`,
                  )
                  if (!ok) return
                }
                setRecountMsg('')
                setRecounting(true)
                void rebuildKpiMonthUntilDone({
                  month,
                  forceUnlock: monthLocked && isAdmin,
                  onProgress: (info) => {
                    const total = info.total || 0
                    if (info.status === 'listed') {
                      setRecountMsg(`Собрал ${total} лидов за месяц, начинаю пачки…`)
                      return
                    }
                    if (info.status === 'applying') {
                      setRecountMsg(
                        `Пишу журнал: засчитано ${info.wrote}, снято ${info.removed || 0}…`,
                      )
                      return
                    }
                    setRecountMsg(
                      total
                        ? `Обработано ${info.processed} из ${total} лидов…`
                        : `Обработано ${info.processed} лидов…`,
                    )
                  },
                })
                  .then((result) => {
                    setRecountMsg(
                      `Готово. Засчитано ${result.wrote}, снято ${result.removed || 0}, ошибок ${result.errors || 0}. Прочитано документов: ${result.readsTotal || 0}.`,
                    )
                  })
                  .catch((e) => {
                    const msg = e instanceof Error ? e.message : 'Не удалось пересчитать KPI'
                    setRecountMsg(
                      /уже идёт/i.test(msg)
                        ? msg
                        : /не продвига/i.test(msg)
                          ? msg
                          : /закрыт|MONTH_LOCKED|423/i.test(msg)
                            ? 'Месяц закрыт. Админ может открыть его кнопкой ниже и пересчитать.'
                            : msg,
                    )
                  })
                  .finally(() => setRecounting(false))
              }}
            >
              {recounting || rebuildBusy
                ? 'Пересчитываю…'
                : monthLocked
                  ? 'Пересчитать (месяц закрыт)'
                  : 'Пересчитать KPI за месяц'}
            </Button>
            {isAdmin ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  void lockKpiMonthNow({
                    month,
                    action: monthLocked ? 'unlock' : 'lock',
                  }).then((r) => {
                    setRecountMsg(
                      r.locked
                        ? `Месяц ${formatMonthLabel(month)} закрыт. Повторный пересчёт без админа невозможен.`
                        : `Месяц ${formatMonthLabel(month)} снова открыт.`,
                    )
                  })
                }}
              >
                {monthLocked ? 'Открыть месяц' : 'Закрыть месяц'}
              </Button>
            ) : null}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={exporting || leadsLoading || leads.length === 0}
            onClick={() => {
              setExportErr('')
              setExporting(true)
              void exportKpiLeadsExcel({
                month,
                monthLabel: formatMonthLabel(month),
                managerName: manager?.name || tpl.shortName,
                leads,
                clients,
              })
                .catch((e) => {
                  setExportErr(e instanceof Error ? e.message : 'Не удалось скачать Excel')
                })
                .finally(() => setExporting(false))
            }}
          >
            {exporting ? 'Готовлю Excel…' : 'Скачать Excel'}
          </Button>
          </div>
        </div>
        {recountMsg ? <p className="text-sm text-muted">{recountMsg}</p> : null}
        {exportErr ? <p className="text-xs text-danger">{exportErr}</p> : null}
        {journalError ? <p className="text-sm text-danger">{journalError}</p> : null}
        {picked.match === 'none' && allLeads.length > 0 ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            В журнале {allLeads.length} лидов за месяц, но не к «{manager?.name || tpl.shortName}».
            В зарплату этого экрана их не подставляю — иначе чужие лиды попадут в ткань / ГП /
            Европу. Карточки должны быть на старшем менеджере по лидам (Айгуль), не на начальнике.
          </p>
        ) : null}
        {leadsLoading ? (
          <p className="text-sm text-muted">Загрузка журнала…</p>
        ) : leads.length === 0 ? (
          <p className="text-sm text-muted">
            За {formatMonthLabel(month)} в журнале пока пусто
            {allLeads.length ? ` (в месяце есть ${allLeads.length}, но не к этому менеджеру)` : ''}.
            Нажмите «Пересчитать KPI за месяц»: в журнал попадут только лиды по правилам 3/2/2/10
            (сделка в 1-м месяце — сразу).
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {leads.map((lead) => {
              const client = clients.find((c) => c.id === lead.clientId)
              const stale = Number(lead.rulesVersion) !== KPI_RULES_VERSION
              const reason =
                lead.reason ||
                (typeof lead.significantMoments === 'number' && lead.significantMoments >= 900
                  ? 'Сделка в 1-м месяце — зачёт в KPI автоматически'
                  : 'Квалифицирован по журналу KPI.')
              const cats = leadCats(lead)
                .map((c) => LEAD_CATEGORIES[c])
                .join(' + ')
              return (
                <li key={lead.id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <Link
                        to={`/crm?client=${lead.clientId}`}
                        className="font-medium text-secondary hover:underline"
                      >
                        {lead.clientName}
                      </Link>
                      <p className="text-xs text-muted">
                        {cats}
                        {lead.assignedToName ? ` · ${lead.assignedToName}` : ''}
                        {typeof lead.steps === 'number'
                          ? ` · ${lead.steps} шагов / ${lead.days ?? '—'} дн. / ${lead.kinds ?? '—'} вида`
                          : typeof lead.significantMoments === 'number'
                          ? lead.significantMoments >= 900
                            ? ' · сделка в 1-м месяце'
                            : ` · ${lead.significantMoments} шагов по лиду`
                          : ''}
                        {lead.source === 'admin' ? ' · засчитан вручную' : ''}
                        {stale && lead.source !== 'admin' ? ' · журнал устарел, пересчитайте' : ''}
                      </p>
                    </div>
                    <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                      {lead.source === 'admin' ? 'засчитан вручную' : 'засчитан'}
                    </span>
                    {isAdmin && client && (
                      <KpiOverrideButtons
                        client={client}
                        month={month}
                        log={lead}
                        counted
                        locked={approved}
                        onDone={() => patch({ leadOverride: null })}
                      />
                    )}
                  </div>
                  <p className="mt-1 text-sm leading-relaxed text-text">{reason}</p>
                  {lead.source === 'admin' ? (
                    <p className="text-xs text-amber-800">
                      Засчитан вручную
                      {lead.overrideByName ? `: ${lead.overrideByName}` : ''}
                      {formatOverrideAt(lead.overrideAt) ? `, ${formatOverrideAt(lead.overrideAt)}` : ''}.
                      Пересчёт месяца его не снимает.
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-text">Не засчитаны (1–3 месяц работы)</h2>
        <p className="text-xs text-muted">
          Лиды этого менеджера, которые ещё в окне KPI, но в журнал месяца не попали. Под каждым —
          причина. Админ может нажать «Засчитать».
        </p>
        {notCounted.length === 0 ? (
          <p className="text-sm text-muted">Нет незасчитанных лидов 1–3 месяца у этого менеджера.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {notCounted.map((c) => {
              const why = notCountedReason(c, month, rebuilt)
              return (
              <li key={c.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <Link
                    to={`/crm?client=${c.id}`}
                    className="font-medium text-secondary hover:underline"
                  >
                    {c.name}
                  </Link>
                  <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                    {why.manual ? 'снят вручную' : 'не в факте'}
                  </span>
                  {isAdmin && (
                    <KpiOverrideButtons
                      client={c}
                      month={month}
                      counted={false}
                      locked={approved}
                      onDone={() => patch({ leadOverride: null })}
                    />
                  )}
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted">{why.text}</p>
              </li>
              )
            })}
          </ul>
        )}
      </Card>

      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-text">Блок 3 — бонусы от сделки</h2>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => patch({ dealCounts: applySuggestedDealCounts(suggestions) })}
            disabled={suggestions.length === 0}
          >
            Подставить из CRM
          </Button>
        </div>
        <p className="text-xs text-muted">
          Суммы сделок в CRM часто в сумах — для диапазона $ числа ≥ 100 000 делятся на 12 500.
          Проверьте каждую сделку: бонус только за нового клиента.
        </p>
        {suggestions.length > 0 && (
          <ul className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
            {suggestions.map((s) => (
              <li key={s.clientId}>
                <Link to={`/crm?client=${s.clientId}`} className="font-medium text-secondary hover:underline">
                  {s.clientName}
                </Link>
                <span className="text-muted">
                  {' '}
                  · {s.usd != null ? `${Math.round(s.usd).toLocaleString('ru-RU')} $` : 'нет $'}
                  {s.date ? ` · ${s.date}` : ''}
                  {s.note ? ` · ${s.note}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-muted">
                <th className="py-2 pr-2 font-medium">Условие</th>
                <th className="py-2 pr-2 font-medium">Факт, шт</th>
                <th className="py-2 pr-2 font-medium">За 1</th>
                <th className="py-2 font-medium">Начислено</th>
              </tr>
            </thead>
            <tbody>
              {calc.dealRows.map((row) => (
                <tr key={row.id} className="border-b border-gray-50">
                  <td className="py-2 pr-2">{row.label}</td>
                  <td className="py-2 pr-2">
                    <input
                      type="number"
                      min={0}
                      className="w-20 rounded-md border border-gray-200 px-2 py-1 text-sm"
                      value={draft.dealCounts[row.id as DealBandId]}
                      onChange={(e) =>
                        patch({
                          dealCounts: {
                            ...draft.dealCounts,
                            [row.id]: Number(e.target.value) || 0,
                          },
                        })
                      }
                    />
                  </td>
                  <td className="py-2 pr-2 text-muted">{formatKpiMoney(row.unitBonus)}</td>
                  <td className="py-2 font-semibold">{formatKpiMoney(row.amount)}</td>
                </tr>
              ))}
              <tr className="border-b border-gray-50">
                <td className="py-2 pr-2">Повторный заказ · 0,8 % от инвойса (вручную)</td>
                <td className="py-2 pr-2 text-muted" colSpan={2}>
                  сумма бонуса, тыс сум
                </td>
                <td className="py-2">
                  <input
                    type="number"
                    min={0}
                    className="w-28 rounded-md border border-gray-200 px-2 py-1 text-sm"
                    value={draft.repeatBonus}
                    onChange={(e) => patch({ repeatBonus: Number(e.target.value) || 0 })}
                  />
                </td>
              </tr>
              {tpl.hasInstagram && (
                <>
                  <tr className="border-b border-gray-50">
                    <td className="py-2 pr-2">Оборот магазина (Instagram / филиал) — одна ступень</td>
                    <td className="py-2 pr-2" colSpan={2}>
                      <select
                        value={draft.instagramTier || ''}
                        onChange={(e) =>
                          patch({
                            instagramTier: (e.target.value || null) as KpiPayrollInputs['instagramTier'],
                          })
                        }
                        className="max-w-full rounded-md border border-gray-200 px-2 py-1 text-sm"
                      >
                        <option value="">нет бонуса</option>
                        {INSTAGRAM_TIERS.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label} → {formatKpiMoney(getKpiSettings().instagramBonuses[t.id])}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 font-semibold">{formatKpiMoney(calc.instagramBonus)}</td>
                  </tr>
                  <tr className="border-b border-gray-50">
                    <td className="py-2 pr-2">
                      Чистые онлайн-продажи через Direct
                      <span className="mt-0.5 block text-xs font-normal text-muted">
                        0–15 млн → 4% · 15–40 → 5% · 40–80 → 6% · 80+ → 7%. Вводите сумму в сумах.
                        {calc.onlineSalesLabel ? ` Сейчас: ${calc.onlineSalesLabel}` : ''}
                      </span>
                    </td>
                    <td className="py-2 pr-2" colSpan={2}>
                      <input
                        type="number"
                        min={0}
                        className="w-40 rounded-md border border-gray-200 px-2 py-1 text-sm"
                        value={draft.onlineSalesUzs || ''}
                        placeholder="4754000"
                        onChange={(e) => patch({ onlineSalesUzs: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td className="py-2 font-semibold">{formatKpiMoney(calc.onlineSalesBonus)}</td>
                  </tr>
                  <tr className="border-b border-gray-50">
                    <td className="py-2 pr-2">Фикса Instagram Direct</td>
                    <td className="py-2 pr-2" colSpan={2}>
                      <label className="inline-flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={draft.instagramDirectFix}
                          onChange={(e) => patch({ instagramDirectFix: e.target.checked })}
                        />
                        {formatKpiMoney(getKpiSettings().instagramDirectFix)}
                      </label>
                    </td>
                    <td className="py-2 font-semibold">
                      {formatKpiMoney(calc.instagramDirectFixBonus)}
                    </td>
                  </tr>
                </>
              )}
              <tr>
                <td className="py-2.5 font-semibold" colSpan={3}>
                  Итого блок 3
                </td>
                <td className="py-2.5 font-bold text-secondary">{formatKpiMoney(calc.block3Total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-text">Чек-лист обязанностей (в окладе)</h2>
        <p className="text-xs text-muted">
          {dutiesDone} из {tpl.duties.length} — на сумму «на руки» не влияет, для 1:1.
        </p>
        <ul className="space-y-2">
          {tpl.duties.map((d) => (
            <li key={d.id} className="rounded-lg border border-gray-100 p-3">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={Boolean(draft.dutyDone[d.id])}
                  onChange={(e) =>
                    patch({ dutyDone: { ...draft.dutyDone, [d.id]: e.target.checked } })
                  }
                />
                <span>
                  <span className="font-medium text-text">{d.title}</span>
                  <span className="mt-0.5 block text-xs text-muted">{d.detail}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </Card>
      </fieldset>

      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-lg font-bold text-text">На руки: {formatKpiMoney(calc.handsTotal)}</p>
          <p className="text-xs text-muted">
            {formatKpiMoney(calc.fixa)} + {formatKpiMoney(calc.block2Total)} +{' '}
            {formatKpiMoney(calc.block3Total)}
            {approved && saved?.approvedHandsTotal != null
              ? ` · утверждено ${formatKpiMoney(saved.approvedHandsTotal)}`
              : ''}
          </p>
          {error && <p className="mt-1 text-xs text-danger">{error}</p>}
          {savedOk && <p className="mt-1 text-xs text-emerald-700">{savedOk}</p>}
        </div>
        <KpiApprovalBar
          approved={approved}
          approvedByName={saved?.approvedByName}
          saving={saving}
          disabled={loading}
          onSave={() => void handleSave()}
          onApprove={() => void handleApprove()}
          onUnapprove={() => void handleUnapprove()}
        />
      </Card>
        </>
      )}
    </div>
  )
}

function NumField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (v: number) => void
}) {
  return (
    <label className="text-xs text-muted">
      {label}
      <input
        type="number"
        min={0}
        className="mt-1 block w-28 rounded-md border border-gray-200 px-2 py-1.5 text-sm text-text"
        value={value}
        onChange={(e) => onChange(Number(e.target.value) || 0)}
      />
    </label>
  )
}

function StatChip({
  label,
  value,
  tone = 'default',
}: {
  label: string
  value: string
  tone?: 'default' | 'secondary'
}) {
  const tones = {
    default: 'bg-surface text-text',
    secondary: 'bg-secondary/10 text-secondary',
  }
  return (
    <div className={`rounded-xl px-3 py-2.5 shadow-sm ${tones[tone]}`}>
      <p className="text-[11px] font-medium uppercase tracking-wide opacity-70">{label}</p>
      <p className="mt-0.5 text-lg font-bold leading-tight">{value}</p>
    </div>
  )
}
