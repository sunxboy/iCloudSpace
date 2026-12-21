import type { ComponentProps, Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { AccountRecovery, AccountRecoveryInput, AccountRecoveryStore } from '../../control/account-recovery'
import type { HMEReconciliation } from '../../control/hme-contracts'
import type { ProviderAuthResult } from '../../control/provider-session-contracts'
import type { ProviderSessionsModel } from '../../control/provider-sessions'
import { ControlError } from '../../transport'
import type { AppleAuthModal, AppleResumeIntent } from './apple-auth-modal'
import { useAppleAuthState } from './apple-auth-state'
import { applyAppleResult } from './apple-apply'
import { explicitAppleAction, restartExpiredApple, submitApple } from './apple-submit'
import type { DetailRun } from './detail-operations'
import type { Recovery } from './recovery'

const appleInvalid = (error: unknown) => error instanceof ControlError && ['PROVIDER_LOGIN_REQUIRED', 'HME_LOGIN_REQUIRED'].includes(error.code)

/** Apple-auth flow for the account detail page. Composition only:
 * modal/flow state (apple-auth-state), result disposition
 * (apple-apply: pending = query the original, never resubmit;
 * continue = keep the query pointer; terminal = settle), and the
 * login -> MFA dispatch loop (apple-submit). Deps are grouped by
 * concern and each group is consumed by the module that needs it:
 * account identity for the state hook, page gate for the modal,
 * recovery records for apply/restart, host callbacks for dispatch. */
export function useAppleAuth(deps: {
  account: {
    id: string
    appleSession: { appleId: string; region: string } | null | undefined
    accountEmail: string | undefined
  }
  page: {
    busy: string
    blocked: boolean
    applePending: Extract<AccountRecovery, { kind: 'provider' }> | undefined
    inFlightRecord: AccountRecovery | null
  }
  recovery: {
    knownProviderRef: MutableRefObject<AccountRecovery | null>
    intentRef: MutableRefObject<AppleResumeIntent>
    prepareSaved: (input: AccountRecoveryInput) => AccountRecovery
    settleSaved: (original: AccountRecovery) => void
    refreshSavedRecovery: () => void
    querySaved: (original: AccountRecovery) => Promise<void>
    recoveryStore: AccountRecoveryStore | null
    queryProviderRecord: (record: AccountRecovery) => Promise<{ kind: 'provider'; result: ProviderAuthResult }>
  }
  host: {
    providerSessions: ProviderSessionsModel
    run: DetailRun
    alive: (accountId: string) => boolean
    resume: (next: Exclude<AppleResumeIntent, null>) => Promise<void>
    onRefresh: () => Promise<unknown>
    toast: (message: string, tone?: 'success' | 'error' | 'info') => void
    setActionError: Dispatch<SetStateAction<unknown>>
    setRecovery: Dispatch<SetStateAction<Recovery | null>>
    setSummary: Dispatch<SetStateAction<HMEReconciliation | null>>
  }
}) {
  const { account, page, recovery, host } = deps
  const state = useAppleAuthState({
    applePending: page.applePending,
    knownProviderRef: recovery.knownProviderRef,
    intentRef: recovery.intentRef,
    appleSession: account.appleSession,
    accountEmail: account.accountEmail,
    busy: page.busy,
    querySaved: recovery.querySaved,
  })
  const applyApple = (result: ProviderAuthResult, original: AccountRecovery, fromQuery = false) =>
    applyAppleResult({
      id: account.id, alive: host.alive,
      knownProviderRef: recovery.knownProviderRef, intentRef: recovery.intentRef,
      settleSaved: recovery.settleSaved, refreshSavedRecovery: recovery.refreshSavedRecovery,
      onRefresh: host.onRefresh, toast: host.toast,
      setRecovery: host.setRecovery, setSummary: host.setSummary,
    }, state, result, original, fromQuery)
  const submitEnv = {
    id: account.id, providerSessions: host.providerSessions, run: host.run,
    prepareSaved: recovery.prepareSaved, alive: host.alive, resume: host.resume,
    busy: page.busy, applePending: page.applePending,
    settleSaved: recovery.settleSaved, intentRef: recovery.intentRef,
  }
  function appleFailure(failure: unknown, next: AppleResumeIntent) {
    if (appleInvalid(failure)) state.openApple(next); else host.setActionError(failure)
  }
  async function queryApple() { if (page.applePending) { state.setError(null); await recovery.querySaved(page.applePending) } }
  const modalProps: ComponentProps<typeof AppleAuthModal> = {
    dialog: { open: state.open, blocked: page.blocked, busy: page.busy, onClose: state.closeApple },
    flow: {
      pending: page.applePending, result: state.result, inFlight: page.inFlightRecord,
      intent: recovery.intentRef.current, step: state.step, error: state.error, factor: state.factor,
    },
    input: {
      form: state.form, phone: state.phone,
      onFormChange: state.patchForm, onFactorChange: state.changeFactor, onPhoneChange: state.changePhone,
    },
    actions: {
      onSubmit: event => void submitApple(submitEnv, state, applyApple, event),
      onExplicitAction: action => void explicitAppleAction(submitEnv, state, applyApple, action),
      onQuerySaved: () => void queryApple(),
      onRestartExpired: () => void restartExpiredApple({
        id: account.id, run: host.run, alive: host.alive,
        recoveryStore: recovery.recoveryStore, queryProviderRecord: recovery.queryProviderRecord,
        knownProviderRef: recovery.knownProviderRef, intentRef: recovery.intentRef,
        refreshSavedRecovery: recovery.refreshSavedRecovery,
      }, state),
      onBackToLogin: state.backToLogin,
    },
  }
  return {
    open: state.open, openApple: state.openApple, appleFailure, applyApple,
    resetForScopeChange: state.resetForScopeChange, modalProps, showError: state.showError,
  }
}
