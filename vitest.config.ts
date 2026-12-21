import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    exclude: [...configDefaults.exclude, 'server/**', '.codex/**', '.tmp/**'],
    environment: 'jsdom',
    testTimeout: 20000,
    hookTimeout: 20000,
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/domain/**/*.ts', 'src/lib/**/*.ts'],
      // Browser-only rendering and the standalone Node entrypoint are covered by
      // the build/smoke checks; keep the threshold meaningful for domain/API code.
      exclude: ['server/**', 'src/**/*.test.ts', 'src/**/*.test.tsx', 'src/main.tsx', 'src/domain/types.ts', 'src/App.tsx', 'src/lib/poster/composer.ts'],
      thresholds: { lines: 80, functions: 80, statements: 80, branches: 80 }
    }
  }
})
