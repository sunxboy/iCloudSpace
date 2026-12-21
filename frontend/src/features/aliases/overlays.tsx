import { Alert, Button, Field, Input, Modal, Select } from '../../components/ui'
import { MailComposer } from '../mail-compose'
import { MailViewer } from '../mail-view'
import { LocalCleanupDialog } from '../local-cleanup'
import { AnimatePresence } from '../../lib/motion'
import { confirmedAliasDeletion } from '../alias-archive'
import type { AddressMetadata as Alias, AddressGroup as Group } from '../../control/address-contracts'
import type { CredentialExportFormat } from '../../control/credential-exports'
import type { AliasOperations } from './use-alias-operations'
import { CredentialSheet } from './credential-sheet'
import { GroupManager } from './group-manager'

function ExportCredentialsModal({ ops }: { ops: AliasOperations }) {
  const { busy, actionError, exportChoice, setExportChoice, exportFormat, setExportFormat, exportCredentials } = ops
  return <Modal open={!!exportChoice} onOpenChange={open => { if (!open && !busy) setExportChoice(null) }} title="导出接入凭据" description={exportChoice?.kind === 'mailbox' ? '完整 IMAP/OAuth 长期凭据' : 'API Key 与其实际用途'} footer={<><Button variant="ghost" disabled={!!busy} onClick={() => setExportChoice(null)}>取消</Button><Button disabled={!!busy} loading={busy === 'export-' + exportChoice?.kind} loadingLabel="正在核验导出文件…" onClick={exportCredentials}>保存完整文件</Button></>}><div className="stack"><Field label="格式"><Select value={exportFormat} disabled={!!busy} onChange={event => setExportFormat(event.target.value as CredentialExportFormat)}><option value="jsonl">JSONL</option><option value="csv">CSV</option></Select></Field><p className="section-note">{exportChoice?.ids ? `导出明确选择的 ${exportChoice.ids.length} 个邮箱。` : '导出当前筛选下的全部邮箱，不受当前分页限制。'} 不会自动轮换、补发或确认接收；失败不会保存不完整文件。</p>{!!actionError && <Alert error={actionError} attention="focus" />}</div></Modal>
}

function ConfirmationModal({ ops }: { ops: AliasOperations }) {
  const { busy, actionError, confirmation, setConfirmation, deleteText, setDeleteText, rotationKind, setRotationKind, confirmMutation } = ops
  if (!confirmation) return null
  return <Modal key="alias-confirmation" open onOpenChange={open => { if (!open && !busy) setConfirmation(null) }} title={confirmation.kind === 'delete' ? confirmation.alias.kind !== 'apple' ? '归档本地邮箱' : '删除邮箱' : rotationKind === 'bundle' ? '轮换整套凭证' : '轮换 API Key'} description={confirmation.alias.address} footer={<><Button variant="ghost" disabled={!!busy} onClick={() => setConfirmation(null)}>取消</Button><Button variant={confirmation.kind === 'delete' ? 'destructive' : 'default'} disabled={!!busy || confirmation.kind === 'delete' && !confirmedAliasDeletion(confirmation.alias.address, deleteText)} loading={busy === confirmation.kind + '-' + confirmation.alias.id} loadingLabel="正在提交…" onClick={confirmMutation}>{confirmation.kind === 'delete' ? confirmation.alias.kind !== 'apple' ? '确认归档' : '确认删除' : '确认轮换'}</Button></>}><div className="stack">{confirmation.kind === 'delete' ? <><Alert tone="warning">{confirmation.alias.lifecycle === 'archived' || confirmation.alias.kind !== 'apple' ? '将此本地邮箱归档、停用并撤销访问；原邮件、凭据和未决请求保留。之后可在归档页明确清理，不向 Apple 发起操作。' : '将向 Apple 发起明确的一次删除请求。只有远端确认后才归档；历史与消费事实保留。不确定结果只查询原请求。'}</Alert><Field label="输入完整邮箱地址确认"><Input value={deleteText} onChange={event => setDeleteText(event.target.value)} autoComplete="off" /></Field></> : <>{confirmation.alias.credential_profile === 'mailbox' && <Field label="轮换范围"><Select value={rotationKind} disabled={!!busy} onChange={event => setRotationKind(event.target.value === 'key' ? 'key' : 'bundle')}><option value="bundle">整套凭证</option><option value="key">仅 API Key</option></Select></Field>}<Alert tone="warning">{rotationKind === 'bundle' ? '旧 API Key、IMAP 密码、OAuth 元组与已签发访问将被撤销。新的交付仍需明确保存与确认。' : '仅轮换 API Key 及其派生访问；独立 IMAP/OAuth 凭据保持原值与代次。'} 不改变邮件消费与远端已读事实。</Alert></>}{!!actionError && <Alert error={actionError} attention="focus" />}</div></Modal>
}

/** All alias-list overlays: group manager, credential export modal,
 * and the mutually exclusive mail/compose/cleanup/confirmation/
 * credential-detail surfaces. State and mutations come from the
 * operations hook; this component only chooses what is visible. */
export function AliasOverlays({ ops, groups, refreshGroups, onGroupDeleted, accountName, groupName, blocked, pendingFor, recoveryRequired, changed }: {
  ops: AliasOperations
  groups: Group[]
  refreshGroups: () => Promise<void>
  onGroupDeleted: (id: string) => void
  accountName: (row: Alias) => string
  groupName: (row: Alias) => string
  blocked: boolean
  pendingFor: (row: Alias) => boolean
  recoveryRequired: boolean
  changed: (sourceID?: string) => void
}) {
  const { busy, actionError, groupManager, setGroupManager, exportChoice, setExportChoice, exportFormat, setExportFormat, exportCredentials, mailAlias, setMailAlias, composeAlias, setComposeAlias, confirmation, setConfirmation, deleteText, setDeleteText, rotationKind, setRotationKind, confirmMutation, credentialAlias, setCredentialAlias, toggleAlias, openConfirmation } = ops
  return <>
    <GroupManager open={groupManager} onOpenChange={setGroupManager} groups={groups} refresh={refreshGroups} onDeleted={onGroupDeleted} />
    <ExportCredentialsModal ops={ops} />
    <AnimatePresence initial={false} mode="wait">{exportChoice ? null : mailAlias ? <MailViewer key={'mail-' + mailAlias.id} addressID={mailAlias.id} address={mailAlias.address} archived={mailAlias.lifecycle === 'archived'} onClose={() => setMailAlias(null)} /> : composeAlias ? <MailComposer key={'compose-' + composeAlias.id} alias={{ id: composeAlias.id, address: composeAlias.address }} onClose={() => setComposeAlias(null)} /> : confirmation?.kind === 'delete' && confirmation.alias.lifecycle === 'archived' ? <LocalCleanupDialog key={'cleanup-' + confirmation.alias.id} sourceID={confirmation.alias.source_id} addressID={confirmation.alias.id} revision={confirmation.alias.revision} confirmation={confirmation.alias.address} onClose={() => setConfirmation(null)} onAccepted={() => { changed(confirmation.alias.source_id); setConfirmation(null); setCredentialAlias(null) }} /> : confirmation ? <ConfirmationModal ops={ops} /> : credentialAlias ? <CredentialSheet key={'detail-' + credentialAlias.id} alias={credentialAlias} accountName={accountName(credentialAlias)} groupName={groupName(credentialAlias)} error={actionError} onClose={() => setCredentialAlias(null)} onCompose={setComposeAlias} onMail={setMailAlias} onExport={(row, kind) => setExportChoice({ kind, ids: [row.id] })} onToggle={toggleAlias} onConfirm={openConfirmation} busy={blocked || pendingFor(credentialAlias) || recoveryRequired} /> : null}</AnimatePresence>
  </>
}
