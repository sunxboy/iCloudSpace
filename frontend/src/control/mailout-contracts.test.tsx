// Characterization tests for mailout-contracts.ts (Cycle 11, test-first).
import { describe, expect, it } from 'vitest'
import { ContractError } from './contracts.ts'
import { decodeMailoutContext, decodeMailoutPreview, decodeMailoutSubmission, mailoutDraftInput, mailoutKey, mailoutText } from './mailout-contracts.ts'

function fieldOf(fn: () => unknown): string {
  try { fn() } catch (e) { if (e instanceof ContractError) return e.field; throw e }
  throw new Error('expected ContractError')
}

const draft = {
  recipient: 'a@example.com', subject: 'Hi', body: { format: 'text' as const, source: 'hello' },
  attachments: [{ filename: 'x.png', media_type: 'image/png', content_id: 'img1', inline: true, bytes: new Uint8Array([1, 2, 3]) }],
}

describe('mailoutDraftInput', () => {
  it('accepts a valid draft and base64-encodes attachments', () => {
    const out = mailoutDraftInput(draft)
    expect(out.recipient).toBe('a@example.com')
    expect(out.attachments[0].bytes).toBe(btoa('\x01\x02\x03'))
    expect(out.body).toEqual({ format: 'text', source: 'hello' })
  })
  it('rejects blank subject, empty body without attachments, bad filenames, duplicate cid, non-image inline', () => {
    expect(fieldOf(() => mailoutDraftInput({ ...draft, subject: '  ' }))).toBe('mailout_draft')
    expect(fieldOf(() => mailoutDraftInput({ ...draft, body: { format: 'text', source: ' ' }, attachments: [] }))).toBe('mailout_draft')
    expect(fieldOf(() => mailoutDraftInput({ ...draft, attachments: [{ ...draft.attachments[0], filename: '../x' }] }))).toBe('mailout_attachment')
    expect(fieldOf(() => mailoutDraftInput({ ...draft, attachments: [draft.attachments[0], { ...draft.attachments[0], filename: 'y.png' }] }))).toBe('mailout_attachment')
    expect(fieldOf(() => mailoutDraftInput({ ...draft, attachments: [{ ...draft.attachments[0], media_type: 'text/plain' }] }))).toBe('mailout_attachment')
    expect(fieldOf(() => mailoutDraftInput({ ...draft, attachments: [{ ...draft.attachments[0], content_id: 'cid:x' }] }))).toBe('mailout_cid')
  })
})

describe('mailoutText/Key/Preview', () => {
  it('rejects lone surrogates, oversize, required-empty', () => {
    expect(fieldOf(() => mailoutText('\ud800', 10))).toBe('mailout_unicode')
    expect(fieldOf(() => mailoutText('\udc00', 10))).toBe('mailout_unicode')
    expect(mailoutText('\ud83d\ude00', 10)).toBe('\ud83d\ude00')
    expect(fieldOf(() => mailoutText('abcd', 3))).toBe('mailout_text')
    expect(fieldOf(() => mailoutText('', 3, true))).toBe('mailout_text')
    expect(fieldOf(() => mailoutKey('bad key!', true))).toBe('mailout_key')
    expect(mailoutKey('ok.Key-1_2', true)).toBe('ok.Key-1_2')
  })
  it('decodes preview bounds', () => {
    expect(decodeMailoutPreview({ text: 't', html: 'h', attachments: 2 })).toEqual({ text: 't', html: 'h', attachments: 2 })
    expect(fieldOf(() => decodeMailoutPreview({ text: 't', html: 'h', attachments: 11 }))).toBe('mailout_preview')
  })
})

const submission = {
  key: 'k1', address_id: '7', state: 'finished', outcome: 'accepted', query_only: false,
  durable: true, code: '', fingerprint_version: 'v1',
}

describe('decodeMailoutSubmission/Context', () => {
  it('accepts finished/accepted and unknown/query_only, rejects mismatched tri-state', () => {
    expect(decodeMailoutSubmission(submission).outcome).toBe('accepted')
    expect(decodeMailoutSubmission({ ...submission, state: 'submitting', outcome: 'unknown', query_only: true, fingerprint_version: '' }).state).toBe('submitting')
    expect(fieldOf(() => decodeMailoutSubmission({ ...submission, state: 'submitting' }))).toBe('mailout_submission')
    expect(fieldOf(() => decodeMailoutSubmission({ ...submission, outcome: 'unknown', query_only: false }))).toBe('mailout_submission')
    expect(fieldOf(() => decodeMailoutSubmission({ ...submission, fingerprint_version: '' }))).toBe('mailout_fingerprint')
    expect(fieldOf(() => decodeMailoutSubmission({ ...submission, reference_id: 'r1' }))).toBe('mailout_reference')
    expect(decodeMailoutSubmission({ ...submission, reference_id: 'r1', reference_kind: 'incoming', diagnostic: { stage: 'send', attempts: 2, http_status: 503 } }).diagnostic?.attempts).toBe(2)
    expect(fieldOf(() => decodeMailoutSubmission({ ...submission, diagnostic: { stage: 'send', attempts: 4 } }))).toBe('mailout_diagnostic')
  })
  it('decodes context nullables and rejects query-only violations', () => {
    const ctx = {
      context_key: 'c1', address_id: '7', recipient: 'a@example.com', state: 'ready', ready: true,
      query_only: false, candidate_id: null, candidate_uid_validity: '42', seed_id: null,
      append_outcome: null, seed_outcome: 'accepted', reference_id: null, reference_kind: null, code: '',
    }
    expect(decodeMailoutContext(ctx).candidate_uid_validity).toBe('42')
    expect(fieldOf(() => decodeMailoutContext({ ...ctx, state: 'preparing' }))).toBe('mailout_context')
    expect(fieldOf(() => decodeMailoutContext({ ...ctx, candidate_uid_validity: '4294967296' }))).toBe('mailout_uid')
  })
})
