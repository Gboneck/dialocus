import { watch } from 'chokidar'
import { EventEmitter } from 'events'
import path from 'path'
import type { FSWatcher } from 'chokidar'

const emitter = new EventEmitter()
let watcher: FSWatcher | null = null

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  const mimeMap: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
  }
  return mimeMap[ext] ?? 'image/png'
}

export function startScreenshotWatcher(): void {
  const desktopPath = path.join(process.env.HOME ?? '~', 'Desktop')
  watcher = watch(desktopPath, {
    ignoreInitial: true,
    depth: 0,
  })

  watcher.on('add', (filePath: string) => {
    const ext = path.extname(filePath).toLowerCase()
    if (IMAGE_EXTENSIONS.has(ext)) {
      emitter.emit('screenshot', {
        path: filePath,
        mimeType: getMimeType(filePath),
      })
    }
  })

  console.log(`Screenshot watcher started on ${desktopPath}`)
}

export function stopScreenshotWatcher(): void {
  if (watcher) {
    watcher.close()
    watcher = null
  }
}

export function getScreenshotEmitter(): EventEmitter {
  return emitter
}
