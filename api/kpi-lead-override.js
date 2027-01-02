import { createRequire } from 'node:module'
import admin from 'firebase-admin'

export const maxDuration = 30

const require = createRequire(import.meta.url)
const { applyKpiOverride, isQuotaError, quotaErrorMessage } = require('../functions/kpiOverride.js')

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

async function assertAdmin(req) {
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
  if (data.role !== 'admin') {
    const err = new Error('Только администратор')
    err.status = 403
    throw err
  }
  return { uid: decoded.uid, name: data.name || data.displayName || decoded.email || '' }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  try {
    initAdmin()
    const caller = await assertAdmin(req)
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}
    const result = await applyKpiOverride(admin.firestore(), {
      action: String(body.action || ''),
      clientId: String(body.clientId || ''),
      month: String(body.month || ''),
      logId: String(body.logId || '').trim(),
      adminUid: caller.uid,
      adminName: caller.name,
    })
    return res.status(200).json(result)
  } catch (err) {
    console.error('kpi-lead-override', err)
    const quota = isQuotaError(err)
    return res.status(quota ? 429 : err.status || 500).json({
      error: quota ? quotaErrorMessage() : err.message || 'Не удалось изменить KPI-лид',
      code: quota ? 'QUOTA_EXCEEDED' : err.code || 'OVERRIDE_ERROR',
    })
  }
}
