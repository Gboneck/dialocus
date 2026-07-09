import type {
  Project, CreateProjectInput, UpdateProjectInput,
  Thread, CreateThreadInput, Effort,
  GlobalConfig, UpdateGlobalConfigInput,
  SendMessageInput, Attachment,
  Deployment,
  BootstrapParams, BootstrapRun, ManualSecrets, BootstrapStepKey,
  Proposal,
  SecretsKeyStatus, SecretsKeyValue, SetSecretsKeyInput,
} from '@dialocus/shared'

const BASE = '/api'

export type RunStep = {
  id: string
  label: string
  logFile: string
  status: 'pending' | 'running' | 'done' | 'failed'
}

// A line of docs/tickets/queue.txt or docs/tickets/backlog.txt, resolved against
// the ticket file and its run logs.
export type TicketRow = {
  filename: string
  // The runner's id for this ticket — keys its run status and log endpoints.
  ticketId: string
  // The `T-NNN` number, or null when the ticket has none: a backlog ticket is
  // parked and therefore unnumbered (T-110). Display this, never `ticketId`,
  // whose fallback for an unnumbered ticket is the filename slug.
  ticketNumber: string | null
  title: string
  completed: boolean
  // A plain, unmarked line — what the runner executes next, and the only kind of
  // line that can move between the lists. Not `!completed`: a ❌ failed line is
  // neither completed nor pending, and is immutable run history.
  pending: boolean
  runStatus: { phase: string; iteration: number } | null
  // Per-ticket `Effort:` / `Model:` markers in the ticket file, if present — each
  // wins over the project and global setting for this ticket's runs (T-102/T-107).
  effort: Effort | null
  model: string | null
}

async function fetchJSON<T>(url: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { ...options?.headers as Record<string, string> }
  if (options?.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(url, { ...options, headers })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    // Attach the HTTP status so callers can distinguish benign responses (e.g. a
    // 409 "already in flight" or 400 "feature disabled") from real failures
    // without matching on the human-readable message.
    const error: Error & { status?: number } = new Error(err.error ?? `HTTP ${res.status}`)
    error.status = res.status
    throw error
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
  // `effort` is the ticket file's per-ticket `Effort:` marker (T-102), null when absent.
  // `backlog` holds parked tickets (T-104) — same row shape, but the runner never
  // executes them, so they are always `completed: false, runStatus: null`.
  ticketQueue: (id: string) =>
    fetchJSON<{ tickets: TicketRow[]; backlog: TicketRow[]; isRunning: boolean }>(`${BASE}/projects/${id}/tickets/queue`),
  // Promote a backlog ticket into the queue (`to: 'queue'`), or park a pending
  // queue ticket (`to: 'backlog'`). 409s while a ticket run holds the lockfile.
  // The move renames the ticket file — promoting assigns the next free number,
  // demoting strips it (T-110) — so the response carries the new filename.
  ticketMove: (id: string, body: { filename: string; to: 'queue' | 'backlog' }) =>
    fetchJSON<{ ok: boolean; filename: string }>(`${BASE}/projects/${id}/tickets/move`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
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
  // Set or clear the ticket file's per-run override marker lines (T-109). Each
  // present key rewrites its marker — `null` removes it, so the ticket falls back
  // to the project then global setting. An absent key leaves that marker alone.
  ticketMarkers: (id: string, filename: string, markers: TicketMarkers) =>
    fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}/markers`, {
      method: 'PUT',
      body: JSON.stringify(markers),
    }),
}

export type TicketMarkers = {
  model?: string | null
  effort?: Effort | null
}

// A key reported by the list endpoint — name + which layer it lives in, never
// the value. `setIn` (perEnv only) names the environments holding a value.
export type SecretKeyInfo = {
  name: string
  scope: 'shared' | 'perEnv'
  setIn?: string[]
}

export type SecretsList = {
  environments: string[]
  keys: SecretKeyInfo[]
  meta: { lastPushedAt?: string; lastReconciledAt?: string }
  required: string[]
  optional: string[]
  missingRequired: string[]
}

// Per-key patches scoped to a layer. `byEnvironment` is keyed by environment name.
export type SecretsPatch = {
  shared?: { set?: Record<string, string>; remove?: string[] }
  byEnvironment?: Record<string, { set?: Record<string, string>; remove?: string[] }>
}

// import-env diff. Entries carry key + scope only (no values). For an applied
// import the same buckets describe what was written.
export type SecretsImportPreview = {
  applied: boolean
  new: { key: string; scope: 'perEnv' }[]
  changed: { key: string; scope: 'shared' | 'perEnv'; affectsAllEnvironments?: boolean }[]
  unchanged: { key: string; scope: 'shared' | 'perEnv' }[]
}

export type SecretsReconcile = {
  inGitHubNotTracked: { name: string; updatedAt: string }[]
  trackedNotPushed: string[]
  missingRequired: string[]
}

// Secrets — values live encrypted at rest in Mongo (`project_secrets`), portable
// across machines (T-072); the host needs DIALOCUS_SECRETS_KEY to unlock them or
// every endpoint returns a 400 "Secrets locked". The list endpoint returns keys +
// scope only; reveal fetches a single (decrypted) value on demand. Push and
// reconcile always target prod (the deploy environment).
export const secretsApi = {
  list: (id: string) =>
    fetchJSON<SecretsList>(`${BASE}/projects/${id}/secrets`),
  reveal: (id: string, key: string, env: string) =>
    fetchJSON<{ key: string; value: string }>(
      `${BASE}/projects/${id}/secrets/${encodeURIComponent(key)}?env=${encodeURIComponent(env)}`,
    ),
  save: (id: string, patch: SecretsPatch) =>
    fetchJSON<{ keys: SecretKeyInfo[] }>(`${BASE}/projects/${id}/secrets`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  setScope: (id: string, body: { key: string; scope: 'shared' | 'perEnv'; fromEnv?: string }) =>
    fetchJSON<{ keys: SecretKeyInfo[] }>(`${BASE}/projects/${id}/secrets/scope`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  manageEnvironments: (id: string, body: { add?: string[]; remove?: string[] }) =>
    fetchJSON<{ environments: string[] }>(`${BASE}/projects/${id}/secrets/environments`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  writeEnv: (id: string, env: string) =>
    fetchJSON<{ env: string; wrote: string[] }>(`${BASE}/projects/${id}/secrets/write-env`, {
      method: 'POST',
      body: JSON.stringify({ env }),
    }),
  importEnv: (id: string, env: string, apply: boolean) =>
    fetchJSON<SecretsImportPreview>(`${BASE}/projects/${id}/secrets/import-env`, {
      method: 'POST',
      body: JSON.stringify({ env, apply }),
    }),
  pushGithub: (id: string, keys?: string[]) =>
    fetchJSON<{ pushed: string[] }>(`${BASE}/projects/${id}/secrets/push-github`, {
      method: 'POST',
      body: JSON.stringify({ keys }),
    }),
  reconcile: (id: string) =>
    fetchJSON<SecretsReconcile>(`${BASE}/projects/${id}/secrets/reconcile`),
}

// Host-level secrets ENCRYPTION KEY (T-074) — the AES master key that unlocks
// every project's secrets, set from Global Settings. Distinct from the per-project
// `secretsApi` above (which manages secret values). Key source is the
// `DIALOCUS_SECRETS_KEY` env var or a per-host `~/.dialocus/secrets-key` file (env
// wins); `set` is additive (409 if a key is already active) and runs the local→DB
// migration; `reveal` returns the key so it can be copied to another machine.
export const secretsKeyApi = {
  status: () => fetchJSON<SecretsKeyStatus>(`${BASE}/secrets/key-status`),
  reveal: () => fetchJSON<SecretsKeyValue>(`${BASE}/secrets/key`),
  set: (input: SetSecretsKeyInput) =>
    fetchJSON<SecretsKeyValue>(`${BASE}/secrets/key`, { method: 'POST', body: JSON.stringify(input) }),
}

// Next Steps proposals — agent-generated suggestions stored as markdown files in
// the project's docs/proposals/. refill tops the pool up to 3; promote opens a
// tech-lead discussion thread; draft-ticket turns a discussion into a ticket.
export const proposalsApi = {
  list: (id: string) =>
    fetchJSON<{ proposals: Proposal[] }>(`${BASE}/projects/${id}/proposals`),
  refill: (id: string) =>
    fetchJSON<{ generated: number; proposals: Proposal[] }>(
      `${BASE}/projects/${id}/proposals/refill`,
      { method: 'POST' },
    ),
  promote: (id: string, proposalId: string) =>
    fetchJSON<{ thread: Thread }>(
      `${BASE}/projects/${id}/proposals/${proposalId}/promote`,
      { method: 'POST' },
    ),
  draftTicket: (id: string, proposalId: string) =>
    fetchJSON<{ ticketFilename: string }>(
      `${BASE}/projects/${id}/proposals/${proposalId}/draft-ticket`,
      { method: 'POST' },
    ),
  dismiss: (id: string, proposalId: string) =>
    fetchJSON<void>(`${BASE}/projects/${id}/proposals/${proposalId}`, { method: 'DELETE' }),
}

// "This machine" git setup (T-071) — clone the project's code onto this host from
// its stored owner/repo, or pull the latest into an existing checkout. The status
// fields mirror git-ops.ts; `githubRepo` is null when no remote is on record.
export type GitStatus = {
  exists: boolean
  isRepo: boolean
  branch?: string
  dirty?: boolean
  ahead?: number
  behind?: number
  githubRepo: string | null
  resolvedDirectory: string
}

// Dependency install results (T-078). One location per install attempt; `relDir`
// is '' for the repo root, else the subpackage path. `error` carries the package
// manager's stderr on failure so partial success (root ok, one subpackage failed)
// is visible rather than one opaque boolean.
export type InstallLocationResult = {
  relDir: string
  dir: string
  packageManager: 'pnpm' | 'yarn' | 'npm'
  ok: boolean
  error?: string
}
export type InstallDepsResult = { ok: boolean; locations: InstallLocationResult[] }

// "Set up on this machine" result (T-078): the resulting git status plus whether a
// clone happened (`cloned: false` = was already present) and the install outcome.
export type SetupResult = GitStatus & { cloned: boolean; install: InstallDepsResult }

// Uncommitted working-tree diff for the Git tab (T-087). `diff` is the unified
// diff of tracked changes; `untracked` lists new files by path only (their content
// is not shown — known MVP limitation). `branch`/`dirty` ride along for context.
export type GitDiff = { diff: string; untracked: string[]; branch?: string; dirty?: boolean }

// Commit & push result (T-087): the refreshed status plus per-step flags. On a
// failed commit/push the route returns 409, so this surfaces as a thrown Error
// (with git's stderr) via fetchJSON — same as a rejected pull.
export type CommitPushResult = GitStatus & { committed: boolean; pushed: boolean; error?: string }

export const gitApi = {
  status: (id: string) => fetchJSON<GitStatus>(`${BASE}/projects/${id}/git-status`),
  clone: (id: string) => fetchJSON<GitStatus>(`${BASE}/projects/${id}/clone`, { method: 'POST' }),
  pull: (id: string) => fetchJSON<GitStatus>(`${BASE}/projects/${id}/pull`, { method: 'POST' }),
  // Clone-if-absent then install dependencies — the one-action machine setup.
  setup: (id: string) => fetchJSON<SetupResult>(`${BASE}/projects/${id}/setup`, { method: 'POST' }),
  // Re-runnable dependency install into an existing checkout.
  install: (id: string) => fetchJSON<SetupResult>(`${BASE}/projects/${id}/install`, { method: 'POST' }),
  // Uncommitted working-tree diff (tracked changes + untracked file list).
  diff: (id: string) => fetchJSON<GitDiff>(`${BASE}/projects/${id}/git/diff`),
  // Stage-all, commit, and push the current branch in one action.
  commitPush: (id: string, message: string) =>
    fetchJSON<CommitPushResult>(`${BASE}/projects/${id}/git/commit-push`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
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
  // Edit a thread's chat model override (does not reset its Claude session).
  updateModel: (id: string, model: string) =>
    fetchJSON<Thread>(`${BASE}/threads/${id}/model`, { method: 'PUT', body: JSON.stringify({ model }) }),
  // Edit a thread's chat effort override (does not reset its Claude session).
  updateEffort: (id: string, effort: Effort) =>
    fetchJSON<Thread>(`${BASE}/threads/${id}/effort`, { method: 'PUT', body: JSON.stringify({ effort }) }),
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
  // Stateless: send the recorded clip, get its transcript back. No threadId —
  // transcription never touches the thread (see routes/transcribe.ts).
  transcribe: async (blob: Blob, mimeType: string): Promise<string> => {
    const form = new FormData()
    form.append('audio', blob, mimeType.includes('mp4') ? 'audio.mp4' : 'audio.webm')
    const res = await fetch(`${BASE}/transcribe`, { method: 'POST', body: form })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(err.error ?? `HTTP ${res.status}`)
    }
    const { text } = await res.json()
    return text
  },
}

// Model picker — the dialog fetches this when it opens (never on page load). The list
// is Claude's answer, cached in server memory after the first probe: `source: 'probe'`
// is a live answer, `'cache'` was remembered from an earlier probe, `'fallback'` means
// the probe failed with nothing cached and the static defaults were returned. Never
// errors — worst case it's the fallback. `refresh` re-probes, bypassing that cache.
export type ModelsResponse = { models: string[]; source: 'probe' | 'cache' | 'fallback' }
export const modelsApi = {
  list: ({ refresh }: { refresh?: boolean } = {}) =>
    fetchJSON<ModelsResponse>(`${BASE}/models${refresh ? '?refresh=1' : ''}`),
}

// Global Config
export const configApi = {
  get: () => fetchJSON<GlobalConfig>(`${BASE}/config`),
  update: (input: UpdateGlobalConfigInput) =>
    fetchJSON<GlobalConfig>(`${BASE}/config`, { method: 'PUT', body: JSON.stringify(input) }),
  syncAll: () =>
    fetchJSON<{ synced: number; projects: string[] }>(`${BASE}/config/sync-all`, { method: 'POST' }),
}

// Provisioning + bootstrap (T-060 wizard). The wizard gates on CLI auth, derives
// editable params, then drives one resumable run. Mirrors of the backend response
// shapes (auth.ts / gcloud.ts) live here since those types are API-internal.
// `account` is the ACTIVE login; `accounts` is every login on the host (T-097) —
// the wizard offers a picker when there's more than one.
export type CliStatus = { installed: boolean; authed: boolean; account?: string; accounts: string[] }
// gh also reports its token scopes — bootstrap needs `repo` + `workflow` to push
// the scaffolded GitHub Actions workflow (see T-064/T-065). Scopes are granted
// per login, so `accountDetails` carries them for EVERY account; the top-level
// `scopes`/`hasWorkflowScope` reflect the active one.
export type GhAccount = { login: string; active: boolean; scopes: string[]; hasWorkflowScope: boolean }
export type GhStatus = CliStatus & { scopes?: string[]; hasWorkflowScope?: boolean; accountDetails: GhAccount[] }
export type AuthStatus = { gcloud: CliStatus; firebase: CliStatus; gh: GhStatus; atlas: CliStatus }
export type BillingAccount = { id: string; name: string; open: boolean }
export type AtlasProject = { id: string; name: string }
export type AtlasCluster = { name: string }

export const provisioningApi = {
  // Which CLIs are installed + authed, and as whom — the wizard's login gate.
  auth: () => fetchJSON<AuthStatus>(`${BASE}/provisioning/auth`),
  // Billing accounts differ per gcloud login — pass the wizard's chosen account
  // (absent = the host's active login, T-097).
  billingAccounts: (account?: string) =>
    fetchJSON<{ ok: boolean; accounts: BillingAccount[]; error?: string }>(
      `${BASE}/provisioning/gcp/billing-accounts${account ? `?account=${encodeURIComponent(account)}` : ''}`,
    ),
  // Atlas projects + the clusters within one — populate the wizard's database
  // picker. `profile` is the chosen atlas CLI profile (absent = default).
  atlasProjects: (profile?: string) =>
    fetchJSON<{ ok: boolean; projects: AtlasProject[]; error?: string }>(
      `${BASE}/provisioning/atlas/projects${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`,
    ),
  atlasClusters: (projectId: string, profile?: string) =>
    fetchJSON<{ ok: boolean; clusters: AtlasCluster[]; error?: string }>(
      `${BASE}/provisioning/atlas/clusters?projectId=${encodeURIComponent(projectId)}${profile ? `&profile=${encodeURIComponent(profile)}` : ''}`,
    ),
  // Propose editable params from a project name + global config.
  derive: (name: string) =>
    fetchJSON<BootstrapParams>(`${BASE}/provisioning/derive`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
}

// The bootstrap run: start once, poll while running, control with abort/resume,
// destroy created resources with per-step teardown. Secret VALUES go in on start
// (and optionally resume) and are never returned.
export const bootstrapApi = {
  start: (input: { params: BootstrapParams; manualSecrets: ManualSecrets }) =>
    fetchJSON<BootstrapRun>(`${BASE}/bootstrap`, { method: 'POST', body: JSON.stringify(input) }),
  get: (projectId: string) => fetchJSON<BootstrapRun>(`${BASE}/bootstrap/${projectId}`),
  abort: (projectId: string) =>
    fetchJSON<BootstrapRun>(`${BASE}/bootstrap/${projectId}/abort`, { method: 'POST' }),
  resume: (projectId: string, manualSecrets?: ManualSecrets) =>
    fetchJSON<BootstrapRun>(`${BASE}/bootstrap/${projectId}/resume`, {
      method: 'POST',
      body: JSON.stringify({ manualSecrets }),
    }),
  teardown: (projectId: string, stepKeys: BootstrapStepKey[]) =>
    fetchJSON<{ run: BootstrapRun; results: { key: BootstrapStepKey; ok: boolean; error?: string }[] }>(
      `${BASE}/bootstrap/${projectId}/teardown`,
      { method: 'POST', body: JSON.stringify({ stepKeys }) },
    ),
}
