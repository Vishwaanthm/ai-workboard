/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

/**
 * The lesson videos are locked only when a build says so (VITE_VIDEO_GATE=true). A live build (one that signs learners
 * in with Cognito) that simply forgot the setting would ship the player without its lock and fail open, so it stops
 * here. Say it on purpose with VITE_VIDEO_GATE=true (locked) or VITE_VIDEO_GATE=false (no lock). Plain builds without
 * Cognito (local, tests, previews) are not affected.
 */
function requireVideoLockChoice(): Plugin {
  return {
    name: 'require-video-lock-choice',
    configResolved(config) {
      if (config.command !== 'build' || config.mode !== 'production') return
      const env = config.env as Record<string, string | undefined>
      const live = Boolean(env.VITE_COGNITO_DOMAIN?.trim() && env.VITE_COGNITO_CLIENT_ID?.trim())
      if (live && !['true', 'false'].includes((env.VITE_VIDEO_GATE ?? '').trim())) {
        throw new Error(
          'This build signs learners in with Cognito but VITE_VIDEO_GATE is not set. Set VITE_VIDEO_GATE=true to lock ' +
            'the lesson videos, or VITE_VIDEO_GATE=false to build without the lock on purpose.',
        )
      }
    },
  }
}

export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  plugins: [react(), tailwindcss(), requireVideoLockChoice()],
  build: { manifest: true },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
  },
})
