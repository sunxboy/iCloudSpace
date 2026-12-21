// Characterization tests for sync-contracts.ts (Cycle 9, test-first).
import { describe, expect, it } from 'vitest'
import { ContractError } from './contracts.ts'
import {
  decodeSyncBatch, decodeSyncEvents, decodeSyncProgress, decodeSyncStatistics,
  decodeSyncWake, decodeSynchronization, syncSequence,
} from './sync-contracts.ts'

function fieldOf(fn: () => unknown): string {
  try { fn() } catch (e) { if (e instanceof ContractError) return e.field; throw e }
  throw new Error('expected ContractError')
}

function progress(overrides: Record<string, unknown> = {}) {
  return {
    source: { source_id: '2', revision: '3', generation: '4', credential_generation: '5', configuration_revision: '6' },
    round_id: 'round-1', trigger: 'manual', phase: 'mail', state: 'finished', outcome: 'succeeded',
    queued_at: '2026-01-01T00:00:00Z', started_at: '2026-01-01T00:00:01Z',
    finished_at: '2026-01-01T00:00:02Z', ready_at: null,
    attempts: '2', failed_attempts: '1', segments: '3', retries: '1',
    admission_waits: '0', admission_errors: '0', active_nanoseconds: '1000',
    recovered: false, error_code: '', directory_error_code: '',
    frontier: null,
    counters: { discovered: '1', archived: '0', links: '1', bytes: '42' },
    waiting_manual: false,
    ...overrides,
  }
}
const frontier = (overrides: Record<string, unknown> = {}) => ({
  uid_validity: '10', captured_upper: '20', committed: '20', backfill: null, ...overrides,
})

describe('decodeSyncProgress state coherence', () => {
  it('decodes a finished round', () => {
    const decoded = decodeSyncProgress(progress())
    expect(decoded.state).toBe('finished')
    expect(decoded.counters.bytes).toBe('42')
  })
  it('allows a running round only with unknown-or-null outcome and no finish time', () => {
    expect(decodeSyncProgress(progress({ state: 'running', outcome: 'unknown', finished_at: null })).outcome).toBe('unknown')
    expect(decodeSyncProgress(progress({ state: 'queued', outcome: null, finished_at: null })).state).toBe('queued')
    expect(fieldOf(() => decodeSyncProgress(progress({ state: 'running', outcome: 'failed', finished_at: null })))).toBe('sync_progress_state')
    expect(fieldOf(() => decodeSyncProgress(progress({ outcome: null })))).toBe('sync_progress_state')
    expect(fieldOf(() => decodeSyncProgress(progress({ finished_at: null })))).toBe('sync_progress_state')
  })
  it('enforces failed_attempts <= attempts and retries <= failed_attempts', () => {
    expect(fieldOf(() => decodeSyncProgress(progress({ attempts: '1', failed_attempts: '2', retries: '0' })))).toBe('sync_progress_state')
    expect(fieldOf(() => decodeSyncProgress(progress({ retries: '2' })))).toBe('sync_progress_state')
  })
  it('forbids public trigger in directory phase', () => {
    expect(fieldOf(() => decodeSyncProgress(progress({ trigger: 'public', phase: 'directory' })))).toBe('sync_progress_state')
    expect(decodeSyncProgress(progress({ trigger: 'public' })).trigger).toBe('public')
  })
})

describe('decodeSyncProgress frontier/backfill', () => {
  it('accepts a coherent frontier with backfill', () => {
    const decoded = decodeSyncProgress(progress({
      frontier: frontier({ backfill: { address_id: '7', scan_epoch: '1', uid_validity: '10', captured_upper: '15', committed: '12' } }),
    }))
    expect(decoded.frontier?.backfill?.committed).toBe('12')
  })
  it('rejects committed beyond captured_upper', () => {
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ committed: '21' }) })))).toBe('sync_frontier')
  })
  it('rejects backfill unless frontier fully committed and validity matches', () => {
    const backfill = { address_id: '7', scan_epoch: '1', uid_validity: '10', captured_upper: '15', committed: '12' }
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ committed: '19', backfill }) })))).toBe('sync_backfill')
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ backfill: { ...backfill, uid_validity: '11' } }) })))).toBe('sync_backfill')
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ backfill: { ...backfill, captured_upper: '21', committed: '12' } }) })))).toBe('sync_backfill')
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ backfill: { ...backfill, committed: '16' } }) })))).toBe('sync_backfill')
  })
  it('bounds frontier uids to uint32 (zero allowed only for captured/committed)', () => {
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ uid_validity: '4294967296' }) })))).toBe('sync_uid')
    expect(fieldOf(() => decodeSyncProgress(progress({ frontier: frontier({ uid_validity: '0' }) })))).toBe('sync_uid')
    expect(decodeSyncProgress(progress({ frontier: frontier({ captured_upper: '0', committed: '0' }) })).frontier?.committed).toBe('0')
  })
})

describe('sync wrappers', () => {
  it('synchronization requires progress source to match', () => {
    expect(decodeSynchronization({ source_id: '2', automatic_after: null, last_terminal_at: null, progress: progress() }).progress?.round_id).toBe('round-1')
    expect(decodeSynchronization({ source_id: '2', automatic_after: null, last_terminal_at: null, progress: null }).progress).toBeNull()
    expect(fieldOf(() => decodeSynchronization({ source_id: '9', automatic_after: null, last_terminal_at: null, progress: progress() }))).toBe('sync_source')
  })
  it('wake follow_up is exactly round_id absence', () => {
    expect(decodeSyncWake({ source_id: '2', disposition: 'queued', round_id: 'r1', follow_up: false }).round_id).toBe('r1')
    expect(decodeSyncWake({ source_id: '2', disposition: 'coalesced', round_id: null, follow_up: true }).follow_up).toBe(true)
    expect(fieldOf(() => decodeSyncWake({ source_id: '2', disposition: 'queued', round_id: 'r1', follow_up: true }))).toBe('sync_wake')
  })
  it('statistics ready/in_flight cannot exceed sources', () => {
    const stats = { sources: '2', ready: '1', in_flight: '1', slots: '4', closing: false, catalog_errors: '0', catalog_reloads: '3', catalog_error_code: '' }
    expect(decodeSyncStatistics(stats).slots).toBe('4')
    expect(fieldOf(() => decodeSyncStatistics({ ...stats, ready: '3' }))).toBe('sync_statistics')
    expect(fieldOf(() => decodeSyncStatistics({ ...stats, in_flight: '3' }))).toBe('sync_statistics')
  })
  it('syncSequence allows uint64 max and rejects beyond', () => {
    expect(syncSequence('18446744073709551615')).toBe('18446744073709551615')
    expect(fieldOf(() => syncSequence('18446744073709551616'))).toBe('sync_sequence')
    expect(fieldOf(() => syncSequence('01'))).toBe('sync_sequence')
  })
  it('events must be strictly increasing, within last_sequence and in scope', () => {
    const event = (sequence: string) => ({
      sequence, at: '2026-01-01T00:00:02Z', level: 'info', scope: 'round',
      name: 'finished', outcome: 'succeeded', progress: progress(),
    })
    const page = { source_id: '2', round_id: 'round-1', after_sequence: '0', last_sequence: '5', lost: '0', items: [event('1'), event('3')] }
    expect(decodeSyncEvents(page).items.map((i) => i.sequence)).toEqual(['1', '3'])
    expect(fieldOf(() => decodeSyncEvents({ ...page, items: [event('3'), event('3')] }))).toBe('sync_event_scope')
    expect(fieldOf(() => decodeSyncEvents({ ...page, items: [event('6')] }))).toBe('sync_event_scope')
    expect(fieldOf(() => decodeSyncEvents({ ...page, round_id: 'other', items: [event('1')] }))).toBe('sync_event_scope')
  })
  it('batch rejects duplicate sources and out-of-scope progress', () => {
    const stats = { sources: '2', ready: '1', in_flight: '0', slots: '4', closing: false, catalog_errors: '0', catalog_reloads: '0', catalog_error_code: '' }
    expect(decodeSyncBatch({ items: [{ source_id: '2', progress: progress() }, { source_id: '9', progress: null }], statistics: stats }).items).toHaveLength(2)
    expect(fieldOf(() => decodeSyncBatch({ items: [{ source_id: '2', progress: null }, { source_id: '2', progress: null }], statistics: stats }))).toBe('sync_batch_scope')
    expect(fieldOf(() => decodeSyncBatch({ items: [], statistics: stats }))).toBe('sync_batch')
  })
})
