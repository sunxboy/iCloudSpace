// Pure builder for Apple-login provider action inputs.
//
// Extracted from AccountDetailPage (arch-feedback-loop Cycle 2) so it
// can be unit-tested without rendering the component. Previously a
// closure over the component's `appleForm.code` / `phone` state; now
// every input is an explicit parameter. Behaviour is unchanged: the
// function is moved verbatim, including the cases it cannot build
// (`verify_security_key` has no assertion input path and throws, as
// before — see account-provider-input.test.ts).
import type { ProviderAction, ProviderActionInput, ProviderAuthResult } from '../control/provider-session-contracts'

export function buildProviderActionInput(action: Exclude<ProviderAction, 'login'>, request_key: string, current: ProviderAuthResult | null, code: string, phone: string): ProviderActionInput {
  if (!current) throw new Error('请先读取原认证挑战。')
  const common = { request_key, challenge_token: current.challenge_token }
  if (action === 'verify_device_code') return { ...common, action, code: code.trim() }
  const selected = current.options?.phones.find(p => p.id === phone)
  if (action === 'send_sms' || action === 'verify_sms') { if (!selected) throw new Error('请选择服务器返回的电话号码。'); return action === 'send_sms' ? { ...common, action, phone_id: selected.id, mode: selected.mode } : { ...common, action, phone_id: selected.id, mode: selected.mode, code: code.trim() } }
  if (action === 'trust_browser') return { ...common, action, confirm_browser_trust: true }
  if (action === 'load_challenge' || action === 'send_device_code' || action === 'decline_trust' || action === 'exchange_token' || action === 'validate_session') return { ...common, action }
  throw new Error('此认证步骤尚不可在当前页面执行。')
}
