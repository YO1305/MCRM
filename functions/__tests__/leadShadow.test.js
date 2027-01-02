const test = require('node:test')
const assert = require('node:assert')
const { Timestamp } = require('firebase-admin/firestore')
const { createFakeDb } = require('./fakeDb.js')
const A = require('../leadMonthInput.js')
const S = require('../leadShadow.js')

const ts = (iso) => Timestamp.fromDate(new Date(iso))
const NOW = () => new Date('2027-01-05T08:00:00Z')
const run = (db, o = {}) => S.runLeadMonth(db, { month: '2026-12', uid: 'head1', now: NOW, ...o })
const monthDoc = (db, id, m = '2026-12') => db.data.get(`lead_month/${id}_${m}`)

const start = (monthsCounted, inKpiMonth, contractCounted = false) => ({
  clientId: '',
  start: { month: '2026-11', monthsCounted, inKpiMonth, contractCounted },
  before: {},
  after: {},
})

let hid = 0
function hist(clientId, iso, type, text, extra = {}) {
  hid += 1
  return [`client_history/h${String(hid).padStart(4, '0')}`, { clientId, type, text, createdAt: ts(iso), ...extra }]
}

function seed(parts) {
  const out = {}
  for (const part of parts) {
    if (Array.isArray(part)) out[part[0]] = part[1]
    else Object.assign(out, part)
  }
  return out
}
const client = (id, extra = {}) => ({
  [`clients/${id}`]: { name: `Lead ${id}`, stage: 'brief', createdAt: ts('2026-10-05T10:00:00+05:00'), ...extra },
})
const state = (id, s) => ({ [`lead_kpi_state/${id}`]: { ...s, clientId: id } })

test('адаптер: дата записи по Ташкенту, этап и ожидание на конец месяца', () => {
  assert.equal(A.tashkentDate(ts('2027-01-02T20:30:00Z')), '2027-01-03')
  assert.equal(A.tashkentDate(ts('2026-12-31T18:59:00Z')), '2026-12-31')

  const entries = [
    { id: 'a', date: '2026-12-10', createdAtMs: 1, type: 'stage_change', fromStage: 'contact', toStage: 'brief', text: '' },
    { id: 'b', date: '2027-01-04', createdAtMs: 2, type: 'stage_change', fromStage: 'brief', toStage: 'contract', text: '' },
  ]
  assert.equal(A.stageAtMonthEnd(entries, '2026-12-31', 'contract'), 'brief')
  assert.equal(A.stageAtMonthEnd([entries[1]], '2026-12-31', 'contract'), 'brief')
  assert.equal(A.stageAtMonthEnd([], '2026-12-31', 'deal'), 'deal')

  const w = (id, date, text, ms) => ({ id, date, createdAtMs: ms, type: 'wait_status', text })
  assert.equal(A.waitStatusAtMonthEnd([w('1', '2026-12-05', 'На паузе. Пока не трогаем. Сами напишем: 2027-01-10', 1)], '2026-12-31', null), 'На паузе')
  assert.equal(A.waitStatusAtMonthEnd([w('1', '2026-12-05', 'На паузе. Пока не трогаем. Сами напишем: x', 1), w('2', '2026-12-20', 'Пауза снята. Отсчёт работы и KPI с 2026-12-20.', 2)], '2026-12-31', null), null)
  assert.equal(A.waitStatusAtMonthEnd([w('1', '2026-12-05', 'Статус: Ждём оплаты. Сами напишем: 2026-12-10', 1), w('2', '2026-12-08', 'Статус снят', 2)], '2026-12-31', null), null)
  assert.equal(A.waitStatusAtMonthEnd([w('1', '2026-12-05', 'Статус: Ждём оплаты. Сами напишем: 2026-12-10', 1)], '2026-12-31', null), 'Ждём оплаты')
  assert.equal(A.waitStatusAtMonthEnd([w('2', '2027-01-08', 'Пауза снята. Отсчёт работы и KPI с 2027-01-08.', 2)], '2026-12-31', null), 'На паузе')
  assert.equal(A.waitStatusAtMonthEnd([w('2', '2027-01-08', 'На паузе. Пока не трогаем. Сами напишем: x', 2)], '2026-12-31', 'На паузе'), null)
})

test('повторный расчёт не прибавляет месяц второй раз', async () => {
  const db = createFakeDb(
    seed([
      client('L1'),
      state('L1', start(1, true)),
      hist('L1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      hist('L1', '2026-12-12T11:00:00+05:00', 'note', 'отправил образцы клиенту'),
    ]),
  )
  const first = await run(db)
  assert.equal(first.status, 'done')
  assert.equal(monthDoc(db, 'L1').stateAfter.paidMonths, 2)
  assert.equal(monthDoc(db, 'L1').qualified, true)

  const second = await run(db)
  assert.equal(second.status, 'done')
  assert.notEqual(second.runId, first.runId)
  assert.equal(monthDoc(db, 'L1').stateBefore.paidMonths, 1)
  assert.equal(monthDoc(db, 'L1').stateAfter.paidMonths, 2)
  const st = db.data.get('lead_kpi_state/L1')
  assert.equal(st.after['2026-12'].paidMonths, 2)
  assert.equal(st.before['2026-12'].paidMonths, 1)
  assert.equal(st.before['2027-01'].paidMonths, 2)
})

test('пауза в январе не меняет декабрь', async () => {
  const entries = [
    hist('L2', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
    hist('L2', '2026-12-12T11:00:00+05:00', 'note', 'отправил образцы клиенту'),
  ]
  const pause = hist('L2', '2027-01-05T11:00:00+05:00', 'wait_status', 'На паузе. Пока не трогаем. Сами напишем: 2027-02-01')
  const base = { ...client('L2', { waitStatus: 'На паузе' }), ...state('L2', start(1, true)) }
  const withPause = createFakeDb(seed([base, ...entries, pause]))
  const without = createFakeDb(seed([{ ...client('L2'), ...state('L2', start(1, true)) }, ...entries]))
  await run(withPause)
  await run(without)
  const a = monthDoc(withPause, 'L2')
  const b = monthDoc(without, 'L2')
  assert.equal(a.qualified, true)
  assert.equal(a.rule, 'continue')
  assert.equal(a.waitStatus, null)
  assert.deepEqual([a.qualified, a.rule, a.reason, a.stateAfter], [b.qualified, b.rule, b.reason, b.stateAfter])
})

test('пауза в декабре действует на декабрь', async () => {
  const db = createFakeDb(
    seed([
      client('L2b'),
      state('L2b', start(0, false)),
      hist('L2b', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      hist('L2b', '2026-12-12T11:00:00+05:00', 'note', 'отправил образцы клиенту'),
      hist('L2b', '2026-12-20T11:00:00+05:00', 'wait_status', 'На паузе. Пока не трогаем. Сами напишем: 2027-02-01'),
    ]),
  )
  await run(db)
  assert.equal(monthDoc(db, 'L2b').rule, 'pause')
  assert.equal(monthDoc(db, 'L2b').qualified, false)
})

test('запись от 3 января с текстом «28.12 …» попадает в декабрь', async () => {
  const seedOf = () =>
    seed([
      client('L3'),
      state('L3', start(0, false)),
      hist('L3', '2026-12-03T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      hist('L3', '2027-01-03T10:00:00+05:00', 'note', '28.12 отправил образцы клиенту'),
    ])
  const db = createFakeDb(seedOf())
  await run(db)
  const d = monthDoc(db, 'L3')
  assert.ok(d.events.some((e) => e.date === '2026-12-28' && e.kind === 'samples'), JSON.stringify(d.events))
  assert.equal(d.qualified, true)
  assert.equal(d.rule, 'criteria')

  // месяц уже закрыт на 31.12: поздняя запись не учитывается
  const closed = createFakeDb(seedOf())
  await run(closed, { asOf: '2026-12-31' })
  assert.equal(monthDoc(closed, 'L3').qualified, false)
})

function bigSeed() {
  const parts = []
  for (let i = 0; i < 8; i += 1) {
    const id = `B${i}`
    parts.push(client(id), state(id, start(i % 3, i % 2 === 0)))
    for (let d = 1; d <= 5; d += 1) {
      parts.push(hist(id, `2026-12-${String(d * 3).padStart(2, '0')}T11:00:00+05:00`, 'note', d % 2 ? 'отправил прайс клиенту' : 'отправил образцы клиенту'))
    }
  }
  return seed(parts)
}

test('обрыв на лимите чтений продолжается с того же места', async () => {
  const limited = createFakeDb(bigSeed())
  const whole = createFakeDb(bigSeed())
  await run(whole, { maxReads: 100000 })

  const limit = 30
  let res
  let guard = 0
  const slices = []
  do {
    res = await run(limited, { maxReads: limit })
    slices.push(res.reads)
    guard += 1
  } while (res.status === 'partial' && guard < 50)

  assert.equal(res.status, 'done')
  assert.ok(slices.length > 1, 'должно быть несколько срезов')
  assert.ok(slices.every((r) => r <= limit + 12), `срезы: ${slices}`)
  assert.equal(new Set(slices.map(() => res.runId)).size, 1)
  assert.equal(res.counters.entries, 40, 'каждая запись разобрана один раз')
  assert.equal([...limited.data.keys()].filter((k) => k.startsWith('lead_events/')).length, 40)
  for (let i = 0; i < 8; i += 1) {
    const a = monthDoc(limited, `B${i}`)
    const b = monthDoc(whole, `B${i}`)
    assert.ok(a && b)
    assert.deepEqual([a.qualified, a.rule, a.reason, a.stateAfter], [b.qualified, b.rule, b.reason, b.stateAfter])
  }
})

test('ошибка не записывается как успех, следующий запуск продолжает', async () => {
  const db = createFakeDb(bigSeed(), { quotaAfter: 20 })
  let caught
  try {
    await run(db, { maxReads: 100000 })
  } catch (err) {
    caught = err
  }
  assert.ok(caught, 'ошибка должна вернуться наружу')
  assert.equal(caught.quota, true)
  const job = db.data.get(`job_runs/${caught.runId}`)
  assert.equal(job.status, 'interrupted')
  assert.match(job.error, /RESOURCE_EXHAUSTED/)
  assert.equal(db.data.has('job_runs/last_success'), false)

  db.stats.quotaAfter = Infinity
  const res = await run(db, { maxReads: 100000 })
  assert.equal(res.runId, caught.runId)
  assert.equal(res.status, 'done')
  assert.equal(db.data.get(`job_runs/${caught.runId}`).status, 'done')
  assert.ok(db.data.has('job_runs/last_success'))
  assert.equal([...db.data.keys()].filter((k) => k.startsWith('lead_month/')).length, 8)
})

test('другая ошибка тоже остаётся ошибкой', async () => {
  const db = createFakeDb(bigSeed())
  const orig = db.collection
  db.collection = (name) => {
    if (name === 'lead_events') throw new Error('boom')
    return orig(name)
  }
  await assert.rejects(() => run(db), /boom/)
  const jobs = [...db.data.entries()].filter(([k, v]) => k.startsWith('job_runs/lm-') && v.kind === 'lead-month')
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0][1].status, 'error')
  assert.equal(db.data.has('job_runs/last_success'), false)
})

test('без стартовых счётчиков декабрь не считается', async () => {
  const db = createFakeDb(seed([client('N1'), hist('N1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту')]))
  await assert.rejects(() => run(db), (err) => err.code === 'NO_START_COUNTERS' && err.status === 400)
  assert.equal([...db.data.keys()].some((k) => k.startsWith('lead_month/')), false)
})

test('старый лид без счётчика пропускается и попадает в список, новый считается', async () => {
  const db = createFakeDb(
    seed([
      client('K1'),
      state('K1', start(0, false)),
      hist('K1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      client('OLD'),
      hist('OLD', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      client('NEW', { createdAt: ts('2026-12-08T10:00:00+05:00') }),
      hist('NEW', '2026-12-09T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
    ]),
  )
  const res = await run(db)
  assert.equal(res.needsStartCount, 1)
  assert.deepEqual(res.needsStartIds, ['OLD'])
  assert.ok(monthDoc(db, 'NEW'))
  assert.equal(monthDoc(db, 'OLD'), undefined)
})

test('расчёт пишет только в новые коллекции и не трогает clients', async () => {
  const seedData = bigSeed()
  const db = createFakeDb(seedData)
  const before = JSON.stringify([...db.data.entries()].filter(([k]) => k.startsWith('clients/') || k.startsWith('client_history/')))
  await run(db, { maxReads: 100000 })
  const allowed = new Set(['lead_events', 'lead_month', 'lead_kpi_state', 'job_runs', 'clients', 'client_history'])
  for (const key of db.data.keys()) assert.ok(allowed.has(key.split('/')[0]), key)
  const after = JSON.stringify([...db.data.entries()].filter(([k]) => k.startsWith('clients/') || k.startsWith('client_history/')))
  assert.equal(after, before)
  for (const [k, v] of db.data.entries()) {
    if (k.startsWith('clients/')) assert.ok(!Object.keys(v).some((f) => f.startsWith('kpi')), k)
  }
})

test('стартовые счётчики: проверка значений и запись', async () => {
  const db = createFakeDb({})
  await assert.rejects(() => S.saveStartCounters(db, { items: [{ clientId: 'a', monthsCounted: 4 }] }), /от 0 до 3/)
  await assert.rejects(() => S.saveStartCounters(db, { items: [] }), /Нет лидов/)
  await S.saveStartCounters(db, { uid: 'h', items: [{ clientId: 'a', monthsCounted: 2, inKpiMonth: true, contractCounted: false }] })
  const d = db.data.get('lead_kpi_state/a')
  assert.equal(d.start.monthsCounted, 2)
  assert.equal(d.start.month, '2026-11')
  assert.equal(d.start.by, 'h')
})

test('красная полоса: только после включения ночного запуска', async () => {
  const seedUsers = {
    'users/u1': { role: 'admin', name: 'A' },
    'users/u2': { role: 'head', position: 'head' },
    'users/u3': { role: 'employee', position: 'leads_manager_1' },
    'users/u4': { role: 'admin', isActive: false },
    'job_runs/last_success': { finishedAt: '2027-01-03T00:00:00.000Z', month: '2026-12' },
  }
  const off = createFakeDb(seedUsers)
  const h0 = await S.leadJobHealth(off, { now: NOW })
  assert.equal(h0.nightlyEnabled, false)
  assert.equal(h0.stale, false)
  assert.equal((await S.notifyStaleLeadJob(off, h0, { now: NOW })).notified, 0)

  const db = createFakeDb({ ...seedUsers, 'job_runs/nightly_config': { enabled: true } })
  const h = await S.leadJobHealth(db, { now: NOW })
  assert.equal(h.stale, true)
  const n1 = await S.notifyStaleLeadJob(db, h, { now: NOW })
  const n2 = await S.notifyStaleLeadJob(db, h, { now: NOW })
  assert.equal(n1.notified, 2)
  assert.equal(n2.notified, 0)

  db.data.set('job_runs/last_success', { finishedAt: '2027-01-05T02:00:00.000Z' })
  assert.equal((await S.leadJobHealth(db, { now: NOW })).stale, false)
  const empty = createFakeDb({})
  assert.equal((await S.leadJobHealth(empty, { now: NOW })).everSucceeded, false)
})
