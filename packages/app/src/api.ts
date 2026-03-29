import type {
  Project, CreateProjectInput, UpdateProjectInput,
  Thread, CreateThreadInput, UpdateThreadInput,
  Message, SendMessageInput,
  ContextDocument, CreateContextInput, UpdateContextInput,
  ProviderName,
} from '@dialocus/shared'

const BASE = '/api'

async function fetchJSON<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  })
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
}

// Project Docs (PRODUCT.md + ENGINEERING.md)
export type DocType = 'product' | 'engineering'

export interface ProjectDocResponse {
  content: string
  source: 'file' | 'db'
  wordCount: number
}

export const projectDocsApi = {
  get: (projectId: string, docType: DocType) =>
    fetchJSON<ProjectDocResponse>(`${BASE}/projects/${projectId}/docs/${docType}`),
  set: (projectId: string, docType: DocType, content: string) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${projectId}/docs/${docType}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
}

// Threads
export const threadsApi = {
  list: (projectId: string) => fetchJSON<Thread[]>(`${BASE}/projects/${projectId}/threads`),
  get: (id: string) => fetchJSON<Thread>(`${BASE}/threads/${id}`),
  create: (projectId: string, input: CreateThreadInput) =>
    fetchJSON<Thread>(`${BASE}/projects/${projectId}/threads`, { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: UpdateThreadInput) =>
    fetchJSON<Thread>(`${BASE}/threads/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  delete: (id: string) =>
    fetchJSON<void>(`${BASE}/threads/${id}`, { method: 'DELETE' }),
}

// Messages
export const messagesApi = {
  list: (threadId: string) => fetchJSON<Message[]>(`${BASE}/threads/${threadId}/messages`),
  send: (threadId: string, input: SendMessageInput) => {
    // Returns an EventSource-like reader for SSE streaming
    return fetch(`${BASE}/threads/${threadId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  },
}

// Contexts
export interface SyncContextsResult {
  synced: number
  projects: string[]
}

export const contextsApi = {
  sync: () => fetchJSON<SyncContextsResult>(`${BASE}/sync-contexts`, { method: 'POST' }),
  list: (query?: string) => fetchJSON<ContextDocument[]>(`${BASE}/contexts${query ? `?q=${encodeURIComponent(query)}` : ''}`),
  get: (id: string) => fetchJSON<ContextDocument>(`${BASE}/contexts/${id}`),
  create: (input: CreateContextInput) =>
    fetchJSON<ContextDocument>(`${BASE}/contexts`, { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: UpdateContextInput) =>
    fetchJSON<ContextDocument>(`${BASE}/contexts/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  delete: (id: string) =>
    fetchJSON<void>(`${BASE}/contexts/${id}`, { method: 'DELETE' }),
}

// Server
export interface ServerStatus {
  fe: { port: number; up: boolean } | null
  be: { port: number; up: boolean } | null
  running: boolean
}

export const serverApi = {
  status: (projectId: string) =>
    fetchJSON<ServerStatus | null>(`${BASE}/projects/${projectId}/server-status`),
  start: (projectId: string) =>
    fetchJSON<{ started: boolean; pid: number }>(`${BASE}/projects/${projectId}/server/start`, { method: 'POST' }),
  stop: (projectId: string) =>
    fetchJSON<{ stopped: boolean }>(`${BASE}/projects/${projectId}/server/stop`, { method: 'POST' }),
}

// Tickets
export interface TicketInfo {
  filename: string
  id: string
  title: string
  status: 'done' | 'pending' | 'running'
  content: string
}

export const ticketsApi = {
  list: (projectId: string) =>
    fetchJSON<TicketInfo[]>(`${BASE}/projects/${projectId}/tickets`),
  run: (projectId: string, body: { ticket?: string; all?: boolean }) =>
    fetchJSON<{ started: boolean; tickets: string[] }>(`${BASE}/projects/${projectId}/tickets/run`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logUrl: (projectId: string) => `${BASE}/projects/${projectId}/tickets/log`,
}

// System Prompt
export const systemPromptApi = {
  get: () => fetchJSON<{ prompt: string }>(`${BASE}/settings/system-prompt`),
  set: (prompt: string) =>
    fetchJSON<{ prompt: string }>(`${BASE}/settings/system-prompt`, {
      method: 'PUT',
      body: JSON.stringify({ prompt }),
    }),
}

// Provider
export const providerApi = {
  get: () => fetchJSON<{ activeProvider: ProviderName }>(`${BASE}/settings/provider`),
  set: (activeProvider: ProviderName) =>
    fetchJSON<{ activeProvider: ProviderName }>(`${BASE}/settings/provider`, {
      method: 'PUT',
      body: JSON.stringify({ activeProvider }),
    }),
}
