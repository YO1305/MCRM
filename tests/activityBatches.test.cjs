const test = require('node:test')
const assert = require('node:assert/strict')
const { runActivityAnalysis } = require('../functions/leadActivityAnalyzer.js')

function makeDb(clients) {
  const store = new Map(Object.entries(clients))
  const reads = { n: 0, scans: 0 }
  const snapOf = (id) => ({ id, exists: store.has(id), data: () => store.get(id) })
  const docRef = (name, id) => ({
    id,
    get: async () => {
      reads.n += 1
      return snapOf(id)
    },
    update: async (patch) => {
      Object.assign(store.get(id), patch)
    },
    set: async () => {},
  })
  const query = (name, filters) => ({
    where: (f, op, v) => query(name, [...filters, [f, op, v]]),
    orderBy: () => query(name, filters),
    limit: () => query(name, filters),
    get: async () => {
      if (name !== 'clients') return { docs: [], empty: true }
      reads.scans += 1
      let docs = [...store.entries()]
      for (const [f, op, v] of filters) {
        docs = docs.filter(([, d]) => (op === 'not-in' ? !v.includes(d[f]) : d[f] === v))
      }
      reads.n += docs.length
      return { docs: docs.map(([id]) => snapOf(id)), empty: !docs.length }
    },
  })
  return {
    reads,
    store,
    collection: (name) => ({ ...query(name, []), doc: (id) => docRef(name, id), add: async () => ({}) }),
    doc: (path) => ({ get: async () => ({ exists: false, data: () => ({}) }) }),
    getAll: async (...refs) => {
      reads.n += refs.length
      return refs.map((r) => snapOf(r.id))
    },
  }
}

test('one scan per run: later batches read only their own ids', async () => {
  const clients = {}
  for (let i = 0; i < 45; i += 1) clients[`c${i}`] = { name: `n${i}`, stage: 'contact', assignedTo: 'u' }
  for (let i = 0; i < 30; i += 1) clients[`x${i}`] = { name: `x${i}`, stage: 'rejected' }
  const db = makeDb(clients)
  const runStartedAt = new Date().toISOString()

  let ids
  let calls = 0
  let done = 0
  for (;;) {
    const r = await runActivityAnalysis(db, '', { force: true, runStartedAt, maxClients: 20, candidateIds: ids })
    calls += 1
    done += r.processed
    if (!r.remaining) break
    ids = r.candidateIds
    assert.ok(ids && ids.length === r.remaining)
    assert.ok(calls < 10)
  }
  assert.equal(calls, 3)
  assert.equal(done, 45)
  assert.equal(db.reads.scans, 2)
  assert.ok(db.reads.n < 45 + 45 + 30 + 10, `reads ${db.reads.n}`)
})
