import { useState, type ComponentProps, type Dispatch, type FormEvent, type MutableRefObject, type SetStateAction } from 'react'
import type { AccountRecovery, AccountRecoveryInput, AccountRecoveryStore } from '../../control/account-recovery'
import type { HMEReconciliation } from '../../control/hme-contracts'
import type { ProviderAction, ProviderAuthResult } from '../../control/provider-session-contracts'
import type { ProviderSessionsModel } from '../../control/provider-sessions'
import { ControlError } from '../../transport'
import { ReceiptError } from '../../lib/feedback'
import { buildProviderActionInput } from '../account-provider-input'
import type { AppleAuthModal, AppleAuthForm, AppleResumeIntent } from './apple-auth-modal'
import { newOperationKey } from './model'
import {
  appleReceiptError, appleVerificationAction,
  nextAppleLoginAction, providerLabels, providerRecoveryDisposition,
  sameAccountRecovery, type Recovery,
} from './recovery'

type Intent = AppleResumeIntent

const appleInvalid = (error: unknown) => error instanceof ControlError && ['PROVIDER_LOGIN_REQUIRED', 'HME_LOGIN_REQUIRED'].includes(error.code)
const emptyForm = (): AppleAuthForm => ({ appleId: '', password: '', region: 'global', code: '', challengeId: '', flow: '' })

/** Apple-auth flow for the account detail page (Cycle 6 extraction).
 * Owns the modal state (open/step/form/error/result), phone/factor
 * selection, the login -> MFA submit loop, explicit verification
 * actions, expired-flow restart, and applyApple's recovery-record
 * disposition handling (pending = query the original, never
 * resubmit; continue = keep the query pointer; terminal = settle).
 * The page injects its run() guard, recovery-record helpers,
 * liveness check and resume callbacks once; the known-provider and
 * resume-intent refs stay page-owned because the page's run() guard
 * and recovery banner read them too. */
export function useAppleAuth(deps: {
  accountId: string
  providerSessions: ProviderSessionsModel
  appleSession: { appleId: string; region: string } | null | undefined
  accountEmail: string | undefined
  busy: string
  blocked: boolean
  applePending: Extract<AccountRecovery, { kind: 'provider' }> | undefined
  inFlightRecord: AccountRecovery | null
  knownProviderRef: MutableRefObject<AccountRecovery | null>
  intentRef: MutableRefObject<Intent>
  run: (name: string, operation: () => Promise<void>, failure?: (error: unknown) => void, queryOnly?: boolean, knownAuthResume?: boolean) => Promise<boolean>
  prepareSaved: (input: AccountRecoveryInput) => AccountRecovery
  settleSaved: (original: AccountRecovery) => void
  alive: (accountId: string) => boolean
  refreshSavedRecovery: () => void
  querySaved: (original: AccountRecovery) => Promise<void>
  resume: (next: Exclude<Intent, null>) => Promise<void>
  onRefresh: () => Promise<unknown>
  toast: (message: string, tone?: 'success' | 'error' | 'info') => void
  setActionError: Dispatch<SetStateAction<unknown>>
  setRecovery: Dispatch<SetStateAction<Recovery | null>>
  setSummary: Dispatch<SetStateAction<HMEReconciliation | null>>
  recoveryStore: AccountRecoveryStore | null
  queryProviderRecord: (record: AccountRecovery) => Promise<{ kind: 'provider'; result: ProviderAuthResult }>
}) {
  const {
    accountId: id, providerSessions, appleSession: apple, accountEmail,
    busy, blocked, applePending, inFlightRecord, knownProviderRef,
    intentRef: intent, run, prepareSaved, settleSaved, alive,
    refreshSavedRecovery, querySaved, resume, onRefresh, toast,
    setActionError, setRecovery, setSummary, recoveryStore,
    queryProviderRecord,
  } = deps
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<'login' | 'verification'>('login')
  const [form, setForm] = useState<AppleAuthForm>(emptyForm)
  const [error, setError] = useState<unknown>(null)
  const [result, setResult] = useState<ProviderAuthResult | null>(null)
  const [phone, setPhone] = useState('')
  const [factor, setFactor] = useState<'device' | 'sms'>('device')
  // Scope-change reset (account/operator switch): clears open/error/
  // result/form only. Step/phone/factor intentionally survive, as in
  // the page effect this replaced — openApple re-derives step/form.
  function resetForScopeChange() {
    setOpen(false); setError(null); setResult(null); setForm(emptyForm())
  }
  function openApple(next: Intent = null) {
    intent.current = next; setStep(applePending || knownProviderRef.current ? 'verification' : 'login'); setError(null)
    setForm({ appleId: apple?.appleId || accountEmail || '', password: '', region: apple?.region || 'global', code: '', challengeId: '', flow: '' }); if (!applePending && !knownProviderRef.current) { setResult(null); setStep('login') }; setOpen(true)
    if (applePending) void querySaved(applePending)
  }
  function closeApple() {
    if (busy) return
    setOpen(false); intent.current = null; setError(null)
    setForm(previous => ({ ...previous, password: '', code: '', challengeId: '', flow: '' }))
  }
  function appleFailure(failure: unknown, next: Intent) { if (appleInvalid(failure)) openApple(next); else setActionError(failure) }
  function providerFailure(original: AccountRecovery, failure: unknown) {
    if (!alive(id)) return
    if (failure instanceof ControlError && failure.outcome === 'not_sent') settleSaved(original)
    else intent.current = null
  }
  async function applyApple(nextResult: ProviderAuthResult, original: AccountRecovery, fromQuery = false): Promise<Intent> {
    if (!alive(id) || original.kind !== 'provider') return null
    setResult(nextResult)
    setStep(nextResult.state === 'failed' || nextResult.state === 'expired' || nextResult.state === 'password' && !nextResult.next_action ? 'login' : 'verification')
    if (nextResult.next_action === 'verify_sms' || nextResult.next_action === 'verify_device_code') {
      setFactor(nextResult.next_action === 'verify_sms' ? 'sms' : 'device')
    }
    setPhone(previous => nextResult.options?.phones.some(p => p.id === previous) ? previous : nextResult.options?.phones[0]?.id || '')
    if (fromQuery) intent.current = null
    const disposition = providerRecoveryDisposition(nextResult)
    setError(appleReceiptError(nextResult, providerLabels[original.action]))
    const previous = knownProviderRef.current
    if (previous && !sameAccountRecovery(previous, original) && nextResult.durable && nextResult.receipt) settleSaved(previous)
    if (disposition === 'pending') { intent.current = null; knownProviderRef.current = null; setOpen(true); refreshSavedRecovery(); return null }
    if (disposition === 'continue') { knownProviderRef.current = original; setOpen(true); refreshSavedRecovery() }
    else { settleSaved(original); knownProviderRef.current = null; refreshSavedRecovery() }
    if (original.action === 'clear_authentication' && nextResult.receipt?.outcome === 'accepted') {
      setOpen(false); setRecovery(null); setSummary(null); await onRefresh(); return null
    }
    if (nextResult.state === 'complete' && nextResult.session?.authenticated && nextResult.durable && nextResult.receipt?.outcome === 'accepted') {
      const resumeIntent = fromQuery ? null : intent.current; intent.current = null; setOpen(false); setRecovery(null); await onRefresh(); if (alive(id)) toast('Apple 会话已确认。', 'success'); return resumeIntent
    }
    return null
  }
  async function submitApple(event: FormEvent) {
    event.preventDefault(); if (busy || applePending || step === 'verification' && appleAction === 'trust_browser') return
    if (step === 'login' && !form.password) { setError(new Error('请填写 Apple 账户密码。')); return }
    const action = step === 'login' ? 'login' : appleAction
    if (!action) return
    if ((action === 'verify_device_code' || action === 'verify_sms') && !/^\d{6}$/.test(form.code.trim())) { setError(new Error('请输入 6 位数字验证码。')); return }
    if (action === 'verify_security_key') { setError(new Error('Apple 原站硬件安全密钥交接尚未完成，请勿将此流程视为成功。')); return }
    let resumeIntent: Intent = null
    setError(null)
    await run('apple-auth', async () => {
      let nextStep: ProviderAction | null = action
      let current = result
      try {
        while (nextStep && alive(id)) {
          const request_key = newOperationKey('apple')
          const body = nextStep === 'login' ? null : buildProviderActionInput(nextStep, request_key, current, form.code, phone)
          const original = prepareSaved({ kind: 'provider', source_id: id, action: nextStep, request_key })
          try {
            const response = body === null ? await providerSessions.login(id, { request_key, password: form.password }) : await providerSessions.action(id, body)
            if (!alive(id)) return
            current = response.result
            resumeIntent = await applyApple(current, original)
            nextStep = nextAppleLoginAction(current)
          } catch (failure) { providerFailure(original, failure); throw failure }
        }
      } finally { if (alive(id)) setForm(previous => ({ ...previous, password: '', code: '' })) }
    }, setError)
    if (resumeIntent && alive(id)) await resume(resumeIntent)
  }
  async function explicitAppleAction(action: 'send_device_code' | 'send_sms' | 'trust_browser' | 'decline_trust') {
    if (applePending || busy || (action === 'trust_browser' || action === 'decline_trust') && appleAction !== 'trust_browser') return
    const request_key = newOperationKey('apple')
    let resumeIntent: Intent = null
    setError(null)
    await run(action, async () => { const body = buildProviderActionInput(action, request_key, result, form.code, phone), original = prepareSaved({ kind: 'provider', source_id: id, action, request_key }); try { const response = await providerSessions.action(id, body); if (alive(id)) resumeIntent = await applyApple(response.result, original) } catch (failure) { providerFailure(original, failure); throw failure } }, setError)
    if (resumeIntent && alive(id)) await resume(resumeIntent)
  }
  async function queryApple() { if (applePending) { setError(null); await querySaved(applePending) } }
  async function restartExpiredApple() {
    if (!result || result.state !== 'expired' || !recoveryStore) return
    const token = result.challenge_token
    await run('apple-restart', async () => {
      for (const record of recoveryStore.read(id)) {
        if (record.kind !== 'provider') continue
        const query = await queryProviderRecord(record)
        if (!alive(id)) return
        if (query.result.challenge_token !== token || query.result.state !== 'expired' || !query.result.durable) {
          throw new Error('还有另一笔认证请求需要单独核对。')
        }
        recoveryStore.archiveExpiredProvider(record, query.result)
      }
      knownProviderRef.current = null; intent.current = null; setResult(null); setError(null); setStep('login')
      setForm(previous => ({ ...previous, password: '', code: '' })); refreshSavedRecovery()
    }, setError, true)
  }
  const receiptError = error instanceof ReceiptError
  const appleErrorTitle = receiptError && result?.receipt ? ({
    login: 'Apple 登录未完成', verify_device_code: '设备验证码未通过', verify_sms: '短信验证码未通过',
    send_device_code: '设备验证码发送未确认', send_sms: '短信发送未完成', trust_browser: '浏览器信任未完成',
    exchange_token: '登录会话未建立',
  } as Partial<Record<ProviderAction, string>>)[result.receipt.action] : undefined
  const appleAction = appleVerificationAction(result, factor)
  const submittingApple = busy === 'apple-auth'
  const appleLoadingLabel = inFlightRecord?.kind === 'provider' ? '正在' + providerLabels[inFlightRecord.action] + '…' : '正在登录…'
  const appleActionLabel = appleAction && providerLabels[appleAction] || (appleAction === 'verify_security_key' ? '验证安全密钥' : 'Apple 认证')
  const choosingTrust = step === 'verification' && appleAction === 'trust_browser'
  const progressStep = inFlightRecord?.kind === 'provider' && busy ? inFlightRecord.action : null
  const appleNeedsCode = step === 'verification' && (appleAction === 'verify_device_code' || appleAction === 'verify_sms')
  const modalProps: ComponentProps<typeof AppleAuthModal> = {
    open, applePending, appleResult: result, blocked, busy, inFlightRecord,
    intent: intent.current, appleStep: step, appleForm: form, appleError: error,
    phone, factor, appleAction, appleActionLabel, appleLoadingLabel,
    choosingTrust, progressStep, appleNeedsCode, appleErrorTitle,
    submittingApple, receiptError,
    onClose: closeApple,
    onSubmit: event => void submitApple(event),
    onExplicitAction: action => void explicitAppleAction(action),
    onQuerySaved: () => void queryApple(),
    onRestartExpired: () => void restartExpiredApple(),
    onBackToLogin: () => { setStep('login'); setError(null); setForm(previous => ({ ...previous, password: '', code: '' })) },
    onFormChange: patch => setForm(previous => ({ ...previous, ...patch })),
    onFactorChange: next => { setFactor(next); setError(null); setForm(previous => ({ ...previous, code: '' })) },
    onPhoneChange: next => { setPhone(next); setError(null); setForm(previous => ({ ...previous, code: '' })) },
  }
  return { open, openApple, appleFailure, applyApple, resetForScopeChange, modalProps,
    showError: (failure: unknown) => { setError(failure); setOpen(true) } }
}
