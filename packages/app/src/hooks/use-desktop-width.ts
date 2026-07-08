import { useSyncExternalStore } from 'react'

// 768px is Tailwind's `md` breakpoint, which is the width the composer's layout
// switches on (its Send button is `md:hidden`). Enter-to-send must be disabled
// exactly when that Send button is the visible submit affordance, so this query
// and that class have to describe the same boundary — change one, change both.
export const DESKTOP_WIDTH_QUERY = '(min-width: 768px)'

export interface DesktopWidthStore {
  subscribe: (onStoreChange: () => void) => () => void
  getSnapshot: () => boolean
}

export function createDesktopWidthStore(matchMedia: (query: string) => MediaQueryList): DesktopWidthStore {
  const desktopWidth = matchMedia(DESKTOP_WIDTH_QUERY)
  return {
    subscribe(onStoreChange) {
      desktopWidth.addEventListener('change', onStoreChange)
      return () => desktopWidth.removeEventListener('change', onStoreChange)
    },
    getSnapshot: () => desktopWidth.matches,
  }
}

// One MediaQueryList for the whole app. Created on first use rather than at
// import time so importing this module never requires a `window`, and shared
// across components so `subscribe`/`getSnapshot` keep stable identities across
// renders (useSyncExternalStore resubscribes whenever `subscribe` changes).
let browserStore: DesktopWidthStore | undefined
function browserDesktopWidthStore(): DesktopWidthStore {
  browserStore ??= createDesktopWidthStore((query) => window.matchMedia(query))
  return browserStore
}

/** True at viewport widths >= Tailwind's `md`. Updates live on resize/rotation. */
export function useIsDesktopWidth(): boolean {
  const { subscribe, getSnapshot } = browserDesktopWidthStore()
  return useSyncExternalStore(subscribe, getSnapshot)
}
