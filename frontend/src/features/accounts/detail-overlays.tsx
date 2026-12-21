import type { FormEvent } from 'react'
import { Alert, Button, Field, Input, Modal } from '../../components/ui'
import { accountErrorHint, accountIdentity, type AccountView } from './model'
import type { ConfirmAction } from './detail-operations'

function confirmTitle(confirm: ConfirmAction): string {
  return confirm === 'delete' ? '永久删除主号' : confirm === 'disconnect' ? '退出 Apple 登录' : confirm === 'disable' ? '停用主号' : '启用主号'
}

function confirmDescription(confirm: ConfirmAction, account: AccountView): string {
  return confirm === 'delete' ? `仅删除空主号 ${accountIdentity(account)}。如有关联数据，服务器会拒绝删除并保留它们。`
    : confirm === 'disconnect' ? '退出后，目录同步、自动创建和发信可能需要重新登录 Apple。IMAP 连接单独管理。'
    : confirm === 'disable' ? '所属隐私邮箱的全部取件凭据会立即失效，并停止此主号的同步。'
    : '恢复主号同步与所属邮箱的取件能力。'
}

/** Enable/disable/disconnect confirmation (delete uses the
 * LocalCleanupDialog instead and never renders here). */
export function ConfirmOverlay({ confirm, account, blocked, busy, actionError, onClose, onConfirm }: {
  confirm: ConfirmAction
  account: AccountView
  blocked: boolean
  busy: string
  actionError: unknown
  onClose: () => void
  onConfirm: () => void
}) {
  return <Modal open={Boolean(confirm) && confirm !== 'delete'} onOpenChange={open => { if (!open && !busy) onClose() }} title={confirmTitle(confirm)} description={confirmDescription(confirm, account)} footer={<><Button variant="outline" disabled={blocked} onClick={onClose}>取消</Button><Button variant={confirm === 'delete' || confirm === 'disable' ? 'destructive' : 'default'} disabled={blocked} loading={Boolean(busy)} loadingLabel="正在处理…" onClick={onConfirm}>确认操作</Button></>}>{Boolean(actionError) && <Alert error={actionError} attention="focus">{accountErrorHint(actionError)}</Alert>}<p className="mono">{accountIdentity(account)}</p></Modal>
}

/** Manual alias registration / Apple alias creation form. */
export function AddAliasOverlay({ open, appleCreate, custom, account, draft, blocked, busy, actionError, onOpenChange, onSubmit, onDraftChange }: {
  open: boolean
  appleCreate: boolean
  custom: boolean
  account: AccountView
  draft: { address: string; label: string }
  blocked: boolean
  busy: string
  actionError: unknown
  onOpenChange: (open: boolean) => void
  onSubmit: (event: FormEvent) => void
  onDraftChange: (update: (previous: { address: string; label: string }) => { address: string; label: string }) => void
}) {
  return <Modal open={open} onOpenChange={next => { if (!busy) onOpenChange(next) }} title={appleCreate ? '创建 Apple 隐私邮箱' : '手动登记邮箱'} description={appleCreate ? '只发送一次明确创建请求；结果未确认时查询原请求，不重新创建。' : custom ? `填写 @${account.emailSuffix} 下的地址，仅登记本地取件身份。` : '登记已经存在的隐私邮箱地址；此操作不会在 Apple 创建新地址。'} footer={<><Button variant="outline" disabled={blocked} onClick={() => onOpenChange(false)}>取消</Button><Button type="submit" form="register-alias" disabled={blocked} loading={busy === 'add'} loadingLabel="正在处理…">{appleCreate ? '创建隐私邮箱' : '登记邮箱'}</Button></>}><form id="register-alias" className="stack" onSubmit={onSubmit}>{!appleCreate && <Field label="邮箱地址"><Input required type="email" value={draft.address} disabled={blocked} onChange={e => onDraftChange(previous => ({ ...previous, address: e.target.value }))} /></Field>}<Field label="用途备注"><Input maxLength={100} value={draft.label} disabled={blocked} onChange={e => onDraftChange(previous => ({ ...previous, label: e.target.value }))} /></Field>{Boolean(actionError) && <Alert error={actionError} attention="focus">{accountErrorHint(actionError)}</Alert>}</form></Modal>
}
