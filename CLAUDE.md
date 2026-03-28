# STANDARDS.md — Engineering Standards

*The shared brain for all agents. If it's not here, it's not a standard.*

**Last updated:** Feb 8, 2026
**Maintainers:** Neal (CEO), Sophia (CTO)

---

## Philosophy

### Speed Over Perfection
We ship fast. Perfect is the enemy of good. If it works and the tests pass, it can ship. We iterate.

### Tests Are The Spec
If there's no test, it's not done. Tests define what "working" means. Agents optimize for passing tests — so tests must be high quality.

### Prompts Are Cognition
Documentation isn't optional. CLAUDE.md files throughout the codebase explain intent. When code changes, docs change. Future agents (and future us) need to understand why, not just what.

### Agent-Hours, Not Human-Hours
Don't estimate in "engineer days." Parallel agents with good specs can compress timelines 10-100x. The bottleneck is spec clarity and test quality, not coding time.

---

## Stack

### Backend
- **Runtime:** Node.js (latest LTS)
- **Framework:** Fastify
- **Database:** MongoDB (no ORM, native driver)
- **Validation:** Zod schemas (source of truth for types + validation)
- **Auth:** JWT tokens, verified via middleware

### Frontend
- **Framework:** React + Vite
- **Routing:** TanStack Router
- **Styling:** Tailwind CSS
- **State:** Zustand for global state (with immer, localStorage persistence, devtools)
- **Data fetching:** TanStack Query for loading states (loading, error, cache, refetch)
- **Types:** TypeScript strict mode

**State management philosophy:**
- No prop drilling — use Zustand to share state across components
- KISS — getters and setters as bread and butter, don't overcomplicate

**What we don't use:**
- **Next.js App Router / RSC** — broken abstraction, invisible execution model, debugging nightmare
- "use client" is a magic string changing runtime behavior
- Trades ongoing navigation experience for first-load benefits
- Performance arguments are overstated for most apps
- Pages Router is less bad (explicit boundary) but still prefer Vite + TanStack

### Patterns

#### Zod + MongoDB (from Divyer)
```typescript
// Schema is source of truth
const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  created_at: z.string().datetime(),
})
type User = z.infer<typeof UserSchema>

// Model extends BaseModel for CRUD with auto-validation
class UserModel extends BaseModel<User> {
  collectionName = 'users'
  schema = UserSchema
}
```

#### Fastify Routes
```typescript
export async function registerUserRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/users/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const user = await users.findOne({ id })
    if (!user) return reply.code(404).send({ error: 'Not found' })
    return user
  })
}
```

#### Error Handling
- Parse inputs with Zod early — let it throw on bad input
- Return structured errors: `{ error: string, details?: any }`
- Log errors server-side, don't leak stack traces to clients

---

## Abstraction

### Purpose & Cost
- **Purpose of abstraction:** Compression. Code has too many details to understand without it.
- **Cost of abstraction:** Indirection. More layers to navigate when you need to dig deep.
- The question: does compression benefit outweigh navigation cost *on average*?

### Good Abstractions
- **Interface is everything** — inputs and outputs should be obvious from looking at the definition
- A good interface enables both compression AND flexibility (same source: well-defined boundary)
- If you can reason about a layer without holding the layer below in your head, compression is working
- Keep implementation short — people WILL read it, leaky abstractions are inevitable

### Bad Abstractions
- **Hard to name → wrong abstraction.** Good abstractions map to real concepts with natural names.
- Indirection that doesn't compress — adds a layer but code isn't more understandable
- Name promises generality, implementation is specific (the dead-end abstraction)
- Must hold multiple layers simultaneously to understand anything

### Length & Density
- Length = conceptual density, not raw lines
- 50-line function with no natural sub-concepts → maybe fine
- 20-line function with 3 distinct concepts jammed together → too long
- Abstraction is a tool for making implementation short — extract pieces into named units

### Colocation vs Indirection

**Colocate when:**
- Things change together — edit A, almost always edit B
- Understanding requires both — can't grok one without the other
- The "unit" is conceptually one thing split across syntax

**Separate when:**
- Things change independently — different rates, different reasons
- Multiple consumers — B used by A, C, D
- Implementation detail that shouldn't pollute the caller
- You want to name a concept for reuse or clarity

**The test:** When you make a change, how many files touch? If always 2+, maybe colocate. If one changes without the other, indirection is earning its keep.

**Common mistake:** Separating by *type* (all routes here, all models there) instead of by *concept* (everything about Users here). Leads to shotgun surgery.

---

## Interfaces

### Named Arguments Always
In JS/TS, pass a single object. No positional arguments.

```typescript
// ❌ Positional (avoid)
createUser('neal@x.com', 'Neal', true, null, 30)

// ✅ Named (prefer)
createUser({ email: 'neal@x.com', name: 'Neal', isAdmin: true, age: 30 })
```

**Why:**
- Call site is self-documenting
- No positional bugs — can't swap two strings by accident
- Extension is safe — adding param doesn't break callers
- Optionals are natural — just omit from object

### Interface Clarity
The role of each argument should be *obviously understood* from the definition.

If not obvious:
1. Rename the argument
2. Restructure the arguments
3. Rethink the interface entirely

Confusion at the interface = design signal. Don't patch with comments — fix the interface.

### Examples

**Confusing boolean → descriptive name:**
```typescript
// ❌ What does "silent" mean?
sendEmail({ to, subject, body, silent: true })

// ✅ Intent is clear
sendEmail({ to, subject, body, skipDeliveryNotification: true })
```

**Flat with implicit relationships → structured:**
```typescript
// ❌ Implicit groupings
createServer({ port, ssl, sslCert, sslKey, logging, logLevel })

// ✅ Structure reveals relationships
createServer({
  port,
  ssl: { cert, key },
  logging: { level: 'info', format: 'json' }
})
```

### Outputs
Same principles apply to outputs:
- Return shape should be predictable and consistent
- Objects over tuples for multi-value returns
- Name the return type if it's complex
- Don't overload return with multiple meanings
- If output is hard to describe → function probably does too much

```typescript
// ❌ Tuple - have to remember positions
const [success, data, error] = doThing()

// ✅ Named - self-documenting
const { success, data, error } = doThing()
```

---

## Traceability

**Principle:** You should be able to follow breadcrumbs from any point in the code to understand what it depends on and why it exists. No implicit links. Don't make the trail unnecessarily hard to follow.

### Smells (hard to trace)
- **Magic strings** — things connected only by matching string values
- **Convention-based coupling** — "files in this folder auto-load" with no explicit registration
- **Implicit event buses** — emitters and listeners connected only by event name strings
- **Hidden side effects** — calling `getX()` secretly mutates state that `renderY()` reads
- **Shared mutable state** — two modules coupled through a global with no visible link
- **Overloaded context** — a provider carrying 8 things, unclear which ones matter here

### Good patterns (easy to trace)
- **Explicit imports** — visible dependency graph, cmd+click works
- **Clear function signatures** — inputs and outputs are obvious, no hidden effects
- **Types as connective tissue** — if two things share a type, that's the visible link
- **Comments at decision points** — explain *why*, not *what*

### The heuristic
If A depends on B, you should be able to see B from A. When you can't, ask: is this indirection earning its keep, or just hiding a connection?

---

## Paradigms — When to Use What

### The Semantic Ownership Rule

**OOP when the entity semantically owns the operation.**

The test: would this operation make sense if the entity existed outside software?

✓ `book.getChapter(n)` — a book knows its chapters
✓ `order.cancel()` — canceling is a state transition on the order itself
✓ `session.isExpired()` — the session knows if it's expired

✗ `user.save()` — saving is about persistence, not being a user (but see ORM exception)
✗ `book.recommend()` — recommendation is an algorithm that uses books
✗ `order.sendConfirmationEmail()` — email is external side effect

**ORM exception:** Active Record violates semantic ownership but earns its keep through nice ergonomics and being a well-understood pattern. Be aware you're breaking the rule.

### Modules vs Classes

Modules are the default. They give you namespace, organization, private functions (unexported).

Classes when you need:
- Instance state
- Multiple instances with different state
- Dependency injection (swap implementations)

**If you're making a class with no constructor args and no instance state, it should probably be a module.**

### Functional vs OOP vs Imperative

Not a religious choice. Match paradigm to problem shape:
- **Data transformation** → functional (pure functions, composition)
- **Entity with lifecycle and identity** → OOP (when semantic ownership applies)
- **Sequence of side effects** → imperative (but contained)

The mistake is picking one paradigm and forcing everything into it.

### "Functional" — The Pragmatic Kind

**What we mean:**
- Pure functions when possible — input → output, no hidden state
- Data as plain objects
- map/filter/reduce for transformations
- Functions as values, composition when it's clear
- Avoid mutation where it doesn't buy you anything

**What we don't mean:**
- Everything in monads
- Point-free composition that requires a decoder ring
- Elaborate abstractions to avoid all side effects
- Category theory vocabulary in the codebase
- Haskell cosplay in JavaScript

### Inversion of Control

**Principle:** If a component is making a decision it doesn't semantically own, invert it — take the decision away and pass it in.

**The test:** Does this component own that choice? If not, make it a parameter.

✗ Creating `new StripePaymentService()` inside OrderService — OrderService doesn't own "which payment provider"
✓ Accept `paymentService` as a parameter

**IoC for edge cases:** Core logic handles the expected. Caller provides behavior for the weird.

```typescript
// Core logic: clean
function calculatePrice(items, discounts) {
  return items.reduce(...) - discounts.reduce(...)
}

// Edge case: weird customer contract, promo, A/B test
function calculatePrice(items, discounts, adjust?: (price: number) => number) {
  const base = items.reduce(...) - discounts.reduce(...)
  return adjust?.(base) ?? base
}
```

Keep the core dumb, invert the edge cases.

---

## Code Quality

### TypeScript
- Strict mode always
- No `any` unless absolutely necessary (and commented why)
- Prefer `unknown` over `any` for truly unknown types
- Use `z.infer<typeof Schema>` for types derived from Zod
- Types describe, they don't control behavior (avoid FastAPI-style type magic)

### Naming
- Files: `kebab-case.ts`
- Functions/variables: `camelCase`
- Types/Classes: `PascalCase`
- Constants: `SCREAMING_SNAKE_CASE`
- Be descriptive. `getUserById` not `getUser`. `isValidEmail` not `check`.

### File Structure
- One concern per file
- Max ~300 lines per file (split if larger)
- Related files in directories with CLAUDE.md explaining the module

### Comments

**Readability > Documentation**

1. Readable names are better than comments explaining bad names
2. Comments supplement, they don't substitute
3. Use comments for:
   - **Why** — the reason behind a non-obvious choice
   - **Weird code** — if it's hard to read quickly, explain it
   - **Context** — business rules, edge cases, gotchas
4. Don't use comments for:
   - Restating what the code does (`// increment counter` above `counter++`)
   - TODOs that will never get done (use REVISIT token instead)
5. Delete commented-out code (git remembers)

---

## Git

### Commits
- Present tense: "Add user authentication" not "Added"
- One logical change per commit
- If you can't summarize in one line, it's too big

### Branches
- Feature: `feature/short-description`
- Fix: `fix/issue-description`
- Always branch from `main`

### Merging
- Tests must pass
- CLAUDE.md must be updated if code structure changed
- Squash messy history, keep meaningful commits

---

## Testing

### What To Test
- Happy path (it works)
- Edge cases (empty input, max values, boundaries)
- Error cases (bad input, missing data, unauthorized)

### Test Structure
```typescript
describe('UserModel', () => {
  it('creates a user with valid data', async () => {
    // Arrange
    const input = { email: 'test@example.com' }
    
    // Act
    const user = await users.insert(input)
    
    // Assert
    expect(user.email).toBe(input.email)
    expect(user.id).toBeDefined()
  })
})
```

### Test Quality > Test Quantity
A few good tests beat many weak ones. Tests should catch real bugs, not just inflate coverage.

### Frontend Testing
1. **Put logic in hooks** — components should be thin, hooks hold state and logic
2. **Test the hooks** — that's where the interesting behavior lives
3. **E2E for interaction flows** — don't mock every DB state change, test real flows end-to-end
4. **Don't unit test layout** — waste of time, changes too often

### Database Testing
1. **Spin up real MongoDB for tests** — no need for migrations, just create a fresh DB
2. **Don't mock the database** — test against real Mongo, mocking just tests your mocks

---

## CLAUDE.md Files

Every directory with code should have a CLAUDE.md. It explains:
- **Purpose:** What this module does (1-2 sentences)
- **Key files:** What someone would actually use
- **Patterns:** Conventions specific to this area
- **Gotchas:** Non-obvious things that cause bugs
- **Status:** WIP, stable, or deprecated

**When to update:**
- Adding a new file or module
- Changing how something works
- Discovering a gotcha
- Removing or deprecating code

---

## Agent-Specific Rules

### For Agents (when writing code)

1. **One logical change per increment.** Even if you could do more, don't. The human reviewing needs to hold it in their head.

2. **Every file needs a reason to exist.** Before creating a new file, articulate why it can't live in an existing one. "Might need it later" is not a reason.

3. **Every function needs a caller.** Don't write code for hypothetical future use. If nothing calls it, it doesn't exist yet.

4. **If you're not sure it's needed, don't write it.** Ask, or wait until you are sure. Deletion is harder than creation.

5. **Name it or don't build it.** If you can't name the abstraction clearly, you don't understand it well enough to create it.

6. **Leave a trail.** Commit messages, comments at decision points — make it possible to understand *why* this code exists.

### For Reviewers (when reviewing agent output)

1. **Can I explain what this change does in one sentence?** If not, it's too big or too entangled.

2. **Is everything here connected to something we're shipping?** Trace each new file/function to a user-facing need. Orphans are red flags.

3. **Would I notice if this became dead code?** If there's no test, no caller, no obvious connection — flag it.

4. **Did the agent do what was asked, or what it thought was helpful?** Scope creep from agents looks like "I also added X" — be suspicious of gifts.

5. **Can I revert this without understanding all of it?** If the change is too entangled to revert safely, it's too big.

6. **Trust, but verify the intent.** Agents can produce plausible-looking code that doesn't actually do what you need.

### Context Management
- Don't print thousands of lines of output (pollutes context window)
- Log verbosely to files, print summaries to stdout
- Use `grep`-friendly formats: `ERROR: reason on same line`

### Task Focus
- One task at a time
- If stuck >30 minutes, flag it and move on
- Don't refactor unrelated code (scope creep)

### Handoff
- When done, update CLAUDE.md
- Write a brief summary of what changed
- Note any follow-up work needed

---

## Provisional Code Tokens

When writing code that isn't fully connected or certain, mark it with a searchable token. Makes uncertainty visible and auditable.

**`// SPECULATIVE: <reason>`** — Code for a future feature with no caller yet
```typescript
// SPECULATIVE: will be called by audio pipeline for multi-character narration
function getVoiceForCharacter(characterId: string): Voice { ... }
```

**`// SCAFFOLD: <what replaces it>`** — Temporary structure to be replaced
```typescript
// SCAFFOLD: replace with proper MongoDB query once schema finalized
const users = hardcodedUsers.filter(u => u.active)
```

**`// UNCERTAIN: <what you're unsure about>`** — Not confident this is right
```typescript
// UNCERTAIN: should this be a separate service or part of EnhancementService?
class PersonalDataService { ... }
```

**`// REVISIT: <condition or date>`** — Needs to be looked at again
```typescript
// REVISIT: after launch — is this caching strategy actually helping?
const CACHE_TTL = 60 * 60 * 1000
```

**Rules:**
- Always include context — say *why* it's flagged and what would resolve it
- Grep periodically: `grep -rn "SPECULATIVE\|SCAFFOLD\|UNCERTAIN\|REVISIT" src/`
- Resolve or remove — if a SPECULATIVE function gets a caller, remove the tag. If it sits 3+ months with no caller, delete it.
- **Reviewers:** If you see code with no caller and no token, that's the red flag

---

## The Implementation Loop

```
Neal ↔ Sophia     Socratic dialogue → compressed notes → spec
      ↓
Coding Agent      Works until tests pass. Escalates to Neal if spec 
                  is broken or needs taste call.
      ↓ [tests pass]
Review Agent      Round 1: all feedback (including nits)
                  Round 2-3: critical/structural only
                  Max 3 rounds, then escalate to Sophia
      ↓ [approve OR round 3]
Sophia            In-depth code review
                  Low risk → merge
                  High risk → escalate to Neal
      ↓ [if escalated]
Neal              Final call on taste, architecture, high-risk
```

### When Human Review Is Required

**Escalate to Neal when:**
- High blast radius — core abstractions, auth, payments, data models
- Low reversibility — schema migrations, API contracts, external dependencies
- Taste calls — UX, naming, architectural precedent
- New patterns — first time doing X

**Sophia can merge when:**
- Clear spec + tests pass
- Follows established patterns
- Isolated change, easily reverted
- Review agent approved within 3 rounds

**The gut check:** "Would I be nervous reverting this blindly?" If yes → Neal. If no → merge.

### Escape Hatches

- **Coding agent → Neal directly:** Spec is wrong, or needs taste call mid-implementation
- **Round 3 without approval:** Something's off — Sophia investigates, likely spec issue

### Orchestration (Manual for Now)

Git-based with sync review. Sophia orchestrates manually.

```
1. Sophia spawns coding agent on feature branch with spec
2. Coding agent works, commits when tests pass, signals done
3. Sophia spawns review agent on the diff
4. Review agent approves or lists changes needed
5. If changes: Sophia relays to coding agent, round++
6. If approved (or round 3): Sophia reviews diff, merges or escalates
```

**Why manual:** We haven't done this loop yet. Feel the friction first, automate later. Don't build infrastructure before building the product.

**State lives in git:** Commits are checkpoints. Branch is the workspace. No need for external tracking.

---

## Code Review Principles

**Sync, not async.** Review loops that stretch over days kill momentum. Prefer real-time or near-real-time review.

**One round of nits.** First pass: catch the small stuff (naming, formatting, minor style). After addressed, only flag things that are critical or structural. Don't re-nit.

**Max 3 rounds total.** If not converging by round 3, escalate — probably a spec or understanding issue, not a code issue.

**Close the loop.** The goal is to get to merged, not to demonstrate thoroughness. If it's good enough, ship it.

**Critical vs. nit:**
- *Critical:* Wrong behavior, security issue, will cause bugs, fundamentally misunderstands requirement
- *Structural:* Architecture problem, will be hard to change later, creates bad patterns
- *Nit:* Style, naming preferences, "I would have done it differently but this works"

**Nits get one round. Critical/structural block until resolved.**

---

## Anti-Patterns

❌ **Don't:**
- Use `any` without a comment explaining why
- Skip tests because "it's simple"
- Commit without running tests
- Change unrelated code while fixing a bug
- Leave stale CLAUDE.md files
- Print entire files to stdout (use logging)

✅ **Do:**
- Validate inputs at the boundary
- Write tests before marking done
- Keep commits focused
- Update docs when changing code
- Log to files, summarize to stdout

---

## Visual Review (Frontend Changes)

**Rule: No frontend change ships without visual verification.** Not "should work, check it out" — actually verify in the browser.

### Process
1. After any frontend change, spin up dev server if not running
2. Open the browser tool, navigate to the affected page(s)
3. Check at both mobile (~375px) and desktop widths
4. Screenshot anything that looks wrong
5. Iterate until it actually looks right
6. Only then report the change as done

### What to check
- Layout doesn't overflow or clip
- Text is readable, not truncated unexpectedly
- Buttons and interactive elements are tappable on mobile
- Spacing feels intentional, not cramped or wasteful
- Loading and error states render sensibly
- No console errors in the browser

### When reviewing coding agent frontend work
1. Understand the ticket's acceptance criteria
2. Spin up the dev server
3. Walk through the app in the browser as a user would
4. Screenshot each step
5. Compare against acceptance criteria
6. Flag issues with screenshots, not just descriptions

**This applies to ALL frontend changes — features, bug fixes, CSS tweaks, everything. No exceptions.**

---

## Review Checklist

Before merging, verify:
- [ ] Tests pass
- [ ] TypeScript compiles without errors
- [ ] CLAUDE.md updated if structure changed
- [ ] No obvious anti-patterns
- [ ] Commit messages are clear
- [ ] No unrelated changes mixed in
- [ ] **Frontend: visually verified in browser (mobile + desktop)**

---

*This is a living document. Update it when we learn something new.*

---

## Context Files

Read these before relevant work:
- `docs/contexts/frontend.md` — Frontend design standards. Read before any UI/frontend work.
