import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const rules = require('../kpiRules.cjs')

const MONTH = '2026-11'
const TODAY = '2026-12-01'

function entry(partial) {
  return {
    type: 'note',
    text: '',
    createdAt: '2026-11-10T10:00:00+05:00',
    ...partial,
  }
}

function client(partial) {
  return {
    id: 'c1',
    name: 'Test',
    stage: 'negotiation',
    waitStatus: null,
    openedDate: '2026-11-01',
    products: ['fabric'],
    country: 'UZ',
    ...partial,
  }
}

function evalLead(c, history, extra) {
  return rules.evaluateLeadMonth(c, history, MONTH, { today: TODAY, minKpiMoments: 3, ...extra })
}

test('T1 Robert Ritter: 1st month, 1 step, not deal → not KPI', () => {
  const r = evalLead(client({ name: 'Robert Ritter' }), [
    entry({ type: 'call', text: 'Созвон', createdAt: '2026-11-10T10:00:00+05:00' }),
  ])
  assert.equal(r.qualified, false)
  assert.equal(r.steps, 1)
})

test('T2 1st month stage deal → KPI deal_first_month', () => {
  const r = evalLead(client({ stage: 'deal' }), [])
  assert.equal(r.qualified, true)
  assert.equal(r.autoDeal, true)
  assert.match(r.reason, /Сделка в 1-м месяце/)
})

test('T3 1st month 3 steps / 2 days / 2 kinds / silence 5 → KPI', () => {
  const r = evalLead(client(), [
    entry({ type: 'call', text: 'Созвон', createdAt: '2026-11-20T10:00:00+05:00' }),
    entry({ type: 'next_step', text: 'Следующий шаг КП', createdAt: '2026-11-26T10:00:00+05:00' }),
    entry({
      type: 'stage_change',
      text: 'Переговоры → КП',
      fromStage: 'negotiation',
      toStage: 'proposal',
      createdAt: '2026-11-26T12:00:00+05:00',
    }),
  ])
  assert.equal(r.qualified, true)
  assert.equal(r.steps, 3)
  assert.equal(r.days, 2)
  assert.ok(r.kinds >= 2)
})

test('T4 Tauseef: 3 stage changes + next_step all on 23.11 → not KPI', () => {
  const day = (h, extra) =>
    entry({
      type: 'stage_change',
      text: 'этап',
      createdAt: `2026-11-23T${h}:00:00+05:00`,
      ...extra,
    })
  const r = evalLead(client({ name: 'Tauseef A. Sagri' }), [
    day('10', { fromStage: 'contact', toStage: 'negotiation' }),
    day('11', { fromStage: 'negotiation', toStage: 'proposal' }),
    day('12', { fromStage: 'proposal', toStage: 'brief' }),
    entry({ type: 'next_step', text: 'Следующий шаг', createdAt: '2026-11-23T13:00:00+05:00' }),
  ])
  assert.equal(r.qualified, false)
  assert.equal(r.days, 1)
  assert.equal(r.steps, 2)
})

test('T5 02:00 Tashkent and 15:00 Tashkent same calendar day', () => {
  const r = evalLead(client(), [
    entry({ type: 'call', text: 'Звонок', createdAt: '2026-11-22T21:00:00.000Z' }),
    entry({ type: 'next_step', text: 'Шаг КП', createdAt: '2026-11-23T10:00:00.000Z' }),
  ])
  assert.equal(rules.tashkentDay('2026-11-22T21:00:00.000Z'), '2026-11-23')
  assert.equal(rules.tashkentDay('2026-11-23T10:00:00.000Z'), '2026-11-23')
  assert.equal(r.days, 1)
})

test('T6 01.11 03:00 Tashkent belongs to November', () => {
  assert.equal(rules.tashkentDay('2026-10-31T22:00:00.000Z'), '2026-11-01')
  const r = evalLead(client(), [
    entry({ type: 'call', text: 'Звонок', createdAt: '2026-10-31T22:00:00.000Z' }),
  ])
  assert.equal(r.steps, 1)
})

test('T7 30.11 23:30 Tashkent stays in November', () => {
  assert.equal(rules.tashkentDay('2026-11-30T18:30:00.000Z'), '2026-11-30')
  const r = evalLead(client(), [
    entry({ type: 'call', text: 'Звонок', createdAt: '2026-11-30T18:30:00.000Z' }),
  ])
  assert.equal(r.steps, 1)
  const dec = rules.evaluateLeadMonth(client(), [
    entry({ type: 'call', text: 'Звонок', createdAt: '2026-11-30T18:30:00.000Z' }),
  ], '2026-12', { today: TODAY })
  assert.equal(dec.steps, 0)
})

test('T8 comment «написала, ждём» is not a step', () => {
  const cls = rules.classifyEntry({ type: 'note', text: 'написала, ждём' })
  assert.equal(cls.isStep, false)
})

test('T9 comment «отправила КП и прайс» is a note step', () => {
  const cls = rules.classifyEntry({ type: 'note', text: 'отправила КП и прайс' })
  assert.equal(cls.isStep, true)
})

test('T10 3/2/2 but last step 15.11 → abandoned', () => {
  const r = evalLead(client(), [
    entry({ type: 'call', text: 'Созвон', createdAt: '2026-11-10T10:00:00+05:00' }),
    entry({ type: 'next_step', text: 'КП', createdAt: '2026-11-15T10:00:00+05:00' }),
    entry({
      type: 'stage_change',
      fromStage: 'contact',
      toStage: 'negotiation',
      createdAt: '2026-11-15T12:00:00+05:00',
    }),
  ])
  assert.equal(r.qualified, false)
  assert.equal(r.abandoned, true)
  assert.ok(r.silenceDays >= 10)
})

test('T11 paused now with 5 steps → not KPI', () => {
  const hist = [
    entry({ type: 'call', text: 'Звонок', createdAt: '2026-11-05T10:00:00+05:00' }),
    entry({ type: 'visit', text: 'Визит', createdAt: '2026-11-06T10:00:00+05:00' }),
    entry({ type: 'samples_sent', text: 'Образцы', createdAt: '2026-11-07T10:00:00+05:00' }),
    entry({ type: 'next_step', text: 'Шаг', createdAt: '2026-11-08T10:00:00+05:00' }),
    entry({
      type: 'stage_change',
      fromStage: 'contact',
      toStage: 'negotiation',
      createdAt: '2026-11-09T10:00:00+05:00',
    }),
  ]
  const r = evalLead(client({ waitStatus: 'На паузе' }), hist)
  assert.equal(r.qualified, false)
  assert.equal(r.failReason, 'paused')
})

test('T12 4th month with 6 steps → not KPI', () => {
  const r = evalLead(client({ openedDate: '2026-08-01' }), [
    entry({ type: 'call', text: 'Звонок 1', createdAt: '2026-11-02T10:00:00+05:00' }),
    entry({ type: 'visit', text: 'Визит', createdAt: '2026-11-03T10:00:00+05:00' }),
    entry({ type: 'samples_sent', text: 'Образцы', createdAt: '2026-11-04T10:00:00+05:00' }),
    entry({ type: 'next_step', text: 'Шаг', createdAt: '2026-11-05T10:00:00+05:00' }),
    entry({
      type: 'stage_change',
      fromStage: 'contact',
      toStage: 'negotiation',
      createdAt: '2026-11-06T10:00:00+05:00',
    }),
    entry({ type: 'note', text: 'Отправила КП', createdAt: '2026-11-07T10:00:00+05:00' }),
  ])
  assert.equal(r.qualified, false)
  assert.equal(r.failReason, 'month4')
  assert.equal(r.activeMonthsCount, 4)
})

test('T13 history load error → not KPI', () => {
  const r = evalLead(client(), [], { historyError: true })
  assert.equal(r.qualified, false)
  assert.equal(r.failReason, 'error')
})

test('T14 admin include stays qualified', () => {
  const r = evalLead(
    client({ kpiManualMonth: MONTH, kpiManualIncluded: true, kpiSignificantMoments: 3 }),
    [],
  )
  assert.equal(r.qualified, true)
  assert.equal(r.skipped, 'admin_include')
})

test('T15 journal row that fails rules is not qualified (rebuild will delete)', () => {
  const r = evalLead(client(), [entry({ type: 'note', text: 'написала' })])
  assert.equal(r.qualified, false)
})

test('T16 stage rollback brief → negotiation is not a step', () => {
  const cls = rules.classifyEntry({
    type: 'stage_change',
    fromStage: 'brief',
    toStage: 'negotiation',
    text: 'назад',
  })
  assert.equal(cls.isStep, false)
})

test('same evaluateLeadMonth result from one module (server = client)', () => {
  const again = require('../kpiRules.cjs')
  const hist = [
    entry({ type: 'call', text: 'Созвон', createdAt: '2026-11-20T10:00:00+05:00' }),
    entry({ type: 'next_step', text: 'КП', createdAt: '2026-11-26T10:00:00+05:00' }),
  ]
  const a = rules.evaluateLeadMonth(client(), hist, MONTH, { today: TODAY })
  const b = again.evaluateLeadMonth(client(), hist, MONTH, { today: TODAY })
  assert.deepEqual(
    { q: a.qualified, s: a.steps, d: a.days, k: a.kinds, v: a.version },
    { q: b.qualified, s: b.steps, d: b.days, k: b.kinds, v: b.version },
  )
})
