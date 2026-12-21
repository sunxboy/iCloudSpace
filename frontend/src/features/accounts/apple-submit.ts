import type { FormEvent, MutableRefObject } from 'react'
import type { AccountRecovery, AccountRecoveryInput, AccountRecoveryStore } from '../../control/account-recovery'
import type { ProviderAction, ProviderAuthResult } from '../../control/provider-session-contracts'
import type { ProviderSessionsModel } from '../../control/provider-sessions'
import { buildProviderActionInput } from '../account-provider-input'
import type { AppleResumeIntent } from './apple-auth-modal'
import type { AppleAuthState } from './apple-auth-state'
import { appleProviderFailure } from './apple-apply'
import { appleVerificationAction, nextAppleLoginAction } from './recovery'
import { newOperationKey } from './model'
import type { DetailRun } from './detail-operations'

/** Dispatch environment shared by submit/explicit actions: the
 * provider session client, the page run() guard, recovery-record
 * preparation, and the failure-disposition slice. */
export interface AppleSubmitEnv {
  id: string
  providerSessions: ProviderSessionsModel
  run: DetailRun
  prepareSaved: (input: AccountRecoveryInput) => AccountRecovery
  alive: (accountId: string) => boolean
  resume: (next: Exclude<AppleResumeIntent, null>) => Promise<void>
  busy: string
  applePending: Extract<AccountRecovery, { kind: 'provider' }> | undefined
  settleSaved: (original: AccountRecovery) => void
  intentRef: MutableRefObject<AppleResumeIntent>
}

type SubmitState = Pick<AppleAuthState, 'step' | 'form' | 'phone' | 'factor' | 'result' | 'setError' | 'setForm'>
type ApplyApple = (result: ProviderAuthResult, original: AccountRecovery) => Promise<AppleResumeIntent>

/** Login -> MFA submit loop. Each dispatched step prepares its
 * recovery record first; an unknown outcome is left queryable via
 * appleProviderFailure and never auto-retried. */
export async function submitApple(env: AppleSubmitEnv, state: SubmitState, apply: ApplyApple, event: FormEvent) {
  const { id, alive } = env
  const appleAction = appleVerificationAction(state.result, state.factor)
  event.preventDefault(); if (env.busy || env.applePending || state.step === 'verification' && appleAction === 'trust_browser') return
  if (state.step === 'login' && !state.form.password) { state.setError(new Error('请填写 Apple 账户密码。')); return }
  const action = state.step === 'login' ? 'login' : appleAction
  if (!action) return
  if ((action === 'verify_device_code' || action === 'verify_sms') && !/^\d{6}$/.test(state.form.code.trim())) { state.setError(new Error('请输入 6 位数字验证码。')); return }
  if (action === 'verify_security_key') { state.setError(new Error('Apple 原站硬件安全密钥交接尚未完成，请勿将此流程视为成功。')); return }
  let resumeIntent: AppleResumeIntent = null
  state.setError(null)
  await env.run('apple-auth', async () => {
    let nextStep: ProviderAction | null = action
    let current = state.result
    try {
      while (nextStep && alive(id)) {
        const request_key = newOperationKey('apple')
        const body = nextStep === 'login' ? null : buildProviderActionInput(nextStep, request_key, current, state.form.code, state.phone)
        const original = env.prepareSaved({ kind: 'provider', source_id: id, action: nextStep, request_key })
        try {
          const response = body === null ? await env.providerSessions.login(id, { request_key, password: state.form.password }) : await env.providerSessions.action(id, body)
          if (!alive(id)) return
          current = response.result
          resumeIntent = await apply(current, original)
          nextStep = nextAppleLoginAction(current)
        } catch (failure) { appleProviderFailure(env, original, failure); throw failure }
      }
    } finally { if (alive(id)) state.setForm(previous => ({ ...previous, password: '', code: '' })) }
  }, state.setError)
  if (resumeIntent && alive(id)) await env.resume(resumeIntent)
}

export async function explicitAppleAction(
  env: AppleSubmitEnv, state: SubmitState, apply: ApplyApple,
  action: 'send_device_code' | 'send_sms' | 'trust_browser' | 'decline_trust',
) {
  const { id, alive } = env
  const appleAction = appleVerificationAction(state.result, state.factor)
  if (env.applePending || env.busy || (action === 'trust_browser' || action === 'decline_trust') && appleAction !== 'trust_browser') return
  const request_key = newOperationKey('apple')
  let resumeIntent: AppleResumeIntent = null
  state.setError(null)
  await env.run(action, async () => { const body = buildProviderActionInput(action, request_key, state.result, state.form.code, state.phone), original = env.prepareSaved({ kind: 'provider', source_id: id, action, request_key }); try { const response = await env.providerSessions.action(id, body); if (alive(id)) resumeIntent = await apply(response.result, original) } catch (failure) { appleProviderFailure(env, original, failure); throw failure } }, state.setError)
  if (resumeIntent && alive(id)) await env.resume(resumeIntent)
}

/** Expired-flow restart: query every saved provider record first;
 * only records matching this expired challenge are archived, any
 * other live record aborts the restart for separate reconciliation. */
export interface AppleRestartEnv {
  id: string
  run: DetailRun
  alive: (accountId: string) => boolean
  recoveryStore: AccountRecoveryStore | null
  queryProviderRecord: (record: AccountRecovery) => Promise<{ kind: 'provider'; result: ProviderAuthResult }>
  knownProviderRef: MutableRefObject<AccountRecovery | null>
  intentRef: MutableRefObject<AppleResumeIntent>
  refreshSavedRecovery: () => void
}

type RestartState = Pick<AppleAuthState, 'result' | 'setResult' | 'setError' | 'setStep' | 'setForm'>

export async function restartExpiredApple(env: AppleRestartEnv, state: RestartState) {
  const { id, alive, recoveryStore } = env
  if (!state.result || state.result.state !== 'expired' || !recoveryStore) return
  const token = state.result.challenge_token
  await env.run('apple-restart', async () => {
    for (const record of recoveryStore.read(id)) {
      if (record.kind !== 'provider') continue
      const query = await env.queryProviderRecord(record)
      if (!alive(id)) return
      if (query.result.challenge_token !== token || query.result.state !== 'expired' || !query.result.durable) {
        throw new Error('还有另一笔认证请求需要单独核对。')
      }
      recoveryStore.archiveExpiredProvider(record, query.result)
    }
    env.knownProviderRef.current = null; env.intentRef.current = null; state.setResult(null); state.setError(null); state.setStep('login')
    state.setForm(previous => ({ ...previous, password: '', code: '' })); env.refreshSavedRecovery()
  }, state.setError, true)
}
