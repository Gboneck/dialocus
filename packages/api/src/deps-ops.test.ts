import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectPackageManager,
  parseWorkspaceGlobs,
  isCoveredByWorkspace,
  installDeps,
} from './deps-ops.js'
import type { RunArgs, RunResult } from './provisioning/cli.js'

// --- detectPackageManager ---

test('detectPackageManager: pnpm-lock.yaml wins → pnpm', () => {
  assert.equal(detectPackageManager({ lockfiles: ['pnpm-lock.yaml', 'package-lock.json'] }), 'pnpm')
})

test('detectPackageManager: yarn.lock → yarn', () => {
  assert.equal(detectPackageManager({ lockfiles: ['yarn.lock'] }), 'yarn')
})

test('detectPackageManager: package-lock.json → npm', () => {
  assert.equal(detectPackageManager({ lockfiles: ['package-lock.json'] }), 'npm')
})

test('detectPackageManager: no lockfile → npm (the safe default)', () => {
  assert.equal(detectPackageManager({ lockfiles: [] }), 'npm')
})

// --- parseWorkspaceGlobs ---

test('parseWorkspaceGlobs: reads pnpm-workspace.yaml packages list, stripping quotes', () => {
  const yaml = ["packages:", "  - 'packages/*'", '  - "apps/**"', '  - tools/cli', 'catalog:', "  react: ^18"].join('\n')
  assert.deepEqual(parseWorkspaceGlobs({ pnpmWorkspaceYaml: yaml }), ['packages/*', 'apps/**', 'tools/cli'])
})

test('parseWorkspaceGlobs: reads root package.json workspaces array', () => {
  const pkg = JSON.stringify({ workspaces: ['packages/*'] })
  assert.deepEqual(parseWorkspaceGlobs({ rootPackageJson: pkg }), ['packages/*'])
})

test('parseWorkspaceGlobs: reads the { packages: [...] } object form', () => {
  const pkg = JSON.stringify({ workspaces: { packages: ['libs/*'] } })
  assert.deepEqual(parseWorkspaceGlobs({ rootPackageJson: pkg }), ['libs/*'])
})

test('parseWorkspaceGlobs: no workspace config → empty', () => {
  assert.deepEqual(parseWorkspaceGlobs({ rootPackageJson: JSON.stringify({ name: 'x' }) }), [])
})

// --- isCoveredByWorkspace ---

test('isCoveredByWorkspace: a direct child matched by packages/* is covered', () => {
  assert.equal(isCoveredByWorkspace({ relDir: 'packages/api', globs: ['packages/*'] }), true)
})

test('isCoveredByWorkspace: an out-of-workspace dir is not covered', () => {
  // lexome's todo/manager/server is the real case: workspace is packages/* only.
  assert.equal(isCoveredByWorkspace({ relDir: 'todo/manager/server', globs: ['packages/*'] }), false)
})

test('isCoveredByWorkspace: single * does not cross a path separator', () => {
  assert.equal(isCoveredByWorkspace({ relDir: 'packages/api/client', globs: ['packages/*'] }), false)
})

test('isCoveredByWorkspace: ** spans separators', () => {
  assert.equal(isCoveredByWorkspace({ relDir: 'packages/api/client', globs: ['packages/**'] }), true)
})

test('isCoveredByWorkspace: a !-prefixed glob excludes', () => {
  assert.equal(isCoveredByWorkspace({ relDir: 'packages/legacy', globs: ['packages/*', '!packages/legacy'] }), false)
})

test('isCoveredByWorkspace: no globs → nothing is covered (every package is its own install)', () => {
  assert.equal(isCoveredByWorkspace({ relDir: 'server', globs: [] }), false)
})

// --- installDeps aggregation (real fs fixture, injected run) ---

test('installDeps: root ok + out-of-workspace subpackage fail → partial-failure shape, no throw', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deps-ops-'))
  try {
    // A repo with NO workspace config: the nested package.json is uncovered and
    // gets its own install.
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'root' }))
    await mkdir(join(dir, 'server'), { recursive: true })
    await writeFile(join(dir, 'server', 'package.json'), JSON.stringify({ name: 'server' }))

    // Inject a run that succeeds at the root and fails in the subpackage.
    const run = async ({ cwd }: RunArgs): Promise<RunResult> =>
      cwd === dir
        ? { code: 0, stdout: 'ok', stderr: '' }
        : { code: 1, stdout: '', stderr: 'install blew up' }

    const result = await installDeps({ dir, run })

    assert.equal(result.ok, false)
    assert.equal(result.locations.length, 2)
    const root = result.locations.find((l) => l.relDir === '')
    const sub = result.locations.find((l) => l.relDir === 'server')
    assert.equal(root?.ok, true)
    assert.equal(sub?.ok, false)
    assert.equal(sub?.error, 'install blew up')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('installDeps: workspace-covered subpackages are not installed separately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deps-ops-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'root', workspaces: ['packages/*'] }))
    await mkdir(join(dir, 'packages', 'api'), { recursive: true })
    await writeFile(join(dir, 'packages', 'api', 'package.json'), JSON.stringify({ name: 'api' }))

    const installedDirs: string[] = []
    const run = async ({ cwd }: RunArgs): Promise<RunResult> => {
      installedDirs.push(cwd ?? '')
      return { code: 0, stdout: '', stderr: '' }
    }

    const result = await installDeps({ dir, run })

    // Only the root install ran — packages/api is covered by the workspace glob.
    assert.deepEqual(installedDirs, [dir])
    assert.equal(result.ok, true)
    assert.equal(result.locations.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
