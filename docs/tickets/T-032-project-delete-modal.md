# T-032: Project delete — replace confirm() with shadcn Dialog

## Problem

Project deletion uses `window.confirm()` — a native browser dialog. This violates our frontend standards (never use native HTML dialogs; always use a component from our component library). Project deletion is destructive enough to warrant a real confirmation modal.

## Scope

- Install `@radix-ui/react-dialog` in `packages/app`
- Create `packages/app/src/components/ui/dialog.tsx` — a thin shadcn-style Dialog wrapper
- Modify `packages/app/src/components/project-sidebar.tsx` — replace `confirm()` with the Dialog

`lucide-react` should already be installed from T-030. If not, install it too.

## Step 1 — Install dependency

```
pnpm --filter @dialocus/app add @radix-ui/react-dialog
```

## Step 2 — Create `packages/app/src/components/ui/dialog.tsx`

Implement a minimal shadcn-style Dialog with these exports: `Dialog`, `DialogTrigger`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogDescription`, `DialogFooter`.

Use `@radix-ui/react-dialog` primitives. Style with Tailwind — dark theme consistent with the app (gray-800 background, gray borders, white text). Include a close X button in the top-right corner of DialogContent.

Reference implementation (adapt styles to match app's dark theme):

```tsx
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger

function DialogContent({ children, ...props }: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-gray-700 bg-gray-800 p-6 shadow-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        {...props}
      >
        {children}
        <DialogPrimitive.Close className="absolute right-4 top-4 rounded text-gray-400 hover:text-white">
          <X size={16} />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ children }: { children: React.ReactNode }) {
  return <div className="mb-4">{children}</div>
}

const DialogTitle = DialogPrimitive.Title  // style: text-white font-semibold text-base
const DialogDescription = DialogPrimitive.Description  // style: text-gray-400 text-sm mt-1

function DialogFooter({ children }: { children: React.ReactNode }) {
  return <div className="mt-6 flex justify-end gap-2">{children}</div>
}

export { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter }
```

Apply `className` to `DialogTitle` (text-white font-semibold text-base) and `DialogDescription` (text-gray-400 text-sm mt-1) — wrap them in forwardRef or pass className directly.

## Step 3 — Modify `project-sidebar.tsx`

### State

Add `deleteTargetId` state to `ProjectSidebar`:

```tsx
const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null)
```

### Remove `onDelete` prop pattern

Instead of passing `onDelete` as a prop to `ProjectItem`, pass `onDeleteRequest: (id: string) => void` that sets `deleteTargetId`. Keep the mutation in `ProjectSidebar`.

### Render the Dialog

In `ProjectSidebar`'s return, render the confirmation Dialog once (not per project):

```tsx
const deleteTarget = projects.find(p => p.id === deleteTargetId)

<Dialog open={deleteTargetId !== null} onOpenChange={(open) => { if (!open) setDeleteTargetId(null) }}>
  <DialogContent>
    <DialogHeader>
      <DialogTitle>Delete project</DialogTitle>
      <DialogDescription>
        Delete "{deleteTarget?.name}"? This cannot be undone.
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
        {deleteMutation.isPending ? 'Deleting…' : 'Delete'}
      </button>
    </DialogFooter>
  </DialogContent>
</Dialog>
```

### Update ProjectItem

Change `onDelete: () => void` prop to `onDeleteRequest: () => void`. Call it from the X button without any confirm logic.

## Notes

- Use raw `<button>` elements inside DialogFooter per above — shadcn Button component is not yet set up.
- Cancel button uses outline style, Delete uses destructive red fill — matches button hierarchy in FRONTEND.md.
- `deleteMutation.onSuccess` already calls `navigate({ to: '/' })` and invalidates queries — no changes needed there.
- Do not add `window.confirm()` anywhere.
