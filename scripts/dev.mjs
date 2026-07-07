#!/usr/bin/env node
// `pnpm dev` wrapper: when the host has a running Tailscale, also expose the
// app at https://<host>.<tailnet>.ts.net via `tailscale serve`, then run the
// workspace dev servers. The Tailscale leg is best-effort — any failure WARNs
// and the session continues localhost-only. Escape hatch: DIALOCUS_NO_TAILSCALE=1.
import { spawn, spawnSync } from 'node:child_process'
import { evaluateTailscaleStatus, tailscaleAppUrl } from './dev-tailscale.mjs'

// The whole app is the one vite origin — /api, /ws, /events ride its proxy.
const VITE_ORIGIN = 'http://localhost:3060'

// The Mac App Store install does not put `tailscale` on PATH — fall back to
// the app-bundle binary.
const TAILSCALE_CLI_CANDIDATES = [
  'tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
]

function warn(message) {
  console.warn(`WARN: ${message}`)
}

function readTailscaleStatus() {
  for (const cli of TAILSCALE_CLI_CANDIDATES) {
    const result = spawnSync(cli, ['status', '--json'], { encoding: 'utf8' })
    if (result.error) continue // binary not found — try the next candidate
    return { cli, statusText: result.stdout ?? '' }
  }
  return null
}

// Returns the serve child process, or null when Tailscale isn't being served.
function startTailscaleServe() {
  if (process.env.DIALOCUS_NO_TAILSCALE === '1') {
    console.log('Tailscale: skipped (DIALOCUS_NO_TAILSCALE=1)')
    return null
  }
  const probe = readTailscaleStatus()
  if (!probe) {
    warn('Tailscale CLI not found (PATH or /Applications/Tailscale.app) — dev is localhost-only')
    return null
  }
  const status = evaluateTailscaleStatus(probe.statusText)
  if (!status.usable) {
    warn(`Tailscale not serving: ${status.reason} — dev is localhost-only`)
    return null
  }
  // Foreground serve (no --bg): the HTTPS:443 → vite mapping lives only as
  // long as this child, so killing it is the whole teardown. Never
  // `tailscale serve reset` — that would clobber unrelated serve config.
  const serve = spawn(probe.cli, ['serve', '--https=443', VITE_ORIGIN], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let serveOutput = ''
  for (const stream of [serve.stdout, serve.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      serveOutput += chunk
      // "Serve is not enabled on your tailnet" + an enable URL goes to stdout
      // while serve waits (it binds once the toggle is flipped). Surface it,
      // or the user just sees a dead HTTPS URL. Everything else (the success
      // banner) stays quiet — the one URL line below is the announcement.
      if (/not enabled/i.test(chunk)) {
        warn(`tailscale serve: ${chunk.trim().replace(/\s+/g, ' ')}`)
      }
    })
  }
  serve.on('error', (err) => {
    warn(`tailscale serve failed to start (${err.message}) — dev is localhost-only`)
  })
  serve.on('exit', (code) => {
    if (shuttingDown) return
    const lastOutputLine = serveOutput.trim().split('\n').at(-1) ?? ''
    warn(
      `tailscale serve exited (code ${code}${lastOutputLine ? `: ${lastOutputLine}` : ''}) — Tailscale URL is down, dev continues on localhost`,
    )
  })
  console.log(`Tailscale: ${tailscaleAppUrl(status.dnsName)}`)
  return serve
}

let shuttingDown = false

const serveChild = startTailscaleServe()
const devChild = spawn('pnpm', ['--parallel', '-r', 'run', 'dev'], { stdio: 'inherit' })

function killServe() {
  if (serveChild && serveChild.exitCode === null && !serveChild.killed) {
    serveChild.kill('SIGTERM')
  }
}

devChild.on('error', (err) => {
  shuttingDown = true
  killServe()
  console.error(`ERROR: failed to start pnpm dev (${err.message})`)
  process.exit(1)
})

devChild.on('exit', (code, signal) => {
  shuttingDown = true
  killServe()
  process.exit(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1))
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shuttingDown = true
    killServe()
    devChild.kill(signal) // devChild's exit handler ends the process
  })
}
