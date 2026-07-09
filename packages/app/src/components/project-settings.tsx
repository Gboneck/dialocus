import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi } from '../api.js'
import type { RunStep, TicketRow } from '../api.js'
import { MarkdownEditor } from './markdown-editor.js'
import { SecretsSettings } from './secrets-settings.js'
import { DeploySettings } from './deploy-settings.js'
import { NextStepsSettings } from './next-steps-settings.js'
import { ThisMachineSettings } from './this-machine-settings.js'
import { GitTools } from './git-tools.js'
import { PullLatestButton } from './pull-latest-button.js'
import { TicketEffortControl } from './ticket-effort-control.js'
import { TicketModelControl } from './ticket-model-control.js'
import { TicketMarkerControls } from './ticket-marker-controls.js'

type SettingsTab = 'overview' | 'git' | 'tickets' | 'context' | 'next-steps' | 'secrets' | 'deploy'

const SETTINGS_TABS: [SettingsTab, string][] = [
  ['overview', 'Overview'],
  ['git', 'Git'],
  ['tickets', 'Tickets'],
  ['context', 'Context'],
  ['next-steps', 'Next Steps'],
  ['secrets', 'Secrets'],
  ['deploy', 'Deploy'],
]

// The marker lines a ticket file can carry (T-102/T-107), shown muted after the
// title. Each wins over the project and global setting for that ticket's runs.
// Read-only, and so used only on ✅/❌ run-history rows — a pending or parked row
// renders the editable TicketMarkerControls instead (T-109).
function TicketMarkerBadges({ effort, model }: Pick<TicketRow, 'effort' | 'model'>) {
  return (
    <>
      {effort && (
        <span className="ml-2 text-xs text-gray-500" title="Per-ticket effort override (Effort: marker in the ticket file)">
          {effort}
        </span>
      )}
      {model && (
        <span className="ml-2 text-xs text-gray-500" title="Per-ticket model override (Model: marker in the ticket file)">
          {model}
        </span>
      )}
    </>
  )
}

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
  const [fePort, setFePort] = useState('')
  const [bePort, setBePort] = useState('')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setFePort(project.fePort != null ? String(project.fePort) : '')
      setBePort(project.bePort != null ? String(project.bePort) : '')
    }
  }, [project])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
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
  const [progressTicketId, setProgressTicketId] = useState<string | null>(null)
  const [editingTicketFilename, setEditingTicketFilename] = useState<string | null>(null)
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)
  // Which list the Tickets tab shows, and whether the ✅ run history is unfolded.
  // Ephemeral like `settingsTab` — a reload lands back on Queue/collapsed.
  const [ticketList, setTicketList] = useState<'queue' | 'backlog'>('queue')
  const [showCompletedTickets, setShowCompletedTickets] = useState(false)

  type TicketQueueData = Awaited<ReturnType<typeof projectsApi.ticketQueue>>
  type QueueTicket = TicketQueueData['tickets'][number]

  const { data: ticketQueue } = useQuery({
    queryKey: ['ticketQueue', params.projectId],
    queryFn: () => projectsApi.ticketQueue(params.projectId),
    refetchInterval: (query) => {
      const data = query.state.data as TicketQueueData | undefined
      const hasActivePhase = data?.tickets.some(
        (t) => t.runStatus?.phase && !['done', 'failed'].includes(t.runStatus.phase)
      )
      return data?.isRunning || hasActivePhase ? 2000 : 5000
    },
  })
  const runTicketsMutation = useMutation({
    mutationFn: (mode: 'next' | 'all') => projectsApi.runTickets(params.projectId, mode),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
    },
  })

  const runLockDeleteMutation = useMutation({
    mutationFn: () => projectsApi.runLockDelete(params.projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
    },
  })

  // Promote (backlog → queue) and demote (queue → backlog). Disabled while a run
  // holds the lockfile, mirroring the server's 409 (T-104).
  const ticketMoveMutation = useMutation({
    mutationFn: (move: { filename: string; to: 'queue' | 'backlog' }) =>
      projectsApi.ticketMove(params.projectId, move),
    // The move renames the ticket file (T-110), so the old filename's cached
    // content must go too — otherwise opening the editor right after a move
    // loads the pre-move content under a filename that no longer exists, and
    // saving it recreates the old file.
    onSuccess: (_result, move) => {
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['ticketContent', params.projectId, move.filename] })
    },
  })
  const movingFilename = ticketMoveMutation.isPending ? ticketMoveMutation.variables.filename : null

  // Shared by the editor modal's footer and the row Delete actions, so it takes the
  // filename as a variable rather than reading `editingTicketFilename` — a row deletes
  // with no modal open, where that state is null. Closing a closed modal is a no-op.
  // Guarded server-side by the same run-lock 409 as the move endpoint (T-108).
  const ticketDeleteMutation = useMutation({
    mutationFn: (filename: string) => projectsApi.ticketDelete(params.projectId, filename),
    onSuccess: () => setEditingTicketFilename(null),
    // Refetch even on failure: a 409 means a run started since this render, so
    // flipping `isRunning` is what disables the action the user just tried.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketQueue', params.projectId] })
    },
  })
  const deletingFilename = ticketDeleteMutation.isPending ? ticketDeleteMutation.variables : null

  const isRunning = ticketQueue?.isRunning ?? false
  // A run rewrites both lists, and one in-flight rewrite must not overlap another.
  const rowActionsDisabled = isRunning || ticketMoveMutation.isPending || ticketDeleteMutation.isPending

  // Offered on pending queue rows and backlog rows only. A completed ✅/❌ row deletes
  // its run-history line along with the file, so it stays behind the editor modal
  // rather than sitting one accidental tap away on a history row (T-108).
  const renderTicketDeleteButton = (filename: string) => (
    <button
      onClick={(e) => {
        e.stopPropagation()
        if (window.confirm(`Delete ${filename}?`)) ticketDeleteMutation.mutate(filename)
      }}
      disabled={rowActionsDisabled}
      className="px-2 py-1 text-xs text-gray-400 rounded hover:text-red-400 hover:bg-red-400/10 disabled:opacity-50 transition-colors"
      title={isRunning ? 'Ticket run in progress' : 'Delete this ticket'}
    >
      {deletingFilename === filename ? 'Deleting...' : 'Delete'}
    </button>
  )

  // ✅ rows are immutable run history — they fold away behind an expander. ❌ failed
  // rows stay with the pending/running ones: they're the "needs attention" signal.
  const completedTickets = ticketQueue?.tickets.filter((t) => t.completed) ?? []
  const unfinishedTickets = ticketQueue?.tickets.filter((t) => !t.completed) ?? []
  // The toggle counts what's schedulable, not what's listed: `pending` is the number
  // that means "work the runner will pick up" (it skips ✅ and ❌ alike).
  const pendingTicketCount = ticketQueue?.tickets.filter((t) => t.pending).length ?? 0
  const backlogTicketCount = ticketQueue?.backlog.length ?? 0

  const renderQueueRow = (ticket: QueueTicket) => {
    const phase = ticket.runStatus?.phase ?? null
    const iter = ticket.runStatus?.iteration ?? 0
    const hasRun = phase !== null || ticket.completed

    let badgeText: string
    let badgeColor: string
    if (ticket.completed || phase === 'done') {
      badgeText = 'Done'
      badgeColor = 'text-green-400'
    } else if (phase === 'failed') {
      badgeText = 'Failed'
      badgeColor = 'text-red-400'
    } else if (phase === 'coding') {
      badgeText = `Coding (${iter})`
      badgeColor = 'text-yellow-400'
    } else if (phase === 'testing') {
      badgeText = `Testing (${iter})`
      badgeColor = 'text-blue-400'
    } else {
      badgeText = 'Pending'
      badgeColor = 'text-gray-500'
    }

    const dotColor = ticket.completed || phase === 'done'
      ? 'bg-green-400'
      : phase === 'failed'
        ? 'bg-red-400'
        : phase === 'coding'
          ? 'bg-yellow-400'
          : phase === 'testing'
            ? 'bg-blue-400'
            : 'bg-gray-600'

    return (
      <tr
        key={ticket.filename}
        className="border-b border-gray-700/50 cursor-pointer hover:bg-gray-700/30"
        onClick={() => setEditingTicketFilename(ticket.filename)}
      >
        <td className="py-1.5 pr-3 font-mono text-gray-400">{ticket.ticketNumber ?? <span className="text-gray-600">—</span>}</td>
        <td className={`py-1.5 pr-3 ${ticket.completed ? 'text-gray-500' : 'text-gray-300'}`}>
          {ticket.title}
          {ticket.pending
            ? <TicketMarkerControls projectId={params.projectId} ticket={ticket} />
            : <TicketMarkerBadges effort={ticket.effort} model={ticket.model} />}
        </td>
        <td className="py-1.5">
          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1 text-xs ${badgeColor}`}>
              <span className={`inline-block w-1.5 h-1.5 rounded-full ${dotColor}`} />
              {badgeText}
            </span>
            {hasRun && (
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  setProgressTicketId(ticket.ticketId)
                }}
                className="flex items-center justify-center w-11 h-11 -my-3 -ml-1 text-gray-400 hover:text-gray-200 transition-colors"
                title="View run logs"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M2 2.5A1.5 1.5 0 013.5 1h9A1.5 1.5 0 0114 2.5v11a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 13.5v-11zM3.5 2a.5.5 0 00-.5.5v11a.5.5 0 00.5.5h9a.5.5 0 00.5-.5v-11a.5.5 0 00-.5-.5h-9zM4.5 5a.5.5 0 000 1h7a.5.5 0 000-1h-7zm0 2.5a.5.5 0 000 1h7a.5.5 0 000-1h-7zm0 2.5a.5.5 0 000 1h4a.5.5 0 000-1h-4z"/>
                </svg>
              </button>
            )}
            {/* ✅ and ❌ rows are immutable run history — only a
                plain, pending line can be parked. Mirrors the
                server, which 404s a move of a marked line. */}
            {ticket.pending && (
              <>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    ticketMoveMutation.mutate({ filename: ticket.filename, to: 'backlog' })
                  }}
                  disabled={rowActionsDisabled}
                  className="px-2 py-1 text-xs text-gray-400 rounded hover:text-gray-200 hover:bg-gray-700/50 disabled:opacity-50 transition-colors"
                  title="Move to backlog — the runner will skip it"
                >
                  {movingFilename === ticket.filename ? 'Moving...' : 'Backlog'}
                </button>
                {renderTicketDeleteButton(ticket.filename)}
              </>
            )}
          </div>
        </td>
      </tr>
    )
  }

  const { data: runStatus } = useQuery({
    queryKey: ['ticketRunStatus', params.projectId, progressTicketId],
    queryFn: () => projectsApi.ticketRunStatus(params.projectId, progressTicketId!),
    enabled: !!progressTicketId,
    refetchInterval: 2000,
  })

  const { data: logData } = useQuery({
    queryKey: ['ticketRunLog', params.projectId, progressTicketId, selectedStepId],
    queryFn: () => projectsApi.ticketRunLog(params.projectId, progressTicketId!, selectedStepId!),
    enabled: !!selectedStepId && !!progressTicketId,
    refetchInterval: selectedStepId && runStatus?.steps.find((s: RunStep) => s.id === selectedStepId)?.status === 'running' ? 2000 : false,
  })

  // Auto-select most recent non-pending step when modal opens or steps change
  useEffect(() => {
    if (!runStatus?.steps?.length) return
    const activeSteps = runStatus.steps.filter((s: RunStep) => s.status !== 'pending')
    if (activeSteps.length === 0) return
    const latest = activeSteps[activeSteps.length - 1]
    setSelectedStepId((prev) => {
      // Only auto-select if no step is selected yet, or a new step appeared
      if (!prev) return latest.id
      const prevExists = runStatus.steps.some((s: RunStep) => s.id === prev)
      if (!prevExists) return latest.id
      return prev
    })
  }, [runStatus?.steps])

  // Reset selected step when modal closes
  useEffect(() => {
    if (!progressTicketId) setSelectedStepId(null)
  }, [progressTicketId])

  const logPanelRef = useRef<HTMLDivElement>(null)

  // Auto-scroll log panel to bottom when content updates and step is running
  useEffect(() => {
    const selectedStep = runStatus?.steps?.find((s: RunStep) => s.id === selectedStepId)
    if (selectedStep?.status === 'running' && logPanelRef.current) {
      logPanelRef.current.scrollTop = logPanelRef.current.scrollHeight
    }
  }, [logData?.content, selectedStepId, runStatus?.steps])

  // Phase badge for the run modal — shown in the mobile header and the desktop sidebar.
  const runPhaseColor =
    runStatus?.phase === 'done' ? 'text-green-400'
    : runStatus?.phase === 'failed' ? 'text-red-400'
    : runStatus?.phase === 'coding' ? 'text-yellow-400'
    : 'text-blue-400'
  const runPhaseLabel =
    runStatus?.phase === 'done' ? 'Done'
    : runStatus?.phase === 'failed' ? 'Failed'
    : runStatus?.phase === 'coding' ? `Coding (${runStatus.iteration})`
    : `Testing (${runStatus?.iteration})`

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
      <div className="px-4 pt-4 md:px-6 md:pt-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Project Settings</h2>
          <PullLatestButton projectId={params.projectId} />
        </div>

        <div className="flex items-center gap-1 mt-4 overflow-x-auto scrollbar-none">
          {SETTINGS_TABS.map(([tab, label]) => (
            <button
              key={tab}
              onClick={() => setSettingsTab(tab)}
              className={`shrink-0 whitespace-nowrap px-3 py-2.5 md:py-1.5 text-sm font-medium rounded-t transition-colors ${
                settingsTab === tab
                  ? 'text-white border-b-2 border-blue-500'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 md:p-6 max-w-2xl">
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
                value={project?.resolvedDirectory ?? ''}
                readOnly
                className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-sm text-gray-400 cursor-not-allowed focus:outline-none"
              />
              <span className="block text-xs text-gray-500 mt-1">
                Resolved per machine from the projects root + project slug
                {project?.slug ? ` (${project.slug})` : ''}. Set <code>DIALOCUS_PROJECTS_ROOT</code> to override the root on this device.
              </span>
            </div>

            <ThisMachineSettings projectId={params.projectId} />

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
              <div className="flex flex-wrap items-center gap-3">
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
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 md:p-4" onClick={() => setLogsModalOpen(false)}>
                <div className="bg-gray-800 w-full h-full flex flex-col md:h-auto md:max-h-[80vh] md:max-w-[700px] md:border md:border-gray-700 md:rounded-lg" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
                    <h3 className="text-sm font-medium text-white">Dev Server Logs</h3>
                    <div className="flex items-center gap-3">
                      <button onClick={() => refetchLogs()} className="text-xs text-blue-400 hover:text-blue-300 p-2 -m-2">Refresh</button>
                      <button onClick={() => setLogsModalOpen(false)} className="text-gray-400 hover:text-white text-lg leading-none p-3 -m-3">&times;</button>
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto p-4">
                    <pre className="text-xs text-gray-300 font-mono whitespace-pre-wrap">{serverLogsData?.content || 'No logs yet.'}</pre>
                  </div>
                </div>
              </div>
            )}

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2 pt-2">
              <button
                onClick={() => updateMutation.mutate()}
                disabled={!name.trim() || updateMutation.isPending}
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
            <div className="space-y-2">
              {/* Only queue tickets are runnable — a non-empty backlog must never enable
                  the Run buttons, since the runner can't see it (T-104). `pending`, not
                  `!completed`: run-tickets.sh next_ticket() skips ❌ lines too, so a queue
                  of only ✅/❌ rows has nothing left to run. */}
              {/* Four controls — Run Next / Run All / effort / model — wrap onto a
                  second line rather than overflow at phone widths. */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={() => runTicketsMutation.mutate('next')}
                  disabled={isRunning || runTicketsMutation.isPending || pendingTicketCount === 0}
                  className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  {isRunning || runTicketsMutation.isPending ? 'Running...' : 'Run Next'}
                </button>
                <button
                  onClick={() => runTicketsMutation.mutate('all')}
                  disabled={isRunning || runTicketsMutation.isPending || pendingTicketCount === 0}
                  className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  {isRunning || runTicketsMutation.isPending ? 'Running...' : 'Run All'}
                </button>
                {project && <TicketEffortControl projectId={params.projectId} project={project} />}
                {project && <TicketModelControl projectId={params.projectId} project={project} />}
              </div>
              {(ticketQueue?.isRunning) && (
                <div className="flex items-center gap-2 text-sm text-yellow-400">
                  <span>⚠ Run in progress</span>
                  <button
                    onClick={() => runLockDeleteMutation.mutate()}
                    disabled={runLockDeleteMutation.isPending}
                    className="px-2 py-0.5 text-xs border border-yellow-400/50 text-yellow-400 rounded hover:bg-yellow-400/10 disabled:opacity-50 transition-colors"
                  >
                    {runLockDeleteMutation.isPending ? 'Unlocking...' : 'Force Unlock'}
                  </button>
                </div>
              )}
            </div>

            <div>
            {/* Queue / Backlog toggle — one list at a time. The counts double as the
                feedback for a move: demoting a ticket flips them even though the row
                leaves the list you're looking at. */}
            <div className="flex items-center gap-1 mb-1">
              {([
                ['queue', `Queue (${pendingTicketCount})`],
                ['backlog', `Backlog (${backlogTicketCount})`],
              ] as const).map(([list, label]) => (
                <button
                  key={list}
                  onClick={() => setTicketList(list)}
                  className={`shrink-0 whitespace-nowrap px-3 py-3 md:py-1.5 text-sm font-medium rounded-t ${
                    ticketList === list
                      ? 'bg-gray-700 text-white'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {ticketList === 'queue' && (
              ticketQueue && ticketQueue.tickets.length > 0 ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-400 border-b border-gray-700">
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">Title</th>
                      <th className="py-1.5 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {completedTickets.length > 0 && (
                      <tr className="border-b border-gray-700/50">
                        <td colSpan={3} className="p-0">
                          <button
                            onClick={() => setShowCompletedTickets((shown) => !shown)}
                            className="flex items-center gap-2 w-full min-h-[44px] px-1 text-xs text-gray-500 hover:text-gray-300 transition-colors"
                          >
                            <span>{showCompletedTickets ? '▾' : '▸'}</span>
                            <span>{completedTickets.length} completed</span>
                          </button>
                        </td>
                      </tr>
                    )}
                    {showCompletedTickets && completedTickets.map(renderQueueRow)}
                    {unfinishedTickets.map(renderQueueRow)}
                    {unfinishedTickets.length === 0 && (
                      <tr>
                        <td colSpan={3} className="py-2 text-sm text-gray-500">No pending tickets</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-gray-500 mt-2">No tickets in queue</p>
              )
            )}

            {/* Backlog — parked tickets. Never executed by Run Next / Run All;
                a ticket runs only once promoted into the queue (T-104). */}
            {ticketList === 'backlog' && (
              ticketQueue && ticketQueue.backlog.length > 0 ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-400 border-b border-gray-700">
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">Title</th>
                      <th className="py-1.5 font-medium"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {ticketQueue.backlog.map((ticket) => (
                      <tr
                        key={ticket.filename}
                        className="border-b border-gray-700/50 cursor-pointer hover:bg-gray-700/30"
                        onClick={() => setEditingTicketFilename(ticket.filename)}
                      >
                        {/* Parked tickets are unnumbered (T-110), so this is `—` for all but
                            the legacy backlog tickets numbered before that rule; promoting one
                            replaces its stale number rather than keeping it. */}
                        <td className="py-1.5 pr-3 font-mono text-gray-400">{ticket.ticketNumber ?? <span className="text-gray-600">—</span>}</td>
                        <td className="py-1.5 pr-3 text-gray-300">
                          {ticket.title}
                          {ticket.pending
                            ? <TicketMarkerControls projectId={params.projectId} ticket={ticket} />
                            : <TicketMarkerBadges effort={ticket.effort} model={ticket.model} />}
                        </td>
                        <td className="py-1.5">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                ticketMoveMutation.mutate({ filename: ticket.filename, to: 'queue' })
                              }}
                              disabled={rowActionsDisabled}
                              className="px-2 py-1 text-xs border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                              title="Move to the end of the ticket queue"
                            >
                              {movingFilename === ticket.filename ? 'Moving...' : 'Promote'}
                            </button>
                            {renderTicketDeleteButton(ticket.filename)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-gray-500 mt-2">No parked tickets</p>
              )
            )}
            </div>

            {/* Run Modal — step list + log. Full-screen sheet with a horizontal step-chip
                strip on mobile; side-by-side sidebar + log panel at md+. */}
            {progressTicketId && (
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 md:p-4" onClick={() => setProgressTicketId(null)}>
                <div className="bg-gray-800 w-full h-full flex flex-col md:h-auto md:max-h-[80vh] md:max-w-[900px] md:flex-row md:border md:border-gray-700 md:rounded-lg" onClick={(e) => e.stopPropagation()}>
                  {/* Mobile header: ticket id + phase + close */}
                  <div className="md:hidden flex items-center justify-between px-4 py-3 border-b border-gray-700">
                    <div>
                      <div className="text-xs font-mono text-gray-400">{progressTicketId}</div>
                      {runStatus?.phase && (
                        <div className={`text-xs mt-0.5 ${runPhaseColor}`}>{runPhaseLabel}</div>
                      )}
                    </div>
                    <button onClick={() => setProgressTicketId(null)} className="text-gray-400 hover:text-white text-xl leading-none p-3 -m-3">&times;</button>
                  </div>

                  {/* Step list: horizontal chip strip on mobile, left sidebar at md+ */}
                  <div className="shrink-0 border-b border-gray-700 md:border-b-0 md:border-r md:w-48 md:flex md:flex-col">
                    <div className="hidden md:block px-3 py-3 border-b border-gray-700">
                      <div className="text-xs font-mono text-gray-400">{progressTicketId}</div>
                      {runStatus?.phase && (
                        <div className={`text-xs mt-0.5 ${runPhaseColor}`}>{runPhaseLabel}</div>
                      )}
                    </div>
                    <div className="flex overflow-x-auto scrollbar-none md:flex-1 md:flex-col md:overflow-x-visible md:overflow-y-auto md:py-1">
                      {runStatus?.phase === null || !runStatus?.steps?.length ? (
                        <p className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">No run data yet.</p>
                      ) : (
                        runStatus.steps.map((step: RunStep) => {
                          const stepDot = step.status === 'done' ? 'bg-green-400'
                            : step.status === 'failed' ? 'bg-red-400'
                            : step.status === 'running' ? 'bg-yellow-400'
                            : 'bg-gray-600'
                          return (
                            <button
                              key={step.id}
                              onClick={() => setSelectedStepId(step.id)}
                              className={`shrink-0 flex items-center gap-2 px-3 py-3 text-xs whitespace-nowrap hover:bg-gray-700/50 md:w-full md:py-2 md:text-left ${
                                selectedStepId === step.id ? 'bg-gray-700' : ''
                              }`}
                            >
                              <span className={`shrink-0 w-1.5 h-1.5 rounded-full ${stepDot}`} />
                              <span className={step.status === 'pending' ? 'text-gray-500' : 'text-gray-200'}>
                                {step.label}
                              </span>
                            </button>
                          )
                        })
                      )}
                    </div>
                    <div className="hidden md:block px-3 py-2 border-t border-gray-700">
                      <button onClick={() => setProgressTicketId(null)} className="text-xs text-gray-400 hover:text-white">Close</button>
                    </div>
                  </div>

                  {/* Log panel */}
                  <div className="flex-1 flex flex-col min-w-0 min-h-0">
                    <div className="px-4 py-3 border-b border-gray-700 flex items-center justify-between">
                      <span className="text-sm font-medium text-white">
                        {selectedStepId
                          ? runStatus?.steps?.find((s: RunStep) => s.id === selectedStepId)?.label ?? selectedStepId
                          : 'Select a step to view its output'}
                      </span>
                    </div>
                    <div className="flex-1 overflow-y-auto p-4 bg-gray-900" ref={logPanelRef}>
                      {!selectedStepId ? (
                        <p className="text-xs text-gray-500">Select a step to view its log output.</p>
                      ) : (
                        <pre className="text-xs text-gray-300 font-mono whitespace-pre-wrap">{logData?.content || 'No output yet.'}</pre>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Ticket Editor Modal */}
            {editingTicketFilename && (
              <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 md:p-4" onClick={() => setEditingTicketFilename(null)}>
                <div className="bg-gray-800 w-full h-full flex flex-col md:h-auto md:max-h-[85vh] md:max-w-[800px] md:border md:border-gray-700 md:rounded-lg" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-start gap-3 px-4 py-3 border-b border-gray-700">
                    <div className="flex-1 min-w-0">
                      <label className="block text-xs text-gray-400 mb-1">Filename</label>
                      <input
                        type="text"
                        value={editorFilename}
                        onChange={(e) => setEditorFilename(e.target.value)}
                        className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-1.5 text-sm text-white font-mono focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <button onClick={() => setEditingTicketFilename(null)} className="md:hidden text-gray-400 hover:text-white text-xl leading-none p-3 -m-1">&times;</button>
                  </div>
                  {/* Mobile: editor takes the remaining height and scrolls internally (keeps the
                      footer reachable with the on-screen keyboard up). Desktop: unchanged. */}
                  <div className="flex-1 min-h-0 overflow-hidden md:overflow-y-auto p-4">
                    {ticketContentData ? (
                      <MarkdownEditor
                        value={editorContent}
                        onChange={setEditorContent}
                        className="h-full md:h-auto md:min-h-[50vh]"
                      />
                    ) : (
                      <p className="text-sm text-gray-500">Loading...</p>
                    )}
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 border-t border-gray-700">
                    <button
                      onClick={() => {
                        if (window.confirm(`Delete ${editingTicketFilename}?`)) {
                          ticketDeleteMutation.mutate(editingTicketFilename)
                        }
                      }}
                      disabled={isRunning || ticketDeleteMutation.isPending}
                      title={isRunning ? 'Ticket run in progress' : undefined}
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
            <div className="flex items-center gap-1 overflow-x-auto scrollbar-none">
              {([
                ['product', 'Product'],
                ['product-zoomed', 'Product (detailed)'],
                ['engineering', 'Engineering'],
                ['engineering-zoomed', 'Engineering (detailed)'],
              ] as [DocTab, string][]).map(([tab, label]) => (
                <button
                  key={tab}
                  onClick={() => setActiveDocTab(tab)}
                  className={`shrink-0 whitespace-nowrap px-3 py-3 md:py-1.5 text-xs font-medium rounded-t ${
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

        {settingsTab === 'git' && <GitTools projectId={params.projectId} />}

        {settingsTab === 'next-steps' && <NextStepsSettings projectId={params.projectId} />}

        {settingsTab === 'secrets' && <SecretsSettings projectId={params.projectId} />}

        {settingsTab === 'deploy' && <DeploySettings projectId={params.projectId} />}
      </div>
    </div>
  )
}
