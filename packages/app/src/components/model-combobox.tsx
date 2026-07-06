import { useId } from 'react'
import { MODEL_SUGGESTIONS } from '@dialocus/shared'

// Free-text combobox for picking a `claude --model` value. There is no way to
// enumerate models from the CLI, so this is a native <input list> + <datalist>:
// the suggestions are hints, but any typed string is accepted and passed straight
// to --model. Styled to match the raw Tailwind inputs elsewhere in settings.
export function ModelCombobox({ value, onChange, placeholder, disabled, className }: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  className?: string
}) {
  // Unique per instance so multiple comboboxes on one page don't share a list.
  const listId = useId()
  return (
    <>
      <input
        type="text"
        list={listId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className={
          className ??
          'w-full bg-transparent border border-gray-600 rounded-md px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 disabled:opacity-50'
        }
      />
      <datalist id={listId}>
        {MODEL_SUGGESTIONS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
    </>
  )
}
