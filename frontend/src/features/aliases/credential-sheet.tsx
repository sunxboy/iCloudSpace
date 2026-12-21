import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Copy, Download, Eye, EyeOff, Mail, RotateCcw, Trash2 } from 'lucide-react'
import { diagnosticMessage } from '../../lib/diagnostic-message'
import { useControl } from '../../lib/control'
import { useResource } from '../../lib/hooks'
import { Alert, Badge, Button, CopyButton, Sheet, useErrorFeedback, useToast } from '../../components/ui'
import { aliasAccess } from '../alias-archive'
import { AliasArchiveNotice } from '../alias-archive-notice'
import { credentialLabel, formatAliasTime } from './model'
import { AliasStatus } from './columns'
import type { AddressMetadata as Alias } from '../../control/address-contracts'
import type { CredentialBundle } from '../../control/credential-contracts'
import type { CredentialExportKind } from '../../control/credential-exports'
import type { CredentialCopyFormat } from '../../control/credential-copy'
import { credentialCopyURL } from '../../control/credential-copy'
import { copyText } from '../../lib/clipboard'


type AliasAccess = ReturnType<typeof aliasAccess>

/** Credential material reveal/copy: plaintext is read only on
 * explicit reveal, aborted and cleared on alias/auth-generation
 * change or aliases-changed events, and copy never confirms
 * pending deliveries. */
function useCredentialMaterial(alias: Alias, access: AliasAccess, detailRefresh: () => Promise<void>) {
  const control = useControl(), toast = useToast(), reportError = useErrorFeedback()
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
      if (!sourceID || sourceID === alias.source_id) { revealController.current?.abort(); setMaterial(null); setRevealing(false); void detailRefresh() }
    }
    window.addEventListener('icloudspace:aliases-changed', changed)
    return () => window.removeEventListener('icloudspace:aliases-changed', changed)
  }, [alias.source_id, detailRefresh])
  async function reveal() { if (material) { setMaterial(null); return }; if (revealing || !access.canReveal) return; const controller = new AbortController(); revealController.current = controller; setRevealing(true); setRevealError(null); try { const next = alias.credential_profile === 'mailbox' ? (await control.credentials.revealBundle(alias.id, controller.signal)).result.bundle : { api: (await control.credentials.revealAPIKey(alias.id, controller.signal)).result.api }; if (!controller.signal.aborted) setMaterial(next) } catch (error) { if (!controller.signal.aborted) setRevealError(error) } finally { if (!controller.signal.aborted) setRevealing(false) } }
  return { material, revealing, revealError, copying, reveal, copyAccess }
}
type CredentialMaterial = ReturnType<typeof useCredentialMaterial>

function SecretItem({ label, value, revealing }: { label: string; value?: string; revealing: boolean }) {
  return <div className="credential-item"><div className="credential-item-heading"><span>{label}</span>{value && <CopyButton value={value} label={`复制 ${label}`} />}</div><code className="mono credential-value">{value || (revealing ? '正在读取凭证…' : '点击显示明文后按需复制')}</code></div>
}

function SheetFooter({ alias, access, busy, onClose, onConfirm }: {
  alias: Alias; access: AliasAccess; busy: boolean
  onClose: () => void; onConfirm: (kind: 'rotate' | 'delete', row: Alias) => void
}) {
  return <><div className="detail-footer-start"><Button variant="secondary" onClick={onClose}>关闭</Button></div><div className="detail-footer-actions">{!access.archived && <Button variant="secondary" disabled={busy || !access.canRotate} onClick={() => onConfirm('rotate', alias)}><RotateCcw size={14} />{alias.credential_profile === 'mailbox' ? '轮换凭证' : '轮换 Key'}</Button>}<Button variant="destructive" disabled={busy || !access.canDelete} onClick={() => onConfirm('delete', alias)}><Trash2 size={14} />{access.archived ? '清理本地数据' : alias.kind === 'apple' ? '删除邮箱' : '归档本地邮箱'}</Button></div></>
}

function SheetPrimaryActions({ alias, access, busy, onCompose, onMail }: {
  alias: Alias; access: AliasAccess; busy: boolean
  onCompose: (row: Alias) => void; onMail: (row: Alias) => void
}) {
  return <div className="detail-primary-actions">{access.archived ? <Button variant="secondary" onClick={() => onMail(alias)}><Eye size={15} />查看历史邮件</Button> : <><Button disabled={!access.canSend || busy} onClick={() => onCompose(alias)}><Mail size={15} />撰写邮件</Button><Button variant="secondary" disabled={!access.canReceive} onClick={() => onMail(alias)}><Eye size={15} />查看邮件</Button></>}</div>
}

function AliasInfoSection({ alias, accountName, groupName, onClose }: {
  alias: Alias; accountName: string; groupName: string; onClose: () => void
}) {
  return <section className="detail-section"><div className="detail-section-heading"><h3>邮箱信息</h3></div><dl className="detail-list"><dt>用途备注</dt><dd>{alias.label || '未填写'}</dd><dt>所属主号</dt><dd><Link to={`/accounts/${alias.source_id}`} className="text-link" onClick={onClose}>{accountName}</Link></dd><dt>邮箱分组</dt><dd>{groupName}</dd><dt>最近调用</dt><dd>{formatAliasTime(alias.last_accessed_at)}</dd><dt>最新邮件</dt><dd>{formatAliasTime(alias.latest_received_at)}</dd><dt>最近同步</dt><dd>{formatAliasTime(alias.last_synced_at)}</dd></dl></section>
}

function SheetStateAlerts({ alias, access }: { alias: Alias; access: AliasAccess }) {
  return <>
      {access.pending && <Alert tone="warning">此地址正在等待 Apple 目录确认。确认前不允许发布凭据、启用、轮换或删除。</Alert>}
      {access.deleting && <Alert tone="warning">原删除请求尚未完成确认。仅查询原请求，不会再次提交删除。</Alert>}
      {alias.registration_banned && <Alert tone="warning">该标记来自可信归档邮件中的注册账户封禁证据，不代表邮箱自身被封禁。检测时间：{formatAliasTime(alias.registration_banned_at)}</Alert>}
      {alias.last_sync_error && !access.pending && !access.archived && <Alert tone="warning" title="上次邮箱同步提示" diagnostics={{code:alias.last_sync_error}}>{diagnosticMessage(alias.last_sync_error, '此邮箱上次同步未完成，请查看同步诊断。')}</Alert>}
  </>
}

function CredentialMaterialSection({ alias, access, busy, mat, onExport }: {
  alias: Alias; access: AliasAccess; busy: boolean; mat: CredentialMaterial
  onExport: (row: Alias, kind: CredentialExportKind) => void
}) {
  return <>{!access.archived && !access.pending && !access.deleting && <section className="detail-section"><div className="detail-section-heading"><div><h3>接入凭证</h3><p className="section-note">{alias.credential_profile === 'legacy_latest' ? '此 API 保留最新快照与获授权的精确消费；查看或导出不会升级 IMAP/OAuth 权限。' : '仅在明确查看时读取明文，不会确认待交付凭据。'}</p></div><Button variant="secondary" size="sm" disabled={mat.revealing || !access.canReveal} loading={mat.revealing} loadingLabel="正在读取…" onClick={() => void mat.reveal()}>{mat.material ? <EyeOff size={14} /> : <Eye size={14} />}{mat.material ? '隐藏明文' : '显示明文'}</Button></div><div className="credential-grid"><SecretItem label="API Key" value={mat.material?.api.key} revealing={mat.revealing} />{alias.credential_profile === 'mailbox' && <><SecretItem label="IMAP 密码" value={mat.material && 'imap' in mat.material ? mat.material.imap.password : undefined} revealing={mat.revealing} /><SecretItem label="client ID" value={mat.material && 'oauth' in mat.material ? mat.material.oauth.client_id : undefined} revealing={mat.revealing} /><SecretItem label="refresh token" value={mat.material && 'oauth' in mat.material ? mat.material.oauth.refresh_token : undefined} revealing={mat.revealing} /></>}</div><div className="detail-primary-actions"><Button variant="secondary" disabled={!access.canExport || busy} onClick={() => onExport(alias, 'api_key')}><Download size={14} />导出 API</Button><Button variant="secondary" disabled={!access.canExportMailbox || busy} onClick={() => onExport(alias, 'mailbox')}><Download size={14} />导出 IMAP/OAuth</Button></div></section>}</>
}

function CopyAccessSection({ alias, access, busy, mat }: {
  alias: Alias; access: AliasAccess; busy: boolean; mat: CredentialMaterial
}) {
  return <>{!access.archived && !access.pending && !access.deleting && <section className="detail-section"><div className="detail-section-heading"><h3>复制与接入</h3></div><div className="detail-primary-actions"><Button variant="secondary" disabled={busy || !!mat.copying || !access.canExport || alias.credential_profile === 'legacy_latest'} loading={mat.copying === 'otp'} loadingLabel="正在复制…" onClick={() => void mat.copyAccess('otp')}><Copy size={14} />复制取码格式</Button><Button variant="secondary" disabled={busy || !!mat.copying || !access.canExportMailbox} loading={mat.copying === 'imap'} loadingLabel="正在复制…" onClick={() => void mat.copyAccess('imap')}>复制 IMAP/OAuth</Button><Button variant="secondary" disabled={busy || !!mat.copying || !access.canReveal} loading={mat.copying === 'recent'} loadingLabel="正在复制…" onClick={() => void mat.copyAccess('recent')}>复制收件链接</Button><Button variant="secondary" disabled={busy || !!mat.copying || !access.canExport || alias.credential_profile === 'legacy_latest'} loading={mat.copying === 'raw'} loadingLabel="正在复制…" onClick={() => void mat.copyAccess('raw')}>复制原文链接</Button></div><p className="section-note">取码和原文查看不消费邮件。收件链接仅在明确打开时取走最近一小时尚未消费的邮件，并排入已读同步；请勿自动预加载或重试。</p></section>}</>
}

function AliasStatusSection({ alias, access, busy, onToggle }: {
  alias: Alias; access: AliasAccess; busy: boolean; onToggle: (row: Alias) => void
}) {
  return <section className="detail-secondary-actions"><div><h3>邮箱状态</h3><p className="section-note">{access.archived ? '已归档并停用；历史邮件保留。' : alias.enabled ? '地址当前已启用；实际接入用途由独立凭据权限决定。' : '当前邮箱已停用；管理备份不会重新启用接入。'}</p></div><Button variant="secondary" disabled={busy || !access.canToggle} onClick={() => onToggle(alias)}>{access.archived ? '已归档' : alias.enabled ? '停用邮箱' : '启用邮箱'}</Button></section>
}

export function CredentialSheet({ alias: initial, accountName, groupName, error, onClose, onCompose, onMail, onExport, onToggle, onConfirm, busy }: { alias: Alias; accountName: string; groupName: string; error: unknown; onClose: () => void; onCompose: (row: Alias) => void; onMail: (row: Alias) => void; onExport: (row: Alias, kind: CredentialExportKind) => void; onToggle: (row: Alias) => void; onConfirm: (kind: 'rotate' | 'delete', row: Alias) => void; busy: boolean }) {
  const control = useControl(), detail = useResource(async signal => (await control.addresses.get(initial.id, signal)).result, [initial.id, initial.revision], { poll: false })
  const alias = detail.data?.id === initial.id ? detail.data : initial, access = aliasAccess(alias)
  const mat = useCredentialMaterial(alias, access, detail.refresh)
  return <Sheet open onOpenChange={open => { if (!open) onClose() }} title="邮箱详情" description={alias.address} footer={<SheetFooter alias={alias} access={access} busy={busy} onClose={onClose} onConfirm={onConfirm} />}>
    <div className="stack mailbox-detail">{!!(detail.error || error || mat.revealError) && <Alert error={error || mat.revealError || detail.error} attention={error || mat.revealError ? "focus" : "notify"} />}<div className="toolbar detail-status"><AliasStatus alias={alias} /><Badge>{credentialLabel(alias)}</Badge>{alias.registration_banned && <Badge tone="danger">检测到注册账户被封禁</Badge>}</div>
      {alias.archive_notice && <AliasArchiveNotice archivedAt={alias.archive_notice.archived_at} reason={alias.archive_notice.reason} />}
      {alias.archive_notice&&alias.kind!=='apple'&&<p className="section-note">此邮箱已在本地归档并撤销访问。历史内容保留，需要移除时请单独确认清理。</p>}
      <SheetPrimaryActions alias={alias} access={access} busy={busy} onCompose={onCompose} onMail={onMail} />
      <AliasInfoSection alias={alias} accountName={accountName} groupName={groupName} onClose={onClose} />
      <SheetStateAlerts alias={alias} access={access} />
      <CredentialMaterialSection alias={alias} access={access} busy={busy} mat={mat} onExport={onExport} />
      <CopyAccessSection alias={alias} access={access} busy={busy} mat={mat} />
      <AliasDiagnostics alias={alias} />
      <AliasStatusSection alias={alias} access={access} busy={busy} onToggle={onToggle} />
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
