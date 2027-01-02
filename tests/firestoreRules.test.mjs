import { readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { Timestamp, addDoc, setLogLevel, collection, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'

setLogLevel('silent')
const PROJECT = 'demo-mcrm-rules'
let env

const USERS = {
  admin: { name: 'Admin', role: 'admin', position: 'head', isActive: true },
  head: { name: 'Head', role: 'head', position: 'head', isActive: true },
  manager: { name: 'Manager', role: 'employee', position: 'leads_manager_1', isActive: true },
  other: { name: 'Other', role: 'employee', position: 'leads_manager_2', isActive: true },
  viewer: { name: 'Viewer', role: 'viewer', position: 'viewer', isActive: true },
}

const db = (uid) => (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore())

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  })
})

after(async () => {
  await env.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore()
    for (const [uid, data] of Object.entries(USERS)) await setDoc(doc(admin, 'users', uid), data)
    await setDoc(doc(admin, 'clients', 'c1'), {
      name: 'Lead',
      assignedTo: 'manager',
      stage: 'contact',
      kpiQualified: true,
      kpiManualIncluded: null,
    })
    await setDoc(doc(admin, 'kpi_settings', 'payroll'), { marker: 1 })
    await setDoc(doc(admin, 'kpi_payroll', 'aygul_2026-11'), { marker: 1 })
    await setDoc(doc(admin, 'kpi_lead_log', 'l1'), { assignedTo: 'manager', month: '2026-11' })
    for (const name of ['lead_events', 'lead_month', 'lead_kpi_state', 'lead_manual', 'job_runs']) {
      await setDoc(doc(admin, name, 'x1'), { marker: 1 })
    }
  })
})

describe('users: создание своего профиля', () => {
  test('новый пользователь создаёт обычный профиль сотрудника', async () => {
    await assertSucceeds(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'New', role: 'employee', position: 'assistant', isActive: false }))
  })
  test('свой профиль только выключенный: isActive true или без поля отклоняется', async () => {
    await assertFails(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'New', role: 'employee', position: 'assistant', isActive: true }))
    await assertFails(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'New', role: 'employee', position: 'assistant' }))
  })
  test('новый пользователь не может назначить себе admin / head / viewer', async () => {
    for (const role of ['admin', 'head', 'viewer']) {
      await assertFails(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'New', role, position: 'assistant', isActive: false }))
    }
  })
  test('новый пользователь не может взять должность head или менеджера лидов', async () => {
    for (const position of ['head', 'leads_manager_1', 'operator']) {
      await assertFails(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'New', role: 'employee', position, isActive: false }))
    }
  })
  test('новый пользователь не может выдать себе разделы и чужой профиль', async () => {
    await assertFails(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'New', role: 'employee', position: 'assistant', enabledSections: ['shops', 'kpi'] }))
    await assertFails(setDoc(doc(db('newbie'), 'users', 'someone-else'), { name: 'X', role: 'employee', position: 'assistant' }))
  })
  test('менеджер не может поднять себе роль, админ может добавить сотрудника', async () => {
    await assertFails(updateDoc(doc(db('manager'), 'users', 'manager'), { role: 'admin' }))
    await assertSucceeds(setDoc(doc(db('admin'), 'users', 'fresh'), { name: 'F', role: 'head', position: 'head', isActive: true }))
  })
})

describe('clients: поля kpi*', () => {
  test('менеджер меняет обычные поля своего лида', async () => {
    await assertSucceeds(updateDoc(doc(db('manager'), 'clients', 'c1'), { waitStatus: 'Ждём ответ', activityLabel: 'active' }))
  })
  test('менеджер не может менять kpi* в своём лиде', async () => {
    for (const patch of [{ kpiQualified: false }, { kpiManualIncluded: true }, { kpiQualifiedMonth: '2026-12' }, { kpiLeadCounted: true }, { kpiRulesVersion: 3 }]) {
      await assertFails(updateDoc(doc(db('manager'), 'clients', 'c1'), patch))
    }
  })
  test('менеджер не может создать лид сразу с kpi*', async () => {
    await assertFails(setDoc(doc(db('manager'), 'clients', 'new1'), { name: 'N', assignedTo: 'manager', kpiQualified: true }))
    await assertSucceeds(setDoc(doc(db('manager'), 'clients', 'new2'), { name: 'N', assignedTo: 'manager', stage: 'contact' }))
  })
  test('админ может менять kpi*', async () => {
    await assertSucceeds(updateDoc(doc(db('admin'), 'clients', 'c1'), { kpiManualIncluded: true, kpiManualMonth: '2026-11' }))
  })
  test('чужой менеджер и наблюдатель не пишут в чужой лид', async () => {
    await assertFails(updateDoc(doc(db('other'), 'clients', 'c1'), { notes: 'x' }))
    await assertFails(updateDoc(doc(db('viewer'), 'clients', 'c1'), { notes: 'x' }))
  })
  test('наблюдатель и начальник читают лиды, чужой менеджер нет', async () => {
    await assertSucceeds(getDoc(doc(db('viewer'), 'clients', 'c1')))
    await assertSucceeds(getDoc(doc(db('head'), 'clients', 'c1')))
    await assertFails(getDoc(doc(db('other'), 'clients', 'c1')))
  })
})

describe('client_history: authorId и createdAt', () => {
  const entry = (uid, extra = {}) => ({ clientId: 'c1', type: 'note', text: 't', authorId: uid, authorName: 'n', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra })

  test('менеджер пишет от своего имени со временем сервера', async () => {
    await assertSucceeds(addDoc(collection(db('manager'), 'client_history'), entry('manager')))
  })
  test('чужой authorId отклоняется', async () => {
    await assertFails(addDoc(collection(db('manager'), 'client_history'), entry('other')))
  })
  test('время клиента или его отсутствие отклоняется', async () => {
    await assertFails(addDoc(collection(db('manager'), 'client_history'), entry('manager', { createdAt: Timestamp.fromDate(new Date('2026-11-01')) })))
    const { createdAt: _createdAt, ...noTime } = entry('manager')
    await assertFails(addDoc(collection(db('manager'), 'client_history'), noTime))
  })
  test('наблюдатель не пишет историю', async () => {
    await assertFails(addDoc(collection(db('viewer'), 'client_history'), entry('viewer')))
  })
  test('админ в режиме «от имени сотрудника» пишет authorId сотрудника', async () => {
    await assertSucceeds(addDoc(collection(db('admin'), 'client_history'), entry('manager')))
  })
  test('менеджер не правит и не удаляет записи', async () => {
    let id
    await env.withSecurityRulesDisabled(async (ctx) => {
      id = (await addDoc(collection(ctx.firestore(), 'client_history'), entry('manager'))).id
    })
    await assertFails(updateDoc(doc(db('manager'), 'client_history', id), { text: 'changed' }))
  })
})

describe('суммы выплат: kpi_settings и kpi_payroll', () => {
  test('админ и начальник читают и пишут kpi_settings', async () => {
    for (const uid of ['admin', 'head']) {
      await assertSucceeds(getDoc(doc(db(uid), 'kpi_settings', 'payroll')))
      await assertSucceeds(setDoc(doc(db(uid), 'kpi_settings', 'payroll'), { marker: 2 }, { merge: true }))
    }
  })
  test('наблюдатель, менеджер и новый пользователь не читают и не пишут kpi_settings', async () => {
    for (const uid of ['viewer', 'manager', 'newbie', null]) {
      await assertFails(getDoc(doc(db(uid), 'kpi_settings', 'payroll')))
      await assertFails(setDoc(doc(db(uid), 'kpi_settings', 'payroll'), { marker: 2 }))
    }
  })
  test('kpi_payroll: админ и начальник да, наблюдатель и менеджер нет', async () => {
    for (const uid of ['admin', 'head']) {
      await assertSucceeds(getDoc(doc(db(uid), 'kpi_payroll', 'aygul_2026-11')))
      await assertSucceeds(setDoc(doc(db(uid), 'kpi_payroll', 'aygul_2026-11'), { marker: 2 }, { merge: true }))
    }
    for (const uid of ['viewer', 'manager', 'newbie']) {
      await assertFails(getDoc(doc(db(uid), 'kpi_payroll', 'aygul_2026-11')))
      await assertFails(setDoc(doc(db(uid), 'kpi_payroll', 'aygul_2026-11'), { marker: 2 }))
    }
  })
  test('наблюдатель видит список KPI-лидов, но не пишет его', async () => {
    await assertSucceeds(getDoc(doc(db('viewer'), 'kpi_lead_log', 'l1')))
    await assertFails(setDoc(doc(db('viewer'), 'kpi_lead_log', 'l1'), { month: '2026-12' }))
    await assertFails(setDoc(doc(db('head'), 'kpi_lead_log', 'l2'), { month: '2026-12' }))
  })
})

describe('новые коллекции общих правил', () => {
  const names = ['lead_events', 'lead_month', 'lead_kpi_state', 'lead_manual', 'job_runs']
  test('читают админ и начальник', async () => {
    for (const name of names) {
      for (const uid of ['admin', 'head']) await assertSucceeds(getDocs(collection(db(uid), name)))
    }
  })
  test('наблюдатель, менеджер и новый пользователь не читают', async () => {
    for (const name of names) {
      for (const uid of ['viewer', 'manager', 'newbie']) await assertFails(getDocs(collection(db(uid), name)))
    }
  })
  test('писать из браузера нельзя никому, даже админу', async () => {
    for (const name of names) {
      for (const uid of ['admin', 'head', 'manager', 'viewer', 'newbie']) {
        await assertFails(setDoc(doc(db(uid), name, 'x2'), { marker: 2 }))
        await assertFails(updateDoc(doc(db(uid), name, 'x1'), { marker: 2 }))
      }
    }
  })
})

describe('isStaff: без профиля и с выключенным профилем данных нет', () => {
  const entry = { clientId: 'c1', type: 'note', text: 't', authorId: 'ghost', authorName: 'n', createdAt: serverTimestamp() }

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const admin = ctx.firestore()
      await setDoc(doc(admin, 'users', 'off'), { name: 'Off', role: 'employee', position: 'leads_manager_1', isActive: false })
      await setDoc(doc(admin, 'users', 'legacy'), { name: 'Old', role: 'employee', position: 'leads_manager_2' })
      await setDoc(doc(admin, 'client_history', 'h1'), { clientId: 'c1', type: 'note', text: 't', authorId: 'manager' })
      await setDoc(doc(admin, 'clients', 'c2'), { name: 'Lead2', assignedTo: 'off' })
      await setDoc(doc(admin, 'call_logs', 'k1'), { clientId: 'c1' })
      await setDoc(doc(admin, 'contacts', 'ct1'), { name: 'x' })
      await setDoc(doc(admin, 'tasks', 't1'), { title: 'x', assignedTo: 'off', createdBy: 'admin' })
    })
  })

  for (const who of ['newbie', 'off']) {
    test(`${who}: не читает историю, клиентов, сотрудников, звонки, контакты, задачи`, async () => {
      await assertFails(getDoc(doc(db(who), 'client_history', 'h1')))
      await assertFails(getDocs(collection(db(who), 'client_history')))
      await assertFails(getDoc(doc(db(who), 'clients', 'c1')))
      await assertFails(getDoc(doc(db(who), 'clients', 'c2')))
      await assertFails(getDoc(doc(db(who), 'users', 'manager')))
      await assertFails(getDocs(collection(db(who), 'users')))
      await assertFails(getDoc(doc(db(who), 'call_logs', 'k1')))
      await assertFails(getDoc(doc(db(who), 'contacts', 'ct1')))
      await assertFails(getDoc(doc(db(who), 'tasks', 't1')))
    })
    test(`${who}: не пишет историю и звонки`, async () => {
      await assertFails(addDoc(collection(db(who), 'client_history'), { ...entry, authorId: who }))
      await assertFails(addDoc(collection(db(who), 'call_logs'), { clientId: 'c1' }))
      await assertFails(updateDoc(doc(db(who), 'clients', 'c2'), { notes: 'x' }))
    })
  }

  test('выключенный сотрудник читает свой профиль, чужой нет; без профиля своего документа нет', async () => {
    await assertSucceeds(getDoc(doc(db('off'), 'users', 'off')))
    await assertFails(getDoc(doc(db('off'), 'users', 'manager')))
    await assertSucceeds(getDoc(doc(db('newbie'), 'users', 'newbie')))
  })

  test('действующие сотрудники (с isActive и без поля isActive) работают как раньше', async () => {
    await assertSucceeds(getDoc(doc(db('manager'), 'client_history', 'h1')))
    await assertSucceeds(getDoc(doc(db('manager'), 'users', 'admin')))
    await assertSucceeds(getDoc(doc(db('legacy'), 'users', 'admin')))
    await assertSucceeds(getDoc(doc(db('legacy'), 'call_logs', 'k1')))
    await assertSucceeds(getDoc(doc(db('viewer'), 'clients', 'c1')))
    await assertSucceeds(addDoc(collection(db('legacy'), 'client_history'), { ...entry, authorId: 'legacy' }))
  })

  test('админ добавляет сотрудника (как в callable.ts) и включает выключенный профиль', async () => {
    await assertSucceeds(setDoc(doc(db('admin'), 'users', 'hired'), { name: 'H', email: 'h@x.y', role: 'employee', position: 'leads_manager_1', isActive: true, hasLogin: true, createdAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(doc(db('admin'), 'users', 'off'), { isActive: true }))
    await assertSucceeds(getDoc(doc(db('off'), 'clients', 'c2')))
  })

  test('сотрудник не включает сам себя', async () => {
    await assertFails(updateDoc(doc(db('off'), 'users', 'off'), { isActive: true }))
    await assertFails(setDoc(doc(db('newbie'), 'users', 'newbie'), { name: 'N', role: 'employee', position: 'assistant', isActive: true }))
  })

  test('выключенный админ теряет права админа', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', 'admin'), { ...USERS.admin, isActive: false })
    })
    await assertFails(getDoc(doc(db('admin'), 'kpi_settings', 'payroll')))
  })
})
