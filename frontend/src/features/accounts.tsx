import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { VirtualTable, type TableColumn } from '../components/virtual-table'
import { TableTransition } from '../components/table-transition'
import { TablePlaceholder } from '../components/table-placeholder'
import { RefreshButton } from '../components/refresh-button'
import { RefreshRegion } from '../components/refresh-region'
import { RefreshIcon } from '../components/animated-icon'
import { ArrowLeft, ArrowUpRight, Plus } from 'lucide-react'
import { useControl, useControlSession } from '../lib/control'
import { AccountRecoveryStore } from '../control/account-recovery'
import type { AccountRecovery, AccountRecoveryInput, AccountRecoverySnapshot } from '../control/account-recovery'
import { ClientStateError, safeBrowserStorage } from '../control/client-state-handoff'
import { AccountRecoveryActions, recoveriesNeedingAttention, retainReadableAccountRecoveries, sameAccountRecovery, type Recovery } from './accounts/recovery'
import { LocalCleanupDialog } from './local-cleanup'
import { useResource } from '../lib/hooks'
import { Alert, Button, Checkbox, CopyButton, Empty, Field, Input, Loading, Modal, PageHeader, Pagination, Panel, Select, Switch, useErrorFeedback, useToast } from '../components/ui'
import { AliasList } from './aliases'
import { AliasArchiveSyncNotice } from './alias-archive-notice'
import type { AccountCreate, AccountPatch } from '../control/contracts'
import { ImapPanel, SyncState } from './accounts/imap-panel'
import { ApplePanel } from './accounts/apple-panel'
import { AppleAuthModal, type AppleResumeIntent } from './accounts/apple-auth-modal'
import { useAppleAuth } from './accounts/use-apple-auth'
import { PendingKeysModal } from './accounts/pending-keys-modal'
import { AccountFormPanel, SourceChangeModal } from './accounts/account-form-fields'
import { usePendingKeys } from './accounts/use-pending-keys'
import { DetailBanners } from './accounts/detail-banners'
import { ConfirmOverlay, AddAliasOverlay } from './accounts/detail-overlays'
import { syncAliases as syncAliasesOp, setAuto as setAutoOp, syncMail as syncMailOp, confirmAction as confirmActionOp, addAlias as addAliasOp, generateAliases as generateAliasesOp, resumeAfterConfirmedAuth as resumeAfterConfirmedAuthOp, type ConfirmAction } from './accounts/detail-operations'
import { querySaved as querySavedOp, queryRecovery as queryRecoveryOp, resolveAttempt as resolveAttemptOp, revealSource as revealSourceOp, type DetailQueryContext } from './accounts/detail-queries'
import type { HMEReconciliation } from '../control/hme-contracts'
import { ControlError } from '../transport'
import { accountSubmission, imapSourceChanged, validateAccountForm, accountView, allAccountMetadata, initialAccountForm, formFromAccount, accountDetail, accountIdentity,
  receiveLabel, formatTime, formatIMAPEndpoint, isForwardedICloudIMAP, unknownMutation, newOperationKey, emailPattern, accountErrorHint, accountListProgress,
  type AccountForm, type AccountView, type AccountDetail } from './accounts/model'

function changed(accountId: string) { window.dispatchEvent(new CustomEvent('icloudspace:aliases-changed', { detail: { accountId } })) }

const accountColumns: TableColumn[] = [
    { key: 'identity', label: '主号 / 后缀', width: 250, render: account => <><Link className="text-link" to={`/accounts/${account.id}`}>{accountIdentity(account)}</Link><div className="text-muted">{account.name || '未填写备注'}</div></> },
    { key: 'source', label: '收件来源', width: 220, render: account => <><div>{receiveLabel(account)}</div><small className="text-muted mono">{formatIMAPEndpoint(account)}</small></> },
    { key: 'aliasCount', label: '隐私邮箱', width: 100, render: account => account.aliasCount ?? '—' },
    { key: 'status', label: '同步状态', width: 150, render: account => <SyncState account={account} /> },
    { key: 'time', label: '最近同步', width: 185, render: account => <span className="text-muted">{formatTime(account.lastSyncedAt, { seconds: true })}</span> },
    { key: 'actions', label: '操作', width: 95, render: account => <Button asChild variant="secondary" size="sm"><Link to={`/accounts/${account.id}`}>管理 <ArrowUpRight size={14} /></Link></Button> },
  ]
function AccountRows({ accounts }: { accounts: AccountView[] }) {
  return <VirtualTable rows={accounts} rowHeight={78} columns={accountColumns} />
}

export function AccountsPage() {
  const control = useControl()
  const [exporting,setExporting]=useState(false),[exportOpen,setExportOpen]=useState(false),[exportError,setExportError]=useState<unknown>(null)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(20)
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const list = useResource<{items: AccountView[]; total: number}>(async signal => {
    if (size === 0) { const items = await allAccountMetadata(control.accounts, query, signal); return { items: await accountListProgress(control.synchronization,items,signal), total: items.length } }
    const result = (await control.accounts.list({ query, page, page_size: size }, signal)).result
    return { items: await accountListProgress(control.synchronization,result.items,signal), total: result.total }
  }, [page, size, query], { poll: true, keepPreviousData: true, initialLoadingFeedback: true })
  const accounts = list.data?.items || []
  const total = list.data?.total ?? accounts.length
  async function exportAccounts(){if(exporting)return;setExporting(true);setExportError(null);try{const stream=await control.accounts.export({format:'csv',filter:{query}});const blob=await new Response(stream).blob();const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='accounts.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setExportOpen(false)}catch(error){setExportError(error)}finally{setExporting(false)}}
  useEffect(() => { if (!list.stale && size && list.data && page > Math.max(1, Math.ceil(total / size))) setPage(Math.max(1, Math.ceil(total / size))) }, [total, page, size, list.data, list.stale])
  return <div className="stack"><PageHeader eyebrow="WORKSPACE / ACCOUNTS" title="主号管理" description="管理 iCloud 与自定义邮箱来源，查看每个主号的实时同步状态。" actions={<Button asChild><Link to="/accounts/new"><Plus size={15} /> 添加主号</Link></Button>} />
    <div className="toolbar"><form className="field-row" onSubmit={e => { e.preventDefault(); setPage(1); setQuery(draft.trim()) }}><Input aria-label="搜索主号" placeholder="搜索邮箱、备注或 IMAP 用户名" value={draft} onChange={e => setDraft(e.target.value)} /><Button variant="secondary" type="submit">搜索</Button>{query && <Button variant="ghost" type="button" onClick={() => { setQuery(''); setDraft(''); setPage(1) }}>清除</Button>}</form><div className="row-actions"><Button variant="outline" onClick={()=>{setExportError(null);setExportOpen(true)}}>导出主号凭据</Button><RefreshButton variant="outline" pending={list.loading || list.manualRefreshing} onRefresh={list.refresh}>刷新</RefreshButton></div></div>
    {list.error && <Alert context="read" error={list.error} />}
    <TableTransition dataKey={list.dataKey} stale={list.stale} pending={list.loading} refreshing={list.refreshing} manualRefreshing={list.manualRefreshing} initialLoadingVisible={list.initialLoadingVisible} label="正在更新主号列表">
      {list.loading && !list.data ? <TablePlaceholder columns={accountColumns} loading rowHeight={78} label="正在读取主号…" /> : accounts.length ? <div className="stack"><div className="stat-row"><div className="stat-cell"><small>匹配主号</small><strong>{total}</strong></div><div className="stat-cell"><small>当前列表</small><strong>{accounts.length}</strong></div><div className="stat-cell"><small>状态刷新</small><strong className="whitespace-nowrap">每 5 秒</strong></div></div><AccountRows accounts={accounts} /></div> : <TablePlaceholder columns={accountColumns} title={list.error ? '主号暂不可用' : query ? '没有匹配的主号' : '添加第一个邮箱来源'} description={list.error ? '请重新读取主号列表。' : query ? '调整关键词后重新搜索。' : '连接 iCloud 或自定义 IMAP 邮箱，然后同步和管理地址。'} action={list.error ? <RefreshButton variant="secondary" pending={list.loading || list.manualRefreshing} onRefresh={list.refresh} loadingLabel="重新加载中…">重新加载</RefreshButton> : !query && <Button asChild><Link to="/accounts/new"><Plus size={15} /> 添加主号</Link></Button>} />}
    </TableTransition>
    {accounts.length > 0 && <Pagination page={page} size={size} total={total} disabled={list.stale} onPage={setPage} onSize={value => { setSize(value); setPage(1) }} />}<Modal open={exportOpen} onOpenChange={open=>{if(!exporting)setExportOpen(open)}} title="导出主号连接凭据" description="按当前筛选导出全部匹配主号，文件包含敏感连接密码，请保存到可信位置。" footer={<><Button variant="outline" disabled={exporting} onClick={()=>setExportOpen(false)}>取消</Button><Button disabled={exporting} loading={exporting} loadingLabel="正在导出…" onClick={()=>void exportAccounts()}>导出 CSV</Button></>}><div className="stack"><dl className="detail-facts"><div><dt>导出范围</dt><dd>{query ? '匹配“' + query + '”的主号' : '全部主号'}</dd></div>{list.data && !list.stale && <div><dt>当前列表匹配</dt><dd>{total} 个主号</dd></div>}</dl>{Boolean(exportError) && <Alert error={exportError} attention="focus"/>}</div></Modal>
  </div>
}

const initialForm = initialAccountForm

export function AccountFormPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const control = useControl()
  const toast = useToast()
  const [form, setForm] = useState<AccountForm>(initialForm)
  const [baseline, setBaseline] = useState<AccountView | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [pending, setPending] = useState<AccountPatch | null>(null)
  const [uncertain, setUncertain] = useState<ControlError | null>(null)
  const currentId = useRef(id)
  const formMounted = useRef(true)
  currentId.current = id
  useEffect(() => { formMounted.current = true; return () => { formMounted.current = false } }, [])
  const account = useResource<{account:AccountView}|null>(async signal => {
    if (!id) return null
    const [source, addresses] = await Promise.all([control.accounts.get(id, signal), control.addresses.list({source_id:id,page:1,page_size:1},signal)])
    return { account: accountView(source.result, null, addresses.result.total) }
  }, [id])
  useEffect(() => { setForm(initialForm()); setBaseline(null); setError(null); setPending(null); setUncertain(null) }, [id])
  useEffect(() => {
    const value = account.data?.account
    if (!id || !value || value.id !== id) return
    setBaseline(value)
    setForm(formFromAccount(value.raw))
  }, [account.data, id])
  const isCustom = form.mailboxType === 'custom'
  const genericPassword = isCustom || isForwardedICloudIMAP(form)
  const lockedIdentity = Boolean(id && baseline && BigInt(baseline.aliasCount) > 0n)
  function field<K extends keyof AccountForm>(key: K, value: AccountForm[K]) { setForm(previous => ({ ...previous, [key]: value })) }
  async function save(payload: AccountCreate | AccountPatch) {
    if (lock.current) return
    lock.current = true; setBusy(true); setError(null)
    const submittedId = id
    try {
      const result = submittedId && 'expected_revision' in payload ? (await control.accounts.patch(submittedId, payload)).result.source : !('expected_revision' in payload) ? (await control.accounts.create(payload)).result : null
      if (!result) throw new Error('主号和修订版本不匹配，请重新读取。')
      if (!formMounted.current || currentId.current !== submittedId) return
      setForm(previous => ({ ...previous, imapPassword: '' })); setPending(null)
      toast(submittedId ? '主号设置已保存。' : '主号已添加。', 'success')
      navigate(`/accounts/${result.id}`, { replace: true })
    } catch (failure) { if (formMounted.current && currentId.current === submittedId) { setError(failure); if (unknownMutation(failure) && failure instanceof ControlError) setUncertain(failure); setPending(null); setForm(previous => ({ ...previous, imapPassword: '' })) } }
    finally { if (payload.credentials) payload.credentials.imap_password = ''; lock.current = false; if (formMounted.current) setBusy(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return
    const invalid = validateAccountForm(form, Boolean(id))
    if (invalid) { setError(new Error(invalid)); return }
    if (uncertain) return
    const payload = id && baseline ? accountSubmission(form, true, baseline.raw) : accountSubmission(form, false)
    const sourceChanged = id && baseline && imapSourceChanged(baseline.raw, payload)
    if (sourceChanged && 'expected_revision' in payload) { setPending({...payload,require_source_change:true}); return }
    void save(payload)
  }
  async function queryCandidate(){if(!uncertain||busy)return;setBusy(true);try{const result=await control.accounts.queryUnknownResource(uncertain);if(result&&formMounted.current){toast('已读取候选主号，请核对实际设置。','success');navigate(`/accounts/${result.result.id}`)}else setError(new Error('服务器未提供可查询的候选主号 ID。请先从主号列表核对本次结果，不要重新提交。'))}catch(error){setError(error)}finally{if(formMounted.current)setBusy(false)}}
  return <div className="stack"><PageHeader eyebrow="WORKSPACE / ACCOUNTS" title={id ? '编辑主号' : '添加主号'} description="配置用于收取邮件的 IMAP 来源。Apple 网页登录在主号详情中单独管理。" actions={<Button variant="ghost" onClick={() => navigate(id ? `/accounts/${id}` : '/accounts')}><ArrowLeft size={14} /> 返回</Button>} />
    {id && account.error && <Alert context="read" error={account.error} />}
    {id && !baseline ? <Panel>{(account.loading || account.manualRefreshing) && <Loading label="正在读取主号设置…" />}{account.error && <RefreshButton variant="outline" pending={account.loading || account.manualRefreshing} onRefresh={account.refresh} loadingLabel="重新读取中…">重新读取</RefreshButton>}</Panel> : <form className="stack" onSubmit={submit}><AccountFormPanel state={{ form, busy, isCustom, genericPassword, lockedIdentity, isEdit: Boolean(id), onField: field, onImapUsername: value => setForm(previous => ({ ...previous, imapUsername: value, receivingAddress: previous.receivingAddress || (emailPattern.test(value) ? value : '') })) }} />{Boolean(error) && <Alert error={error} attention="focus">{accountErrorHint(error)}</Alert>}{uncertain && <Alert tone="warning"><div className="stack"><span>本次保存未确认，请保留原结果并查询候选主号，不能重新提交。</span><Button type="button" variant="outline" disabled={busy} loading={busy} loadingLabel="正在读取…" onClick={()=>void queryCandidate()}>查询候选主号</Button></div></Alert>}<div className="row-actions"><Button type="submit" disabled={busy||uncertain!==null} loading={busy} loadingLabel="正在保存…">保存主号</Button><Button type="button" variant="outline" disabled={busy} onClick={() => navigate(id ? `/accounts/${id}` : '/accounts')}>取消</Button></div></form>}
    <SourceChangeModal pending={pending} baseline={baseline} busy={busy} onClose={() => setPending(null)} onConfirm={() => pending && void save(pending)} />
  </div>
}

type Intent = AppleResumeIntent
type Confirm = ConfirmAction

export function AccountDetailPage() {
  const reportError = useErrorFeedback()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const control = useControl()
  const session = useControlSession()
  const operatorID = session.operator?.id || ''
  const sourceScope = control.basePath + ':' + operatorID + ':' + id
  const recoveryStore = useMemo(() => operatorID ? new AccountRecoveryStore(safeBrowserStorage(() => window.localStorage), control.basePath, operatorID) : null, [control.basePath, operatorID])
  const toast = useToast()
  const resource = useResource<AccountDetail>(signal => accountDetail(control, id, signal), [id], { poll: true })
  const account = resource.data?.account
  const apple = resource.data?.appleSession
  const schedule = resource.data?.autoCreation
  const custom = account?.mailboxType === 'custom'
  const authenticated = apple?.status === 'authenticated'
  const [busy, setBusy] = useState('')
  const [actionError, setActionError] = useState<unknown>(null)
  const [recovery, setRecovery] = useState<Recovery | null>(null)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [summary, setSummary] = useState<HMEReconciliation | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [aliasDraft, setAliasDraft] = useState({ address: '', label: '' })
  const [appleCreate, setAppleCreate] = useState(false)
  const [count, setCount] = useState('5')
  const [inFlightRecord, setInFlightRecord] = useState<AccountRecovery | null>(null)
  const knownProviderRef = useRef<AccountRecovery | null>(null)
  const [savedRecovery, setSavedRecovery] = useState<{ scope: string; snapshot: AccountRecoverySnapshot }>({ scope: '', snapshot: { records: [], blocked: true, error: null, preserved: [] } })
  const [sourceSecret, setSourceSecret] = useState<string | null>(null)
  const lock = useRef(false)
  const intent = useRef<Intent>(null)
  const generation = useRef(0)
  const route = useRef(id); route.current = id
  const mounted = useRef(true)
  const view = useRef({ scope: sourceScope, epoch: 0 })
  if (view.current.scope !== sourceScope) view.current = { scope: sourceScope, epoch: view.current.epoch + 1 }
  const viewEpoch = view.current.epoch
  const alive = (accountId: string) => mounted.current && route.current === accountId && view.current.epoch === viewEpoch && view.current.scope === sourceScope
  const recoveryActions = useMemo(() => recoveryStore ? new AccountRecoveryActions(recoveryStore, id, () => alive(id)) : null, [recoveryStore, id, viewEpoch])
  const recoverySnapshot = savedRecovery.scope === sourceScope ? savedRecovery.snapshot : { records: [], blocked: true, error: null, preserved: [] }
  const visibleRecoveries = recoveriesNeedingAttention(recoverySnapshot.records, inFlightRecord, knownProviderRef.current)
  const applePending = visibleRecoveries.filter(record => record.kind === 'provider').at(-1)
  const blocked = Boolean(busy) || recovery !== null || recoverySnapshot.blocked || visibleRecoveries.length > 0
  const appleAuth = useAppleAuth({
    account: { id, appleSession: apple, accountEmail: account?.email },
    page: { busy, blocked, applePending, inFlightRecord },
    recovery: {
      knownProviderRef, intentRef: intent, prepareSaved, settleSaved,
      refreshSavedRecovery, querySaved: original => querySaved(original), recoveryStore,
      queryProviderRecord: async record => {
        if (!recoveryActions) throw new ClientStateError('account_session_unconfirmed')
        const result = await recoveryActions.query(control, record, secretReads.current.signal)
        if (result.kind !== 'provider') throw new Error('还有另一笔认证请求需要单独核对。')
        return result
      },
    },
    host: {
      providerSessions: control.providerSessions, run, alive,
      resume: next => resumeAfterConfirmedAuth(next),
      onRefresh: () => resource.refresh(), toast,
      setActionError, setRecovery, setSummary,
    },
  })
  function refreshSavedRecovery() {
    if (!alive(id)) return
    if (!recoveryStore) { setSavedRecovery({ scope: sourceScope, snapshot: { records: [], blocked: true, error: new ClientStateError('account_session_unconfirmed'), preserved: [] } }); return }
    try { const next=recoveryStore.inspect(id);setSavedRecovery(previous=>({scope:sourceScope,snapshot:previous.scope===sourceScope?retainReadableAccountRecoveries(previous.snapshot,next):next})) }
    catch { setSavedRecovery({ scope: sourceScope, snapshot: { records: [], blocked: true, error: null, preserved: [] } }) }
  }
  const secretReads=useRef(new AbortController())
  useEffect(()=>{const controller=new AbortController();secretReads.current=controller;return()=>controller.abort()},[sourceScope])
  const pendingKeys = usePendingKeys({
    accountId: id, credentials: control.credentials, run, prepareSaved, settleSaved, alive,
    secretSignal: () => secretReads.current.signal,
    onAcknowledged: async () => { await resource.refresh(); if (alive(id)) toast('已确认保存，未改变邮箱状态或凭据效力。', 'success') },
  })
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; lock.current = false; intent.current = null } }, [])
  useEffect(() => { generation.current++; lock.current = false; setBusy(''); setActionError(null); setRecovery(null); setConfirm(null); setSummary(null); setAddOpen(false); appleAuth.resetForScopeChange(); setInFlightRecord(null); knownProviderRef.current = null; setSourceSecret(null); intent.current = null; pendingKeys.reset(); refreshSavedRecovery() }, [sourceScope])
  useEffect(() => { const refresh = () => refreshSavedRecovery(); window.addEventListener('storage', refresh); return () => window.removeEventListener('storage', refresh) }, [sourceScope, recoveryStore])
  useEffect(() => {
    const refresh = (event: Event) => { const changedId: unknown = (event as CustomEvent).detail?.accountId; if (!changedId || changedId === id) void resource.refresh() }
    window.addEventListener('icloudspace:aliases-changed', refresh)
    return () => window.removeEventListener('icloudspace:aliases-changed', refresh)
  }, [id, resource.refresh])
  async function run(name: string, operation: () => Promise<void>, failure?: (error: unknown) => void, queryOnly = false, knownAuthResume=false) {
    const stored = recoveryStore?.inspect(id)
    const storageBlocked = !stored || stored.blocked || stored.records.some(record => !sameAccountRecovery(knownProviderRef.current, record))
    if (!alive(id) || lock.current || !queryOnly && (storageBlocked || recovery && !knownAuthResume)) return false
    lock.current = true; const ticket = ++generation.current; setBusy(name); setActionError(null)
    try { await operation(); return true }
    catch (error) { if (alive(id)) { if (unknownMutation(error) && !queryOnly && !recoveryStore?.inspect(id).records.some(record => !sameAccountRecovery(knownProviderRef.current, record))) setRecovery(previous => previous || {kind:'metadata'}); if (failure) failure(error); else reportError(error, confirm || addOpen ? 'form' : queryOnly ? 'read' : 'action', setActionError) }; return false }
    finally { if (ticket === generation.current && alive(id)) { lock.current = false; setBusy(''); setInFlightRecord(null); refreshSavedRecovery() } }
  }
  function prepareSaved(input: AccountRecoveryInput): AccountRecovery {
    if (!recoveryActions) throw new ClientStateError('account_session_unconfirmed')
    const original = recoveryActions.prepare(input)
    setInFlightRecord(original)
    setSavedRecovery(previous=>({scope:sourceScope,snapshot:{...(previous.scope===sourceScope?previous.snapshot:{blocked:false,error:null,preserved:[]}),records:[...(previous.scope===sourceScope?previous.snapshot.records.filter(record=>!sameAccountRecovery(original,record)):[]),original]}}))
    refreshSavedRecovery()
    return original
  }
  function settleSaved(original: AccountRecovery) {
    if (!recoveryActions?.settle(original)) return
    refreshSavedRecovery()
  }
  function opsContext(): DetailQueryContext {
    return {
      view: { control, id, account, schedule, authenticated },
      guard: { run, alive, prepareSaved, settleSaved },
      apple: appleAuth,
      notify: { toast, refresh: () => resource.refresh(), changed },
      setters: { setSummary, setConfirm, setAddOpen, setAliasDraft, setActionError, setRecovery, setSourceSecret },
      query: { recoveryActions, secretSignal: () => secretReads.current.signal, intentRef: intent, pendingKeys },
    }
  }
  async function syncAliases() { await syncAliasesOp(opsContext()) }
  async function setAuto(enabled: boolean) { await setAutoOp(opsContext(), enabled) }
  async function resumeAfterConfirmedAuth(next: Exclude<Intent, null>) { await resumeAfterConfirmedAuthOp(opsContext(), next) }
  async function syncMail() { await syncMailOp(opsContext()) }
  async function confirmAction() { await confirmActionOp(opsContext(), confirm) }
  async function addAlias(event: FormEvent) { await addAliasOp(opsContext(), event, aliasDraft, appleCreate) }
  async function generate() { await generateAliasesOp(opsContext(), count) }
  async function querySaved(original: AccountRecovery) { await querySavedOp(opsContext(), original) }
  async function queryRecovery() { await queryRecoveryOp(opsContext(), recovery) }
  async function resolveAttempt() { await resolveAttemptOp(opsContext()) }
  async function revealSource() { await revealSourceOp(opsContext()) }
  if (!account || account.id !== id) return <div className="stack"><PageHeader title="主号详情" actions={<Button variant="ghost" asChild><Link to="/accounts"><ArrowLeft size={14} /> 返回</Link></Button>} />{resource.error ? <><Alert context="read" error={resource.error} /><RefreshButton variant="outline" pending={resource.loading || resource.manualRefreshing} onRefresh={resource.refresh} loadingLabel="重新读取中…">重新读取</RefreshButton></> : <Panel><Loading label="正在读取主号…" /></Panel>}</div>
  return <div className="stack"><PageHeader eyebrow={<Link className="text-link" to="/accounts">WORKSPACE / ACCOUNTS</Link>} title={accountIdentity(account)} description={account.name || '管理连接、Apple 会话与所属隐私邮箱。'} actions={<><Button variant="outline" disabled={blocked || !account.enabled || account.syncProgress?.active} aria-busy={busy === 'mail-sync' || !!account.syncProgress?.active} onClick={() => void syncMail()}><RefreshIcon refreshing={busy === 'mail-sync' || !!account.syncProgress?.active} size={14} />{busy === 'mail-sync' || account.syncProgress?.active ? '同步处理中' : '同步邮件'}</Button><Button variant="secondary" asChild><Link to={`/accounts/${id}/edit`}>编辑主号</Link></Button></>} />
    <DetailBanners accountId={id} busy={busy} errors={{ action: actionError, resource: resource.error, read: resource.data?.errors, actionSuppressed: Boolean(confirm) || addOpen }} recovery={recovery} saved={{ blocked: recoverySnapshot.blocked, records: visibleRecoveries, appleOpen: appleAuth.open }} actions={{ onQueryRecovery: () => void queryRecovery(), onRefreshSavedRecovery: refreshSavedRecovery, onQuerySaved: original => void querySaved(original) }} />
    <ImapPanel account={account} id={id} custom={custom} authenticated={authenticated} blocked={blocked} busy={busy} sourceSecret={sourceSecret} onRevealSource={() => void revealSource()} onCloseSecret={() => setSourceSecret(null)} />
    <ApplePanel session={{ account, custom, apple: apple ?? null, applePending, authenticated, id }} gate={{ blocked, busy }} actions={{ onSyncAliases: () => void syncAliases(), onOpenApple: () => appleAuth.openApple(), onDisconnect: () => { setActionError(null); setConfirm('disconnect') }, onCreateAppleAlias: () => { setAppleCreate(true); setAliasDraft({ address: '', label: '' }); setAddOpen(true) } }} auto={{ schedule: schedule ?? null, summary, onSetAuto: enabled => void setAuto(enabled), onLoadKeys: () => void pendingKeys.load(), onResolveAttempt: () => void resolveAttempt() }} customForm={{ count, onCountChange: setCount, onGenerate: () => void generate() }} />
    <Panel title="所属隐私邮箱" description="搜索、分组、复制、轮换、停用和发信均使用当前主号范围。" actions={<Button variant="outline" disabled={blocked} onClick={() => { setAliasDraft({ address: '', label: '' }); setAppleCreate(false); setActionError(null); setAddOpen(true) }}><Plus size={14} /> 手动登记</Button>}><AliasList accountId={id} embedded /></Panel>
    <Panel title="主号操作" description="停用会阻止所属邮箱取件。删除主号会撤销本地访问并进入可查询的清理流程。远端 Apple 账号与邮箱保持。"><div className="row-actions"><Button variant="outline" disabled={blocked} onClick={() => { setActionError(null); setConfirm(account.enabled ? 'disable' : 'enable') }}>{account.enabled ? '停用主号' : '启用主号'}</Button><Button variant="destructive" disabled={blocked} onClick={() => setConfirm('delete')}>删除主号</Button></div></Panel>
    <ConfirmOverlay confirm={confirm} account={account} blocked={blocked} busy={busy} actionError={actionError} onClose={() => setConfirm(null)} onConfirm={() => void confirmAction()} />
    {confirm === 'delete' && <LocalCleanupDialog key={id} sourceID={id} revision={account.raw.revision} confirmation={account.raw.address_namespace} onClose={() => setConfirm(null)} onAccepted={() => { changed(id); navigate('/accounts', { replace: true }) }} />}
    <AddAliasOverlay open={addOpen} appleCreate={appleCreate} custom={custom} account={account} draft={aliasDraft} blocked={blocked} busy={busy} actionError={actionError} onOpenChange={setAddOpen} onSubmit={addAlias} onDraftChange={setAliasDraft} />
    <AppleAuthModal {...appleAuth.modalProps} />
    <PendingKeysModal
      dialog={{ open: pendingKeys.open, onOpenChange: open => pendingKeys.handleOpenChange(open, busy) }}
      batch={{ keys: pendingKeys.keys, more: pendingKeys.more, saved: pendingKeys.saved, error: pendingKeys.error, exports: pendingKeys.exports }}
      state={{ busy, blocked, recovery, refreshFeedback: pendingKeys.refreshFeedback }}
      actions={{ load: () => void pendingKeys.load(), reveal: full => void pendingKeys.reveal(full), complete: () => void pendingKeys.complete(), ack: () => void pendingKeys.ack(), savedChange: checked => pendingKeys.setSaved(checked), refreshFeedbackChange: pendingKeys.setRefreshFeedback }}
    />
  </div>
}
