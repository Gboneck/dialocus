import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useNavigate } from '@tanstack/react-router'
import { Plus, X } from 'lucide-react'
import { projectsApi, threadsApi } from '../api.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog.js'
import { BootstrapWizard } from './bootstrap/bootstrap-wizard.js'
import { useBootstrapWizard } from './bootstrap/store.js'

export function ProjectSidebar() {
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null)
  const openWizard = useBootstrapWizard((s) => s.openWizard)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const params = useParams({ strict: false }) as { projectId?: string; threadId?: string }

  const { data: projects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
  })

  const deleteMutation = useMutation({
    mutationFn: projectsApi.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      navigate({ to: '/' })
    },
  })

  const deleteTarget = projects.find(p => p.id === deleteTargetId)

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="p-2">
        {projects.map((project) => (
          <ProjectItem
            key={project.id}
            project={project}
            selectedThreadId={params.threadId}
            onDeleteRequest={() => setDeleteTargetId(project.id)}
          />
        ))}
      </div>

      <div className="p-2">
        <button
          onClick={openWizard}
          className="w-full text-left text-sm text-gray-400 hover:text-white px-2 py-1.5 rounded hover:bg-gray-700/50"
        >
          + New project
        </button>
      </div>

      <BootstrapWizard />

      <Dialog open={deleteTargetId !== null} onOpenChange={(open) => { if (!open) setDeleteTargetId(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete project</DialogTitle>
            <DialogDescription>
              Delete &ldquo;{deleteTarget?.name}&rdquo;? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              onClick={() => setDeleteTargetId(null)}
              className="px-3 py-1.5 text-sm rounded border border-gray-600 text-gray-300 hover:bg-gray-700"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                if (deleteTargetId) deleteMutation.mutate(deleteTargetId)
                setDeleteTargetId(null)
              }}
              className="px-3 py-1.5 text-sm rounded bg-red-600 hover:bg-red-500 text-white"
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? 'Deleting\u2026' : 'Delete'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

interface ProjectItemProps {
  project: { id: string; name: string }
  selectedThreadId?: string
  onDeleteRequest: () => void
}

function ProjectItem({ project, selectedThreadId, onDeleteRequest }: ProjectItemProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const { data: threads = [] } = useQuery({
    queryKey: ['threads', project.id],
    queryFn: () => threadsApi.list(project.id),
  })

  const deleteThreadMutation = useMutation({
    mutationFn: threadsApi.delete,
    onSuccess: (_data, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ['threads', project.id] })
      if (selectedThreadId === deletedId) {
        navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
      }
    },
  })

  return (
    <div className="mb-2">
      {/* Project row */}
      <div className="group flex items-center justify-between rounded px-2 py-1 text-xs cursor-pointer text-gray-300 hover:bg-gray-700/50">
        <Link
          to="/projects/$projectId/settings"
          params={{ projectId: project.id }}
          className="flex-1 truncate"
        >
          {project.name}
        </Link>
        {/* Always visible on touch (below `md`); hover-gated on desktop. */}
        <div className="flex md:hidden md:group-hover:flex gap-1">
          <Link
            to="/projects/$projectId/threads/new"
            params={{ projectId: project.id }}
            className="flex items-center justify-center w-9 h-9 md:w-5 md:h-5 rounded text-gray-400 hover:text-white hover:bg-gray-600"
            title="New thread"
            onClick={(e) => e.stopPropagation()}
          >
            <Plus size={13} />
          </Link>
          <button
            onClick={(e) => {
              e.stopPropagation()
              onDeleteRequest()
            }}
            className="flex items-center justify-center w-9 h-9 md:w-5 md:h-5 rounded text-gray-400 hover:text-red-400 hover:bg-gray-600"
            title="Delete project"
          >
            <X size={13} />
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
              <span
                className={`flex-shrink-0 text-[10px] rounded px-1 ${
                  thread.mode === 'tech-lead'
                    ? 'bg-green-500/20 text-green-400'
                    : 'bg-purple-500/20 text-purple-400'
                }`}
              >
                {thread.mode === 'tech-lead' ? 'tl' : 'pd'}
              </span>
            </Link>
            <button
              onClick={(e) => {
                e.stopPropagation()
                deleteThreadMutation.mutate(thread.id)
              }}
              className="flex md:hidden md:group-hover:flex items-center justify-center w-9 h-9 md:w-5 md:h-5 rounded text-gray-500 hover:text-red-400 hover:bg-gray-600"
              title="Delete thread"
            >
              <X size={13} />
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
