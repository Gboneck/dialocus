# T-030: Sidenav action button sizing

## Problem

The `+` and `x` action buttons on project and thread rows in the sidenav are bare text characters with `text-xs` styling. They have no padding, no hit target, and are visually too small to click reliably.

## Scope

`packages/app/src/components/project-sidebar.tsx` only.

Also install `lucide-react` (needed here and for T-032):
```
pnpm --filter @dialocus/app add lucide-react
```

## Changes

### Project row buttons (lines 141–161)

Replace the `+` Link and `x` button with icon buttons using lucide-react `Plus` and `X` icons.

Target sizing: `w-5 h-5` for the button, icon at `size={13}`. Use `rounded` and appropriate hover states consistent with the existing `text-gray-400 hover:text-white` / `hover:text-red-400` colors.

```tsx
import { Plus, X } from 'lucide-react'

// + button (Link)
<Link
  to="/projects/$projectId/threads/new"
  params={{ projectId: project.id }}
  className="flex items-center justify-center w-5 h-5 rounded text-gray-400 hover:text-white hover:bg-gray-600"
  title="New thread"
  onClick={(e) => e.stopPropagation()}
>
  <Plus size={13} />
</Link>

// x button
<button
  onClick={(e) => { e.stopPropagation(); onDelete() }}
  className="flex items-center justify-center w-5 h-5 rounded text-gray-400 hover:text-red-400 hover:bg-gray-600"
  title="Delete project"
>
  <X size={13} />
</button>
```

### Thread row delete button (lines 191–201)

Same treatment for the thread `x` button:

```tsx
<button
  onClick={(e) => { e.stopPropagation(); deleteThreadMutation.mutate(thread.id) }}
  className="hidden group-hover:flex items-center justify-center w-5 h-5 rounded text-gray-500 hover:text-red-400 hover:bg-gray-600"
  title="Delete thread"
>
  <X size={13} />
</button>
```

Note: this ticket also removes the `confirm()` from the thread delete per T-031 — do both in one edit since they're on the same button. See T-031.

## Notes

- Keep `hidden group-hover:flex` (not `group-hover:block`) so `flex items-center justify-center` works.
- Do not change any other styles or structure.
