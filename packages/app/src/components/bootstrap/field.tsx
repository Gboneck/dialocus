// Shared form primitives for the wizard steps. Native inputs/selects styled to
// match the rest of the app (the codebase uses native controls + Tailwind, not a
// shadcn input/select set) — `<select>` and `<input>` are real, accessible
// elements, so this is platform controls, not hand-rolled interactive widgets.

export const INPUT_CLASS =
  'w-full bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500 disabled:opacity-60'

export function LabeledInput({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  hint,
  autoFocus,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: 'text' | 'password'
  hint?: string
  autoFocus?: boolean
}) {
  return (
    <label className="block">
      <span className="block text-xs text-gray-400 mb-1">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className={INPUT_CLASS}
      />
      {hint && <span className="block text-xs text-gray-500 mt-1">{hint}</span>}
    </label>
  )
}

// Back (left) / primary action (right) row shared by every wizard step.
export function WizardFooter({
  onBack,
  onNext,
  nextLabel,
  nextDisabled,
  nextLoading,
  leftSlot,
}: {
  onBack?: () => void
  onNext?: () => void
  nextLabel?: string
  nextDisabled?: boolean
  nextLoading?: boolean
  leftSlot?: React.ReactNode
}) {
  return (
    <div className="mt-6 flex items-center justify-between">
      <div>
        {onBack && (
          <button onClick={onBack} className="text-sm text-gray-400 hover:text-white px-2 py-1.5">
            Back
          </button>
        )}
        {leftSlot}
      </div>
      {onNext && (
        <button
          onClick={onNext}
          disabled={nextDisabled || nextLoading}
          className="text-sm bg-blue-600 text-white rounded px-4 py-1.5 hover:bg-blue-500 disabled:opacity-50"
        >
          {nextLoading ? 'Working…' : (nextLabel ?? 'Next')}
        </button>
      )}
    </div>
  )
}
