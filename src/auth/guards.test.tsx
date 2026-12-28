import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
afterEach(cleanup)
import { createMemoryRouter, RouterProvider } from 'react-router'
import { RequireRole } from './guards'

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('./AuthProvider', () => ({ useAuth: () => auth.value }))

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <p>login page</p> },
      { path: '/app', element: <RequireRole role="landlord" />, children: [{ index: true, element: <p>landlord home</p> }] },
      { path: '/portal', element: <RequireRole role="tenant" />, children: [{ index: true, element: <p>tenant home</p> }] },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
}

const base = { loading: false, profileError: null, signOut: vi.fn(), refreshProfile: vi.fn() }

describe('RequireRole', () => {
  it('sends signed-out users to login', async () => {
    auth.value = { ...base, session: null, profile: null }
    renderAt('/app')
    expect(await screen.findByText('login page')).toBeInTheDocument()
  })
  it('keeps a tenant out of the landlord area', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'tenant', access_status: 'approved', tenant_login_status: 'approved' } }
    renderAt('/app')
    expect(await screen.findByText('tenant home')).toBeInTheDocument()
    expect(screen.queryByText('landlord home')).not.toBeInTheDocument()
  })
  it('lets an active manager into the landlord area', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'manager', access_status: 'approved', manager: { owner_name: 'Ravi', active: true, can_delete_tenants: false } } }
    renderAt('/app')
    expect(await screen.findByText('landlord home')).toBeInTheDocument()
  })
  it('keeps a manager without access out', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'manager', access_status: 'approved', manager: { owner_name: 'Ravi', active: false, can_delete_tenants: false } } }
    renderAt('/app')
    expect(await screen.findByText('No access right now')).toBeInTheDocument()
  })
  it('keeps a landlord out of the tenant portal', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'landlord', access_status: 'approved' } }
    renderAt('/portal')
    expect(await screen.findByText('landlord home')).toBeInTheDocument()
  })
  it('holds a landlord who is not approved yet at the waiting screen', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'landlord', access_status: 'pending' } }
    renderAt('/app')
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument()
    expect(screen.queryByText('landlord home')).not.toBeInTheDocument()
  })
  it('holds a tenant until their landlord approves the login', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'tenant', access_status: 'approved', tenant_login_status: 'pending' } }
    renderAt('/portal')
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument()
    expect(screen.queryByText('tenant home')).not.toBeInTheDocument()
  })
  it('tells a blocked account it was not approved', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'tenant', access_status: 'approved', tenant_login_status: 'rejected' } }
    renderAt('/portal')
    expect(await screen.findByText('Access not approved')).toBeInTheDocument()
  })
})
