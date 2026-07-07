import type { BootstrapParams, CreatedResource } from '@dialocus/shared'
import type { BootstrapEffects } from './effects.js'

/**
 * Map a step's `createdResource` to the matching T-058 teardown primitive. This
 * is the ONLY destructive path in bootstrap and is never automatic — the runner
 * calls it only for resources the user explicitly selected. What a primitive
 * needs beyond the `ref` (e.g. the Firebase project for a hosting site) comes from
 * the run's `params`.
 */
export async function teardownResource({
  resource,
  params,
  effects,
}: {
  resource: CreatedResource
  params: BootstrapParams
  effects: BootstrapEffects
}): Promise<{ ok: boolean; error?: string }> {
  // Teardown replays the run's chosen identities (T-097): a resource created as
  // a given account may be invisible or forbidden to the host's active login.
  switch (resource.kind) {
    case 'directory':
      await effects.removeDirectory(resource.ref)
      return { ok: true }
    case 'gcpProject':
      return effects.deleteGcpProject({ projectId: resource.ref, account: params.gcloudAccount })
    case 'serviceAccountKey':
      // The run records the GCP project (not the key) as the tearable resource,
      // because deleting the project removes its service account + key. This case
      // exists only so the kind union is exhaustively handled.
      return { ok: false, error: 'Service-account key teardown is covered by deleting the GCP project.' }
    case 'firebaseHostingSite':
      return effects.deleteHostingSite({
        firebaseProjectId: params.firebaseProject,
        siteId: resource.ref,
        account: params.firebaseAccount,
      })
    case 'atlasDbUser':
      if (!params.atlasProjectId) return { ok: false, error: 'No Atlas project configured for teardown.' }
      return effects.deleteAtlasDbUser({
        atlasProjectId: params.atlasProjectId,
        username: resource.ref,
        profile: params.atlasProfile,
      })
    case 'githubRepo':
      return effects.deleteRepo({ name: resource.ref, account: params.githubAccount })
  }
}
