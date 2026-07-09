import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { modelsApi, type ModelsResponse } from '../api.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.js'

// Picker for a `claude --model` value, used everywhere the model is chosen. The
// field is ALWAYS an editable plain-text input — typing or pasting any id (e.g. a
// fresh one copied from a changelog) is the source of truth, passed straight to
// --model. The trailing chevron opens a dialog listing models the server got by
// asking Claude, fetched only when the dialog opens. If that probe fails with
// nothing cached, the dialog shows a static fallback so a pick is always possible.
//
// `onChange` fires per keystroke; `onCommit` fires when the user is *done* choosing
// — on blur, on Enter, or on picking a row from the dialog. A caller that saves on
// every change (the Global Settings fields, which have their own Save button) can
// ignore it; one that persists per edit (TicketModelControl) saves on onCommit.
export function ModelCombobox({ value, onChange, onCommit, placeholder, disabled, className }: {
  value: string
  onChange: (value: string) => void
  onCommit?: (value: string) => void
  placeholder?: string
  disabled?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const queryClient = useQueryClient()

  // Fetch only while the dialog is open, and re-ask on every open. That re-ask is
  // cheap because the server caches the probe for its lifetime (T-105) — it costs a
  // round-trip, and it keeps a long-lived tab converged with one that just refreshed.
  // No request fires until the chevron is tapped.
  const { data, isLoading, isError } = useQuery({
    queryKey: ['models'],
    queryFn: () => modelsApi.list(),
    enabled: open,
    staleTime: 0,
    refetchOnMount: 'always',
  })

  // The escape hatch for a model that shipped mid-session: re-probe, bypassing the
  // server's cache. Its result becomes the query's data, so ['models'] stays the one
  // source. A refresh that comes back `cache` means the probe failed and the server
  // kept serving the last list it knew — worth saying, since the list looks unchanged.
  const refresh = useMutation({
    mutationFn: () => modelsApi.list({ refresh: true }),
    onSuccess: (result: ModelsResponse) => queryClient.setQueryData(['models'], result),
  })

  const showDialog = (next: boolean) => {
    setOpen(next)
    if (!next) refresh.reset() // a stale "couldn't refresh" note shouldn't greet the next open
  }

  const isFallback = isError || data?.source === 'fallback'
  const refreshFellBackToCache = refresh.data?.source === 'cache'
  const models = data?.models ?? []

  const pick = (model: string) => {
    onChange(model)
    onCommit?.(model)
    setOpen(false)
  }

  return (
    <div className="flex items-stretch gap-2">
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => onCommit?.(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit?.(e.currentTarget.value)
        }}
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

      <Dialog open={open} onOpenChange={showDialog}>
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
              {refreshFellBackToCache && (
                <p className="mb-2 text-xs text-gray-500">
                  Couldn't refresh — showing the last fetched list.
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
              <button
                type="button"
                onClick={() => refresh.mutate()}
                disabled={refresh.isPending}
                className="mt-4 self-start flex items-center gap-2 min-h-[40px] px-3 py-2 text-xs text-gray-400 rounded-md hover:text-white hover:bg-gray-700 focus:outline-none focus:text-white disabled:opacity-50 disabled:hover:bg-transparent"
              >
                {refresh.isPending
                  ? <Loader2 size={14} className="animate-spin" />
                  : <RefreshCw size={14} />}
                {refresh.isPending ? 'Asking Claude…' : 'Refresh'}
              </button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
