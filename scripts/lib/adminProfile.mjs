import { readFileSync } from 'node:fs'
import admin from 'firebase-admin'

/**
 * Профиль в users/{uid} пишется через Admin SDK: по правилам Firestore сотрудник не может
 * сам назначить себе роль admin/head или должность, поэтому клиентский SDK для этого не годится.
 * Ключ сервисного аккаунта: FIREBASE_SERVICE_ACCOUNT_JSON (как в Vercel) или файл
 * по пути FIREBASE_SERVICE_ACCOUNT_FILE.
 */
export function adminDb() {
  if (!admin.apps.length) {
    const raw =
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      (process.env.FIREBASE_SERVICE_ACCOUNT_FILE
        ? readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_FILE, 'utf8')
        : '')
    if (!raw) {
      console.error('Нужен FIREBASE_SERVICE_ACCOUNT_JSON или FIREBASE_SERVICE_ACCOUNT_FILE (ключ сервисного аккаунта).')
      process.exit(1)
    }
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) })
  }
  return admin.firestore()
}

export const serverTimestamp = () => admin.firestore.FieldValue.serverTimestamp()
