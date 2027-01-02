import type React from 'react'
import { createBrowserRouter } from 'react-router'
import { Bell, Building2, FileBarChart, Home, LayoutDashboard, Receipt, Settings as SettingsIcon, User, Users, Wallet, Wrench } from 'lucide-react'
import { AppShell, type NavItem } from './components/layout/AppShell'
import { RedirectIfSignedIn, RequireRole } from './auth/guards'
import RootRedirect from './auth/RootRedirect'
import Login from './pages/auth/Login'
import Signup from './pages/auth/Signup'
import ForgotPassword from './pages/auth/ForgotPassword'
import ResetPassword from './pages/auth/ResetPassword'
import AcceptInvite from './pages/auth/AcceptInvite'
import TenantLink from './pages/tenant/TenantLink'

// Code-split each screen so phones download only what they open.
const page = (load: () => Promise<{ default: React.ComponentType }>) => async () => ({ Component: (await load()).default })
import NotFound from './pages/NotFound'

const landlordNav: NavItem[] = [
  { to: '/app', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/app/properties', label: 'Properties', icon: Building2 },
  { to: '/app/tenants', label: 'Tenants', icon: Users },
  { to: '/app/payments', label: 'Payments & bills', icon: Wallet },
  { to: '/app/maintenance', label: 'Maintenance', icon: Wrench },
  { to: '/app/alerts', label: 'Alerts', icon: Bell },
  { to: '/app/reports', label: 'Reports', icon: FileBarChart },
  { to: '/app/settings', label: 'Settings', icon: SettingsIcon },
]
const landlordMobile = [landlordNav[0], landlordNav[1], landlordNav[2], landlordNav[3], landlordNav[4]].map((n) =>
  n.to === '/app/payments' ? { ...n, label: 'Bills' } : n,
)

const tenantNav: NavItem[] = [
  { to: '/portal', label: 'My rental', icon: Home, end: true },
  { to: '/portal/bills', label: 'My bills', icon: Receipt },
  { to: '/portal/payments', label: 'Payments', icon: Wallet },
  { to: '/portal/maintenance', label: 'Maintenance', icon: Wrench },
  { to: '/portal/profile', label: 'Profile', icon: User },
]

export const router = createBrowserRouter([
  { path: '/', element: <RootRedirect /> },
  {
    element: <RedirectIfSignedIn />,
    children: [
      { path: '/login', element: <Login /> },
      { path: '/signup', element: <Signup /> },
      { path: '/forgot-password', element: <ForgotPassword /> },
      { path: '/accept-invite', element: <AcceptInvite /> },
    ],
  },
  { path: '/t', element: <TenantLink /> },
  { path: '/reset-password', element: <ResetPassword /> },
  { path: '/welcome', element: <ResetPassword welcome /> },
  {
    path: '/app',
    element: <RequireRole role="landlord" />,
    children: [
      {
        element: <AppShell items={landlordNav} mobileItems={landlordMobile} areaLabel="Landlord" />,
        children: [
          { index: true, lazy: page(() => import('./pages/landlord/Overview')) },
          { path: 'properties', lazy: page(() => import('./pages/landlord/Properties')) },
          { path: 'properties/:propertyId', lazy: page(() => import('./pages/landlord/PropertyDetail')) },
          { path: 'units/:unitId', lazy: page(() => import('./pages/landlord/UnitDetail')) },
          { path: 'tenants', lazy: page(() => import('./pages/landlord/Tenants')) },
          { path: 'tenants/:tenantId', lazy: page(() => import('./pages/landlord/TenantDetail')) },
          { path: 'payments', lazy: page(() => import('./pages/landlord/billing/Billing')) },
          { path: 'receipts/:paymentId', lazy: async () => { const m = await import('./pages/ReceiptPage'); return { Component: () => <m.default backTo="/app/payments?tab=payments" backLabel="Payments" /> } } },
          { path: 'settlements/:occupancyId', lazy: page(() => import('./pages/landlord/Settlement')) },
          { path: 'maintenance', lazy: page(() => import('./pages/landlord/maintenance/Maintenance')) },
          { path: 'maintenance/:ticketId', lazy: page(() => import('./pages/landlord/maintenance/TicketDetail')) },
          { path: 'reports', lazy: page(() => import('./pages/landlord/Reports')) },
          { path: 'settings', lazy: page(() => import('./pages/landlord/Settings')) },
          { path: 'alerts', lazy: page(() => import('./pages/landlord/Alerts')) },
          { path: 'managers', lazy: page(() => import('./pages/landlord/Managers')) },
          { path: 'landlords', lazy: page(() => import('./pages/landlord/Landlords')) },
        ],
      },
    ],
  },
  {
    path: '/portal',
    element: <RequireRole role="tenant" />,
    children: [
      {
        element: <AppShell items={tenantNav} mobileItems={tenantNav} areaLabel="Tenant" />,
        children: [
          { index: true, lazy: page(() => import('./pages/tenant/MyRental')) },
          { path: 'bills', lazy: page(() => import('./pages/tenant/MyBills')) },
          { path: 'payments', lazy: page(() => import('./pages/tenant/MyPayments')) },
          { path: 'receipts/:paymentId', lazy: async () => { const m = await import('./pages/ReceiptPage'); return { Component: () => <m.default backTo="/portal/payments" backLabel="Payments" /> } } },
          { path: 'settlement/:occupancyId', lazy: page(() => import('./pages/tenant/MySettlement')) },
          { path: 'maintenance', lazy: page(() => import('./pages/tenant/MyRequests')) },
          { path: 'maintenance/:ticketId', lazy: page(() => import('./pages/tenant/MyRequest')) },
          { path: 'profile', lazy: page(() => import('./pages/tenant/Profile')) },
        ],
      },
    ],
  },
  { path: '*', element: <NotFound /> },
], { basename: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' })
