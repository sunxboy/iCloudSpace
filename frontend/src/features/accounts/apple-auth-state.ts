import { useState, type MutableRefObject } from 'react'
import type { AccountRecovery } from '../../control/account-recovery'
import type { ProviderAuthResult } from '../../control/provider-session-contracts'
import type { AppleAuthForm, AppleResumeIntent } from './apple-auth-modal'

export const emptyAppleForm = (): AppleAuthForm => ({ appleId: '', password: '', region: 'global', code: '', challengeId: '', flow: '' })

/** Modal/flow state for Apple auth: open/step/form/error/result and
 * phone/factor selection, plus the open/close/reset transitions.
 * The known-provider and resume-intent refs stay page-owned because
 * the page's run() guard and recovery banner read them too. */
export function useAppleAuthState(deps: {
  applePending: Extract<AccountRecovery, { kind: 'provider' }> | undefined
  knownProviderRef: MutableRefObject<AccountRecovery | null>
  intentRef: MutableRefObject<AppleResumeIntent>
  appleSession: { appleId: string; region: string } | null | undefined
  accountEmail: string | undefined
  busy: string
  querySaved: (original: AccountRecovery) => Promise<void>
}) {
  const { applePending, knownProviderRef, intentRef: intent, appleSession: apple, accountEmail, busy, querySaved } = deps
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<'login' | 'verification'>('login')
  const [form, setForm] = useState<AppleAuthForm>(emptyAppleForm)
  const [error, setError] = useState<unknown>(null)
  const [result, setResult] = useState<ProviderAuthResult | null>(null)
  const [phone, setPhone] = useState('')
  const [factor, setFactor] = useState<'device' | 'sms'>('device')
  // Scope-change reset (account/operator switch): clears open/error/
  // result/form only. Step/phone/factor intentionally survive, as in
  // the page effect this replaced — openApple re-derives step/form.
  function resetForScopeChange() {
    setOpen(false); setError(null); setResult(null); setForm(emptyAppleForm())
  }
  function openApple(next: AppleResumeIntent = null) {
    intent.current = next; setStep(applePending || knownProviderRef.current ? 'verification' : 'login'); setError(null)
    setForm({ appleId: apple?.appleId || accountEmail || '', password: '', region: apple?.region || 'global', code: '', challengeId: '', flow: '' }); if (!applePending && !knownProviderRef.current) { setResult(null); setStep('login') }; setOpen(true)
    if (applePending) void querySaved(applePending)
  }
  function closeApple() {
    if (busy) return
    setOpen(false); intent.current = null; setError(null)
    setForm(previous => ({ ...previous, password: '', code: '', challengeId: '', flow: '' }))
  }
  return {
    open, step, form, error, result, phone, factor,
    setOpen, setStep, setForm, setError, setResult, setPhone, setFactor,
    openApple, closeApple, resetForScopeChange,
    showError: (failure: unknown) => { setError(failure); setOpen(true) },
    backToLogin: () => { setStep('login'); setError(null); setForm(previous => ({ ...previous, password: '', code: '' })) },
    patchForm: (patch: Partial<AppleAuthForm>) => setForm(previous => ({ ...previous, ...patch })),
    changeFactor: (next: 'device' | 'sms') => { setFactor(next); setError(null); setForm(previous => ({ ...previous, code: '' })) },
    changePhone: (next: string) => { setPhone(next); setError(null); setForm(previous => ({ ...previous, code: '' })) },
  }
}

export type AppleAuthState = ReturnType<typeof useAppleAuthState>
