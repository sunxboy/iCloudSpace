// Characterization tests for address-contracts.ts (Cycle 9, test-first).
import { describe, expect, it } from 'vitest'
import { ContractError } from './contracts.ts'
import {
  addressFilter, addressPageQuery, decodeAddress, decodeAddressGroup,
  decodeAddressOperation, decodeAddressPage, decodeHistoricalRemovalPage,
} from './address-contracts.ts'

function fieldOf(fn: () => unknown): string {
  try { fn() } catch (e) { if (e instanceof ContractError) return e.field; throw e }
  throw new Error('expected ContractError')
}

const address = {
  id: '1', source_id: '2', source_label: 'Main', source_kind: 'custom',
  address: 'alias@example.com', kind: 'manual', label: 'Alias', group_id: null,
  lifecycle: 'confirmed', enabled: true, credential_profile: 'mailbox',
  registration_banned: false, registration_banned_at: null, latest_received_at: null,
  revision: '3', auth_generation: '4', uid_validity: '5', uid_next: '6',
  has_mail: true, capabilities: ['mail_read'], archive_notice: null,
  last_sync_state: '', last_sync_error: '', last_synced_at: null, last_accessed_at: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
}

describe('decodeAddress', () => {
  it('decodes a confirmed enabled address and copies capabilities', () => {
    const decoded = decodeAddress(address)
    expect(decoded.address).toBe('alias@example.com')
    expect(decoded.capabilities).toEqual(['mail_read'])
    expect(decoded.capabilities).not.toBe(address.capabilities)
  })
  it('defaults missing source_label to empty and source_kind to undefined', () => {
    const { source_label: _l, source_kind: _k, ...rest } = address
    const decoded = decodeAddress(rest)
    expect(decoded.source_label).toBe('')
    expect(decoded.source_kind).toBeUndefined()
  })
  it('requires registration ban flag and timestamp to agree', () => {
    expect(fieldOf(() => decodeAddress({ ...address, registration_banned: true }))).toBe('address_registration_ban')
    expect(fieldOf(() => decodeAddress({ ...address, registration_banned_at: '2026-01-01T00:00:00Z' }))).toBe('address_registration_ban')
    expect(decodeAddress({ ...address, registration_banned: true, registration_banned_at: '2026-01-01T00:00:00Z' }).registration_banned).toBe(true)
  })
  it('only confirmed addresses may be enabled', () => {
    expect(fieldOf(() => decodeAddress({ ...address, lifecycle: 'pending', capabilities: [] }))).toBe('address_eligibility')
    expect(decodeAddress({ ...address, lifecycle: 'pending', enabled: false, capabilities: [] }).lifecycle).toBe('pending')
  })
  it('rejects unknown, duplicated or disabled-but-granted capabilities', () => {
    expect(fieldOf(() => decodeAddress({ ...address, capabilities: ['bogus'] }))).toBe('address_capabilities')
    expect(fieldOf(() => decodeAddress({ ...address, capabilities: ['mail_read', 'mail_read'] }))).toBe('address_capabilities')
    expect(fieldOf(() => decodeAddress({ ...address, enabled: false }))).toBe('address_capabilities')
    expect(fieldOf(() => decodeAddress({ ...address, capabilities: 'mail_read' }))).toBe('address_capabilities')
  })
  it('requires archive notice exactly for archived lifecycle', () => {
    const notice = { reason: 'historical', archived_at: '2026-01-03T00:00:00Z' }
    expect(fieldOf(() => decodeAddress({ ...address, lifecycle: 'archived', enabled: false, capabilities: [] }))).toBe('address_archive')
    expect(fieldOf(() => decodeAddress({ ...address, archive_notice: notice }))).toBe('address_archive')
    const decoded = decodeAddress({ ...address, lifecycle: 'archived', enabled: false, capabilities: [], archive_notice: notice })
    expect(decoded.archive_notice).toEqual(notice)
  })
  it('bounds uid_validity to uint32 and uid_next to uint32+1', () => {
    expect(decodeAddress({ ...address, uid_validity: '4294967295', uid_next: '4294967296' }).uid_next).toBe('4294967296')
    expect(fieldOf(() => decodeAddress({ ...address, uid_validity: '4294967296' }))).toBe('address_uid')
    expect(fieldOf(() => decodeAddress({ ...address, uid_next: '4294967297' }))).toBe('address_uid')
  })
})

describe('address pages and groups', () => {
  it('decodes a page and rejects duplicate ids or items beyond total/page_size', () => {
    expect(decodeAddressPage({ items: [address], total: 1, page: 1, page_size: 10 }).total).toBe(1)
    expect(fieldOf(() => decodeAddressPage({ items: [address, address], total: 2, page: 1, page_size: 10 }))).toBe('address_page')
    expect(fieldOf(() => decodeAddressPage({ items: [address], total: 0, page: 1, page_size: 10 }))).toBe('address_page')
    expect(fieldOf(() => decodeAddressPage({ items: [], total: 0, page: 0, page_size: 10 }))).toBe('address_count')
    expect(fieldOf(() => decodeAddressPage({ items: [], total: 0, page: 1, page_size: 1001 }))).toBe('address_count')
  })
  it('decodes historical removals and rejects duplicate ids / apple kind', () => {
    const item = { id: '9', source_id: '2', source_label: 'Main', address: 'old@example.com', kind: 'random', revision: '1', deleted_at: '2026-01-01T00:00:00Z' }
    expect(decodeHistoricalRemovalPage({ items: [item], total: 1, page: 1, page_size: 10 }).items[0].id).toBe('9')
    expect(fieldOf(() => decodeHistoricalRemovalPage({ items: [item, item], total: 2, page: 1, page_size: 10 }))).toBe('historical_removals')
    expect(fieldOf(() => decodeHistoricalRemovalPage({ items: [{ ...item, kind: 'apple' }], total: 1, page: 1, page_size: 10 }))).toBe('address_choice')
  })
  it('decodes groups (zero count allowed) and operations', () => {
    expect(decodeAddressGroup({ id: '1', name: 'G', revision: '2', address_count: '0' }).address_count).toBe('0')
    expect(fieldOf(() => decodeAddressGroup({ id: '1', name: 'G', revision: '2', address_count: '01' }))).toBe('id')
    const op = decodeAddressOperation({
      operation_key: 'k1', source_id: '2', address_id: null, kind: 'purge', state: 'done',
      error_code: '', query_only: true, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    })
    expect(op.kind).toBe('purge')
    expect(op.address_id).toBeNull()
  })
})

describe('addressFilter / addressPageQuery', () => {
  it('passes through only defined, validated fields', () => {
    expect(addressFilter({ query: 'x', enabled: false, archive: 'archived' }))
      .toEqual({ query: 'x', enabled: false, archive: 'archived' })
    expect(addressPageQuery({ page: 2, page_size: 50 })).toEqual({ page: 2, page_size: 50 })
  })
  it('rejects group_id combined with ungrouped, and bad paging', () => {
    expect(fieldOf(() => addressFilter({ group_id: '3', ungrouped: true }))).toBe('address_group_filter')
    expect(addressFilter({ group_id: '3', ungrouped: false })).toEqual({ group_id: '3', ungrouped: false })
    expect(fieldOf(() => addressPageQuery({ page_size: 0 }))).toBe('address_count')
  })
})
