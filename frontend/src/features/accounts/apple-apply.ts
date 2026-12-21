import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { AccountRecovery } from '../../control/account-recovery'
import type { HMEReconciliation } from '../../control/hme-contracts'
import type { ProviderAuthResult } from '../../control/provider-session-contracts'
import { ControlError } from '../../transport'
import type { AppleResumeIntent } from './apple-auth-modal'
import type { AppleAuthState } from './apple-auth-state'
import {
  appleReceiptError, providerLabels, providerRecoveryDisposition,
  sameAccountRecovery, type Recovery,
} from './recovery'

/** Page/recovery environment applyApple needs: liveness, the
 * recovery-record disposition helpers, and the page setters a
 * completed/cleared session drives. */
export interface AppleApplyEnv {
  id: string
  alive: (accountId: string) => boolean
  knownProviderRef: MutableRefObject<AccountRecovery | null>
  intentRef: MutableRefObject<AppleResumeIntent>
  settleSaved: (original: AccountRecovery) => void
  refreshSavedRecovery: () => void
  onRefresh: () => Promise<unknown>
  toast: (message: string, tone?: 'success' | 'error' | 'info') => void
  setRecovery: Dispatch<SetStateAction<Recovery | null>>
  setSummary: Dispatch<SetStateAction<HMEReconciliation | null>>
}

type ApplyState = Pick<AppleAuthState, 'setResult' | 'setStep' | 'setFactor' | 'setPhone' | 'setError' | 'setOpen'>

/** Apply one provider result: derive step/factor/phone, then handle
 * the recovery-record disposition (pending = query the original,
 * never resubmit; continue = keep the query pointer; terminal =
 * settle). Returns the resume intent only on a confirmed complete
 * session that was not itself a query. */
export async function applyAppleResult(
  env: AppleApplyEnv, state: ApplyState,
  nextResult: ProviderAuthResult, original: AccountRecovery, fromQuery = false,
): Promise<AppleResumeIntent> {
  const { id, alive, knownProviderRef, intentRef: intent } = env
  if (!alive(id) || original.kind !== 'provider') return null
  state.setResult(nextResult)
  state.setStep(nextResult.state === 'failed' || nextResult.state === 'expired' || nextResult.state === 'password' && !nextResult.next_action ? 'login' : 'verification')
  if (nextResult.next_action === 'verify_sms' || nextResult.next_action === 'verify_device_code') {
    state.setFactor(nextResult.next_action === 'verify_sms' ? 'sms' : 'device')
  }
  state.setPhone(previous => nextResult.options?.phones.some(p => p.id === previous) ? previous : nextResult.options?.phones[0]?.id || '')
  if (fromQuery) intent.current = null
  const disposition = providerRecoveryDisposition(nextResult)
  state.setError(appleReceiptError(nextResult, providerLabels[original.action]))
  const previous = knownProviderRef.current
  if (previous && !sameAccountRecovery(previous, original) && nextResult.durable && nextResult.receipt) env.settleSaved(previous)
  if (disposition === 'pending') { intent.current = null; knownProviderRef.current = null; state.setOpen(true); env.refreshSavedRecovery(); return null }
  if (disposition === 'continue') { knownProviderRef.current = original; state.setOpen(true); env.refreshSavedRecovery() }
  else { env.settleSaved(original); knownProviderRef.current = null; env.refreshSavedRecovery() }
  if (original.action === 'clear_authentication' && nextResult.receipt?.outcome === 'accepted') {
    state.setOpen(false); env.setRecovery(null); env.setSummary(null); await env.onRefresh(); return null
  }
  if (nextResult.state === 'complete' && nextResult.session?.authenticated && nextResult.durable && nextResult.receipt?.outcome === 'accepted') {
    const resumeIntent = fromQuery ? null : intent.current; intent.current = null; state.setOpen(false); env.setRecovery(null); await env.onRefresh(); if (alive(id)) env.toast('Apple 会话已确认。', 'success'); return resumeIntent
  }
  return null
}

/** A dispatched provider action failed in transport: a definitive
 * not_sent settles the saved record; anything else (unknown) keeps
 * it queryable and drops only the resume intent — never resubmits. */
export function appleProviderFailure(
  env: Pick<AppleApplyEnv, 'id' | 'alive' | 'settleSaved' | 'intentRef'>,
  original: AccountRecovery, failure: unknown,
) {
  if (!env.alive(env.id)) return
  if (failure instanceof ControlError && failure.outcome === 'not_sent') env.settleSaved(original)
  else env.intentRef.current = null
}
