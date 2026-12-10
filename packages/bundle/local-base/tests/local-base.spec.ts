/** The local-first host layer composed over dsh-base. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { applyEntryPatches, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { evaluate } from '@deepseek-ai/cordis-plugin-loader'

const bundles = fileURLToPath(new URL('../..', import.meta.url))
const load = (path: string) => parseEntryYaml(readFileSync(resolve(bundles, path), 'utf8')) as PatchOptions[]

interface LocalRoute {
  provider: string
  model: string
  summary?: string
  laya?: boolean
  prechat?: boolean
  served?: string
  probe?: string
}

/** The routes a machine's patch layer would declare on the `local-models` row. */
const routes: LocalRoute[] = [
  { provider: 'a', model: 'a-1', summary: 'a-summary', laya: true },
  { provider: 'b', model: 'b-1', summary: 'b-summary' },
  { provider: 'c', model: 'c-1', laya: true, prechat: true },
]

/** The optional `compaction` block of the `local-models` row. */
interface LocalCompaction { thresholdRatio?: number; targetRatio?: number; minBudgetRatio?: number }

function compose(localRoutes?: LocalRoute[], compaction?: LocalCompaction): EntryOptions[] {
  const warnings: string[] = []
  const user: PatchOptions[] = localRoutes ? [{ id: 'local-models', config: { routes: localRoutes, ...(compaction && { compaction }) } }] : []
  const entries = applyEntryPatches([], [...load('base/cordis.patch.yml'), ...load('local-base/cordis.patch.yml'), ...user], (message) => {
    warnings.push(message)
  })
  expect(warnings).toEqual([])
  return entries.data
}

/**
 * Evaluates a `!!js` value as the loader does, with `env` in place of the process environment and a loader whose
 * tree holds the composed entries (the `local-models` row patched with `localRoutes` when given).
 */
function withEnv(value: unknown, env: Record<string, string>, localRoutes?: LocalRoute[], compaction?: LocalCompaction): unknown {
  const entries = compose(localRoutes, compaction).map(options => ({ options }))
  const ctx = { process: { env }, get: (name: string) => name === 'loader' ? { entries: () => entries.values() } : undefined }
  return evaluate(ctx, (value as { __jsExpr: string }).__jsExpr)
}

const row = (entries: EntryOptions[], id: string) => entries.find(entry => entry.id === id)

describe('dsh-local-base bundle', () => {
  it('mounts the hook bridge off, for a user row to turn on with its hook file, and context-files with no snapshot file', () => {
    expect(row(compose(), 'hooks-claude-code')).toMatchObject({ name: '@deepseek-ai/dsh-hooks-claude-code', disabled: true })
    expect(row(compose(), 'context-files')?.config).toEqual({ files: [], onlyIn: [], snapshot: [] })
    const user: PatchOptions[] = [{ id: 'hooks-claude-code', disabled: false, config: { configPath: '/x/hooks.json' } }]
    const entries = applyEntryPatches([], [...load('base/cordis.patch.yml'), ...load('local-base/cordis.patch.yml'), ...user], () => {}).data
    expect(row(entries, 'hooks-claude-code')).toMatchObject({ disabled: false, config: { configPath: '/x/hooks.json' } })
  })

  it('names no model: routes come from the user layer, listed on a data row that never mounts', () => {
    const entries = compose()
    expect(row(entries, 'llm-pi-ai')?.config).toBeUndefined()
    expect(row(entries, 'local-models')).toMatchObject({ disabled: true, config: { routes: [] } })
    expect(readFileSync(resolve(bundles, 'local-base/cordis.patch.yml'), 'utf8')).not.toMatch(/qwen|deepseek-v4|inkling/u)
  })

  it('summarizes each local route through its twin, other routes on their own model, without size-based pruning', () => {
    const config = row(compose(), 'compaction-basic')?.config as { summarizationProvider?: string; modelPolicies: unknown }
    expect(config.summarizationProvider).toBeUndefined()
    expect(row(compose(), 'tool-result-pruner')?.disabled).toBe(true)
    expect(withEnv(config.modelPolicies, {})).toEqual([])
    expect(withEnv(config.modelPolicies, {}, routes)).toEqual([
      { provider: 'a', model: 'a-1', summarizationProvider: 'a-summary', summarizationModel: 'a-1' },
      { provider: 'b', model: 'b-1', summarizationProvider: 'b-summary', summarizationModel: 'b-1' },
    ])
  })

  it('runs the Laya pass only for a selected mode and sends managed passes of the marked routes to the model server', () => {
    const laya = row(compose(), 'laya-pruner')!
    expect(laya.disabled).toBeUndefined()
    const mode = (laya.config as { mode: unknown }).mode
    expect(withEnv(mode, {})).toBe('projection')
    expect(withEnv(mode, { DSH_LAYA: 'off' })).toBe('projection')
    expect(withEnv(mode, { DSH_LAYA: 'resident' })).toBe('pass')
    expect(withEnv(mode, { DSH_LAYA: 'managed' })).toBe('pass')
    const config = laya.config as { url: unknown; modelEndpoints: unknown }
    expect(withEnv(config.url, {})).toBe('http://127.0.0.1:8766')
    expect(withEnv(config.modelEndpoints, { DSH_LAYA: 'resident' }, routes)).toEqual([])
    expect(withEnv(config.modelEndpoints, { DSH_LAYA: 'managed' })).toEqual([])
    expect(withEnv(config.modelEndpoints, { DSH_LAYA: 'managed', DSH_LOCAL_LLM_URL: 'http://gpu.example:8080/v1' }, routes)).toEqual([
      { provider: 'a', model: 'a-1', url: 'http://gpu.example:8080/v1/laya/compact' },
      { provider: 'c', model: 'c-1', url: 'http://gpu.example:8080/v1/laya/compact' },
    ])
  })

  it('starts the Laya pass and the summary at the threshold of the local-models row, with its Laya budget', () => {
    const basic = row(compose(), 'compaction-basic')!.config as { thresholdRatio: unknown }
    const laya = row(compose(), 'laya-pruner')!.config as { thresholdRatio: unknown; targetRatio: unknown; minBudgetRatio: unknown }
    const ratios = (compaction?: LocalCompaction) => [basic.thresholdRatio, laya.thresholdRatio, laya.targetRatio, laya.minBudgetRatio]
      .map(value => withEnv(value, {}, routes, compaction))
    expect(ratios()).toEqual([0.8, 0.8, 0.25, 0.25])
    expect(ratios({ thresholdRatio: 0.85, targetRatio: 0.35, minBudgetRatio: 0.35 })).toEqual([0.85, 0.85, 0.35, 0.35])
    expect(ratios({ minBudgetRatio: 0.3 })).toEqual([0.8, 0.8, 0.25, 0.3])
  })

  it('inserts prepared conversations, Laya, and both search providers from its own dependencies, with Exa searching by default', () => {
    const entries = compose()
    const manifest = JSON.parse(readFileSync(resolve(bundles, 'local-base/package.json'), 'utf8')) as { dependencies: Record<string, string> }
    expect(row(entries, 'auto-review')).toBeUndefined()
    for (const id of ['prechat', 'laya-pruner', 'web-search-exa', 'web-search-tavily']) {
      expect(manifest.dependencies).toHaveProperty(row(entries, id)!.name)
    }
    const prechat = (row(entries, 'prechat')?.config as { routes: unknown }).routes
    expect(withEnv(prechat, {})).toEqual([])
    expect(withEnv(prechat, {}, routes)).toEqual([{ provider: 'c', model: 'c-1' }])
    expect(row(entries, 'web')?.config).toEqual({ searchProvider: 'exa', fetchProvider: 'http' })
  })

  it('checks every local route against the model server, with its personal served name and probe path', () => {
    const entries = compose()
    const manifest = JSON.parse(readFileSync(resolve(bundles, 'local-base/package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const readiness = row(entries, 'model-readiness')!
    expect(manifest.dependencies).toHaveProperty(readiness.name)
    const config = readiness.config as { endpoint: unknown; apiKey: unknown; routes: unknown }
    expect(withEnv(config.endpoint, {})).toBe('http://127.0.0.1:8080/v1')
    expect(withEnv(config.endpoint, { DSH_LOCAL_LLM_URL: 'http://gpu.example:8080/v1' })).toBe('http://gpu.example:8080/v1')
    expect(withEnv(config.apiKey, {})).toBeUndefined()
    expect(withEnv(config.apiKey, { DSH_LOCAL_LLM_API_KEY: 'k' })).toBe('k')
    expect(withEnv(config.routes, {})).toEqual([])
    expect(withEnv(config.routes, {}, [...routes, { provider: 'd', model: 'd-1', served: 'D-Folder', probe: 'model' }])).toEqual([
      { provider: 'a', model: 'a-1' },
      { provider: 'b', model: 'b-1' },
      { provider: 'c', model: 'c-1' },
      { provider: 'd', model: 'd-1', served: 'D-Folder', probe: 'model' },
    ])
  })
})
