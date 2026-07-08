interface EnterKeyContext {
  key: string
  shiftKey: boolean
  /** True while an IME candidate is being composed (`KeyboardEvent.isComposing`). */
  isComposing: boolean
  isDesktopWidth: boolean
}

/**
 * Whether an Enter keypress in the composer should send the message rather than
 * insert a newline. Returning false lets the keypress reach the textarea, which
 * inserts the newline itself — the caller only needs to `preventDefault()` when
 * this returns true.
 */
export function shouldSubmitOnEnter({ key, shiftKey, isComposing, isDesktopWidth }: EnterKeyContext): boolean {
  if (key !== 'Enter') return false
  // Shift+Enter is the desktop newline escape hatch.
  if (shiftKey) return false
  // CJK and autocomplete keyboards use Enter to confirm the in-progress candidate.
  // Submitting there would swallow the confirmation and send a half-typed word.
  if (isComposing) return false
  // Below `md` the composer shows a Send button as the only submit affordance, so
  // Enter is free to do what a phone keyboard's return key should do: newline.
  return isDesktopWidth
}
