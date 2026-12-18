import { describe, expect, it, vi } from 'vitest'

import { useBootstrapStore } from './bootstrapStore'

vi.mock(import('@comfyorg/telemetry/reportError'), () => ({
  reportError: vi.fn()
}))

describe('bootstrapStore startupFailure', () => {
  it('records startup failure once per cause without crashing', () => {
    const store = useBootstrapStore()
    expect(store.startupFailure).toBeUndefined()
    const cause = new Error('boom')
    store.recordStartupFailure(cause)
    expect(store.startupFailure).toEqual({ cause })
    store.recordStartupFailure(cause)
    expect(store.startupFailure).toEqual({ cause })
  })
})
