import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi, threadsApi, contextsApi } from '../api.js'

export function ProjectSidebar() {
  const [newName, setNewName] = useState('')
  const [isCreatingProject, setIsCreatingProject] = useState(false)
  const [creatingThreadForProject, setCreatingThreadForProject] = useState<string | null>(null)
  const [newThreadTitle, setNewThreadTitle] = useState('')
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([])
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
            isCreatingThread={creatingThreadForProject === project.id}
            newThreadTitle={newThreadTitle}
            selectedContextIds={selectedContextIds}
            onNewThreadTitleChange={setNewThreadTitle}
            onSelectedContextIdsChange={setSelectedContextIds}
            onStartCreatingThread={() => {
              setCreatingThreadForProject(project.id)
              setNewThreadTitle('')
              setSelectedContextIds([])
            }}
            onCancelCreatingThread={() => {
              setCreatingThreadForProject(null)
              setNewThreadTitle('')
              setSelectedContextIds([])
            }}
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
  isCreatingThread: boolean
  newThreadTitle: string
  selectedContextIds: string[]
  onNewThreadTitleChange: (title: string) => void
  onSelectedContextIdsChange: (ids: string[]) => void
  onStartCreatingThread: () => void
  onCancelCreatingThread: () => void
  onDelete: () => void
}

function ProjectItem({
  project,
  selectedThreadId,
  isCreatingThread,
  newThreadTitle,
  selectedContextIds,
  onNewThreadTitleChange,
  onSelectedContextIdsChange,
  onStartCreatingThread,
  onCancelCreatingThread,
  onDelete,
}: ProjectItemProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [contextSearch, setContextSearch] = useState('')
  const [showContextPicker, setShowContextPicker] = useState(false)

  const { data: threads = [] } = useQuery({
    queryKey: ['threads', project.id],
    queryFn: () => threadsApi.list(project.id),
  })

  const { data: allContexts = [] } = useQuery({
    queryKey: ['contexts'],
    queryFn: () => contextsApi.list(),
    enabled: isCreatingThread,
  })

  const createThreadMutation = useMutation({
    mutationFn: ({ title, contextIds }: { title: string; contextIds: string[] }) =>
      threadsApi.create(project.id, { title, contextIds: contextIds.length > 0 ? contextIds : undefined }),
    onSuccess: (thread) => {
      queryClient.invalidateQueries({ queryKey: ['threads', project.id] })
      setShowContextPicker(false)
      setContextSearch('')
      onCancelCreatingThread()
      navigate({
        to: '/projects/$projectId/threads/$threadId',
        params: { projectId: project.id, threadId: thread.id },
      })
    },
  })

  const deleteThreadMutation = useMutation({
    mutationFn: threadsApi.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['threads', project.id] })
    },
  })

  function toggleContext(id: string) {
    onSelectedContextIdsChange(
      selectedContextIds.includes(id)
        ? selectedContextIds.filter((x) => x !== id)
        : [...selectedContextIds, id],
    )
  }

  const filteredContexts = allContexts.filter(
    (c) =>
      !contextSearch ||
      c.title.toLowerCase().includes(contextSearch.toLowerCase()),
  )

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
          <button
            onClick={(e) => {
              e.stopPropagation()
              onStartCreatingThread()
            }}
            className="text-gray-400 hover:text-white text-xs"
            title="New thread"
          >
            +
          </button>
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

          {threads.length === 0 && !isCreatingThread && (
            <div className="text-xs text-gray-500 px-2 py-1">No threads</div>
          )}

          {/* Inline thread creation with context selection */}
          {isCreatingThread ? (
            <div className="px-1 py-1 space-y-1.5">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (newThreadTitle.trim()) {
                    createThreadMutation.mutate({
                      title: newThreadTitle.trim(),
                      contextIds: selectedContextIds,
                    })
                  }
                }}
                className="flex gap-1"
              >
                <input
                  type="text"
                  value={newThreadTitle}
                  onChange={(e) => onNewThreadTitleChange(e.target.value)}
                  placeholder="Thread title"
                  className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-0.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
                  autoFocus
                />
                <button type="submit" className="text-green-400 hover:text-green-300 text-xs">
                  ✓
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowContextPicker(false)
                    setContextSearch('')
                    onCancelCreatingThread()
                  }}
                  className="text-gray-400 hover:text-white text-xs"
                >
                  ✕
                </button>
              </form>

              {/* Context picker toggle */}
              <button
                type="button"
                onClick={() => setShowContextPicker(!showContextPicker)}
                className="text-[10px] text-gray-500 hover:text-gray-300 px-1"
              >
                {showContextPicker ? '- Hide contexts' : '+ Add contexts'}
                {selectedContextIds.length > 0 && (
                  <span className="ml-1 text-blue-400">({selectedContextIds.length} selected)</span>
                )}
              </button>

              {/* Expandable context picker */}
              {showContextPicker && (
                <div className="bg-gray-800 border border-gray-700 rounded p-1.5 space-y-1">
                  <input
                    type="text"
                    value={contextSearch}
                    onChange={(e) => setContextSearch(e.target.value)}
                    placeholder="Search contexts..."
                    className="w-full bg-gray-700 border border-gray-600 rounded px-2 py-0.5 text-[10px] text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
                  />
                  <div className="max-h-32 overflow-y-auto space-y-0.5">
                    {filteredContexts.map((ctx) => (
                      <label
                        key={ctx.id}
                        className="flex items-center gap-1.5 px-1 py-0.5 rounded hover:bg-gray-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedContextIds.includes(ctx.id)}
                          onChange={() => toggleContext(ctx.id)}
                          className="rounded border-gray-500 h-3 w-3"
                        />
                        <span className="text-[10px] text-gray-200 truncate">{ctx.title}</span>
                      </label>
                    ))}
                    {filteredContexts.length === 0 && (
                      <p className="text-[10px] text-gray-500 py-1 px-1">No contexts found</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <button
              onClick={onStartCreatingThread}
              className="w-full text-left text-xs text-gray-500 hover:text-gray-300 px-2 py-1 rounded hover:bg-gray-700/50"
            >
              + New thread
            </button>
          )}
        </div>
    </div>
  )
}
