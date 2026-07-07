import { useState, useEffect } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { secretsApi } from '../api.js'
import type { SecretsReconcile, SecretsImportPreview, SecretsPatch } from '../api.js'

// One editable row in the masked secrets editor.
type Row = {
  id: number
  key: string
  scope: 'shared' | 'perEnv'
  value: string
  isTracked: boolean // existed on the server when the editor loaded
  loaded: boolean    // value has been fetched (tracked) or typed (new)
  revealed: boolean  // value is shown as plaintext
  touched: boolean   // value changed since load — only touched values are saved
}

let nextRowId = 1

export function SecretsSettings({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['secrets', projectId] })

  const { data: secrets, error } = useQuery({
    queryKey: ['secrets', projectId],
    queryFn: () => secretsApi.list(projectId),
    refetchOnWindowFocus: false, // don't wipe in-progress edits on focus
    retry: false, // a locked machine is a deterministic state — don't hammer it
  })

  // When this host has no DIALOCUS_SECRETS_KEY, the API locks every secrets
  // endpoint (400). Show the operator what to do instead of a generic failure.
  const isLocked = error instanceof Error && error.message.startsWith('Secrets locked')

  // The active environment governs which value per-env rows show, and the
  // Write/Import targets. Defaults to 'local' (the dev environment).
  const [activeEnv, setActiveEnv] = useState('local')
  const [rows, setRows] = useState<Row[]>([])

  // Reset the draft from server truth on load and after every mutation
  // (mutations invalidate this query, so the editor re-syncs).
  useEffect(() => {
    if (!secrets) return
    setRows(
      secrets.keys.map((info) => ({
        id: nextRowId++,
        key: info.name,
        scope: info.scope,
        value: '',
        isTracked: true,
        loaded: false,
        revealed: false,
        touched: false,
      })),
    )
  }, [secrets])

  const updateRow = (id: number, patch: Partial<Row>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))

  // Switching environments re-masks per-env rows: their value belongs to the
  // env that was active, so it must be re-fetched for the new one. Shared rows
  // are identical everywhere and keep their state.
  function switchEnv(env: string) {
    setActiveEnv(env)
    setRows((prev) =>
      prev.map((r) =>
        r.scope === 'perEnv' ? { ...r, value: '', loaded: false, revealed: false, touched: false } : r,
      ),
    )
  }

  async function toggleReveal(row: Row) {
    if (row.revealed) return updateRow(row.id, { revealed: false })
    if (row.isTracked && !row.loaded) {
      const { value } = await secretsApi.reveal(projectId, row.key, activeEnv)
      return updateRow(row.id, { value, loaded: true, revealed: true })
    }
    updateRow(row.id, { revealed: true })
  }

  const addRow = (key = '') =>
    setRows((prev) => [
      ...prev,
      { id: nextRowId++, key, scope: 'shared', value: '', isTracked: false, loaded: true, revealed: true, touched: true },
    ])

  // Toggle a key between shared and per-env. Tracked keys go through the server
  // (value-preserving, server-side). A brand-new unsaved row just flips locally —
  // it lands in the chosen layer on the next Save.
  const scopeMutation = useMutation({
    mutationFn: (body: { key: string; scope: 'shared' | 'perEnv'; fromEnv?: string }) =>
      secretsApi.setScope(projectId, body),
    onSuccess: invalidate,
  })

  function toggleScope(row: Row) {
    const nextScope = row.scope === 'shared' ? 'perEnv' : 'shared'
    if (!row.isTracked) {
      return updateRow(row.id, { scope: nextScope, touched: true })
    }
    if (nextScope === 'shared') {
      const ok = window.confirm(
        `Collapse "${row.key}" to a single shared value? Other environments' values for this key will be discarded — only ${activeEnv}'s value is kept.`,
      )
      if (!ok) return
      scopeMutation.mutate({ key: row.key, scope: 'shared', fromEnv: activeEnv })
    } else {
      scopeMutation.mutate({ key: row.key, scope: 'perEnv' })
    }
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!secrets) throw new Error('Secrets not loaded')
      const patch: SecretsPatch = { shared: { set: {}, remove: [] }, byEnvironment: {} }
      const ensureEnv = (env: string) => (patch.byEnvironment![env] ??= { set: {}, remove: [] })

      for (const row of rows) {
        const key = row.key.trim()
        if (!key) continue
        if (!row.isTracked || row.touched) {
          if (row.scope === 'shared') patch.shared!.set![key] = row.value
          else ensureEnv(activeEnv).set![key] = row.value
        }
      }
      // Removed rows: a tracked key no longer present. Shared keys remove once;
      // per-env keys must be removed from every environment to fully drop them.
      const presentKeys = new Set(rows.map((r) => r.key.trim()))
      for (const info of secrets.keys) {
        if (presentKeys.has(info.name)) continue
        if (info.scope === 'shared') patch.shared!.remove!.push(info.name)
        else for (const env of secrets.environments) ensureEnv(env).remove!.push(info.name)
      }
      return secretsApi.save(projectId, patch)
    },
    onSuccess: invalidate,
  })

  const writeEnvMutation = useMutation({
    mutationFn: () => secretsApi.writeEnv(projectId, activeEnv),
  })

  const pushMutation = useMutation({
    mutationFn: () => secretsApi.pushGithub(projectId),
    onSuccess: invalidate,
  })

  const [reconcile, setReconcile] = useState<SecretsReconcile | null>(null)
  const reconcileMutation = useMutation({
    mutationFn: () => secretsApi.reconcile(projectId),
    onSuccess: (data) => {
      setReconcile(data)
      invalidate()
    },
  })

  // Import preview: fetch the diff first (no writes), show it, then confirm to apply.
  const [importPreview, setImportPreview] = useState<SecretsImportPreview | null>(null)
  const importPreviewMutation = useMutation({
    mutationFn: () => secretsApi.importEnv(projectId, activeEnv, false),
    onSuccess: (data) => setImportPreview(data),
  })
  const importApplyMutation = useMutation({
    mutationFn: () => secretsApi.importEnv(projectId, activeEnv, true),
    onSuccess: () => {
      setImportPreview(null)
      invalidate()
    },
  })

  const environments = secrets?.environments ?? ['local', 'prod']
  const missingRequired = secrets?.missingRequired ?? []

  const [newEnvName, setNewEnvName] = useState('')
  const envMutation = useMutation({
    mutationFn: (body: { add?: string[]; remove?: string[] }) => secretsApi.manageEnvironments(projectId, body),
    onSuccess: invalidate,
  })
  function addEnvironment() {
    const name = newEnvName.trim()
    if (!/^[a-z][a-z0-9-]*$/.test(name)) return
    envMutation.mutate({ add: [name] }, { onSuccess: () => { invalidate(); setNewEnvName(''); switchEnv(name) } })
  }
  function removeEnvironment(env: string) {
    if (!window.confirm(`Remove the "${env}" environment? Its per-environment values will be dropped.`)) return
    envMutation.mutate(
      { remove: [env] },
      { onSuccess: () => { invalidate(); if (activeEnv === env) switchEnv('prod') } },
    )
  }

  if (isLocked) {
    return (
      <div className="rounded border border-yellow-600/50 bg-yellow-500/10 p-4">
        <p className="text-sm font-medium text-yellow-300">Secrets are locked on this machine</p>
        <p className="text-xs text-yellow-200/70 mt-1">
          The encryption key isn&apos;t set on this machine. Set it in{' '}
          <Link to="/settings" className="underline hover:text-yellow-100">
            Global Settings → Secrets Encryption
          </Link>{' '}
          to read and manage secrets here.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Active-environment selector */}
      <div>
        <label className="block text-sm font-medium text-gray-300 mb-2">Environment</label>
        <div className="flex flex-wrap items-center gap-2">
          {environments.map((env) => (
            <div key={env} className="flex items-center">
              <button
                onClick={() => switchEnv(env)}
                className={`px-3 py-1.5 text-sm font-mono rounded-l border transition-colors ${
                  env === activeEnv
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-gray-700 border-gray-600 text-gray-300 hover:border-gray-400'
                } ${env === 'local' || env === 'prod' ? 'rounded-r' : ''}`}
              >
                {env}
              </button>
              {env !== 'local' && env !== 'prod' && (
                <button
                  onClick={() => removeEnvironment(env)}
                  disabled={envMutation.isPending}
                  className="px-2 py-1.5 text-sm rounded-r border border-l-0 border-gray-600 text-gray-500 hover:text-red-400 disabled:opacity-50 transition-colors"
                  title={`Remove ${env}`}
                >
                  &times;
                </button>
              )}
            </div>
          ))}
          <input
            type="text"
            value={newEnvName}
            onChange={(e) => setNewEnvName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addEnvironment()}
            placeholder="new-env"
            className="w-28 bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm font-mono text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
          />
          <button
            onClick={addEnvironment}
            disabled={envMutation.isPending || !/^[a-z][a-z0-9-]*$/.test(newEnvName.trim())}
            className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-40 transition-colors"
          >
            + add
          </button>
        </div>
      </div>

      {/* Required-but-missing secrets from the deploy manifest (prod) */}
      {missingRequired.length > 0 && (
        <div className="rounded border border-yellow-600/50 bg-yellow-500/10 p-3">
          <p className="text-sm font-medium text-yellow-300">Required secrets missing (prod)</p>
          <p className="text-xs text-yellow-200/70 mt-0.5 mb-2">
            The deploy manifest requires these in prod — add them below.
          </p>
          <div className="flex flex-wrap gap-2">
            {missingRequired.map((name) => (
              <button
                key={name}
                onClick={() => addRow(name)}
                className="px-2 py-0.5 text-xs font-mono rounded border border-yellow-500/40 text-yellow-200 hover:bg-yellow-500/10 transition-colors"
              >
                + {name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Key/value editor */}
      <div>
        <label className="block text-sm font-medium text-gray-300 mb-2">Secrets</label>
        <div className="space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center gap-2">
              <div className="w-full md:w-1/3 flex items-center gap-1.5">
                <input
                  type="text"
                  value={row.key}
                  onChange={(e) => updateRow(row.id, { key: e.target.value })}
                  readOnly={row.isTracked}
                  placeholder="KEY"
                  className={`flex-1 min-w-0 bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-500 ${
                    row.isTracked ? 'text-gray-400' : 'text-white'
                  }`}
                />
                {row.scope === 'perEnv' && (
                  <span className="shrink-0 px-1.5 py-0.5 text-[10px] uppercase tracking-wide rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">
                    per-env
                  </span>
                )}
              </div>
              <input
                type={row.revealed ? 'text' : 'password'}
                value={row.value}
                onChange={(e) => updateRow(row.id, { value: e.target.value, touched: true, loaded: true })}
                placeholder={row.isTracked && !row.loaded ? '•••••••• (hidden)' : 'value'}
                className="flex-1 min-w-0 bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white font-mono placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
              <button
                onClick={() => toggleReveal(row)}
                className="px-2 py-2 text-xs text-gray-400 hover:text-white transition-colors"
                title={row.revealed ? 'Hide' : 'Reveal'}
              >
                {row.revealed ? 'Hide' : 'Reveal'}
              </button>
              <button
                onClick={() => toggleScope(row)}
                disabled={scopeMutation.isPending}
                className={`px-2 py-2 text-xs transition-colors disabled:opacity-50 ${
                  row.scope === 'perEnv' ? 'text-purple-300 hover:text-purple-200' : 'text-gray-400 hover:text-white'
                }`}
                title={row.scope === 'perEnv' ? 'Make shared across environments' : 'Vary per environment'}
              >
                {row.scope === 'perEnv' ? 'Shared' : 'Per-env'}
              </button>
              <button
                onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
                className="px-2 py-2 text-gray-500 hover:text-red-400 transition-colors"
                title="Remove"
              >
                &times;
              </button>
            </div>
          ))}
        </div>
        <button
          onClick={() => addRow()}
          className="mt-2 px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white transition-colors"
        >
          + Add secret
        </button>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap gap-2 pt-1">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        <button
          onClick={() => writeEnvMutation.mutate()}
          disabled={writeEnvMutation.isPending}
          className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {writeEnvMutation.isPending ? 'Writing...' : `Write .env (${activeEnv})`}
        </button>
        <button
          onClick={() => importPreviewMutation.mutate()}
          disabled={importPreviewMutation.isPending}
          className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {importPreviewMutation.isPending ? 'Reading .env...' : `Import from .env (${activeEnv})`}
        </button>
        <button
          onClick={() => pushMutation.mutate()}
          disabled={pushMutation.isPending}
          className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {pushMutation.isPending ? 'Pushing...' : 'Push to GitHub (prod)'}
        </button>
        <button
          onClick={() => reconcileMutation.mutate()}
          disabled={reconcileMutation.isPending}
          className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {reconcileMutation.isPending ? 'Reconciling...' : 'Reconcile (prod)'}
        </button>
      </div>

      {/* Inline feedback */}
      <div className="space-y-1 text-sm">
        {saveMutation.isSuccess && <p className="text-green-400">Secrets saved</p>}
        {saveMutation.isError && <p className="text-red-400">{(saveMutation.error as Error).message}</p>}
        {scopeMutation.isError && <p className="text-red-400">{(scopeMutation.error as Error).message}</p>}
        {envMutation.isError && <p className="text-red-400">{(envMutation.error as Error).message}</p>}
        {writeEnvMutation.isSuccess && (
          <p className="text-green-400">
            Wrote .env for {writeEnvMutation.data.env} ({writeEnvMutation.data.wrote.length} keys)
          </p>
        )}
        {writeEnvMutation.isError && <p className="text-red-400">{(writeEnvMutation.error as Error).message}</p>}
        {importPreviewMutation.isError && <p className="text-red-400">{(importPreviewMutation.error as Error).message}</p>}
        {importApplyMutation.isError && <p className="text-red-400">{(importApplyMutation.error as Error).message}</p>}
        {pushMutation.isSuccess && (
          <p className="text-green-400">Pushed {pushMutation.data.pushed.length} secrets to GitHub</p>
        )}
        {pushMutation.isError && <p className="text-red-400">{(pushMutation.error as Error).message}</p>}
        {reconcileMutation.isError && <p className="text-red-400">{(reconcileMutation.error as Error).message}</p>}
      </div>

      {/* Import preview — review the diff before merging it into the store */}
      {importPreview && (
        <div className="rounded border border-blue-600/40 bg-blue-500/5 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-blue-200">
              Import from .env → {activeEnv}
            </p>
            <button
              onClick={() => setImportPreview(null)}
              className="text-xs text-gray-400 hover:text-white transition-colors"
            >
              Dismiss
            </button>
          </div>

          <ImportBucket title="New" tone="green" empty="No new keys.">
            {importPreview.new.map((e) => (
              <li key={e.key} className="text-xs font-mono text-green-300">
                {e.key} <span className="text-green-400/50">→ per-env ({activeEnv})</span>
              </li>
            ))}
          </ImportBucket>

          <ImportBucket title="Changed" tone="yellow" empty="No changed keys.">
            {importPreview.changed.map((e) => (
              <li key={e.key} className="text-xs font-mono text-yellow-300">
                {e.key} <span className="text-yellow-400/60">will change</span>
                {e.affectsAllEnvironments && (
                  <span className="ml-1 text-yellow-400/80">— affects all environments (shared)</span>
                )}
              </li>
            ))}
          </ImportBucket>

          <ImportBucket title="Unchanged" tone="gray" empty="None.">
            {importPreview.unchanged.map((e) => (
              <li key={e.key} className="text-xs font-mono text-gray-400">{e.key}</li>
            ))}
          </ImportBucket>

          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={() => importApplyMutation.mutate()}
              disabled={importApplyMutation.isPending || (importPreview.new.length === 0 && importPreview.changed.length === 0)}
              className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
            >
              {importApplyMutation.isPending ? 'Importing...' : 'Confirm import'}
            </button>
            {importPreview.new.length === 0 && importPreview.changed.length === 0 && (
              <span className="text-xs text-gray-400">Nothing to import — the store already matches .env.</span>
            )}
          </div>
        </div>
      )}

      {/* Reconcile drift buckets (prod) */}
      {reconcile && (
        <div className="space-y-3">
          {/* The forgotten ones — visually prominent */}
          <div className="rounded border border-red-600/50 bg-red-500/10 p-3">
            <p className="text-sm font-medium text-red-300">In GitHub but not tracked</p>
            <p className="text-xs text-red-200/70 mt-0.5">
              Secrets in GitHub Actions with no local record — the forgotten ones.
            </p>
            {reconcile.inGitHubNotTracked.length === 0 ? (
              <p className="text-xs text-gray-400 mt-2">None — everything in GitHub is tracked.</p>
            ) : (
              <ul className="mt-2 space-y-1">
                {reconcile.inGitHubNotTracked.map((s) => (
                  <li key={s.name} className="flex justify-between text-xs font-mono text-red-200">
                    <span>{s.name}</span>
                    <span className="text-red-300/50">{new Date(s.updatedAt).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded border border-gray-700 bg-gray-800/50 p-3">
            <p className="text-sm font-medium text-gray-300">Tracked but not pushed</p>
            {reconcile.trackedNotPushed.length === 0 ? (
              <p className="text-xs text-gray-500 mt-1">None.</p>
            ) : (
              <ul className="mt-1 space-y-0.5">
                {reconcile.trackedNotPushed.map((name) => (
                  <li key={name} className="text-xs font-mono text-gray-300">{name}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded border border-gray-700 bg-gray-800/50 p-3">
            <p className="text-sm font-medium text-gray-300">Required but missing</p>
            {reconcile.missingRequired.length === 0 ? (
              <p className="text-xs text-gray-500 mt-1">None.</p>
            ) : (
              <ul className="mt-1 space-y-0.5">
                {reconcile.missingRequired.map((name) => (
                  <li key={name} className="text-xs font-mono text-yellow-300">{name}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// A labeled list of import-diff entries; renders an empty hint when there are none.
function ImportBucket({
  title,
  tone,
  empty,
  children,
}: {
  title: string
  tone: 'green' | 'yellow' | 'gray'
  empty: string
  children: ReactNode[]
}) {
  const heading = { green: 'text-green-300', yellow: 'text-yellow-300', gray: 'text-gray-300' }[tone]
  return (
    <div>
      <p className={`text-xs font-medium ${heading}`}>
        {title} ({children.length})
      </p>
      {children.length === 0 ? (
        <p className="text-xs text-gray-500 mt-0.5">{empty}</p>
      ) : (
        <ul className="mt-1 space-y-0.5">{children}</ul>
      )}
    </div>
  )
}
