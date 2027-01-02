import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyKpiSettings, kpiSettingsHaveValues, normalizeKpiSettings } from '../src/constants/kpiSettings.ts'

test('пустые настройки: везде нули, значений нет', () => {
  const s = emptyKpiSettings()
  assert.equal(kpiSettingsHaveValues(s), false)
  assert.equal(s.onlineSalesRates.length, 4)
  assert.deepEqual(normalizeKpiSettings(null), s)
  assert.deepEqual(normalizeKpiSettings('мусор'), s)
})

test('normalize: берёт числа, остальное превращает в ноль, лишние поля отбрасывает', () => {
  const s = normalizeKpiSettings({
    salaries: { aygul: 10, kunduz: '20', head: -5, designer: 'abc', extra: 99 },
    dealBonuses: { fabric_1_10: 7 },
    onlineSalesRates: [0.1, 0.2],
    unknown: true,
  })
  assert.equal(s.salaries.aygul, 10)
  assert.equal(s.salaries.kunduz, 20)
  assert.equal(s.salaries.head, 0)
  assert.equal(s.salaries.designer, 0)
  assert.equal('extra' in s.salaries, false)
  assert.equal(s.dealBonuses.fabric_1_10, 7)
  assert.equal(s.dealBonuses.fabric_50, 0)
  assert.deepEqual(s.onlineSalesRates, [0.1, 0.2, 0, 0])
  assert.equal('unknown' in s, false)
  assert.equal(kpiSettingsHaveValues(s), true)
})

test('bizPlan: число берётся, мусор превращается в ноль', () => {
  assert.equal(normalizeKpiSettings({ bizPlan: 5 }).bizPlan, 5)
  assert.equal(normalizeKpiSettings({ bizPlan: 'x' }).bizPlan, 0)
  assert.equal(emptyKpiSettings().bizPlan, 0)
})
