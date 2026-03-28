import type { FastifyInstance } from 'fastify'
import net from 'node:net'
import { spawn, exec, type ChildProcess } from 'node:child_process'
import { getDb } from '../db.js'

const runningProcesses = new Map<string, ChildProcess>()

function checkPort({ port }: { port: number }): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host: '127.0.0.1' })
    socket.setTimeout(1000)
    socket.on('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => resolve(false))
    socket.on('timeout', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

function col() {
  return getDb().collection('projects')
}

export function registerServerRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/api/projects/:id/server-status', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    if (!project.fePort && !project.bePort) {
      return null
    }

    const [feUp, beUp] = await Promise.all([
      project.fePort ? checkPort({ port: project.fePort }) : Promise.resolve(false),
      project.bePort ? checkPort({ port: project.bePort }) : Promise.resolve(false),
    ])

    return {
      fe: project.fePort ? { port: project.fePort, up: feUp } : null,
      be: project.bePort ? { port: project.bePort, up: beUp } : null,
      running: runningProcesses.has(id),
    }
  })

  app.post('/api/projects/:id/server/start', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })
    if (!project.workingDirectory) {
      return reply.code(400).send({ error: 'No working directory configured' })
    }
    if (runningProcesses.has(id)) {
      return reply.code(409).send({ error: 'Server already running' })
    }

    const child = spawn('pnpm', ['run', 'dev'], {
      cwd: project.workingDirectory,
      shell: true,
      stdio: 'ignore',
      detached: true,
    })

    child.unref()
    runningProcesses.set(id, child)

    child.on('exit', () => {
      runningProcesses.delete(id)
    })

    return { started: true, pid: child.pid }
  })

  app.post('/api/projects/:id/server/stop', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const ports = [project.fePort, project.bePort].filter(Boolean) as number[]
    if (ports.length === 0) {
      return reply.code(400).send({ error: 'No ports configured' })
    }

    // Kill whatever is listening on the configured ports (lsof is source of truth)
    await Promise.all(
      ports.map(
        (port) =>
          new Promise<void>((resolve) => {
            exec(`lsof -ti tcp:${port} | xargs kill`, () => resolve())
          }),
      ),
    )

    // Clean up Map entry if we were tracking this project
    runningProcesses.delete(id)

    return { stopped: true }
  })
}

export function stopAllServerProcesses(): void {
  for (const [id, child] of runningProcesses) {
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
    }
    runningProcesses.delete(id)
  }
}
