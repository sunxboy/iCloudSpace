import type { FormEvent } from 'react'
import type { ControlServices } from '../../control/runtime'
import type { AccountRecovery, AccountRecoveryInput } from '../../control/account-recovery'
import type { HMEReconciliation } from '../../control/hme-contracts'
import { ReceiptError } from '../../lib/feedback'
import { hmeResultHint } from '../../control/hme-presentation'
import type { useToast } from '../../components/ui'
import { appleReceiptError, type Recovery } from './recovery'
import { emailPattern, newOperationKey, unknownMutation, type AccountView, type ScheduleView } from './model'
import type { useAppleAuth } from './use-apple-auth'
import type { AppleResumeIntent } from './apple-auth-modal'

export type ConfirmAction = 'delete' | 'enable' | 'disable' | 'disconnect' | null
export type DetailRun = (name: string, operation: () => Promise<void>, failure?: (error: unknown) => void, queryOnly?: boolean, knownAuthResume?: boolean) => Promise<boolean>

/** Detail-page operation context, grouped by concern. The page
 * builds a fresh context per render (operations never capture stale
 * view values); each operation declares only the groups and setter
 * slice it actually drives. */
export interface DetailView {
  control: ControlServices
  id: string
  account: AccountView | undefined
  schedule: ScheduleView | null | undefined
  authenticated: boolean
}
export interface DetailGuard {
  run: DetailRun
  alive: (accountId: string) => boolean
  prepareSaved: (input: AccountRecoveryInput) => AccountRecovery
  settleSaved: (original: AccountRecovery) => void
}
export type DetailApple = Pick<ReturnType<typeof useAppleAuth>, 'openApple' | 'appleFailure' | 'applyApple' | 'showError'>
export interface DetailNotify {
  toast: ReturnType<typeof useToast>
  refresh: () => Promise<unknown>
  changed: (accountId: string) => void
}
export interface DetailSetters {
  setSummary: (summary: HMEReconciliation | null) => void
  setConfirm: (confirm: ConfirmAction) => void
  setAddOpen: (open: boolean) => void
  setAliasDraft: (draft: { address: string; label: string }) => void
  setActionError: (error: unknown) => void
  setRecovery: (recovery: Recovery | null) => void
  setSourceSecret: (secret: string | null) => void
}
export interface DetailOpsContext {
  view: DetailView
  guard: DetailGuard
  apple: DetailApple
  notify: DetailNotify
  setters: DetailSetters
}

interface SyncAliasesContext {
  view: DetailView; guard: DetailGuard; apple: DetailApple; notify: DetailNotify
  setters: Pick<DetailSetters, 'setSummary'>
}
interface AutoContext {
  view: DetailView; guard: DetailGuard; apple: DetailApple; notify: DetailNotify
  setters: Pick<DetailSetters, 'setActionError' | 'setRecovery'>
}
interface ResumeContext {
  view: DetailView; guard: DetailGuard; apple: DetailApple; notify: DetailNotify
  setters: Pick<DetailSetters, 'setSummary' | 'setActionError' | 'setRecovery'>
}
interface MailSyncContext {
  view: DetailView; guard: DetailGuard; notify: DetailNotify
  setters: Pick<DetailSetters, 'setRecovery'>
}
interface ConfirmContext {
  view: DetailView; guard: DetailGuard; apple: DetailApple; notify: DetailNotify
  setters: Pick<DetailSetters, 'setSummary' | 'setConfirm'>
}
interface AddAliasContext {
  view: DetailView; guard: DetailGuard; notify: DetailNotify
  setters: Pick<DetailSetters, 'setAddOpen' | 'setAliasDraft' | 'setActionError'>
}
interface GenerateContext {
  view: DetailView; guard: DetailGuard; notify: DetailNotify
  setters: Pick<DetailSetters, 'setActionError'>
}

export async function syncAliases(ctx: SyncAliasesContext) {
  if (!ctx.view.authenticated) { ctx.apple.openApple('sync-aliases'); return }
  await performSyncAliases(ctx)
}

export async function performSyncAliases(ctx: SyncAliasesContext, knownAuthResume = false) {
  const { control, id, account } = ctx.view; const { run, alive } = ctx.guard
  await run('aliases-sync', async () => {
    const result = await control.hme.reconcile(id, { expected_revision: account!.raw.revision, credential_profile: 'mailbox' })
    if (!alive(id)) return
    const receipt = result.result
    ctx.setters.setSummary(receipt); ctx.notify.changed(id); await ctx.notify.refresh()
    const skipped = receipt.skipped_forward ? `，${receipt.skipped_forward} 个因转发目的地不同而跳过` : ''
    ctx.notify.toast(`目录同步完成，新登记 ${receipt.imported} 个地址${skipped}。`, 'success')
  }, error => ctx.apple.appleFailure(error, 'sync-aliases'), false, knownAuthResume)
}

export async function setAuto(ctx: AutoContext, enabled: boolean) {
  if (enabled && !ctx.view.account?.enabled) { ctx.setters.setActionError(new Error('主号已停用，请先启用主号。')); return }
  if (enabled && !ctx.view.authenticated) { ctx.apple.openApple('enable-auto'); return }
  await performAuto(ctx, enabled)
}

export async function performAuto(ctx: AutoContext, enabled: boolean, knownAuthResume = false) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard
  await run('auto', async () => {
    let policy = ctx.view.schedule?.raw
    try {
      if (!policy) policy = (await control.creation.set(id, { expected_revision: '0', maximum_addresses: 0, attempts_per_round: 5 })).result
      if (!alive(id)) return
      if (enabled) await control.creation.enable(id, { expected_revision: policy.revision }); else await control.creation.disable(id, { expected_revision: policy.revision })
    } catch (error) { if (alive(id) && unknownMutation(error)) ctx.setters.setRecovery({ kind: 'auto' }); throw error }
    if (!alive(id)) return; await ctx.notify.refresh(); ctx.notify.toast(enabled ? '自动创建已开启。' : '自动创建已关闭。', 'success')
  }, error => ctx.apple.appleFailure(error, enabled ? 'enable-auto' : null), false, knownAuthResume)
}

export async function resumeAfterConfirmedAuth(ctx: ResumeContext, next: Exclude<AppleResumeIntent, null>) {
  if (next === 'sync-aliases') await performSyncAliases(ctx, true); else await performAuto(ctx, true, true)
}

export async function syncMail(ctx: MailSyncContext) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard
  await run('mail-sync', async () => { try { const result = await control.synchronization.wake(id); if (!alive(id)) return; await ctx.notify.refresh(); ctx.notify.toast(result.result.disposition === 'coalesced' ? '已合并到当前同步轮次。' : '同步已入队，将持续刷新处理进度。', 'success') } catch (error) { if (alive(id) && unknownMutation(error)) ctx.setters.setRecovery({ kind: 'sync' }); throw error } })
}

export async function confirmAction(ctx: ConfirmContext, confirm: ConfirmAction) {
  const { control, id, account } = ctx.view; const { run, alive } = ctx.guard
  const action = confirm
  if (!action || !account) return
  const success = await run(action, async () => {
    if (action === 'disconnect') { const request_key = newOperationKey('apple_clear'), original = ctx.guard.prepareSaved({ kind: 'provider', source_id: id, action: 'clear_authentication', request_key }); const result = await control.providerSessions.clear(id, { request_key }); if (!alive(id)) return; await ctx.apple.applyApple(result.result, original); if (!alive(id)) return; if (result.result.receipt?.outcome !== 'accepted') throw appleReceiptError(result.result, '退出 Apple') ?? new Error('请查询原退出请求，核对登录状态。'); ctx.setters.setSummary(null); ctx.notify.toast('Apple 认证已清除。', 'success') }
    else { await control.accounts.patch(id, { expected_revision: account.raw.revision, enabled: action === 'enable' }); if (alive(id)) ctx.notify.toast(action === 'enable' ? '主号已启用。' : '主号已停用。', 'success') }
    if (alive(id)) { ctx.setters.setConfirm(null); ctx.notify.changed(id); await ctx.notify.refresh() }
  })
  if (success && alive(id)) ctx.setters.setConfirm(null)
}

export async function addAlias(ctx: AddAliasContext, event: FormEvent, aliasDraft: { address: string; label: string }, appleCreate: boolean) {
  const { control, id, account } = ctx.view; const { run, alive } = ctx.guard
  event.preventDefault()
  if ((!appleCreate && !emailPattern.test(aliasDraft.address.trim())) || Array.from(aliasDraft.label).length > 100) { ctx.setters.setActionError(new Error('请填写有效邮箱地址，备注最多 100 个字符。')); return }
  await run('add', async () => {
    if (appleCreate) {
      const operation_key = newOperationKey('hme'), original = ctx.guard.prepareSaved({ kind: 'hme', source_id: id, operation_key })
      const result = (await control.hme.create(id, { operation_key, expected_revision: account!.raw.revision, label: aliasDraft.label.trim(), group_id: null, credential_profile: 'mailbox' })).result
      if (!alive(id)) return
      if (result.operation.state === 'confirmed' || result.operation.state === 'failed') ctx.guard.settleSaved(original)
      if (result.operation.state !== 'confirmed') { ctx.setters.setActionError(new ReceiptError(hmeResultHint(result), { code: result.operation.error_code || result.warning?.code, requestId: operation_key })); return }
    } else await control.addresses.create({ source_id: id, address: aliasDraft.address.trim(), label: aliasDraft.label.trim(), group_id: null, enabled: true, credential_profile: 'mailbox' })
    if (!alive(id)) return; ctx.setters.setAddOpen(false); ctx.setters.setAliasDraft({ address: '', label: '' }); ctx.notify.changed(id); await ctx.notify.refresh(); if (alive(id)) ctx.notify.toast(appleCreate ? 'Apple 地址已确认。' : '邮箱已登记，凭据可按需读取。', 'success')
  })
}

export async function generateAliases(ctx: GenerateContext, count: string) {
  const { control, id } = ctx.view; const { run, alive } = ctx.guard
  const value = Number(count)
  if (!Number.isInteger(value) || value < 1 || value > 1000) { ctx.setters.setActionError(new Error('生成数量必须是 1 到 1000 之间的整数。')); return }
  await run('random', async () => { const result = await control.addresses.random({ source_id: id, count: value, label: '', group_id: null, credential_profile: 'mailbox' }); if (!alive(id)) return; ctx.notify.changed(id); await ctx.notify.refresh(); ctx.notify.toast(`已生成 ${result.result.length} 个随机邮箱。`, 'success') })
}
