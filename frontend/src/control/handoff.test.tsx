// Characterization tests for the client-state / entry handoff pair.
// Lock current behaviour before Cycle 2 breaks the import cycle between
// client-state-handoff.ts and entry-handoff.ts (extract shared
// primitives into client-state-core.ts). Every assertion below was
// checked against the implementation as it stands; nothing here
// prescribes new behaviour.
//
// Vitest file (extension .test.tsx): vitest `include` is
// `src/**/*.test.tsx`, so a `.test.ts` file would be invisible to the
// gates. No JSX is used.
import { describe, it, expect, afterEach } from 'vitest'
import {
  ClientStateError,
  clientStateControlBase,
  safeBrowserStorage,
  compositionStorageKey,
  legacyCompositionStorageKey,
  decodeCompositionRecord,
  CompositionHandoff,
} from './client-state-handoff.ts'
import type { ClientStateStorage, CompositionRecovery } from './client-state-handoff.ts'
import {
  configureEntryHandoff,
  previousControlBase,
  handoffEntryReference,
  mergeReferenceLists,
} from './entry-handoff.ts'

const BASE = '/admin/api/control/v1'
const OLD_BASE = '/old/api/control/v1'
const ADDRESS = '7'
const UUID = '11111111-2222-3333-4444-555555555555'

class MapStorage implements ClientStateStorage {
  private readonly map = new Map<string, string>()
  getItem(key: string): string | null { return this.map.get(key) ?? null }
  setItem(key: string, value: string): void { this.map.set(key, value) }
  removeItem(key: string): void { this.map.delete(key) }
  has(key: string): boolean { return this.map.has(key) }
}

afterEach(() => {
  // Entry-handoff config is module-global; never leak it between tests.
  configureEntryHandoff(BASE)
})

function codeOf(error: unknown): string {
  return (error as ClientStateError).code
}

describe('ClientStateError + clientStateControlBase', () => {
  it('error carries name, code and the fixed message', () => {
    const error = new ClientStateError('storage_scope_invalid')
    expect(error.name).toBe('ClientStateError')
    expect(error.code).toBe('storage_scope_invalid')
    expect(error.message).toMatch(/Browser storage could not safely preserve/)
    expect(error instanceof Error).toBe(true)
  })

  it('accepts a well-formed control base', () => {
    expect(clientStateControlBase(BASE)).toBe(BASE)
    expect(clientStateControlBase('/api/control/v1')).toBe('/api/control/v1')
  })

  it('rejects malformed control bases with storage_scope_invalid', () => {
    for (const bad of [
      'admin/api/control/v1', // no leading slash
      '/admin/api/control/v2', // wrong suffix
      '/admin/../api/control/v1', // dot-dot segment
      '/admin/./api/control/v1', // dot segment
      '/admin//api/control/v1', // double slash
      '/admin/api/control/v1?x=1', // query
      '/admin/api/control/v1#frag', // fragment
      '',
    ]) {
      expect(() => clientStateControlBase(bad)).toThrow(ClientStateError)
      try { clientStateControlBase(bad) } catch (error) { expect(codeOf(error)).toBe('storage_scope_invalid') }
    }
  })
})

describe('safeBrowserStorage', () => {
  it('throws storage_unavailable when acquisition itself throws', () => {
    const storage = safeBrowserStorage(() => { throw new Error('no window.localStorage') })
    expect(() => storage.getItem('k')).toThrow(ClientStateError)
    expect(() => storage.setItem('k', 'v')).toThrow(ClientStateError)
    expect(() => storage.removeItem('k')).toThrow(ClientStateError)
    try { storage.getItem('k') } catch (error) { expect(codeOf(error)).toBe('storage_unavailable') }
  })

  it('delegates to the supplied storage once acquired', () => {
    const backing = new MapStorage()
    const storage = safeBrowserStorage(() => backing)
    storage.setItem('k', 'v')
    expect(storage.getItem('k')).toBe('v')
    expect(backing.getItem('k')).toBe('v')
    storage.removeItem('k')
    expect(storage.getItem('k')).toBeNull()
  })
})

describe('storage keys + decodeCompositionRecord', () => {
  it('derives the exact v1 and legacy keys', () => {
    expect(compositionStorageKey(BASE, ADDRESS)).toBe(
      'iCloudSpace:composition:1:%2Fadmin%2Fapi%2Fcontrol%2Fv1:7',
    )
    expect(legacyCompositionStorageKey(ADDRESS)).toBe('icloudspace-mail-send:7')
  })

  it('round-trips a valid record frozen', () => {
    const record = decodeCompositionRecord(
      { version: 1, address_id: '7', context_key: 'ctx-1', submission_key: 'op-1' }, ADDRESS,
    )
    expect(record).toEqual({ version: 1, address_id: '7', context_key: 'ctx-1', submission_key: 'op-1' })
    expect(Object.isFrozen(record)).toBe(true)
  })

  it('rejects wrong version, wrong address, extra keys and bad keys', () => {
    for (const bad of [
      { version: 2, address_id: '7' },
      { version: 1, address_id: '8' },
      { version: 1, address_id: '7', extra: 'x' },
      { version: 1, address_id: '7', context_key: 'a\u0000b' },
      'not-an-object',
      null,
    ]) {
      expect(() => decodeCompositionRecord(bad, ADDRESS)).toThrow(ClientStateError)
      try { decodeCompositionRecord(bad, ADDRESS) } catch (error) { expect(codeOf(error)).toBe('composition_record_invalid') }
    }
  })
})

describe('configureEntryHandoff / previousControlBase', () => {
  it('is unconfigured by default', () => {
    expect(previousControlBase(BASE)).toBeUndefined()
  })

  it('returns the previous base only for the configured current base', () => {
    configureEntryHandoff(BASE, OLD_BASE)
    expect(previousControlBase(BASE)).toBe(OLD_BASE)
    expect(previousControlBase(OLD_BASE)).toBeUndefined()
    expect(previousControlBase('/other/api/control/v1')).toBeUndefined()
  })

  it('clears the config when current equals previous', () => {
    configureEntryHandoff(BASE, BASE)
    expect(previousControlBase(BASE)).toBeUndefined()
  })

  it('validates the previous base when one is given; a lone invalid current base is a characterized gap', () => {
    // configureEntryHandoff(current) with no previous never calls
    // clientStateControlBase on current — it just clears the config.
    // That is current behaviour, locked in here, not a fix.
    expect(() => configureEntryHandoff('bad-base')).not.toThrow()
    expect(previousControlBase('bad-base')).toBeUndefined()
    expect(() => configureEntryHandoff(BASE, 'bad-base')).toThrow(ClientStateError)
    try { configureEntryHandoff(BASE, 'bad-base') } catch (error) { expect(codeOf(error)).toBe('storage_scope_invalid') }
  })
})

describe('handoffEntryReference', () => {
  it('moves a value source -> target and removes the source', () => {
    const storage = new MapStorage()
    storage.setItem('old', 'v1')
    handoffEntryReference(storage, 'old', 'new')
    expect(storage.getItem('new')).toBe('v1')
    expect(storage.getItem('old')).toBeNull()
  })

  it('is a no-op when the source is absent', () => {
    const storage = new MapStorage()
    handoffEntryReference(storage, 'old', 'new')
    expect(storage.getItem('new')).toBeNull()
  })

  it('leaves both sides untouched on conflict without a merge fn', () => {
    const storage = new MapStorage()
    storage.setItem('old', 'v1')
    storage.setItem('new', 'v2')
    expect(() => handoffEntryReference(storage, 'old', 'new')).toThrow(ClientStateError)
    try { handoffEntryReference(storage, 'old', 'new') } catch (error) { expect(codeOf(error)).toBe('entry_handoff_conflict') }
    expect(storage.getItem('old')).toBe('v1')
    expect(storage.getItem('new')).toBe('v2')
  })

  it('applies transform and merge, and tolerates an identical target', () => {
    const storage = new MapStorage()
    storage.setItem('old', 'v1')
    handoffEntryReference(storage, 'old', 'new', raw => raw.toUpperCase())
    expect(storage.getItem('new')).toBe('V1')
    expect(storage.getItem('old')).toBeNull()

    storage.setItem('old', '[{"key":"y"}]')
    storage.setItem('new', '[{"key":"x"}]')
    handoffEntryReference(storage, 'old', 'new', raw => raw, mergeReferenceLists)
    expect(storage.getItem('new')).toBe('[{"key":"x"},{"key":"y"}]')
    expect(storage.getItem('old')).toBeNull()

    storage.setItem('old', 'same')
    storage.setItem('new', 'same')
    handoffEntryReference(storage, 'old', 'new')
    expect(storage.getItem('new')).toBe('same')
    expect(storage.getItem('old')).toBeNull()
  })
})

describe('mergeReferenceLists', () => {
  it('merges arrays, dedups identical rows, and keeps order', () => {
    expect(mergeReferenceLists('[{"key":"a","v":1}]', '[{"key":"b","v":2}]'))
      .toBe('[{"key":"a","v":1},{"key":"b","v":2}]')
    expect(mergeReferenceLists('[{"key":"a","v":1}]', '[{"key":"a","v":1}]'))
      .toBe('[{"key":"a","v":1}]')
  })

  it('throws on a conflicting row for the same key', () => {
    expect(() => mergeReferenceLists('[{"key":"a","v":1}]', '[{"key":"a","v":9}]'))
      .toThrow(ClientStateError)
    try { mergeReferenceLists('[{"key":"a","v":1}]', '[{"key":"a","v":9}]') } catch (error) { expect(codeOf(error)).toBe('entry_handoff_conflict') }
  })

  it('merges a named field only when both records are version 1', () => {
    const left = '{"version":1,"operations":[{"key":"a"}]}'
    const right = '{"version":1,"operations":[{"key":"b"}]}'
    expect(mergeReferenceLists(left, right, 'operations'))
      .toBe('{"version":1,"operations":[{"key":"a"},{"key":"b"}]}')
    expect(() => mergeReferenceLists(
      '{"version":2,"operations":[]}', right, 'operations',
    )).toThrow(ClientStateError)
  })
})

describe('CompositionHandoff.recover', () => {
  it('empty storage recovers to a null record, unblocked, no error', () => {
    const storage = new MapStorage()
    const result = new CompositionHandoff(storage, BASE, ADDRESS).recover()
    expect(result.record).toBeNull()
    expect(result.blocked).toBe(false)
    expect(result.error).toBeNull()
    expect(result.preserved).toEqual([])
    expect(result.queryKeys).toEqual([])
    expect(result.contextKeys).toEqual([])
  })

  it('a legacy UUID pointer alone is committed to the v1 key and the legacy key is removed', () => {
    const storage = new MapStorage()
    storage.setItem(legacyCompositionStorageKey(ADDRESS), UUID)
    const handoff = new CompositionHandoff(storage, BASE, ADDRESS)
    const seen: { value: CompositionRecovery | null } = { value: null }
    const result = handoff.recover(state => { seen.value = state })
    // The readable callback fires while still blocked, before the commit —
    // but the record is already synthesized from the legacy pointer, so the
    // caller can query the original before any mutation happens.
    expect(seen.value?.blocked).toBe(true)
    expect(seen.value?.record).toEqual({ version: 1, address_id: ADDRESS, submission_key: UUID })
    expect(result.record).toEqual({ version: 1, address_id: ADDRESS, submission_key: UUID })
    expect(result.blocked).toBe(false)
    expect(result.error).toBeNull()
    expect(result.queryKeys).toEqual([UUID])
    expect(storage.getItem(legacyCompositionStorageKey(ADDRESS))).toBeNull()
    expect(storage.getItem(compositionStorageKey(BASE, ADDRESS))).toBe(
      JSON.stringify({ version: 1, address_id: ADDRESS, submission_key: UUID }),
    )
  })

  it('a current v1 record is decoded with its query and context keys', () => {
    const storage = new MapStorage()
    const raw = JSON.stringify({ version: 1, address_id: ADDRESS, submission_key: 'op-9', context_key: 'ctx-9' })
    storage.setItem(compositionStorageKey(BASE, ADDRESS), raw)
    const result = new CompositionHandoff(storage, BASE, ADDRESS).recover()
    expect(result.record).toEqual({ version: 1, address_id: ADDRESS, submission_key: 'op-9', context_key: 'ctx-9' })
    expect(result.queryKeys).toEqual(['op-9'])
    expect(result.contextKeys).toEqual(['ctx-9'])
    expect(result.blocked).toBe(false)
    expect(result.error).toBeNull()
    expect(result.preserved).toEqual([{ key: compositionStorageKey(BASE, ADDRESS), value: raw }])
  })

  it('migrates a record from the configured previous scope', () => {
    configureEntryHandoff(BASE, OLD_BASE)
    const storage = new MapStorage()
    const raw = JSON.stringify({ version: 1, address_id: ADDRESS, submission_key: 'op-7', context_key: 'ctx-7' })
    const previousKey = compositionStorageKey(OLD_BASE, ADDRESS)
    storage.setItem(previousKey, raw)
    const result = new CompositionHandoff(storage, BASE, ADDRESS).recover()
    expect(result.record?.submission_key).toBe('op-7')
    expect(result.queryKeys).toEqual(['op-7'])
    expect(result.contextKeys).toEqual(['ctx-7'])
    expect(result.blocked).toBe(false)
    expect(storage.getItem(previousKey)).toBeNull()
    expect(storage.getItem(compositionStorageKey(BASE, ADDRESS))).toBe(raw)
  })

  it('a legacy UUID conflicting with the record submission key blocks recovery', () => {
    const storage = new MapStorage()
    storage.setItem(legacyCompositionStorageKey(ADDRESS), UUID)
    storage.setItem(
      compositionStorageKey(BASE, ADDRESS),
      JSON.stringify({ version: 1, address_id: ADDRESS, submission_key: 'op-9' }),
    )
    const result = new CompositionHandoff(storage, BASE, ADDRESS).recover()
    expect(result.blocked).toBe(true)
    expect(result.error?.code).toBe('composition_handoff_conflict')
    expect(result.record?.submission_key).toBe('op-9')
    // The conflicting legacy pointer is NOT removed.
    expect(storage.getItem(legacyCompositionStorageKey(ADDRESS))).toBe(UUID)
  })

  it('an invalid current record blocks recovery with the record error', () => {
    const storage = new MapStorage()
    storage.setItem(
      compositionStorageKey(BASE, ADDRESS),
      JSON.stringify({ version: 2, address_id: ADDRESS }),
    )
    const result = new CompositionHandoff(storage, BASE, ADDRESS).recover()
    expect(result.blocked).toBe(true)
    expect(result.error?.code).toBe('composition_record_invalid')
    expect(result.record).toBeNull()
  })
})

describe('CompositionHandoff.commit', () => {
  it('writes a record after an empty recover and re-reads it', () => {
    const storage = new MapStorage()
    const handoff = new CompositionHandoff(storage, BASE, ADDRESS)
    handoff.recover()
    handoff.commit({ version: 1, address_id: ADDRESS, submission_key: 'op-1' })
    expect(storage.getItem(compositionStorageKey(BASE, ADDRESS))).toBe(
      JSON.stringify({ version: 1, address_id: ADDRESS, submission_key: 'op-1' }),
    )
    // A second commit of the same record is a no-op write, not an error.
    handoff.commit({ version: 1, address_id: ADDRESS, submission_key: 'op-1' })
  })

  it('refuses to commit after a failed recover and rejects a wrong-address record', () => {
    const storage = new MapStorage()
    storage.setItem(
      compositionStorageKey(BASE, ADDRESS),
      JSON.stringify({ version: 2, address_id: ADDRESS }),
    )
    const handoff = new CompositionHandoff(storage, BASE, ADDRESS)
    handoff.recover()
    expect(() => handoff.commit({ version: 1, address_id: ADDRESS, submission_key: 'op-1' }))
      .toThrow(ClientStateError)
    try { handoff.commit({ version: 1, address_id: ADDRESS, submission_key: 'op-1' }) } catch (error) { expect(codeOf(error)).toBe('composition_recovery_blocked') }

    const fresh = new CompositionHandoff(new MapStorage(), BASE, ADDRESS)
    fresh.recover()
    expect(() => fresh.commit({ version: 1, address_id: '8', submission_key: 'op-1' }))
      .toThrow(ClientStateError)
  })
})
