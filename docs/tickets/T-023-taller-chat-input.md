# T-023: Taller Chat Input

## Problem
The chat input textarea is too short at 3 rows. Needs to be roughly twice as tall.

## Changes

### `packages/app/src/components/composer.tsx`
- Change `rows={3}` to `rows={6}` on the textarea element

## Scope
Single prop change, no other files affected.
