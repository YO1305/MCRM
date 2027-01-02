import type { Position, Role, User } from '@/types/user.types'

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Администратор',
  head: 'Глава отдела',
  employee: 'Сотрудник',
  viewer: 'Наблюдатель',
}

export const ROLE_HINTS: Record<Role, string> = {
  admin: 'Полный доступ. Может добавлять людей и менять настройки.',
  head: 'Начальник отдела: видит воронку, KPI, команду. Не удаляет базу и не заводит логины.',
  employee: 'Работает в CRM по своей должности.',
  viewer: 'Только смотрит. Карточки, KPI, отчёты — без правок.',
}

export function isHeadUser(user: Pick<User, 'role' | 'position'> | null | undefined): boolean {
  if (!user) return false
  return user.role === 'head' || user.position === 'head'
}

export function isViewerUser(user: Pick<User, 'role' | 'position'> | null | undefined): boolean {
  if (!user) return false
  return user.role === 'viewer' || user.position === 'viewer'
}

export function canWriteData(user: Pick<User, 'role' | 'position'> | null | undefined): boolean {
  return Boolean(user) && !isViewerUser(user)
}

export function normalizeRole(role: string | undefined | null): Role {
  if (role === 'admin' || role === 'head' || role === 'viewer' || role === 'employee') return role
  return 'employee'
}

export function positionForRole(role: Role, position: Position): Position {
  if (role === 'head') return 'head'
  if (role === 'viewer') return 'viewer'
  return position
}
