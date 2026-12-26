import type { createTeamSearchStore } from './searchStore'

/**
 * A sound when a search ends by itself, and a message if the tab is not looked
 * at. Lives as long as the search, which goes on when the page is left.
 */
export function createFinishAlert(
  store: Pick<ReturnType<typeof createTeamSearchStore>, 'subscribe' | 'get'>,
  alert: (message: string) => void = playAndNotify
) {
  let message: string | undefined
  let searching = false
  // the best team keeps its status when only the chart is stopped
  let stopping = false
  const listeners = new Set<() => void>()
  store.subscribe(() => {
    const run = store.get()
    if (searching && run && !run.running && message !== undefined)
      if (run.error || (!stopping && run.progress?.status !== 'stopped'))
        alert(message)
    searching = !!run?.running
    stopping = !!run?.stopping
  })
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    isOn: () => message !== undefined,
    /** Off without a message. */
    set(next: string | undefined) {
      message = next
      for (const listener of listeners) listener()
    },
  }
}

function playAndNotify(message: string) {
  // a browser may refuse to play before the page was touched
  new Audio('assets/notification.mp3').play().catch(() => {})
  if (!document.hidden) return
  if (globalThis.Notification?.permission === 'granted')
    new Notification('Genshin Optimizer', {
      body: message,
      icon: './favicon.ico',
    })
  else setTimeout(() => window.alert(message), 1)
}
