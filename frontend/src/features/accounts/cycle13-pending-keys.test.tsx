// Characterization tests (Cycle 13 batch C, test-first): usePendingKeys
// load/reveal/complete/ack workflows, recovery prepare/settle ordering,
// and query-apply paths. Unknown outcomes are queried, never resubmitted:
// ack/complete prepare a recovery record before the mutating call.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { usePendingKeys } from './use-pending-keys'

const delivery = (over: Record<string, unknown> = {}) => ({
  id: '1', source_id: 's1', address_id: 'a1', address: 'x@icloud.com',
  delivery_key: 'dk1', generation: '2', current: true, deleted: false,
  lifecycle: 'confirmed', bundle_available: false, enabled: true, ...over,
})
function setup(over: Record<string, unknown> = {}) {
  const order: string[] = []
  const credentials = {
    pending: vi.fn(async () => ({ result: { items: [delivery()], next_after_id: null } })),
    revealPending: vi.fn(async () => ({ result: { delivery: delivery(), secret: { api_key: 'key-1' }, revoked: false, links: null } })),
    revealPendingBundle: vi.fn(async () => ({ result: { delivery: delivery(), bundle: { api: { key: 'key-1' } }, links: null } })),
    completePending: vi.fn(async () => { order.push('complete'); return { result: delivery({ bundle_available: true }) } }),
    acknowledge: vi.fn(async () => { order.push('ack') }),
  }
  const deps = {
    accountId: 's1', credentials,
    run: vi.fn(async (_name: string, operation: () => Promise<void>) => { await operation(); return true }),
    prepareSaved: vi.fn((input: unknown) => { order.push('prepare'); return input }),
    settleSaved: vi.fn(() => { order.push('settle') }),
    alive: () => true,
    secretSignal: () => new AbortController().signal,
    onAcknowledged: vi.fn(async () => { order.push('acknowledged') }),
    ...over,
  }
  return { deps, credentials, order, hook: renderHook(() => usePendingKeys(deps as never)) }
}

describe('usePendingKeys', () => {
  it('load opens and maps deliveries, more from next_after_id', async () => {
    const { hook, deps } = setup()
    await act(async () => { await hook.result.current.load() })
    expect(hook.result.current.open).toBe(true)
    expect(hook.result.current.keys).toHaveLength(1)
    expect(hook.result.current.more).toBe(false)
    expect(deps.run).toHaveBeenCalledWith('keys-load', expect.any(Function), expect.any(Function), true)
  })
  it('reveal (key only) merges apiKey/revoked/links into the entry', async () => {
    const { hook } = setup()
    await act(async () => { await hook.result.current.load() })
    await act(async () => { await hook.result.current.reveal() })
    expect(hook.result.current.keys?.[0].apiKey).toBe('key-1')
    expect(hook.result.current.keys?.[0].revoked).toBe(false)
  })
  it('complete prepares recovery before the call and settles after', async () => {
    const { hook, order, deps } = setup()
    await act(async () => { await hook.result.current.load() })
    await act(async () => { await hook.result.current.complete() })
    expect(order).toEqual(['prepare', 'complete', 'settle'])
    expect(deps.prepareSaved).toHaveBeenCalledWith({ kind: 'complete', source_id: 's1', delivery_key: 'dk1', generation: '2' })
    expect(hook.result.current.keys?.[0].delivery.bundle_available).toBe(true)
  })
  it('ack is blocked until saved and every key is revealed', async () => {
    const { hook, credentials, order } = setup()
    await act(async () => { await hook.result.current.load() })
    await act(async () => { await hook.result.current.ack() })
    expect(credentials.acknowledge).not.toHaveBeenCalled()
    await act(async () => { await hook.result.current.reveal() })
    act(() => hook.result.current.setSaved(true))
    await act(async () => { await hook.result.current.ack() })
    expect(order).toEqual(['prepare', 'ack', 'settle', 'acknowledged'])
    expect(hook.result.current.keys).toEqual([])
    expect(hook.result.current.saved).toBe(false)
  })
  it('applyQueryAck unacknowledged keeps keys and warns not to resubmit', async () => {
    const { hook, deps } = setup()
    await act(async () => { await hook.result.current.load() })
    act(() => hook.result.current.applyQueryAck({} as never, false))
    expect(hook.result.current.keys).toHaveLength(1)
    expect(String((hook.result.current.error as Error).message)).toContain('不要重新提交')
    expect(deps.settleSaved).not.toHaveBeenCalled()
    act(() => hook.result.current.applyQueryAck({} as never, true))
    expect(hook.result.current.keys).toEqual([])
    expect(deps.settleSaved).toHaveBeenCalledTimes(1)
  })
  it('applyQueryComplete replaces by delivery_key or appends, reopening', async () => {
    const { hook } = setup()
    await act(async () => { await hook.result.current.load() })
    const item = { delivery: delivery({ delivery_key: 'dk2', id: '2' }), apiKey: 'k2' }
    act(() => hook.result.current.applyQueryComplete({} as never, item as never))
    expect(hook.result.current.keys).toHaveLength(2)
    expect(hook.result.current.open).toBe(true)
    act(() => hook.result.current.applyQueryComplete({} as never, { delivery: delivery(), apiKey: 'k1' } as never))
    expect(hook.result.current.keys).toHaveLength(2)
    expect(hook.result.current.keys?.[0].apiKey).toBe('k1')
  })
  it('handleOpenChange is inert while busy and clears on close; reset clears all', async () => {
    const { hook } = setup()
    await act(async () => { await hook.result.current.load() })
    act(() => hook.result.current.handleOpenChange(false, 'busy'))
    expect(hook.result.current.open).toBe(true)
    act(() => hook.result.current.handleOpenChange(false, ''))
    expect(hook.result.current.open).toBe(false)
    expect(hook.result.current.keys).toBeNull()
    await act(async () => { await hook.result.current.load() })
    act(() => hook.result.current.reset())
    expect(hook.result.current.open).toBe(false)
    expect(hook.result.current.keys).toBeNull()
  })
})
