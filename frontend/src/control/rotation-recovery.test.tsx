// Characterization tests for rotation-recovery.ts (Cycle 9, test-first).
import { describe, expect, it } from 'vitest'
import {
  forgetPendingRotation, inspectPendingRotations, parsePendingRotation,
  persistPendingRotation,
} from './rotation-recovery.ts'
import type { PendingRotation } from './rotation-recovery.ts'

const PREFIX = 'icloudspace:rotation:v1:/admin:'
const OLD_PREFIX = 'icloudspace:rotation:v1:/old:'
const scope = { digest: 'a'.repeat(64), address_count: '3', eligible_count: '2' }
const item = (operation_key: string): PendingRotation => ({ version: 1, operation_key, scope })

class MapStorage {
  readonly map = new Map<string, string>()
  get length(): number { return this.map.size }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null }
  getItem(key: string): string | null { return this.map.get(key) ?? null }
  setItem(key: string, value: string): void { this.map.set(key, value) }
  removeItem(key: string): void { this.map.delete(key) }
}

describe('parsePendingRotation', () => {
  it('parses a valid reference and drops unknown fields', () => {
    expect(parsePendingRotation(JSON.stringify({ ...item('op-1'), extra: true }))).toEqual(item('op-1'))
  })
  it('rejects wrong version, missing fields, bad keys and incoherent scope', () => {
    for (const raw of [
      JSON.stringify({ ...item('op-1'), version: 2 }),
      JSON.stringify({ version: 1, operation_key: 'op-1' }),
      JSON.stringify(item('bad key!')),
      JSON.stringify({ version: 1, operation_key: 'op-1', scope: { ...scope, eligible_count: '9' } }),
      JSON.stringify({ version: 1, operation_key: 'op-1', scope: { ...scope, digest: 'zz' } }),
      '[]', 'null',
    ]) expect(() => parsePendingRotation(raw)).toThrow()
  })
})

describe('inspectPendingRotations', () => {
  it('collects matching entries in sorted key order, ignoring other prefixes', () => {
    const storage = new MapStorage()
    storage.map.set(PREFIX + 'op-2', JSON.stringify(item('op-2')))
    storage.map.set(PREFIX + 'op-1', JSON.stringify(item('op-1')))
    storage.map.set('unrelated:op-9', JSON.stringify(item('op-9')))
    const result = inspectPendingRotations(storage, PREFIX)
    expect(result.error).toBeNull()
    expect(result.pending.map((p) => p.operation_key)).toEqual(['op-1', 'op-2'])
    expect(result.pending[0].storage_key).toBe(PREFIX + 'op-1')
  })
  it('a corrupt or key-mismatched entry sets error but readable entries remain', () => {
    const storage = new MapStorage()
    storage.map.set(PREFIX + 'op-1', JSON.stringify(item('op-1')))
    storage.map.set(PREFIX + 'op-2', '{corrupt')
    storage.map.set(PREFIX + 'op-3', JSON.stringify(item('op-other')))
    const result = inspectPendingRotations(storage, PREFIX)
    expect(result.error?.message).toContain('无法读取或校验')
    expect(result.pending.map((p) => p.operation_key)).toEqual(['op-1'])
  })
  it('hands previous-prefix entries over to the current prefix', () => {
    const storage = new MapStorage()
    storage.map.set(OLD_PREFIX + 'op-1', JSON.stringify(item('op-1')))
    const result = inspectPendingRotations(storage, PREFIX, OLD_PREFIX)
    expect(result.error).toBeNull()
    expect(result.pending.map((p) => p.storage_key)).toEqual([PREFIX + 'op-1'])
    expect(storage.map.has(OLD_PREFIX + 'op-1')).toBe(false)
    expect(storage.map.get(PREFIX + 'op-1')).toBe(JSON.stringify(item('op-1')))
  })
  it('handoff conflict with a different current entry errors and keeps both readable', () => {
    const storage = new MapStorage()
    const changed = { version: 1, operation_key: 'op-1', scope: { ...scope, address_count: '4' } }
    storage.map.set(OLD_PREFIX + 'op-1', JSON.stringify(item('op-1')))
    storage.map.set(PREFIX + 'op-1', JSON.stringify(changed))
    const result = inspectPendingRotations(storage, PREFIX, OLD_PREFIX)
    expect(result.error).toBeInstanceOf(Error)
    expect(storage.map.has(OLD_PREFIX + 'op-1')).toBe(true)
    expect(result.pending.map((p) => p.storage_key)).toContain(PREFIX + 'op-1')
  })
  it('storage enumeration failure yields error with no pending', () => {
    const storage = new MapStorage()
    Object.defineProperty(storage, 'length', { get() { throw new Error('denied') } })
    const result = inspectPendingRotations(storage, PREFIX)
    expect(result.error).toBeInstanceOf(Error)
    expect(result.pending).toEqual([])
  })
})

describe('persist / forget', () => {
  it('persist is idempotent for identical, conflicts on changed, confirms by read-back', () => {
    const storage = new MapStorage()
    persistPendingRotation(storage, PREFIX, item('op-1'))
    persistPendingRotation(storage, PREFIX, item('op-1'))
    expect(storage.map.get(PREFIX + 'op-1')).toBe(JSON.stringify(item('op-1')))
    expect(() => persistPendingRotation(storage, PREFIX,
      { version: 1, operation_key: 'op-1', scope: { ...scope, eligible_count: '1' } }))
      .toThrow('rotation_reference_conflict')
    const deaf = new MapStorage(); deaf.setItem = () => {}
    expect(() => persistPendingRotation(deaf, PREFIX, item('op-1')))
      .toThrow('rotation_reference_unconfirmed')
  })
  it('forget removes exact record, no-ops when absent, refuses changed record', () => {
    const storage = new MapStorage()
    persistPendingRotation(storage, PREFIX, item('op-1'))
    expect(() => forgetPendingRotation(storage, PREFIX,
      { version: 1, operation_key: 'op-1', scope: { ...scope, eligible_count: '1' } }))
      .toThrow('rotation_reference_changed')
    forgetPendingRotation(storage, PREFIX, item('op-1'))
    expect(storage.map.has(PREFIX + 'op-1')).toBe(false)
    forgetPendingRotation(storage, PREFIX, item('op-1')) // absent: no throw
  })
  it('forget honors storage_key and confirms removal', () => {
    const storage = new MapStorage()
    storage.map.set(OLD_PREFIX + 'op-1', JSON.stringify(item('op-1')))
    forgetPendingRotation(storage, PREFIX, { ...item('op-1'), storage_key: OLD_PREFIX + 'op-1' })
    expect(storage.map.size).toBe(0)
    const stuck = new MapStorage()
    stuck.map.set(PREFIX + 'op-1', JSON.stringify(item('op-1')))
    stuck.removeItem = () => {}
    expect(() => forgetPendingRotation(stuck, PREFIX, item('op-1')))
      .toThrow('rotation_reference_cleanup_unconfirmed')
  })
})
