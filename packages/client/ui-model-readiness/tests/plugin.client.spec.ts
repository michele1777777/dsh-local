import { describe, expect, it } from 'vitest'
import { inject } from '../src/client/index.ts'

describe('ui-model-readiness plugin', () => {
  it('injects the readiness remote it reads, so the dock entry can call it', () => {
    expect(inject).toEqual(expect.arrayContaining(['slots', 'locale', 'remote', 'remote.modelReadiness']))
  })
})
