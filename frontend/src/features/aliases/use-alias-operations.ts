import { useEffect, useRef, useState } from 'react'
import type { useErrorFeedback, useToast } from '../../components/ui'
import { copyText } from '../../lib/clipboard'
import type { AddressMetadata as Alias } from '../../control/address-contracts'
import type { CredentialExportFormat, CredentialExportKind } from '../../control/credential-exports'
import type { CredentialCopyFormat } from '../../control/credential-copy'
import type { ControlServices } from '../../control/runtime'
import { aliasAccess, confirmedAliasDeletion } from '../alias-archive'
import { aliasFilter, saveAliasDownload, type AliasActions, type AliasFilters, type AliasRotationKind, type PendingAliasAction } from './model'

export type AliasConfirmation = { kind: 'rotate' | 'delete'; alias: Alias }
export type AliasExportChoice = { kind: CredentialExportKind; ids?: string[] }

export interface AliasOperationsDeps {
  control: ControlServices
  actions: AliasActions
  scope: string
  view: string
  interactionScope: string
  filterKey: string
  filters: AliasFilters
  total: number
  changed: (sourceID?: string) => void
  clearSelection: () => void
  toast: ReturnType<typeof useToast>
  reportError: ReturnType<typeof useErrorFeedback>
}

/** Tri-state outcome wording: an unconfirmed rotate/delete is only ever
 * queried by its original operation identity, never resubmitted. */
function queryOperationToast(state: string): [string, 'success' | 'info'] {
  if (['confirmed', 'committed'].includes(state)) return ['原请求已确认。', 'success']
  const known: Record<string, string> = {
    cancelled: '原操作已取消。', failed: '原操作未能完成，请核对邮箱状态。',
    present: '邮箱仍在，请核对原操作。', deactivated: '邮箱已停用，删除结果仍待确认。',
  }
  return [known[state] || '原操作仍待确认，请稍后查询。', 'info']
}
function rotateToast(rotationKind: AliasRotationKind, state: string): [string, 'success' | 'info'] {
  if (state === 'committed') return [rotationKind === 'bundle' ? '整套凭证已轮换，新交付保持待确认。' : 'API Key 已轮换，独立 IMAP/OAuth 凭据保持原值。', 'success']
  return [state === 'cancelled' ? '原轮换请求已取消。' : '轮换尚未确认，请查询原请求；不会重复提交。', 'info']
}
function deleteToast(alias: Alias, result: unknown): [string, 'success' | 'info'] {
  if (result && typeof result === 'object' && 'operation' in result &&
    (result as { operation: { state: string } }).operation.state !== 'confirmed') {
    return ['删除尚未确认，请查询原请求；不会自动重放。', 'info']
  }
  return [alias.kind === 'apple' && alias.lifecycle !== 'archived'
    ? '远端删除已确认，地址已归档，历史记录保留。'
    : '本地邮箱已归档并撤销访问，历史内容保留，可在归档页单独清理。', 'success']
}
function exportToast(kind: CredentialExportKind, count: string): string {
  return `已完整导出 ${count} 个邮箱的${kind === 'api_key' ? ' API' : ' IMAP/OAuth'}凭证，未确认任何交付。`
}
function copyToast(format: CredentialCopyFormat, count: number, skipped: number, selected: boolean): string {
  const scope = selected ? '' : '当前筛选下'
  const kind = format === 'otp' ? '取码' : 'IMAP/OAuth'
  const suffix = skipped > 0 ? `，已跳过 ${skipped} 个无完整凭据的邮箱` : ''
  return `已复制${scope} ${count} 个邮箱的${kind}格式${suffix}。`
}
async function moveAliasGroup(deps: AliasOperationsDeps, items: Alias[], group: string, done: () => void): Promise<void> {
  await deps.control.addresses.move(items.map(row => ({ id: row.id, expected_revision: row.revision })), group === 'none' || !group ? null : group)
  done(); deps.clearSelection(); deps.changed(); deps.toast(`已更新 ${items.length} 个邮箱的分组。`, 'success')
}
async function toggleAliasEnabled(deps: AliasOperationsDeps, row: Alias): Promise<void> {
  await deps.control.addresses.patch(row.id, { expected_revision: row.revision, enabled: !row.enabled })
  deps.changed(row.source_id); deps.toast(row.enabled ? '邮箱已停用。' : '邮箱已启用。', 'success')
}
async function queryAliasOperation(deps: AliasOperationsDeps, operation: PendingAliasAction): Promise<void> {
  const state = await deps.actions.query(operation)
  deps.changed(operation.sourceID)
  const [message, tone] = queryOperationToast(state)
  deps.toast(message, tone)
}
interface ConfirmContext {
  deps: AliasOperationsDeps
  confirmation: AliasConfirmation
  rotationKind: AliasRotationKind
  deleteText: string
  credentialAlias: Alias | null
  clearCredentialAlias: () => void
  finish: () => void
}
async function confirmAliasMutation(ctx: ConfirmContext): Promise<void> {
  const { deps, confirmation, rotationKind, deleteText } = ctx
  const { alias, kind } = confirmation
  if (kind === 'rotate') {
    const result = await deps.actions.rotate(alias, rotationKind)
    deps.changed(alias.source_id)
    const [message, tone] = rotateToast(rotationKind, result.state)
    deps.toast(message, tone)
  } else {
    const result = await deps.actions.remove(alias, deleteText.trim())
    deps.changed(alias.source_id)
    const [message, tone] = deleteToast(alias, result)
    deps.toast(message, tone)
    if (ctx.credentialAlias?.id === alias.id) ctx.clearCredentialAlias()
  }
  ctx.finish()
}
interface ExportContext {
  deps: AliasOperationsDeps
  choice: AliasExportChoice
  format: CredentialExportFormat
  signal: AbortSignal
  stillCurrent: () => boolean
  done: () => void
}
async function exportAliasCredentials(ctx: ExportContext): Promise<void> {
  const { deps, choice } = ctx
  const download = await deps.actions.export(choice.kind, ctx.format, aliasFilter(deps.filters), choice.ids, ctx.signal)
  if (!ctx.stillCurrent()) return
  saveAliasDownload(download); ctx.done()
  deps.toast(exportToast(choice.kind, download.count), 'success')
}
interface CopyContext {
  deps: AliasOperationsDeps
  format: CredentialCopyFormat
  ids?: string[]
  signal: AbortSignal
  stillCurrent: () => boolean
}
async function copyAliasCredentials(ctx: CopyContext): Promise<void> {
  const { deps, format, ids } = ctx
  const result = await deps.control.credentialExports.copy(format, ids ? { selected_ids: ids } : { filter: aliasFilter(deps.filters) }, window.location.origin, ctx.signal)
  if (!ctx.stillCurrent()) return
  if (!result.count) { deps.toast('没有可复制的完整凭据；已跳过权限受限、归档和等待目录确认的邮箱。', 'info'); return }
  await copyText(result.text)
  const considered = ids ? ids.length : deps.total
  const skipped = considered - result.count
  deps.toast(copyToast(format, result.count, skipped, Boolean(ids)), 'success')
}

/** Busy guard serializing alias mutations; errors report in form
 * context while a confirmation/export dialog is open. */
function useAliasBusyRun(deps: AliasOperationsDeps, dialogOpen: () => boolean) {
  const [busy, setBusy] = useState(''), busyRef = useRef(false)
  const [actionError, setActionError] = useState<unknown>(null), [, operationChanged] = useState(0)
  const scopeRef = useRef(deps.interactionScope); scopeRef.current = deps.interactionScope
  async function run(key: string, action: () => Promise<void>, feedback: 'action' | 'read' = 'action') {
    if (busyRef.current) return
    const originalScope = deps.interactionScope
    busyRef.current = true; setBusy(key); setActionError(null)
    try { await action() } catch (error) { if (scopeRef.current === originalScope) deps.reportError(error, dialogOpen() ? 'form' : feedback, setActionError) } finally { busyRef.current = false; setBusy(''); operationChanged(value => value + 1) }
  }
  return { busy, actionError, setActionError, run, scopeRef }
}
/** Alias mutation workflow for the alias list page. Owns the dialog
 * state (credential sheet, compose/mail, rotate/delete confirmation,
 * export choice, group manager), the busy guard that serializes
 * mutations, scope/filter invalidation for in-flight export/copy, and
 * the tri-state outcome toasts (an unconfirmed rotate/delete is only
 * ever queried by its original operation identity, never resubmitted).
 * The page injects data scope and refresh notification; everything
 * mutation-specific lives here. */
export function useAliasOperations(deps: AliasOperationsDeps) {
  const { scope, view, interactionScope, filterKey } = deps
  const filterRef = useRef(filterKey); filterRef.current = filterKey
  const [groupManager, setGroupManager] = useState(false), [moveTarget, setMoveTarget] = useState('')
  const [credentialAlias, setCredentialAlias] = useState<Alias | null>(null), [composeAlias, setComposeAlias] = useState<Alias | null>(null), [mailAlias, setMailAlias] = useState<Alias | null>(null)
  const [confirmation, setConfirmation] = useState<AliasConfirmation | null>(null), [deleteText, setDeleteText] = useState('')
  const [rotationKind, setRotationKind] = useState<AliasRotationKind>('bundle')
  const [exportChoice, setExportChoice] = useState<AliasExportChoice | null>(null), [exportFormat, setExportFormat] = useState<CredentialExportFormat>('jsonl')
  const exportAbort = useRef<AbortController | null>(null)

  const { busy, actionError, setActionError, run, scopeRef } = useAliasBusyRun(deps, () => Boolean(confirmation || exportChoice))
  useEffect(() => { setCredentialAlias(null); setComposeAlias(null); setMailAlias(null); setConfirmation(null); setActionError(null) }, [scope, view])
  useEffect(() => { exportAbort.current?.abort(); setExportChoice(null) }, [filterKey])
  useEffect(() => () => exportAbort.current?.abort(), [])

  function moveAliases(items: Alias[], group: string) {
    if (!items.length) return
    void run('move', () => moveAliasGroup(deps, items, group, () => setMoveTarget('')))
  }
  function toggleAlias(row: Alias) {
    if (!aliasAccess(row).canToggle) return
    void run('toggle-' + row.id, () => toggleAliasEnabled(deps, row))
  }
  function queryOperation(operation: PendingAliasAction) {
    void run('query-' + operation.key, () => queryAliasOperation(deps, operation))
  }
  function openConfirmation(kind: 'rotate' | 'delete', alias: Alias) { setActionError(null); setDeleteText(''); setRotationKind(alias.credential_profile === 'mailbox' ? 'bundle' : 'key'); setConfirmation({ kind, alias }) }
  function confirmMutation() {
    if (!confirmation) return
    const { alias, kind } = confirmation, originalScope = interactionScope
    if (kind === 'delete' && !confirmedAliasDeletion(alias.address, deleteText)) return
    void run(kind + '-' + alias.id, () => confirmAliasMutation({
      deps, confirmation, rotationKind, deleteText, credentialAlias,
      clearCredentialAlias: () => setCredentialAlias(null),
      finish: () => { if (scopeRef.current === originalScope) { setConfirmation(null); setDeleteText('') } },
    }), 'read')
  }
  function exportCredentials() {
    if (!exportChoice) return
    const choice = exportChoice, originalFilter = filterKey
    void run('export-' + choice.kind, async () => {
      exportAbort.current?.abort(); const controller = new AbortController(); exportAbort.current = controller
      await exportAliasCredentials({
        deps, choice, format: exportFormat, signal: controller.signal,
        stillCurrent: () => !controller.signal.aborted && filterRef.current === originalFilter,
        done: () => setExportChoice(null),
      })
    })
  }
  function copyAliases(format: CredentialCopyFormat, ids?: string[]) {
    const originalFilter = filterKey
    void run('copy-' + format, async () => {
      exportAbort.current?.abort(); const controller = new AbortController(); exportAbort.current = controller
      await copyAliasCredentials({
        deps, format, ids, signal: controller.signal,
        stillCurrent: () => !controller.signal.aborted && filterRef.current === originalFilter,
      })
    })
  }

  return {
    busy, actionError, setActionError,
    groupManager, setGroupManager, moveTarget, setMoveTarget,
    credentialAlias, setCredentialAlias, composeAlias, setComposeAlias, mailAlias, setMailAlias,
    confirmation, setConfirmation, deleteText, setDeleteText,
    rotationKind, setRotationKind,
    exportChoice, setExportChoice, exportFormat, setExportFormat,
    moveAliases, toggleAlias, queryOperation, openConfirmation, confirmMutation,
    exportCredentials, copyAliases,
  }
}

export type AliasOperations = ReturnType<typeof useAliasOperations>
