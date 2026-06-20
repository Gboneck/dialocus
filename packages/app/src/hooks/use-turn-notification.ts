import { useCallback } from 'react'

interface UseTurnNotificationResult {
  // Call from a user gesture (e.g. on send) to request permission once.
  ensurePermission: () => void
  // Call when a turn finishes; no-ops unless the tab is hidden + permission granted.
  notifyIfBackgrounded: (args: { title: string; body: string; tag?: string }) => void
}

const supported = typeof window !== 'undefined' && 'Notification' in window

/**
 * Encapsulates the Notifications-API logic for turn-complete alerts. All methods
 * are safe no-ops when the browser lacks the Notification API (older/embedded
 * webviews). The hook holds no render state, so no refs are needed.
 */
export function useTurnNotification(): UseTurnNotificationResult {
  // Request permission only on the first send, and only when the user hasn't
  // already answered. The browser remembers a denial, so re-prompting a 'denied'
  // user is a bug; 'granted' needs nothing. Tying this to a gesture (send) is
  // required — mount-time requests are unreliable / blocked.
  const ensurePermission = useCallback(() => {
    if (!supported) return
    if (Notification.permission === 'default') {
      void Notification.requestPermission()
    }
  }, [])

  // Fire only when the tab is hidden: a focused tab already shows completion via
  // the on-screen status, so a notification there would just be noise.
  const notifyIfBackgrounded = useCallback(
    ({ title, body, tag }: { title: string; body: string; tag?: string }) => {
      if (!supported) return
      if (Notification.permission !== 'granted') return
      if (!document.hidden) return

      const notification = new Notification(title, {
        body,
        icon: '/pwa-192x192.png',
        tag,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
      }
    },
    [],
  )

  return { ensurePermission, notifyIfBackgrounded }
}
