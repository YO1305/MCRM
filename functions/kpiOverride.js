const { FieldValue } = require('firebase-admin/firestore')
const { leadCategories, KPI_RULES_VERSION } = require('../shared/kpiRules.cjs')
const { monthIsLocked, quotaErrorMessage, isQuotaError } = require('./kpiQualifier.js')

const MANUAL_INCLUDE_REASON = 'Засчитан вручную админом'
const MANUAL_EXCLUDE_REASON = 'Снят из KPI вручную админом'

function logDocId(clientId, month) {
  return `kl_${clientId}_${month}`
}

function fail(status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

async function monthLogs(db, clientId, month, extraLogId) {
  const refs = new Map()
  const named = db.collection('kpi_lead_log').doc(logDocId(clientId, month))
  refs.set(named.id, named)
  if (extraLogId && extraLogId !== named.id) {
    refs.set(extraLogId, db.collection('kpi_lead_log').doc(extraLogId))
  }
  const snap = await db
    .collection('kpi_lead_log')
    .where('clientId', '==', clientId)
    .where('month', '==', month)
    .limit(20)
    .get()
  snap.docs.forEach((doc) => refs.set(doc.id, doc.ref))
  return [...refs.values()]
}

/**
 * Ручной зачёт / снятие лида за месяц.
 * Строка в kpi_lead_log с source:'admin' + флаги kpiManual* на клиенте.
 * Пересчёт месяца такие строки не трогает и вручную снятых не возвращает.
 */
async function applyKpiOverride(db, input) {
  const { action, clientId, month, adminUid, adminName, logId } = input
  if (!clientId || !/^\d{4}-\d{2}$/.test(String(month || ''))) {
    throw fail(400, 'BAD_REQUEST', 'Нужны clientId и месяц YYYY-MM')
  }
  if (action !== 'include' && action !== 'exclude') {
    throw fail(400, 'BAD_REQUEST', 'action: include или exclude')
  }
  if (await monthIsLocked(db, month)) {
    throw fail(
      409,
      'MONTH_LOCKED',
      `Месяц ${month} закрыт. Откройте месяц кнопкой «Открыть месяц», затем повторите.`,
    )
  }

  const clientRef = db.collection('clients').doc(clientId)
  const clientSnap = await clientRef.get()
  if (!clientSnap.exists) throw fail(404, 'CLIENT_NOT_FOUND', 'Клиент не найден')
  const client = { id: clientSnap.id, ...clientSnap.data() }
  const refs = await monthLogs(db, clientId, month, logId)
  const batch = db.batch()

  if (action === 'exclude') {
    refs.forEach((ref) => batch.delete(ref))
    batch.update(clientRef, {
      kpiQualified: false,
      kpiQualifiedMonth: month,
      kpiQualificationReason: MANUAL_EXCLUDE_REASON,
      kpiSignificantMoments: 0,
      kpiRulesVersion: KPI_RULES_VERSION,
      kpiManualIncluded: false,
      kpiManualMonth: month,
      kpiOverrideBy: adminUid,
      kpiOverrideAt: FieldValue.serverTimestamp(),
      kpiQualifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    await batch.commit()
    return { ok: true, action, month }
  }

  const cats = leadCategories(client)
  const ref = db.collection('kpi_lead_log').doc(logDocId(clientId, month))
  refs.forEach((other) => {
    if (other.id !== ref.id) batch.delete(other)
  })
  batch.set(
    ref,
    {
      clientId,
      clientName: client.name || '',
      assignedTo: client.assignedTo || '',
      assignedToName: client.assignedToName || '',
      category: cats[0] || 'unset',
      categories: cats,
      country: client.country || null,
      month,
      significantMoments: 3,
      reason: MANUAL_INCLUDE_REASON,
      failReason: '',
      rulesVersion: KPI_RULES_VERSION,
      source: 'admin',
      overrideBy: adminUid,
      overrideByName: adminName || '',
      overrideAt: FieldValue.serverTimestamp(),
      qualifiedAt: FieldValue.serverTimestamp(),
      fixedAt: FieldValue.serverTimestamp(),
      stage: client.stage || '',
    },
    { merge: true },
  )
  batch.set(
    clientRef,
    {
      kpiQualified: true,
      kpiQualifiedMonth: month,
      kpiQualificationReason: MANUAL_INCLUDE_REASON,
      kpiSignificantMoments: 3,
      kpiRulesVersion: KPI_RULES_VERSION,
      kpiManualIncluded: true,
      kpiManualMonth: month,
      kpiOverrideBy: adminUid,
      kpiOverrideAt: FieldValue.serverTimestamp(),
      kpiQualifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  )
  await batch.commit()
  return { ok: true, action, month, categories: cats }
}

module.exports = {
  applyKpiOverride,
  MANUAL_INCLUDE_REASON,
  MANUAL_EXCLUDE_REASON,
  isQuotaError,
  quotaErrorMessage,
}
