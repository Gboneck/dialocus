import { useQuery } from '@tanstack/react-query'
import { HealthSchema, type Health } from '@__PROJECT_NAME__/shared'

async function fetchHealth(): Promise<Health> {
  const res = await fetch('/api/health')
  if (!res.ok) throw new Error(`API responded ${res.status}`)
  return HealthSchema.parse(await res.json())
}

export function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth })

  return (
    <main className="flex h-full flex-col items-center justify-center gap-6 px-6 text-gray-100">
      <h1 className="text-3xl font-semibold">__PROJECT_NAME__</h1>
      <p className="text-sm text-gray-400">Canonical stack skeleton — app talking to api.</p>
      <ApiStatus health={health} />
    </main>
  )
}

function ApiStatus({ health }: { health: ReturnType<typeof useQuery<Health>> }) {
  if (health.isPending) {
    return <p className="text-sm text-gray-400">Checking API…</p>
  }
  if (health.isError) {
    return <p className="text-sm text-red-400">API unreachable: {health.error.message}</p>
  }
  return (
    <p className="text-sm text-emerald-400">
      API health: {health.data.ok ? 'ok' : 'not ok'}
    </p>
  )
}
