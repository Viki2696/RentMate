import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // BASE_PATH lets the app live in a sub-folder (GitHub Pages serves it at /RentMate/).
  base: process.env.BASE_PATH || '/',
  plugins: [react(), tailwindcss()],
  // Screens are code-split. Libraries go in their own files so an app update does not
  // make phones download them again.
  build: {
    chunkSizeWarningLimit: 400,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('@supabase')) return 'supabase'
          if (/react-hook-form|zod|@hookform/.test(id)) return 'forms'
          if (/react-router|react-dom|scheduler|[\\/]react[\\/]/.test(id)) return 'react'
          return 'vendor'
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    exclude: ['e2e/**', 'node_modules/**'],
  },
})
