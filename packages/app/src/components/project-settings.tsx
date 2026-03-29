import { useState, useEffect, useRef, useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi, projectDocsApi, serverApi, ticketsApi } from '../api.js'
import type { TicketInfo, DocType } from '../api.js'

export function ProjectSettings() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { data: project } = useQuery({
    queryKey: ['project', params.projectId],
    queryFn: () => projectsApi.get(params.projectId),
  })

  const [name, setName] = useState('')
  const [workingDir, setWorkingDir] = useState('')
  const [fePort, setFePort] = useState('')
  const [bePort, setBePort] = useState('')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setWorkingDir(project.workingDirectory ?? '')
      setFePort(project.fePort?.toString() ?? '')
      setBePort(project.bePort?.toString() ?? '')
    }
  }, [project])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
        workingDirectory: workingDir.trim() || null,
        fePort: fePort.trim() ? parseInt(fePort.trim(), 10) : null,
        bePort: bePort.trim() ? parseInt(bePort.trim(), 10) : null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  const showServerSection = project?.workingDirectory && (project?.fePort || project?.bePort)
  const showTickets = !!project?.workingDirectory

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-gray-700 bg-gray-800/50">
        <h2 className="text-lg font-semibold text-white">Project Settings</h2>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-2xl">
        <ProjectContextEditor projectId={params.projectId} />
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
          <label className="block text-sm font-medium text-gray-300 mb-1">Working Directory</label>
          <input
            type="text"
            value={workingDir}
            onChange={(e) => setWorkingDir(e.target.value)}
            placeholder="/path/to/project (required for engineer mode)"
            className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
          />
          <p className="text-xs text-gray-500 mt-1">Required to enable Engineer Mode on threads</p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">Frontend Port</label>
            <input
              type="number"
              value={fePort}
              onChange={(e) => setFePort(e.target.value)}
              placeholder="e.g. 3000"
              className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">Backend Port</label>
            <input
              type="number"
              value={bePort}
              onChange={(e) => setBePort(e.target.value)}
              placeholder="e.g. 3001"
              className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {showServerSection && (
          <LocalServerSection projectId={params.projectId} />
        )}

        {showTickets && (
          <TicketsSection projectId={params.projectId} />
        )}

        <div className="flex gap-2">
          <button
            onClick={() => updateMutation.mutate()}
            disabled={!name.trim()}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
          >
            Save
          </button>
          <button
            onClick={() => navigate({ to: '/projects/$projectId', params: { projectId: params.projectId } })}
            className="px-4 py-2 bg-gray-700 text-gray-300 rounded text-sm hover:bg-gray-600"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

function wordCountColor({ count }: { count: number }): string {
  if (count >= 3000) return 'text-red-400'
  if (count >= 2000) return 'text-yellow-400'
  return 'text-green-400'
}

function ProjectContextEditor({ projectId }: { projectId: string }) {
  const [activeTab, setActiveTab] = useState<DocType>('product')

  return (
    <div className="border border-gray-700 rounded-lg p-4 space-y-3">
      <div className="flex items-center gap-1 border-b border-gray-700 pb-2">
        <button
          onClick={() => setActiveTab('product')}
          className={`px-3 py-1.5 text-xs font-medium rounded-t ${
            activeTab === 'product'
              ? 'bg-gray-700 text-white'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          Product
        </button>
        <button
          onClick={() => setActiveTab('engineering')}
          className={`px-3 py-1.5 text-xs font-medium rounded-t ${
            activeTab === 'engineering'
              ? 'bg-gray-700 text-white'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          Engineering
        </button>
      </div>
      <DocEditor projectId={projectId} docType={activeTab} />
    </div>
  )
}

function DocEditor({ projectId, docType }: { projectId: string; docType: DocType }) {
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(false)
  const queryClient = useQueryClient()

  const { data } = useQuery({
    queryKey: ['project-doc', projectId, docType],
    queryFn: () => projectDocsApi.get(projectId, docType),
  })

  useEffect(() => {
    if (data) {
      setText(data.content)
      setDirty(false)
    }
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => projectDocsApi.set(projectId, docType, text),
    onSuccess: () => {
      setDirty(false)
      queryClient.invalidateQueries({ queryKey: ['project-doc', projectId, docType] })
    },
  })

  const filename = docType === 'product' ? 'PRODUCT.md' : 'ENGINEERING.md'
  const wordCount = text.split(/\s+/).filter(Boolean).length

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium text-gray-200">{filename}</h3>
          <span className={`text-xs font-mono ${wordCountColor({ count: wordCount })}`}>
            {wordCount}w
          </span>
          {data && (
            <span className="text-xs text-gray-500">
              {data.source === 'file' ? filename : 'database'}
            </span>
          )}
        </div>
        {dirty && (
          <button
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className="px-3 py-1 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-500 disabled:opacity-50"
          >
            {saveMutation.isPending ? 'Saving...' : 'Save'}
          </button>
        )}
      </div>
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setDirty(true)
        }}
        placeholder={docType === 'product'
          ? 'Product context, requirements, user stories, domain knowledge...'
          : 'Architecture, patterns, technical decisions, implementation details...'}
        rows={16}
        className="w-full bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm text-gray-200 font-mono resize-y focus:outline-none focus:border-blue-500 placeholder-gray-500"
      />
      <p className="text-xs text-gray-500">
        {data?.source === 'file'
          ? `Reads/writes ${filename} in the working directory.`
          : `Stored in the database. Set a working directory to sync with ${filename} instead.`}
      </p>
    </div>
  )
}

function TicketsSection({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const [expandedTicket, setExpandedTicket] = useState<string | null>(null)
  const [logText, setLogText] = useState('')
  const logRef = useRef<HTMLPreElement>(null)
  const eventSourceRef = useRef<EventSource | null>(null)

  const { data: tickets = [], isError } = useQuery({
    queryKey: ['tickets', projectId],
    queryFn: () => ticketsApi.list(projectId),
    retry: false,
  })

  const isRunning = tickets.some((t) => t.status === 'running')

  // Poll while running
  useQuery({
    queryKey: ['tickets-poll', projectId],
    queryFn: () => ticketsApi.list(projectId),
    refetchInterval: 3000,
    enabled: isRunning,
  })

  // Invalidate main query when poll returns
  useEffect(() => {
    if (isRunning) {
      const interval = setInterval(() => {
        queryClient.invalidateQueries({ queryKey: ['tickets', projectId] })
      }, 3000)
      return () => clearInterval(interval)
    }
  }, [isRunning, projectId, queryClient])

  // SSE log streaming
  const connectLog = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close()
    }
    setLogText('')
    const es = new EventSource(ticketsApi.logUrl(projectId))
    eventSourceRef.current = es

    es.addEventListener('log', (e) => {
      const { text } = JSON.parse(e.data)
      setLogText((prev) => prev + text)
    })

    es.addEventListener('done', () => {
      es.close()
      eventSourceRef.current = null
      queryClient.invalidateQueries({ queryKey: ['tickets', projectId] })
    })

    es.onerror = () => {
      es.close()
      eventSourceRef.current = null
    }
  }, [projectId, queryClient])

  // Auto-scroll log
  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [logText])

  // Clean up on unmount
  useEffect(() => {
    return () => {
      eventSourceRef.current?.close()
    }
  }, [])

  const runMutation = useMutation({
    mutationFn: (body: { ticket?: string; all?: boolean }) => ticketsApi.run(projectId, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tickets', projectId] })
      connectLog()
    },
  })

  // No queue.txt found — hide section
  if (isError || tickets.length === 0) return null

  const pending = tickets.filter((t) => t.status === 'pending')

  return (
    <div className="border border-gray-700 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-gray-200">Ticket Queue</h3>
        <div className="flex gap-2">
          {pending.length > 0 && !isRunning && (
            <>
              <button
                onClick={() => runMutation.mutate({})}
                disabled={runMutation.isPending}
                className="px-3 py-1 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-500 disabled:opacity-50"
              >
                Run Next
              </button>
              {pending.length > 1 && (
                <button
                  onClick={() => runMutation.mutate({ all: true })}
                  disabled={runMutation.isPending}
                  className="px-3 py-1 bg-purple-600 text-white rounded text-xs font-medium hover:bg-purple-500 disabled:opacity-50"
                >
                  Run All
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="space-y-1">
        {tickets.map((ticket) => (
          <div key={ticket.filename}>
            <div
              className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-700/50 cursor-pointer group"
              onClick={() => setExpandedTicket(expandedTicket === ticket.id ? null : ticket.id)}
            >
              <span className="flex-shrink-0 w-5 text-center">
                {ticket.status === 'done' && <span className="text-green-400 text-sm">{'\u2705'}</span>}
                {ticket.status === 'running' && (
                  <span className="inline-block w-3.5 h-3.5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                )}
                {ticket.status === 'pending' && <span className="text-gray-500 text-sm">{'\u25CB'}</span>}
              </span>
              <span className={`text-sm font-mono ${ticket.status === 'done' ? 'text-gray-500' : 'text-gray-200'}`}>
                {ticket.id}
              </span>
              <span className={`text-sm truncate ${ticket.status === 'done' ? 'text-gray-500' : 'text-gray-300'}`}>
                {ticket.title}
              </span>
              {ticket.status === 'pending' && !isRunning && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    runMutation.mutate({ ticket: ticket.id })
                  }}
                  disabled={runMutation.isPending}
                  className="ml-auto px-2 py-0.5 bg-gray-600 text-gray-300 rounded text-xs opacity-0 group-hover:opacity-100 hover:bg-gray-500 disabled:opacity-50 transition-opacity"
                >
                  Run
                </button>
              )}
            </div>
            {expandedTicket === ticket.id && (
              <div className="ml-7 mt-1 mb-2 p-3 bg-gray-800 rounded text-xs text-gray-300 whitespace-pre-wrap font-mono max-h-64 overflow-y-auto">
                {ticket.content || 'No content'}
              </div>
            )}
          </div>
        ))}
      </div>

      {(isRunning || logText) && (
        <div className="mt-3">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-medium text-gray-400">Execution Log</span>
            {isRunning && (
              <span className="inline-block w-2 h-2 bg-blue-400 rounded-full animate-pulse" />
            )}
          </div>
          <pre
            ref={logRef}
            className="bg-gray-900 border border-gray-700 rounded p-3 text-xs text-gray-300 font-mono max-h-80 overflow-y-auto whitespace-pre-wrap"
          >
            {logText || 'Waiting for output...'}
          </pre>
        </div>
      )}
    </div>
  )
}

function LocalServerSection({ projectId }: { projectId: string }) {
  const { data: status } = useQuery({
    queryKey: ['server-status', projectId],
    queryFn: () => serverApi.status(projectId),
    refetchInterval: 5000,
  })

  const startMutation = useMutation({
    mutationFn: () => serverApi.start(projectId),
  })

  const stopMutation = useMutation({
    mutationFn: () => serverApi.stop(projectId),
  })

  return (
    <div className="border border-gray-700 rounded-lg p-4 space-y-3">
      <h3 className="text-sm font-medium text-gray-200">Local Server</h3>

      {status && (
        <div className="space-y-2">
          {status.fe && (
            <div className="flex items-center gap-2 text-sm">
              <span className={`w-2 h-2 rounded-full ${status.fe.up ? 'bg-green-400' : 'bg-red-400'}`} />
              <span className="text-gray-300">Frontend :{status.fe.port}</span>
              <span className={`text-xs ${status.fe.up ? 'text-green-400' : 'text-red-400'}`}>
                {status.fe.up ? 'up' : 'down'}
              </span>
            </div>
          )}
          {status.be && (
            <div className="flex items-center gap-2 text-sm">
              <span className={`w-2 h-2 rounded-full ${status.be.up ? 'bg-green-400' : 'bg-red-400'}`} />
              <span className="text-gray-300">Backend :{status.be.port}</span>
              <span className={`text-xs ${status.be.up ? 'text-green-400' : 'text-red-400'}`}>
                {status.be.up ? 'up' : 'down'}
              </span>
            </div>
          )}
        </div>
      )}

      {status && (() => {
        const portsUp = (status.fe?.up ?? false) || (status.be?.up ?? false)
        return (
          <div className="flex gap-2">
            {portsUp ? (
              <button
                onClick={() => stopMutation.mutate()}
                disabled={stopMutation.isPending}
                className="px-3 py-1.5 bg-red-600 text-white rounded text-sm hover:bg-red-500 disabled:opacity-50"
              >
                {stopMutation.isPending ? 'Stopping...' : 'Stop'}
              </button>
            ) : (
              <button
                onClick={() => startMutation.mutate()}
                disabled={startMutation.isPending}
                className="px-3 py-1.5 bg-green-600 text-white rounded text-sm hover:bg-green-500 disabled:opacity-50"
              >
                {startMutation.isPending ? 'Starting...' : 'Start'}
              </button>
            )}
          </div>
        )
      })()}
    </div>
  )
}
