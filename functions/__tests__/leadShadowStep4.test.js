const test = require('node:test')
const assert = require('node:assert')
const { Timestamp } = require('firebase-admin/firestore')
const { createFakeDb } = require('./fakeDb.js')
const S = require('../leadShadow.js')

const ts = (iso) => Timestamp.fromDate(new Date(iso))
const NOW = () => new Date('2027-01-05T08:00:00Z')
const run = (db, o = {}) => S.runLeadMonth(db, { month: '2026-12', uid: 'head1', now: NOW, ...o })
const monthDoc = (db, id, m = '2026-12') => db.data.get(`lead_month/${id}_${m}`)
const start = (monthsCounted, inKpiMonth, contractCounted = false) => ({
  start: { month: '2026-11', monthsCounted, inKpiMonth, contractCounted },
  before: {},
  after: {},
})

let hid = 0
const hist = (clientId, iso, type, text) => {
  hid += 1
  return [`client_history/v${String(hid).padStart(4, '0')}`, { clientId, type, text, createdAt: ts(iso) }]
}
const seed = (parts) => {
  const out = {}
  for (const part of parts) {
    if (Array.isArray(part)) out[part[0]] = part[1]
    else Object.assign(out, part)
  }
  return out
}
const client = (id, extra = {}) => ({
  [`clients/${id}`]: { name: `Lead ${id}`, stage: 'brief', createdAt: ts('2026-10-05T10:00:00+05:00'), assignedTo: 'u1', assignedToName: 'Manager One', products: ['fabric'], ...extra },
})
const state = (id, s) => ({ [`lead_kpi_state/${id}`]: { clientId: id, ...s } })
const lead = (id, s = start(0, false), extra = {}) => ({ ...client(id, extra), ...state(id, s) })

test('приезд, записанный 28.11 с датой 2026-12-05, попадает в декабрь', async () => {
  const db = createFakeDb(seed([lead('V1'), hist('V1', '2026-11-28T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-05 · с образцами')]))
  await run(db)
  const d = monthDoc(db, 'V1')
  assert.ok(d.events.some((e) => e.kind === 'client_visit' && e.date === '2026-12-05'), JSON.stringify(d.events))
  assert.equal(d.qualified, true)
})

test('отмена приезда и перенос учитываются', async () => {
  const db = createFakeDb(
    seed([
      lead('C1'),
      hist('C1', '2026-11-20T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-05'),
      hist('C1', '2026-11-30T11:00:00+05:00', 'visit', 'Приезд клиента отменён'),
      lead('C2'),
      hist('C2', '2026-11-20T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-05'),
      hist('C2', '2026-11-30T11:00:00+05:00', 'visit', 'Приезд клиента отменён'),
      hist('C2', '2026-12-02T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-10'),
    ]),
  )
  await run(db)
  assert.equal(monthDoc(db, 'C1').qualified, false)
  assert.equal(monthDoc(db, 'C1').events.some((e) => e.kind === 'client_visit'), false)
  const c2 = monthDoc(db, 'C2')
  assert.equal(c2.qualified, true)
  assert.deepEqual(c2.events.filter((e) => e.kind === 'client_visit').map((e) => e.date), ['2026-12-10'])
})

test('приезд, записанный раньше чем за 90 дней, не берётся', async () => {
  const db = createFakeDb(seed([lead('OLDV'), hist('OLDV', '2026-08-20T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-05')]))
  await run(db)
  assert.equal(monthDoc(db, 'OLDV').qualified, false)
})

test('нет составного индекса: приезды читаются запасным путём', async () => {
  const parts = [lead('V9'), hist('V9', '2026-11-28T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-05'), hist('V9', '2026-08-20T11:00:00+05:00', 'visit', 'Приезд клиента: 2026-12-06')]
  const db = createFakeDb(seed(parts))
  const orig = db.collection.bind(db)
  db.collection = (name) => {
    const c = orig(name)
    if (name !== 'client_history') return c
    return {
      ...c,
      where(f, op, v) {
        const q = c.where(f, op, v)
        if (f !== 'type') return q
        return { ...q, where: () => { throw new Error('9 FAILED_PRECONDITION: The query requires an index') } }
      },
    }
  }
  await run(db)
  const d = monthDoc(db, 'V9')
  assert.equal(d.qualified, true)
  assert.deepEqual(d.events.filter((e) => e.kind === 'client_visit').map((e) => e.date), ['2026-12-05'])
})

test('менеджер и категория сохраняются; после конца месяца менеджер помечается как неточный', async () => {
  const parts = [
    lead('M1', start(0, false), { assignedTo: 'u1', assignedToName: 'Manager One', products: ['fabric'], country: 'UZ' }),
    lead('M2', start(0, false), { assignedTo: 'u2', assignedToName: 'Manager Two', products: [], country: 'DE' }),
    lead('M3', start(0, false), { products: [], country: 'UZ' }),
    hist('M1', '2026-12-05T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
  ]
  const late = createFakeDb(seed(parts))
  await run(late)
  const a = monthDoc(late, 'M1')
  assert.equal(a.manager.name, 'Manager One')
  assert.equal(a.manager.exact, false)
  assert.match(a.manager.note, /восстановить нельзя/)
  assert.equal(a.category, 'fabric')
  assert.equal(monthDoc(late, 'M2').category, 'europe')
  assert.equal(monthDoc(late, 'M3').category, 'unset')
  assert.equal(monthDoc(late, 'M1').clientName, 'Lead M1')

  const during = createFakeDb(seed(parts))
  await run(during, { now: () => new Date('2026-12-20T08:00:00Z') })
  assert.equal(monthDoc(during, 'M1').manager.exact, true)
  assert.equal(monthDoc(during, 'M1').manager.note, null)
})

test('защита от двойного запуска, зависшая блокировка снимается через 5 минут', async () => {
  const parts = [lead('D1'), hist('D1', '2026-12-05T11:00:00+05:00', 'note', 'отправил прайс клиенту')]
  const fresh = createFakeDb(seed([...parts, ['job_runs/lock_2026-12', { heartbeatMs: NOW().getTime() - 60 * 1000 }]]))
  await assert.rejects(() => run(fresh), (e) => e.code === 'ALREADY_RUNNING' && e.status === 409)
  assert.equal(fresh.data.has('lead_month/D1_2026-12'), false)

  const stale = createFakeDb(seed([...parts, ['job_runs/lock_2026-12', { heartbeatMs: NOW().getTime() - 6 * 60 * 1000 }]]))
  assert.equal((await run(stale)).status, 'done')
  assert.equal(stale.data.has('job_runs/lock_2026-12'), false)

  const db = createFakeDb(seed(parts))
  const results = await Promise.allSettled([run(db), run(db)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'ALREADY_RUNNING')
  assert.equal(db.data.has('job_runs/lock_2026-12'), false)
  assert.equal((await run(db)).status, 'done')
})

test('пересчёт месяца помечает следующие рассчитанные месяцы «нужен пересчёт»', async () => {
  const db = createFakeDb(
    seed([
      lead('R1', start(1, true)),
      hist('R1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      hist('R1', '2026-12-12T11:00:00+05:00', 'note', 'отправил образцы клиенту'),
      hist('R1', '2027-01-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
    ]),
  )
  await run(db)
  await S.runLeadMonth(db, { month: '2027-01', uid: 'h', now: () => new Date('2027-02-05T08:00:00Z') })
  assert.ok(monthDoc(db, 'R1', '2027-01'))
  assert.equal(monthDoc(db, 'R1', '2027-01').needsRecalc, undefined)

  // тот же результат: ничего не помечается
  await run(db)
  assert.equal(monthDoc(db, 'R1', '2027-01').needsRecalc, undefined)

  // в декабре пропали рабочие записи: состояние после декабря изменилось
  for (const k of [...db.data.keys()]) if (k.startsWith('lead_events/')) db.data.delete(k)
  await run(db)
  assert.equal(monthDoc(db, 'R1').qualified, false)
  assert.equal(monthDoc(db, 'R1', '2027-01').needsRecalc, true)

  // пересчёт января снимает пометку
  await S.runLeadMonth(db, { month: '2027-01', uid: 'h', now: () => new Date('2027-02-05T08:00:00Z') })
  assert.equal(monthDoc(db, 'R1', '2027-01').needsRecalc, undefined)
})

test('закрытый месяц не пересчитывается и не помечается', async () => {
  const db = createFakeDb(seed([lead('X1', start(1, true)), hist('X1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'), ['job_runs/closed_2026-12', { closed: true }]]))
  await assert.rejects(() => run(db), (e) => e.code === 'MONTH_CLOSED' && e.status === 409)
  assert.equal(db.data.has('lead_month/X1_2026-12'), false)
  await assert.rejects(
    () => S.saveManualDecision(db, { clientId: 'X1', month: '2026-12', decision: 'include', reason: 'проверка', uid: 'h', now: NOW }),
    (e) => e.code === 'MONTH_CLOSED',
  )
})

test('ручное решение хранится отдельно, пересчёт его не стирает, следующий месяц пересчитывается', async () => {
  const db = createFakeDb(
    seed([
      lead('H1', start(0, false)),
      hist('H1', '2026-12-10T11:00:00+05:00', 'note', 'написал клиенту'),
      hist('H1', '2027-01-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      hist('H1', '2027-01-12T11:00:00+05:00', 'note', 'отправил образцы клиенту'),
    ]),
  )
  await assert.rejects(() => S.saveManualDecision(db, { clientId: 'H1', month: '2026-12', decision: 'include', reason: 'ok ok', uid: 'h', now: NOW }), (e) => e.code === 'NOT_CALCULATED')
  await run(db)
  await S.runLeadMonth(db, { month: '2027-01', uid: 'h', now: () => new Date('2027-02-05T08:00:00Z') })
  assert.equal(monthDoc(db, 'H1').qualified, false)
  assert.equal(monthDoc(db, 'H1', '2027-01').stateBefore.paidMonths, 0)

  await assert.rejects(() => S.saveManualDecision(db, { clientId: 'H1', month: '2026-12', decision: 'include', reason: ' ', uid: 'h', now: NOW }), (e) => e.code === 'REASON_REQUIRED')
  const res = await S.saveManualDecision(db, { clientId: 'H1', month: '2026-12', decision: 'include', reason: 'Клиент был на связи по телефону', uid: 'head1', userName: 'Начальник', now: NOW })
  assert.equal(res.row.qualified, true)
  assert.equal(res.row.rule, 'manual')
  assert.equal(res.recomputedMonths, 2)

  const manual = db.data.get('lead_manual/H1_2026-12')
  assert.equal(manual.by, 'head1')
  assert.equal(manual.reason, 'Клиент был на связи по телефону')
  assert.ok(manual.at)
  assert.equal(manual.log.length, 1)

  // состояние следующего месяца пересчитано: декабрь засчитан, значит в январе он второй
  assert.equal(monthDoc(db, 'H1', '2027-01').stateBefore.paidMonths, 1)
  assert.equal(monthDoc(db, 'H1', '2027-01').qualified, true)

  // общий пересчёт декабря ручное решение не стирает
  await run(db)
  assert.equal(monthDoc(db, 'H1').qualified, true)
  assert.equal(monthDoc(db, 'H1').manual.by, 'head1')

  // «Убрать»: второе решение, журнал растёт
  const out = await S.saveManualDecision(db, { clientId: 'H1', month: '2026-12', decision: 'exclude', reason: 'Ошибочная запись', uid: 'head1', now: NOW })
  assert.equal(out.row.qualified, false)
  assert.equal(db.data.get('lead_manual/H1_2026-12').log.length, 2)
  assert.equal(monthDoc(db, 'H1', '2027-01').stateBefore.paidMonths, 0)
})

test('ручные решения и расчёт меняют только новые коллекции', async () => {
  const db = createFakeDb(seed([lead('W1'), hist('W1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту')]))
  const before = JSON.stringify([...db.data.entries()].filter(([k]) => k.startsWith('clients/') || k.startsWith('client_history/')))
  await run(db)
  await S.saveManualDecision(db, { clientId: 'W1', month: '2026-12', decision: 'confirm_cycle', reason: 'Подтверждаю цикл', uid: 'h', now: NOW })
  assert.equal(db.data.get('lead_manual/W1_2026-12').kind, 'confirm_cycle')
  const allowed = new Set(['lead_events', 'lead_month', 'lead_kpi_state', 'lead_manual', 'job_runs', 'clients', 'client_history'])
  for (const key of db.data.keys()) assert.ok(allowed.has(key.split('/')[0]), key)
  const after = JSON.stringify([...db.data.entries()].filter(([k]) => k.startsWith('clients/') || k.startsWith('client_history/')))
  assert.equal(after, before)
})

test('стартовые счётчики: закрытые после 30.11 видны, предупреждение при рассчитанном месяце', async () => {
  const db = createFakeDb(
    seed([
      client('S1'),
      client('S2', { stage: 'rejected', updatedAt: ts('2026-12-10T10:00:00+05:00') }),
      client('S3', { stage: 'rejected', updatedAt: ts('2026-11-15T10:00:00+05:00') }),
      client('S4', { createdAt: ts('2026-12-08T10:00:00+05:00') }),
    ]),
  )
  const page = await S.listStartCandidates(db, { now: NOW })
  const ids = page.leads.map((l) => l.id)
  assert.deepEqual(ids, ['S1', 'S2'])
  assert.equal(page.leads.find((l) => l.id === 'S2').closed, true)
  assert.deepEqual(page.calculatedMonths, [])

  await S.saveStartCounters(db, { items: [{ clientId: 'S1', monthsCounted: 1, inKpiMonth: true }], uid: 'h', now: NOW })
  await run(db)
  db.data.set('lead_month/S1_2026-12', { ...monthDoc(db, 'S1') || { clientId: 'S1', month: '2026-12' } })

  const again = await S.listStartCandidates(db, { now: NOW })
  assert.deepEqual(again.calculatedMonths, ['2026-12'])
  await assert.rejects(
    () => S.saveStartCounters(db, { items: [{ clientId: 'S1', monthsCounted: 2 }], uid: 'h', now: NOW }),
    (e) => e.code === 'MONTH_CALCULATED' && e.status === 409,
  )
  const ok = await S.saveStartCounters(db, { items: [{ clientId: 'S1', monthsCounted: 2 }], uid: 'h', now: NOW, confirmRecalc: true })
  assert.equal(ok.flaggedForRecalc, 1)
  assert.equal(monthDoc(db, 'S1').needsRecalc, true)
})

test('экран: «Расчёт не выполнен», лиды без счётчика отдельным списком, статусы и итоги без сумм', async () => {
  const db = createFakeDb(
    seed([
      lead('E1', start(1, true)),
      hist('E1', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
      hist('E1', '2026-12-25T11:00:00+05:00', 'note', 'отправил образцы клиенту'),
      client('E2'),
      hist('E2', '2026-12-10T11:00:00+05:00', 'note', 'написал клиенту'),
      lead('E3', start(0, false), { stage: 'rejected' }),
      hist('E3', '2026-12-10T11:00:00+05:00', 'note', 'отправил прайс клиенту'),
    ]),
  )
  const before = await S.reviewMeta(db, { month: '2026-12' })
  assert.equal(before.calculated, false)
  assert.equal(before.counters, null)

  await run(db)
  const meta = await S.reviewMeta(db, { month: '2026-12' })
  assert.equal(meta.calculated, true)
  assert.equal(meta.needsStartCount, 1)
  assert.deepEqual(meta.needsStart.map((l) => [l.clientId, l.name, l.manager]), [['E2', 'Lead E2', 'Manager One']])

  const page = await S.reviewPage(db, { month: '2026-12' })
  const by = Object.fromEntries(page.rows.map((r) => [r.clientId, r]))
  assert.equal(by.E1.qualified, true)
  assert.equal(by.E1.status, 'Активный')
  assert.equal(by.E3.status, 'Закрыт')
  assert.equal(by.E2, undefined)
  assert.ok(S.UNIFIED_STATUSES.includes(by.E1.status))
  const text = JSON.stringify(page)
  assert.equal(/salary|payroll|kpiFund|оклад/i.test(text), false)

  assert.equal(S.unifiedStatus({ month: '2026-12', asOf: '2026-12-31', waitStatus: 'На паузе', events: [] }), 'На паузе')
  assert.equal(S.unifiedStatus({ month: '2026-12', asOf: '2026-12-31', waitStatus: 'Ждём оплаты', events: [] }), 'Ждём клиента')
  assert.equal(S.unifiedStatus({ month: '2026-12', asOf: '2026-12-31', events: [{ date: '2026-12-01' }] }), 'Пассивный')
  assert.equal(S.unifiedStatus({ month: '2026-12', asOf: '2026-12-31', events: [{ date: '2026-12-20' }] }), 'Активный')
})

test('договор, подписанный до декабря, найден в старой истории, сохранён и повторно не читается', async () => {
  const db = createFakeDb(
    seed([
      lead('P1'),
      hist('P1', '2026-10-05T11:00:00+05:00', 'note', 'Контракт подписан'),
      hist('P1', '2026-12-03T11:00:00+05:00', 'note', 'Отправил прайс'),
      hist('P1', '2026-12-08T11:00:00+05:00', 'note', 'Клиент ответил, уточнил размеры'),
      lead('P2'),
      hist('P2', '2026-10-05T11:00:00+05:00', 'stage_change', 'Расчёт → Договор'),
      hist('P2', '2026-12-03T11:00:00+05:00', 'note', 'Отправил прайс'),
      hist('P2', '2026-12-08T11:00:00+05:00', 'note', 'Клиент ответил, уточнил размеры'),
    ]),
  )
  await run(db)
  const p1 = monthDoc(db, 'P1')
  assert.equal(p1.qualified, false)
  assert.equal(p1.reason, 'Договор подписан 05.10.2026, платим только за месяц подписания')
  assert.equal(db.data.get('lead_kpi_state/P1').priorContract.date, '2026-10-05')
  assert.equal(monthDoc(db, 'P2').qualified, true, 'этап «Договор» сам по себе не означает подписание')
  assert.equal(db.data.get('lead_kpi_state/P2').priorContract.date, null)
})

test('лид, созданный в декабре, старую историю не читает; закрытый лид тоже', async () => {
  const db = createFakeDb(
    seed([
      client('N1', { createdAt: ts('2026-12-02T10:00:00+05:00') }),
      state('N1', { before: {}, after: {} }),
      hist('N1', '2026-12-03T11:00:00+05:00', 'note', 'Отправил прайс'),
    ]),
  )
  db.data.set('lead_kpi_state/N1', { clientId: 'N1', before: { '2026-12': { cycle: 1, paidMonths: 0, countedPrev: false, waitUsed: false, contractCounted: false, gapAfterLimit: false } }, after: {} })
  await run(db)
  assert.equal(db.data.get('lead_kpi_state/N1').priorContract, undefined)
})

test('дополнительные чтения поиска договора входят в счёт и в лимит среза', async () => {
  const parts = []
  for (let i = 0; i < 6; i++) {
    const id = `L${i}`
    parts.push(lead(id), hist(id, '2026-10-05T11:00:00+05:00', 'note', 'Отправил прайс'), hist(id, '2026-12-03T11:00:00+05:00', 'note', 'Отправил прайс'))
  }
  const db = createFakeDb(seed(parts))
  const a = await run(db, { maxReads: 60 })
  const b = await run(db, { maxReads: 5000 })
  assert.equal(b.complete, true)
  assert.ok(b.readsTotal >= b.reads)
  for (let i = 0; i < 6; i++) assert.ok(monthDoc(db, `L${i}`))
  assert.ok(a.reads <= 60 + 20, `срез не должен сильно превышать лимит: ${a.reads}`)
})

test('«Выбыли с прошлого месяца»: для декабря прошлый месяц берётся из стартового счётчика', async () => {
  const db = createFakeDb(
    seed([
      lead('D1', start(1, true)),
      lead('D2', start(1, false)),
      hist('D1', '2026-12-03T11:00:00+05:00', 'note', 'Написал клиенту'),
      hist('D2', '2026-12-03T11:00:00+05:00', 'note', 'Написал клиенту'),
    ]),
  )
  await run(db)
  const page = await S.reviewPage(db, { month: '2026-12' })
  const byId = Object.fromEntries(page.rows.map((r) => [r.clientId, r]))
  assert.equal(byId.D1.prevQualified, true)
  assert.equal(byId.D1.qualified, false)
  assert.equal(byId.D2.prevQualified, false)
})
