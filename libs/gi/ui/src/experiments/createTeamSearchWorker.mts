// An ES module (.mts): `import.meta` is not allowed in this library's other
// files, and bundlers find the worker by exactly this expression.
export const createTeamSearchWorker = () =>
  new Worker(new URL('./teamSearchWorker.ts', import.meta.url), {
    type: 'module',
  })
