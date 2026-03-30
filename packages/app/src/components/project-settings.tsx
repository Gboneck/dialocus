import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from '@tanstack/react-router'
import { projectsApi } from '../api.js'

export function ProjectSettings() {
  const params = useParams({ strict: false }) as { projectId: string }
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { data: project } = useQuery({
    queryKey: ['project', params.projectId],
    queryFn: () => projectsApi.get(params.projectId),
  })

  const { data: productDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'product'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'product'),
  })

  const { data: engineeringDoc } = useQuery({
    queryKey: ['projectDoc', params.projectId, 'engineering'],
    queryFn: () => projectsApi.getDoc(params.projectId, 'engineering'),
  })

  const [name, setName] = useState('')
  const [directory, setDirectory] = useState('')
  const [productMd, setProductMd] = useState('')
  const [engineeringMd, setEngineeringMd] = useState('')
  const [activeTab, setActiveTab] = useState<'product' | 'engineering'>('product')

  useEffect(() => {
    if (project) {
      setName(project.name)
      setDirectory(project.directory ?? '')
    }
  }, [project])

  useEffect(() => {
    if (productDoc) setProductMd(productDoc.content)
  }, [productDoc])

  useEffect(() => {
    if (engineeringDoc) setEngineeringMd(engineeringDoc.content)
  }, [engineeringDoc])

  const updateMutation = useMutation({
    mutationFn: () =>
      projectsApi.update(params.projectId, {
        name: name.trim(),
        directory: directory.trim(),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', params.projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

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

  const syncMutation = useMutation({
    mutationFn: () => projectsApi.sync(params.projectId),
  })

  const currentDoc = activeTab === 'product' ? productMd : engineeringMd
  const setCurrentDoc = activeTab === 'product' ? setProductMd : setEngineeringMd
  const wordCount = (currentDoc ?? '').split(/\s+/).filter(Boolean).length

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-gray-700 bg-gray-800/50">
        <h2 className="text-lg font-semibold text-white">Project Settings</h2>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-2xl">
        {/* Project docs editor */}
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
              PRODUCT.md
            </button>
            <button
              onClick={() => setActiveTab('engineering')}
              className={`px-3 py-1.5 text-xs font-medium rounded-t ${
                activeTab === 'engineering'
                  ? 'bg-gray-700 text-white'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              ENGINEERING.md
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className={`text-xs font-mono ${
              wordCount >= 3000 ? 'text-red-400' : wordCount >= 2000 ? 'text-yellow-400' : 'text-green-400'
            }`}>
              {wordCount}w
            </span>
          </div>

          <textarea
            value={currentDoc}
            onChange={(e) => setCurrentDoc(e.target.value)}
            placeholder={activeTab === 'product'
              ? 'What the product is, decisions, current state...'
              : 'App-specific architecture, data models, API shape...'}
            rows={16}
            className="w-full bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm text-gray-200 font-mono resize-y focus:outline-none focus:border-blue-500 placeholder-gray-500"
          />

          <button
            onClick={() => saveDocMutation.mutate()}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
            disabled={saveDocMutation.isPending}
          >
            {saveDocMutation.isPending ? 'Saving docs...' : 'Save Docs'}
          </button>
          {saveDocMutation.isSuccess && (
            <span className="text-sm text-green-400 ml-2">Docs saved to filesystem</span>
          )}
        </div>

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

        <div className="flex gap-2">
          <button
            onClick={() => updateMutation.mutate()}
            disabled={!name.trim() || !directory.trim()}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Settings'}
          </button>
          <button
            onClick={() => syncMutation.mutate()}
            disabled={syncMutation.isPending}
            className="px-4 py-2 bg-gray-700 text-gray-300 rounded text-sm hover:bg-gray-600 disabled:opacity-50"
          >
            {syncMutation.isPending ? 'Syncing...' : 'Sync CLAUDE.md'}
          </button>
          <button
            onClick={() => navigate({ to: '/projects/$projectId', params: { projectId: params.projectId } })}
            className="px-4 py-2 bg-gray-700 text-gray-300 rounded text-sm hover:bg-gray-600"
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
    </div>
  )
}
