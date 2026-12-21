// Characterization fences for AppleAuthModal sections (Cycle 21:
// grouped props + section extraction). Assertions pin titles,
// pending query-only behaviour, trust choice, code entry and the
// expired-restart path.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { AppleAuthModal, type AppleAuthActions, type AppleAuthDialog, type AppleAuthFlow, type AppleAuthInput } from './apple-auth-modal'
import type { ProviderAction, ProviderAuthResult } from '../../control/provider-session-contracts'

afterEach(cleanup)

const form = { appleId: 'user@icloud.com', password: '', region: 'global', code: '', challengeId: '', flow: '' }

function result(action: ProviderAction, overrides: Partial<ProviderAuthResult> = {}): ProviderAuthResult {
  return {
    request_key: 'apple_1', challenge_token: 'tok', challenge_revision: null,
    state: 'mfa', session: null,
    receipt: {
      request_key: 'apple_1', action, outcome: 'accepted', error_code: '',
      prepared: false, started_at: '2026-12-06T00:00:00Z', finished_at: '2026-12-06T00:00:00Z',
    },
    options: null, next_action: 'verify_device_code', durable: true, ...overrides,
  }
}

function renderModal(overrides: {
  dialog?: Partial<AppleAuthDialog>; flow?: Partial<AppleAuthFlow>
  input?: Partial<AppleAuthInput>; actions?: Partial<AppleAuthActions>
} = {}) {
  const dialog: AppleAuthDialog = { open: true, blocked: false, busy: '', onClose: vi.fn(), ...overrides.dialog }
  const flow: AppleAuthFlow = {
    pending: undefined, result: null, inFlight: null, intent: null,
    step: 'login', error: null, factor: 'device', ...overrides.flow,
  }
  const input: AppleAuthInput = {
    form, phone: '', onFormChange: vi.fn(), onFactorChange: vi.fn(), onPhoneChange: vi.fn(),
    ...overrides.input,
  }
  const actions: AppleAuthActions = {
    onSubmit: vi.fn(), onExplicitAction: vi.fn(), onQuerySaved: vi.fn(),
    onRestartExpired: vi.fn(), onBackToLogin: vi.fn(), ...overrides.actions,
  }
  render(<AppleAuthModal dialog={dialog} flow={flow} input={input} actions={actions} />)
  return { dialog, flow, input, actions }
}

const pending = { kind: 'provider', source_id: '1', action: 'login', request_key: 'apple_1', version: 1, control_base: '/admin', operator_id: '7' } as const

describe('AppleAuthModal characterization', () => {
  it('login step shows password fields and continue', () => {
    renderModal()
    expect(screen.getAllByText('登录 Apple 账户').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Apple 账户密码')).toBeTruthy()
    expect(screen.getByRole('button', { name: '继续' })).toBeTruthy()
  })

  it('pending record is query-only: no submit, query original offered', () => {
    const { actions } = renderModal({ flow: { pending, step: 'verification' } })
    expect(screen.getAllByText('核对 Apple 登录').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '继续' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apple 认证' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查询原认证结果' }))
    expect(actions.onQuerySaved).toHaveBeenCalledTimes(1)
    expect(actions.onSubmit).not.toHaveBeenCalled()
  })

  it('expired pending result offers keep-receipt restart', () => {
    const { actions } = renderModal({
      flow: { pending, result: result('login', { state: 'expired' }), step: 'verification' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保留回执并重新登录' }))
    expect(actions.onRestartExpired).toHaveBeenCalledTimes(1)
  })

  it('trust choice offers decline and trust explicit actions, no submit', () => {
    const { actions } = renderModal({
      flow: { step: 'verification', result: result('verify_device_code', { next_action: 'trust_browser' }) },
    })
    expect(screen.getAllByText('要信任此登录环境吗？').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '仅本次登录' }))
    expect(actions.onExplicitAction).toHaveBeenCalledWith('decline_trust')
    fireEvent.click(screen.getByRole('button', { name: '信任此登录环境' }))
    expect(actions.onExplicitAction).toHaveBeenCalledWith('trust_browser')
  })

  it('device code step shows code field, resend and back-to-login', () => {
    const { actions } = renderModal({
      flow: {
        step: 'verification',
        result: result('send_device_code', {
          options: { auth_type: 'hsa2', trusted_device: true, sms: false, phones: [], security_keys: [] },
        }),
      },
    })
    expect(screen.getAllByText('输入设备验证码').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('6 位验证码')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新发送设备验证码' }))
    expect(actions.onExplicitAction).toHaveBeenCalledWith('send_device_code')
    fireEvent.click(screen.getByRole('button', { name: '返回登录' }))
    expect(actions.onBackToLogin).toHaveBeenCalledTimes(1)
  })

  it('intent note names the resumed action', () => {
    renderModal({ flow: { intent: 'sync-aliases' } })
    expect(screen.getByText(/同步隐私邮箱目录/)).toBeTruthy()
  })
})
