import { useEffect } from 'react'
import { useAppStore } from '../store.js'

export function useScreenshotWatcher() {
  const addScreenshot = useAppStore((s) => s.addScreenshot)

  useEffect(() => {
    const eventSource = new EventSource('/events')

    eventSource.addEventListener('screenshot', (event) => {
      try {
        const data = JSON.parse(event.data)
        addScreenshot(data)
      } catch {
        // ignore parse errors
      }
    })

    return () => {
      eventSource.close()
    }
  }, [addScreenshot])
}
