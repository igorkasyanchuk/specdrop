import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const api = 'http://localhost:3000'
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': api, '/files': api, '/skill': api, '/install.sh': api } },
  test: {
    projects: [
      { extends: true, test: { name: 'server', include: ['server/**/*.test.ts'], environment: 'node' } },
      { extends: true, test: { name: 'web', include: ['web/**/*.test.{ts,tsx}'], environment: 'jsdom', setupFiles: ['web/test-setup.ts'] } },
    ],
    coverage: {
      provider: 'v8',
      include: ['server/**/*.ts', 'web/**/*.{ts,tsx}'],
      exclude: ['**/*.test.*', 'web/test-setup.ts', 'server/index.ts'],
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 80 },
    },
  },
})
