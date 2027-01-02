import {
  collection,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
  type Query,
  type QuerySnapshot,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore'
import { db } from '@/firebase/config'
import { monthEndDay, monthStartDay, prevMonthOf } from '@/utils/presentationReport'
import type { ReportEvent } from '@/utils/presentationReport'
import type { Client } from '@/types/client.types'

const PAGE = 500

export interface LoadedReportData {
  month: string
  clients: Client[]
  events: ReportEvent[]
  reads: number
  loadedAt: number
}

function tashkentStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00+05:00`)
}

async function readAll(
  name: string,
  constraints: QueryConstraint[],
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const out: QueryDocumentSnapshot<DocumentData>[] = []
  let last: QueryDocumentSnapshot<DocumentData> | null = null
  for (;;) {
    const q: Query<DocumentData> = query(
      collection(db, name),
      ...constraints,
      ...(last ? [startAfter(last)] : []),
      limit(PAGE),
    )
    const snap: QuerySnapshot<DocumentData> = await getDocs(q)
    out.push(...snap.docs)
    if (snap.docs.length < PAGE) break
    last = snap.docs[snap.docs.length - 1]
  }
  return out
}

function toEvent(d: QueryDocumentSnapshot<DocumentData>): ReportEvent {
  const x = d.data()
  const ts = x.createdAt as { toMillis?: () => number } | null | undefined
  return {
    id: d.id,
    clientId: String(x.clientId || ''),
    type: String(x.type || ''),
    text: String(x.text || ''),
    fromStage: x.fromStage ? String(x.fromStage) : null,
    toStage: x.toStage ? String(x.toStage) : null,
    authorId: String(x.authorId || ''),
    createdMs: typeof ts?.toMillis === 'function' ? ts.toMillis() : null,
    sentDate: x.sentDate ? String(x.sentDate) : null,
  }
}

/**
 * Читает всю базу клиентов, все смены стадий (нужны для среза на дату)
 * и остальные записи Истории за окно «предыдущий месяц + выбранный месяц».
 */
export async function loadPresentationReportData(month: string): Promise<LoadedReportData> {
  const from = tashkentStartMs(monthStartDay(prevMonthOf(month)))
  const to = tashkentStartMs(monthEndDay(month)) + 86_400_000

  const [clientDocs, stageDocs, windowDocs] = await Promise.all([
    readAll('clients', [orderBy(documentId())]),
    readAll('client_history', [where('type', '==', 'stage_change'), orderBy(documentId())]),
    readAll('client_history', [
      where('createdAt', '>=', Timestamp.fromMillis(from)),
      where('createdAt', '<', Timestamp.fromMillis(to)),
      orderBy('createdAt'),
    ]),
  ])

  const byId = new Map<string, ReportEvent>()
  for (const d of stageDocs) byId.set(d.id, toEvent(d))
  for (const d of windowDocs) byId.set(d.id, toEvent(d))

  return {
    month,
    clients: clientDocs.map((d) => ({ id: d.id, ...d.data() }) as Client),
    events: [...byId.values()],
    reads: clientDocs.length + stageDocs.length + windowDocs.length,
    loadedAt: Date.now(),
  }
}
