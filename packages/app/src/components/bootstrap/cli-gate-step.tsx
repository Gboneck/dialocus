import { useEffect } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { Check, X, RefreshCw, AlertTriangle } from 'lucide-react'
import { provisioningApi } from '../../api.js'
import type { AuthStatus } from '../../api.js'
import { useBootstrapWizard } from './store.js'
import {
  selectedGhAccount,
  withAccountPick,
  withDefaultAccounts,
  type AccountSelections,
} from './account-selection.js'
import { LabeledInput, INPUT_CLASS, WizardFooter } from './field.js'

// The four CLIs the bootstrap run drives. Interactive logins happen in the user's
// terminal — the wizard only reads status and gates. `gcloud`/`firebase`/`gh` are
// required; `atlas` is optional (absent → MONGO_URI is pasted manually later).
// gh also needs the `repo` + `workflow` token scopes: the bootstrap pushes a
// GitHub Actions workflow over the gh OAuth token, which GitHub rejects without
// `workflow` (see T-064/T-065). `gh auth login` grants `repo`; `workflow` is
// added with `gh auth refresh -h github.com -s workflow`.
// `accountKey` names each CLI's identity pick in the wizard store (T-098) —
// when the host has several logins, the row shows a picker.
const CLIS = [
  { key: 'gcloud', label: 'Google Cloud', command: 'gcloud auth login', required: true, accountKey: 'gcloud' },
  { key: 'firebase', label: 'Firebase', command: 'firebase login', required: true, accountKey: 'firebase' },
  { key: 'gh', label: 'GitHub', command: 'gh auth login', required: true, requiredScopes: ['repo', 'workflow'], accountKey: 'github' },
  { key: 'atlas', label: 'MongoDB Atlas', command: 'atlas auth login', required: false, accountKey: 'atlasProfile' },
] as const

type Cli = (typeof CLIS)[number]
type CliState = AuthStatus[keyof AuthStatus]

// The scopes granted to the identity the run will use. gh scopes are per login
// (T-097), so the gate reads the SELECTED account's grants, not the active one's.
function grantedScopes(cli: Cli, status: CliState, auth: AuthStatus, selections: AccountSelections): string[] {
  if (cli.key === 'gh') return selectedGhAccount({ auth, login: selections.github })?.scopes ?? []
  return ('scopes' in status && status.scopes) || []
}

// Required scopes the selected identity is still missing (empty when none are
// required, the CLI isn't authed, or all are present).
function missingScopes(cli: Cli, status: CliState, granted: string[]): string[] {
  const required = 'requiredScopes' in cli ? cli.requiredScopes : undefined
  if (!required || !status.authed) return []
  return required.filter((scope) => !granted.includes(scope))
}

export function CliGateStep() {
  const { name, setName, params, setParams, setStep, accounts, setAccounts } = useBootstrapWizard()

  const authQuery = useQuery({ queryKey: ['provisioning-auth'], queryFn: provisioningApi.auth })
  const auth = authQuery.data

  // Default any un-picked identity once the probe resolves (gcloud → active,
  // firebase follows gcloud, gh → active login, atlas → active profile).
  // withDefaultAccounts keeps valid explicit picks and returns the same
  // reference when nothing changes, so a refetch never clobbers the user.
  useEffect(() => {
    if (!auth) return
    const next = withDefaultAccounts({ selections: accounts, auth })
    if (next !== accounts) setAccounts(next)
  }, [auth, accounts, setAccounts])

  const deriveMutation = useMutation({
    mutationFn: () => provisioningApi.derive(name.trim()),
    onSuccess: (derived) => {
      setParams(derived)
      setStep(1)
    },
  })

  const requiredReady =
    !!auth &&
    CLIS.every((cli) => {
      if (!cli.required) return true
      const status = auth[cli.key]
      return status.authed && missingScopes(cli, status, grantedScopes(cli, status, auth, accounts)).length === 0
    })
  const atlasMissing = !!auth && !auth.atlas.authed
  const canNext = name.trim().length > 0 && requiredReady

  const goNext = () => {
    // Re-deriving only when the name changed preserves any edits made on the
    // review step if the user navigates back and forth.
    if (params && params.name === name.trim()) {
      setStep(1)
      return
    }
    deriveMutation.mutate()
  }

  return (
    <div className="space-y-5">
      <LabeledInput
        label="Project name"
        value={name}
        onChange={setName}
        placeholder="My new project"
        autoFocus
        hint="Used to derive the directory, cloud project ids, and repo name."
      />

      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-medium text-white">CLI logins</h3>
          <button
            onClick={() => authQuery.refetch()}
            disabled={authQuery.isFetching}
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white disabled:opacity-50"
          >
            <RefreshCw size={12} className={authQuery.isFetching ? 'animate-spin' : ''} />
            Re-check
          </button>
        </div>

        {authQuery.isLoading ? (
          <p className="text-sm text-gray-500">Checking CLI logins…</p>
        ) : authQuery.isError ? (
          <p className="text-sm text-red-400">Could not read CLI status. Re-check to retry.</p>
        ) : (
          <div>
            {CLIS.map((cli) => {
              const status = auth![cli.key]
              return (
                <CliRow
                  key={cli.key}
                  cli={cli}
                  status={status}
                  selected={accounts[cli.accountKey]}
                  missing={missingScopes(cli, status, grantedScopes(cli, status, auth!, accounts))}
                  onPick={(value) =>
                    setAccounts(withAccountPick({ selections: accounts, key: cli.accountKey, value, auth: auth! }))
                  }
                />
              )
            })}
          </div>
        )}
      </div>

      {atlasMissing && (
        <p className="flex items-start gap-2 text-xs text-amber-400">
          <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
          <span>
            Atlas isn&apos;t logged in. You can still continue — the database step will be skipped and
            you&apos;ll paste a <span className="font-mono">MONGO_URI</span> yourself.
          </span>
        </p>
      )}

      {deriveMutation.isError && (
        <p className="text-sm text-red-400">{(deriveMutation.error as Error).message}</p>
      )}

      <WizardFooter
        onNext={goNext}
        nextLabel="Next"
        nextDisabled={!canNext}
        nextLoading={deriveMutation.isPending}
      />
    </div>
  )
}

function CliRow({
  cli,
  status,
  selected,
  missing,
  onPick,
}: {
  cli: Cli
  status: CliState
  selected: string | undefined
  missing: string[]
  onPick: (value: string) => void
}) {
  const multipleAccounts = status.authed && status.accounts.length > 1
  // Authed but short a required scope (gh `workflow`/`repo`) is its own state:
  // the login is fine, but the token needs the scope granted. `gh auth refresh`
  // only acts on the ACTIVE login, so when the selected account isn't active
  // the fix is switch-then-refresh.
  const selectedIsActive = selected === undefined || selected === status.account
  const refreshCommand =
    (selectedIsActive ? '' : `gh auth switch --user ${selected} && `) +
    `gh auth refresh -h github.com -s ${missing.join(',')}`

  return (
    <div className="flex items-start justify-between gap-3 py-2.5 border-b border-gray-700/60 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm text-white">{cli.label}</span>
          {!cli.required && <span className="text-[10px] text-gray-500 uppercase">optional</span>}
        </div>
        {!status.authed ? (
          <span className="block text-xs text-gray-500">
            {status.installed ? 'Not logged in' : 'Not installed'} — run{' '}
            <span className="font-mono text-gray-400">{cli.command}</span>
          </span>
        ) : multipleAccounts ? (
          <select
            value={selected ?? status.account ?? ''}
            onChange={(e) => onPick(e.target.value)}
            className={`${INPUT_CLASS} mt-1 max-w-sm`}
            aria-label={`${cli.label} account`}
          >
            {status.accounts.map((account) => (
              <option key={account} value={account}>
                {account}
              </option>
            ))}
          </select>
        ) : (
          // Single identity: the pick IS that identity — show it (atlas reports
          // profiles without an active one, so `selected` may be the only label).
          (selected ?? status.account) && (
            <span className="block text-xs text-gray-500 truncate">{selected ?? status.account}</span>
          )
        )}
        {status.authed && missing.length > 0 && (
          <span className="block text-xs text-amber-400 mt-1">
            missing <span className="font-mono">{missing.join(', ')}</span>{' '}
            {missing.length > 1 ? 'scopes' : 'scope'} — run{' '}
            <span className="font-mono text-amber-300">{refreshCommand}</span>
          </span>
        )}
      </div>
      {!status.authed ? (
        <span className="flex items-center gap-1 text-xs text-gray-500 flex-shrink-0">
          <X size={14} /> No
        </span>
      ) : missing.length > 0 ? (
        <span className="flex items-center gap-1 text-xs text-amber-400 flex-shrink-0">
          <AlertTriangle size={14} /> Scope
        </span>
      ) : (
        <span className="flex items-center gap-1 text-xs text-green-400 flex-shrink-0">
          <Check size={14} /> Authed
        </span>
      )}
    </div>
  )
}
