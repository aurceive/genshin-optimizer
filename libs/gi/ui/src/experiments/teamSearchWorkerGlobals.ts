// Must be the first import of the worker: the calculator pulls in .tsx files,
// and in development Vite instruments those with React refresh, which expects
// `window` and the two globals its page preamble defines.
const scope = globalThis as {
  window?: unknown
  $RefreshReg$?: () => void
  $RefreshSig$?: () => <T>(type: T) => T
}
scope.window ??= globalThis
scope.$RefreshReg$ ??= () => {}
scope.$RefreshSig$ ??= () => (type) => type

export {}
