const test = require('node:test')
const assert = require('node:assert')
const { Timestamp, FieldPath } = require('firebase-admin/firestore')
const { rebuildKpiMonth, quotaErrorMessage } = require('../kpiQualifier.js')

function createFakeDb(seed, options = {}) {
  const data = new Map()
  const stats = { reads: 0, fullScans: 0, quotaAfter: options.quotaAfter ?? Infinity }
  for (const [path, value] of Object.entries(seed)) data.set(path, { ...value })

  const resolve = (value, prev) => {
    if (value && typeof value === 'object' && !(value instanceof Timestamp) && !(value instanceof Date)) {
      const name = value.constructor?.name || ''
      if (/Increment/i.test(name)) return (Number(prev) || 0) + Number(value.operand ?? value.value ?? 0)
      if (/ServerTimestamp/i.test(name)) return Timestamp.now()
      if (Array.isArray(value)) return value
      if (value.constructor === Object) {
        const out = {}
        for (const [k, v] of Object.entries(value)) out[k] = resolve(v, prev?.[k])
        return out
      }
    }
    return value
  }
  const read = (n) => {
    stats.reads += n
    if (stats.reads > stats.quotaAfter) {
      throw new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.')
    }
  }
  const idOf = (path) => path.split('/').pop()
  const docSnap = (path) => {
    const exists = data.has(path)
    return {
      id: idOf(path),
      exists,
      ref: docRef(path),
      data: () => (exists ? { ...data.get(path) } : undefined),
    }
  }
  const docRef = (path) => ({
    id: idOf(path),
    path,
    async get() {
      read(1)
      return docSnap(path)
    },
    async set(value, opts) {
      const prev = data.get(path) || {}
      const base = opts?.merge ? { ...prev } : {}
      for (const [k, v] of Object.entries(value)) base[k] = resolve(v, prev[k])
      data.set(path, base)
    },
    async update(value) {
      const prev = data.get(path) || {}
      const base = { ...prev }
      for (const [k, v] of Object.entries(value)) base[k] = resolve(v, prev[k])
      data.set(path, base)
    },
    async delete() {
      data.delete(path)
    },
    collection: (name) => collectionRef(`${path}/${name}`),
  })
  const msOf = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : v)
  const collectionRef = (name, state = {}) => {
    const q = {
      filters: state.filters || [],
      order: state.order || null,
      limitN: state.limitN ?? null,
      after: state.after ?? null,
      fields: state.fields || null,
    }
    const derive = (patch) => collectionRef(name, { ...q, ...patch })
    return {
      doc: (id) => docRef(`${name}/${id}`),
      where: (field, op, value) => derive({ filters: [...q.filters, { field, op, value }] }),
      orderBy: (field) => derive({ order: field }),
      select: (...fields) => derive({ fields }),
      limit: (n) => derive({ limitN: n }),
      startAfter: (cursor) => derive({ after: cursor }),
      async get() {
        const prefix = `${name}/`
        let rows = [...data.keys()]
          .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
          .map((p) => docSnap(p))
        if (!q.filters.length && q.limitN == null) stats.fullScans += 1
        for (const f of q.filters) {
          rows = rows.filter((r) => {
            const v = msOf(r.data()[f.field])
            const t = msOf(f.value)
            if (f.op === '==') return v === t
            if (f.op === '>=') return v >= t
            if (f.op === '<') return v < t
            return true
          })
        }
        const byId = q.order instanceof FieldPath || q.order == null
        rows.sort((a, b) => {
          if (byId) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
          return msOf(a.data()[q.order]) - msOf(b.data()[q.order]) || (a.id < b.id ? -1 : 1)
        })
        if (q.after != null) {
          const afterId = typeof q.after === 'string' ? q.after : q.after.id
          const idx = rows.findIndex((r) => r.id === afterId)
          rows = rows.slice(idx + 1)
        }
        if (q.limitN != null) rows = rows.slice(0, q.limitN)
        read(Math.max(1, rows.length))
        return { size: rows.length, docs: rows, empty: rows.length === 0 }
      },
    }
  }
  return {
    data,
    stats,
    collection: (name) => collectionRef(name),
    async getAll(...refs) {
      read(refs.length)
      return refs.map((r) => docSnap(r.path))
    },
  }
}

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
