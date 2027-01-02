const test = require('node:test')
const assert = require('node:assert')
const { Timestamp } = require('firebase-admin/firestore')
const { createFakeDb } = require('./fakeDb.js')
const { rebuildKpiMonth, quotaErrorMessage } = require('../kpiQualifier.js')

const day = (d, h = 10) => Timestamp.fromDate(new Date(Date.parse(`2026-11-${d}T${String(h).padStart(2, "0")}:00:00+05:00`)))

function seedLeads(count) {
  const seed = {}
  for (let i = 0; i < count; i += 1) {
    const id = `c${String(i).padStart(3, '0')}`
    seed[`clients/${id}`] = {
      name: `Client ${i}`,
      assignedTo: 'u1',
      assignedToName: 'Aygul',
      stage: 'negotiation',
      country: 'Uzbekistan',
      products: ['fabric'],
      openedDate: '2026-11-01',
    }
    const steps = i % 2 === 0 ? 5 : 1
    for (let s = 0; s < steps; s += 1) {
      seed[`client_history/${id}_${s}`] = {
        clientId: id,
        type: s % 2 ? 'note' : 'next_step',
        text: `отправила КП и прайс ${s}`,
        createdAt: day(String(20 + s * 2).padStart(2, '0')),
      }
    }
  }
  seed['client_history/old'] = { clientId: 'c000', type: 'note', text: 'old', createdAt: day('01', 1) }
  seed['client_history/outside'] = {
    clientId: 'c001',
    type: 'note',
    text: 'dec',
    createdAt: Timestamp.fromDate(new Date('2026-12-02T00:00:00+05:00')),
  }
  return seed
}

async function runToEnd(db, month) {
  let runId = ''
  let offset = 0
  let last
  const calls = []
  for (let i = 0; i < 60; i += 1) {
    last = await rebuildKpiMonth(db, month, { runId, offset, maxClients: 10, uid: 'admin' })
    runId = last.runId
    offset = last.nextOffset
    calls.push(last)
    if (last.status === 'done') break
  }
  return { last, calls }
}

test('rebuild: bounded reads, no full scans, progress every call', async () => {
  const N = 40
  const db = createFakeDb(seedLeads(N))
  const { last, calls } = await runToEnd(db, '2026-11')
  assert.equal(last.status, 'done')
  assert.equal(db.stats.fullScans, 0)
  for (const c of calls.slice(1)) {
    assert.ok(c.status === 'applying' || c.status === 'running' || c.status === 'done')
    assert.equal(typeof c.timings.reads, 'number')
  }
  const candidates = last.total
  assert.ok(candidates >= N)
  assert.ok(last.readsTotal <= candidates * 30, `reads ${last.readsTotal} > ${candidates * 30}`)
  assert.equal(
    [...db.data.keys()].filter((k) => k.startsWith('kpi_lead_log/')).length,
    last.wrote,
  )
  assert.ok(last.wrote > 0 && last.wrote < N)
})

test('rebuild: second run adds 0, removes 0, still bounded', async () => {
  const db = createFakeDb(seedLeads(30))
  const first = (await runToEnd(db, '2026-11')).last
  const second = (await runToEnd(db, '2026-11')).last
  assert.equal(second.status, 'done')
  assert.equal(
    [...db.data.keys()].filter((k) => k.startsWith('kpi_lead_log/')).length,
    first.wrote,
  )
  assert.ok(second.readsTotal <= second.total * 30)
})

test('rebuild: apply never re-reads all results per call', async () => {
  const db = createFakeDb(seedLeads(60))
  const { calls } = await runToEnd(db, '2026-11')
  const perCall = calls.slice(-3).map((c) => c.reads)
  assert.ok(Math.max(...perCall) <= 35, `apply call read ${Math.max(...perCall)}`)
})

test('rebuild: quota error is a clear 429 and never marks leads as failed', async () => {
  const db = createFakeDb(seedLeads(20), { quotaAfter: 30 })
  let error
  try {
    await runToEnd(db, '2026-11')
  } catch (err) {
    error = err
  }
  assert.ok(error)
  assert.equal(error.status, 429)
  assert.equal(error.code, 'QUOTA_EXCEEDED')
  assert.match(error.message, /Исчерпан дневной лимит базы, повторите после \d{2}:\d{2}/)
  assert.equal(error.message, quotaErrorMessage())
  const results = [...db.data.entries()].filter(([k]) => k.includes('/results/'))
  assert.ok(results.every(([, v]) => v.historyError === false))
})

test('rebuild: concurrent second run gets 409', async () => {
  const db = createFakeDb(seedLeads(10))
  await rebuildKpiMonth(db, '2026-11', { uid: 'a' })
  await assert.rejects(rebuildKpiMonth(db, '2026-11', { uid: 'b' }), (e) => e.status === 409)
})
