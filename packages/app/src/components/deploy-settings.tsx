import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { projectsApi, deployApi, provisioningApi } from '../api.js'
import type { Deployment } from '@dialocus/shared'
import {
  EMPTY_LINKED_ACCOUNT_SELECTIONS,
  LINKED_ACCOUNT_FIELDS,
  linkedAccountOptions,
  linkedAccountsSavePayload,
  selectionsFromProject,
  type LinkedAccountKey,
  type LinkedAccountSelections,
} from './linked-accounts.js'

// Deploy config fields edited on this tab. The first five are the manifest
// params required to scaffold/deploy; the last three have sensible defaults.
const CONFIG_FIELDS = [
  { key: 'gcpProject', label: 'GCP Project', placeholder: 'my-gcp-project', required: true },
  { key: 'region', label: 'Region', placeholder: 'us-central1', required: true },
  { key: 'apiServiceName', label: 'API Service Name', placeholder: 'my-api', required: true },
  { key: 'firebaseProject', label: 'Firebase Project', placeholder: 'my-firebase-project', required: true },
  { key: 'hostingSite', label: 'Hosting Site', placeholder: 'my-site', required: true },
  { key: 'deployWorkflow', label: 'Deploy Workflow', placeholder: 'deploy.yml', required: false },
  { key: 'deployRef', label: 'Deploy Ref', placeholder: 'main', required: false },
  { key: 'productionUrl', label: 'Production URL', placeholder: 'https://app.example.com', required: false },
] as const

type ConfigKey = (typeof CONFIG_FIELDS)[number]['key']

const REQUIRED_KEYS = CONFIG_FIELDS.filter((f) => f.required).map((f) => f.key)

const TERMINAL: Deployment['status'][] = ['success', 'failed', 'cancelled']

// A deploy's status mapped to its badge label + dot/text color. Idle is the
// no-deployments case.
function statusBadge(status: Deployment['status'] | 'idle'): { text: string; dot: string; text_color: string } {
  switch (status) {
    case 'success': return { text: 'Success', dot: 'bg-green-400', text_color: 'text-green-400' }
    case 'failed': return { text: 'Failed', dot: 'bg-red-400', text_color: 'text-red-400' }
    case 'cancelled': return { text: 'Cancelled', dot: 'bg-gray-400', text_color: 'text-gray-400' }
    case 'queued':
    case 'in_progress': return { text: 'Deploying', dot: 'bg-yellow-400', text_color: 'text-yellow-400' }
    default: return { text: 'Idle', dot: 'bg-gray-600', text_color: 'text-gray-500' }
  }
}

export function DeploySettings({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()

  const { data: project } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsApi.get(projectId),
  })

  const [config, setConfig] = useState<Record<ConfigKey, string>>(
    () => Object.fromEntries(CONFIG_FIELDS.map((f) => [f.key, ''])) as Record<ConfigKey, string>,
  )

  useEffect(() => {
    if (!project) return
    setConfig(
      Object.fromEntries(
        CONFIG_FIELDS.map((f) => [f.key, (project as Record<string, unknown>)[f.key] as string ?? '']),
      ) as Record<ConfigKey, string>,
    )
  }, [project])

  const setField = (key: ConfigKey, value: string) => setConfig((prev) => ({ ...prev, [key]: value }))

  const saveMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(projectId, Object.fromEntries(
        CONFIG_FIELDS.map((f) => [f.key, config[f.key].trim() || null]),
      )),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['project', projectId] }),
  })

  // Linked accounts (T-099): which host login each CLI runs as for this
  // project. Same seed/save shape as the config above, but selects fed by the
  // host's logins — the pure rules live in linked-accounts.ts.
  const { data: auth } = useQuery({ queryKey: ['provisioning-auth'], queryFn: provisioningApi.auth })

  const [linkedAccounts, setLinkedAccounts] = useState<LinkedAccountSelections>(EMPTY_LINKED_ACCOUNT_SELECTIONS)

  useEffect(() => {
    if (project) setLinkedAccounts(selectionsFromProject(project))
  }, [project])

  const setLinkedAccount = (key: LinkedAccountKey, value: string) =>
    setLinkedAccounts((prev) => ({ ...prev, [key]: value }))

  const saveAccountsMutation = useMutation({
    mutationFn: () => projectsApi.update(projectId, linkedAccountsSavePayload(linkedAccounts)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['project', projectId] }),
  })

  // Completeness is checked against SAVED project truth — scaffold/deploy read
  // Mongo, so unsaved edits don't count. Missing required params block both.
  const missingParams = REQUIRED_KEYS.filter((key) => !((project as Record<string, unknown>)?.[key]))
  const paramsComplete = !!project && missingParams.length === 0

  const scaffoldMutation = useMutation({
    mutationFn: () => deployApi.scaffold(projectId),
  })

  const { data: deployments } = useQuery({
    queryKey: ['deployments', projectId],
    queryFn: () => deployApi.list(projectId),
    refetchInterval: (query) => {
      const data = query.state.data as Deployment[] | undefined
      const active = data?.some((d) => !TERMINAL.includes(d.status))
      return active ? 4000 : 20000
    },
  })

  const latest = deployments?.[0]
  const deployInFlight = !!latest && !TERMINAL.includes(latest.status)

  const triggerMutation = useMutation({
    mutationFn: () => deployApi.trigger(projectId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['deployments', projectId] }),
  })

  const badge = statusBadge(latest?.status ?? 'idle')

  return (
    <div className="space-y-8">
      {/* Status */}
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5 text-sm font-medium">
            <span className={`inline-block w-2 h-2 rounded-full ${badge.dot}`} />
            <span className={badge.text_color}>{badge.text}</span>
          </span>
          {latest && (
            <span className="text-xs text-gray-500 font-mono">
              {latest.sha.slice(0, 7)} · {latest.ref} · {new Date(latest.triggeredAt).toLocaleString()}
            </span>
          )}
        </div>
        {project?.productionUrl && (
          <a
            href={project.productionUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-block mt-2 text-sm text-blue-400 hover:text-blue-300"
          >
            {project.productionUrl} ↗
          </a>
        )}
      </div>

      {/* Actions */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => triggerMutation.mutate()}
            disabled={!paramsComplete || triggerMutation.isPending}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
          >
            {triggerMutation.isPending ? 'Triggering...' : 'Deploy'}
          </button>
          <button
            onClick={() => scaffoldMutation.mutate()}
            disabled={!paramsComplete || scaffoldMutation.isPending}
            className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
          >
            {scaffoldMutation.isPending ? 'Scaffolding...' : 'Scaffold deploy files'}
          </button>
        </div>
        {!paramsComplete && (
          <p className="text-xs text-yellow-400">
            Fill in and save the deploy config below first ({missingParams.join(', ') || 'required params'}).
          </p>
        )}
        {deployInFlight && (
          <p className="text-xs text-gray-400">A deploy is already running — GitHub manages concurrency.</p>
        )}
        {scaffoldMutation.isSuccess && (
          <p className="text-sm text-green-400">Wrote {scaffoldMutation.data.wrote.join(', ')}</p>
        )}
        {scaffoldMutation.isError && (
          <p className="text-sm text-red-400">{(scaffoldMutation.error as Error).message}</p>
        )}
        {triggerMutation.isError && (
          <p className="text-sm text-red-400">{(triggerMutation.error as Error).message}</p>
        )}
      </div>

      {/* History */}
      <div>
        <h3 className="text-sm font-medium text-gray-300 mb-2">History</h3>
        {deployments && deployments.length > 0 ? (
          <div>
            {deployments.map((d) => {
              const b = statusBadge(d.status)
              return (
                <div
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2.5 border-b border-gray-700/50 text-sm"
                >
                  <span className="inline-flex items-center gap-2">
                    <span className={`inline-block w-1.5 h-1.5 rounded-full ${b.dot}`} />
                    <span className={b.text_color}>{b.text}</span>
                    <span className="font-mono text-gray-400">{d.sha.slice(0, 7)}</span>
                    <span className="text-gray-500">{d.ref}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="text-xs text-gray-500">{new Date(d.triggeredAt).toLocaleString()}</span>
                    {d.runUrl && (
                      <a href={d.runUrl} target="_blank" rel="noreferrer" className="text-xs text-blue-400 hover:text-blue-300">
                        Run ↗
                      </a>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-sm text-gray-500">No deploys yet.</p>
        )}
      </div>

      {/* Config */}
      <div>
        <h3 className="text-sm font-medium text-gray-300 mb-2">Config</h3>
        <div className="space-y-4">
          {CONFIG_FIELDS.map((field) => (
            <div key={field.key}>
              <label className="block text-sm font-medium text-gray-300 mb-1">
                {field.label}
                {field.required && <span className="text-gray-500"> *</span>}
              </label>
              <input
                type="text"
                value={config[field.key]}
                onChange={(e) => setField(field.key, e.target.value)}
                placeholder={field.placeholder}
                className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-500 font-mono focus:outline-none focus:border-blue-500"
              />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 pt-4">
          <button
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
          >
            {saveMutation.isPending ? 'Saving...' : 'Save Config'}
          </button>
          {saveMutation.isSuccess && <span className="text-sm text-green-400">Deploy config saved</span>}
          {saveMutation.isError && <span className="text-sm text-red-400">{(saveMutation.error as Error).message}</span>}
        </div>
      </div>

      {/* Linked accounts */}
      <div>
        <h3 className="text-sm font-medium text-gray-300 mb-1">Linked Accounts</h3>
        <p className="text-xs text-gray-500 mb-4">
          CLI identities used for this project's provisioning, deploys, and git operations. Host default = the
          host's active login.
        </p>
        <div className="space-y-4">
          {LINKED_ACCOUNT_FIELDS.map((field) => {
            const options = linkedAccountOptions({
              hostAccounts: auth?.[field.cli].accounts,
              storedValue: project?.[field.key],
            })
            const selectedIsMissing = options.some((o) => o.missingOnHost && o.value === linkedAccounts[field.key])
            return (
              <div key={field.key}>
                <label className="block text-sm font-medium text-gray-300 mb-1">{field.label}</label>
                <select
                  value={linkedAccounts[field.key]}
                  onChange={(e) => setLinkedAccount(field.key, e.target.value)}
                  className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white font-mono focus:outline-none focus:border-blue-500"
                >
                  {options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {selectedIsMissing && (
                  <p className="text-xs text-amber-400 mt-1">
                    Not logged in on this host — CLI operations as this identity will fail here until you log in.
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <div className="flex items-center gap-2 pt-4">
          <button
            onClick={() => saveAccountsMutation.mutate()}
            disabled={saveAccountsMutation.isPending}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
          >
            {saveAccountsMutation.isPending ? 'Saving...' : 'Save Linked Accounts'}
          </button>
          {saveAccountsMutation.isSuccess && <span className="text-sm text-green-400">Linked accounts saved</span>}
          {saveAccountsMutation.isError && (
            <span className="text-sm text-red-400">{(saveAccountsMutation.error as Error).message}</span>
          )}
        </div>
      </div>
    </div>
  )
}
