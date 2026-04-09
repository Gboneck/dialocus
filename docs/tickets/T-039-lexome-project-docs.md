# T-039: Lexome project docs

## Goal

Draft the four standard context documents for the lexome project so it can be added to dialocus as a managed project. The existing PRODUCT.md is stale (wrong stack), and the other three files don't exist yet.

The four files need to accurately reflect the current state of the lexome codebase — not the old Prisma/GraphQL architecture described in some CLAUDE.md files, but the actual live code (Fastify + MongoDB + Mongoose).

## Work

Read the lexome codebase at `/Users/neal/workspace/lexome/` thoroughly before writing anything. Key places to read:

- `PRODUCT.md`, `STATUS.md`, `LODESTAR.md` — product context (some outdated, use as starting points)
- `packages/server/src/server.ts`, `routes/index.ts`, `db/connection.ts`, `db/models/` — actual backend stack
- `packages/server/src/services/` — business logic (enhancements, auth, storage, processing)
- `packages/reader/src/routes/`, `store/`, `hooks/` — frontend structure
- `packages/epub-parser/` — custom EPUB parser (migration in progress)
- `packages/book-viewer/`, `packages/ui/`, `packages/landing/` — supporting packages
- `todo/` — active work items for current state context

Then write these four files to `/Users/neal/workspace/lexome/`:

---

### 1. `PRODUCT.md` (overwrite existing — it's stale)

Concise product overview (~1 page). Cover:
- What lexome is (AI-native living book platform)
- Who uses it (readers, authors, publishers, admins) and their roles
- Core concepts: Books, Enhancements (types: Summary, Narration, Discussion, Personal, Modernize), Subscriptions, Anchoring
- Key screens: home/store, collection, reader
- Architecture overview: monorepo packages, actual current stack
- Current state: what works, what's in progress, what's planned
- Known issues / tech debt

Follow the same depth and format as `/Users/neal/workspace/dialocus/PRODUCT.md`.

---

### 2. `PRODUCT_ZOOMED.md` (create new)

Full product detail for agents that need to make non-obvious decisions. Cover:
- Enhancement system in depth: patch-based storage, JSON Patch operations, coalesced_data, sync_to/sync_from relationships
- Subscription model: how users get access to enhancements
- Anchoring system: word-level SHA-256 hashes (word + prefixHash + suffixHash), why it's resilient to text changes
- Personal enhancement awkwardness: every user needs one but it's a full enhancement+subscription — what this means practically
- EPUB parsing: what the custom parser provides vs what epubjs did, current migration state
- Data model relationships: Book → Enhancement → EnhancementPatch → Subscription → User
- Auth flow: email verification codes + JWT, Google OAuth
- Storage: GCS/S3 for book files and assets
- What's stub/planned vs functional

Follow the same depth and format as `/Users/neal/workspace/dialocus/PRODUCT_ZOOMED.md`.

---

### 3. `ENGINEERING.md` (create new)

Engineering overview (~1 page). Cover:
- Monorepo structure (Lerna) and the 6 packages: server, reader, book-viewer, epub-parser, landing, ui
- Backend: Fastify, MongoDB native + Mongoose models, REST routes (not GraphQL — migration is done)
- Frontend: React + Vite, TanStack Router, React Query, Zustand/KeyDux for state
- Key subsystems: enhancement system, anchoring, EPUB parsing, audio narration, auth
- How to run

Follow the same depth and format as `/Users/neal/workspace/dialocus/ENGINEERING.md`.

---

### 4. `ENGINEERING_ZOOMED.md` (create new)

Full engineering detail — the things that would cause a future agent to make a wrong decision if they didn't know. Cover:
- Mongoose model structure (UUID `_id`, `toJSON` virtual `id`, schema patterns)
- Route handler patterns (auth middleware via `onRequest` hook, userId attached to request)
- Enhancement patch system internals: append-only log, coalesced_data caching, sync graph
- EPUB parser internals: what it parses, how it generates word-level indexes, anchor utilities
- State management in reader: what lives in readerStore vs userDataStore vs React Query
- Auth implementation: JWT structure, email code flow, Google OAuth
- Storage abstraction: GCS vs S3, how book files are referenced
- Known stale code: server CLAUDE.md still says GraphQL/Prisma (wrong), some model files may reference old patterns
- Active migration: epub-parser replacing epubjs (which phases are done, which are pending — check todo/active/)
- Sharp edges: personal enhancement pattern, knowledge graph schema exists but unwired, some enhancement types are stubs

---

## Doc Changes

These files ARE the doc changes — this ticket is purely documentation.

The dialocus docs (PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md in `/Users/neal/workspace/dialocus/`) do not need to be updated.

## Changes

- `/Users/neal/workspace/lexome/PRODUCT.md` — overwritten; corrected stale stack (GraphQL/Prisma → Fastify/MongoDB), rewrote architecture table, updated current state to reflect epub-parser migration status
- `/Users/neal/workspace/lexome/PRODUCT_ZOOMED.md` — created new; covers enhancement patch system, coalesced_data, sync_to/sync_from, subscription model, personal enhancement awkwardness, anchoring system (word index + hash-based + CFI legacy), EPUB parser migration state, data model relationships, auth flow, storage, stub/planned features
- `/Users/neal/workspace/lexome/ENGINEERING.md` — created new; monorepo package table, backend/frontend stack, key subsystems, reader status (two rendering paths), how to run
- `/Users/neal/workspace/lexome/ENGINEERING_ZOOMED.md` — created new; Mongoose model patterns (UUID _id, virtual id), route handler patterns (onRequest auth hook), enhancement patch system internals (append-only log, coalescing, type specs, sync graph), EPUB parser internals (parsing steps, WordIndex structure, hash computation), reader state management (readerStore vs userDataStore), auth implementation (JWT, email codes, Google OAuth), storage abstraction, known stale code (server CLAUDE.md, root prisma dep), active migration status, sharp edges
