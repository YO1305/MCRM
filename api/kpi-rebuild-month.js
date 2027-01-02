import { createRequire } from 'node:module'
import admin from 'firebase-admin'

export const maxDuration = 60

const require = createRequire(import.meta.url)
const {
  rebuildKpiMonth,
  lockKpiMonth,
  monthIsLocked,
  isQuotaError,
  quotaErrorMessage,
} = require('../functions/kpiQualifier.js')

function initAdmin() {
  if (admin.apps.length) return admin.app()
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  if (!raw) {
    const err = new Error('FIREBASE_SERVICE_ACCOUNT_JSON не задан в Vercel')
    err.code = 'NO_SERVICE_ACCOUNT'
    throw err
  }
  return admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw)),
  })
}

async function assertCaller(req) {
  const authHeader = req.headers.authorization || ''
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
  if (!bearer) {
    const err = new Error('Нужно войти в систему')
    err.status = 401
    throw err
  }
  const decoded = await admin.auth().verifyIdToken(bearer)
  const callerSnap = await admin.firestore().collection('users').doc(decoded.uid).get()
  const data = callerSnap.exists ? callerSnap.data() || {} : {}
  if (data.role !== 'admin' && data.role !== 'head' && data.position !== 'head') {
    const err = new Error('Только администратор или начальник')
    err.status = 403
    throw err
  }
  return { uid: decoded.uid, role: data.role }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const timings = { t0: Date.now() }
  try {
    initAdmin()
  } catch (err) {
    return res.status(503).json({ error: err.message || 'Service account not configured' })
  }

  try {
    const caller = await assertCaller(req)
    timings.auth = Date.now() - timings.t0
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}
    const month = String(body.month || '').trim()
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: 'Укажите месяц YYYY-MM' })
    }
    const db = admin.firestore()
    if (body.action === 'lock' || body.action === 'unlock') {
      if (caller.role !== 'admin') {
        return res.status(403).json({ error: 'Закрыть месяц может только админ' })
      }
      const result = await lockKpiMonth(db, month, caller.uid, body.action === 'lock')
      return res.status(200).json(result)
    }
    if (body.action === 'status') {
      const locked = await monthIsLocked(db, month)
      return res.status(200).json({ ok: true, month, locked })
    }
    const asked = Number(body.maxClients) || 10
    const result = await rebuildKpiMonth(db, month, {
      maxClients: Math.min(20, Math.max(1, asked)),
      offset: Number(body.offset) || 0,
      runId: body.runId || '',
      uid: caller.uid,
      forceUnlock: Boolean(body.forceUnlock) && caller.role === 'admin',
    })
    return res.status(200).json({ ...result, timings: { ...timings, ...(result.timings || {}) } })
  } catch (err) {
    const quota = isQuotaError(err) || err.code === 'QUOTA_EXCEEDED'
    const status = quota ? 429 : err.status || 500
    return res.status(status).json({
      error: quota ? (err.code === 'QUOTA_EXCEEDED' ? err.message : quotaErrorMessage()) : err.message || 'Ошибка пересчёта KPI',
      code: quota ? 'QUOTA_EXCEEDED' : err.code || '',
      runId: err.runId || undefined,
      reads: err.reads,
      timings: { auth: timings.auth, total: Date.now() - timings.t0, reads: err.reads },
    })
  }
}
