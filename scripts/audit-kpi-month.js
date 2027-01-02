#!/usr/bin/env node
/**
 * Read-only audit: kpi_lead_log vs evaluateLeadMonth.
 * Usage: node --env-file=.env.local scripts/audit-kpi-month.js 2026-11
 */
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const admin = require('firebase-admin')
const { evaluateLeadMonth, KPI_RULES_VERSION, tashkentDay } = require('../shared/kpiRules.cjs')

const month = String(process.argv[2] || '').trim()
if (!/^\d{4}-\d{2}$/.test(month)) {
  console.error('Usage: node scripts/audit-kpi-month.js YYYY-MM')
  process.exit(1)
}

function init() {
  if (admin.apps.length) return
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  if (!raw) {
    console.error('FIREBASE_SERVICE_ACCOUNT_JSON is not set')
    process.exit(1)
  }
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) })
}

function csvCell(v) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`
}

async function loadHistory(db, clientId) {
  const snap = await db.collection('client_history').where('clientId', '==', clientId).limit(400).get()
  return snap.docs.map((d) => {
    const data = d.data() || {}
    return {
      date: tashkentDay(data.createdAt),
      type: data.type || '',
      text: data.text || '',
      createdAt: data.createdAt,
      fromStage: data.fromStage || null,
      toStage: data.toStage || null,
    }
  })
}

async function main() {
  init()
  const db = admin.firestore()
  const logs = await db.collection('kpi_lead_log').where('month', '==', month).get()
  const rows = [['client', 'category', 'journal_steps', 'journal_days', 'journal_kinds', 'journal_reason', 'live_qualified', 'live_steps', 'live_days', 'live_kinds', 'live_reason', 'match']]
  const was = { fabric: 0, finished: 0, europe: 0, total: logs.size }
  const will = { fabric: 0, finished: 0, europe: 0, total: 0 }

  for (const doc of logs.docs) {
    const log = doc.data() || {}
    const cats = log.categories?.length ? log.categories : log.category ? [log.category] : []
    for (const c of cats) {
      if (c === 'fabric' || c === 'finished' || c === 'europe') was[c] += 1
    }
    const clientSnap = await db.collection('clients').doc(log.clientId).get()
    const client = clientSnap.exists ? { id: clientSnap.id, ...clientSnap.data() } : { id: log.clientId, name: log.clientName }
    let history = []
    try {
      history = await loadHistory(db, log.clientId)
    } catch (err) {
      history = []
      client._err = err.message
    }
    const live = evaluateLeadMonth(client, history, month, {
      today: new Date(),
      historyError: Boolean(client._err),
    })
    if (live.qualified) {
      will.total += 1
      for (const c of live.categories || []) {
        if (c === 'fabric' || c === 'finished' || c === 'europe') will[c] += 1
      }
    }
    const match = Boolean(live.qualified) === true
    rows.push([
      log.clientName || log.clientId,
      cats.join('+'),
      log.steps ?? log.significantMoments,
      log.days,
      log.kinds,
      log.reason || '',
      live.qualified,
      live.steps,
      live.days,
      live.kinds,
      live.reason,
      match,
    ])
    console.log(
      `${log.clientName} | ${cats.join('+')} | journal ${log.steps}/${log.days}/${log.kinds} | live ${live.qualified} ${live.steps}/${live.days}/${live.kinds} | ${match ? 'OK' : 'DIFF'}`,
    )
  }

  const csv = rows.map((r) => r.map(csvCell).join(',')).join('\n')
  const out = `audit-kpi-${month}.csv`
  writeFileSync(out, csv)
  console.log('\nrulesVersion', KPI_RULES_VERSION)
  console.log('was', was)
  console.log('will (among current journal rows that still pass)', will)
  console.log('wrote', out)
  console.log('До выплаты ноября по текущим цифрам не идём — сначала подтверждение начальника.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
