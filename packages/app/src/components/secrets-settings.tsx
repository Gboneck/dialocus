import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { secretsApi } from '../api.js'
import type { SecretsReconcile } from '../api.js'

// One editable row in the masked secrets editor.
type Row = {
  id: number
  key: string
  value: string
  isTracked: boolean // existed on the server when the editor loaded
  loaded: boolean    // value has been fetched (tracked) or typed (new)
  revealed: boolean  // value is shown as plaintext
  touched: boolean   // value changed since load — only touched values are saved
}

let nextRowId = 1

export function SecretsSettings({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()

  const { data: secrets } = useQuery({
    queryKey: ['secrets', projectId],
    queryFn: () => secretsApi.list(projectId),
    refetchOnWindowFocus: false, // don't wipe in-progress edits on focus
  })

  const [rows, setRows] = useState<Row[]>([])
  const [trackedKeys, setTrackedKeys] = useState<string[]>([])

  // Reset the draft from server truth on load and after every mutation
  // (mutations invalidate this query, so the editor re-syncs).
  useEffect(() => {
    if (!secrets) return
    setTrackedKeys(secrets.keys)
    setRows(
      secrets.keys.map((key) => ({
        id: nextRowId++,
        key,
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

  async function toggleReveal(row: Row) {
    if (row.revealed) return updateRow(row.id, { revealed: false })
    if (row.isTracked && !row.loaded) {
      const { value } = await secretsApi.reveal(projectId, row.key)
      return updateRow(row.id, { value, loaded: true, revealed: true })
    }
    updateRow(row.id, { revealed: true })
  }

  const addRow = (key = '') =>
    setRows((prev) => [
      ...prev,
      { id: nextRowId++, key, value: '', isTracked: false, loaded: true, revealed: true, touched: true },
    ])

  const saveMutation = useMutation({
    mutationFn: () => {
      const set: Record<string, string> = {}
      for (const row of rows) {
        const key = row.key.trim()
        if (!key) continue
        if (!row.isTracked || row.touched) set[key] = row.value
      }
      const presentKeys = new Set(rows.map((r) => r.key.trim()))
      const remove = trackedKeys.filter((key) => !presentKeys.has(key))
      return secretsApi.save(projectId, { set, remove })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['secrets', projectId] }),
  })

  const writeEnvMutation = useMutation({
    mutationFn: () => secretsApi.writeEnv(projectId),
  })

  const pushMutation = useMutation({
    mutationFn: () => secretsApi.pushGithub(projectId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['secrets', projectId] }),
  })

  const [reconcile, setReconcile] = useState<SecretsReconcile | null>(null)
  const reconcileMutation = useMutation({
    mutationFn: () => secretsApi.reconcile(projectId),
    onSuccess: (data) => {
      setReconcile(data)
      queryClient.invalidateQueries({ queryKey: ['secrets', projectId] })
    },
  })

  const missingRequired = secrets?.missingRequired ?? []

  return (
    <div className="space-y-6">
      {/* Required-but-missing secrets from the deploy manifest */}
      {missingRequired.length > 0 && (
        <div className="rounded border border-yellow-600/50 bg-yellow-500/10 p-3">
          <p className="text-sm font-medium text-yellow-300">Required secrets missing</p>
          <p className="text-xs text-yellow-200/70 mt-0.5 mb-2">
            The deploy manifest requires these — add them below.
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
            <div key={row.id} className="flex items-center gap-2">
              <input
                type="text"
                value={row.key}
                onChange={(e) => updateRow(row.id, { key: e.target.value })}
                readOnly={row.isTracked}
                placeholder="KEY"
                className={`w-1/3 bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-500 ${
                  row.isTracked ? 'text-gray-400' : 'text-white'
                }`}
              />
              <input
                type={row.revealed ? 'text' : 'password'}
                value={row.value}
                onChange={(e) => updateRow(row.id, { value: e.target.value, touched: true, loaded: true })}
                placeholder={row.isTracked && !row.loaded ? '•••••••• (hidden)' : 'value'}
                className="flex-1 bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white font-mono placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
              <button
                onClick={() => toggleReveal(row)}
                className="px-2 py-2 text-xs text-gray-400 hover:text-white transition-colors"
                title={row.revealed ? 'Hide' : 'Reveal'}
              >
                {row.revealed ? 'Hide' : 'Reveal'}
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
          {writeEnvMutation.isPending ? 'Writing...' : 'Write .env'}
        </button>
        <button
          onClick={() => pushMutation.mutate()}
          disabled={pushMutation.isPending}
          className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {pushMutation.isPending ? 'Pushing...' : 'Push to GitHub'}
        </button>
        <button
          onClick={() => reconcileMutation.mutate()}
          disabled={reconcileMutation.isPending}
          className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {reconcileMutation.isPending ? 'Reconciling...' : 'Reconcile'}
        </button>
      </div>

      {/* Inline feedback */}
      <div className="space-y-1 text-sm">
        {saveMutation.isSuccess && <p className="text-green-400">Secrets saved</p>}
        {saveMutation.isError && <p className="text-red-400">{(saveMutation.error as Error).message}</p>}
        {writeEnvMutation.isSuccess && (
          <p className="text-green-400">Wrote .env ({writeEnvMutation.data.wrote.length} keys)</p>
        )}
        {writeEnvMutation.isError && <p className="text-red-400">{(writeEnvMutation.error as Error).message}</p>}
        {pushMutation.isSuccess && (
          <p className="text-green-400">Pushed {pushMutation.data.pushed.length} secrets to GitHub</p>
        )}
        {pushMutation.isError && <p className="text-red-400">{(pushMutation.error as Error).message}</p>}
        {reconcileMutation.isError && <p className="text-red-400">{(reconcileMutation.error as Error).message}</p>}
      </div>

      {/* Reconcile drift buckets */}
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
