import type { AccountRecovery } from '../../control/account-recovery'
import { ReceiptError } from '../../lib/feedback'
import { hmeResultHint } from '../../control/hme-presentation'
import { accountRecoveryLabel, type AccountRecoveryActions, type Recovery } from './recovery'
import { unknownMutation } from './model'
import type { DetailApple, DetailGuard, DetailNotify, DetailSetters, DetailView } from './detail-operations'
import type { usePendingKeys } from './use-pending-keys'
import type { AppleResumeIntent } from './apple-auth-modal'

/** Query-only detail operations: they read back the original
 * request/record and never resubmit a mutation. Each declares only
 * the context groups and setter slice it drives. */
export interface DetailQueryDeps {
  recoveryActions: AccountRecoveryActions | null
  secretSignal: () => AbortSignal
  intentRef: { current: AppleResumeIntent }
  pendingKeys: Pick<ReturnType<typeof usePendingKeys>, 'applyQueryAck' | 'applyQueryComplete'>
}
export interface DetailQueryContext {
  view: DetailView
  guard: DetailGuard
  apple: DetailApple
  notify: DetailNotify
  setters: DetailSetters
  query: DetailQueryDeps
}
interface QuerySavedContext {
  view: DetailView; guard: DetailGuard; apple: DetailApple; notify: DetailNotify
  setters: Pick<DetailSetters, 'setAddOpen' | 'setActionError'>
  query: DetailQueryDeps
}
interface QueryRecoveryContext {
  view: DetailView; guard: DetailGuard; notify: DetailNotify
  setters: Pick<DetailSetters, 'setRecovery' | 'setActionError'>
}
interface ResolveAttemptContext {
  view: DetailView; guard: DetailGuard; notify: DetailNotify
  setters: Pick<DetailSetters, 'setRecovery'>
}
interface RevealSourceContext {
  view: DetailView; guard: DetailGuard
  setters: Pick<DetailSetters, 'setSourceSecret'>
}

export async function querySaved(ctx: QuerySavedContext, original: AccountRecovery) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard; const { recoveryActions } = ctx.query
  if (!recoveryActions || !alive(id)) return
  ctx.query.intentRef.current = null
  await run('query-saved:' + accountRecoveryLabel(original), async () => {
    const result = await recoveryActions.query(control, original, ctx.query.secretSignal())
    if (!alive(id)) return
    if (result.kind === 'provider') { await ctx.apple.applyApple(result.result, original, true); return }
    if (result.kind === 'hme') {
      if (result.result.operation.state === 'confirmed' || result.result.operation.state === 'failed') ctx.guard.settleSaved(original)
      if (result.result.operation.state === 'confirmed') { ctx.setters.setAddOpen(false); ctx.notify.changed(original.source_id) }
      else ctx.setters.setActionError(new ReceiptError(hmeResultHint(result.result), { code: result.result.operation.error_code || result.result.warning?.code, requestId: result.result.operation.operation_key }))
    } else if (result.kind === 'ack') {
      ctx.query.pendingKeys.applyQueryAck(original, result.acknowledged)
    } else {
      ctx.query.pendingKeys.applyQueryComplete(original, result.item)
    }
    if (alive(id)) await ctx.notify.refresh()
  }, original.kind === 'provider' ? error => ctx.apple.showError(error) : ctx.setters.setActionError, true)
}

export async function queryRecovery(ctx: QueryRecoveryContext, recovery: Recovery | null) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard
  const original = recovery; if (!original) return
  await run('query-original', async () => {
    if (original.kind === 'auto') { await control.creation.get(id); if (alive(id)) ctx.setters.setRecovery(null) }
    else if (original.kind === 'sync') { const observed = await control.synchronization.get(id); if (alive(id) && observed.result.progress !== null) ctx.setters.setRecovery(null) }
    else if (original.kind === 'attempt') { const fact = (await control.creation.attempt(id, original.id)).result; if (alive(id) && ['confirmed', 'not_created', 'cancelled'].includes(fact.state)) ctx.setters.setRecovery(null) }
    if (alive(id)) await ctx.notify.refresh()
  }, ctx.setters.setActionError, true)
}

export async function resolveAttempt(ctx: ResolveAttemptContext) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard
  const attempt = ctx.view.schedule?.raw?.pending_attempt; if (!attempt) return
  await run('resolve-attempt', async () => { try { await control.creation.resolve(id, attempt.id) } catch (error) { if (alive(id) && unknownMutation(error)) ctx.setters.setRecovery({ kind: 'attempt', id: attempt.id }); throw error }; if (alive(id)) await ctx.notify.refresh() })
}

export async function revealSource(ctx: RevealSourceContext) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard
  await run('source-reveal', async () => { const value = await control.accounts.reveal(id); if (alive(id)) ctx.setters.setSourceSecret(value.result.credentials.imap_password) }, undefined, true)
}
