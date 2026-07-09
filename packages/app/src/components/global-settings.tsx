import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { configApi, secretsKeyApi } from '../api.js'
import type { Tool, SetSecretsKeyInput, Effort } from '@dialocus/shared'
import { EFFORT_LEVELS, DEFAULT_EFFORT } from '@dialocus/shared'
import { SetUpThisMachineSection } from './setup-machine-section.js'
import { ModelCombobox } from './model-combobox.js'

export function GlobalSettings() {
  return (
    <div className="h-full overflow-y-auto p-6 max-w-3xl">
      <h1 className="text-lg font-semibold text-white">Global Settings</h1>
      <ClaudeMdTemplateSection />
      <StandardsSection title="FRONTEND.md" field="frontendMd" placeholder="Frontend/UX standards..." />
      <StandardsSection title="STANDARDS.md" field="backendMd" placeholder="Backend standards (Fastify, MongoDB, patterns)..." />
      <StandardsSection title="DEPLOYMENT.md" field="deploymentMd" placeholder="Deployment blueprint (monorepo layout, GitHub Actions, Cloud Run, Firebase)..." />
      <StandardsSection
        title="TEST_SETUP_INSTRUCTIONS.md"
        field="testSetupInstructionsMd"
        placeholder="Instructions for creating TEST_SETUP.md in each project..."
      />
      <ModelsSection />
      <BootstrapSettingsSection />
      <SetUpThisMachineSection />
      <SecretsEncryptionSection />
      <ToolsSection />
      <SyncAllSection />
    </div>
  )
}

// The four global per-spawn-task model defaults (T-090). Chat is also the
// per-thread default a thread can override. Each field is free text — an alias
// resolves to the latest of that tier, a full id pins a version.
function ModelsSection() {
  const queryClient = useQueryClient()
  const [chatModel, setChatModel] = useState('')
  const [chatEffort, setChatEffort] = useState<Effort>(DEFAULT_EFFORT)
  const [summarizeModel, setSummarizeModel] = useState('')
  const [proposalModel, setProposalModel] = useState('')
  const [draftTicketModel, setDraftTicketModel] = useState('')
  const [ticketModel, setTicketModel] = useState('')
  const [ticketEffort, setTicketEffort] = useState<Effort>(DEFAULT_EFFORT)
  const [feedback, setFeedback] = useState('')

  const { data } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  useEffect(() => {
    if (data) {
      setChatModel(data.chatModel ?? '')
      setChatEffort(data.chatEffort ?? DEFAULT_EFFORT)
      setSummarizeModel(data.summarizeModel ?? '')
      setProposalModel(data.proposalModel ?? '')
      setDraftTicketModel(data.draftTicketModel ?? '')
      setTicketModel(data.ticketModel ?? '')
      setTicketEffort(data.ticketEffort ?? DEFAULT_EFFORT)
    }
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => configApi.update({ chatModel, chatEffort, summarizeModel, proposalModel, draftTicketModel, ticketModel, ticketEffort }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] })
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    },
  })

  const fields: { label: string; value: string; onChange: (v: string) => void; hint?: string }[] = [
    { label: 'Summarize', value: summarizeModel, onChange: setSummarizeModel },
    { label: 'Proposals', value: proposalModel, onChange: setProposalModel },
    { label: 'Draft ticket', value: draftTicketModel, onChange: setDraftTicketModel },
    {
      label: 'Ticket execution',
      value: ticketModel,
      onChange: setTicketModel,
      hint: 'The coding agent that implements queued tickets (run-tickets.sh) — usually the model you most want to get right. A project or an individual ticket may override it.',
    },
  ]

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">Models</h2>
      <p className="text-sm text-gray-400 mb-4">
        Chat is the per-thread default; a thread can override it. Aliases like <code>opus</code>{' '}
        resolve to the latest of that tier; full ids pin a version.
      </p>

      <div className="space-y-4 max-w-md">
        {/* Chat model + effort sit together — both are the per-thread defaults a
            thread can override from its header. */}
        <label className="block">
          <span className="block text-xs text-gray-400 mb-1">Chat (default)</span>
          <ModelCombobox value={chatModel} onChange={setChatModel} />
        </label>
        <label className="block">
          <span className="block text-xs text-gray-400 mb-1">Chat effort (default)</span>
          <select
            value={chatEffort}
            onChange={(e) => setChatEffort(e.target.value as Effort)}
            className="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm text-white focus:outline-none focus:border-blue-500"
          >
            {EFFORT_LEVELS.map((level) => (
              <option key={level} value={level}>{level}</option>
            ))}
          </select>
          <span className="block text-xs text-gray-500 mt-1">Reasoning depth (and token spend) for chat turns. Always passed to the spawn; threads can override it from their header.</span>
        </label>
        {fields.map((f) => (
          <label key={f.label} className="block">
            <span className="block text-xs text-gray-400 mb-1">{f.label}</span>
            <ModelCombobox value={f.value} onChange={f.onChange} />
            {f.hint && <span className="block text-xs text-gray-500 mt-1">{f.hint}</span>}
          </label>
        ))}
        {/* Sits under "Ticket execution" — the effort those same runner agents run at. */}
        <label className="block">
          <span className="block text-xs text-gray-400 mb-1">Ticket effort (default)</span>
          <select
            value={ticketEffort}
            onChange={(e) => setTicketEffort(e.target.value as Effort)}
            className="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm text-white focus:outline-none focus:border-blue-500"
          >
            {EFFORT_LEVELS.map((level) => (
              <option key={level} value={level}>{level}</option>
            ))}
          </select>
          <span className="block text-xs text-gray-500 mt-1">Default for the ticket-runner agents (coding, QA, retries). A project or an individual ticket may override it.</span>
        </label>
      </div>

      <div className="flex items-center gap-3 mt-3">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        {feedback && <span className="text-sm text-green-400">{feedback}</span>}
      </div>
    </section>
  )
}

// Where the bootstrap wizard creates new project directories and which shared
// Atlas cluster every project's DB user is minted in (T-059/T-060). One-time setup.
function BootstrapSettingsSection() {
  const queryClient = useQueryClient()
  const [projectsRoot, setProjectsRoot] = useState('')
  const [atlasProjectId, setAtlasProjectId] = useState('')
  const [atlasClusterName, setAtlasClusterName] = useState('')
  const [feedback, setFeedback] = useState('')

  const { data } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  useEffect(() => {
    if (data) {
      setProjectsRoot(data.projectsRoot ?? '')
      setAtlasProjectId(data.atlasProjectId ?? '')
      setAtlasClusterName(data.atlasClusterName ?? '')
    }
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => configApi.update({ projectsRoot, atlasProjectId, atlasClusterName }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] })
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    },
  })

  const inputClass =
    'w-full bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500'

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">Bootstrap</h2>
      <p className="text-sm text-gray-400 mb-4">
        Defaults the New project wizard reads. Without a projects root it can&apos;t derive a directory.
        The Atlas project/cluster here are an optional default — the wizard can also pick them
        per-project from dropdowns, so leaving these blank no longer skips the database step.
      </p>

      <div className="space-y-4 max-w-md">
        <label className="block">
          <span className="block text-xs text-gray-400 mb-1">Projects root</span>
          <input
            type="text"
            value={projectsRoot}
            onChange={(e) => setProjectsRoot(e.target.value)}
            placeholder="~/workspace"
            className={inputClass}
          />
          <span className="block text-xs text-gray-500 mt-1">Project directories resolve to &lt;projectsRoot&gt;/&lt;slug&gt;. Override per machine with the <code>DIALOCUS_PROJECTS_ROOT</code> env var.</span>
        </label>
        <label className="block">
          <span className="block text-xs text-gray-400 mb-1">Atlas project ID</span>
          <input
            type="text"
            value={atlasProjectId}
            onChange={(e) => setAtlasProjectId(e.target.value)}
            placeholder="(optional)"
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className="block text-xs text-gray-400 mb-1">Atlas cluster name</span>
          <input
            type="text"
            value={atlasClusterName}
            onChange={(e) => setAtlasClusterName(e.target.value)}
            placeholder="(optional)"
            className={inputClass}
          />
        </label>
      </div>

      <div className="flex items-center gap-3 mt-3">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        {feedback && <span className="text-sm text-green-400">{feedback}</span>}
      </div>
    </section>
  )
}

// The host's secrets ENCRYPTION KEY (T-074) — the AES master key that unlocks
// every project's secrets. Three states from key-status: managed by the env var,
// enabled via the per-host file, or not configured (the setup control).
function SecretsEncryptionSection() {
  const queryClient = useQueryClient()
  const [pastedKey, setPastedKey] = useState('')
  // The key to display, held in local state only — the server returns it on set or
  // on demand (reveal); we never cache it. `justSet` gates the save-it warning so
  // it shows right after creating a key, not on a later reveal.
  const [shownKey, setShownKey] = useState<string | null>(null)
  const [justSet, setJustSet] = useState(false)
  const [copied, setCopied] = useState(false)

  const { data: status, isLoading } = useQuery({
    queryKey: ['secrets-key-status'],
    queryFn: secretsKeyApi.status,
  })

  // A newly configured key clears the per-project secrets lock live (FRONTEND.md
  // feedback rule): invalidate this status and every project's secrets query.
  function onConfigured() {
    queryClient.invalidateQueries({ queryKey: ['secrets-key-status'] })
    queryClient.invalidateQueries({ queryKey: ['secrets'] })
  }

  const setMutation = useMutation({
    mutationFn: (input: SetSecretsKeyInput) => secretsKeyApi.set(input),
    onSuccess: (data) => {
      setShownKey(data.key)
      setJustSet(true)
      setPastedKey('')
      onConfigured()
    },
  })

  const revealMutation = useMutation({
    mutationFn: secretsKeyApi.reveal,
    onSuccess: (data) => {
      setShownKey(data.key)
      setJustSet(false)
    },
  })

  async function copyKey() {
    if (!shownKey) return
    await navigator.clipboard.writeText(shownKey)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const inputClass =
    'w-full bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm text-white font-mono placeholder-gray-400 focus:outline-none focus:border-blue-500'

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">Secrets Encryption</h2>
      <p className="text-sm text-gray-400 mb-4">
        The key that encrypts every project&apos;s secrets in the shared database. The same key is
        required on every machine that shares this database — generate one here, or paste an existing
        key to unlock a second machine.
      </p>

      {isLoading && <p className="text-sm text-gray-500">Loading...</p>}

      {/* Managed by the environment — no set control, reveal still allowed. */}
      {status?.source === 'env' && (
        <p className="text-sm text-gray-300">
          Managed by <code className="font-mono text-gray-200">DIALOCUS_SECRETS_KEY</code> on this host.
        </p>
      )}

      {/* Enabled via the per-host file — reveal to copy; no re-set (no rotation). */}
      {status?.source === 'file' && (
        <p className="text-sm text-gray-300">Secrets encryption is enabled on this machine.</p>
      )}

      {/* Not configured — the setup control. Exactly one primary button (Generate). */}
      {status && status.source === null && (
        <div className="space-y-4 max-w-md">
          <button
            onClick={() => setMutation.mutate({ generate: true })}
            disabled={setMutation.isPending}
            className="text-sm bg-blue-600 text-white rounded px-4 py-1.5 hover:bg-blue-500 disabled:opacity-50"
          >
            {setMutation.isPending ? 'Setting...' : 'Generate a key'}
          </button>

          <div className="flex items-center gap-2 text-xs text-gray-500">
            <span className="h-px flex-1 bg-gray-700" />
            or paste an existing key
            <span className="h-px flex-1 bg-gray-700" />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={pastedKey}
              onChange={(e) => setPastedKey(e.target.value)}
              placeholder="Paste a key from another machine"
              className={inputClass}
            />
            <button
              onClick={() => setMutation.mutate({ key: pastedKey })}
              disabled={setMutation.isPending || pastedKey.trim().length === 0}
              className="shrink-0 text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
            >
              Use this key
            </button>
          </div>
        </div>
      )}

      {/* Reveal control — available whenever a key is configured. */}
      {status && status.source !== null && !shownKey && (
        <button
          onClick={() => revealMutation.mutate()}
          disabled={revealMutation.isPending}
          className="mt-3 text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {revealMutation.isPending ? 'Revealing...' : 'Reveal key'}
        </button>
      )}

      {/* The key, shown once for copying — after a successful set or on reveal. */}
      {shownKey && (
        <div className="mt-4 max-w-md space-y-2">
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 break-all bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm font-mono text-white">
              {shownKey}
            </code>
            <button
              onClick={copyKey}
              className="shrink-0 text-sm border border-gray-600 text-gray-300 rounded px-3 py-2 hover:bg-gray-700/50"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          {justSet && (
            <p className="text-xs text-yellow-300">
              Save this key. The identical key is required on every machine that shares this database.
              If you lose it, the encrypted secrets cannot be recovered.
            </p>
          )}
        </div>
      )}

      {setMutation.isError && <p className="text-sm text-red-400 mt-3">{(setMutation.error as Error).message}</p>}
      {revealMutation.isError && <p className="text-sm text-red-400 mt-3">{(revealMutation.error as Error).message}</p>}
    </section>
  )
}

function ClaudeMdTemplateSection() {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [feedback, setFeedback] = useState('')

  const { data, isLoading } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  useEffect(() => {
    if (data) setDraft(data.claudeMdTemplate ?? '')
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => configApi.update({ claudeMdTemplate: draft }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] })
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    },
  })

  if (isLoading) return <p className="text-sm text-gray-500 mt-4">Loading...</p>

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">CLAUDE.md Template</h2>
      <p className="text-sm text-gray-400 mb-2">
        Template with placeholders: {'{{product.md}}'}, {'{{engineering.md}}'}, {'{{frontend.md}}'}, {'{{backend.md}}'}, {'{{tools}}'}
      </p>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="# Project\n\n## Product\n{{product.md}}\n\n## Engineering\n{{engineering.md}}\n\n## Standards\n{{frontend.md}}\n{{backend.md}}\n\n## Tools\n{{tools}}"
        className="w-full min-h-[200px] bg-transparent text-gray-200 text-sm font-mono border border-gray-700 rounded px-3 py-2 resize-none focus:outline-none focus:border-gray-500 placeholder:text-gray-600"
      />
      <div className="flex items-center gap-3 mt-3">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        {feedback && <span className="text-sm text-green-400">{feedback}</span>}
      </div>
    </section>
  )
}

function StandardsSection({ title, field, placeholder }: {
  title: string
  field: 'frontendMd' | 'backendMd' | 'deploymentMd' | 'testSetupInstructionsMd'
  placeholder: string
}) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [feedback, setFeedback] = useState('')

  const { data } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  useEffect(() => {
    if (data) setDraft(data[field] ?? '')
  }, [data, field])

  const saveMutation = useMutation({
    mutationFn: () => configApi.update({ [field]: draft }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] })
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    },
  })

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">{title}</h2>
      <p className="text-sm text-gray-400 mb-2">
        Shared across all projects. Synced as siblings of CLAUDE.md in each project directory.
      </p>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={placeholder}
        className="w-full min-h-[150px] bg-transparent text-gray-200 text-sm font-mono border border-gray-700 rounded px-3 py-2 resize-none focus:outline-none focus:border-gray-500 placeholder:text-gray-600"
      />
      <div className="flex items-center gap-3 mt-3">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        {feedback && <span className="text-sm text-green-400">{feedback}</span>}
      </div>
    </section>
  )
}

function ToolsSection() {
  const queryClient = useQueryClient()
  const [tools, setTools] = useState<Tool[]>([])
  const [feedback, setFeedback] = useState('')

  const { data } = useQuery({
    queryKey: ['config'],
    queryFn: configApi.get,
  })

  useEffect(() => {
    if (data) setTools(data.tools ?? [])
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => configApi.update({ tools }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] })
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    },
  })

  const addTool = () => {
    setTools([...tools, { name: '', description: '', path: '' }])
  }

  const removeTool = (index: number) => {
    setTools(tools.filter((_, i) => i !== index))
  }

  const updateTool = (index: number, field: keyof Tool, value: string) => {
    setTools(tools.map((t, i) => i === index ? { ...t, [field]: value } : t))
  }

  return (
    <section>
      <h2 className="text-base font-medium text-white mt-10 mb-1">Tools</h2>
      <p className="text-sm text-gray-400 mb-4">
        Tools available to Claude Code. Rendered into CLAUDE.md on sync.
      </p>

      <div className="space-y-3">
        {tools.map((tool, i) => (
          <div key={i} className="border border-gray-700 rounded p-3 space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={tool.name}
                onChange={(e) => updateTool(i, 'name', e.target.value)}
                placeholder="Tool name"
                className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
              />
              <button
                onClick={() => removeTool(i)}
                className="text-gray-400 hover:text-red-400 text-sm px-2"
              >
                Remove
              </button>
            </div>
            <input
              type="text"
              value={tool.description}
              onChange={(e) => updateTool(i, 'description', e.target.value)}
              placeholder="Description"
              className="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
            />
            <input
              type="text"
              value={tool.path}
              onChange={(e) => updateTool(i, 'path', e.target.value)}
              placeholder="/path/to/script.sh"
              className="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
            />
          </div>
        ))}
      </div>

      <div className="flex items-center gap-3 mt-3">
        <button
          onClick={addTool}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50"
        >
          + Add Tool
        </button>
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save Tools'}
        </button>
        {feedback && <span className="text-sm text-green-400">{feedback}</span>}
      </div>
    </section>
  )
}

function SyncAllSection() {
  const [result, setResult] = useState<{ synced: number; projects: string[] } | null>(null)

  const syncMutation = useMutation({
    mutationFn: configApi.syncAll,
    onSuccess: (data) => {
      setResult(data)
      setTimeout(() => setResult(null), 5000)
    },
  })

  return (
    <section className="mt-10 mb-10">
      <h2 className="text-base font-medium text-white mb-1">Sync All Projects</h2>
      <p className="text-sm text-gray-400 mb-4">
        Write assembled CLAUDE.md + standards files to all project directories.
      </p>
      <button
        onClick={() => syncMutation.mutate()}
        disabled={syncMutation.isPending}
        className="text-sm bg-blue-600 text-white rounded px-4 py-1.5 hover:bg-blue-500 disabled:opacity-50"
      >
        {syncMutation.isPending ? 'Syncing...' : 'Sync All'}
      </button>
      {result && (
        <p className="text-sm text-green-400 mt-2">
          Synced {result.synced} project{result.synced !== 1 ? 's' : ''}: {result.projects.join(', ')}
        </p>
      )}
    </section>
  )
}
