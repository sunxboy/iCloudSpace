// Characterization tests (Cycle 13 batch C, test-first): hme-contracts
// decodeHMEOperationResult validation order/errors and credential-exports
// streamed line validation (terminal record, ordering, selection proof).
import { describe, expect, it } from 'vitest'
import { ContractError } from './contracts.ts'
import { decodeHMEOperationResult, hmeKey } from './hme-contracts.ts'
import { CredentialExportsModel } from './credential-exports.ts'

function fieldOf(fn: () => unknown): string {
  try { fn() } catch (e) { if (e instanceof ContractError) return e.field; throw e }
  throw new Error('expected ContractError')
}
const op = (over: Record<string, unknown> = {}) => ({
  operation_key: 'op-1', source_id: '7', address_id: null, kind: 'create',
  state: 'candidate_unknown', error_code: '', query_only: true,
  created_at: '2026-12-06T00:00:00Z', updated_at: '2026-12-06T00:00:00Z', ...over,
})
const result = (over: Record<string, unknown> = {}) => ({
  operation: op(), candidate_address: null, warning: null, provider_failure: null, ...over,
})

describe('decodeHMEOperationResult', () => {
  it('accepts a plain candidate_unknown create with no warning/failure', () => {
    const decoded = decodeHMEOperationResult(result())
    expect(decoded.operation.state).toBe('candidate_unknown')
    expect(decoded.warning).toBeNull()
    expect(decoded.provider_failure).toBeNull()
  })
  it('rejects kind/state mismatch, non-query-only and purge kinds as hme_operation', () => {
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ state: 'deactivated' }) })))).toBe('hme_operation')
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ query_only: false }) })))).toBe('hme_operation')
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ kind: 'purge', state: 'confirmed', address_id: '9' }) })))).toBe('hme_operation')
  })
  it('requires address_id for delete and for confirmed create (hme_address)', () => {
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ kind: 'delete', state: 'reserved' }) })))).toBe('hme_address')
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ state: 'confirmed' }) })))).toBe('hme_address')
    expect(decodeHMEOperationResult(result({ operation: op({ state: 'confirmed', address_id: '9' }) })).operation.address_id).toBe('9')
  })
  it('rejects empty candidate_address but keeps a non-empty one verbatim', () => {
    expect(fieldOf(() => decodeHMEOperationResult(result({ candidate_address: '' })))).toBe('hme_candidate')
    expect(decodeHMEOperationResult(result({ candidate_address: 'x@icloud.com' })).candidate_address).toBe('x@icloud.com')
  })
  it('accepts unsettled warning only with unknown outcome and matching submission key', () => {
    const warning = { kind: 'provider', code: 'HME_OPERATION_UNSETTLED', message: 'm', outcome: 'unknown', submission_key: 'op-1' }
    expect(decodeHMEOperationResult(result({ warning })).warning?.code).toBe('HME_OPERATION_UNSETTLED')
    expect(fieldOf(() => decodeHMEOperationResult(result({ warning: { ...warning, outcome: 'rejected' } })))).toBe('hme_warning')
    expect(fieldOf(() => decodeHMEOperationResult(result({ warning: { ...warning, submission_key: 'other' } })))).toBe('hme_warning')
  })
  it('accepts not-started warnings only for failed create with a listed error_code', () => {
    const warning = { kind: 'provider', code: 'HME_LOGIN_REQUIRED', message: 'm', outcome: 'not_sent', submission_key: 'op-1' }
    const failed = op({ state: 'failed', error_code: 'source_changed' })
    expect(decodeHMEOperationResult(result({ operation: failed, warning })).warning?.outcome).toBe('not_sent')
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ state: 'failed', error_code: 'other' }), warning })))).toBe('hme_warning')
    expect(fieldOf(() => decodeHMEOperationResult(result({ warning })))).toBe('hme_warning')
  })
  it('scopes warning resource to the operation address (hme_warning_scope)', () => {
    const warning = { kind: 'provider', code: 'HME_OPERATION_UNSETTLED', message: 'm', outcome: 'unknown', submission_key: 'op-1', resource: { kind: 'address', id: '9' } }
    const withAddress = op({ state: 'confirming', address_id: '9' })
    expect(decodeHMEOperationResult(result({ operation: withAddress, warning })).warning?.resource).toEqual({ kind: 'address', id: '9' })
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: op({ state: 'confirming', address_id: '8' }), warning })))).toBe('hme_warning_scope')
  })
  it('validates provider_failure shape and rejected/unknown consistency', () => {
    const warning = { kind: 'provider', code: 'HME_OPERATION_UNSETTLED', message: 'm', outcome: 'unknown', submission_key: 'op-1' }
    const failure = { kind: 'timeout', code: 't1', http_status: 0, unknown: true, retry_after_seconds: 5 }
    expect(decodeHMEOperationResult(result({ warning, provider_failure: failure })).provider_failure).toEqual(failure)
    // provider_failure without a warning is invalid
    expect(fieldOf(() => decodeHMEOperationResult(result({ provider_failure: failure })))).toBe('hme_provider_failure')
    expect(fieldOf(() => decodeHMEOperationResult(result({ warning, provider_failure: { ...failure, http_status: 99 } })))).toBe('hme_provider_failure')
    expect(fieldOf(() => decodeHMEOperationResult(result({ warning, provider_failure: { ...failure, kind: 'bogus' } })))).toBe('hme_provider_failure')
    const rejected = { kind: 'provider', code: 'HME_OPERATION_REJECTED', message: 'm', outcome: 'rejected', submission_key: 'op-1' }
    const failed = op({ state: 'failed' })
    expect(fieldOf(() => decodeHMEOperationResult(result({ operation: failed, warning: rejected, provider_failure: failure })))).toBe('hme_provider_failure')
    expect(decodeHMEOperationResult(result({ operation: failed, warning: rejected, provider_failure: { ...failure, unknown: false } })).provider_failure?.unknown).toBe(false)
  })
  it('hmeKey enforces charset/length and mutation leading alphanumeric', () => {
    expect(hmeKey('a_B-9')).toBe('a_B-9')
    expect(fieldOf(() => hmeKey(''))).toBe('hme_operation_key')
    expect(fieldOf(() => hmeKey('-abc', true))).toBe('hme_operation_key')
    expect(hmeKey('-abc')).toBe('-abc')
  })
})

function exportModel(body: string, headers: Record<string, string> = {}) {
  const all = { 'X-Space-Credential-Export': '1', 'Content-Type': 'application/x-ndjson', ...headers }
  const bytes = Uint8Array.from(body, ch => ch.charCodeAt(0)) // jsdom-realm Uint8Array
  const client = {
    raw: async () => ({
      headers: { get: (name: string) => all[name as keyof typeof all] ?? null },
      body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close() } }),
    }),
  }
  return new CredentialExportsModel(client as never)
}
const row = (id: string, over: Record<string, unknown> = {}) => JSON.stringify({
  type: 'credential', version: 1, kind: 'api_key', address_id: id, source_id: '7',
  address: `a${id}@icloud.com`, generation: '3',
  api: { key: 'secret-' + id, purposes: ['mail_read'] }, ...over,
})
const complete = (count: string) => JSON.stringify({ type: 'complete', version: 1, kind: 'api_key', count })

describe('CredentialExportsModel.download line validation', () => {
  it('returns a frozen download only after the terminal record proves the count', async () => {
    const download = await exportModel(row('1') + '\n' + row('2') + '\n' + complete('2') + '\n')
      .download({ kind: 'api_key', format: 'jsonl', selected_ids: ['1', '2'] })
    expect(download.count).toBe('2')
    expect(download.filename).toBe('address-credentials.jsonl')
    expect(Object.isFrozen(download)).toBe(true)
  })
  it('rejects a missing terminal record, wrong count, and trailing data after terminal', async () => {
    const cmd = { kind: 'api_key', format: 'jsonl', selected_ids: ['1'] } as const
    await expect(exportModel(row('1') + '\n').download(cmd)).rejects.toMatchObject({ code: 'credential_export_incomplete' })
    await expect(exportModel(row('1') + '\n' + complete('2') + '\n').download(cmd)).rejects.toMatchObject({ code: 'credential_export_invalid' })
    await expect(exportModel(complete('0') + '\n' + row('1') + '\n').download({ kind: 'api_key', format: 'jsonl', filter: {} }))
      .rejects.toMatchObject({ code: 'credential_export_invalid' })
  })
  it('rejects out-of-order ids, unselected ids and leftover selection at terminal', async () => {
    await expect(exportModel(row('2') + '\n' + row('1') + '\n' + complete('2') + '\n')
      .download({ kind: 'api_key', format: 'jsonl', filter: {} })).rejects.toMatchObject({ code: 'credential_export_invalid' })
    await expect(exportModel(row('9') + '\n' + complete('1') + '\n')
      .download({ kind: 'api_key', format: 'jsonl', selected_ids: ['1'] })).rejects.toMatchObject({ code: 'credential_export_invalid' })
    await expect(exportModel(row('1') + '\n' + complete('1') + '\n')
      .download({ kind: 'api_key', format: 'jsonl', selected_ids: ['1', '2'] })).rejects.toMatchObject({ code: 'credential_export_invalid' })
  })
  it('rejects unknown fields, wrong kind/version and bundle on api_key rows', async () => {
    const cmd = { kind: 'api_key', format: 'jsonl', filter: {} } as const
    await expect(exportModel(row('1', { extra: 1 }) + '\n' + complete('1') + '\n').download(cmd))
      .rejects.toMatchObject({ code: 'credential_export_invalid' })
    await expect(exportModel(row('1', { kind: 'mailbox' }) + '\n' + complete('1') + '\n').download(cmd))
      .rejects.toMatchObject({ code: 'credential_export_invalid' })
    await expect(exportModel(row('1', { bundle: {} }) + '\n' + complete('1') + '\n').download(cmd))
      .rejects.toMatchObject({ code: 'credential_export_invalid' })
    await expect(exportModel(row('1', { api: { key: 'k', purposes: ['bogus'] } }) + '\n' + complete('1') + '\n').download(cmd))
      .rejects.toMatchObject({ code: 'credential_export_invalid' })
  })
  it('requires the export marker header and matching content type', async () => {
    const cmd = { kind: 'api_key', format: 'jsonl', filter: {} } as const
    await expect(exportModel(complete('0') + '\n', { 'X-Space-Credential-Export': '0' }).download(cmd))
      .rejects.toMatchObject({ code: 'credential_export_format' })
    await expect(exportModel(complete('0') + '\n', { 'Content-Type': 'text/csv' }).download(cmd))
      .rejects.toMatchObject({ code: 'credential_export_format' })
  })
  it('parses csv with the exact header and quoted JSON cells', async () => {
    const cell = (json: string) => '"' + json.replaceAll('"', '""') + '"'
    const body = 'credential_record_json\n' + cell(row('1')) + '\n' + cell(complete('1')) + '\n'
    const download = await exportModel(body, { 'Content-Type': 'text/csv' })
      .download({ kind: 'api_key', format: 'csv', selected_ids: ['1'] })
    expect(download.count).toBe('1')
    await expect(exportModel('wrong_header\n' + cell(complete('0')) + '\n', { 'Content-Type': 'text/csv' })
      .download({ kind: 'api_key', format: 'csv', filter: {} })).rejects.toMatchObject({ code: 'credential_export_invalid' })
  })
})
