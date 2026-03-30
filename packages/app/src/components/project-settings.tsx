import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi } from '../api.js'
import { MarkdownEditor } from './markdown-editor.js'

type SettingsTab = 'overview' | 'context'

export function ProjectSettings() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [settingsTab, setSettingsTab] = useState<SettingsTab>('overview')

  // --- Shared queries ---
  const { data: project } = useQuery({
    queryKey: ['project', params.projectId],
    queryFn: () => projectsApi.get(params.projectId),
  })

  // --- Overview state ---
  const [name, setName] = useState('')
  const [directory, setDirectory] = useState('')
  const [port, setPort] = useState('')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setDirectory(project.directory ?? '')
      setPort(project.port != null ? String(project.port) : '')
    }
  }, [project])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
        directory: directory.trim(),
        port: port.trim() ? Number(port.trim()) : null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  const syncMutation = useMutation({
    mutationFn: () => projectsApi.sync(params.projectId),
  })

  // --- Server status ---
  const { data: serverStatus } = useQuery({
    queryKey: ['serverStatus', params.projectId],
    queryFn: () => projectsApi.serverStatus(params.projectId),
    refetchInterval: 3000,
  })

  const startServerMutation = useMutation({
    mutationFn: () => projectsApi.startServer(params.projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['serverStatus', params.projectId] })
    },
  })

  const stopServerMutation = useMutation({
    mutationFn: () => projectsApi.stopServer(params.projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['serverStatus', params.projectId] })
    },
  })

  // --- Ticket queue ---
  const { data: ticketQueue } = useQuery({
    queryKey: ['ticketQueue', params.projectId],
    queryFn: () => projectsApi.ticketQueue(params.projectId),
  })

  // --- Context tab state ---
  const { data: productDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'product'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'product'),
  })

  const { data: engineeringDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'engineering'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'engineering'),
  })

  const [productMd, setProductMd] = useState('')
  const [engineeringMd, setEngineeringMd] = useState('')
  const [activeDocTab, setActiveDocTab] = useState<'product' | 'engineering'>('product')

  useEffect(() => {
    if (productDoc) setProductMd(productDoc.content)
  }, [productDoc])

  useEffect(() => {
    if (engineeringDoc) setEngineeringMd(engineeringDoc.content)
  }, [engineeringDoc])

  const saveDocMutation = useMutation({
    mutationFn: async () => {
      await Promise.all([
        projectsApi.saveDoc(params.projectId, 'product', productMd),
        projectsApi.saveDoc(params.projectId, 'engineering', engineeringMd),
      ])
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projectDoc', params.projectId] })
    },
  })

  const currentDoc = activeDocTab === 'product' ? productMd : engineeringMd
  const setCurrentDoc = activeDocTab === 'product' ? setProductMd : setEngineeringMd
  const wordCount = (currentDoc ?? '').split(/\s+/).filter(Boolean).length

  return (
    <div className="flex flex-col h-full">
      <div className="px-6 pt-6">
        <h2 className="text-lg font-semibold text-white">Project Settings</h2>

        <div className="flex items-center gap-1 mt-4">
          <button
            onClick={() => setSettingsTab('overview')}
            className={`px-3 py-1.5 text-sm font-medium rounded-t transition-colors ${
              settingsTab === 'overview'
                ? 'text-white border-b-2 border-blue-500'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            Overview
          </button>
          <button
            onClick={() => setSettingsTab('context')}
            className={`px-3 py-1.5 text-sm font-medium rounded-t transition-colors ${
              settingsTab === 'context'
                ? 'text-white border-b-2 border-blue-500'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            Context
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 max-w-2xl">
        {settingsTab === 'overview' && (
          <div className="space-y-6">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">Project Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">Directory</label>
              <input
                type="text"
                value={directory}
                onChange={(e) => setDirectory(e.target.value)}
                placeholder="/path/to/project"
                className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">Port</label>
              <input
                type="text"
                value={port}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === '' || /^\d+$/.test(v)) setPort(v)
                }}
                placeholder="3000"
                className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
              />
            </div>

            {/* Dev Server Controls */}
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">Dev Server</label>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => startServerMutation.mutate()}
                  disabled={startServerMutation.isPending}
                  className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  {startServerMutation.isPending ? 'Starting...' : 'Start'}
                </button>
                <button
                  onClick={() => stopServerMutation.mutate()}
                  disabled={stopServerMutation.isPending || !port.trim()}
                  className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  {stopServerMutation.isPending ? 'Stopping...' : 'Stop'}
                </button>
                <span className="flex items-center gap-1.5 text-sm">
                  <span
                    className={`inline-block w-2 h-2 rounded-full ${
                      serverStatus?.running ? 'bg-green-400' : 'bg-gray-600'
                    }`}
                  />
                  <span className={serverStatus?.running ? 'text-green-400' : 'text-gray-500'}>
                    {serverStatus?.running
                      ? `Running on :${serverStatus.port}`
                      : 'Not running'}
                  </span>
                </span>
              </div>
              {startServerMutation.isSuccess && (
                <p className="text-sm text-green-400 mt-1">Server started</p>
              )}
              {stopServerMutation.isSuccess && (
                <p className="text-sm text-green-400 mt-1">Server stopped</p>
              )}
              {startServerMutation.isError && (
                <p className="text-sm text-red-400 mt-1">Failed to start server</p>
              )}
              {stopServerMutation.isError && (
                <p className="text-sm text-red-400 mt-1">Failed to stop server</p>
              )}
            </div>

            {/* Ticket Queue */}
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">Ticket Queue</label>
              {ticketQueue && ticketQueue.lines.length > 0 ? (
                <ul className="space-y-1">
                  {ticketQueue.lines.map((line, i) => {
                    const isCompleted = line.trimStart().startsWith('✓') || line.trimStart().startsWith('[x]') || line.trimStart().startsWith('[X]')
                    return (
                      <li
                        key={i}
                        className={`text-sm font-mono py-0.5 ${
                          isCompleted ? 'text-gray-500 line-through' : 'text-gray-300'
                        }`}
                      >
                        {line}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="text-sm text-gray-500">No tickets in queue</p>
              )}
            </div>

            {/* Action buttons */}
            <div className="flex gap-2 pt-2">
              <button
                onClick={() => updateMutation.mutate()}
                disabled={!name.trim() || !directory.trim() || updateMutation.isPending}
                className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
              >
                {updateMutation.isPending ? 'Saving...' : 'Save Settings'}
              </button>
              <button
                onClick={() => syncMutation.mutate()}
                disabled={syncMutation.isPending}
                className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
              >
                {syncMutation.isPending ? 'Syncing...' : 'Sync CLAUDE.md'}
              </button>
              <button
                onClick={() => navigate({ to: '/projects/$projectId', params: { projectId: params.projectId } })}
                className="px-4 py-2 border border-gray-600 text-gray-300 rounded text-sm hover:border-gray-400 hover:text-white transition-colors"
              >
                Cancel
              </button>
            </div>

            {updateMutation.isSuccess && (
              <p className="text-sm text-green-400">Settings saved</p>
            )}
            {syncMutation.isSuccess && (
              <p className="text-sm text-green-400">CLAUDE.md synced to project directory</p>
            )}
          </div>
        )}

        {settingsTab === 'context' && (
          <div className="space-y-3">
            <div className="flex items-center gap-1">
              <button
                onClick={() => setActiveDocTab('product')}
                className={`px-3 py-1.5 text-xs font-medium rounded-t ${
                  activeDocTab === 'product'
                    ? 'bg-gray-700 text-white'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                PRODUCT.md
              </button>
              <button
                onClick={() => setActiveDocTab('engineering')}
                className={`px-3 py-1.5 text-xs font-medium rounded-t ${
                  activeDocTab === 'engineering'
                    ? 'bg-gray-700 text-white'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                ENGINEERING.md
              </button>
            </div>

            <MarkdownEditor
              value={currentDoc}
              onChange={setCurrentDoc}
              className="min-h-[60vh]"
            />

            <span className={`text-xs font-mono ${
              wordCount >= 3000 ? 'text-red-400' : wordCount >= 2000 ? 'text-yellow-400' : 'text-gray-500'
            }`}>
              {wordCount}w
            </span>

            <div className="flex items-center gap-2 pt-1">
              <button
                onClick={() => saveDocMutation.mutate()}
                className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
                disabled={saveDocMutation.isPending}
              >
                {saveDocMutation.isPending ? 'Saving docs...' : 'Save Docs'}
              </button>
              {saveDocMutation.isSuccess && (
                <span className="text-sm text-green-400">Docs saved to filesystem</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
