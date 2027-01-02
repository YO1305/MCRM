import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { DEAL_BANDS, INSTAGRAM_TIERS, ONLINE_SALES_TIERS } from '@/constants/kpiPayroll'
import { normalizeKpiSettings, type KpiPayrollSettings } from '@/constants/kpiSettings'

function Field({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  suffix?: string
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-muted">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={0}
          step="any"
          inputMode="decimal"
          className="w-full rounded-lg border border-gray-200 bg-surface px-3 py-2 text-sm"
          value={Number.isFinite(value) ? value : 0}
          onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))}
        />
        {suffix && <span className="shrink-0 text-xs text-muted">{suffix}</span>}
      </div>
    </label>
  )
}

export function KpiSettingsPanel({
  settings,
  configured,
  saving,
  error,
  onSave,
}: {
  settings: KpiPayrollSettings
  configured: boolean
  saving: boolean
  error: string
  onSave: (next: KpiPayrollSettings) => Promise<void>
}) {
  const [draft, setDraft] = useState<KpiPayrollSettings>(settings)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setDraft(settings)
  }, [settings])

  function update(fn: (d: KpiPayrollSettings) => void) {
    setSaved(false)
    setDraft((prev) => {
      const next = normalizeKpiSettings(prev)
      fn(next)
      return next
    })
  }

  async function handleSave() {
    try {
      await onSave(draft)
      setSaved(true)
    } catch {
      setSaved(false)
    }
  }

  return (
    <div className="space-y-4">
      {!configured && (
        <Card className="border-amber-200 bg-amber-50">
          <p className="text-sm font-medium text-amber-800">
            Суммы выплат ещё не заданы. Пока они пустые, все расчёты зарплаты показывают нули.
            Введите значения ниже и нажмите «Сохранить».
          </p>
        </Card>
      )}
      <Card className="space-y-2">
        <h2 className="text-base font-semibold">Настройки выплат KPI</h2>
        <p className="text-xs text-muted">
          Суммы хранятся только в базе и видны админу и начальнику. Все суммы в тысячах сум, как в
          Excel. Наблюдатель и менеджеры эти данные получить не могут.
        </p>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Оклады</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Айгуль" value={draft.salaries.aygul} onChange={(n) => update((d) => { d.salaries.aygul = n })} />
          <Field label="Кундуз" value={draft.salaries.kunduz} onChange={(n) => update((d) => { d.salaries.kunduz = n })} />
          <Field label="Начальник" value={draft.salaries.head} onChange={(n) => update((d) => { d.salaries.head = n })} />
          <Field label="Дизайнер" value={draft.salaries.designer} onChange={(n) => update((d) => { d.salaries.designer = n })} />
          <Field label="Ассистент" value={draft.salaries.assistant} onChange={(n) => update((d) => { d.salaries.assistant = n })} />
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Фонды KPI</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Айгуль" value={draft.kpiFunds.aygul} onChange={(n) => update((d) => { d.kpiFunds.aygul = n })} />
          <Field label="Кундуз" value={draft.kpiFunds.kunduz} onChange={(n) => update((d) => { d.kpiFunds.kunduz = n })} />
          <Field label="Начальник" value={draft.kpiFunds.head} onChange={(n) => update((d) => { d.kpiFunds.head = n })} />
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Бонус за сделку с новым клиентом (за штуку)</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {DEAL_BANDS.map((b) => (
            <Field
              key={b.id}
              label={b.label}
              value={draft.dealBonuses[b.id]}
              onChange={(n) => update((d) => { d.dealBonuses[b.id] = n })}
            />
          ))}
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Оборот магазина (Instagram / филиал)</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {INSTAGRAM_TIERS.map((t) => (
            <Field
              key={t.id}
              label={t.label}
              value={draft.instagramBonuses[t.id]}
              onChange={(n) => update((d) => { d.instagramBonuses[t.id] = n })}
            />
          ))}
          <Field
            label="Фикса Direct"
            value={draft.instagramDirectFix}
            onChange={(n) => update((d) => { d.instagramDirectFix = n })}
          />
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Доля от онлайн-продаж через Direct</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {ONLINE_SALES_TIERS.map((t, i) => (
            <Field
              key={t.label}
              label={t.label}
              suffix="%"
              value={Math.round((draft.onlineSalesRates[i] ?? 0) * 10000) / 100}
              onChange={(n) => update((d) => { d.onlineSalesRates[i] = n / 100 })}
            />
          ))}
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Сертификаты (тариф за штуку)</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="ISO" value={draft.certTariffs.iso} onChange={(n) => update((d) => { d.certTariffs.iso = n })} />
          <Field label="Better Work" value={draft.certTariffs.betterWork} onChange={(n) => update((d) => { d.certTariffs.betterWork = n })} />
          <Field label="Oeko-Tex ткань" value={draft.certTariffs.oekoFabric} onChange={(n) => update((d) => { d.certTariffs.oekoFabric = n })} />
          <Field label="Oeko-Tex ГП" value={draft.certTariffs.oekoGp} onChange={(n) => update((d) => { d.certTariffs.oekoGp = n })} />
          <Field label="BSCI" value={draft.certTariffs.bsci} onChange={(n) => update((d) => { d.certTariffs.bsci = n })} />
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Выставки и дизайнер</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Бизнес-план компании (план по умолчанию)" value={draft.bizPlan} onChange={(n) => update((d) => { d.bizPlan = n })} />
          <Field label="Выставка международная" value={draft.exhibitionBonuses.international} onChange={(n) => update((d) => { d.exhibitionBonuses.international = n })} />
          <Field label="Выставка региональная" value={draft.exhibitionBonuses.regional} onChange={(n) => update((d) => { d.exhibitionBonuses.regional = n })} />
          <Field label="Дизайнер: ролик" value={draft.designerRates.video} onChange={(n) => update((d) => { d.designerRates.video = n })} />
          <Field label="Дизайнер: каталог" value={draft.designerRates.catalog} onChange={(n) => update((d) => { d.designerRates.catalog = n })} />
          <Field label="Дизайнер: карточки маркетплейса" value={draft.designerRates.mpCards} onChange={(n) => update((d) => { d.designerRates.mpCards = n })} />
          <Field label="Дизайнер: сайт" value={draft.designerRates.site} onChange={(n) => update((d) => { d.designerRates.site = n })} />
        </div>
      </Card>

      <div className="flex items-center gap-3">
        <Button onClick={() => void handleSave()} disabled={saving}>
          {saving ? 'Сохраняю…' : 'Сохранить'}
        </Button>
        {saved && <span className="text-sm text-emerald-600">Сохранено</span>}
        {error && <span className="text-sm text-danger">{error}</span>}
      </div>
    </div>
  )
}
