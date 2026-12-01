const test = require('node:test')
const assert = require('node:assert')
const { Timestamp } = require('firebase-admin/firestore')
const { createFakeDb } = require('./fakeDb.js')
const { applyKpiOverride } = require('../kpiOverride.js')
const { rebuildKpiMonth } = require('../kpiQualifier.js')
const { KPI_RULES_VERSION } = require('../../shared/kpiRules.cjs')

const MONTH = '2026-11'
const at = (d, h = 10) =>
  Timestamp.fromDate(new Date(Date.parse(`2026-11-${d}T${String(h).padStart(2, '0')}:00:00+05:00`)))

function seed({ liviuSteps }) {
  const data = {
    'clients/liv': {
      name: 'Liviu Sorbalo',
      country: 'RO',
      assignedTo: 'u1',
      assignedToName: 'Aygul',
      stage: 'negotiation',
      openedDate: '2026-11-01',
    },
  }
  for (let i = 0; i < liviuSteps; i += 1) {
    data[`client_history/liv_${i}`] = {
      clientId: 'liv',
      type: i % 2 ? 'note' : 'next_step',
      text: 'отправила КП и прайс',
      createdAt: at(String(20 + i * 2)),
    }
  }
  for (const id of ['eu1', 'eu2']) {
    data[`clients/${id}`] = {
      name: id,
      country: 'DE',
      assignedTo: 'u1',
      stage: 'negotiation',
      openedDate: '2026-11-01',
    }
    data[`kpi_lead_log/kl_${id}_${MONTH}`] = {
      clientId: id,
      clientName: id,
      month: MONTH,
      categories: ['europe'],
      category: 'europe',
      source: 'journal_steps',
      rulesVersion: KPI_RULES_VERSION,
    }
    for (let i = 0; i < 5; i += 1) {
      data[`client_history/${id}_${i}`] = {
        clientId: id,
        type: i % 2 ? 'note' : 'next_step',
        text: 'отправила КП и прайс',
        createdAt: at(String(20 + i * 2)),
      }
    }
  }
  return data
}

async function rebuild(db) {
  let runId = ''
  let offset = 0
  let last
  for (let i = 0; i < 40; i += 1) {
    last = await rebuildKpiMonth(db, MONTH, { runId, offset, maxClients: 10, uid: 'admin' })
    runId = last.runId
    offset = last.nextOffset
    if (last.status === 'done') break
  }
  return last
}

const europeLogs = (db) =>
  [...db.data.entries()].filter(
    ([k, v]) => k.startsWith('kpi_lead_log/') && (v.categories || []).includes('europe'),
  )

test('manual include writes a current-format admin row with Europe category', async () => {
  const db = createFakeDb(seed({ liviuSteps: 1 }))
  const res = await applyKpiOverride(db, {
    action: 'include',
    clientId: 'liv',
    month: MONTH,
    adminUid: 'admin1',
    adminName: 'Отабек',
  })
  assert.equal(res.ok, true)
  const log = db.data.get(`kpi_lead_log/kl_liv_${MONTH}`)
  assert.equal(log.source, 'admin')
  assert.equal(log.rulesVersion, KPI_RULES_VERSION)
  assert.deepEqual(log.categories, ['europe'])
  assert.equal(log.overrideBy, 'admin1')
  assert.equal(log.overrideByName, 'Отабек')
  assert.ok(log.overrideAt)
  const client = db.data.get('clients/liv')
  assert.equal(client.kpiManualIncluded, true)
  assert.equal(client.kpiManualMonth, MONTH)
  assert.equal(europeLogs(db).length, 3)
})

test('recount keeps a manually included lead and does not touch its row', async () => {
  const db = createFakeDb(seed({ liviuSteps: 1 }))
  await applyKpiOverride(db, { action: 'include', clientId: 'liv', month: MONTH, adminUid: 'a' })
  const before = { ...db.data.get(`kpi_lead_log/kl_liv_${MONTH}`) }
  const done = await rebuild(db)
  assert.equal(done.status, 'done')
  const after = db.data.get(`kpi_lead_log/kl_liv_${MONTH}`)
  assert.ok(after)
  assert.equal(after.source, 'admin')
  assert.equal(after.overrideBy, before.overrideBy)
  assert.equal(after.reason, before.reason)
  assert.equal(europeLogs(db).length, 3)
  const again = await rebuild(db)
  assert.equal(again.status, 'done')
  assert.equal(europeLogs(db).length, 3)
})

test('manual exclude removes the row and recount does not bring the lead back', async () => {
  const db = createFakeDb(seed({ liviuSteps: 5 }))
  await rebuild(db)
  assert.equal(europeLogs(db).length, 3)
  await applyKpiOverride(db, { action: 'exclude', clientId: 'liv', month: MONTH, adminUid: 'a' })
  assert.equal(europeLogs(db).length, 2)
  assert.equal(db.data.get('clients/liv').kpiManualIncluded, false)
  await rebuild(db)
  assert.equal(europeLogs(db).length, 2)
  assert.equal(db.data.has(`kpi_lead_log/kl_liv_${MONTH}`), false)
})

test('closed month answers 409 with a readable message', async () => {
  const db = createFakeDb(seed({ liviuSteps: 1 }))
  db.data.set(`kpi_month_lock/${MONTH}`, { locked: true })
  await assert.rejects(
    applyKpiOverride(db, { action: 'include', clientId: 'liv', month: MONTH, adminUid: 'a' }),
    (err) => err.status === 409 && err.code === 'MONTH_LOCKED' && /закрыт/.test(err.message),
  )
  assert.equal(db.data.has(`kpi_lead_log/kl_liv_${MONTH}`), false)
})

test('override handler module loads under ESM require shim', async () => {
  const { createRequire } = require('node:module')
  const req = createRequire(require('node:path').join(__dirname, '../../api/x.js'))
  const mod = req('../functions/kpiOverride.js')
  assert.equal(typeof mod.applyKpiOverride, 'function')
})
