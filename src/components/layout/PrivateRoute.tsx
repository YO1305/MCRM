import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'

export function PrivateRoute() {
  const { user, realUser, loading, signOut } = useAuth()

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (realUser && realUser.isActive === false) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-center">
        <p className="text-base font-medium text-text">Доступ ожидает подтверждения администратора</p>
        <p className="max-w-sm text-sm text-muted">
          Ваш профиль создан, но ещё не включён. Когда администратор включит его, обновите страницу.
        </p>
        <button
          type="button"
          onClick={() => void signOut()}
          className="rounded-lg border border-border px-4 py-2 text-sm text-text"
        >
          Выйти
        </button>
      </div>
    )
  }

  return <Outlet />
}
