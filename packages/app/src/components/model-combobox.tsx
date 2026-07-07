import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Loader2 } from 'lucide-react'
import { modelsApi } from '../api.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.js'

// Picker for a `claude --model` value, used everywhere the model is chosen. The
// field is ALWAYS an editable plain-text input — typing or pasting any id (e.g. a
// fresh one copied from a changelog) is the source of truth, passed straight to
// --model. The trailing chevron opens a dialog listing models fetched live by
// asking Claude — and only when the dialog opens (no fetch on load, no cache). If
// that probe fails the dialog shows a static fallback so a pick is always possible.
export function ModelCombobox({ value, onChange, placeholder, disabled, className }: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)

  // Fetch only while the dialog is open, and re-ask on every open — nothing is
  // cached (staleTime: 0, refetchOnMount: 'always'), matching "don't keep options
  // cached". No request fires until the chevron is tapped.
  const { data, isLoading, isError } = useQuery({
    queryKey: ['models'],
    queryFn: modelsApi.list,
    enabled: open,
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const isFallback = isError || data?.source === 'fallback'
  const models = data?.models ?? []

  const pick = (model: string) => {
    onChange(model)
    setOpen(false)
  }

  return (
    <div className="flex items-stretch gap-2">
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className={
          className ??
          'w-full bg-transparent border border-gray-600 rounded-md px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 disabled:opacity-50'
        }
      />
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        aria-label="Choose a model"
        className="shrink-0 flex items-center justify-center px-2 border border-gray-600 rounded-md text-gray-400 hover:text-white hover:border-gray-500 focus:outline-none focus:border-blue-500 disabled:opacity-50"
      >
        <ChevronDown size={16} />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Choose a model</DialogTitle>
          </DialogHeader>

          {isLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-gray-400">
              <Loader2 size={16} className="animate-spin" />
              Asking Claude which models are available…
            </div>
          ) : (
            <div className="flex flex-col">
              {isFallback && (
                <p className="mb-2 text-xs text-gray-500">
                  Couldn't reach the live model list — showing defaults.
                </p>
              )}
              <div className="flex flex-col max-h-80 overflow-y-auto">
                {models.map((model) => (
                  <button
                    key={model}
                    type="button"
                    onClick={() => pick(model)}
                    className={`flex items-center min-h-[40px] px-3 py-2 text-left text-sm rounded-md hover:bg-gray-700 ${
                      model === value ? 'bg-gray-700 text-white' : 'text-gray-200'
                    }`}
                  >
                    {model}
                  </button>
                ))}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
