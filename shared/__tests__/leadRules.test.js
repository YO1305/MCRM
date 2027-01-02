import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { decideLeadMonth, classifyText, splitByDates, initialState } = require('../leadRules.cjs')

const M = '2026-12'
const e = (d, type, text, x = {}) => ({ id: `${d}-${text}`, date: `2026-12-${d}`, type, text, ...x })
const prev = (paidMonths, x = {}) => ({ ...initialState(), paidMonths, countedPrev: true, ...x })
const run = (o) => decideLeadMonth({ month: M, stage: 'brief', waitStatus: null, history: [], ...o })

// Случаи декабря 2026 обезличены: Л1–Л7
test('Л1: договор подписан обеими сторонами', () => {
  const r = run({ stage: 'contract', state: prev(2), history: [e('10', 'note', 'Контракт подписан обеими сторонами'), e('07', 'stage_change', 'ТЗ получено → Договор', { fromStage: 'brief', toStage: 'contract' })] })
  assert.equal(r.qualified, true); assert.equal(r.rule, 'result'); assert.equal(r.state.contractCounted, true)
})
test('Л2: клиент посетил фабрику', () => {
  const r = run({ state: prev(1), history: [e('11', 'note', 'Клиент посетил нашу фабрику в Бухаре')] })
  assert.equal(r.qualified, true); assert.equal(r.rule, 'result')
})
test('Л3: работа внесена одним днём, даты берутся из текста', () => {
  const r = run({ state: prev(1), history: [e('07', 'note', '02.12 направили обновлённый прайс. 03-04.12 клиентка уточнила детали, запросила фото. Ответили, что подготовим образцы.'), e('07', 'note', '30.11 клиентка уточнила, что пакет не нужен')] })
  assert.equal(r.qualified, true)
  assert.deepEqual([...new Set(r.events.map((x) => x.date))].sort(), ['2026-12-02', '2026-12-03', '2026-12-04'])
})
test('Л4: шаг выполнен, 3-й месяц', () => {
  const r = run({ state: prev(2), history: [e('07', 'next_step', 'Шаг выполнен: получить образец, рассчитать цену $0,55-0,62')] })
  assert.equal(r.qualified, true); assert.equal(r.state.paidMonths, 3)
})
test('Л5: полная пауза', () => assert.equal(run({ waitStatus: 'На паузе', state: prev(2), history: [e('07', 'wait_status', 'На паузе. Пока не трогаем.')] }).rule, 'pause'))
test('Л6: заброшен', () => assert.equal(run({ stage: 'abandoned', state: prev(1) }).rule, 'closed'))
test('Л7: 3 месяца уже засчитаны', () => assert.equal(run({ stage: 'contract', state: prev(3), history: [e('05', 'note', 'Клиент подписал контракт')] }).rule, 'limit'))

test('слабые записи и отрицания не засчитываются', () => {
  assert.equal(run({ history: [e('05', 'note', 'написала')] }).qualified, false)
  assert.equal(run({ history: [e('20', 'note', 'КП не отправила'), e('27', 'note', 'нет отзыва'), e('28', 'note', 'Образцы ещё не получены, клиент не ответил')] }).qualified, false)
  assert.equal(run({ history: [e('20', 'next_step', 'Следующий шаг: отправить КП'), e('27', 'next_step', 'Следующий шаг: отправить образцы')] }).qualified, false)
})
test('отрицание в одной фразе не отменяет другую', () => {
  const r = run({ history: [e('10', 'note', 'Отправили прайс. Образцы пока не отправили'), e('15', 'note', 'Клиент запросил скидку')] })
  assert.equal(r.qualified, true)
})
test('подпись только нашей стороны – не результат', () => {
  assert.equal(classifyText('направила клиенту подписанный нашей стороной договор'), 'contract_work')
  assert.equal(classifyText('договор не подписан обеими сторонами'), 'negative')
})
test('размеры, цены и пункты договора – не даты; декабрь в январской записи – прошлый год', () => {
  assert.deepEqual(splitByDates('цена 0,55-0,62, п. 5.1, 10.12 $, плотность 12.10 г/м²', '2026-12-20')[0].dates, ['2026-12-20'])
  assert.deepEqual(splitByDates('28.12 отправили прайс', '2027-01-03')[0].dates, ['2026-12-28'])
})
test('новому лиду нужны сильное событие и 2 дня', () => {
  const one = [e('10', 'samples_sent', 'Образцы отправлены')]
  assert.equal(run({ history: one }).qualified, false)
  assert.equal(run({ history: [...one, e('15', 'note', 'Клиент подтвердил получение')] }).qualified, true)
})
test('запланированный приезд засчитывается, когда наступил, и не засчитывается после отмены', () => {
  const plan = e('05', 'visit', 'Приезд клиента: 2026-12-20 · Встреча')
  assert.equal(run({ history: [plan], asOf: '2026-12-10' }).qualified, false)
  assert.equal(run({ history: [plan], asOf: '2026-12-31' }).qualified, true)
  assert.equal(run({ history: [plan, e('15', 'visit', 'Приезд клиента отменён')], asOf: '2026-12-31' }).qualified, false)
})
test('ручное решение важнее правил', () => {
  assert.equal(run({ manual: 'include' }).qualified, true)
  assert.equal(run({ manual: 'exclude', state: prev(1), history: [e('11', 'note', 'Клиент посетил фабрику')] }).qualified, false)
})

// Последовательности месяцев: w – работа, s – тишина, a – ждём ответа, k – договор подписан
function months(seq, manual = {}) {
  let state = initialState()
  return [...seq].map((c, i) => {
    const month = `2026-${String(i + 1).padStart(2, '0')}`
    const h = (d, text) => ({ id: month + d, date: `${month}-${d}`, type: 'note', text })
    const history = c === 'w' ? [h('05', 'Отправили прайс'), h('15', 'Клиент подтвердил объём')] : c === 'k' ? [h('05', 'Договор подписан обеими сторонами')] : []
    const r = decideLeadMonth({ month, stage: 'brief', waitStatus: c === 'a' ? 'Ждём ответа' : null, history, state, manual: manual[i] })
    state = r.state
    return r.qualified ? `${state.cycle}.${state.paidMonths}` : r.review || '-'
  }).join(' ')
}
test('молчал месяц и вернулся: счёт продолжается', () => assert.equal(months('wswww'), '1.1 - 1.2 1.3 -'))
test('общение после 3 месяцев не оплачивается', () => assert.equal(months('wwwww'), '1.1 1.2 1.3 - -'))
test('ожидание даёт один месяц', () => assert.equal(months('waaww'), '1.1 1.2 - 1.3 -'))
test('новый цикл только после пустого месяца и подтверждения', () => {
  assert.equal(months('wwwsw'), '1.1 1.2 1.3 - new_cycle')
  assert.equal(months('wwwsww', { 4: 'include' }), '1.1 1.2 1.3 - 2.1 2.2')
})
test('договор засчитывается один раз', () => assert.equal(months('wkww'), '1.1 1.2 - -'))
test('повторный расчёт с тем же входом даёт тот же ответ', () => {
  const input = { state: prev(1), history: [e('11', 'note', 'Клиент посетил фабрику')] }
  assert.deepEqual(run(input), run(input))
})
