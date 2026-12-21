import { Link } from 'react-router-dom'
import { ArrowUpRight, LogIn, LogOut, Plus, ShieldCheck } from 'lucide-react'
import { RefreshIcon } from '../../components/animated-icon'
import { Alert, Badge, Button, Field, Input, Panel } from '../../components/ui'
import { diagnosticMessage } from '../../lib/diagnostic-message'
import { AliasArchiveSyncNotice } from '../alias-archive-notice'
import { formatTime, type AccountView, type AppleSessionView, type ScheduleView } from './model'
import type { HMEReconciliation } from '../../control/hme-contracts'
import type { AccountRecovery } from '../../control/account-recovery'

const autoStatus: Record<string, string> = { unconfigured: '尚未配置', disabled: '已关闭', scheduled: '已安排', paused: '已暂停', login_required: '需要 Apple 登录', error: '最近执行异常', running: '正在创建', capacity_reached: '容量已满', unresolved_attempt: '原创建结果待确认' }
const creationAttemptLabels: Record<string, string> = { scheduled: '已安排', claimed: '处理中', confirmed: '已创建', not_created: '未创建', unknown: '结果待确认', cancelled: '已取消' }

/** Session identity/status consumed by the session summary section. */
export interface ApplePanelSession {
  account: AccountView
  custom: boolean
  apple: AppleSessionView | null
  applePending: Extract<AccountRecovery, { kind: 'provider' }> | null | undefined
  authenticated: boolean
  id: string
}
/** Page gate shared by every action button. */
export interface ApplePanelGate { blocked: boolean; busy: string }
/** Session commands (sync / login / disconnect / create). */
export interface ApplePanelActions {
  onSyncAliases: () => void
  onOpenApple: () => void
  onDisconnect: () => void
  onCreateAppleAlias: () => void
}
/** Auto-create schedule state + its commands, consumed only by the
 * auto-create section. */
export interface ApplePanelSchedule {
  schedule: ScheduleView | null
  summary: HMEReconciliation | null
  onSetAuto: (enabled: boolean) => void
  onLoadKeys: () => void
  onResolveAttempt: () => void
}
/** Custom-mailbox random generation form, consumed only by the
 * custom panel. */
export interface ApplePanelCustomForm {
  count: string
  onCountChange: (value: string) => void
  onGenerate: () => void
}

function AppleSessionSummary({ session, gate, actions }: {
  session: ApplePanelSession; gate: ApplePanelGate; actions: ApplePanelActions
}) {
  const { account, apple, applePending, authenticated } = session
  const { blocked, busy } = gate
  return <div className="account-session"><div className="session-summary"><strong>{apple?.appleId || account.email}</strong><p>{apple?.region === 'cn' ? '中国大陆' : '全球'}{apple?.expiresAt ? ` · 有效期至 ${formatTime(apple.expiresAt)}` : authenticated ? ' · 会话已保存' : ' · 登录后即可同步目录'}</p></div><div className="session-actions"><Button variant="outline" size="sm" disabled={blocked || !account.enabled} onClick={() => actions.onCreateAppleAlias()}><Plus size={14} />创建隐私邮箱</Button><Button variant="secondary" size="sm" disabled={blocked || !account.enabled} aria-busy={busy === 'aliases-sync'} onClick={() => void actions.onSyncAliases()}><RefreshIcon refreshing={busy === 'aliases-sync'} size={14} />{busy === 'aliases-sync' ? '目录同步中…' : '同步隐私邮箱'}</Button><Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => actions.onOpenApple()}><LogIn size={14} />{applePending ? '查询原认证' : authenticated ? '重新登录' : '登录 Apple'}</Button>{authenticated && <Button variant="outline" size="sm" disabled={blocked} onClick={() => actions.onDisconnect()}><LogOut size={14} />退出 Apple</Button>}</div></div>
}

function SyncSummaryNotice({ summary, id }: { summary: HMEReconciliation | null; id: string }) {
  return <>
    {summary && <div className="notice">上次目录同步共读取 {summary.active + summary.inactive} 个地址，新增 {summary.imported}，已存在 {summary.existing}，Apple 已停用 {summary.inactive}，因本地容量暂未启用 {summary.pending}，冲突 {summary.conflicts}。
      {summary.skipped_forward > 0 && <>其中 {summary.skipped_forward} 个地址的转发目的地与本主号配置的收件邮箱不同，已跳过。</>}
    </div>}
    <AliasArchiveSyncNotice accountId={id} summary={summary} />
  </>
}

function AutoCreateSection({ session, gate, auto }: {
  session: Pick<ApplePanelSession, 'account' | 'id'>; gate: ApplePanelGate; auto: ApplePanelSchedule
}) {
  const { schedule } = auto
  const { blocked, busy } = gate
  if (!schedule) return <p className="text-muted">自动创建状态暂不可用。</p>
  const plannedTimes = schedule.plannedTimes?.length ? schedule.plannedTimes : schedule.plannedAt ? [schedule.plannedAt] : []
  return <section className="auto-create-section"><div className="automation-heading"><div><h3>自动创建隐私邮箱</h3><p>按当前服务器策略分轮安排，具体时间以返回的计划为准。</p></div><div className="session-actions"><Badge tone={schedule.status === 'error' ? 'danger' : schedule.enabled ? 'success' : 'neutral'}>{autoStatus[schedule.status] || '状态待核对'}</Badge><Button variant={schedule.enabled ? 'outline' : 'secondary'} size="sm" disabled={blocked || (!schedule.enabled && !session.account.enabled)} loading={busy === 'auto'} loadingLabel="正在更新…" onClick={() => void auto.onSetAuto(!schedule.enabled)}>{schedule.enabled ? '关闭自动创建' : '开启自动创建'}</Button></div></div><dl className="detail-facts"><div><dt>下次执行</dt><dd>{formatTime(schedule.nextRunAt, { seconds: true })}</dd></div><div><dt>计划时间</dt><dd>{plannedTimes.length ? plannedTimes.map((time: string | null) => <span className="schedule-time" key={time}>{formatTime(time, { seconds: true })}</span>) : '暂无计划'}</dd></div><div><dt>最近尝试</dt><dd>{formatTime(schedule.lastAttemptedAt, { seconds: true })}</dd></div><div><dt>最近创建</dt><dd>{formatTime(schedule.lastCreatedAt, { seconds: true })}{schedule.lastAliasAddress && <small className="mono">{schedule.lastAliasAddress}</small>}</dd></div></dl>{schedule.lastError && <Alert tone="warning" title="自动创建提示" diagnostics={{ code: schedule.lastError }}>{diagnosticMessage(schedule.lastError, '自动创建遇到问题，请查看最近的创建记录。')}</Alert>}{schedule.raw?.pending_attempt && <div className="panel-actions"><span className="text-muted">原尝试 #{schedule.raw.pending_attempt.id} · {creationAttemptLabels[schedule.raw.pending_attempt.state] || '状态待核对'}</span><Button variant="outline" size="sm" disabled={blocked} loading={busy === 'resolve-attempt'} loadingLabel="正在核对…" onClick={() => void auto.onResolveAttempt()}>解析原尝试</Button></div>}<div className="panel-actions"><Button variant="secondary" size="sm" disabled={blocked} onClick={() => void auto.onLoadKeys()}>领取自动创建凭据</Button><Button variant="outline" size="sm" asChild><Link to={`/activity?account_id=${encodeURIComponent(session.id)}`}>查看主号日志<ArrowUpRight size={14} /></Link></Button></div></section>
}

function CustomGeneratePanel({ session, gate, form }: {
  session: Pick<ApplePanelSession, 'account'>; gate: ApplePanelGate; form: ApplePanelCustomForm
}) {
  const { account } = session
  return <Panel title="生成自定义邮箱" description={`按 8–12 位随机英文数字 + @${account.emailSuffix} 生成；不调用 Apple，主号累计数量不设上限。`}><div className="field-row"><Field label="本次生成数量（1–1000）"><Input type="number" min={1} max={1000} value={form.count} disabled={gate.blocked} onChange={e => form.onCountChange(e.target.value)} /></Field><Button disabled={gate.blocked || !account.enabled || account.syncProgress?.active} loading={gate.busy === 'random'} loadingLabel="正在生成…" onClick={() => void form.onGenerate()}>生成随机邮箱</Button></div></Panel>
}

export function ApplePanel({ session, gate, actions, auto, customForm }: {
  session: ApplePanelSession; gate: ApplePanelGate; actions: ApplePanelActions
  auto: ApplePanelSchedule; customForm: ApplePanelCustomForm
}) {
  if (session.custom) return <CustomGeneratePanel session={session} gate={gate} form={customForm} />
  const { apple, authenticated } = session
  return <Panel title={<span className="row-actions"><ShieldCheck size={16} /> Apple 账户</span>} description="连接隐私邮箱目录，管理自动创建计划。" actions={<Badge tone={authenticated ? 'success' : apple?.status === 'expired' ? 'warning' : 'neutral'}>{authenticated ? 'Apple 已登录' : apple?.status === 'expired' ? 'Apple 登录已过期' : apple ? 'Apple 未登录' : '登录状态暂不可用'}</Badge>}>
    <AppleSessionSummary session={session} gate={gate} actions={actions} />
    <SyncSummaryNotice summary={auto.summary} id={session.id} />
    <AutoCreateSection session={session} gate={gate} auto={auto} />
  </Panel>
}
