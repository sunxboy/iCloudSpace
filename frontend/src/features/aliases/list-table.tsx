import { Link } from 'react-router-dom'
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui'
import { VirtualTable } from '../../components/virtual-table'
import { TableTransition } from '../../components/table-transition'
import { TablePlaceholder } from '../../components/table-placeholder'
import { RefreshButton } from '../../components/refresh-button'
import type { AliasColumn } from './columns'
import type { AddressMetadata as Alias } from '../../control/address-contracts'

function AliasTableBody(props: {
  aliases: Alias[]
  columns: AliasColumn[]
  size: number
  loading: boolean
  selection: Set<string>
}) {
  const { aliases, columns, selection } = props
  if (props.size === 0 || props.size > 100) {
    return (
      <VirtualTable
        isRowSelected={row => selection.has(row.id)}
        rows={aliases}
        columns={columns}
        rowKey={row => row.id}
        rowHeight={88}
      />
    )
  }
  return (
    <div className="table-wrap" aria-busy={props.loading} tabIndex={0} aria-label="邮箱列表，可横向滚动">
      <Table
        className="data-table"
        style={{ minWidth: columns.reduce((width, column) => width + (column.width || 120), 0) }}
        containerClassName="overflow-visible"
      >
        <colgroup>{columns.map(column => <col key={column.key} style={{ width: column.width }} />)}</colgroup>
        <TableHeader>
          <TableRow>
            {columns.map(column => <TableHead key={column.key} scope="col" style={{ width: column.width }}>{column.label}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {aliases.map(row => (
            <TableRow key={row.id} data-state={selection.has(row.id) ? 'selected' : undefined} aria-selected={selection.has(row.id)}>
              {columns.map(column => <TableCell key={column.key}>{column.render(row)}</TableCell>)}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function AliasEmptyPlaceholder(props: {
  columns: AliasColumn[]
  hasError: boolean
  emptyTitle: string
  emptyDescription: string
  hasFilters: boolean
  embedded: boolean
  archived: boolean
  refreshPending: boolean
  onRefresh: () => void
  onReset: () => void
}) {
  const action = props.hasError
    ? <RefreshButton variant="secondary" pending={props.refreshPending} onRefresh={props.onRefresh}>重新加载</RefreshButton>
    : props.hasFilters
      ? <Button variant="secondary" onClick={props.onReset}>重置筛选</Button>
      : !props.embedded
        ? <Link to={props.archived ? '/aliases' : '/accounts'} className="text-link">{props.archived ? '查看当前邮箱' : '前往主号'}</Link>
        : undefined
  return (
    <TablePlaceholder
      columns={props.columns}
      title={props.hasError ? '邮箱暂不可用' : props.emptyTitle}
      description={props.hasError ? '请重新读取邮箱列表。' : props.emptyDescription}
      action={action}
    />
  )
}

/** Refresh/transition state consumed by TableTransition. */
export interface AliasTableTransition {
  dataKey: string | null
  stale: boolean
  loading: boolean
  refreshing: boolean
  manualRefreshing: boolean
  initialLoadingVisible: boolean
}
/** Row data consumed by the table body. */
export interface AliasTableBodyData {
  hasData: boolean
  aliases: Alias[]
  columns: AliasColumn[]
  size: number
  selection: Set<string>
}
/** Empty/error placeholder slice. */
export interface AliasTableEmpty {
  hasError: boolean
  emptyTitle: string
  emptyDescription: string
  hasFilters: boolean
  embedded: boolean
  archived: boolean
  onRefresh: () => void
  onReset: () => void
}

export function AliasListTable({ transition, body, empty }: {
  transition: AliasTableTransition
  body: AliasTableBodyData
  empty: AliasTableEmpty
}) {
  return (
    <TableTransition
      dataKey={transition.dataKey}
      stale={transition.stale}
      pending={transition.loading}
      refreshing={transition.refreshing}
      manualRefreshing={transition.manualRefreshing}
      initialLoadingVisible={transition.initialLoadingVisible}
      label="正在更新邮箱列表"
    >
      {transition.loading && !body.hasData
        ? <TablePlaceholder columns={body.columns} loading rowHeight={88} label="正在读取邮箱…" />
        : body.aliases.length
          ? (
            <AliasTableBody
              aliases={body.aliases}
              columns={body.columns}
              size={body.size}
              loading={transition.loading}
              selection={body.selection}
            />
          )
          : (
            <AliasEmptyPlaceholder
              columns={body.columns}
              hasError={empty.hasError}
              emptyTitle={empty.emptyTitle}
              emptyDescription={empty.emptyDescription}
              hasFilters={empty.hasFilters}
              embedded={empty.embedded}
              archived={empty.archived}
              refreshPending={transition.loading || transition.manualRefreshing}
              onRefresh={empty.onRefresh}
              onReset={empty.onReset}
            />
          )}
    </TableTransition>
  )
}
