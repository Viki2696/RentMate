import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import './index.css'
import { AuthProvider } from './auth/AuthProvider'
import { isConfigured } from './lib/env'
import { router } from './router'
import SetupRequired from './pages/SetupRequired'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isConfigured ? (
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    ) : (
      <SetupRequired />
    )}
  </StrictMode>,
)
