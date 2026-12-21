// Characterization tests for buildProviderActionInput.
//
// These lock in the function's CURRENT behaviour (arch-feedback-loop
// Cycle 2, guard-first): every assertion below was checked against the
// implementation as extracted from AccountDetailPage. Notably
// `verify_security_key` / `restore_session` / `clear_authentication`
// throw today — that is a characterized gap, not a fix.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProviderActionInput } from './account-provider-input.ts'
import type { ProviderAuthResult } from '../control/provider-session-contracts'

function fixture(): ProviderAuthResult {
  return {
    request_key: 'req-1',
    challenge_token: 'tok-abc',
    challenge_revision: null,
    state: 'mfa',
    session: null,
    receipt: null,
    options: {
      auth_type: 'apple',
      trusted_device: false,
      sms: true,
      phones: [
        { id: 'p1', numeric: true, display: '+1 *** 01', mode: 'sms' },
        { id: 'p2', numeric: false, display: '+1 *** 02', mode: 'voice' },
      ],
      security_keys: [],
    },
    next_action: 'send_sms',
    durable: false,
  }
}

test('throws when no challenge has been read yet', () => {
  assert.throws(
    () => buildProviderActionInput('load_challenge', 'req-1', null, '', ''),
    /请先读取原认证挑战/,
  )
})

test('plain challenge actions carry only request_key/challenge_token/action', () => {
  for (const action of ['load_challenge', 'send_device_code', 'decline_trust', 'exchange_token', 'validate_session'] as const) {
    assert.deepEqual(
      buildProviderActionInput(action, 'req-1', fixture(), '', ''),
      { request_key: 'req-1', challenge_token: 'tok-abc', action },
    )
  }
})

test('verify_device_code trims the code', () => {
  assert.deepEqual(
    buildProviderActionInput('verify_device_code', 'req-1', fixture(), ' 123456 ', ''),
    { request_key: 'req-1', challenge_token: 'tok-abc', action: 'verify_device_code', code: '123456' },
  )
})

test('send_sms resolves the selected phone id and mode', () => {
  assert.deepEqual(
    buildProviderActionInput('send_sms', 'req-1', fixture(), '', 'p2'),
    { request_key: 'req-1', challenge_token: 'tok-abc', action: 'send_sms', phone_id: 'p2', mode: 'voice' },
  )
})

test('verify_sms adds the trimmed code to the selected phone', () => {
  assert.deepEqual(
    buildProviderActionInput('verify_sms', 'req-1', fixture(), ' 999 ', 'p1'),
    { request_key: 'req-1', challenge_token: 'tok-abc', action: 'verify_sms', phone_id: 'p1', mode: 'sms', code: '999' },
  )
})

test('sms actions throw when the phone is not in the challenge options', () => {
  assert.throws(
    () => buildProviderActionInput('send_sms', 'req-1', fixture(), '', 'nope'),
    /请选择服务器返回的电话号码/,
  )
  const noOptions = fixture()
  noOptions.options = null
  assert.throws(
    () => buildProviderActionInput('verify_sms', 'req-1', noOptions, '1', 'p1'),
    /请选择服务器返回的电话号码/,
  )
})

test('trust_browser confirms browser trust', () => {
  assert.deepEqual(
    buildProviderActionInput('trust_browser', 'req-1', fixture(), '', ''),
    { request_key: 'req-1', challenge_token: 'tok-abc', action: 'trust_browser', confirm_browser_trust: true },
  )
})

test('unsupported actions throw instead of building a bogus input', () => {
  for (const action of ['verify_security_key', 'restore_session', 'clear_authentication'] as const) {
    assert.throws(
      () => buildProviderActionInput(action, 'req-1', fixture(), '', ''),
      /此认证步骤尚不可在当前页面执行/,
    )
  }
})
