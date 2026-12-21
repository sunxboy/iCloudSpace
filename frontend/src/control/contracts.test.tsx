// Characterization tests for contracts.ts decoders (Cycle 9, test-first).
// Vitest include is src/**/*.test.tsx; no JSX is used.
import { describe, expect, it } from 'vitest'
import {
  ContractError, decodeAccount, decodeAccountPage, decodeCredentials,
  decodeIdentifier, decodeInstant, decodeSession,
} from './contracts.ts'

function fieldOf(fn: () => unknown): string {
  try { fn() } catch (e) { if (e instanceof ContractError) return e.field; throw e }
  throw new Error('expected ContractError')
}

const account = {
  id: '1', kind: 'custom', display_name: 'Main', address_namespace: 'ns',
  endpoint: { host: 'imap.example.com', port: 993, username: 'u@example.com' },
  address_suffix: '@example.com', enabled: true, address_count: '0', revision: '2',
  source_generation: '3', credential_generation: '4',
  last_sync_state: 'ok', last_sync_error: 'imap_timeout', last_synced_at: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00.123456789+09:00',
}

describe('decodeIdentifier', () => {
  it('accepts positive decimal strings up to int64 max, preserving them verbatim', () => {
    expect(decodeIdentifier('1')).toBe('1')
    expect(decodeIdentifier('9223372036854775807')).toBe('9223372036854775807')
  })
  it('rejects zero unless allowed, leading zeros, non-strings and int64 overflow', () => {
    expect(fieldOf(() => decodeIdentifier('0'))).toBe('id')
    expect(decodeIdentifier('0', 'count', true)).toBe('0')
    for (const bad of ['01', '', '-1', '1.0', '9223372036854775808', '12345678901234567890', 1, null])
      expect(fieldOf(() => decodeIdentifier(bad, 'revision'))).toBe('revision')
  })
})

describe('decodeInstant', () => {
  it('accepts leap day, fractional seconds up to 9 digits and numeric offsets', () => {
    expect(decodeInstant('2024-02-29T23:59:59Z')).toBe('2024-02-29T23:59:59Z')
    expect(decodeInstant('2000-02-29T00:00:00.123456789-05:30')).toContain('-05:30')
    expect(decodeInstant('2026-12-31T00:00:00+23:59')).toContain('+23:59')
  })
  it('rejects impossible calendar dates and out-of-range fields', () => {
    for (const bad of [
      '2023-02-29T00:00:00Z', '1900-02-29T00:00:00Z', '2026-04-31T00:00:00Z',
      '2026-13-01T00:00:00Z', '2026-00-10T00:00:00Z', '2026-01-00T00:00:00Z',
      '2026-01-01T24:00:00Z', '2026-01-01T00:60:00Z', '2026-01-01T00:00:60Z',
      '2026-01-01T00:00:00+24:00', '2026-01-01T00:00:00+09:60',
    ]) expect(fieldOf(() => decodeInstant(bad, 'at'))).toBe('at')
  })
  it('rejects malformed shapes: no zone, space separator, 10 fractional digits, non-string', () => {
    for (const bad of ['2026-01-01T00:00:00', '2026-01-01 00:00:00Z',
      '2026-01-01T00:00:00.1234567890Z', '2026-1-01T00:00:00Z', 0, null])
      expect(fieldOf(() => decodeInstant(bad))).toBe('instant')
  })
})

describe('decodeSession', () => {
  it('decodes unauthenticated and authenticated sessions', () => {
    expect(decodeSession({ authenticated: false })).toEqual({ authenticated: false })
    expect(decodeSession({
      authenticated: true, operator: { id: '7', username: 'op' },
      csrf_token: 'tok-1', expires_at: '2026-01-01T00:00:00Z',
    })).toEqual({
      authenticated: true, operator: { id: '7', username: 'op' },
      csrf_token: 'tok-1', expires_at: '2026-01-01T00:00:00Z',
    })
  })
  it('rejects unauthenticated payloads carrying identity material', () => {
    expect(fieldOf(() => decodeSession({ authenticated: false, csrf_token: 'x' }))).toBe('session')
    expect(fieldOf(() => decodeSession({ authenticated: 'yes' }))).toBe('authenticated')
  })
  it('rejects empty, oversized or whitespace/control-bearing csrf tokens', () => {
    const base = { authenticated: true, operator: { id: '7', username: 'op' }, expires_at: '2026-01-01T00:00:00Z' }
    for (const csrf_token of ['', 'a b', 'a\tb', 'x'.repeat(4097)])
      expect(fieldOf(() => decodeSession({ ...base, csrf_token }))).toBe('csrf_token')
  })
})

describe('decodeAccount', () => {
  it('decodes a custom account, keeping identifiers and instants as strings', () => {
    const decoded = decodeAccount(account)
    expect(decoded.id).toBe('1')
    expect(decoded.address_count).toBe('0')
    expect(decoded.last_sync_error).toBe('imap_timeout')
    expect(decoded.apple).toBeUndefined()
  })
  it('refuses credential material in a metadata result', () => {
    expect(fieldOf(() => decodeAccount({ ...account, credentials: { version: 1, imap_password: 'x' } }))).toBe('account')
    expect(fieldOf(() => decodeAccount({ ...account, imap_password: 'x' }))).toBe('account')
  })
  it('enforces apple identity presence matching the account kind', () => {
    const apple = { apple_id: 'a@example.com', region: 'us', revision: '5' }
    expect(fieldOf(() => decodeAccount({ ...account, apple }))).toBe('apple')
    expect(fieldOf(() => decodeAccount({ ...account, kind: 'apple_direct' }))).toBe('apple')
    expect(decodeAccount({ ...account, kind: 'apple_forwarded', apple }).apple).toEqual(apple)
  })
  it('validates sync state/error vocabularies, including phase_kind composites', () => {
    expect(decodeAccount({ ...account, last_sync_error: 'mail_frontier_changed' }).last_sync_error).toBe('mail_frontier_changed')
    expect(decodeAccount({ ...account, last_sync_error: '' }).last_sync_error).toBe('')
    expect(fieldOf(() => decodeAccount({ ...account, last_sync_state: 'bogus' }))).toBe('last_sync_state')
    expect(fieldOf(() => decodeAccount({ ...account, last_sync_error: 'imap_bogus' }))).toBe('last_sync_error')
    expect(fieldOf(() => decodeAccount({ ...account, last_sync_error: 'bogus_timeout' }))).toBe('last_sync_error')
  })
  it('rejects out-of-range endpoint ports via the page decoder too', () => {
    expect(fieldOf(() => decodeAccount({ ...account, endpoint: { ...account.endpoint, port: 65536 } }))).toBe('endpoint.port')
    expect(fieldOf(() => decodeAccountPage({ items: [account], total: 1, page: 1, page_size: 0 }))).toBe('page_size')
    expect(fieldOf(() => decodeAccountPage({ items: [account, account], total: 5, page: 1, page_size: 1 }))).toBe('items')
    expect(decodeAccountPage({ items: [account], total: 1, page: 1, page_size: 10 }).items).toHaveLength(1)
  })
})

describe('decodeCredentials', () => {
  it('requires version 1 and a non-empty password', () => {
    expect(decodeCredentials({ version: 1, imap_password: 'pw' })).toEqual({ version: 1, imap_password: 'pw' })
    expect(fieldOf(() => decodeCredentials({ version: 2, imap_password: 'pw' }))).toBe('credentials')
    expect(fieldOf(() => decodeCredentials({ version: 1, imap_password: '' }))).toBe('credentials')
  })
})
