import { nxViteTsPaths } from '@nx/vite/plugins/nx-tsconfig-paths.plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  root: __dirname,
  cacheDir: '../../../node_modules/.vite/libs/gi/team-solver',
  plugins: [nxViteTsPaths()],
  test: {
    name: 'gi-team-solver',
    watch: false,
    globals: true,
    environment: 'node',
    // whole searches, which a busy CI machine runs several times slower
    testTimeout: 60_000,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/gi/team-solver',
      provider: 'v8',
    },
  },
})
