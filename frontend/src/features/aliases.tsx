import { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { useControl, useControlSession } from '../lib/control'
import { HistoricalRemovals } from './historical-removals'
import { useResource } from '../lib/hooks'
import { Pagination, useErrorFeedback, useToast } from '../components/ui'
import { aliasViewArchiveFilter, legacyAliasArchivePath } from './alias-archive'
import type { AliasView } from '../lib/alias-routes'
import { AliasActions, aliasFilter, loadAliasRows, notifyAliases, notifyGroups } from './aliases/model'
import type { AliasRows } from './aliases/model'
import { buildAliasColumns } from './aliases/columns'
import { AliasOverlays } from './aliases/overlays'
import { useAliasOperations } from './aliases/use-alias-operations'
import { accountNameFor, accountOptionsFor, aliasEmptyTexts, allAliasesSelected, groupNameFor, hasAliasFilters } from './aliases/list-model'
import { AliasBatchBar, AliasCopyBar, AliasListActions, AliasListAlert, AliasListHeader, AliasRecoveryAlert, AliasUnresolvedNotice } from './aliases/list-chrome'
import { AliasFilterBar } from './aliases/filter-bar'
import { AliasListTable } from './aliases/list-table'
import type { AddressMetadata as Alias, AddressGroup as Group } from '../control/address-contracts'
import type { Account } from '../control/contracts'

export function AliasesPage({ view = 'current' }: { view?: AliasView }) {
  const [params] = useSearchParams()
  const legacyPath = legacyAliasArchivePath(params)
  return legacyPath ? <Navigate replace to={legacyPath} /> : <AliasList view={view} />
}

export function AliasList({ accountId, embedded = false, view = 'current' }: { accountId?: string; embedded?: boolean; view?: AliasView }) {
  const control = useControl()
  const session = useControlSession()
  const toast = useToast()
  const reportError = useErrorFeedback()
  const [params, setParams] = useSearchParams()
  const groupId = params.get('groupId') || ''
  const archiveValue = aliasViewArchiveFilter(view)
  const archived = view === 'archived'
  const [selectedAccount, setSelectedAccount] = useState(() => params.get('sourceId') || '')
  const [selectedAccountOption, setSelectedAccountOption] = useState<Account | null>(null)
  const scope = accountId || selectedAccount
  const interactionScope = JSON.stringify([scope, view])
  const [queryDraft, setQueryDraft] = useState('')
  const [query, setQuery] = useState('')
  const [withoutMail, setWithoutMail] = useState(false)
  const [size, setSize] = useState(20)
  const filterKey = JSON.stringify([scope, query, groupId, withoutMail, archiveValue, size])
  const [pagination, setPagination] = useState({ key: filterKey, page: 1 })
  const page = pagination.key === filterKey ? pagination.page : 1
  const setPage = (value: number) => setPagination({ key: filterKey, page: value })
  const filters = { source: scope, group: groupId, query, withoutMail, archive: archiveValue }
  const actions = useMemo(() => {
    const key = 'space.aliases.operations.v1:' + control.basePath + ':' + (session.operator?.id || 'unresolved')
    try {
      return new AliasActions(control, { key, storage: window.sessionStorage })
    } catch {
      return new AliasActions(control, {
        key,
        storage: {
          getItem() { throw new Error() },
          setItem() { throw new Error() },
        },
      })
    }
  }, [control, session.operator?.id])
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [accountSearch, setAccountSearch] = useState('')
  const [accountQuery, setAccountQuery] = useState('')
  const [showAccountSearch, setShowAccountSearch] = useState(false)
  const groups = useResource<Group[]>(async signal => (await control.addresses.groups(signal)).result, [], { poll: false })
  const accounts = useResource(
    async signal => (await control.accounts.list({ page: 1, page_size: 50, query: accountQuery }, signal)).result,
    [accountQuery],
    { poll: false },
  )
  const rows = useResource<AliasRows>(
    signal => loadAliasRows(control.addresses, aliasFilter(filters), page, size, signal),
    [scope, query, groupId, withoutMail, archiveValue, page, size],
    { poll: true, keepPreviousData: true, initialLoadingFeedback: true },
  )
  const aliases = rows.data?.items || []
  const total = rows.data?.total || 0
  const selected = useMemo(
    () => rows.stale ? [] : aliases.filter(row => selection.has(row.id)),
    [aliases, selection, rows.stale],
  )
  const allSelected = allAliasesSelected(rows.stale, aliases.length, selected.length)
  const accountOptions = accountOptionsFor(selectedAccountOption, selectedAccount, accounts.data?.items)
  const accountName = (row: Alias) => accountNameFor(row, accountOptions)
  const groupName = (row: Alias) => groupNameFor(row, groups.data)
  const unresolved = actions.awaitingQuery
  const pendingFor = (row: Alias) => unresolved.some(item => item.addressID === row.id)
  function changed(sourceID?: string) {
    notifyAliases(sourceID || scope)
    notifyGroups()
  }
  const ops = useAliasOperations({
    control, actions, scope, view, interactionScope, filterKey, filters, total,
    changed, clearSelection: () => setSelection(new Set()), toast, reportError,
  })
  const {
    busy, actionError, setGroupManager, moveTarget, setMoveTarget,
    confirmation, credentialAlias, exportChoice, setExportChoice,
    copyAliases, moveAliases, queryOperation,
  } = ops
  const blocked = !!busy || rows.stale
  useEffect(() => {
    if (params.get('manageGroups') === '1') {
      setGroupManager(true)
      const next = new URLSearchParams(params)
      next.delete('manageGroups')
      setParams(next, { replace: true })
    }
  }, [params, setParams])
  useEffect(() => { setSelectedAccount(params.get('sourceId') || '') }, [params.get('sourceId')])
  const previousView = useRef(view)
  useEffect(() => {
    if (previousView.current !== view) {
      setGroupManager(false)
      setShowAccountSearch(false)
      setMoveTarget('')
      previousView.current = view
    }
  }, [view])
  useEffect(() => {
    const timer = setTimeout(() => setAccountQuery(accountSearch.trim()), 220)
    return () => clearTimeout(timer)
  }, [accountSearch])
  useEffect(() => { setPagination({ key: filterKey, page: 1 }); setSelection(new Set()) }, [filterKey])
  useEffect(() => { setSelection(new Set()) }, [page])
  useEffect(() => {
    if (rows.stale) return
    if (rows.data && size > 0 && page > Math.max(1, Math.ceil(total / size))) {
      setPage(Math.max(1, Math.ceil(total / size)))
    }
    const ids = new Set(aliases.map(row => row.id))
    setSelection(current => new Set([...current].filter(id => ids.has(id))))
  }, [rows.data, rows.stale])
  useEffect(() => {
    const changed = (event: Event) => {
      const source = (event as CustomEvent<{ accountId?: string }>).detail?.accountId
      if (!scope || !source || scope === source) {
        void rows.refresh()
        void groups.refresh()
      }
    }
    const groupChanged = () => { void groups.refresh() }
    window.addEventListener('icloudspace:aliases-changed', changed)
    window.addEventListener('icloudspace:groups', groupChanged)
    return () => {
      window.removeEventListener('icloudspace:aliases-changed', changed)
      window.removeEventListener('icloudspace:groups', groupChanged)
    }
  }, [scope, rows.refresh, groups.refresh])
  function changeGroup(value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set('groupId', value)
    else next.delete('groupId')
    setParams(next)
  }
  function resetFilters() {
    const next = new URLSearchParams(params)
    next.delete('archived')
    next.delete('groupId')
    next.delete('sourceId')
    setParams(next)
    setQueryDraft('')
    setQuery('')
    setSelectedAccount('')
    setWithoutMail(false)
    setPage(1)
  }
  function search() {
    const next = queryDraft.trim()
    setQuery(next)
    setPage(1)
    if (next === query && page === 1) void rows.refresh()
  }
  function selectAccount(value: string) {
    setSelectedAccount(value)
    setSelectedAccountOption(accountOptions.find(item => item.id === value) || null)
  }
  const hasFilters = hasAliasFilters(query, groupId, scope, withoutMail)
  const emptyTexts = aliasEmptyTexts(archived, hasFilters)
  const columns = buildAliasColumns({
    embedded, archived, stale: rows.stale, blocked, aliases, selected, allSelected, selection,
    groups: groups.data || [], accountName, groupName,
    onSelectAll: checked => setSelection(checked ? new Set(aliases.map(row => row.id)) : new Set()),
    onToggleSelection: (row, checked) => setSelection(current => {
      const next = new Set(current)
      if (checked) next.add(row.id)
      else next.delete(row.id)
      return next
    }),
    onOpenCredential: ops.setCredentialAlias,
    onMove: moveAliases,
    onCopyOtp: row => copyAliases('otp', [row.id]),
    onOpenMail: ops.setMailAlias,
    onCompose: ops.setComposeAlias,
  })
  const listActions = (
    <AliasListActions
      archived={archived}
      embedded={embedded}
      blocked={blocked}
      total={total}
      refreshPending={rows.loading || rows.manualRefreshing}
      onManageGroups={() => setGroupManager(true)}
      onExportAll={kind => setExportChoice({ kind })}
      onRefresh={rows.refresh}
    />
  )
  return (
    <section className="stack">
      <AliasListHeader archived={archived} embedded={embedded} actions={listActions} />
      <AliasCopyBar
        archived={archived}
        blocked={blocked}
        total={total}
        selectedCount={selected.length}
        onCopyAll={kind => copyAliases(kind)}
        onCopySelected={kind => copyAliases(kind, selected.map(row => row.id))}
      />
      <AliasFilterBar
        archived={archived}
        accountId={accountId}
        queryDraft={queryDraft}
        onQueryDraft={setQueryDraft}
        onSearch={search}
        onReset={resetFilters}
        selectedAccount={selectedAccount}
        accountOptions={accountOptions}
        onSelectAccount={selectAccount}
        showAccountSearch={showAccountSearch}
        onToggleAccountSearch={() => setShowAccountSearch(!showAccountSearch)}
        accountSearch={accountSearch}
        onAccountSearch={setAccountSearch}
        groupId={groupId}
        groups={groups.data || []}
        onChangeGroup={changeGroup}
        withoutMail={withoutMail}
        onWithoutMail={setWithoutMail}
      />
      <AliasListAlert
        rowsError={rows.error}
        groupsError={groups.error}
        accountsError={accounts.error}
        actionError={actionError}
        overlayOpen={Boolean(confirmation || credentialAlias || exportChoice)}
      />
      <AliasRecoveryAlert recoveryRequired={actions.recoveryRequired} />
      <AliasUnresolvedNotice operations={unresolved} busy={busy} onQuery={queryOperation} />
      <AliasBatchBar
        archived={archived}
        blocked={blocked}
        selected={selected}
        moveTarget={moveTarget}
        groups={groups.data || []}
        onExportSelected={kind => setExportChoice({ kind, ids: selected.map(row => row.id) })}
        onMoveSelected={value => { setMoveTarget(value); if (value) moveAliases(selected, value) }}
        onClearSelection={() => setSelection(new Set())}
      />
      <AliasListTable
        dataKey={rows.dataKey}
        stale={rows.stale}
        loading={rows.loading}
        refreshing={rows.refreshing}
        manualRefreshing={rows.manualRefreshing}
        initialLoadingVisible={rows.initialLoadingVisible}
        hasData={Boolean(rows.data)}
        aliases={aliases}
        columns={columns}
        size={size}
        selection={selection}
        hasError={Boolean(rows.error)}
        emptyTitle={emptyTexts.title}
        emptyDescription={emptyTexts.description}
        hasFilters={hasFilters}
        embedded={embedded}
        archived={archived}
        onRefresh={rows.refresh}
        onReset={resetFilters}
      />
      <Pagination page={size === 0 ? 1 : page} size={size} total={total} disabled={rows.stale} onPage={setPage} onSize={setSize} />
      {archived && <HistoricalRemovals key={scope} sourceID={scope} />}
      {size === 0 && (
        <p className="text-muted">
          已逐页读取当前筛选下的全部邮箱，并以虚拟表格显示。
          {!archived && '完整凭据导出仍由服务端重新读取全部筛选集合。'}
        </p>
      )}
      <AliasOverlays
        ops={ops}
        groups={groups.data || []}
        refreshGroups={groups.refresh}
        onGroupDeleted={id => { if (groupId === id) changeGroup('') }}
        accountName={accountName}
        groupName={groupName}
        blocked={blocked}
        pendingFor={pendingFor}
        recoveryRequired={actions.recoveryRequired}
        changed={changed}
      />
    </section>
  )
}
