import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDesktopWidthStore, DESKTOP_WIDTH_QUERY } from './use-desktop-width.js'

// `useIsDesktopWidth` is a `useSyncExternalStore` wrapper with no logic of its own —
// the behavior worth testing is the store it subscribes to. `createDesktopWidthStore`
// takes `matchMedia` as a parameter so this stays out of React and the DOM (the app
// package's tests run under plain `node --test`, with no jsdom).

function fakeMatchMedia(initialMatches: boolean) {
  let matches = initialMatches
  const changeListeners = new Set<() => void>()
  const requestedQueries: string[] = []

  const mediaQueryList = {
    get matches() {
      return matches
    },
    addEventListener(type: string, listener: () => void) {
      if (type === 'change') changeListeners.add(listener)
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === 'change') changeListeners.delete(listener)
    },
  }

  return {
    requestedQueries,
    listenerCount: () => changeListeners.size,
    matchMedia(query: string) {
      requestedQueries.push(query)
      return mediaQueryList as unknown as MediaQueryList
    },
    /** Simulate a resize or rotation that crosses the breakpoint. */
    crossBreakpointTo(next: boolean) {
      matches = next
      for (const listener of changeListeners) listener()
    },
  }
}

test('subscribes to the Tailwind `md` breakpoint', () => {
  const media = fakeMatchMedia(true)
  createDesktopWidthStore(media.matchMedia)
  assert.equal(DESKTOP_WIDTH_QUERY, '(min-width: 768px)')
  assert.deepEqual(media.requestedQueries, ['(min-width: 768px)'])
})

test('getSnapshot reports the initial match, without needing a subscriber', () => {
  assert.equal(createDesktopWidthStore(fakeMatchMedia(true).matchMedia).getSnapshot(), true)
  assert.equal(createDesktopWidthStore(fakeMatchMedia(false).matchMedia).getSnapshot(), false)
})

test('crossing the breakpoint notifies subscribers and updates the snapshot', () => {
  const media = fakeMatchMedia(false)
  const store = createDesktopWidthStore(media.matchMedia)

  let notifications = 0
  store.subscribe(() => notifications++)

  media.crossBreakpointTo(true)
  assert.equal(notifications, 1)
  assert.equal(store.getSnapshot(), true, 'snapshot must reflect the new width, not the mount-time one')

  media.crossBreakpointTo(false)
  assert.equal(notifications, 2)
  assert.equal(store.getSnapshot(), false)
})

test('unsubscribing detaches the listener', () => {
  const media = fakeMatchMedia(false)
  const store = createDesktopWidthStore(media.matchMedia)

  let notifications = 0
  const unsubscribe = store.subscribe(() => notifications++)
  assert.equal(media.listenerCount(), 1)

  unsubscribe()
  assert.equal(media.listenerCount(), 0)

  media.crossBreakpointTo(true)
  assert.equal(notifications, 0, 'a detached listener must not fire')
})
