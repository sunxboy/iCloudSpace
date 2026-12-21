import type { FormEvent } from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { Button, Field, Input, Panel, Select, Switch } from '../../components/ui'
import { RefreshButton } from '../../components/refresh-button'
import type { Account } from '../../control/contracts'
import type { EventLevel, RuntimeStream } from '../../control/event-contracts'

// Runtime-log filter/pagination controls extracted from activity.tsx
// (Cycle 22). Props are grouped by concern: current filter values,
// search-box state, account options, view toggles, and actions; each
// toolbar section consumes only its own groups.

export interface RuntimeFilterValues {
  level: EventLevel | undefined
  sourceID: string
  stream: RuntimeStream
  query: string
  roundKey: string
}
export interface RuntimeSearchState {
  keyword: string
  roundSearch: string
  accountSearch: string
  onKeyword: (value: string) => void
  onRoundSearch: (value: string) => void
  onAccountSearch: (value: string) => void
  onSubmit: (event: FormEvent) => void
}
export interface RuntimeViewState {
  autoRefresh: boolean
  browsingHistory: boolean
  onAutoRefresh: (value: boolean) => void
}

function FilterToolbar({ values, search, accounts, onChangeFilter, onReset }: {
  values: RuntimeFilterValues
  search: RuntimeSearchState
  accounts: Account[]
  onChangeFilter: (name: string, value: string) => void
  onReset: () => void
}) {
  const { level, sourceID, query, roundKey } = values
  return <div className="toolbar" style={{ alignItems: 'end' }}>
    <Field label="级别"><Select aria-label="日志级别" value={level || ''} onChange={e => onChangeFilter('level', e.target.value)}><option value="">全部级别</option><option value="debug">调试</option><option value="info">信息</option><option value="warn">警告</option><option value="error">错误</option></Select></Field>
    <Field label="主号"><Select aria-label="筛选主号" value={sourceID} onChange={e => onChangeFilter('source_id', e.target.value)}><option value="">全部主号</option>{sourceID && !accounts.some(account => account.id === sourceID) && <option value={sourceID}>主号 #{sourceID}</option>}{accounts.map(account => <option key={account.id} value={account.id}>{account.display_name || account.address_namespace} · #{account.id}</option>)}</Select></Field>
    <Field label="查找主号"><Input aria-label="查找日志主号" placeholder="名称或邮箱" value={search.accountSearch} maxLength={200} onChange={e => search.onAccountSearch(e.target.value)} /></Field>
    <Field label="关键词"><Input aria-label="日志关键词" placeholder="搜索消息和上下文" maxLength={200} value={search.keyword} onChange={e => search.onKeyword(e.target.value)} /></Field>
    <Button type="submit" variant="outline"><Search size={14} />筛选</Button>
    {(level || sourceID || query || roundKey) && <Button type="button" variant="ghost" onClick={onReset}>重置</Button>}
  </div>
}

function ScopeToolbar({ values, search, view, onChangeFilter }: {
  values: RuntimeFilterValues
  search: RuntimeSearchState
  view: RuntimeViewState
  onChangeFilter: (name: string, value: string) => void
}) {
  const { stream, roundKey } = values
  return <>
    <div className="toolbar" style={{ alignItems: 'end' }}>
      <Field label="日志范围"><Select aria-label="日志范围" value={stream} onChange={e => onChangeFilter('stream', e.target.value)}><option value="live">当前进程</option><option value="history">保留历史</option></Select></Field>
      <Field label="流程编号"><Input aria-label="日志流程编号" placeholder="按原流程编号筛选" value={search.roundSearch} maxLength={128} onChange={e => search.onRoundSearch(e.target.value)} /></Field>
      <label className="checkbox-label"><Switch checked={view.autoRefresh} onCheckedChange={view.onAutoRefresh} />自动刷新最新页</label><span className="text-muted">{view.browsingHistory ? '浏览历史页时自动刷新暂停' : stream === 'history' ? '保留历史使用独立编号，不与当前进程合并。' : '进程重启或窗口覆盖会使旧记录不可用。'}</span>
    </div>
    {roundKey && <div className="notice mono">已限定流程：{roundKey}</div>}
  </>
}

export function RuntimeFilterPanel({ values, search, accounts, view, refresh, onChangeFilter, onReset }: {
  values: RuntimeFilterValues
  search: RuntimeSearchState
  accounts: Account[]
  view: RuntimeViewState
  refresh: { pending: boolean; onRefresh: () => void }
  onChangeFilter: (name: string, value: string) => void
  onReset: () => void
}) {
  return <Panel title="运行日志" description="查看当前进程与保留历史中的同步、自动创建和请求诊断。" actions={<RefreshButton variant="outline" pending={refresh.pending} onRefresh={refresh.onRefresh}>刷新最新</RefreshButton>}>
    <form className="stack" onSubmit={search.onSubmit}>
      <FilterToolbar values={values} search={search} accounts={accounts} onChangeFilter={onChangeFilter} onReset={onReset} />
      <ScopeToolbar values={values} search={search} view={view} onChangeFilter={onChangeFilter} />
    </form>
  </Panel>
}

const pageSizes = [20, 50, 100, 500, 1000, 0]

export function RuntimePaginationBar({ count, size, page, hasNext, busy, onSize, onPrev, onNext }: {
  count: number
  size: number
  page: number
  hasNext: boolean
  busy: boolean
  onSize: (value: number) => void
  onPrev: () => void
  onNext: () => void
}) {
  return <div className="toolbar" style={{ justifyContent: 'space-between' }}>
    <span className="text-muted">本页 {count} 条{size === 0 ? ' · 最多显示 2,000 条' : ' · 第 ' + page + ' 页'}</span>
    <div className="row-actions"><Select aria-label="运行日志每页条数" value={size} onChange={e => onSize(Number(e.target.value))}>{pageSizes.map(value => <option key={value} value={value}>{value ? value + ' 条/页' : '当前窗口全部'}</option>)}</Select>
      <Button variant="outline" size="sm" disabled={busy || page === 1 || size === 0} onClick={onPrev}><ChevronLeft size={14} />上一页</Button>
      <Button variant="outline" size="sm" disabled={busy || !hasNext || size === 0} onClick={onNext}>更早记录<ChevronRight size={14} /></Button>
    </div>
  </div>
}
