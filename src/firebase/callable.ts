import { initializeApp, deleteApp } from 'firebase/app'
import {
  getAuth,
  createUserWithEmailAndPassword,
  signOut as firebaseSignOut,
} from 'firebase/auth'
import { doc, setDoc, serverTimestamp } from 'firebase/firestore'
import { auth, db, firebaseConfig } from './config'
import { enqueueSerial } from '@/utils/serialQueue'
import type { AppSection } from '@/constants/access'
import type { Position, Role } from '@/types/user.types'

export interface SetCredentialsInput {
  userId: string
  email?: string
  password?: string
}

export interface SetCredentialsResult {
  ok: boolean
  emailUpdated: boolean
  passwordUpdated: boolean
  loginCreated?: boolean
}

export interface CreateUserInput {
  name: string
  position: Position
  role?: Role
  withLogin: boolean
  email?: string
  password?: string
  useCustomMenu?: boolean
  enabledSections?: AppSection[]
}

export interface CreateUserResult {
  ok: boolean
  userId: string
  hasLogin: boolean
  email: string
  name: string
}

async function adminApi<T>(path: string, body: unknown): Promise<T> {
  const user = auth.currentUser
  if (!user) throw new Error('Нужно войти в систему')

  const token = await user.getIdToken()
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })

  const raw = await res.text().catch(() => '')
  let data = {} as T & { error?: string; code?: string }
  try {
    data = (raw ? JSON.parse(raw) : {}) as typeof data
  } catch {
    data = {} as typeof data
  }

  if (!res.ok) {
    const timeout = res.status === 504 || res.status === 502 || res.status === 503
    const snippet = raw && !raw.trim().startsWith('{') ? raw.trim().slice(0, 160) : ''
    const err = new Error(
      timeout
        ? 'Сервер не успел обработать пачку'
        : data.error || (snippet ? `Ошибка ${res.status}: ${snippet}` : `Ошибка ${res.status}`),
    )
    ;(err as Error & { code?: string }).code = data.code || `http/${res.status}`
    throw err
  }

  return data
}

/**
 * Admin changes employee login/password via Vercel API (Firebase Admin).
 * Needs FIREBASE_SERVICE_ACCOUNT_JSON on Vercel.
 */
export async function adminSetUserCredentials(
  input: SetCredentialsInput,
): Promise<SetCredentialsResult> {
  const data = await adminApi<SetCredentialsResult>('/api/admin-set-credentials', input)
  return {
    ok: true,
    emailUpdated: Boolean(data.emailUpdated),
    passwordUpdated: Boolean(data.passwordUpdated),
    loginCreated: Boolean(data.loginCreated),
  }
}

/**
 * Create team member without Admin SDK:
 * - with login: secondary Auth app (admin session stays) + Firestore profile
 * - without login: Firestore-only profile
 */
export async function adminCreateUser(input: CreateUserInput): Promise<CreateUserResult> {
  if (!auth.currentUser) throw new Error('Нужно войти в систему')

  const name = input.name.trim()
  if (!name) throw new Error('Укажите имя')

  const role: Role =
    input.role === 'admin' || input.role === 'head' || input.role === 'viewer'
      ? input.role
      : 'employee'
  const position =
    role === 'head' ? 'head' : role === 'viewer' ? 'viewer' : input.position
  let userId = ''
  let email = ''
  let hasLogin = false

  if (input.withLogin) {
    const emailRaw = (input.email || '').trim().toLowerCase()
    const password = input.password || ''
    if (!emailRaw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      throw new Error('Укажите корректный email (логин)')
    }
    if (password.length < 6) {
      throw new Error('Пароль минимум 6 символов')
    }

    const secondary = initializeApp(firebaseConfig, `create-${crypto.randomUUID()}`)
    const secondaryAuth = getAuth(secondary)
    try {
      const cred = await createUserWithEmailAndPassword(secondaryAuth, emailRaw, password)
      userId = cred.user.uid
      email = emailRaw
      hasLogin = true
      await firebaseSignOut(secondaryAuth)
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: string }).code)
          : ''
      if (code === 'auth/email-already-in-use') {
        const e = new Error('Такой email уже занят')
        ;(e as Error & { code?: string }).code = 'auth/email-already-exists'
        throw e
      }
      if (code === 'auth/weak-password') {
        throw new Error('Пароль слишком слабый')
      }
      throw err instanceof Error ? err : new Error('Не удалось создать вход')
    } finally {
      try {
        await deleteApp(secondary)
      } catch {
        /* ignore */
      }
    }
  } else {
    userId = crypto.randomUUID()
    const emailRaw = (input.email || '').trim().toLowerCase()
    email =
      emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : ''
    hasLogin = false
  }

  const profile: Record<string, unknown> = {
    name,
    email,
    role,
    position,
    isActive: true,
    hasLogin,
    createdAt: serverTimestamp(),
  }
  if (input.useCustomMenu) {
    profile.enabledSections = Array.isArray(input.enabledSections)
      ? input.enabledSections
      : []
  }

  await setDoc(doc(db, 'users', userId), profile)

  return { ok: true, userId, hasLogin, email, name }
}

export interface AiLeadAnalysisResult {
  ok: boolean
  today: string
  candidates: number
  processed: number
  remaining: number
  created: number
  skipped: number
  errors: number
  skippedAll?: boolean
  reason?: string
}

/** Admin: generate Groq AI tasks for active leads (Vercel API). */
export async function runAiLeadAnalysisNow(): Promise<AiLeadAnalysisResult> {
  return adminApi<AiLeadAnalysisResult>('/api/ai-lead-analysis', {})
}

export interface GroqActivityAnalysisResult {
  ok: boolean
  month?: string
  candidates?: number
  processed?: number
  remaining?: number
  candidateIds?: string[]
  errors?: number
  lastError?: string
  code?: string
  skippedAll?: boolean
  reason?: string
  result?: {
    label?: 'active' | 'passive' | 'paused'
    score?: number
    reason?: string
    activeDaysCount?: number
    minActiveDays?: number
    clientName?: string
    significantMoments?: number
    qualifies?: boolean
    minKpiMoments?: number
    kpi?: unknown
  }
}

/** Admin: Groq monthly active/passive analysis (batch or one client). */
export async function runActivityAnalysisNow(input?: {
  clientId?: string
  force?: boolean
  test?: boolean
  testKpi?: boolean
  activityPrompt?: string
  minActiveDays?: number
  kpiPrompt?: string
  minKpiMoments?: number
  month?: string
  maxClients?: number
  runStartedAt?: string
  timeBudgetMs?: number
  candidateIds?: string[]
}): Promise<GroqActivityAnalysisResult> {
  return adminApi<GroqActivityAnalysisResult>('/api/ai-activity-analysis', input || {})
}

export async function overrideKpiLead(input: {
  action: 'include' | 'exclude'
  clientId: string
  month: string
  logId?: string
}): Promise<{ ok: boolean }> {
  return enqueueSerial(() => adminApi('/api/kpi-lead-override', input), 500)
}

export async function lockKpiMonthNow(input: {
  month: string
  action: 'lock' | 'unlock' | 'status'
}): Promise<{ ok: boolean; month: string; locked?: boolean }> {
  return enqueueSerial(() => adminApi('/api/kpi-rebuild-month', input), 400)
}

export async function rebuildKpiMonthNow(input: {
  month: string
  offset?: number
  maxClients?: number
  forceUnlock?: boolean
  runId?: string
}): Promise<{
  ok: boolean
  month: string
  processed: number
  wrote: number
  removed?: number
  errors?: number
  remaining: number
  offset: number
  nextOffset?: number
  applied?: number
  reads?: number
  readsTotal?: number
  total?: number
  paused?: boolean
  runId?: string
  status?: string
  phase?: string
  timings?: Record<string, number | string>
}> {
  return enqueueSerial(() => adminApi('/api/kpi-rebuild-month', input), 400)
}

export type RebuildProgress = {
  processed: number
  wrote: number
  remaining: number
  month: string
  total?: number
  removed?: number
  errors?: number
  status?: string
  readsTotal?: number
  timings?: Record<string, number | string>
}

export async function rebuildKpiMonthUntilDone(input: {
  month: string
  forceUnlock?: boolean
  onProgress?: (info: RebuildProgress) => void
}): Promise<{
  ok: boolean
  month: string
  processed: number
  wrote: number
  remaining: number
  removed?: number
  errors?: number
  total?: number
  readsTotal?: number
}> {
  let offset = 0
  let readsTotal = 0
  let processed = 0
  let wrote = 0
  let removed = 0
  let errors = 0
  let remaining = 1
  let month = input.month
  let runId = ''
  let stall = 0
  let lastMark = ''
  for (let i = 0; i < 80; i += 1) {
    let result
    try {
      result = await rebuildKpiMonthNow({
        month: input.month,
        offset,
        maxClients: 10,
        forceUnlock: input.forceUnlock,
        runId: runId || undefined,
      })
    } catch (err) {
      const code = String((err as { code?: string })?.code || '')
      const msg = err instanceof Error ? err.message : ''
      if (/409|REBUILD_BUSY|уже идёт/i.test(`${code} ${msg}`)) {
        throw new Error('Пересчёт уже идёт в другой вкладке. Дождитесь «Готово» там.')
      }
      if (/423|MONTH_LOCKED|закрыт/i.test(`${code} ${msg}`)) throw err
      if (/504|502|503|не успел/i.test(`${code} ${msg}`) && i < 75) {
        await new Promise((r) => setTimeout(r, 1500))
        continue
      }
      throw err
    }
    runId = result.runId || runId
    processed = Number(result.processed) || processed
    wrote = Number(result.wrote) || wrote
    removed = Number(result.removed) || removed
    errors = Number(result.errors) || errors
    readsTotal = Number(result.readsTotal) || readsTotal
    remaining = Number(result.remaining) || 0
    month = result.month || month
    const next = Number(result.nextOffset)
    if (Number.isFinite(next)) offset = next
    input.onProgress?.({
      processed,
      wrote,
      remaining,
      month,
      total: result.total,
      removed,
      errors,
      status: result.status,
      readsTotal,
      timings: result.timings,
    })
    if (result.status === 'done' || (remaining <= 0 && result.phase === 'done')) {
      return {
        ok: true,
        month,
        processed,
        wrote,
        remaining: 0,
        removed,
        errors,
        total: result.total,
        readsTotal,
      }
    }
    const applied = (result as { applied?: number }).applied || 0
    const mark = `${result.phase || ''}:${processed}:${applied}:${result.status || ''}`
    if (result.status === 'listed') {
      stall = 0
    } else if (mark === lastMark) {
      stall += 1
    } else {
      stall = 0
    }
    lastMark = mark
    if (stall >= 2) {
      const bits = result.timings ? JSON.stringify(result.timings) : ''
      throw new Error(`Пересчёт не продвигается. ${bits}`)
    }
  }
  return { ok: true, month, processed, wrote, remaining, removed, errors, readsTotal }
}

/** Keep calling until every open lead for the month is processed. */
export async function runActivityAnalysisUntilDone(input?: {
  month?: string
  onProgress?: (info: { processed: number; remaining: number; month?: string }) => void
}): Promise<GroqActivityAnalysisResult> {
  const runStartedAt = new Date().toISOString()
  let processed = 0
  let errors = 0
  let lastError = ''
  let remaining = 0
  let month = input?.month
  let stuck = 0
  let quotaTries = 0
  let lastRemaining = -1
  let candidateIds: string[] | undefined

  for (let i = 0; i < 12; i += 1) {
    try {
      const result = await runActivityAnalysisNow({
        force: true,
        month: input?.month,
        runStartedAt,
        candidateIds,
        maxClients: 20,
        timeBudgetMs: 25000,
      })
      const batch = Number(result.processed) || 0
      processed += batch
      errors += Number(result.errors) || 0
      if (result.lastError) lastError = result.lastError
      remaining = Number(result.remaining) || 0
      if (result.candidateIds) candidateIds = result.candidateIds
      month = result.month || month
      input?.onProgress?.({ processed, remaining, month })
      if (remaining <= 0 && result.code !== 'QUOTA') {
        return { ok: true, month, processed, remaining: 0, errors, lastError: lastError || undefined }
      }
      const quota =
        result.code === 'QUOTA' || /Перегрузка|Quota|RESOURCE_EXHAUSTED/i.test(result.lastError || '')
      if (quota) {
        quotaTries += 1
        if (quotaTries >= 3) break
        await new Promise((r) => setTimeout(r, 4000))
        continue
      }
      quotaTries = 0
      if (remaining === lastRemaining && batch === 0) {
        stuck += 1
        if (stuck >= 2) break
      } else {
        stuck = 0
      }
      lastRemaining = remaining
      if (batch === 0) {
        stuck += 1
        if (stuck >= 2) break
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      const retry =
        /504|502|503|Quota|RESOURCE_EXHAUSTED|Перегрузка/i.test(lastError) ||
        /http\/504|http\/502/.test((err as Error & { code?: string }).code || '')
      if (retry && quotaTries < 3) {
        quotaTries += 1
        await new Promise((r) => setTimeout(r, 4000))
        continue
      }
      if (processed > 0) {
        return {
          ok: true,
          month,
          processed,
          remaining,
          errors,
          lastError,
        }
      }
      throw err
    }
  }

  return {
    ok: true,
    month,
    processed,
    remaining,
    errors,
    lastError: lastError || (remaining > 0 ? 'Прогон остановился раньше, чем все карточки' : undefined),
  }
}

/** Admin: test Groq prompt without saving an AI task. */
export async function runAiPromptTest(input: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
}): Promise<{ taskText: string; tokensUsed?: number }> {
  return adminApi('/api/ai-test-prompt', input)
}


export interface LeadShadowRunResult {
  ok: boolean
  status: 'done' | 'partial'
  complete: boolean
  runId: string
  month: string
  asOf: string
  phase: string
  incremental: boolean
  reads: number
  readsTotal: number
  writes: number
  slices: number
  counters: Record<string, number>
  needsStartCount: number
  needsStartIds: string[]
  needsPrevCount: number
  processed: number
  total: number | null
}

export interface LeadShadowEstimate {
  ok: boolean
  month: string
  asOf: string
  counts: { clients: number; history: number; states: number }
  leadsUpperBound: number
  reads: { ingest: number; stateScan: number; clientsAndStates: number; eventsPerLead: number; priorContracts?: number; total: number }
  runsOfLimit: number
  limitPerRun: number
  note: string
}

export interface LeadShadowHealth {
  ok: boolean
  everSucceeded: boolean
  stale: boolean
  hours: number | null
  lastSuccessAt: string | null
  lastMonth?: string
}

export interface StartCounterLead {
  id: string
  name: string
  stage: string
  assignedToName: string
  closed?: boolean
  start: { monthsCounted: number; inKpiMonth: boolean; contractCounted: boolean } | null
}

export interface StartCounterItem {
  clientId: string
  monthsCounted: number
  inKpiMonth: boolean
  contractCounted: boolean
}

/** Админ и начальник: теневой расчёт новых правил KPI-лидов (пишет только в lead_* и job_runs). */
export const leadShadow = {
  health: () => adminApi<LeadShadowHealth>('/api/lead-shadow', { action: 'health' }),
  estimate: (month: string) => adminApi<LeadShadowEstimate>('/api/lead-shadow', { action: 'estimate', month }),
  run: (month: string, runId?: string) =>
    adminApi<LeadShadowRunResult>('/api/lead-shadow', { action: 'run', month, runId }),
  startList: (afterId?: string | null) =>
    adminApi<{
      ok: boolean
      leads: StartCounterLead[]
      nextAfterId: string | null
      reads: number
      calculatedMonths?: string[]
    }>(
      '/api/lead-shadow',
      { action: 'start-list', afterId },
    ),
  startSave: (items: StartCounterItem[], confirmRecalc = false) =>
    adminApi<{ ok: boolean; saved: number; flaggedForRecalc: number }>('/api/lead-shadow', {
      action: 'start-save',
      items,
      confirmRecalc,
    }),
}

export interface LeadReviewEvent {
  kind: string
  strength: string
  date: string
  quote: string
}

export interface LeadReviewRow {
  clientId: string
  name: string
  month: string
  manager: { id: string | null; name: string; exact: boolean; note: string | null } | null
  category: 'fabric' | 'finished' | 'europe' | 'unset'
  qualified: boolean
  prevQualified: boolean
  review: string | null
  rule: string
  reason: string
  status: 'Активный' | 'Ждём клиента' | 'Пассивный' | 'На паузе' | 'Закрыт'
  paidMonths: number
  cycle: number
  events: LeadReviewEvent[]
  ignored: LeadReviewEvent[]
  ignoredCount: number
  stage: string | null
  waitStatus: string | null
  asOf: string
  manual: { decision: string; reason: string; by: string | null; byName: string; at: string } | null
  needsRecalc: boolean
  needsRecalcReason: string | null
}

export interface LeadReviewMeta {
  ok: boolean
  month: string
  calculated: boolean
  inProgress: boolean
  closed: boolean
  asOf: string | null
  finishedAt: string | null
  counters: Record<string, number> | null
  needsStart: { clientId: string; name: string; manager: string; stage: string }[]
  needsStartCount: number
  needsPrevCount: number
}

export type LeadDecisionKind = 'include' | 'exclude' | 'confirm_cycle'

export interface LeadReviewApi {
  meta: (month: string) => Promise<LeadReviewMeta>
  page: (month: string, afterId?: string | null) => Promise<{ rows: LeadReviewRow[]; nextAfterId: string | null }>
  decide: (input: {
    clientId: string
    month: string
    decision: LeadDecisionKind
    reason: string
  }) => Promise<{ ok: boolean; row: LeadReviewRow; recomputedMonths: number }>
}

/** Экран «Новый отбор»: данные идут через API, правила Firestore для него не нужны. */
export const leadReviewApi: LeadReviewApi = {
  meta: (month) => adminApi<LeadReviewMeta>('/api/lead-shadow', { action: 'review-meta', month }),
  page: (month, afterId) =>
    adminApi('/api/lead-shadow', { action: 'review-page', month, afterId: afterId || undefined }),
  decide: (input) => adminApi('/api/lead-shadow', { action: 'decide', ...input }),
}
