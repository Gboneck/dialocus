import type {
  Project, CreateProjectInput, UpdateProjectInput,
  Thread, CreateThreadInput,
  GlobalConfig, UpdateGlobalConfigInput,
  SendMessageInput, Attachment,
  Deployment,
} from '@dialocus/shared'

const BASE = '/api'

export type RunStep = {
  id: string
  label: string
  logFile: string
  status: 'pending' | 'running' | 'done' | 'failed'
}

async function fetchJSON<T>(url: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { ...options?.headers as Record<string, string> }
  if (options?.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(url, { ...options, headers })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? `HTTP ${res.status}`)
  }
  if (res.status === 204) return undefined as T
  return res.json()
}

// Projects
export const projectsApi = {
  list: () => fetchJSON<Project[]>(`${BASE}/projects`),
  get: (id: string) => fetchJSON<Project>(`${BASE}/projects/${id}`),
  create: (input: CreateProjectInput) =>
    fetchJSON<Project>(`${BASE}/projects`, { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: UpdateProjectInput) =>
    fetchJSON<Project>(`${BASE}/projects/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  delete: (id: string) =>
    fetchJSON<void>(`${BASE}/projects/${id}`, { method: 'DELETE' }),
  sync: (id: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/sync`, { method: 'POST' }),
  getDoc: (id: string, docType: 'product' | 'engineering' | 'product-zoomed' | 'engineering-zoomed') =>
    fetchJSON<{ content: string }>(`${BASE}/projects/${id}/docs/${docType}`),
  saveDoc: (id: string, docType: 'product' | 'engineering' | 'product-zoomed' | 'engineering-zoomed', content: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/docs/${docType}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  startServer: (id: string) =>
    fetchJSON<{ ok: boolean; pid: number }>(`${BASE}/projects/${id}/server/start`, { method: 'POST' }),
  stopServer: (id: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/server/stop`, { method: 'POST' }),
  serverStatus: (id: string) =>
    fetchJSON<{ fe: { running: boolean; port: number | null }; be: { running: boolean; port: number | null } }>(`${BASE}/projects/${id}/server/status`),
  serverLogs: (id: string) =>
    fetchJSON<{ content: string }>(`${BASE}/projects/${id}/server/logs`),
  ticketQueue: (id: string) =>
    fetchJSON<{ tickets: { filename: string; ticketId: string; title: string; completed: boolean; runStatus: { phase: string; iteration: number } | null }[]; isRunning: boolean }>(`${BASE}/projects/${id}/tickets/queue`),
  runLockDelete: (id: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/run-lock`, { method: 'DELETE' }),
  ticketRunStatus: (id: string, ticketId: string) =>
    fetchJSON<{ phase: string | null; iteration: number; steps: RunStep[] }>(`${BASE}/projects/${id}/tickets/${ticketId}/run-status`),
  ticketRunLog: (id: string, ticketId: string, stepId: string) =>
    fetchJSON<{ content: string }>(`${BASE}/projects/${id}/tickets/${ticketId}/run-log/${stepId}`),
  runTickets: (id: string, mode: 'next' | 'all') =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/run`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  ticketContent: (id: string, filename: string) =>
    fetchJSON<{ content: string }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}`),
  ticketSave: (id: string, filename: string, body: { content: string; filename: string }) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  ticketDelete: (id: string, filename: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    }),
}

export type SecretsList = {
  keys: string[]
  meta: { lastPushedAt?: string; lastReconciledAt?: string }
  required: string[]
  optional: string[]
  missingRequired: string[]
}

export type SecretsReconcile = {
  inGitHubNotTracked: { name: string; updatedAt: string }[]
  trackedNotPushed: string[]
  missingRequired: string[]
}

// Secrets — values live in a local out-of-repo file, never in Mongo. The list
// endpoint returns keys only; reveal fetches a single value on demand.
export const secretsApi = {
  list: (id: string) =>
    fetchJSON<SecretsList>(`${BASE}/projects/${id}/secrets`),
  reveal: (id: string, key: string) =>
    fetchJSON<{ key: string; value: string }>(`${BASE}/projects/${id}/secrets/${encodeURIComponent(key)}`),
  save: (id: string, patch: { set?: Record<string, string>; remove?: string[] }) =>
    fetchJSON<{ keys: string[] }>(`${BASE}/projects/${id}/secrets`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  writeEnv: (id: string) =>
    fetchJSON<{ wrote: string[] }>(`${BASE}/projects/${id}/secrets/write-env`, { method: 'POST' }),
  pushGithub: (id: string, keys?: string[]) =>
    fetchJSON<{ pushed: string[] }>(`${BASE}/projects/${id}/secrets/push-github`, {
      method: 'POST',
      body: JSON.stringify({ keys }),
    }),
  reconcile: (id: string) =>
    fetchJSON<SecretsReconcile>(`${BASE}/projects/${id}/secrets/reconcile`),
}

// Deploy — dialocus only triggers + observes; GitHub Actions does the deploy.
export const deployApi = {
  scaffold: (id: string) =>
    fetchJSON<{ wrote: string[] }>(`${BASE}/projects/${id}/deploy/scaffold`, { method: 'POST' }),
  trigger: (id: string) =>
    fetchJSON<Deployment>(`${BASE}/projects/${id}/deploy`, { method: 'POST' }),
  list: (id: string) =>
    fetchJSON<Deployment[]>(`${BASE}/projects/${id}/deployments`),
}

// Threads
export const threadsApi = {
  list: (projectId: string) => fetchJSON<Thread[]>(`${BASE}/projects/${projectId}/threads`),
  get: (id: string) => fetchJSON<Thread>(`${BASE}/threads/${id}`),
  create: (projectId: string, input: CreateThreadInput) =>
    fetchJSON<Thread>(`${BASE}/projects/${projectId}/threads`, { method: 'POST', body: JSON.stringify(input) }),
  delete: (id: string) =>
    fetchJSON<void>(`${BASE}/threads/${id}`, { method: 'DELETE' }),
  compress: (id: string) =>
    fetchJSON<Thread>(`${BASE}/threads/${id}/compress`, { method: 'POST' }),
}

// Chat — POST returns { turnKey } for ephemeral WS connection
export const chatApi = {
  send: (threadId: string, input: SendMessageInput) =>
    fetchJSON<{ turnKey: string }>(`${BASE}/threads/${threadId}/messages`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  stop: (threadId: string, turnKey: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/threads/${threadId}/stop`, {
      method: 'POST',
      body: JSON.stringify({ turnKey }),
    }),
  upload: async (threadId: string, file: File): Promise<Attachment> => {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`${BASE}/threads/${threadId}/upload`, { method: 'POST', body: form })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(err.error ?? `HTTP ${res.status}`)
    }
    return res.json()
  },
}

// Global Config
export const configApi = {
  get: () => fetchJSON<GlobalConfig>(`${BASE}/config`),
  update: (input: UpdateGlobalConfigInput) =>
    fetchJSON<GlobalConfig>(`${BASE}/config`, { method: 'PUT', body: JSON.stringify(input) }),
  syncAll: () =>
    fetchJSON<{ synced: number; projects: string[] }>(`${BASE}/config/sync-all`, { method: 'POST' }),
}
