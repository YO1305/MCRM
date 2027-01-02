import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPresentationReport,
  type ReportClient,
  type ReportConfig,
  type ReportEvent,
} from '../src/utils/presentationReport.ts'

const tz = (day: string, time = '12:00') => Date.parse(`${day}T${time}:00+05:00`)

function client(over: Partial<ReportClient> & { id: string }): ReportClient {
  return {
    name: over.id,
    company: `Company ${over.id}`,
    country: 'UZ',
    stage: 'contact',
    source: 'telegram',
    exhibitionName: '',
    assignedTo: 'u1',
    assignedToName: 'Aygul',
    createdMs: null,
    salesManagerName: '',
    salesHandoverDate: null,
    expectedAmount: null,
    expectedCurrency: '',
    expectedQty: null,
    expectedUnit: '',
    salesStatus: '',
    orderAmount: null,
    probability: null,
    rejectReason: '',
    dealAmount: null,
    nextStep: '',
    nextStepDeadline: null,
    waitStatus: '',
    lastTouchDate: null,
    lastStageChangeDate: null,
    ...over,
  }
}

let seq = 0
function stageEvent(clientId: string, day: string, from: string, to: string): ReportEvent {
  seq += 1
  return {
    id: `s${seq}`,
    clientId,
    type: 'stage_change',
    text: `${from} → ${to}`,
    fromStage: from,
    toStage: to,
    authorId: 'u1',
    createdMs: tz(day),
    sentDate: null,
  }
}

function event(clientId: string, day: string, type: string, text = '', time = '12:00'): ReportEvent {
  seq += 1
  return {
    id: `e${seq}`,
    clientId,
    type,
    text,
    fromStage: null,
    toStage: null,
    authorId: 'u1',
    createdMs: tz(day, time),
    sentDate: null,
  }
}

const config: ReportConfig = {
  funnelStages: [
    { value: 'contact', label: 'Контакт' },
    { value: 'negotiation', label: 'Переговоры' },
    { value: 'proposal', label: 'КП отправлено' },
    { value: 'brief', label: 'ТЗ получено' },
    { value: 'contract', label: 'Договор' },
    { value: 'deal', label: 'Сделка' },
  ],
  closedStages: [
    { value: 'rejected', label: 'Отказ' },
    { value: 'failed', label: 'Провалено' },
    { value: 'abandoned', label: 'Заброшено' },
  ],
  wonStage: 'deal',
  directions: [
    { value: 'fabric', label: 'Ткань' },
    { value: 'finished', label: 'ГП' },
    { value: 'europe', label: 'Европа' },
  ],
  directionsOf: (c) => (c.country === 'DE' ? ['europe'] : ['fabric']),
  countryName: (code) => code || '—',
  isEuropeCountry: (code) => code === 'DE',
  cisCodes: ['KZ'],
  sourceLabel: (v) => (v === 'telegram' ? 'Telegram' : v === 'exhibition' ? 'Выставка' : 'Другое'),
  sourceDetail: (v) => v,
  interestOf: () => 'Сатин',
  isPause: (t) => /пауз/i.test(String(t || '')),
  dealToUsd: (a) => (a == null ? null : a >= 100_000 ? a / 12_500 : a),
  usdRates: { USD: 1, UZS: 1 / 12_500 },
  rejectReasonLabel: (v) => (v === 'price' ? 'Цена' : ''),
  salesStatusLabel: (v) => (v === 'in_work' ? 'В работе' : ''),
  unitLabel: (v) => v || '',
  stuckStageDays: 14,
  idleDays: 10,
  today: '2026-12-01',
}

function dataset() {
  const clients = [
    client({ id: 'A', createdMs: tz('2026-10-10'), stage: 'brief' }),
    client({ id: 'B', createdMs: tz('2026-11-03', '10:00'), stage: 'contact' }),
    client({ id: 'C', createdMs: tz('2026-11-07'), stage: 'contact', country: 'DE', assignedTo: 'u2', assignedToName: 'Kunduz' }),
    client({ id: 'D', createdMs: tz('2026-09-01'), stage: 'rejected', rejectReason: 'price' }),
    client({
      id: 'E',
      createdMs: tz('2026-10-01'),
      stage: 'deal',
      dealAmount: 5000,
      salesHandoverDate: '2026-11-18',
      salesManagerName: 'Sales X',
      expectedAmount: 1000,
      expectedCurrency: 'USD',
      salesStatus: 'in_work',
    }),
  ]
  const events: ReportEvent[] = [
    stageEvent('A', '2026-10-20', 'contact', 'negotiation'),
    stageEvent('A', '2026-11-05', 'negotiation', 'proposal'),
    stageEvent('A', '2026-11-12', 'proposal', 'brief'),
    event('A', '2026-11-08', 'samples_sent', 'Образцы'),
    event('A', '2026-11-05', 'note', 'Отправила КП клиенту'),
    event('B', '2026-11-03', 'created', 'создан', '10:00'),
    event('B', '2026-11-03', 'note', 'Позвонила', '12:00'),
    stageEvent('D', '2026-11-15', 'contact', 'rejected'),
    stageEvent('E', '2026-10-02', 'contact', 'negotiation'),
    stageEvent('E', '2026-11-02', 'negotiation', 'proposal'),
    stageEvent('E', '2026-11-10', 'proposal', 'brief'),
    stageEvent('E', '2026-11-14', 'brief', 'contract'),
    stageEvent('E', '2026-11-20', 'contract', 'deal'),
    event('E', '2026-11-18', 'sales_assigned', 'Подключён Sales X'),
    event('E', '2026-11-09', 'visit', 'Визит'),
  ]
  return { clients, events }
}

function summaryOf(report: ReturnType<typeof buildPresentationReport>, id: string) {
  const row = report.summary.find((r) => r.id === id)
  assert.ok(row, `summary row ${id}`)
  return row
}

test('summary: counts, deltas and money for November', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  assert.equal(summaryOf(r, 'total').cur, 5)
  assert.equal(summaryOf(r, 'total').prev, 3)
  assert.equal(summaryOf(r, 'total').delta, 2)
  assert.equal(summaryOf(r, 'created').cur, 2)
  assert.equal(summaryOf(r, 'created').prev, 2)
  assert.equal(summaryOf(r, 'forward').cur, 2)
  assert.equal(summaryOf(r, 'kp').cur, 2)
  assert.equal(summaryOf(r, 'samples').cur, 1)
  assert.equal(summaryOf(r, 'visits').cur, 1)
  assert.equal(summaryOf(r, 'handovers').cur, 1)
  assert.equal(summaryOf(r, 'deals').cur, 1)
  assert.equal(summaryOf(r, 'dealsUsd').cur, 5000)
  assert.equal(summaryOf(r, 'rejects').cur, 1)
  assert.equal(summaryOf(r, 'response').cur, 50)
  assert.equal(summaryOf(r, 'firstResponse').cur, 2)
  assert.equal(summaryOf(r, 'active').cur, 3)
  assert.equal(summaryOf(r, 'unrated').cur, 2)
  assert.equal(summaryOf(r, 'online').cur, null)
})

test('stage at month end is rebuilt from history, not from the current card', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-10', config })
  const sheet = r.sheets.find((s) => s.name === 'Стадия × Направление')
  assert.ok(sheet)
  const row = (label: string) => sheet.rows.find((x) => x[0] === label)
  const negotiation = row('Переговоры')
  assert.ok(negotiation)
  assert.equal(negotiation[negotiation.length - 1], 2)
  assert.equal(row('Отказ / Архив')?.[sheet.headers.length - 1], 0)
  assert.equal(row('Итого')?.[sheet.headers.length - 1], 3)
})

test('funnel is cumulative with conversion, flow and time in stage', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  const by = Object.fromEntries(r.funnel.rows.map((x) => [x.stage, x]))
  assert.equal(by.contact.reached, 5)
  assert.equal(by.negotiation.reached, 2)
  assert.equal(by.proposal.reached, 2)
  assert.equal(by.contract.reached, 1)
  assert.equal(by.deal.reached, 1)
  assert.equal(by.proposal.convPrev, 100)
  assert.equal(by.negotiation.convFirst, 40)
  assert.equal(by.proposal.flowIn, 2)
  assert.equal(by.deal.flowIn, 1)
  assert.equal(by.negotiation.avgDays, 23.5)
  assert.equal(r.funnelByDirection.length, 3)
  const europe = r.funnelByDirection.find((b) => b.key === 'europe')
  assert.equal(europe?.rows[0].reached, 1)
})

test('rejections sheet carries date, stage at refusal and reason', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  const sheet = r.sheets.find((s) => s.name === 'Отказы')
  assert.ok(sheet)
  assert.equal(sheet.rows.length, 1)
  assert.deepEqual(sheet.rows[0][0], { date: '2026-11-15' })
  assert.equal(sheet.rows[0][4], 'Контакт')
  assert.equal(sheet.rows[0][5], 'Цена')
})

test('handover sheet lists the lead and totals per sales manager', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  const sheet = r.sheets.find((s) => s.name === 'Переданы в отдел продаж')
  assert.ok(sheet)
  assert.equal(sheet.headers.length, 15)
  assert.deepEqual(sheet.rows[0][0], { date: '2026-11-18' })
  assert.equal(sheet.rows[0][6], 'Sales X')
  assert.equal(sheet.rows[0][10], 1000)
  const total = sheet.rows.find((x) => x[1] === 'Sales X' && x[0] === '')
  assert.ok(total)
  assert.equal(total[3], 1)
  assert.equal(total[4], 1000)
})

test('stuck sheet uses stage age and idle days; won and closed are skipped', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  const sheet = r.sheets.find((s) => s.name === 'Зависшие')
  assert.ok(sheet)
  const names = sheet.rows.map((x) => x[0])
  assert.ok(names.includes('Company A'))
  assert.ok(names.includes('Company B'))
  assert.ok(names.includes('Company C'))
  assert.ok(!names.includes('Company D'))
  assert.ok(!names.includes('Company E'))
})

test('filters by manager and direction keep every sheet consistent', () => {
  const { clients, events } = dataset()
  const europe = buildPresentationReport({
    clients,
    events,
    month: '2026-11',
    config,
    filters: { direction: 'europe' },
  })
  assert.equal(summaryOf(europe, 'total').cur, 1)
  const byManager = buildPresentationReport({
    clients,
    events,
    month: '2026-11',
    config,
    filters: { managerId: 'u2' },
  })
  assert.equal(summaryOf(byManager, 'total').cur, 1)
  const managers = byManager.sheets.find((s) => s.name === 'Менеджеры по лидам')
  assert.equal(managers?.rows.length, 1)
  assert.equal(managers?.rows[0][0], 'Kunduz')
})

test('all requested sheets exist in order with a header row and numeric cells', () => {
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  assert.deepEqual(
    r.sheets.map((s) => s.name),
    [
      'Сводка',
      'Статус × Направление',
      'Стадия × Направление',
      'Воронка',
      'Движение за месяц',
      'Новые лиды',
      'Переданы в отдел продаж',
      'Перспективные клиенты (топ-10)',
      'Зависшие',
      'Отказы',
      'География и источники',
      'Менеджеры по лидам',
      'Пояснения',
    ],
  )
  const movement = r.sheets.find((s) => s.name === 'Движение за месяц')
  assert.ok(movement)
  assert.equal(movement.rows.length, 7)
  assert.equal(typeof (r.sheets[0].rows[0][1] as number), 'number')
  const geo = r.sheets.find((s) => s.name === 'География и источники')
  assert.ok(geo)
  assert.ok(geo.rows.some((x) => x[0] === 'Регион' && x[1] === 'Европа'))
})

test('excel workbook: sheet names, header row, numbers and dd.mm.yyyy dates', async () => {
  const { buildWorkbook, reportFileName } = await import('../src/utils/presentationReportExcel.ts')
  const { clients, events } = dataset()
  const r = buildPresentationReport({ clients, events, month: '2026-11', config })
  const wb = buildWorkbook(r)
  assert.deepEqual(wb.SheetNames, r.sheets.map((s) => s.name))
  assert.equal(reportFileName('2026-11'), 'CRM_отчёт_2026-11.xlsx')

  const summary = wb.Sheets['Сводка']
  assert.equal(summary.A1.v, 'Показатель')
  assert.equal(summary.B2.t, 'n')
  assert.equal(summary['!merges'], undefined)

  const rejects = wb.Sheets['Отказы']
  assert.equal(rejects.A2.t, 'n')
  assert.equal(rejects.A2.z, 'dd.mm.yyyy')
  assert.equal(rejects.A2.v, Date.UTC(2026, 10, 15) / 86_400_000 + 25569)
})
