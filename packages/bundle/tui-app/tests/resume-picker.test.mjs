import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickerLayout } from '../src/screen.ts'
import { textOfRow } from '../src/rich-text.ts'

const rows = [{ id: 'session-1', label: 'First', detail: 'today' }]
const empty = { text: '', cursor: 0 }
const footer = picker => pickerLayout(picker, rows, empty, 0, 80, 20).map(textOfRow).join('\n')

test('the startup session picker of `dsh resume` says Esc quits, a picker opened from a chat says Esc closes', () => {
  assert.match(footer({ kind: 'sessions', title: 'Resume · this directory', rows, quitOnClose: true }), /Enter choose · Esc quit/u)
  assert.match(footer({ kind: 'sessions', title: 'Resume · this directory', rows }), /Enter choose · Esc close/u)
})
