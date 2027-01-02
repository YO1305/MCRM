const { Timestamp, FieldPath } = require('firebase-admin/firestore')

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
    async create(value) {
      if (data.has(path)) throw new Error('6 ALREADY_EXISTS: already exists')
      data.set(path, { ...value })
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
    batch() {
      const ops = []
      return {
        set: (ref, value, opts) => ops.push(() => ref.set(value, opts)),
        update: (ref, value) => ops.push(() => ref.update(value)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op()
        },
      }
    },
    collection: (name) => collectionRef(name),
    async getAll(...refs) {
      read(refs.length)
      return refs.map((r) => docSnap(r.path))
    },
  }
}

module.exports = { createFakeDb }
