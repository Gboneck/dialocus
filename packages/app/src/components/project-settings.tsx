import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi, contextsApi, serverApi } from '../api.js'
import type { ContextDocument } from '@dialocus/shared'

export function ProjectSettings() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { data: project } = useQuery({
    queryKey: ['project', params.projectId],
    queryFn: () => projectsApi.get(params.projectId),
  })

  const { data: allContexts = [] } = useQuery({
    queryKey: ['contexts'],
    queryFn: () => contextsApi.list(),
  })

  const [name, setName] = useState('')
  const [workingDir, setWorkingDir] = useState('')
  const [fePort, setFePort] = useState('')
  const [bePort, setBePort] = useState('')
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([])
  const [contextSearch, setContextSearch] = useState('')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setWorkingDir(project.workingDirectory ?? '')
      setFePort(project.fePort?.toString() ?? '')
      setBePort(project.bePort?.toString() ?? '')
      setSelectedContextIds(project.defaultContextIds ?? [])
    }
  }, [project])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
        workingDirectory: workingDir.trim() || null,
        fePort: fePort.trim() ? parseInt(fePort.trim(), 10) : null,
        bePort: bePort.trim() ? parseInt(bePort.trim(), 10) : null,
        defaultContextIds: selectedContextIds,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  const filteredContexts = allContexts.filter(
    (c) =>
      !contextSearch ||
      c.title.toLowerCase().includes(contextSearch.toLowerCase()) ||
      c.content.toLowerCase().includes(contextSearch.toLowerCase()),
  )

  function toggleContext(id: string) {
    setSelectedContextIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  const showServerSection = project?.workingDirectory && (project?.fePort || project?.bePort)

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-gray-700 bg-gray-800/50">
        <h2 className="text-lg font-semibold text-white">Project Settings</h2>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-2xl">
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

        <div>
          <label className="block text-sm font-medium text-gray-300 mb-1">Default Contexts</label>
          <input
            type="text"
            value={contextSearch}
            onChange={(e) => setContextSearch(e.target.value)}
            placeholder="Search contexts..."
            className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500 mb-2"
          />
          <div className="max-h-48 overflow-y-auto space-y-1">
            {filteredContexts.map((ctx) => (
              <label
                key={ctx.id}
                className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-700 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={selectedContextIds.includes(ctx.id)}
                  onChange={() => toggleContext(ctx.id)}
                  className="rounded border-gray-500"
                />
                <span className="text-sm text-gray-200 truncate">{ctx.title}</span>
              </label>
            ))}
            {filteredContexts.length === 0 && (
              <p className="text-xs text-gray-500 py-2">No contexts found</p>
            )}
          </div>
        </div>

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
