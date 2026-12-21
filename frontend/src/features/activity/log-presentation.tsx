import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../../components/ui'
import { formatMailTime } from '../../mail/display'
import { runtimeStageLabel, runtimeMessage, terminalRuntimeEvent } from '../../control/event-presentation'
import type { AuditRecord, RuntimeEvent, RuntimeEventsPage, RuntimeStream } from '../../control/event-contracts'
import type { SyncProgress } from '../../control/sync-contracts'

// Log presentation concerns extracted from activity.tsx (Cycle 22):
// labels, tones, diagnostic pairs, entry text, and the flow timeline.

export type Log = RuntimeEvent & { stream: RuntimeStream; generation: string | null; record_key: string; synchronization?: SyncProgress }
export type RuntimeWindow = Omit<RuntimeEventsPage, 'items'> & { items: Log[] }
export type Column<T> = { label: string; width: number; render: (row: T) => ReactNode }

export const time = (value: string) => formatMailTime(value)
export const tone = (level: string): 'danger' | 'warning' | 'neutral' => level === 'error' ? 'danger' : level === 'warn' ? 'warning' : 'neutral'
export const levels: Record<string, string> = { debug: '调试', info: '信息', warn: '警告', error: '错误' }
export const phases: Record<string, string> = {
  directory: '同步隐私邮箱目录', mail: '同步邮件', finalize: '写入同步结果', resolve: '核对同步结果',
  round_queued: '本轮已排队', round_succeeded: '本轮完成', round_degraded: '本轮完成，目录存在警告', round_failed: '本轮最终失败',
  round_cancelled: '本轮已取消', round_superseded: '本轮已被替代', round_unknown: '本轮结果待核对',
  attempt_failed: '本次尝试失败', attempt_unknown: '本次尝试结果待核对', attempt_completed: '本次尝试完成',
  segment_pending: '继续下一批邮件', directory_degraded: '目录同步存在警告', admission_failed: '等待同步资源',
  creation_claimed: '开始自动创建', creation_confirmed: '自动创建完成', creation_not_created: '本次未创建',
  creation_rate_cooldown: '远端限流，进入冷却', creation_paused: '自动创建已暂停',
}
const actionLabels: Record<string, string> = {
  'management.session_issued': '登录后台', 'management.logout': '退出登录', 'management.credential_changed': '修改登录密码',
  'account.created': '创建主号', 'account.updated': '更新主号', 'account.deleted': '删除主号',
  'local_cleanup.source_delete': '退休主号并清理本地数据', 'local_cleanup.address_purge': '清理本地归档邮箱',
  'address.created': '创建邮箱', 'address.random_created': '随机创建邮箱', 'address.updated': '更新邮箱', 'address.deleted': '删除邮箱', 'address.archived': '归档邮箱', 'address.moved': '移动邮箱',
  'group.created': '创建分组', 'group.renamed': '修改分组', 'group.deleted': '删除分组',
  'credentials.issue': '发行邮箱凭据', 'credentials.supplement': '补全邮箱凭据', 'credentials.rotate_api_key': '轮换 API Key',
  'credentials.rotate_bundle': '轮换整套凭据', 'credentials.rotate_all': '轮换全部凭据', 'credentials.rotation_cancelled': '取消待处理轮换',
}
export const resourceLabels: Record<string, string> = { operator: '管理员', source: '主号', address: '邮箱', address_group: '邮箱分组', installation: '当前安装', credential_rotation: '凭据轮换', address_set: '邮箱集合' }
export function auditActionLabel(row: AuditRecord): string {
  if (row.action === 'credential_export') return ({ authorized: '授权凭据导出', prepared: '准备凭据导出', failed: '凭据导出失败' } as Record<string, string>)[row.fields.operation_kind?.split('.')[0]] || '导出邮箱凭据'
  return actionLabels[row.action] || row.action
}
export const sourceLabel = (log: Log) => log.synchronization ? 'synchronization' : log.fields.component || (log.stream === 'history' ? '历史记录' : 'system')
export const stageLabel = (log: Log) => runtimeStageLabel(log) || phases[log.phase] || log.phase
export const attributesText = (fields: Record<string, string>) => Object.entries(fields).map(([key, value]) => key + ': ' + value).join('\n')


export function diagnosticPairs(log: Log) {
  return [
    ...(log.error_code ? [{ label: '诊断码', value: log.error_code }] : []),
    ...(log.synchronization?.directory_error_code ? [{ label: '目录诊断码', value: log.synchronization.directory_error_code }] : []),
    ...(log.attempt ? [{ label: '本次尝试', value: String(log.attempt) }] : []),
    ...Object.entries(log.fields).map(([key, value]) => ({ label: ({ attempts: '尝试次数', failed_attempts: '失败尝试', retries: '重试次数', segments: '批次数', duration_ms: '耗时（毫秒）', request_id: '请求编号' } as Record<string, string>)[key] || key, value })),
  ]
}
export function entryText(log: Log) {
  return ['[' + time(log.occurred_at) + '] ' + log.level.toUpperCase() + ' · ' + sourceLabel(log),
    '步骤: ' + stageLabel(log), '消息: ' + runtimeMessage(log), log.source_id ? '主号: #' + log.source_id : '',
    log.round_key ? '流程编号: ' + log.round_key : '', '状态: ' + log.outcome,
    ...diagnosticPairs(log).map(pair => pair.label + ': ' + pair.value)].filter(Boolean).join('\n')
}
export function terminal(log: Log | undefined) {
  return !!log && (log.synchronization?.state === 'finished' || terminalRuntimeEvent(log))
}


export function FlowTimeline({ entries }: { entries: Log[] }) {
  return <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{entries.map(entry => <li key={entry.record_key} style={{ borderLeft: '2px solid var(--border)', padding: '4px 0 14px 18px' }}>
    <div className="toolbar"><Badge tone={tone(entry.level)}>{stageLabel(entry)}</Badge><time className="text-muted">{time(entry.occurred_at)}</time>{entry.synchronization && <span className="text-muted">第 {entry.synchronization.segments} 批 · {entry.synchronization.trigger === 'automatic' ? '自动同步' : entry.synchronization.trigger === 'manual' ? '手动同步' : '公开读取触发'}</span>}</div>
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{runtimeMessage(entry)}</p>
    <p className="text-muted mono">{sourceLabel(entry)}{entry.fields.request_id ? ' · ' + entry.fields.request_id : ''}</p>
    {diagnosticPairs(entry).length > 0 && <details><summary className="text-link">查看诊断详情</summary><dl className="detail-grid">{diagnosticPairs(entry).map(pair => <div key={pair.label}><dt className="text-muted">{pair.label}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{pair.value}</dd></div>)}</dl></details>}
    {entry.synchronization && <details><summary className="text-link">步骤上下文</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(entry.synchronization, null, 2)}</pre></details>}
  </li>)}</ol>
}

export function LogDetail({ log }: { log: Log }) {
  return <>
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{runtimeMessage(log)}</p>
    {diagnosticPairs(log).length > 0 && <dl className="detail-grid">{diagnosticPairs(log).map(pair => <div key={pair.label}><dt className="text-muted">{pair.label}</dt><dd style={{ margin: 0 }}>{pair.value}</dd></div>)}</dl>}
    {attributesText(log.fields) && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{attributesText(log.fields)}</pre>}
  </>
}

export function LogSourceLink({ log }: { log: Log }) {
  return <div><small className="text-muted">主号</small><div>{log.source_id ? <Link className="text-link" to={'/accounts/' + log.source_id}>主号 #{log.source_id}</Link> : '系统'}</div></div>
}
