import { useMutation, useQueryClient } from '@tanstack/react-query'
import { threadsApi } from '../api.js'
import type { Thread } from '@dialocus/shared'

interface EngineerModeToggleProps {
  thread: Thread
  hasWorkingDirectory: boolean
}

export function EngineerModeToggle({ thread, hasWorkingDirectory }: EngineerModeToggleProps) {
  const queryClient = useQueryClient()

  const toggleMutation = useMutation({
    mutationFn: () => threadsApi.update(thread.id, { engineerMode: !thread.engineerMode }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['thread', thread.id] })
    },
  })

  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-gray-400">Engineer</span>
      <button
        onClick={() => toggleMutation.mutate()}
        disabled={!hasWorkingDirectory && !thread.engineerMode}
        title={
          !hasWorkingDirectory && !thread.engineerMode
            ? 'Set a working directory in project settings to enable'
            : thread.engineerMode
              ? 'Disable engineer mode'
              : 'Enable engineer mode'
        }
        className={`relative w-10 h-5 rounded-full transition-colors ${
          thread.engineerMode
            ? 'bg-amber-500'
            : hasWorkingDirectory
              ? 'bg-gray-600 hover:bg-gray-500'
              : 'bg-gray-700 opacity-50 cursor-not-allowed'
        }`}
      >
        <div
          className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
            thread.engineerMode ? 'translate-x-5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  )
}
