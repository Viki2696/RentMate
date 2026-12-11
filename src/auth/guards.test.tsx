import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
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
    auth.value = { ...base, session: {}, profile: { role: 'tenant' } }
    renderAt('/app')
    expect(await screen.findByText('tenant home')).toBeInTheDocument()
    expect(screen.queryByText('landlord home')).not.toBeInTheDocument()
  })
  it('keeps a landlord out of the tenant portal', async () => {
    auth.value = { ...base, session: {}, profile: { role: 'landlord' } }
    renderAt('/portal')
    expect(await screen.findByText('landlord home')).toBeInTheDocument()
  })
})
