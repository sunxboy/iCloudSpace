import type { AccountRecovery } from '../../control/account-recovery'
import { ReceiptError } from '../../lib/feedback'
import { hmeResultHint } from '../../control/hme-presentation'
import { accountRecoveryLabel, type AccountRecoveryActions, type Recovery } from './recovery'
import { unknownMutation } from './model'
import type { DetailOpsContext } from './detail-operations'
import type { usePendingKeys } from './use-pending-keys'
import type { AppleResumeIntent } from './apple-auth-modal'

/** Query-only detail operations: they read back the original
 * request/record and never resubmit a mutation. */
export interface DetailQueryContext extends DetailOpsContext {
  recoveryActions: AccountRecoveryActions | null
  secretSignal: () => AbortSignal
  intentRef: { current: AppleResumeIntent }
  pendingKeys: Pick<ReturnType<typeof usePendingKeys>, 'applyQueryAck' | 'applyQueryComplete'>
}

export async function querySaved(ctx: DetailQueryContext, original: AccountRecovery) {
  const { control, id, run, alive, recoveryActions } = ctx
  if (!recoveryActions || !alive(id)) return
  ctx.intentRef.current = null
  await run('query-saved:' + accountRecoveryLabel(original), async () => {
    const result = await recoveryActions.query(control, original, ctx.secretSignal())
    if (!alive(id)) return
    if (result.kind === 'provider') { await ctx.apple.applyApple(result.result, original, true); return }
    if (result.kind === 'hme') {
      if (result.result.operation.state === 'confirmed' || result.result.operation.state === 'failed') ctx.settleSaved(original)
      if (result.result.operation.state === 'confirmed') { ctx.setAddOpen(false); ctx.changed(original.source_id) }
      else ctx.setActionError(new ReceiptError(hmeResultHint(result.result), { code: result.result.operation.error_code || result.result.warning?.code, requestId: result.result.operation.operation_key }))
    } else if (result.kind === 'ack') {
      ctx.pendingKeys.applyQueryAck(original, result.acknowledged)
    } else {
      ctx.pendingKeys.applyQueryComplete(original, result.item)
    }
    if (alive(id)) await ctx.refresh()
  }, original.kind === 'provider' ? error => ctx.apple.showError(error) : ctx.setActionError, true)
}

export async function queryRecovery(ctx: DetailQueryContext, recovery: Recovery | null) {
  const { control, id, run, alive } = ctx
  const original = recovery; if (!original) return
  await run('query-original', async () => {
    if (original.kind === 'auto') { await control.creation.get(id); if (alive(id)) ctx.setRecovery(null) }
    else if (original.kind === 'sync') { const observed = await control.synchronization.get(id); if (alive(id) && observed.result.progress !== null) ctx.setRecovery(null) }
    else if (original.kind === 'attempt') { const fact = (await control.creation.attempt(id, original.id)).result; if (alive(id) && ['confirmed', 'not_created', 'cancelled'].includes(fact.state)) ctx.setRecovery(null) }
    if (alive(id)) await ctx.refresh()
  }, ctx.setActionError, true)
}

export async function resolveAttempt(ctx: DetailQueryContext) {
  const { control, id, run, alive } = ctx
  const attempt = ctx.schedule?.raw?.pending_attempt; if (!attempt) return
  await run('resolve-attempt', async () => { try { await control.creation.resolve(id, attempt.id) } catch (error) { if (alive(id) && unknownMutation(error)) ctx.setRecovery({ kind: 'attempt', id: attempt.id }); throw error }; if (alive(id)) await ctx.refresh() })
}

export async function revealSource(ctx: DetailQueryContext) {
  const { control, id, run, alive } = ctx
  await run('source-reveal', async () => { const value = await control.accounts.reveal(id); if (alive(id)) ctx.setSourceSecret(value.result.credentials.imap_password) }, undefined, true)
}
