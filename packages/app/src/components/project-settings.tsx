import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi, contextsApi } from '../api.js'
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
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([])
  const [contextSearch, setContextSearch] = useState('')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setWorkingDir(project.workingDirectory ?? '')
      setSelectedContextIds(project.defaultContextIds ?? [])
    }
  }, [project])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
        workingDirectory: workingDir.trim() || null,
        defaultContextIds: selectedContextIds,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      navigate({ to: '/projects/$projectId', params: { projectId: params.projectId } })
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
