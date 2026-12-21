import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Server } from 'lucide-react'
import { Alert, Badge, Button, CopyButton, Input, Modal, Panel, Progress } from '../../components/ui'
import { diagnosticMessage } from '../../lib/diagnostic-message'
import { formatIMAPEndpoint, formatTime, receiveLabel, syncProgressPresentation, type AccountView } from './model'

type SyncProgress = ReturnType<typeof syncProgressPresentation>

function syncStateLabel(account: AccountView, progress: SyncProgress): string {
  if (!account.enabled) return '已停用'
  if (!account.syncObserved) return '详情查看'
  if (progress.active) return progress.label
  if (account.syncProgress === null && account.lastSyncedAt && account.lastSyncStatus === 'pending') return '暂无当前进度'
  return { ok: '同步正常', error: '同步异常', degraded: '部分完成', unknown: '结果待确认', cancelled: '已取消', superseded: '配置已变更', pending: '待同步' }[account.lastSyncStatus]
}

function syncStateTone(account: AccountView, progress: SyncProgress): 'neutral' | 'success' | 'warning' | 'danger' {
  if (!account.enabled || progress.active) return 'neutral'
  if (account.lastSyncStatus === 'degraded' || account.lastSyncStatus === 'unknown') return 'warning'
  if (account.lastSyncStatus === 'ok') return 'success'
  if (account.lastSyncStatus === 'error') return 'danger'
  return 'neutral'
}

/** The last sync failed on an expired Apple directory session that has
 * since been restored, so the hint can invite a fresh sync. */
function directoryLoginRestored(authenticated: boolean, lastSyncError: string): boolean {
  return authenticated && ['login_required', 'authentication_required', 'directory_authentication_required'].includes(lastSyncError || '')
}

export function SyncState({ account, details = false }: { account: AccountView, details?: boolean }) {
  const progress = syncProgressPresentation(account.syncProgress)
  const label = syncStateLabel(account, progress)
  const tone = syncStateTone(account, progress)
  return <div className="stack" style={{ gap: 5 }}><Badge tone={tone}>{label}</Badge>{progress.active && account.enabled && <><small className="text-muted">{progress.stageLabel}{progress.percentage !== null ? ` · ${Math.round(progress.percentage)}%` : ''}</small>{details && <Progress aria-label={progress.stageLabel} value={progress.percentage} className="mt-1 h-1.5" />}</>}</div>
}

export function ImapPanel({ account, id, custom, authenticated, blocked, busy, sourceSecret, onRevealSource, onCloseSecret }: {
  account: AccountView
  id: string
  custom: boolean
  authenticated: boolean
  blocked: boolean
  busy: string
  sourceSecret: string | null
  onRevealSource: () => void
  onCloseSecret: () => void
}) {
  const [errorOpen, setErrorOpen] = useState(false)
  const loginRestored = directoryLoginRestored(authenticated, account.lastSyncError)
  return <>
    <Panel title={<span className="row-actions"><Server size={16} /> IMAP 连接与同步</span>} actions={<div className="row-actions">{!account.syncProgress?.active && <SyncState account={account} />}<Button variant="outline" size="sm" disabled={blocked} loading={busy === 'source-reveal'} loadingLabel="正在读取…" onClick={() => void onRevealSource()}>查看连接凭据</Button></div>}><dl className="detail-facts"><div><dt>收件规则</dt><dd>{receiveLabel(account)}</dd></div><div><dt>IMAP 服务</dt><dd className="mono">{formatIMAPEndpoint(account)}</dd></div><div><dt>登录身份</dt><dd>{account.imapUsername}</dd></div><div><dt>最近同步</dt><dd>{formatTime(account.lastSyncedAt, { seconds: true })}</dd></div><div><dt>所属邮箱</dt><dd>{account.aliasCount ?? '未提供'} 个</dd></div><div><dt>邮箱类型</dt><dd>{custom ? `自定义 · @${account.emailSuffix}` : 'iCloud 隐私邮箱'}</dd></div></dl>{account.syncProgress?.active && <div className="account-sync-progress"><SyncState account={account} details /></div>}{account.lastSyncError && <div className="stack"><Alert tone={loginRestored ? 'info' : 'warning'} title="上次同步提示" diagnostics={{code:account.lastSyncError}}>{loginRestored ? '上次同步目录时 Apple 会话已失效。当前已登录，可以再次同步隐私邮箱。' : diagnosticMessage(account.lastSyncError, '本轮同步有步骤未完成，请查看同步诊断。')}</Alert><div className="panel-actions"><Button variant="secondary" size="sm" onClick={() => setErrorOpen(true)}>查看同步诊断</Button></div></div>}</Panel>
        <Modal open={sourceSecret!==null} onOpenChange={open => { if (!open) onCloseSecret() }} title="连接凭据" description="仅在本弹窗短暂持有，关闭后清除页面引用。" footer={<CopyButton value={sourceSecret||''} label="复制 IMAP 密码"/>}><Input type="password" readOnly value={sourceSecret||''} aria-label="当前连接密码"/></Modal><Modal open={errorOpen} onOpenChange={setErrorOpen} title="完整同步诊断" description="诊断是纯文本展示，不执行其中的 HTML。" wide footer={<CopyButton value={account.lastSyncErrorLog || account.lastSyncError || ''} label="复制完整诊断" />}><pre className="mono" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '55vh', overflow: 'auto' }}>{account.lastSyncErrorLog || account.lastSyncError}</pre><Link className="text-link" to={`/activity?account_id=${encodeURIComponent(id)}`} onClick={() => setErrorOpen(false)}>查看主号运行日志</Link></Modal>
  </>
}
