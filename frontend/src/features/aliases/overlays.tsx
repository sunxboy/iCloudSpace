import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Copy, Download, Eye, EyeOff, Mail, RotateCcw, Trash2 } from 'lucide-react'
import { diagnosticMessage } from '../../lib/diagnostic-message'
import { useControl } from '../../lib/control'
import { useResource } from '../../lib/hooks'
import { Alert, Badge, Button, CopyButton, Empty, Field, Input, Modal, Select, Sheet, useErrorFeedback, useToast } from '../../components/ui'
import { MailComposer } from '../mail-compose'
import { MailViewer } from '../mail-view'
import { LocalCleanupDialog } from '../local-cleanup'
import { AnimatePresence } from '../../lib/motion'
import { aliasAccess, confirmedAliasDeletion } from '../alias-archive'
import { AliasArchiveNotice } from '../alias-archive-notice'
import { credentialLabel, formatAliasTime, notifyAliases, notifyGroups } from './model'
import { AliasStatus } from './columns'
import type { AddressMetadata as Alias, AddressGroup as Group } from '../../control/address-contracts'
import type { CredentialBundle } from '../../control/credential-contracts'
import type { CredentialExportFormat, CredentialExportKind } from '../../control/credential-exports'
import type { CredentialCopyFormat } from '../../control/credential-copy'
import { credentialCopyURL } from '../../control/credential-copy'
import { copyText } from '../../lib/clipboard'
import type { AliasOperations } from './use-alias-operations'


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
    <Modal open={!!exportChoice} onOpenChange={open => { if (!open && !busy) setExportChoice(null) }} title="导出接入凭据" description={exportChoice?.kind === 'mailbox' ? '完整 IMAP/OAuth 长期凭据' : 'API Key 与其实际用途'} footer={<><Button variant="ghost" disabled={!!busy} onClick={() => setExportChoice(null)}>取消</Button><Button disabled={!!busy} loading={busy === 'export-' + exportChoice?.kind} loadingLabel="正在核验导出文件…" onClick={exportCredentials}>保存完整文件</Button></>}><div className="stack"><Field label="格式"><Select value={exportFormat} disabled={!!busy} onChange={event => setExportFormat(event.target.value as CredentialExportFormat)}><option value="jsonl">JSONL</option><option value="csv">CSV</option></Select></Field><p className="section-note">{exportChoice?.ids ? `导出明确选择的 ${exportChoice.ids.length} 个邮箱。` : '导出当前筛选下的全部邮箱，不受当前分页限制。'} 不会自动轮换、补发或确认接收；失败不会保存不完整文件。</p>{!!actionError && <Alert error={actionError} attention="focus" />}</div></Modal>
    <AnimatePresence initial={false} mode="wait">{exportChoice ? null : mailAlias ? <MailViewer key={'mail-' + mailAlias.id} addressID={mailAlias.id} address={mailAlias.address} archived={mailAlias.lifecycle === 'archived'} onClose={() => setMailAlias(null)} /> : composeAlias ? <MailComposer key={'compose-' + composeAlias.id} alias={{ id: composeAlias.id, address: composeAlias.address }} onClose={() => setComposeAlias(null)} /> : confirmation?.kind === 'delete' && confirmation.alias.lifecycle === 'archived' ? <LocalCleanupDialog key={'cleanup-' + confirmation.alias.id} sourceID={confirmation.alias.source_id} addressID={confirmation.alias.id} revision={confirmation.alias.revision} confirmation={confirmation.alias.address} onClose={() => setConfirmation(null)} onAccepted={() => { changed(confirmation.alias.source_id); setConfirmation(null); setCredentialAlias(null) }} /> : confirmation ? <Modal key="alias-confirmation" open onOpenChange={open => { if (!open && !busy) setConfirmation(null) }} title={confirmation.kind === 'delete' ? confirmation.alias.kind !== 'apple' ? '归档本地邮箱' : '删除邮箱' : rotationKind === 'bundle' ? '轮换整套凭证' : '轮换 API Key'} description={confirmation.alias.address} footer={<><Button variant="ghost" disabled={!!busy} onClick={() => setConfirmation(null)}>取消</Button><Button variant={confirmation.kind === 'delete' ? 'destructive' : 'default'} disabled={!!busy || confirmation.kind === 'delete' && !confirmedAliasDeletion(confirmation.alias.address, deleteText)} loading={busy === confirmation.kind + '-' + confirmation.alias.id} loadingLabel="正在提交…" onClick={confirmMutation}>{confirmation.kind === 'delete' ? confirmation.alias.kind !== 'apple' ? '确认归档' : '确认删除' : '确认轮换'}</Button></>}><div className="stack">{confirmation.kind === 'delete' ? <><Alert tone="warning">{confirmation.alias.lifecycle === 'archived' || confirmation.alias.kind !== 'apple' ? '将此本地邮箱归档、停用并撤销访问；原邮件、凭据和未决请求保留。之后可在归档页明确清理，不向 Apple 发起操作。' : '将向 Apple 发起明确的一次删除请求。只有远端确认后才归档；历史与消费事实保留。不确定结果只查询原请求。'}</Alert><Field label="输入完整邮箱地址确认"><Input value={deleteText} onChange={event => setDeleteText(event.target.value)} autoComplete="off" /></Field></> : <>{confirmation.alias.credential_profile === 'mailbox' && <Field label="轮换范围"><Select value={rotationKind} disabled={!!busy} onChange={event => setRotationKind(event.target.value === 'key' ? 'key' : 'bundle')}><option value="bundle">整套凭证</option><option value="key">仅 API Key</option></Select></Field>}<Alert tone="warning">{rotationKind === 'bundle' ? '旧 API Key、IMAP 密码、OAuth 元组与已签发访问将被撤销。新的交付仍需明确保存与确认。' : '仅轮换 API Key 及其派生访问；独立 IMAP/OAuth 凭据保持原值与代次。'} 不改变邮件消费与远端已读事实。</Alert></>}{!!actionError && <Alert error={actionError} attention="focus" />}</div></Modal> : credentialAlias ? <CredentialSheet key={'detail-' + credentialAlias.id} alias={credentialAlias} accountName={accountName(credentialAlias)} groupName={groupName(credentialAlias)} error={actionError} onClose={() => setCredentialAlias(null)} onCompose={setComposeAlias} onMail={setMailAlias} onExport={(row, kind) => setExportChoice({ kind, ids: [row.id] })} onToggle={toggleAlias} onConfirm={openConfirmation} busy={blocked || pendingFor(credentialAlias) || recoveryRequired} /> : null}</AnimatePresence>
  </>
}

function CredentialSheet({ alias: initial, accountName, groupName, error, onClose, onCompose, onMail, onExport, onToggle, onConfirm, busy }: { alias: Alias; accountName: string; groupName: string; error: unknown; onClose: () => void; onCompose: (row: Alias) => void; onMail: (row: Alias) => void; onExport: (row: Alias, kind: CredentialExportKind) => void; onToggle: (row: Alias) => void; onConfirm: (kind: 'rotate' | 'delete', row: Alias) => void; busy: boolean }) {
  const control = useControl(), toast = useToast(), reportError = useErrorFeedback(), detail = useResource(async signal => (await control.addresses.get(initial.id, signal)).result, [initial.id, initial.revision], { poll: false })
  const alias = detail.data?.id === initial.id ? detail.data : initial, access = aliasAccess(alias)
  const [material, setMaterial] = useState<CredentialBundle | { api: { key: string } } | null>(null), [revealing, setRevealing] = useState(false), [revealError, setRevealError] = useState<unknown>(null)
  const [copying, setCopying] = useState<CredentialCopyFormat | 'recent' | 'raw' | null>(null), copyGuard = useRef(false)
  async function copyAccess(format: CredentialCopyFormat | 'recent' | 'raw') {
    if (copyGuard.current) return
    copyGuard.current = true; setCopying(format); setRevealError(null)
    try {
      let value: string
      if (format === 'recent') {
        const key = (await control.credentials.revealAPIKey(alias.id)).result.api.key
        value = credentialCopyURL('/api/v1/mail/recent?api_key=' + encodeURIComponent(key), window.location.origin)
      } else {
        const result = await control.credentialExports.copy(format === 'imap' ? 'imap' : 'otp', { selected_ids: [alias.id] }, window.location.origin)
        value = format === 'raw' ? credentialCopyURL(result.links[0]?.raw || '', window.location.origin) : result.text
      }
      await copyText(value); toast('已复制。', 'success')
    } catch (error) { reportError(error, 'read', setRevealError) } finally { copyGuard.current = false; setCopying(null) }
  }
  const revealController = useRef<AbortController | null>(null)
  useEffect(() => { revealController.current?.abort(); setMaterial(null); setRevealError(null); setRevealing(false); return () => revealController.current?.abort() }, [alias.id, alias.auth_generation, alias.credential_profile, alias.lifecycle, alias.revision])
  useEffect(() => {
    const changed = (event: Event) => {
      const sourceID = (event as CustomEvent<{ accountId?: string }>).detail?.accountId
      if (!sourceID || sourceID === alias.source_id) { revealController.current?.abort(); setMaterial(null); setRevealing(false); void detail.refresh() }
    }
    window.addEventListener('icloudspace:aliases-changed', changed)
    return () => window.removeEventListener('icloudspace:aliases-changed', changed)
  }, [alias.source_id, detail.refresh])
  async function reveal() { if (material) { setMaterial(null); return }; if (revealing || !access.canReveal) return; const controller = new AbortController(); revealController.current = controller; setRevealing(true); setRevealError(null); try { const next = alias.credential_profile === 'mailbox' ? (await control.credentials.revealBundle(alias.id, controller.signal)).result.bundle : { api: (await control.credentials.revealAPIKey(alias.id, controller.signal)).result.api }; if (!controller.signal.aborted) setMaterial(next) } catch (error) { if (!controller.signal.aborted) setRevealError(error) } finally { if (!controller.signal.aborted) setRevealing(false) } }
  const secret = (label: string, value?: string) => <div className="credential-item" key={label}><div className="credential-item-heading"><span>{label}</span>{value && <CopyButton value={value} label={`复制 ${label}`} />}</div><code className="mono credential-value">{value || (revealing ? '正在读取凭证…' : '点击显示明文后按需复制')}</code></div>
  return <Sheet open onOpenChange={open => { if (!open) onClose() }} title="邮箱详情" description={alias.address} footer={<><div className="detail-footer-start"><Button variant="secondary" onClick={onClose}>关闭</Button></div><div className="detail-footer-actions">{!access.archived && <Button variant="secondary" disabled={busy || !access.canRotate} onClick={() => onConfirm('rotate', alias)}><RotateCcw size={14} />{alias.credential_profile === 'mailbox' ? '轮换凭证' : '轮换 Key'}</Button>}<Button variant="destructive" disabled={busy || !access.canDelete} onClick={() => onConfirm('delete', alias)}><Trash2 size={14} />{access.archived ? '清理本地数据' : alias.kind === 'apple' ? '删除邮箱' : '归档本地邮箱'}</Button></div></>}>
    <div className="stack mailbox-detail">{!!(detail.error || error || revealError) && <Alert error={error || revealError || detail.error} attention={error || revealError ? "focus" : "notify"} />}<div className="toolbar detail-status"><AliasStatus alias={alias} /><Badge>{credentialLabel(alias)}</Badge>{alias.registration_banned && <Badge tone="danger">检测到注册账户被封禁</Badge>}</div>
      {alias.archive_notice && <AliasArchiveNotice archivedAt={alias.archive_notice.archived_at} reason={alias.archive_notice.reason} />}
      {alias.archive_notice&&alias.kind!=='apple'&&<p className="section-note">此邮箱已在本地归档并撤销访问。历史内容保留，需要移除时请单独确认清理。</p>}
      <div className="detail-primary-actions">{access.archived ? <Button variant="secondary" onClick={() => onMail(alias)}><Eye size={15} />查看历史邮件</Button> : <><Button disabled={!access.canSend || busy} onClick={() => onCompose(alias)}><Mail size={15} />撰写邮件</Button><Button variant="secondary" disabled={!access.canReceive} onClick={() => onMail(alias)}><Eye size={15} />查看邮件</Button></>}</div>
      <section className="detail-section"><div className="detail-section-heading"><h3>邮箱信息</h3></div><dl className="detail-list"><dt>用途备注</dt><dd>{alias.label || '未填写'}</dd><dt>所属主号</dt><dd><Link to={`/accounts/${alias.source_id}`} className="text-link" onClick={onClose}>{accountName}</Link></dd><dt>邮箱分组</dt><dd>{groupName}</dd><dt>最近调用</dt><dd>{formatAliasTime(alias.last_accessed_at)}</dd><dt>最新邮件</dt><dd>{formatAliasTime(alias.latest_received_at)}</dd><dt>最近同步</dt><dd>{formatAliasTime(alias.last_synced_at)}</dd></dl></section>
      {access.pending && <Alert tone="warning">此地址正在等待 Apple 目录确认。确认前不允许发布凭据、启用、轮换或删除。</Alert>}
      {access.deleting && <Alert tone="warning">原删除请求尚未完成确认。仅查询原请求，不会再次提交删除。</Alert>}
      {alias.registration_banned && <Alert tone="warning">该标记来自可信归档邮件中的注册账户封禁证据，不代表邮箱自身被封禁。检测时间：{formatAliasTime(alias.registration_banned_at)}</Alert>}
      {alias.last_sync_error && !access.pending && !access.archived && <Alert tone="warning" title="上次邮箱同步提示" diagnostics={{code:alias.last_sync_error}}>{diagnosticMessage(alias.last_sync_error, '此邮箱上次同步未完成，请查看同步诊断。')}</Alert>}
      {!access.archived && !access.pending && !access.deleting && <section className="detail-section"><div className="detail-section-heading"><div><h3>接入凭证</h3><p className="section-note">{alias.credential_profile === 'legacy_latest' ? '此 API 保留最新快照与获授权的精确消费；查看或导出不会升级 IMAP/OAuth 权限。' : '仅在明确查看时读取明文，不会确认待交付凭据。'}</p></div><Button variant="secondary" size="sm" disabled={revealing || !access.canReveal} loading={revealing} loadingLabel="正在读取…" onClick={() => void reveal()}>{material ? <EyeOff size={14} /> : <Eye size={14} />}{material ? '隐藏明文' : '显示明文'}</Button></div><div className="credential-grid">{secret('API Key', material?.api.key)}{alias.credential_profile === 'mailbox' && <>{secret('IMAP 密码', material && 'imap' in material ? material.imap.password : undefined)}{secret('client ID', material && 'oauth' in material ? material.oauth.client_id : undefined)}{secret('refresh token', material && 'oauth' in material ? material.oauth.refresh_token : undefined)}</>}</div><div className="detail-primary-actions"><Button variant="secondary" disabled={!access.canExport || busy} onClick={() => onExport(alias, 'api_key')}><Download size={14} />导出 API</Button><Button variant="secondary" disabled={!access.canExportMailbox || busy} onClick={() => onExport(alias, 'mailbox')}><Download size={14} />导出 IMAP/OAuth</Button></div></section>}
      {!access.archived && !access.pending && !access.deleting && <section className="detail-section"><div className="detail-section-heading"><h3>复制与接入</h3></div><div className="detail-primary-actions"><Button variant="secondary" disabled={busy || !!copying || !access.canExport || alias.credential_profile === 'legacy_latest'} loading={copying === 'otp'} loadingLabel="正在复制…" onClick={() => void copyAccess('otp')}><Copy size={14} />复制取码格式</Button><Button variant="secondary" disabled={busy || !!copying || !access.canExportMailbox} loading={copying === 'imap'} loadingLabel="正在复制…" onClick={() => void copyAccess('imap')}>复制 IMAP/OAuth</Button><Button variant="secondary" disabled={busy || !!copying || !access.canReveal} loading={copying === 'recent'} loadingLabel="正在复制…" onClick={() => void copyAccess('recent')}>复制收件链接</Button><Button variant="secondary" disabled={busy || !!copying || !access.canExport || alias.credential_profile === 'legacy_latest'} loading={copying === 'raw'} loadingLabel="正在复制…" onClick={() => void copyAccess('raw')}>复制原文链接</Button></div><p className="section-note">取码和原文查看不消费邮件。收件链接仅在明确打开时取走最近一小时尚未消费的邮件，并排入已读同步；请勿自动预加载或重试。</p></section>}
      <AliasDiagnostics alias={alias} />
      <section className="detail-secondary-actions"><div><h3>邮箱状态</h3><p className="section-note">{access.archived ? '已归档并停用；历史邮件保留。' : alias.enabled ? '地址当前已启用；实际接入用途由独立凭据权限决定。' : '当前邮箱已停用；管理备份不会重新启用接入。'}</p></div><Button variant="secondary" disabled={busy || !access.canToggle} onClick={() => onToggle(alias)}>{access.archived ? '已归档' : alias.enabled ? '停用邮箱' : '启用邮箱'}</Button></section>
    </div>
  </Sheet>
}

function AliasDiagnostics({ alias }: { alias: Alias }) {
  const { synchronization } = useControl(), [open, setOpen] = useState(false)
  const diagnostics = useResource(async signal => {
    if (!open) return null
    const state = (await synchronization.get(alias.source_id, signal)).result
    const events = (await synchronization.events(alias.source_id, state.progress ? { round_id: state.progress.round_id } : {}, signal)).result
    return { state, events }
  }, [alias.source_id, open], { poll: false })
  return <details className="detail-section operation-details" open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary>同步诊断与接入详情</summary><dl className="detail-list"><dt>凭据代次</dt><dd>{alias.auth_generation}</dd><dt>最近同步</dt><dd>{formatAliasTime(alias.last_synced_at, true)}</dd></dl>{diagnostics.error && <Alert error={diagnostics.error} />}{diagnostics.loading ? <p>正在读取本轮同步记录…</p> : diagnostics.data ? <><p>所属主号本轮：{diagnostics.data.state.progress?.phase || '暂无运行记录'}</p>{diagnostics.data.events.items.length ? diagnostics.data.events.items.slice(-12).map(item => <p key={item.sequence}>{formatAliasTime(item.at, true)} · {item.progress.phase} · {item.progress.outcome || item.progress.state}</p>) : <p>本轮没有事件记录。</p>}</> : null}</details>
}

function GroupManager({ open, onOpenChange, groups, refresh, onDeleted }: { open: boolean; onOpenChange: (open: boolean) => void; groups: Group[]; refresh: () => Promise<void>; onDeleted: (id: string) => void }) {
  const control = useControl(), toast = useToast(), [name, setName] = useState(''), [editing, setEditing] = useState<Group | null>(null), [deleting, setDeleting] = useState<Group | null>(null), [activeGroupAction, setActiveGroupAction] = useState<'save' | 'delete' | null>(null), guard = useRef(false), [error, setError] = useState<unknown>(null)
  const busy = activeGroupAction !== null
  async function mutate(kind: 'save' | 'delete', action: () => Promise<void>) { if (guard.current) return; guard.current = true; setActiveGroupAction(kind); setError(null); try { await action(); await refresh(); notifyGroups(); notifyAliases() } catch (failure) { setError(failure) } finally { guard.current = false; setActiveGroupAction(null) } }
  return <Modal open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }} title="邮箱分组" description="分组只组织本地邮箱；删除分组会将其中邮箱恢复为未分组。" footer={<Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>完成</Button>}>
    <div className="stack">{!!error && <Alert error={error} attention="focus" />}<form className="stack" onSubmit={event => { event.preventDefault(); if (!name.trim()) return; void mutate('save', async () => { editing ? await control.addresses.renameGroup(editing.id, editing.revision, name.trim()) : await control.addresses.createGroup(name.trim()); setEditing(null); setName(''); toast('分组已保存。', 'success') }) }}><Field label={editing ? '重命名分组' : '新建分组'}><Input value={name} maxLength={100} disabled={busy} placeholder="例如：工作、购物、注册" onChange={event => setName(event.target.value)} /></Field><div className="toolbar"><Button type="submit" loading={activeGroupAction === 'save'} loadingLabel="正在保存…" disabled={busy || !name.trim()}>{editing ? '保存名称' : '创建分组'}</Button>{editing && <Button variant="ghost" type="button" disabled={busy} onClick={() => { setEditing(null); setName('') }}>取消编辑</Button>}</div></form>
      {groups.length ? <div className="stack">{groups.map(group => <div className="toolbar" key={group.id}><div style={{ flex: 1 }}><strong>{group.name}</strong><div className="text-muted">{group.address_count} 个邮箱</div></div><Button variant="secondary" size="sm" disabled={busy} onClick={() => { setEditing(group); setName(group.name); setDeleting(null) }}>重命名</Button><Button variant="secondary" size="sm" disabled={busy} onClick={() => setDeleting(group)}>删除</Button></div>)}</div> : <Empty title="还没有分组" description="创建分组后即可移动单个或勾选的邮箱。" />}
      {deleting && <div className="notice stack"><p>删除“{deleting.name}”？其中 {deleting.address_count} 个邮箱将恢复为未分组，邮箱本身不会删除。</p><div className="toolbar"><Button variant="ghost" disabled={busy} onClick={() => setDeleting(null)}>取消</Button><Button variant="destructive" disabled={busy} loading={activeGroupAction === 'delete'} loadingLabel="正在删除…" onClick={() => void mutate('delete', async () => { await control.addresses.deleteGroup(deleting.id, deleting.revision); onDeleted(deleting.id); if (editing?.id === deleting.id) { setEditing(null); setName('') }; setDeleting(null); toast('分组已删除，邮箱已恢复为未分组。', 'success') })}>确认删除分组</Button></div></div>}
    </div>
  </Modal>
}
