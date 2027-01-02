import { createRequire } from 'node:module'
import admin from 'firebase-admin'

export const maxDuration = 60

const require = createRequire(import.meta.url)
const {
  runLeadMonth,
  estimateLeadMonth,
  saveStartCounters,
  listStartCandidates,
  leadJobHealth,
  notifyStaleLeadJob,
  saveManualDecision,
  reviewMeta,
  reviewPage,
  isQuotaError,
} = require('../functions/leadShadow.js')

function initAdmin() {
  if (admin.apps.length) return admin.app()
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  if (!raw) {
    const err = new Error('FIREBASE_SERVICE_ACCOUNT_JSON не задан в Vercel')
    err.status = 503
    throw err
  }
  return admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) })
}

/** Только админ и начальник, проверка по профилю в базе на сервере. */
async function assertCaller(req) {
  const header = req.headers.authorization || ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!bearer) {
    const err = new Error('Нужно войти в систему')
    err.status = 401
    throw err
  }
  const decoded = await admin.auth().verifyIdToken(bearer)
  const snap = await admin.firestore().collection('users').doc(decoded.uid).get()
  const data = snap.exists ? snap.data() || {} : {}
  const allowed = data.role === 'admin' || data.role === 'head' || data.position === 'head'
  if (!allowed || data.isActive === false) {
    const err = new Error('Только администратор или начальник')
    err.status = 403
    throw err
  }
  return { uid: decoded.uid, name: data.name || '' }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  try {
    initAdmin()
  } catch (err) {
    return res.status(err.status || 503).json({ ok: false, error: err.message })
  }

  try {
    const caller = await assertCaller(req)
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}
    const db = admin.firestore()
    const action = String(body.action || '')

    if (action === 'health') {
      const health = await leadJobHealth(db)
      const notify = await notifyStaleLeadJob(db, health)
      return res.status(200).json({ ...health, notified: notify.notified })
    }
    if (action === 'estimate') {
      return res.status(200).json(await estimateLeadMonth(db, String(body.month || ''), { asOf: body.asOf }))
    }
    if (action === 'start-list') {
      return res.status(200).json(await listStartCandidates(db, { afterId: body.afterId, limit: body.limit }))
    }
    if (action === 'start-save') {
      return res.status(200).json(await saveStartCounters(db, { items: body.items, uid: caller.uid, confirmRecalc: Boolean(body.confirmRecalc) }))
    }
    if (action === 'review-meta') {
      return res.status(200).json(await reviewMeta(db, { month: String(body.month || '') }))
    }
    if (action === 'review-page') {
      return res
        .status(200)
        .json(await reviewPage(db, { month: String(body.month || ''), afterId: body.afterId, limit: body.limit }))
    }
    if (action === 'decide') {
      return res.status(200).json(
        await saveManualDecision(db, {
          clientId: String(body.clientId || ''),
          month: String(body.month || ''),
          decision: String(body.decision || ''),
          reason: String(body.reason || ''),
          uid: caller.uid,
          userName: caller.name,
        }),
      )
    }
    if (action === 'run') {
      const result = await runLeadMonth(db, {
        month: String(body.month || ''),
        asOf: body.asOf ? String(body.asOf) : undefined,
        runId: body.runId ? String(body.runId) : undefined,
        uid: caller.uid,
        deadlineMs: Date.now() + 45000,
      })
      return res.status(200).json(result)
    }
    return res.status(400).json({ ok: false, error: 'Неизвестное действие' })
  } catch (err) {
    const quota = isQuotaError(err)
    const status = quota ? 429 : err.status || 500
    console.error('lead-shadow', err)
    return res.status(status).json({
      ok: false,
      error: quota
        ? 'Лимит чтений Firestore. Расчёт остановлен, нажмите «Запустить» позже — он продолжится с того же места.'
        : err.message || 'Ошибка расчёта',
      code: quota ? 'QUOTA_EXCEEDED' : err.code || 'LEAD_SHADOW_ERROR',
      runId: err.runId,
      reads: err.reads,
    })
  }
}
