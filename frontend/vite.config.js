/// <reference types="vitest" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dirname = path.dirname(fileURLToPath(import.meta.url))

function requireStagingBackend() {
  return {
    name: 'require-isolated-preview-backend',
    apply: 'build',
    configResolved({ mode, envDir }) {
      if (process.env.VERCEL_ENV !== 'preview' && process.env.BALANCEBOOK_STAGING !== '1') return
      const env = loadEnv(mode, envDir)
      const api = new URL(env.VITE_API_BASE_URL || 'invalid:', 'https://invalid.invalid')
      const socket = new URL(env.VITE_SOCKET_URL || 'invalid:', 'https://invalid.invalid')
      const liveHosts = new Set(['balancebook-l2nt.onrender.com', 'balance-book-five.vercel.app', 'invalid.invalid'])
      if (api.protocol !== 'https:' || socket.protocol !== 'https:' || api.pathname !== '/api/v1'
        || liveHosts.has(api.hostname) || liveHosts.has(socket.hostname) || socket.origin !== api.origin) {
        throw new Error('Preview requires VITE_API_BASE_URL and VITE_SOCKET_URL for the same isolated HTTPS staging backend')
      }
    },
  }
}

export default defineConfig({
  plugins: [requireStagingBackend(), react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:5000',
      '/uploads': 'http://localhost:5000',
      '/socket.io': {
        target: 'http://localhost:5000',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules[\\/]react-router(?:-dom)?[\\/]/.test(id)) return 'router'
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.js'],
    include: ['src/**/*.test.{js,jsx}'],
    restoreMocks: true,
    server: {
      deps: {
        // RTKQ must run through Vite's transform pipeline: externalized CJS
        // resolves '@reduxjs/toolkit/query/react' to the hook-less core build.
        inline: ['@reduxjs/toolkit', '@reduxjs/toolkit/query', '@reduxjs/toolkit/query/react'],
      },
    },
  },
})
