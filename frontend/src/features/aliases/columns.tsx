import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { KeyRound, Send } from 'lucide-react'
import { Badge, Button, Checkbox, Select } from '../../components/ui'
import { aliasAccess } from '../alias-archive'
import { credentialLabel, formatAliasTime } from './model'
import type { AddressMetadata as Alias, AddressGroup as Group } from '../../control/address-contracts'

export function AliasStatus({ alias }: { alias: Alias }) {
  if (alias.lifecycle === 'archived') return <Badge tone="neutral">已归档</Badge>
  if (alias.lifecycle === 'pending') return <Badge tone="warning">等待目录确认</Badge>
  if (alias.lifecycle === 'deletion_pending') return <Badge tone="warning">删除状态待核对</Badge>
  if (!alias.enabled) return <Badge tone="neutral">已停用</Badge>
  if (['error', 'failed'].includes(alias.last_sync_state)) return <Badge tone="danger">同步异常</Badge>
  if (['ok', 'success', 'synced'].includes(alias.last_sync_state)) return <Badge tone="success">同步正常</Badge>
  return <Badge tone="neutral">{alias.last_sync_state === 'syncing' ? '同步中' : '已启用'}</Badge>
}

export interface AliasColumn {
  key: string
  label: ReactNode
  width?: number
  render: (row: Alias) => ReactNode
}

/** Table columns for the alias list. Pure presentation: selection,
 * group-move, copy, mail, compose and detail opening are injected
 * callbacks owned by the page / operations hook. Deps are grouped
 * by concern and each column builder receives only its slice. */
export interface AliasColumnView {
  embedded: boolean
  archived: boolean
  stale: boolean
  blocked: boolean
}
export interface AliasColumnSelection {
  aliases: Alias[]
  selected: Alias[]
  allSelected: boolean
  selection: Set<string>
  onSelectAll: (checked: boolean) => void
  onToggleSelection: (row: Alias, checked: boolean) => void
}
export interface AliasColumnNames {
  groups: Group[]
  accountName: (row: Alias) => string
  groupName: (row: Alias) => string
}
export interface AliasColumnActions {
  onOpenCredential: (row: Alias) => void
  onMove: (items: Alias[], group: string) => void
  onCopyOtp: (row: Alias) => void
  onOpenMail: (row: Alias) => void
  onCompose: (row: Alias) => void
}
export interface AliasColumnDeps {
  view: AliasColumnView
  selection: AliasColumnSelection
  names: AliasColumnNames
  actions: AliasColumnActions
}

function selectColumn(view: AliasColumnView, sel: AliasColumnSelection): AliasColumn {
  const { stale } = view
  const { aliases, selected, allSelected, selection } = sel
  return { key: 'select', label: <Checkbox disabled={stale || !aliases.length} checked={allSelected ? true : selected.length ? 'indeterminate' : false} aria-label="勾选当前显示的邮箱" onCheckedChange={checked => sel.onSelectAll(checked === true)} />, width: 44, render: row => <Checkbox aria-label={`勾选 ${row.address}`} disabled={stale} checked={selection.has(row.id)} onCheckedChange={checked => sel.onToggleSelection(row, checked === true)} /> }
}
function addressColumn(view: AliasColumnView, actions: AliasColumnActions): AliasColumn {
  const { stale } = view
  return { key: 'address', label: '邮箱 / 用途', width: 220, render: row => <div><Button variant="link" className="mailbox-address-link" type="button" disabled={stale} title={row.address} aria-label={`查看 ${row.address} 的${aliasAccess(row).archived ? '归档详情' : '详情与凭证'}`} onClick={() => actions.onOpenCredential(row)}><span className={`mailbox-address-text${aliasAccess(row).archived ? ' text-muted-foreground' : ''}`}>{row.address}</span></Button><div className="text-muted mailbox-purpose" title={row.label}>{row.label || '未填写用途备注'}</div>{row.registration_banned && <Badge tone="danger">注册账户封禁</Badge>}</div> }
}
function accountColumn(names: AliasColumnNames): AliasColumn {
  const { accountName } = names
  return { key: 'account', label: '所属主号', width: 170, render: (row: Alias) => <Link className="text-link" title={accountName(row)} style={{ display: 'block', maxWidth: 142, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} to={`/accounts/${row.source_id}`}>{accountName(row)}</Link> }
}
function groupColumn(view: AliasColumnView, names: AliasColumnNames, actions: AliasColumnActions): AliasColumn {
  const { blocked } = view
  const { groups, groupName } = names
  return { key: 'group', label: '分组', width: 154, render: row => <Select className="w-[126px] text-xs data-[size=default]:h-8" title={groupName(row)} aria-label={`${row.address} 的分组`} value={row.group_id || ''} disabled={blocked} onChange={event => actions.onMove([row], event.target.value)}><option value="">未分组</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</Select> }
}
function timeColumn(view: AliasColumnView): AliasColumn {
  const { archived } = view
  return { key: archived ? 'archivedAt' : 'lastAccessed', label: archived ? '归档时间 / 原因' : '最近调用 / 最新邮件', width: 160, render: row => <div style={{ whiteSpace: 'nowrap' }}><span>{formatAliasTime(archived ? row.archive_notice?.archived_at : row.last_accessed_at)}</span><div className="text-muted">{archived ? row.archive_notice?.reason === 'remote_missing' ? '目录已无此地址' : '保留历史归档' : formatAliasTime(row.latest_received_at)}</div></div> }
}
function statusColumn(): AliasColumn {
  return { key: 'status', label: '状态', width: 120, render: row => <div className="stack" style={{ gap: 5 }}><AliasStatus alias={row} /><span className="text-muted" style={{ whiteSpace: 'nowrap' }}>{aliasAccess(row).archived ? '接入已停用' : credentialLabel(row)}</span></div> }
}
function actionsColumn(view: AliasColumnView, actions: AliasColumnActions): AliasColumn {
  const { stale, blocked } = view
  return { key: 'actions', label: '操作', width: 196, render: row => <div className="row-actions" style={{ gap: 4 }}>{!aliasAccess(row).archived && <Button size="sm" variant="secondary" className="text-xs" title={`复制 ${row.address} 的取码格式`} disabled={blocked || !aliasAccess(row).canExport || row.credential_profile === 'legacy_latest'} onClick={() => actions.onCopyOtp(row)}>取码</Button>}<Button size="sm" variant="secondary" className="text-xs" disabled={stale || !aliasAccess(row).canReceive} onClick={() => actions.onOpenMail(row)}>{aliasAccess(row).archived ? '历史邮件' : '邮件'}</Button>{!aliasAccess(row).archived && <Button size="icon-sm" variant="secondary" title={`从 ${row.address} 发信`} aria-label={`从 ${row.address} 发信`} disabled={blocked || !aliasAccess(row).canSend} onClick={() => actions.onCompose(row)}><Send size={14} /></Button>}<Button size="icon-sm" variant="secondary" title={`管理 ${row.address}`} aria-label={`管理 ${row.address}`} disabled={stale} onClick={() => actions.onOpenCredential(row)}><KeyRound size={15} /></Button></div> }
}

export function buildAliasColumns(deps: AliasColumnDeps): AliasColumn[] {
  const { view, selection, names, actions } = deps
  return [
    selectColumn(view, selection),
    addressColumn(view, actions),
    ...(!view.embedded ? [accountColumn(names)] : []),
    groupColumn(view, names, actions),
    timeColumn(view),
    statusColumn(),
    actionsColumn(view, actions),
  ]
}
