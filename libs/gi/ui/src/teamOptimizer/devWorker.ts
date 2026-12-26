import { isDev } from '@genshin-optimizer/common/util'

// The development server adds React's hot reload to every component, also in a
// worker, where the page has not set it up. Import this before any component.
if (isDev)
  Object.assign(globalThis, {
    window: globalThis,
    $RefreshReg$: () => {},
    $RefreshSig$: () => (type: unknown) => type,
  })
