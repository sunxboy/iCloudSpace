import type { ReactNode } from 'react'
import { Copy, Download, FolderCog } from 'lucide-react'
import { Alert, Button, PageHeader, Select } from '../../components/ui'
import { RefreshButton } from '../../components/refresh-button'
import { AnimatePresence, AnimatedSection } from '../../lib/motion'
import { aliasAccess } from '../alias-archive'
import type { PendingAliasAction } from './model'
import type { AddressMetadata as Alias, AddressGroup as Group } from '../../control/address-contracts'

export function AliasListActions(props: {
  archived: boolean
  embedded: boolean
  blocked: boolean
  total: number
  refreshPending: boolean
  onManageGroups: () => void
  onExportAll: (kind: 'api_key' | 'mailbox') => void
  onRefresh: () => void
}) {
  const size = props.embedded ? 'sm' : undefined
  return (
    <>
      <Button variant="secondary" size={size} onClick={props.onManageGroups}><FolderCog size={15} />管理分组</Button>
      {!props.archived && (
        <>
          <Button variant="secondary" size={size} disabled={props.blocked || !props.total} onClick={() => props.onExportAll('api_key')}><Download size={15} />全部 API</Button>
          <Button variant="secondary" size={size} disabled={props.blocked || !props.total} onClick={() => props.onExportAll('mailbox')}>全部 IMAP</Button>
        </>
      )}
      <RefreshButton variant="secondary" size={size} pending={props.refreshPending} onRefresh={props.onRefresh}>刷新</RefreshButton>
    </>
  )
}

export function AliasListHeader(props: { archived: boolean; embedded: boolean; actions: ReactNode }) {
  if (props.embedded) return <div className="toolbar alias-inline-toolbar">{props.actions}</div>
  return (
    <PageHeader
      title={props.archived ? '归档邮箱' : '邮箱'}
      eyebrow={props.archived ? 'ARCHIVE' : 'MAILBOXES'}
      description={props.archived
        ? '查看归档地址的历史邮件并整理分组。接入凭据与发信已停用；历史记录继续保留。'
        : '管理当前隐私地址、分组与接入凭证。已归档地址可从归档邮箱入口查看。'}
      actions={props.actions}
    />
  )
}

export function AliasCopyBar(props: {
  archived: boolean
  blocked: boolean
  total: number
  selectedCount: number
  onCopyAll: (kind: 'otp' | 'imap') => void
  onCopySelected: (kind: 'otp' | 'imap') => void
}) {
  if (props.archived) return null
  return (
    <div className="toolbar" aria-label="复制邮箱接入格式">
      <Button variant="secondary" size="sm" disabled={props.blocked || !props.total} onClick={() => props.onCopyAll('otp')}><Copy size={14} />全部取码</Button>
      <Button variant="secondary" size="sm" disabled={props.blocked || !props.total} onClick={() => props.onCopyAll('imap')}>全部 IMAP/OAuth</Button>
      {props.selectedCount > 0 && (
        <>
          <span className="text-muted">已选 {props.selectedCount} 项</span>
          <Button variant="outline" size="sm" disabled={props.blocked} onClick={() => props.onCopySelected('otp')}>复制选中取码</Button>
          <Button variant="outline" size="sm" disabled={props.blocked} onClick={() => props.onCopySelected('imap')}>复制选中 IMAP</Button>
        </>
      )}
    </div>
  )
}

export function AliasBatchBar(props: {
  archived: boolean
  blocked: boolean
  selected: Alias[]
  moveTarget: string
  groups: Group[]
  onExportSelected: (kind: 'api_key' | 'mailbox') => void
  onMoveSelected: (groupId: string) => void
  onClearSelection: () => void
}) {
  const { selected } = props
  return (
    <AnimatePresence initial={false}>
      {selected.length > 0 && (
        <AnimatedSection key="batch-actions" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
          <div className="notice toolbar">
            <span>已选择当前显示的 {selected.length} 个邮箱</span>
            {!props.archived && (
              <>
                <Button size="sm" variant="outline" disabled={props.blocked || !selected.every(row => aliasAccess(row).canExport)} onClick={() => props.onExportSelected('api_key')}>导出 API（{selected.length}）</Button>
                <Button size="sm" variant="outline" disabled={props.blocked || !selected.every(row => aliasAccess(row).canExportMailbox)} onClick={() => props.onExportSelected('mailbox')}>导出 IMAP</Button>
              </>
            )}
            <Select
              value={props.moveTarget}
              aria-label="将勾选邮箱移动到分组"
              disabled={props.blocked}
              onChange={event => props.onMoveSelected(event.target.value)}
            >
              <option value="">移动到分组…</option>
              <option value="none">未分组</option>
              {props.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
            </Select>
            <Button variant="secondary" size="sm" onClick={props.onClearSelection}>清空选择</Button>
          </div>
        </AnimatedSection>
      )}
    </AnimatePresence>
  )
}

/** Action errors surface here only while no overlay owns them. */
export function AliasListAlert(props: {
  rowsError: unknown
  groupsError: unknown
  accountsError: unknown
  actionError: unknown
  overlayOpen: boolean
}) {
  const showActionError = !props.overlayOpen && props.actionError
  if (!(props.rowsError || props.groupsError || props.accountsError || showActionError)) return null
  return (
    <Alert
      error={showActionError || props.rowsError || props.groupsError || props.accountsError}
      attention={props.actionError ? 'focus' : 'notify'}
    />
  )
}

export function AliasRecoveryAlert({ recoveryRequired }: { recoveryRequired: boolean }) {
  if (!recoveryRequired) return null
  return <Alert tone="warning">本页的待查请求记录暂不可读取或保存。原记录未覆盖；请保留当前页面并检查浏览器存储。</Alert>
}

/** Unresolved original requests: query by original identity only,
 * never resubmitted from this notice. */
export function AliasUnresolvedNotice(props: {
  operations: readonly PendingAliasAction[]
  busy: string
  onQuery: (operation: PendingAliasAction) => void
}) {
  if (props.operations.length === 0) return null
  return (
    <div className="notice stack">
      <span>以下原请求尚未确认；仅查询原标识，不会重复提交。</span>
      {props.operations.map(operation => (
        <div className="toolbar" key={[operation.kind, operation.sourceID, operation.addressID, operation.key].join(':')}>
          <code className="mono">{operation.key}</code>
          <Button
            size="sm"
            variant="secondary"
            disabled={!!props.busy}
            loading={props.busy === 'query-' + operation.key}
            loadingLabel="正在查询…"
            onClick={() => props.onQuery(operation)}
          >
            查询原请求
          </Button>
        </div>
      ))}
    </div>
  )
}
