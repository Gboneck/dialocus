import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi, threadsApi } from '../api.js'

export function ProjectSidebar() {
  const [newName, setNewName] = useState('')
  const [isCreatingProject, setIsCreatingProject] = useState(false)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const params = useParams({ strict: false }) as { projectId?: string; threadId?: string }

  const { data: projects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
  })

  const createProjectMutation = useMutation({
    mutationFn: (name: string) => projectsApi.create({ name }),
    onSuccess: (project) => {
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      setNewName('')
      setIsCreatingProject(false)
      navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
    },
  })

  const deleteProjectMutation = useMutation({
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
          <ProjectItem
            key={project.id}
            project={project}
            selectedThreadId={params.threadId}
            onDelete={() => {
              if (confirm(`Delete "${project.name}"?`)) {
                deleteProjectMutation.mutate(project.id)
              }
            }}
          />
        ))}
      </div>

      <div className="p-2">
        {isCreatingProject ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (newName.trim()) createProjectMutation.mutate(newName.trim())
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
              onClick={() => { setIsCreatingProject(false); setNewName('') }}
              className="text-gray-400 hover:text-white text-sm px-1"
            >
              ✕
            </button>
          </form>
        ) : (
          <button
            onClick={() => setIsCreatingProject(true)}
            className="w-full text-left text-sm text-gray-400 hover:text-white px-2 py-1.5 rounded hover:bg-gray-700/50"
          >
            + New project
          </button>
        )}
      </div>
    </div>
  )
}

interface ProjectItemProps {
  project: { id: string; name: string }
  selectedThreadId?: string
  onDelete: () => void
}

function ProjectItem({ project, selectedThreadId, onDelete }: ProjectItemProps) {
  const queryClient = useQueryClient()

  const { data: threads = [] } = useQuery({
    queryKey: ['threads', project.id],
    queryFn: () => threadsApi.list(project.id),
  })

  const deleteThreadMutation = useMutation({
    mutationFn: threadsApi.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['threads', project.id] })
    },
  })

  return (
    <div className="mb-2">
      {/* Project row */}
      <div
        className="group flex items-center justify-between rounded px-2 py-1 text-xs cursor-pointer text-gray-300 hover:bg-gray-700/50"
      >
        <Link
          to="/projects/$projectId/settings"
          params={{ projectId: project.id }}
          className="flex-1 truncate"
        >
          {project.name}
        </Link>
        <div className="hidden group-hover:flex gap-1">
          <Link
            to="/projects/$projectId/threads/new"
            params={{ projectId: project.id }}
            className="text-gray-400 hover:text-white text-xs"
            title="New thread"
            onClick={(e) => e.stopPropagation()}
          >
            +
          </Link>
          <button
            onClick={(e) => {
              e.stopPropagation()
              onDelete()
            }}
            className="text-gray-400 hover:text-red-400 text-xs"
            title="Delete"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Threads nested under project */}
      <div className="ml-3 border-l border-gray-700 pl-2 mt-0.5">
          {threads.map((thread) => (
            <div
              key={thread.id}
              className={`group flex items-center justify-between rounded px-2 py-1.5 text-sm cursor-pointer ${
                selectedThreadId === thread.id
                  ? 'bg-gray-600 text-white'
                  : 'text-gray-400 hover:bg-gray-700/50 hover:text-gray-200'
              }`}
            >
              <Link
                to="/projects/$projectId/threads/$threadId"
                params={{ projectId: project.id, threadId: thread.id }}
                className="flex-1 truncate text-xs flex items-center gap-1.5"
              >
                <span className="truncate">{thread.title}</span>
                {thread.contextIds && thread.contextIds.length > 0 && (
                  <span
                    className="flex-shrink-0 text-[10px] bg-blue-500/20 text-blue-400 rounded px-1"
                    title={`${thread.contextIds.length} context${thread.contextIds.length === 1 ? '' : 's'} attached`}
                  >
                    {thread.contextIds.length}ctx
                  </span>
                )}
              </Link>
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  if (confirm(`Delete "${thread.title}"?`)) {
                    deleteThreadMutation.mutate(thread.id)
                  }
                }}
                className="hidden group-hover:block text-gray-500 hover:text-red-400 text-xs"
              >
                ✕
              </button>
            </div>
          ))}
          <Link
            to="/projects/$projectId/threads/new"
            params={{ projectId: project.id }}
            className="block w-full text-left text-xs text-gray-500 hover:text-gray-300 px-2 py-1 rounded hover:bg-gray-700/50"
          >
            + New thread
          </Link>
        </div>
    </div>
  )
}
