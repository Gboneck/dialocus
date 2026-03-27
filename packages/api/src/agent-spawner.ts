import { spawn } from 'child_process'
import type { StreamChunk } from './providers/types.js'

export interface AgentSpawnRequest {
  command: string
  args: string[]
  workingDirectory: string
  description: string
  context?: string
}

/**
 * Spawns a subprocess agent and streams its output.
 * Used by engineer mode to run Claude Code or Codex.
 */
export async function* spawnAgent(request: AgentSpawnRequest): AsyncIterable<StreamChunk> {
  const { command, args, workingDirectory, description } = request
  console.log(`Spawning agent: ${description} — ${command} ${args.join(' ')} in ${workingDirectory}`)

  const child = spawn(command, args, {
    cwd: workingDirectory,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  })

  const output: Promise<void> = new Promise((resolve, reject) => {
    let finished = false

    child.stdout?.on('data', (data: Buffer) => {
      // Don't yield after done
    })

    child.stderr?.on('data', (data: Buffer) => {
      console.error(`[agent stderr] ${data.toString()}`)
    })

    child.on('close', (code) => {
      finished = true
      if (code !== 0) {
        reject(new Error(`Agent exited with code ${code}`))
      } else {
        resolve()
      }
    })

    child.on('error', (err) => {
      finished = true
      reject(err)
    })
  })

  // Stream stdout chunks
  for await (const data of child.stdout!) {
    yield { type: 'text' as const, content: data.toString() }
  }

  try {
    await output
  } catch (err) {
    yield { type: 'error' as const, content: (err as Error).message }
  }

  yield { type: 'done' as const, content: '' }
}
