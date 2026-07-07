import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { provisioningApi } from '../../api.js'
import { useBootstrapWizard } from './store.js'
import { LabeledInput, INPUT_CLASS, WizardFooter } from './field.js'

// The editable derived params. Atlas project + cluster are chosen here from
// dependent dropdowns (populated live from the `atlas` CLI); the run is started
// from the secrets step.
export function ReviewStep() {
  const { params, updateParam, setStep, accounts: chosenIdentities } = useBootstrapWizard()
  // Billing accounts and Atlas projects/clusters belong to the identity chosen
  // on the CLI-gate step (T-098) — key the queries by the pick so changing it
  // refetches that identity's lists.
  const gcloudAccount = chosenIdentities.gcloud
  const atlasProfile = chosenIdentities.atlasProfile
  const billingQuery = useQuery({
    queryKey: ['billing-accounts', gcloudAccount ?? null],
    queryFn: () => provisioningApi.billingAccounts(gcloudAccount),
  })
  const atlasProjectsQuery = useQuery({
    queryKey: ['atlas-projects', atlasProfile ?? null],
    queryFn: () => provisioningApi.atlasProjects(atlasProfile),
  })
  // Dependent on the chosen project — disabled until one is selected. Clusters of
  // the old project are irrelevant once it changes, so the cluster is cleared there.
  const atlasProjectId = params?.atlasProjectId ?? ''
  const atlasClustersQuery = useQuery({
    queryKey: ['atlas-clusters', atlasProfile ?? null, atlasProjectId],
    queryFn: () => provisioningApi.atlasClusters(atlasProjectId, atlasProfile),
    enabled: !!atlasProjectId,
  })

  // A selection made under one identity may not exist under another: clear a
  // billing account (or atlas project) that vanished from the refetched list so
  // the user re-picks instead of the run failing on a foreign id.
  const billingData = billingQuery.data
  const billingAccountId = params?.billingAccountId
  useEffect(() => {
    if (!billingData?.ok || !billingAccountId) return
    if (!billingData.accounts.some((account) => account.id === billingAccountId)) {
      updateParam('billingAccountId', '')
    }
  }, [billingData, billingAccountId, updateParam])
  const atlasProjectsData = atlasProjectsQuery.data
  useEffect(() => {
    if (!atlasProjectsData?.ok || !atlasProjectId) return
    if (!atlasProjectsData.projects.some((project) => project.id === atlasProjectId)) {
      updateParam('atlasProjectId', '')
      updateParam('clusterName', '')
    }
  }, [atlasProjectsData, atlasProjectId, updateParam])

  if (!params) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-gray-400">No derived settings yet — go back and enter a name.</p>
        <WizardFooter onBack={() => setStep(0)} />
      </div>
    )
  }

  const accounts = billingQuery.data?.accounts ?? []
  const atlasProjects = atlasProjectsQuery.data?.projects ?? []
  const clusters = atlasClustersQuery.data?.clusters ?? []
  const atlasAvailable = !atlasProjectsQuery.data || atlasProjectsQuery.data.ok

  const canNext =
    !!params.directory &&
    !!params.gcpProject &&
    !!params.region &&
    !!params.apiServiceName &&
    !!params.firebaseProject &&
    !!params.hostingSite &&
    !!params.githubRepo &&
    !!params.billingAccountId

  return (
    <div className="space-y-4">
      <LabeledInput
        label="Directory"
        value={params.directory}
        onChange={(v) => updateParam('directory', v)}
        hint="Where the new project is created on disk."
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <LabeledInput label="GCP project" value={params.gcpProject} onChange={(v) => updateParam('gcpProject', v)} />
        <LabeledInput label="Region" value={params.region} onChange={(v) => updateParam('region', v)} />
        <LabeledInput
          label="API service name"
          value={params.apiServiceName}
          onChange={(v) => updateParam('apiServiceName', v)}
        />
        <LabeledInput
          label="Firebase project"
          value={params.firebaseProject}
          onChange={(v) => updateParam('firebaseProject', v)}
        />
        <LabeledInput label="Hosting site" value={params.hostingSite} onChange={(v) => updateParam('hostingSite', v)} />
        <LabeledInput label="GitHub repo" value={params.githubRepo} onChange={(v) => updateParam('githubRepo', v)} />
      </div>

      <label className="block">
        <span className="block text-xs text-gray-400 mb-1">GitHub visibility</span>
        <select
          value={params.githubVisibility}
          onChange={(e) => updateParam('githubVisibility', e.target.value as 'private' | 'public')}
          className={INPUT_CLASS}
        >
          <option value="private">Private</option>
          <option value="public">Public</option>
        </select>
      </label>

      <label className="block">
        <span className="block text-xs text-gray-400 mb-1">Billing account</span>
        {billingQuery.isLoading ? (
          <p className="text-sm text-gray-500">Loading billing accounts…</p>
        ) : billingQuery.data && !billingQuery.data.ok ? (
          <p className="text-sm text-red-400">
            {billingQuery.data.error ?? 'Could not list billing accounts. Is gcloud authed?'}
          </p>
        ) : (
          <select
            value={params.billingAccountId}
            onChange={(e) => updateParam('billingAccountId', e.target.value)}
            className={INPUT_CLASS}
          >
            <option value="">Select billing account…</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({account.id}){account.open ? '' : ' — closed'}
              </option>
            ))}
          </select>
        )}
        <span className="block text-xs text-gray-500 mt-1">Required — the GCP project is linked to it.</span>
      </label>

      <div>
        <span className="block text-xs text-gray-400 mb-1">MongoDB Atlas</span>
        {atlasProjectsQuery.isLoading ? (
          <p className="text-sm text-gray-500">Loading Atlas projects…</p>
        ) : !atlasAvailable ? (
          <p className="text-sm text-gray-400">
            Not configured — the database step is skipped and you&apos;ll paste a MONGO_URI.
            {atlasProjectsQuery.data?.error && (
              <span className="block text-xs text-gray-500 mt-1">{atlasProjectsQuery.data.error}</span>
            )}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="block text-xs text-gray-400 mb-1">Project</span>
                <select
                  value={atlasProjectId}
                  onChange={(e) => {
                    updateParam('atlasProjectId', e.target.value)
                    updateParam('clusterName', '') // the old cluster belongs to the old project
                  }}
                  className={INPUT_CLASS}
                >
                  <option value="">Select project…</option>
                  {atlasProjects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name} ({project.id})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="block text-xs text-gray-400 mb-1">Cluster</span>
                <select
                  value={params.clusterName ?? ''}
                  onChange={(e) => updateParam('clusterName', e.target.value)}
                  disabled={!atlasProjectId || atlasClustersQuery.isLoading}
                  className={INPUT_CLASS}
                >
                  <option value="">
                    {!atlasProjectId
                      ? 'Select a project first…'
                      : atlasClustersQuery.isLoading
                        ? 'Loading clusters…'
                        : 'Select cluster…'}
                  </option>
                  {clusters.map((cluster) => (
                    <option key={cluster.name} value={cluster.name}>
                      {cluster.name}
                    </option>
                  ))}
                </select>
                {atlasClustersQuery.data && !atlasClustersQuery.data.ok && (
                  <span className="block text-xs text-red-400 mt-1">
                    {atlasClustersQuery.data.error ?? 'Could not list clusters. Is atlas authed?'}
                  </span>
                )}
              </label>
            </div>
            {(!atlasProjectId || !params.clusterName) && (
              <span className="block text-xs text-gray-500 mt-1">
                Optional — leave unselected to skip the database step and paste a MONGO_URI later.
              </span>
            )}
          </>
        )}
      </div>

      <IdentitySummary />

      <WizardFooter onBack={() => setStep(0)} onNext={() => setStep(2)} nextLabel="Next" nextDisabled={!canNext} />
    </div>
  )
}

// Read-only confirmation of who the project will be created as — the identities
// were chosen on the CLI-gate step; changing them means going Back.
function IdentitySummary() {
  const { accounts } = useBootstrapWizard()
  const rows = [
    { label: 'Google Cloud', value: accounts.gcloud },
    { label: 'Firebase', value: accounts.firebase },
    { label: 'GitHub', value: accounts.github },
    { label: 'Atlas profile', value: accounts.atlasProfile },
  ].filter((row): row is { label: string; value: string } => !!row.value)
  if (rows.length === 0) return null

  return (
    <div>
      <span className="block text-xs text-gray-400 mb-1">Created as</span>
      {rows.map((row) => (
        <div key={row.label} className="flex items-baseline justify-between gap-3 py-0.5 text-xs">
          <span className="text-gray-500 flex-shrink-0">{row.label}</span>
          <span className="text-gray-300 truncate">{row.value}</span>
        </div>
      ))}
    </div>
  )
}
