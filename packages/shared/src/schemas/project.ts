import { z } from 'zod'
import { EffortSchema } from '../models.js'

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  // Machine-independent identity: the folder name under the host's projectsRoot.
  // The working directory is resolved per-machine as `<projectsRoot>/<slug>`
  // (see api/project-paths.ts), so the same Atlas record works on any device.
  slug: z.string().min(1),
  // Legacy/vestigial: the original frozen absolute path. No code reads it for cwd
  // resolution after T-070 (slug + resolveProjectDir replace it); kept optional so
  // pre-T-070 records still validate.
  directory: z.string().min(1).optional(),
  // Response-only: the per-machine resolved working directory, attached by the
  // project read endpoints. Never stored in Mongo.
  resolvedDirectory: z.string().optional(),
  // The canonical GitHub remote identity as `<owner>/<repo>` (e.g.
  // `nealfwilliams/dialocus`). Stored — not derived from `gh api user` — so a
  // fresh machine with no checkout still knows what to clone (T-071). Persisted by
  // bootstrap on repo creation and backfilled from `.git/config` for old records.
  githubRepo: z.string().optional(),
  fePort: z.number().optional(),
  bePort: z.number().optional(),
  // Deploy config (non-secret) — the manifest params plus how to dispatch the
  // GitHub Actions workflow. Secrets live in the out-of-repo store, never here.
  gcpProject: z.string().optional(),
  region: z.string().optional(),
  apiServiceName: z.string().optional(),
  firebaseProject: z.string().optional(),
  hostingSite: z.string().optional(),
  deployWorkflow: z.string().optional(), // workflow file, default deploy.yml
  deployRef: z.string().optional(), // git ref to deploy, default main
  productionUrl: z.string().optional(),
  // Per-project provisioning identities (T-097): which host login each CLI runs
  // as for this project — a gcloud/firebase email, a gh login, an atlas profile
  // name. Absent = the host's active login. Persisted by bootstrap from the
  // run's params; editable in project settings (T-099).
  gcloudAccount: z.string().optional(),
  firebaseAccount: z.string().optional(),
  githubAccount: z.string().optional(),
  atlasProfile: z.string().optional(),
  // Per-project ticket-runner effort override (T-102). Absent (or stored null,
  // which the PUT route $sets to clear it) → GlobalConfig.ticketEffort; consumers
  // must read it with `??`, which treats null and absent identically. A per-ticket
  // `Effort:` marker in the ticket file wins over both.
  ticketEffort: EffortSchema.optional(),
  // Per-project ticket-runner model override (T-107), same shape and resolution
  // chain as ticketEffort: a per-ticket `Model:` marker in the ticket file wins
  // over this, which wins over GlobalConfig.ticketModel. Free text — model ids
  // can't be enumerated, so the value is passed straight to `claude --model`.
  ticketModel: z.string().min(1).optional(),
  // Next Steps proposal engine — opt-in per project. Default treated as false when absent.
  nextStepsEnabled: z.boolean().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type Project = z.infer<typeof ProjectSchema>

export const CreateProjectSchema = z.object({
  name: z.string().min(1),
  // Optional: the route derives `slug(name)` when omitted. The bare POST records
  // the project identity; it does not create the directory on disk (that belongs
  // to bootstrap / the clone flow).
  slug: z.string().min(1).optional(),
})

export type CreateProjectInput = z.infer<typeof CreateProjectSchema>

export const UpdateProjectSchema = z.object({
  name: z.string().min(1).optional(),
  // `directory`/`slug` are intentionally NOT editable: renaming the slug would
  // mean moving the on-disk folder, which is out of scope (follow-up).
  fePort: z.number().optional().nullable(),
  bePort: z.number().optional().nullable(),
  gcpProject: z.string().optional().nullable(),
  region: z.string().optional().nullable(),
  apiServiceName: z.string().optional().nullable(),
  firebaseProject: z.string().optional().nullable(),
  hostingSite: z.string().optional().nullable(),
  deployWorkflow: z.string().optional().nullable(),
  deployRef: z.string().optional().nullable(),
  productionUrl: z.string().optional().nullable(),
  // Nullable like the other deploy params so settings (T-099) can clear an
  // identity back to "host's active login".
  gcloudAccount: z.string().optional().nullable(),
  firebaseAccount: z.string().optional().nullable(),
  githubAccount: z.string().optional().nullable(),
  atlasProfile: z.string().optional().nullable(),
  // Null clears the override back to "follow global" (the PUT route $sets null
  // rather than $unset-ing, like the account fields — `??` treats both alike).
  ticketEffort: EffortSchema.optional().nullable(),
  // Null clears the override back to "follow global", like ticketEffort. An empty
  // string is rejected rather than treated as "clear" — `--model ''` is not a model.
  ticketModel: z.string().min(1).optional().nullable(),
  nextStepsEnabled: z.boolean().optional().nullable(),
})

export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>
