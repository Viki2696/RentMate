import { useEffect, useState, type ComponentType } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import { Bell, ChevronsLeft, ChevronsRight, Home, LogOut, Menu, X } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { countUnseenAlerts } from '../../services/alerts'
import { cx } from '../ui'

export interface NavItem {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  end?: boolean
  badge?: string
}

/** New alerts for a landlord or manager, refreshed every minute while the app is on screen. */
function useUnseenAlerts(on: boolean): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!on) return
    const check = () => { if (document.visibilityState === 'visible') countUnseenAlerts().then(setCount, () => undefined) }
    const seen = () => setCount(0)
    check()
    const timer = setInterval(check, 60_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('rentmate-alerts-seen', seen)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); window.removeEventListener('rentmate-alerts-seen', seen) }
  }, [on])
  return count
}

/**
 * Responsive shell: collapsible sidebar on desktop; bottom navigation plus a
 * slide-in drawer on mobile.
 */
export function AppShell({ items, mobileItems, areaLabel }: { items: NavItem[]; mobileItems: NavItem[]; areaLabel: string }) {
  const { profile, signOut } = useAuth()
  const landlordSide = profile?.role === 'landlord' || profile?.role === 'manager'
  const unseen = useUnseenAlerts(landlordSide)
  const [collapsed, setCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const location = useLocation()
  const [lastPath, setLastPath] = useState(location.pathname)
  if (lastPath !== location.pathname) {
    setLastPath(location.pathname)
    setDrawerOpen(false)
  }

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    cx(
      'flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium',
      isActive ? 'bg-brand-50 text-brand-800' : 'text-slate-700 hover:bg-slate-100',
    )

  const navList = (compact: boolean) => (
    <ul className="space-y-1">
      {items.map((item) => (
        <li key={item.to}>
          <NavLink to={item.to} end={item.end} className={linkClass} title={compact ? item.label : undefined}>
            <item.icon className="size-5 shrink-0" aria-hidden />
            {!compact && <span className="flex-1">{item.label}</span>}
            {item.to === '/app/alerts' && unseen > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{unseen > 99 ? '99+' : unseen}</span>}
            {!compact && item.badge && <span className="text-[10px] font-normal text-slate-400">{item.badge}</span>}
          </NavLink>
        </li>
      ))}
    </ul>
  )

  const userBlock = (compact: boolean) => (
    <div className="border-t border-slate-200 p-3">
      {!compact && (
        <div className="mb-2 px-1">
          <p className="truncate text-sm font-medium">{profile?.full_name || 'My account'}</p>
          <p className="text-xs capitalize text-slate-500">{profile?.role}</p>
        </div>
      )}
      <button
        type="button"
        onClick={() => void signOut()}
        className="flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
        title="Sign out"
      >
        <LogOut className="size-5" aria-hidden />
        {!compact && 'Sign out'}
      </button>
    </div>
  )

  return (
    <div className="min-h-dvh lg:flex">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:p-2">
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside
        className={cx(
          'sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-slate-200 bg-white lg:flex',
          collapsed ? 'w-18' : 'w-64',
        )}
        aria-label={`${areaLabel} navigation`}
      >
        <div className="flex h-16 items-center justify-between px-4">
          {!collapsed && <Brand />}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronsRight className="size-5" /> : <ChevronsLeft className="size-5" />}
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-2">{navList(collapsed)}</nav>
        {userBlock(collapsed)}
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 lg:hidden">
        <Brand />
        <div className="flex items-center gap-1">
          {landlordSide && (
            <Link to="/app/alerts" className="relative rounded p-2 text-slate-600 hover:bg-slate-100" aria-label={unseen > 0 ? `Alerts, ${unseen} new` : 'Alerts'}>
              <Bell className="size-5" />
              {unseen > 0 && <span className="absolute right-0 top-0 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">{unseen > 99 ? '99+' : unseen}</span>}
            </Link>
          )}
          <button type="button" onClick={() => setDrawerOpen(true)} className="rounded p-2 text-slate-600 hover:bg-slate-100" aria-label="Open menu">
            <Menu className="size-5" />
          </button>
        </div>
      </header>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setDrawerOpen(false)} />
          <div className="absolute inset-y-0 right-0 flex w-72 max-w-[85%] flex-col bg-white shadow-xl">
            <div className="flex h-14 items-center justify-between px-4">
              <span className="font-semibold">Menu</span>
              <button type="button" onClick={() => setDrawerOpen(false)} className="rounded p-2 hover:bg-slate-100" aria-label="Close menu">
                <X className="size-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3">{navList(false)}</nav>
            {userBlock(false)}
          </div>
        </div>
      )}

      <main id="main" className="min-w-0 flex-1 px-4 pb-24 pt-5 sm:px-6 lg:px-10 lg:pb-10 lg:pt-8">
        <div className="mx-auto max-w-6xl">
          <Outlet />
        </div>
      </main>

      {/* Mobile bottom navigation */}
      <nav
        className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden"
        aria-label={`${areaLabel} quick navigation`}
      >
        <ul className="grid" style={{ gridTemplateColumns: `repeat(${mobileItems.length}, minmax(0, 1fr))` }}>
          {mobileItems.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cx('flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', isActive ? 'text-brand-700' : 'text-slate-500')
                }
              >
                <item.icon className="size-5" aria-hidden />
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}

export function Brand() {
  return (
    <span className="flex items-center gap-2 text-lg font-semibold text-brand-800">
      <span className="grid size-8 place-items-center rounded-lg bg-brand-700 text-white">
        <Home className="size-4" aria-hidden />
      </span>
      RentMate
    </span>
  )
}
