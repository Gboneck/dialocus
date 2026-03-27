import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi } from '../api.js'

export function ProjectSidebar() {
  const [newName, setNewName] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const params = useParams({ strict: false }) as { projectId?: string }

  const { data: projects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
  })

  const createMutation = useMutation({
    mutationFn: (name: string) => projectsApi.create({ name }),
    onSuccess: (project) => {
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      setNewName('')
      setIsCreating(false)
      navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: projectsApi.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      navigate({ to: '/' })
    },
  })

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="p-2">
        {projects.map((project) => (
          <div
            key={project.id}
            className={`group flex items-center justify-between rounded px-2 py-1.5 text-sm cursor-pointer ${
              params.projectId === project.id
                ? 'bg-gray-700 text-white'
                : 'text-gray-300 hover:bg-gray-700/50'
            }`}
          >
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              className="flex-1 truncate"
            >
              {project.name}
            </Link>
            <div className="hidden group-hover:flex gap-1">
              <Link
                to="/projects/$projectId/settings"
                params={{ projectId: project.id }}
                className="text-gray-400 hover:text-white text-xs"
                title="Settings"
              >
                ⚙
              </Link>
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  if (confirm(`Delete "${project.name}"?`)) {
                    deleteMutation.mutate(project.id)
                  }
                }}
                className="text-gray-400 hover:text-red-400 text-xs"
                title="Delete"
              >
                ✕
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="p-2">
        {isCreating ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (newName.trim()) createMutation.mutate(newName.trim())
            }}
            className="flex gap-1"
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Project name"
              className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
              autoFocus
            />
            <button type="submit" className="text-green-400 hover:text-green-300 text-sm px-1">
              ✓
            </button>
            <button
              type="button"
              onClick={() => { setIsCreating(false); setNewName('') }}
              className="text-gray-400 hover:text-white text-sm px-1"
            >
              ✕
            </button>
          </form>
        ) : (
          <button
            onClick={() => setIsCreating(true)}
            className="w-full text-left text-sm text-gray-400 hover:text-white px-2 py-1.5 rounded hover:bg-gray-700/50"
          >
            + New project
          </button>
        )}
      </div>
    </div>
  )
}
