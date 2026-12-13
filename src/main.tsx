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

// Installable app (PWA). Only in production builds, so development always shows fresh code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`) })
}
