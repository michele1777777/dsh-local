/** The status word and the persistent warning that follow the local model server's readiness. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readinessWarning } from '../src/readiness.ts'
import { activity } from '../src/metrics.ts'
import { composerNotes, statusRow } from '../src/screen.ts'
import { textOfRow } from '../src/rich-text.ts'
import { fixture } from './fixtures.mjs'

const readiness = (state, extra = {}) => ({
  provider: 'qwen-flash', model: 'qwen3.8-next-flash', expected: 'qwen3.8-next-flash', endpoint: 'http://127.0.0.1:8080/v1', state, ...extra,
})

test('the warning names the route the server serves instead, or the served line to add', () => {
  assert.equal(readinessWarning(readiness({ kind: 'mismatch', served: ['deepseek-abyss'] }, { servedRoute: 'abyss' })),
    '⚠ The server at 127.0.0.1:8080 serves `deepseek-abyss` (route `abyss`), not `qwen3.8-next-flash`. Pick it with /model or load qwen-flash.')
  assert.equal(readinessWarning(readiness({ kind: 'mismatch', served: ['Qwen-Folder'] })),
    '⚠ The server at 127.0.0.1:8080 serves `Qwen-Folder`, not `qwen3.8-next-flash`. If it is the same model, add `served: Qwen-Folder` to the `qwen-flash` route in ~/.dsh/cordis.patch.yml, then restart dsh.')
  assert.equal(readinessWarning(readiness({ kind: 'mismatch', served: [] })),
    '⚠ The server at 127.0.0.1:8080 serves `no model id`, not `qwen3.8-next-flash`. If it is the same model, add `served: <id>` to the `qwen-flash` route in ~/.dsh/cordis.patch.yml, then restart dsh.')
  assert.equal(readinessWarning(readiness({ kind: 'unreachable' })), '⚠ The server at 127.0.0.1:8080 does not answer (stopped or still starting).')
  assert.equal(readinessWarning(readiness({ kind: 'refused', status: 401 })), '⚠ The server at 127.0.0.1:8080 refused the model check (HTTP 401).')
  for (const state of [{ kind: 'ready' }, { kind: 'loading' }]) assert.equal(readinessWarning(readiness(state)), undefined)
  assert.equal(readinessWarning(undefined), undefined)
})

test('an idle session reads Loading model… until the server serves its model', () => {
  for (const state of [{ kind: 'loading' }, { kind: 'mismatch', served: ['x'] }, { kind: 'unreachable' }, { kind: 'refused', status: 500 }]) {
    assert.equal(activity(fixture({ modelReadiness: readiness(state) })), 'Loading model…')
  }
  assert.equal(activity(fixture({ modelReadiness: readiness({ kind: 'ready' }) })), 'Ready')
  assert.match(textOfRow(statusRow(fixture({ modelReadiness: readiness({ kind: 'loading' }) }), 99, 0, 0)), /^● Loading model…/u)
})

test('remote session keeps Ready', () => {
  const state = fixture({ modelReadiness: undefined })
  assert.equal(activity(state), 'Ready')
  assert.equal(composerNotes(state, 120).map(textOfRow).some(line => line.includes('⚠')), false)
})

test('the warning stays above the composer until the session is ready', () => {
  const waiting = fixture({ modelReadiness: readiness({ kind: 'mismatch', served: ['deepseek-abyss'] }, { servedRoute: 'abyss' }) })
  const lines = composerNotes(waiting, 200).map(textOfRow)
  assert.ok(lines.some(line => line.includes('⚠ The server at 127.0.0.1:8080 serves `deepseek-abyss`')), lines.join('\n'))
  const ready = fixture({ modelReadiness: readiness({ kind: 'ready' }) })
  assert.equal(composerNotes(ready, 200).map(textOfRow).some(line => line.includes('⚠')), false)
})
