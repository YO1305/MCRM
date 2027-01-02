import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { decideLeadMonth, classifyText, initialState, extractEvents } = require('../leadRules.cjs')

const M = '2026-12'
const e = (d, type, text, x = {}) => ({ id: `${d}-${type}-${text}`, date: d.length > 2 ? d : `2026-12-${d}`, type, text, ...x })
const st = (paidMonths, countedPrev, x = {}) => ({ ...initialState(), paidMonths, countedPrev, ...x })
const run = (o) => decideLeadMonth({ month: M, stage: 'brief', waitStatus: null, history: [], ...o })

// Распознавание текста (п. 2)
test('«контракт был подписан» и «договор подписан» = contract_signed', () => {
  assert.equal(classifyText('Контракт был подписан'), 'contract_signed')
  assert.equal(classifyText('Договор подписан'), 'contract_signed')
})
test('«подписанный нашей стороной договор» и «наша сторона подписала контракт» = contract_work', () => {
  assert.equal(classifyText('Получили подписанный нашей стороной договор'), 'contract_work')
  assert.equal(classifyText('Наша сторона подписала контракт'), 'contract_work')
})
test('протокол разногласий, согласование по оплате, направлен в головной офис = contract_work (сильное)', () => {
  for (const t of ['Направили протокол разногласий', 'Идёт согласование по условиям оплаты', 'Документ направлен на согласование в головной офис']) {
    const ev = extractEvents({ id: 'x', date: '2026-12-05', type: 'note', text: t })
    assert.equal(ev[0].kind, 'contract_work', t)
    assert.equal(ev[0].strength, 'strong', t)
  }
})
test('«Договорились отправить плед» не contract_work', () => {
  assert.notEqual(classifyText('Договорились отправить плед'), 'contract_work')
})
test('«направил видео с образцами» не samples', () => {
  assert.notEqual(classifyText('Менеджер направил видео с образцами'), 'samples')
})
test('«цены и коммерческое предложение направлю по получении информации» не price_sent', () => {
  const k = classifyText('Цены и коммерческое предложение направлю по получении информации')
  assert.notEqual(k, 'price_sent')
  assert.equal(k, 'plan')
})

// catalog_sent (п. 3)
test('отправка каталога или дизайнов = catalog_sent, сила half', () => {
  for (const t of ['Отправил каталог тканей', 'Направила дизайны клиенту', 'Каталог отправлен на почту']) {
    const ev = extractEvents({ id: 'x', date: '2026-12-05', type: 'note', text: t })
    assert.equal(ev[0].kind, 'catalog_sent', t)
    assert.equal(ev[0].strength, 'half', t)
  }
})
test('просьба, обещание и план про каталог не catalog_sent', () => {
  for (const t of ['Клиент просит прислать каталог', 'Обещал отправить каталог завтра', 'Отправлю каталог на следующей неделе', 'Отправить каталог', 'Не отправил каталог']) {
    assert.notEqual(classifyText(t), 'catalog_sent', t)
  }
})
test('каталог вместе с ценами или КП в одной записи = price_sent', () => {
  assert.equal(classifyText('Отправил каталог и цены'), 'price_sent')
  assert.equal(classifyText('Направил каталог и коммерческое предложение'), 'price_sent')
})
test('catalog_sent считается в днях, но сильным событием не является', () => {
  const r = run({ state: st(0, false), history: [e('05', 'note', 'Отправил дизайны'), e('09', 'note', 'Отправил каталог')] })
  assert.equal(r.qualified, false)
  assert.match(r.reason, /сильного события/)
  const r2 = run({ state: st(0, false), history: [e('05', 'note', 'Отправил прайс'), e('09', 'note', 'Отправил каталог')] })
  assert.equal(r2.qualified, true, 'сильное событие + второй день за счёт каталога')
})
test('лиду из прошлого месяца одного catalog_sent мало', () => {
  const only = run({ state: st(1, true), history: [e('09', 'note', 'Отправил каталог')] })
  assert.equal(only.qualified, false)
  assert.equal(only.rule, 'catalog_only')
  const plusReply = run({ state: st(1, true), history: [e('09', 'note', 'Отправил каталог'), e('10', 'note', 'Клиент ответил, уточнил размеры')] })
  assert.equal(plusReply.qualified, true)
  assert.equal(plusReply.rule, 'continue')
})

// Случаи декабря 2026, обезличены: Д1-Д8
test('Д1: засчитано 2, был в ноябре, контракт подписан 10.12 = KPI, 3-й из 3', () => {
  const r = run({ stage: 'contract', state: st(2, true), history: [e('10', 'note', 'Контракт был подписан')] })
  assert.equal(r.qualified, true)
  assert.match(r.reason, /3-й из 3/)
})
test('Д2: засчитано 1, в ноябре не был, согласование договора 01.12 и 04.12 = KPI, 2-й из 3', () => {
  const r = run({ state: st(1, false), history: [e('01', 'note', 'Идёт согласование договора'), e('04', 'note', 'Согласование договора продолжается, протокол разногласий')] })
  assert.equal(r.qualified, true)
  assert.match(r.reason, /2-й из 3/)
})
test('Д3: засчитано 2, был в ноябре, один «Шаг выполнен» 07.12 = KPI, 3-й из 3', () => {
  const r = run({ state: st(2, true), history: [e('07', 'next_step', 'Шаг выполнен: получить образец')] })
  assert.equal(r.qualified, true)
  assert.match(r.reason, /3-й из 3/)
})
test('Д4: засчитано 3, работа по договору в декабре = не KPI, лимит', () => {
  const r = run({ state: st(3, true), history: [e('03', 'note', 'Согласование договора'), e('08', 'note', 'Протокол разногласий получен')] })
  assert.equal(r.qualified, false)
  assert.equal(r.rule, 'limit')
})
test('Д5: контракт подписан 05.10, работа в декабре = не KPI с нужной причиной', () => {
  const history = [e('2026-10-05', 'note', 'Контракт подписан'), e('03', 'note', 'Согласование по условиям оплаты'), e('08', 'note', 'Протокол разногласий')]
  const r = run({ state: st(0, false), history })
  assert.equal(r.qualified, false)
  assert.equal(r.rule, 'limit')
  assert.equal(r.reason, 'Договор подписан 05.10.2026, платим только за месяц подписания')
})
test('Д5б: дата подписания из текста декабрьской записи («подписан 05.10») тоже считается', () => {
  const r = run({ state: st(0, false), history: [e('03', 'note', '05.10 договор подписан'), e('08', 'note', 'Протокол разногласий')] })
  assert.equal(r.qualified, false)
  assert.match(r.reason, /05\.10\.2026/)
})
test('Д6: засчитано 0, ответ клиента 08.12 и дизайны 09.12 = не KPI', () => {
  const r = run({ state: st(0, false), history: [e('08', 'note', 'Клиент ответил, уточнил размеры'), e('09', 'note', 'Отправил дизайны')] })
  assert.equal(r.qualified, false)
})
test('Д7, Д8: засчитано 0, один «Шаг выполнен» 07.12 = не KPI', () => {
  for (let i = 0; i < 2; i++) {
    const r = run({ state: st(0, false), history: [e('07', 'next_step', 'Шаг выполнен: связаться с клиентом')] })
    assert.equal(r.qualified, false)
  }
})

// п. 1: сохранённая дата (найдена в старой истории), этап «Договор», возврат, новый цикл
test('дата подписания, найденная в старой истории (priorContract), блокирует KPI', () => {
  const r = run({ state: st(0, false), priorContract: '2026-09-20', history: [e('03', 'note', 'Отправил прайс'), e('08', 'note', 'Клиент ответил')] })
  assert.equal(r.qualified, false)
  assert.match(r.reason, /20\.09\.2026/)
})
test('этап «Договор» без записи о подписании не блокирует', () => {
  const r = run({ stage: 'contract', state: st(0, false), priorHistory: [e('2026-10-05', 'stage_change', 'Расчёт → Договор', { fromStage: 'proposal', toStage: 'contract' })], history: [e('03', 'note', 'Отправил прайс'), e('08', 'note', 'Клиент ответил')] })
  assert.equal(r.qualified, true)
})
test('переход в «Сделка» до месяца блокирует', () => {
  const r = run({ state: st(0, false), priorHistory: [e('2026-10-05', 'stage_change', 'Договор → Сделка', { fromStage: 'contract', toStage: 'deal' })], history: [e('03', 'note', 'Отправил прайс'), e('08', 'note', 'Клиент ответил')] })
  assert.equal(r.qualified, false)
  assert.match(r.reason, /05\.10\.2026/)
})
test('возврат: полный месяц без записей, потом работа = подтвердить новый цикл; после подтверждения договор прошлого цикла не мешает', () => {
  const signed = { priorContract: '2026-09-20' }
  const silent = decideLeadMonth({ month: '2027-01', stage: 'brief', waitStatus: null, history: [], state: st(0, false), ...signed })
  assert.equal(silent.qualified, false)
  assert.equal(silent.state.gapAfterLimit, true)
  const back = decideLeadMonth({ month: '2027-02', stage: 'brief', waitStatus: null, state: silent.state, ...signed, history: [{ id: 'a', date: '2027-02-03', type: 'note', text: 'Клиент прислал ТЗ' }, { id: 'b', date: '2027-02-10', type: 'note', text: 'Клиент ответил, уточнил размеры' }] })
  assert.equal(back.qualified, false)
  assert.equal(back.review, 'new_cycle')
  const confirmed = decideLeadMonth({ month: '2027-02', stage: 'brief', waitStatus: null, state: silent.state, manual: 'include', ...signed, history: [] })
  assert.equal(confirmed.qualified, true)
  assert.equal(confirmed.state.cycle, 2)
  const next = decideLeadMonth({ month: '2027-03', stage: 'brief', waitStatus: null, state: confirmed.state, ...signed, history: [{ id: 'c', date: '2027-03-04', type: 'note', text: 'Клиент ответил, уточнил размеры' }] })
  assert.equal(next.qualified, true, 'договор прошлого цикла не блокирует новый')
})
