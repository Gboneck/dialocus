import { useQuery } from '@tanstack/react-query'
import { provisioningApi } from '../../api.js'
import { useBootstrapWizard } from './store.js'
import { LabeledInput, INPUT_CLASS, WizardFooter } from './field.js'

// The editable derived params. Atlas project + cluster are chosen here from
// dependent dropdowns (populated live from the `atlas` CLI); the run is started
// from the secrets step.
export function ReviewStep() {
  const { params, updateParam, setStep } = useBootstrapWizard()
  const billingQuery = useQuery({
    queryKey: ['billing-accounts'],
    queryFn: provisioningApi.billingAccounts,
  })
  const atlasProjectsQuery = useQuery({
    queryKey: ['atlas-projects'],
    queryFn: provisioningApi.atlasProjects,
  })
  // Dependent on the chosen project — disabled until one is selected. Clusters of
  // the old project are irrelevant once it changes, so the cluster is cleared there.
  const atlasProjectId = params?.atlasProjectId ?? ''
  const atlasClustersQuery = useQuery({
    queryKey: ['atlas-clusters', atlasProjectId],
    queryFn: () => provisioningApi.atlasClusters(atlasProjectId),
    enabled: !!atlasProjectId,
  })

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

      <WizardFooter onBack={() => setStep(0)} onNext={() => setStep(2)} nextLabel="Next" nextDisabled={!canNext} />
    </div>
  )
}
