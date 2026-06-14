import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { checkAuthStatus } from '../provisioning/auth.js'
import { ensureGcpProject, listBillingAccounts, createServiceAccountKey } from '../provisioning/gcloud.js'
import { ensureFirebaseProject, ensureHostingSite } from '../provisioning/firebase.js'
import { ensureAtlasDbUser, composeMongoUri, listAtlasProjects, listAtlasClusters } from '../provisioning/atlas.js'
import { ensureRepo, pushInitialCommit } from '../provisioning/github.js'

/**
 * Thin HTTP surface over the provisioning primitives so the wizard (and a human
 * with curl) can drive each one. All logic lives in `provisioning/` — routes
 * only parse the body and forward. Minted secrets (`GCP_SA_KEY`, `MONGO_URI`)
 * are RETURNED here; T-059 is responsible for storing them via the secrets store.
 *
 * Teardown is deliberately NOT exposed — destructive primitives exist in the
 * module but are wired to an explicit user action in T-059, not the open API.
 */
export function registerProvisioningRoutes({ app }: { app: FastifyInstance }): void {
  // Gate for the wizard: which CLIs are installed + authed, and as whom.
  app.get('/api/provisioning/auth', async () => {
    return checkAuthStatus()
  })

  app.get('/api/provisioning/gcp/billing-accounts', async () => {
    return listBillingAccounts()
  })

  app.get('/api/provisioning/atlas/projects', async () => {
    return listAtlasProjects()
  })

  app.get('/api/provisioning/atlas/clusters', async (req) => {
    const { projectId } = z.object({ projectId: z.string() }).parse(req.query ?? {})
    return listAtlasClusters({ projectId })
  })

  app.post('/api/provisioning/gcp/project', async (req) => {
    const body = z
      .object({ projectId: z.string(), name: z.string(), billingAccountId: z.string() })
      .parse(req.body ?? {})
    return ensureGcpProject(body)
  })

  app.post('/api/provisioning/gcp/service-account-key', async (req) => {
    const body = z.object({ projectId: z.string(), serviceAccountId: z.string() }).parse(req.body ?? {})
    return createServiceAccountKey(body)
  })

  app.post('/api/provisioning/firebase/project', async (req) => {
    const body = z.object({ gcpProjectId: z.string() }).parse(req.body ?? {})
    return ensureFirebaseProject(body)
  })

  app.post('/api/provisioning/firebase/hosting-site', async (req) => {
    const body = z.object({ firebaseProjectId: z.string(), siteId: z.string() }).parse(req.body ?? {})
    return ensureHostingSite(body)
  })

  app.post('/api/provisioning/atlas/db-user', async (req) => {
    const body = z
      .object({ atlasProjectId: z.string(), clusterName: z.string(), username: z.string(), password: z.string() })
      .parse(req.body ?? {})
    return ensureAtlasDbUser(body)
  })

  app.post('/api/provisioning/atlas/mongo-uri', async (req) => {
    const body = z
      .object({
        clusterName: z.string(),
        username: z.string(),
        password: z.string(),
        atlasProjectId: z.string(),
        dbName: z.string(),
      })
      .parse(req.body ?? {})
    return composeMongoUri(body)
  })

  app.post('/api/provisioning/github/repo', async (req) => {
    const body = z
      .object({ name: z.string(), directory: z.string(), visibility: z.enum(['private', 'public']) })
      .parse(req.body ?? {})
    return ensureRepo(body)
  })

  app.post('/api/provisioning/github/push', async (req) => {
    const body = z.object({ directory: z.string(), ref: z.string() }).parse(req.body ?? {})
    return pushInitialCommit(body)
  })
}
