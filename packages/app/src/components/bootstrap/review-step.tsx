import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { provisioningApi } from '../../api.js'
import { useBootstrapWizard } from './store.js'
import { LabeledInput, INPUT_CLASS, WizardFooter } from './field.js'

// The editable derived params. Atlas project/cluster are shown read-only (they
// come from global config), and the run is started from the secrets step.
export function ReviewStep() {
  const { params, updateParam, setStep } = useBootstrapWizard()
  const billingQuery = useQuery({
    queryKey: ['billing-accounts'],
    queryFn: provisioningApi.billingAccounts,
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
  const atlasConfigured = !!params.atlasProjectId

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
        {atlasConfigured ? (
          <p className="text-sm text-gray-300">
            <span className="font-mono">{params.atlasProjectId}</span>
            {params.clusterName && (
              <>
                {' · cluster '}
                <span className="font-mono">{params.clusterName}</span>
              </>
            )}
            {params.dbName && (
              <>
                {' · db '}
                <span className="font-mono">{params.dbName}</span>
              </>
            )}
          </p>
        ) : (
          <p className="text-sm text-gray-400">
            Not configured — the database step is skipped and you&apos;ll paste a MONGO_URI.{' '}
            <Link to="/settings" className="text-blue-400 hover:text-blue-300 underline">
              Set Atlas in Global Settings
            </Link>
          </p>
        )}
      </div>

      <WizardFooter onBack={() => setStep(0)} onNext={() => setStep(2)} nextLabel="Next" nextDisabled={!canNext} />
    </div>
  )
}
