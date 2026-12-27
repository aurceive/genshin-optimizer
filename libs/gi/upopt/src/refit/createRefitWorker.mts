/** In a module of its own: only `.mts` may read `import.meta` in this library. */
export const createRefitWorker = () =>
  new Worker(new URL('./refitWorker.mts', import.meta.url), { type: 'module' })
