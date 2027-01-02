import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, doc, getDoc, serverTimestamp, setDoc, setLogLevel, updateDoc } from 'firebase/firestore'

setLogLevel('silent')
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const RULES_A = read('../firestore-rules/A-kpi-settings-only.rules')
const RULES_B = read('../firestore.rules')

const USERS = {
  admin: { name: 'Admin', role: 'admin', position: 'head', isActive: true },
  head: { name: 'Head', role: 'head', position: 'head', isActive: true },
  manager: { name: 'Manager', role: 'employee', position: 'leads_manager_1', isActive: true },
  viewer: { name: 'Viewer', role: 'viewer', position: 'viewer', isActive: true },
}

async function makeEnv(rules, projectId) {
  const env = await initializeTestEnvironment({ projectId, firestore: { rules } })
  await env.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore()
    for (const [uid, data] of Object.entries(USERS)) await setDoc(doc(admin, 'users', uid), data)
    await setDoc(doc(admin, 'clients', 'c1'), { name: 'Lead', assignedTo: 'manager', stage: 'contact', kpiQualified: true })
  })
  return env
}
const dbOf = (env, uid) => env.authenticatedContext(uid).firestore()
const note = (uid) => ({ clientId: 'c1', type: 'wait_status', text: 'На паузе', authorId: uid, authorName: 'n', createdAt: serverTimestamp() })

function managerActions(envGetter, { pauseWritesKpi }) {
  const mgr = () => dbOf(envGetter(), 'manager')
  test('менеджер создаёт лид', async () => {
    await assertSucceeds(setDoc(doc(mgr(), 'clients', 'n1'), { name: 'N', assignedTo: 'manager', stage: 'contact' }))
  })
  test('менеджер пишет заметку', async () => {
    await assertSucceeds(addDoc(collection(mgr(), 'client_history'), { ...note('manager'), type: 'note', text: 'звонил' }))
  })
  test('менеджер меняет этап', async () => {
    await assertSucceeds(updateDoc(doc(mgr(), 'clients', 'c1'), { stage: 'negotiation' }))
  })
  test('менеджер ставит и снимает паузу', async () => {
    const pause = { waitStatus: 'На паузе', waitStatusDate: '2026-12-01' }
    await assertSucceeds(updateDoc(doc(mgr(), 'clients', 'c1'), pauseWritesKpi ? { ...pause, kpiQualified: false } : pause))
    await assertSucceeds(addDoc(collection(mgr(), 'client_history'), note('manager')))
    await assertSucceeds(updateDoc(doc(mgr(), 'clients', 'c1'), { waitStatus: null }))
  })
}

describe('Правила А + СТАРЫЙ сайт', () => {
  let env
  before(async () => { env = await makeEnv(RULES_A, 'demo-mcrm-rules-a') })
  after(async () => { await env.cleanup() })

  managerActions(() => env, { pauseWritesKpi: true })

  test('админ и начальник сохраняют суммы в kpi_settings, остальные нет', async () => {
    await assertSucceeds(setDoc(doc(dbOf(env, 'admin'), 'kpi_settings', 'payroll'), { marker: 1 }))
    await assertSucceeds(setDoc(doc(dbOf(env, 'head'), 'kpi_settings', 'payroll'), { marker: 2 }))
    await assertSucceeds(getDoc(doc(dbOf(env, 'head'), 'kpi_settings', 'payroll')))
    for (const uid of ['manager', 'viewer']) {
      await assertFails(getDoc(doc(dbOf(env, uid), 'kpi_settings', 'payroll')))
      await assertFails(setDoc(doc(dbOf(env, uid), 'kpi_settings', 'payroll'), { marker: 3 }))
    }
  })
})

describe('Правила Б + НОВЫЙ сайт', () => {
  let env
  before(async () => { env = await makeEnv(RULES_B, 'demo-mcrm-rules-b') })
  after(async () => { await env.cleanup() })

  managerActions(() => env, { pauseWritesKpi: false })

  test('админ и начальник сохраняют суммы', async () => {
    await assertSucceeds(setDoc(doc(dbOf(env, 'admin'), 'kpi_settings', 'payroll'), { marker: 1 }))
    await assertSucceeds(setDoc(doc(dbOf(env, 'head'), 'kpi_settings', 'payroll'), { marker: 2 }))
  })

  test('почему порядок важен: СТАРЫЙ сайт с правилами Б паузу не поставит', async () => {
    await assertFails(updateDoc(doc(dbOf(env, 'manager'), 'clients', 'c1'), { waitStatus: 'На паузе', kpiQualified: false }))
  })
})
