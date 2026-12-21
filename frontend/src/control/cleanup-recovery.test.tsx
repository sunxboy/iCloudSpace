// Characterization tests for cleanup-recovery.ts (Cycle 9, test-first).
import { afterEach, describe, expect, it } from 'vitest'
import { CleanupRecoveryLedger } from './cleanup-recovery.ts'
import type { CleanupStorage } from './cleanup-recovery.ts'
import { configureEntryHandoff } from './entry-handoff.ts'
import type { LocalCleanupRecovery } from './local-cleanup-contracts.ts'

const BASE = '/admin/api/control/v1'
const OLD_BASE = '/old/api/control/v1'
const KEY = 'icloudspace:local-cleanup:v1:' + BASE
const OLD_KEY = 'icloudspace:local-cleanup:v1:' + OLD_BASE

class MapStorage implements CleanupStorage {
  readonly map = new Map<string, string>()
  getItem(key: string): string | null { return this.map.get(key) ?? null }
  setItem(key: string, value: string): void { this.map.set(key, value) }
  removeItem(key: string): void { this.map.delete(key) }
}

const rec = (operation_key: string, source_id = '2'): LocalCleanupRecovery =>
  ({ version: 1, kind: 'source_delete', source_id, address_id: null, operation_key })

afterEach(() => configureEntryHandoff(BASE))

describe('CleanupRecoveryLedger remember/read/forget', () => {
  it('persists under the base-scoped key and reads back', () => {
    const storage = new MapStorage()
    const ledger = new CleanupRecoveryLedger(storage, BASE)
    ledger.remember(rec('op-1'))
    expect(JSON.parse(storage.map.get(KEY)!)).toEqual([rec('op-1')])
    expect(ledger.read()).toEqual([rec('op-1')])
    ledger.remember(rec('op-2'))
    expect(ledger.read().map((r) => r.operation_key)).toEqual(['op-1', 'op-2'])
  })
  it('remember is idempotent for the identical record but conflicts on a changed one', () => {
    const storage = new MapStorage()
    const ledger = new CleanupRecoveryLedger(storage, BASE)
    ledger.remember(rec('op-1'))
    ledger.remember(rec('op-1'))
    expect(ledger.read()).toHaveLength(1)
    expect(() => ledger.remember(rec('op-1', '3'))).toThrow('本地清理请求标识冲突')
  })
  it('forget removes only the exact record', () => {
    const storage = new MapStorage()
    const ledger = new CleanupRecoveryLedger(storage, BASE)
    ledger.remember(rec('op-1')); ledger.remember(rec('op-2'))
    ledger.forget(rec('op-1'))
    expect(ledger.read().map((r) => r.operation_key)).toEqual(['op-2'])
    ledger.forget(rec('op-absent'))
    expect(ledger.read()).toHaveLength(1)
  })
  it('throws when the save cannot be confirmed by read-back', () => {
    const storage = new MapStorage()
    storage.setItem = () => {}
    const ledger = new CleanupRecoveryLedger(storage, BASE)
    expect(() => ledger.remember(rec('op-1'))).toThrow('无法确认本地清理原引用已保存')
  })
})

describe('CleanupRecoveryLedger inspect', () => {
  it('reports corrupt JSON / non-array / duplicate keys as error, keeping no partial trust', () => {
    for (const raw of ['{bad', '{"a":1}', JSON.stringify([rec('op-1'), rec('op-1')])]) {
      const storage = new MapStorage(); storage.map.set(KEY, raw)
      const snapshot = new CleanupRecoveryLedger(storage, BASE).inspect()
      expect(snapshot.error).toBeInstanceOf(Error)
      expect(() => new CleanupRecoveryLedger(storage, BASE).read()).toThrow()
    }
  })
  it('wraps non-Error storage failures and still returns readable records', () => {
    const storage = new MapStorage()
    storage.getItem = () => { throw 'boom' }
    const snapshot = new CleanupRecoveryLedger(storage, BASE).inspect()
    expect(snapshot.records).toEqual([])
    expect(snapshot.error?.message).toContain('无法读取本地清理原引用')
  })
  it('hands off records from the previous base, merging and removing the old entry', () => {
    configureEntryHandoff(BASE, OLD_BASE)
    const storage = new MapStorage()
    storage.map.set(KEY, JSON.stringify([rec('op-1')]))
    storage.map.set(OLD_KEY, JSON.stringify([rec('op-1'), rec('op-2')]))
    const snapshot = new CleanupRecoveryLedger(storage, BASE).inspect()
    expect(snapshot.error).toBeNull()
    expect(snapshot.records.map((r) => r.operation_key)).toEqual(['op-1', 'op-2'])
    expect(storage.map.has(OLD_KEY)).toBe(false)
    expect(JSON.parse(storage.map.get(KEY)!).map((r: LocalCleanupRecovery) => r.operation_key))
      .toEqual(['op-1', 'op-2'])
  })
  it('a conflicting old record blocks handoff and surfaces an error without losing current records', () => {
    configureEntryHandoff(BASE, OLD_BASE)
    const storage = new MapStorage()
    storage.map.set(KEY, JSON.stringify([rec('op-1', '2')]))
    storage.map.set(OLD_KEY, JSON.stringify([rec('op-1', '3')]))
    const snapshot = new CleanupRecoveryLedger(storage, BASE).inspect()
    expect(snapshot.error).toBeInstanceOf(Error)
    expect(snapshot.records.map((r) => r.operation_key)).toContain('op-1')
    expect(storage.map.has(OLD_KEY)).toBe(true)
  })
})
