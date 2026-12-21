// Characterization tests for recovery.ts disposition / receipt helpers
// (Cycle 12 breadth, written before splitting appleReceiptMessage).
// Tri-state semantics: pending = query original, continue = live MFA
// flow, terminal = settled.
import { describe, expect, it } from 'vitest'
import {
  appleReceiptMessage, appleVerificationAction, deviceDispatchAccepted,
  nextAppleLoginAction, providerRecoveryDisposition,
} from './recovery.ts'

const result = (over: Record<string, unknown> = {}) => ({
  request_key: 'req-1', state: 'complete', durable: true, next_action: '',
  options: null,
  receipt: {
    action: 'login', prepared: false, outcome: 'accepted',
    error_code: '', provider_code: '', http_status: 200, request_key: 'req-1',
  },
  ...over,
}) as never
const receipt = (over: Record<string, unknown> = {}) => ({
  action: 'login', prepared: false, outcome: 'accepted',
  error_code: '', provider_code: '', http_status: 200, request_key: 'req-1',
  ...over,
})

describe('providerRecoveryDisposition', () => {
  it('is pending without a durable settled receipt', () => {
    expect(providerRecoveryDisposition(result({ durable: false }))).toBe('pending')
    expect(providerRecoveryDisposition(result({ receipt: null }))).toBe('pending')
    expect(providerRecoveryDisposition(result({ receipt: receipt({ prepared: true }) }))).toBe('pending')
    expect(providerRecoveryDisposition(result({ receipt: receipt({ outcome: 'unknown' }) }))).toBe('pending')
  })
  it('continues a live MFA or password flow, else terminal', () => {
    expect(providerRecoveryDisposition(result({ state: 'mfa' }))).toBe('continue')
    expect(providerRecoveryDisposition(result({ state: 'password', next_action: 'load_challenge' }))).toBe('continue')
    expect(providerRecoveryDisposition(result({ state: 'password' }))).toBe('terminal')
    expect(providerRecoveryDisposition(result())).toBe('terminal')
  })
})

describe('appleVerificationAction', () => {
  it('returns empty when not continuing', () => {
    expect(appleVerificationAction(null, 'device')).toBe('')
    expect(appleVerificationAction(result(), 'device')).toBe('')
  })
  it('prefers SMS when selected or no trusted device, else device', () => {
    const options = { sms: true, phones: [{ id: 'p1' }], trusted_device: true, security_keys: [] }
    expect(appleVerificationAction(result({ state: 'mfa', options, receipt: receipt({ action: 'load_challenge' }) }), 'sms')).toBe('verify_sms')
    expect(appleVerificationAction(result({ state: 'mfa', options, receipt: receipt({ action: 'load_challenge' }) }), 'device')).toBe('verify_device_code')
    const noTrusted = { ...options, trusted_device: false }
    expect(appleVerificationAction(result({ state: 'mfa', options: noTrusted, receipt: receipt({ action: 'load_challenge' }) }), 'device')).toBe('verify_sms')
  })
  it('falls back to security key then load_challenge, honoring next_action', () => {
    const keys = { sms: false, phones: [], trusted_device: false, security_keys: [{ id: 'k1' }] }
    expect(appleVerificationAction(result({ state: 'mfa', options: keys, receipt: receipt({ action: 'load_challenge' }) }), 'device')).toBe('verify_security_key')
    expect(appleVerificationAction(result({ state: 'mfa', options: { ...keys, security_keys: [] }, receipt: receipt({ action: 'load_challenge' }) }), 'device')).toBe('load_challenge')
    expect(appleVerificationAction(result({ state: 'mfa', next_action: 'trust_browser' }), 'device')).toBe('trust_browser')
  })
})

describe('nextAppleLoginAction / deviceDispatchAccepted', () => {
  it('only advances on an accepted durable receipt', () => {
    expect(nextAppleLoginAction(result({ state: 'mfa', next_action: 'load_challenge' }))).toBe('load_challenge')
    const trusted = { sms: false, phones: [], trusted_device: true, security_keys: [] }
    expect(nextAppleLoginAction(result({ state: 'mfa', next_action: 'verify_device_code', options: trusted }))).toBe('send_device_code')
    expect(nextAppleLoginAction(result({ state: 'complete', next_action: 'load_challenge' }))).toBeNull()
    expect(nextAppleLoginAction(result({ durable: false, state: 'mfa', next_action: 'load_challenge' }))).toBeNull()
  })
  it('accepts device dispatch on accepted or apple_rejected 202', () => {
    const sent = (over: Record<string, unknown>) =>
      result({ receipt: receipt({ action: 'send_device_code', ...over }) })
    expect(deviceDispatchAccepted(sent({}))).toBe(true)
    expect(deviceDispatchAccepted(sent({ outcome: 'rejected', error_code: 'apple_rejected', http_status: 202 }))).toBe(true)
    expect(deviceDispatchAccepted(sent({ outcome: 'rejected', error_code: 'apple_rejected', http_status: 400 }))).toBe(false)
    expect(deviceDispatchAccepted(null)).toBe(false)
  })
})

describe('appleReceiptMessage', () => {
  it('asks to query the original when receipt is missing or unknown', () => {
    expect(appleReceiptMessage(result({ receipt: null }), '登录')).toContain('没有可核对的回执')
    expect(appleReceiptMessage(result({ receipt: receipt({ outcome: 'unknown' }) }), '登录')).toContain('结果待确认')
  })
  it('is empty for accepted, expired/failed states called out', () => {
    expect(appleReceiptMessage(result(), '登录')).toBe('')
    expect(appleReceiptMessage(result({ state: 'expired' }), '登录')).toContain('已过期')
    expect(appleReceiptMessage(result({ state: 'failed' }), '登录')).toContain('未完成')
  })
  it('maps rejection causes in priority order', () => {
    const rejected = (over: Record<string, unknown>) =>
      result({ receipt: receipt({ outcome: 'rejected', ...over }) })
    expect(appleReceiptMessage(rejected({ outcome: 'not_sent' }), '登录')).toContain('尚未发出')
    expect(appleReceiptMessage(rejected({ provider_code: 'PRINCIPAL_MISMATCH' }), '登录')).toContain('身份与当前主号不匹配')
    expect(appleReceiptMessage(rejected({ http_status: 429 }), '登录')).toContain('限制了请求次数')
    expect(appleReceiptMessage(rejected({ action: 'verify_sms' }), '验证')).toContain('六位验证码')
    expect(appleReceiptMessage(rejected({ action: 'login' }), '登录')).toContain('核对账户、密码')
    expect(appleReceiptMessage(rejected({ action: 'exchange_token' }), '登录')).toContain('未能建立登录会话')
  })
})
