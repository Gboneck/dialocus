import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi } from '../api.js'
import { MarkdownEditor } from './markdown-editor.js'

type SettingsTab = 'overview' | 'tickets' | 'context'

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
  const [fePort, setFePort] = useState('')
  const [bePort, setBePort] = useState('')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setDirectory(project.directory ?? '')
      setFePort(project.fePort != null ? String(project.fePort) : '')
      setBePort(project.bePort != null ? String(project.bePort) : '')
    }
  }, [project])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
        directory: directory.trim(),
        fePort: fePort.trim() ? Number(fePort.trim()) : null,
        bePort: bePort.trim() ? Number(bePort.trim()) : null,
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

  const [logsModalOpen, setLogsModalOpen] = useState(false)
  const { data: serverLogsData, refetch: refetchLogs } = useQuery({
    queryKey: ['serverLogs', params.projectId],
    queryFn: () => projectsApi.serverLogs(params.projectId),
    enabled: logsModalOpen,
  })

  // --- Ticket queue ---
  const { data: ticketQueue } = useQuery({
    queryKey: ['ticketQueue', params.projectId],
    queryFn: () => projectsApi.ticketQueue(params.projectId),
    refetchInterval: 5000,
  })
  const runTicketsMutation = useMutation({
    mutationFn: (mode: 'next' | 'all') => projectsApi.runTickets(params.projectId, mode),
  })
  const [progressTicketId, setProgressTicketId] = useState<string | null>(null)
  const [editingTicketFilename, setEditingTicketFilename] = useState<string | null>(null)
  const { data: progressData } = useQuery({
    queryKey: ['ticketProgress', params.projectId, progressTicketId],
    queryFn: () => projectsApi.ticketProgress(params.projectId, progressTicketId!),
    enabled: !!progressTicketId,
    refetchInterval: progressTicketId ? 3000 : false,
  })

  // --- Ticket editor ---
  const { data: ticketContentData } = useQuery({
    queryKey: ['ticketContent', params.projectId, editingTicketFilename],
    queryFn: () => projectsApi.ticketContent(params.projectId, editingTicketFilename!),
    enabled: !!editingTicketFilename,
  })
  const [editorFilename, setEditorFilename] = useState('')
  const [editorContent, setEditorContent] = useState('')

  useEffect(() => {
    if (ticketContentData && editingTicketFilename) {
      setEditorContent(ticketContentData.content)
      setEditorFilename(editingTicketFilename)
    }
  }, [ticketContentData, editingTicketFilename])

  const ticketSaveMutation = useMutation({
    mutationFn: () => projectsApi.ticketSave(params.projectId, editingTicketFilename!, {
      content: editorContent,
      filename: editorFilename,
    }),
    onSuccess: () => {
      setEditingTicketFilename(null)
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
    },
  })

  const ticketDeleteMutation = useMutation({
    mutationFn: () => projectsApi.ticketDelete(params.projectId, editingTicketFilename!),
    onSuccess: () => {
      setEditingTicketFilename(null)
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
    },
  })

  // --- Context tab state ---
  type DocTab = 'product' | 'engineering' | 'product-zoomed' | 'engineering-zoomed'

  const { data: productDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'product'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'product'),
  })

  const { data: engineeringDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'engineering'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'engineering'),
  })

  const { data: productZoomedDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'product-zoomed'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'product-zoomed'),
  })

  const { data: engineeringZoomedDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'engineering-zoomed'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'engineering-zoomed'),
  })

  const [productMd, setProductMd] = useState('')
  const [engineeringMd, setEngineeringMd] = useState('')
  const [productZoomedMd, setProductZoomedMd] = useState('')
  const [engineeringZoomedMd, setEngineeringZoomedMd] = useState('')
  const [activeDocTab, setActiveDocTab] = useState<DocTab>('product')

  useEffect(() => {
    if (productDoc) setProductMd(productDoc.content)
  }, [productDoc])

  useEffect(() => {
    if (engineeringDoc) setEngineeringMd(engineeringDoc.content)
  }, [engineeringDoc])

  useEffect(() => {
    if (productZoomedDoc) setProductZoomedMd(productZoomedDoc.content)
  }, [productZoomedDoc])

  useEffect(() => {
    if (engineeringZoomedDoc) setEngineeringZoomedMd(engineeringZoomedDoc.content)
  }, [engineeringZoomedDoc])

  const saveDocMutation = useMutation({
    mutationFn: async () => {
      await Promise.all([
        projectsApi.saveDoc(params.projectId, 'product', productMd),
        projectsApi.saveDoc(params.projectId, 'engineering', engineeringMd),
        projectsApi.saveDoc(params.projectId, 'product-zoomed', productZoomedMd),
        projectsApi.saveDoc(params.projectId, 'engineering-zoomed', engineeringZoomedMd),
      ])
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projectDoc', params.projectId] })
    },
  })

  const docStateMap: Record<DocTab, [string, (v: string) => void]> = {
    product: [productMd, setProductMd],
    engineering: [engineeringMd, setEngineeringMd],
    'product-zoomed': [productZoomedMd, setProductZoomedMd],
    'engineering-zoomed': [engineeringZoomedMd, setEngineeringZoomedMd],
  }
  const [currentDoc, setCurrentDoc] = docStateMap[activeDocTab]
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
            onClick={() => setSettingsTab('tickets')}
            className={`px-3 py-1.5 text-sm font-medium rounded-t transition-colors ${
              settingsTab === 'tickets'
                ? 'text-white border-b-2 border-blue-500'
                : 'text-gray-400 hover:text-gray-200'
            }`}
          >
            Tickets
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

            <div className="flex gap-4">
              <div className="flex-1">
                <label className="block text-sm font-medium text-gray-300 mb-1">FE Port</label>
                <input
                  type="text"
                  value={fePort}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === '' || /^\d+$/.test(v)) setFePort(v)
                  }}
                  placeholder="3060"
                  className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex-1">
                <label className="block text-sm font-medium text-gray-300 mb-1">BE Port</label>
                <input
                  type="text"
                  value={bePort}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === '' || /^\d+$/.test(v)) setBePort(v)
                  }}
                  placeholder="3061"
                  className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
                />
              </div>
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
                  disabled={stopServerMutation.isPending || (!serverStatus?.fe?.running && !serverStatus?.be?.running)}
                  className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  {stopServerMutation.isPending ? 'Stopping...' : 'Stop'}
                </button>
                <button
                  onClick={() => setLogsModalOpen(true)}
                  disabled={!serverStatus?.fe?.running && !serverStatus?.be?.running}
                  className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  Logs
                </button>
                <span className="flex items-center gap-3 text-sm">
                  {serverStatus?.fe?.port != null && (
                    <span className="flex items-center gap-1.5">
                      <span className={`inline-block w-2 h-2 rounded-full ${serverStatus.fe.running ? 'bg-green-400' : 'bg-gray-600'}`} />
                      <span className={serverStatus.fe.running ? 'text-green-400' : 'text-gray-500'}>
                        FE :{serverStatus.fe.port}
                      </span>
                    </span>
                  )}
                  {serverStatus?.be?.port != null && (
                    <span className="flex items-center gap-1.5">
                      <span className={`inline-block w-2 h-2 rounded-full ${serverStatus.be.running ? 'bg-green-400' : 'bg-gray-600'}`} />
                      <span className={serverStatus.be.running ? 'text-green-400' : 'text-gray-500'}>
                        BE :{serverStatus.be.port}
                      </span>
                    </span>
                  )}
                  {!serverStatus?.fe?.port && !serverStatus?.be?.port && (
                    <span className="text-gray-500">No ports configured</span>
                  )}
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

            {logsModalOpen && (
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setLogsModalOpen(false)}>
                <div className="bg-gray-800 border border-gray-700 rounded-lg w-[700px] max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
                    <h3 className="text-sm font-medium text-white">Dev Server Logs</h3>
                    <div className="flex items-center gap-3">
                      <button onClick={() => refetchLogs()} className="text-xs text-blue-400 hover:text-blue-300">Refresh</button>
                      <button onClick={() => setLogsModalOpen(false)} className="text-gray-400 hover:text-white text-lg leading-none">&times;</button>
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto p-4">
                    <pre className="text-xs text-gray-300 font-mono whitespace-pre-wrap">{serverLogsData?.content || 'No logs yet.'}</pre>
                  </div>
                </div>
              </div>
            )}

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

        {settingsTab === 'tickets' && (
          <div className="space-y-6">
            {/* Run Tickets */}
            <div className="flex items-center gap-3">
              <button
                onClick={() => runTicketsMutation.mutate('next')}
                disabled={runTicketsMutation.isPending || !ticketQueue?.tickets.some((t) => !t.completed)}
                className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
              >
                {runTicketsMutation.isPending ? 'Running...' : 'Run Next'}
              </button>
              <button
                onClick={() => runTicketsMutation.mutate('all')}
                disabled={runTicketsMutation.isPending || !ticketQueue?.tickets.some((t) => !t.completed)}
                className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
              >
                {runTicketsMutation.isPending ? 'Running...' : 'Run All'}
              </button>
            </div>

            {/* Ticket Queue */}
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">Ticket Queue</label>
              {ticketQueue && ticketQueue.tickets.length > 0 ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-400 border-b border-gray-700">
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">Title</th>
                      <th className="py-1.5 pr-3 font-medium">Status</th>
                      <th className="py-1.5 font-medium"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {ticketQueue.tickets.map((ticket) => (
                      <tr
                        key={ticket.ticketId}
                        className="border-b border-gray-700/50 cursor-pointer hover:bg-gray-700/30"
                        onClick={() => setEditingTicketFilename(ticket.filename)}
                      >
                        <td className="py-1.5 pr-3 font-mono text-gray-400">{ticket.ticketId}</td>
                        <td className={`py-1.5 pr-3 ${ticket.completed ? 'text-gray-500' : 'text-gray-300'}`}>
                          {ticket.title}
                        </td>
                        <td className="py-1.5 pr-3">
                          <span className={`inline-flex items-center gap-1 text-xs ${
                            ticket.completed ? 'text-green-400' : 'text-gray-500'
                          }`}>
                            <span className={`inline-block w-1.5 h-1.5 rounded-full ${
                              ticket.completed ? 'bg-green-400' : 'bg-gray-600'
                            }`} />
                            {ticket.completed ? 'Done' : 'Pending'}
                          </span>
                        </td>
                        <td className="py-1.5 text-right">
                          <button
                            onClick={(e) => { e.stopPropagation(); setProgressTicketId(ticket.ticketId) }}
                            className="text-xs text-blue-400 hover:text-blue-300"
                          >
                            Progress
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-gray-500">No tickets in queue</p>
              )}
            </div>

            {/* Progress Modal */}
            {progressTicketId && (
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setProgressTicketId(null)}>
                <div className="bg-gray-800 border border-gray-700 rounded-lg w-[640px] max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
                    <h3 className="text-sm font-medium text-white">{progressTicketId} — Progress</h3>
                    <button onClick={() => setProgressTicketId(null)} className="text-gray-400 hover:text-white text-lg leading-none">&times;</button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-4">
                    <pre className="text-xs text-gray-300 font-mono whitespace-pre-wrap">{progressData?.content || 'No progress data yet.'}</pre>
                  </div>
                </div>
              </div>
            )}

            {/* Ticket Editor Modal */}
            {editingTicketFilename && (
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setEditingTicketFilename(null)}>
                <div className="bg-gray-800 border border-gray-700 rounded-lg w-[800px] max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
                  <div className="px-4 py-3 border-b border-gray-700">
                    <label className="block text-xs text-gray-400 mb-1">Filename</label>
                    <input
                      type="text"
                      value={editorFilename}
                      onChange={(e) => setEditorFilename(e.target.value)}
                      className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-1.5 text-sm text-white font-mono focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="flex-1 overflow-y-auto p-4">
                    {ticketContentData ? (
                      <MarkdownEditor
                        value={editorContent}
                        onChange={setEditorContent}
                        className="min-h-[50vh]"
                      />
                    ) : (
                      <p className="text-sm text-gray-500">Loading...</p>
                    )}
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 border-t border-gray-700">
                    <button
                      onClick={() => {
                        if (window.confirm(`Delete ${editingTicketFilename}?`)) {
                          ticketDeleteMutation.mutate()
                        }
                      }}
                      disabled={ticketDeleteMutation.isPending}
                      className="px-3 py-1.5 text-sm text-red-400 border border-red-400/50 rounded hover:bg-red-400/10 disabled:opacity-50 transition-colors"
                    >
                      {ticketDeleteMutation.isPending ? 'Deleting...' : 'Delete'}
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setEditingTicketFilename(null)}
                        className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={() => ticketSaveMutation.mutate()}
                        disabled={ticketSaveMutation.isPending}
                        className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded hover:bg-blue-500 disabled:opacity-50 transition-colors"
                      >
                        {ticketSaveMutation.isPending ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {settingsTab === 'context' && (
          <div className="space-y-3">
            <div className="flex items-center gap-1">
              {([
                ['product', 'Product'],
                ['product-zoomed', 'Product (detailed)'],
                ['engineering', 'Engineering'],
                ['engineering-zoomed', 'Engineering (detailed)'],
              ] as [DocTab, string][]).map(([tab, label]) => (
                <button
                  key={tab}
                  onClick={() => setActiveDocTab(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-t ${
                    activeDocTab === tab
                      ? 'bg-gray-700 text-white'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {label}
                </button>
              ))}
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
