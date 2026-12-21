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
import { AccountRecoveryActions, accountRecoveryLabel, appleReceiptError, recoveriesNeedingAttention, retainReadableAccountRecoveries, sameAccountRecovery, type Recovery } from './accounts/recovery'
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
import { usePendingKeys } from './accounts/use-pending-keys'
import { DetailBanners } from './accounts/detail-banners'
import type { HMEReconciliation } from '../control/hme-contracts'
import { ReceiptError } from '../lib/feedback'
import { hmeResultHint } from '../control/hme-presentation'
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
    {id && !baseline ? <Panel>{(account.loading || account.manualRefreshing) && <Loading label="正在读取主号设置…" />}{account.error && <RefreshButton variant="outline" pending={account.loading || account.manualRefreshing} onRefresh={account.refresh} loadingLabel="重新读取中…">重新读取</RefreshButton>}</Panel> : <form className="stack" onSubmit={submit}><Panel title="邮箱来源" description="支持直连 iCloud、iCloud 转发至第三方 IMAP，以及自定义域名邮箱。"><div className="grid-2"><Field label="备注"><Input value={form.name} maxLength={80} disabled={busy} onChange={e => field('name', e.target.value)} placeholder="例如：个人主号" /></Field><Field label="邮箱类型" description={lockedIdentity ? '已有隐私邮箱，不能更改邮箱模式、身份或后缀。' : undefined}><Select disabled={busy || lockedIdentity} value={form.mailboxType} onChange={e => field('mailboxType', e.target.value)}><option value="icloud">iCloud 隐私邮箱</option><option value="custom">自定义邮箱</option></Select></Field>{isCustom ? <Field label="邮箱后缀" description="同一后缀只能配置一个主号。随机地址会在此后缀下生成。"><Input required disabled={busy || lockedIdentity} value={form.emailSuffix} onChange={e => field('emailSuffix', e.target.value)} placeholder="example.com" /></Field> : <Field label="iCloud 主号邮箱"><Input required type="email" disabled={busy || lockedIdentity} value={form.email} onChange={e => field('email', e.target.value)} placeholder="name@icloud.com" autoComplete="email" /></Field>}<Field label="实际收件邮箱" description="填写邮件最终投递的邮箱地址；它与 Apple ID 和 IMAP 登录用户名分别保存。"><Input required type="email" disabled={busy||lockedIdentity} value={form.receivingAddress} onChange={e=>field('receivingAddress',e.target.value)} /></Field>{!isCustom && <Field label="Apple 服务区域"><Select disabled={busy||lockedIdentity} value={form.appleRegion} onChange={e=>{if(e.target.value==='global'||e.target.value==='china')field('appleRegion',e.target.value)}}><option value="global">全球</option><option value="china">中国大陆</option></Select></Field>}<Field label="IMAP 用户名" description="如经第三方转发，填写最终物理投递邮箱的 IMAP 登录身份。"><Input required disabled={busy} value={form.imapUsername} onChange={e => {const value=e.target.value;setForm(previous=>({...previous,imapUsername:value,receivingAddress:previous.receivingAddress||(emailPattern.test(value)?value:'')}))}} autoComplete="username" /></Field><Field label="IMAP 主机" description="填写主机名或 IP，不包含协议、端口或路径。"><Input required disabled={busy} value={form.imapHost} onChange={e => field('imapHost', e.target.value)} /></Field><Field label="IMAP 端口" description="使用隐式 TLS，默认 993。"><Input required type="number" min={1} max={65535} disabled={busy} value={form.imapPort} onChange={e => field('imapPort', e.target.value)} /></Field><Field label={genericPassword ? 'IMAP 密码' : 'App 专用密码'} description={id ? '留空保留原密码；密码不会回显。' : '密码加密保存，不会在页面回显。'}><Input type="password" disabled={busy} required={!id} value={form.imapPassword} onChange={e => field('imapPassword', e.target.value)} autoComplete="new-password" /></Field></div><div className="notice"><strong>{receiveLabel(form)}</strong><p className="text-muted">{isCustom ? '按原始收件标头识别自定义地址，不调用 Apple 目录与创建接口。' : genericPassword ? '邮箱类型保持 iCloud；从第三方 IMAP 读取转发邮件，需保留可验证的原始投递标头。' : '按 Apple 原始投递标头匹配隐私邮箱；这里使用 App 专用密码。'}</p></div>{id && <label className="checkbox-label"><Switch checked={form.enabled} disabled={busy} onCheckedChange={checked => field('enabled', checked)} aria-label="启用主号同步" /><span>启用主号同步<small className="text-muted" style={{ display: 'block' }}>停用后，所属隐私邮箱的全部取件凭据立即失效。</small></span></label>}</Panel>{Boolean(error) && <Alert error={error} attention="focus">{accountErrorHint(error)}</Alert>}{uncertain && <Alert tone="warning"><div className="stack"><span>本次保存未确认，请保留原结果并查询候选主号，不能重新提交。</span><Button type="button" variant="outline" disabled={busy} loading={busy} loadingLabel="正在读取…" onClick={()=>void queryCandidate()}>查询候选主号</Button></div></Alert>}<div className="row-actions"><Button type="submit" disabled={busy||uncertain!==null} loading={busy} loadingLabel="正在保存…">保存主号</Button><Button type="button" variant="outline" disabled={busy} onClick={() => navigate(id ? `/accounts/${id}` : '/accounts')}>取消</Button></div></form>}
    <Modal open={Boolean(pending)} onOpenChange={open => { if (!open && !busy) setPending(null) }} title="确认切换 IMAP 来源" description="确认后建立新的收件来源代际。历史邮件保留，旧来源工作不能推进新游标；请核对实际收件邮箱、IMAP 主机和登录身份。" footer={<><Button variant="outline" disabled={busy} onClick={() => setPending(null)}>取消</Button><Button variant="destructive" disabled={busy} loading={busy} loadingLabel="正在切换…" onClick={() => pending && void save(pending)}>确认切换</Button></>}><div className="stack"><div className="notice"><small className="text-muted">旧来源</small><p className="mono">{baseline?.imapUsername} · {baseline && formatIMAPEndpoint(baseline)}</p></div><div className="notice"><small className="text-muted">新来源</small><p className="mono">{pending?.endpoint?.username} · {pending?.endpoint && formatIMAPEndpoint(pending.endpoint.host, pending.endpoint.port)}</p></div></div></Modal>
  </div>
}

type Intent = AppleResumeIntent
type Confirm = 'delete' | 'enable' | 'disable' | 'disconnect' | null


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
    accountId: id, providerSessions: control.providerSessions,
    appleSession: apple, accountEmail: account?.email, busy, blocked,
    applePending, inFlightRecord, knownProviderRef, intentRef: intent,
    run, prepareSaved, settleSaved, alive, refreshSavedRecovery,
    querySaved: original => querySaved(original),
    resume: next => resumeAfterConfirmedAuth(next),
    onRefresh: () => resource.refresh(), toast,
    setActionError, setRecovery, setSummary, recoveryStore,
    queryProviderRecord: async record => {
      if (!recoveryActions) throw new ClientStateError('account_session_unconfirmed')
      const result = await recoveryActions.query(control, record, secretReads.current.signal)
      if (result.kind !== 'provider') throw new Error('还有另一笔认证请求需要单独核对。')
      return result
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
  async function syncAliases() {
    if (!authenticated) { appleAuth.openApple('sync-aliases'); return }
    await performSyncAliases()
  }
  async function performSyncAliases(knownAuthResume=false) {
    await run('aliases-sync', async () => {
      const result = await control.hme.reconcile(id, {expected_revision:account!.raw.revision,credential_profile:'mailbox'})
      if (!alive(id)) return
      const receipt = result.result
      setSummary(receipt); changed(id); await resource.refresh()
      const skipped = receipt.skipped_forward ? `，${receipt.skipped_forward} 个因转发目的地不同而跳过` : ''
      toast(`目录同步完成，新登记 ${receipt.imported} 个地址${skipped}。`, 'success')
    }, error => appleAuth.appleFailure(error, 'sync-aliases'),false,knownAuthResume)
  }
  async function setAuto(enabled: boolean) {
    if (enabled && !account?.enabled) { setActionError(new Error('主号已停用，请先启用主号。')); return }
    if (enabled && !authenticated) { appleAuth.openApple('enable-auto'); return }
    await performAuto(enabled)
  }
  async function performAuto(enabled: boolean,knownAuthResume=false) {
    await run('auto', async () => {
      let policy = schedule?.raw
      try {if (!policy) policy = (await control.creation.set(id,{expected_revision:'0',maximum_addresses:0,attempts_per_round:5})).result
        if(!alive(id))return
        if (enabled) await control.creation.enable(id,{expected_revision:policy.revision}); else await control.creation.disable(id,{expected_revision:policy.revision}) }
      catch(error) { if(alive(id)&&unknownMutation(error)) setRecovery({kind:'auto'}); throw error }
      if (!alive(id)) return; await resource.refresh(); toast(enabled ? '自动创建已开启。' : '自动创建已关闭。', 'success')
    }, error => appleAuth.appleFailure(error, enabled ? 'enable-auto' : null),false,knownAuthResume)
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
  async function resumeAfterConfirmedAuth(next:Exclude<Intent,null>){if(next==='sync-aliases')await performSyncAliases(true);else await performAuto(true,true)}
  async function syncMail() {
    await run('mail-sync', async () => { try {const result = await control.synchronization.wake(id); if (!alive(id)) return; await resource.refresh(); toast(result.result.disposition==='coalesced'?'已合并到当前同步轮次。':'同步已入队，将持续刷新处理进度。', 'success')}catch(error){if(alive(id)&&unknownMutation(error))setRecovery({kind:'sync'});throw error} })
  }
  async function confirmAction() {
    const action = confirm
    if (!action || !account) return
    const success = await run(action, async () => {
      if (action === 'disconnect') { const request_key=newOperationKey('apple_clear'),original=prepareSaved({kind:'provider',source_id:id,action:'clear_authentication',request_key});const result=await control.providerSessions.clear(id,{request_key});if(!alive(id))return;await appleAuth.applyApple(result.result,original);if(!alive(id))return;if(result.result.receipt?.outcome!=='accepted')throw appleReceiptError(result.result, '退出 Apple') ?? new Error('请查询原退出请求，核对登录状态。');setSummary(null);toast('Apple 认证已清除。','success') }
      else { await control.accounts.patch(id,{expected_revision:account.raw.revision,enabled:action==='enable'}); if (alive(id)) toast(action === 'enable' ? '主号已启用。' : '主号已停用。', 'success') }
      if (alive(id)) { setConfirm(null); changed(id); await resource.refresh() }
    })
    if (success && alive(id)) setConfirm(null)
  }
  async function addAlias(event: FormEvent) {
    event.preventDefault()
    if ((!appleCreate && !emailPattern.test(aliasDraft.address.trim())) || Array.from(aliasDraft.label).length > 100) { setActionError(new Error('请填写有效邮箱地址，备注最多 100 个字符。')); return }
    await run('add', async () => {
      if(appleCreate){
        const operation_key=newOperationKey('hme'),original=prepareSaved({kind:'hme',source_id:id,operation_key})
        const result=(await control.hme.create(id,{operation_key,expected_revision:account!.raw.revision,label:aliasDraft.label.trim(),group_id:null,credential_profile:'mailbox'})).result
        if(!alive(id))return
        if(result.operation.state==='confirmed'||result.operation.state==='failed')settleSaved(original)
        if(result.operation.state!=='confirmed'){setActionError(new ReceiptError(hmeResultHint(result), {code:result.operation.error_code || result.warning?.code,requestId:operation_key}));return}
      }else await control.addresses.create({source_id:id,address:aliasDraft.address.trim(),label:aliasDraft.label.trim(),group_id:null,enabled:true,credential_profile:'mailbox'})
      if (!alive(id)) return; setAddOpen(false); setAliasDraft({ address: '', label: '' }); changed(id); await resource.refresh(); if(alive(id))toast(appleCreate?'Apple 地址已确认。':'邮箱已登记，凭据可按需读取。', 'success')
    })
  }
  async function generate() {
    const value = Number(count)
    if (!Number.isInteger(value) || value < 1 || value > 1000) { setActionError(new Error('生成数量必须是 1 到 1000 之间的整数。')); return }
    await run('random', async () => { const result = await control.addresses.random({source_id:id,count:value,label:'',group_id:null,credential_profile:'mailbox'}); if (!alive(id)) return; changed(id); await resource.refresh(); toast(`已生成 ${result.result.length} 个随机邮箱。`, 'success') })
  }
  async function querySaved(original:AccountRecovery){
    if(!recoveryActions||!alive(id))return
    intent.current=null
    await run('query-saved:'+accountRecoveryLabel(original),async()=>{
      const result=await recoveryActions.query(control,original,secretReads.current.signal)
      if(!alive(id))return
      if(result.kind==='provider'){await appleAuth.applyApple(result.result,original,true);return}
      if(result.kind==='hme'){
        if(result.result.operation.state==='confirmed'||result.result.operation.state==='failed')settleSaved(original)
        if(result.result.operation.state==='confirmed'){setAddOpen(false);changed(original.source_id)}
        else setActionError(new ReceiptError(hmeResultHint(result.result), {code:result.result.operation.error_code || result.result.warning?.code,requestId:result.result.operation.operation_key}))
      }else if(result.kind==='ack'){
        pendingKeys.applyQueryAck(original, result.acknowledged)
      }else{
        pendingKeys.applyQueryComplete(original, result.item)
      }
      if(alive(id))await resource.refresh()
    },original.kind === 'provider' ? error => appleAuth.showError(error) : setActionError,true)
  }
  async function queryRecovery(){const original=recovery;if(!original)return;await run('query-original',async()=>{
    if(original.kind==='auto'){await control.creation.get(id);if(alive(id))setRecovery(null)}
    else if(original.kind==='sync'){const observed=await control.synchronization.get(id);if(alive(id)&&observed.result.progress!==null)setRecovery(null)}
    else if(original.kind==='attempt'){const fact=(await control.creation.attempt(id,original.id)).result;if(alive(id)&&['confirmed','not_created','cancelled'].includes(fact.state))setRecovery(null)}
    if(alive(id))await resource.refresh()
  },setActionError,true)}
  async function resolveAttempt(){const attempt=schedule?.raw?.pending_attempt;if(!attempt)return;await run('resolve-attempt',async()=>{try{await control.creation.resolve(id,attempt.id)}catch(error){if(alive(id)&&unknownMutation(error))setRecovery({kind:'attempt',id:attempt.id});throw error};if(alive(id))await resource.refresh()})}
  async function revealSource(){await run('source-reveal',async()=>{const value=await control.accounts.reveal(id);if(alive(id))setSourceSecret(value.result.credentials.imap_password)},undefined,true)}
  if (!account || account.id !== id) return <div className="stack"><PageHeader title="主号详情" actions={<Button variant="ghost" asChild><Link to="/accounts"><ArrowLeft size={14} /> 返回</Link></Button>} />{resource.error ? <><Alert context="read" error={resource.error} /><RefreshButton variant="outline" pending={resource.loading || resource.manualRefreshing} onRefresh={resource.refresh} loadingLabel="重新读取中…">重新读取</RefreshButton></> : <Panel><Loading label="正在读取主号…" /></Panel>}</div>
  return <div className="stack"><PageHeader eyebrow={<Link className="text-link" to="/accounts">WORKSPACE / ACCOUNTS</Link>} title={accountIdentity(account)} description={account.name || '管理连接、Apple 会话与所属隐私邮箱。'} actions={<><Button variant="outline" disabled={blocked || !account.enabled || account.syncProgress?.active} aria-busy={busy === 'mail-sync' || !!account.syncProgress?.active} onClick={() => void syncMail()}><RefreshIcon refreshing={busy === 'mail-sync' || !!account.syncProgress?.active} size={14} />{busy === 'mail-sync' || account.syncProgress?.active ? '同步处理中' : '同步邮件'}</Button><Button variant="secondary" asChild><Link to={`/accounts/${id}/edit`}>编辑主号</Link></Button></>} />
    <DetailBanners accountId={id} busy={busy} errors={{ action: actionError, resource: resource.error, read: resource.data?.errors, actionSuppressed: Boolean(confirm) || addOpen }} recovery={recovery} saved={{ blocked: recoverySnapshot.blocked, records: visibleRecoveries, appleOpen: appleAuth.open }} actions={{ onQueryRecovery: () => void queryRecovery(), onRefreshSavedRecovery: refreshSavedRecovery, onQuerySaved: original => void querySaved(original) }} />
    <ImapPanel account={account} id={id} custom={custom} authenticated={authenticated} blocked={blocked} busy={busy} sourceSecret={sourceSecret} onRevealSource={() => void revealSource()} onCloseSecret={() => setSourceSecret(null)} />
    <ApplePanel account={account} custom={custom} apple={apple ?? null} applePending={applePending} schedule={schedule ?? null} summary={summary} id={id} authenticated={authenticated} blocked={blocked} busy={busy} count={count} onCountChange={setCount} onSyncAliases={() => void syncAliases()} onSetAuto={enabled => void setAuto(enabled)} onOpenApple={() => appleAuth.openApple()} onDisconnect={() => { setActionError(null); setConfirm('disconnect') }} onCreateAppleAlias={() => { setAppleCreate(true); setAliasDraft({ address: '', label: '' }); setAddOpen(true) }} onLoadKeys={() => void pendingKeys.load()} onResolveAttempt={() => void resolveAttempt()} onGenerate={() => void generate()} />
    <Panel title="所属隐私邮箱" description="搜索、分组、复制、轮换、停用和发信均使用当前主号范围。" actions={<Button variant="outline" disabled={blocked} onClick={() => { setAliasDraft({ address: '', label: '' }); setAppleCreate(false); setActionError(null); setAddOpen(true) }}><Plus size={14} /> 手动登记</Button>}><AliasList accountId={id} embedded /></Panel>
    <Panel title="主号操作" description="停用会阻止所属邮箱取件。删除主号会撤销本地访问并进入可查询的清理流程。远端 Apple 账号与邮箱保持。"><div className="row-actions"><Button variant="outline" disabled={blocked} onClick={() => { setActionError(null); setConfirm(account.enabled ? 'disable' : 'enable') }}>{account.enabled ? '停用主号' : '启用主号'}</Button><Button variant="destructive" disabled={blocked} onClick={() => setConfirm('delete')}>删除主号</Button></div></Panel>
    <Modal open={Boolean(confirm) && confirm !== 'delete'} onOpenChange={open => { if (!open && !busy) setConfirm(null) }} title={confirm === 'delete' ? '永久删除主号' : confirm === 'disconnect' ? '退出 Apple 登录' : confirm === 'disable' ? '停用主号' : '启用主号'} description={confirm === 'delete' ? `仅删除空主号 ${accountIdentity(account)}。如有关联数据，服务器会拒绝删除并保留它们。` : confirm === 'disconnect' ? '退出后，目录同步、自动创建和发信可能需要重新登录 Apple。IMAP 连接单独管理。' : confirm === 'disable' ? '所属隐私邮箱的全部取件凭据会立即失效，并停止此主号的同步。' : '恢复主号同步与所属邮箱的取件能力。'} footer={<><Button variant="outline" disabled={blocked} onClick={() => setConfirm(null)}>取消</Button><Button variant={confirm === 'delete' || confirm === 'disable' ? 'destructive' : 'default'} disabled={blocked} loading={Boolean(busy)} loadingLabel="正在处理…" onClick={() => void confirmAction()}>确认操作</Button></>}>{Boolean(actionError) && <Alert error={actionError} attention="focus">{accountErrorHint(actionError)}</Alert>}<p className="mono">{accountIdentity(account)}</p></Modal>
    {confirm === 'delete' && <LocalCleanupDialog key={id} sourceID={id} revision={account.raw.revision} confirmation={account.raw.address_namespace} onClose={() => setConfirm(null)} onAccepted={() => { changed(id); navigate('/accounts', { replace: true }) }} />}

    <Modal open={addOpen} onOpenChange={open => { if (!busy) setAddOpen(open) }} title={appleCreate?'创建 Apple 隐私邮箱':'手动登记邮箱'} description={appleCreate?'只发送一次明确创建请求；结果未确认时查询原请求，不重新创建。':custom ? `填写 @${account.emailSuffix} 下的地址，仅登记本地取件身份。` : '登记已经存在的隐私邮箱地址；此操作不会在 Apple 创建新地址。'} footer={<><Button variant="outline" disabled={blocked} onClick={() => setAddOpen(false)}>取消</Button><Button type="submit" form="register-alias" disabled={blocked} loading={busy === 'add'} loadingLabel="正在处理…">{appleCreate?'创建隐私邮箱':'登记邮箱'}</Button></>}><form id="register-alias" className="stack" onSubmit={addAlias}>{!appleCreate && <Field label="邮箱地址"><Input required type="email" value={aliasDraft.address} disabled={blocked} onChange={e => setAliasDraft(previous => ({ ...previous, address: e.target.value }))} /></Field>}<Field label="用途备注"><Input maxLength={100} value={aliasDraft.label} disabled={blocked} onChange={e => setAliasDraft(previous => ({ ...previous, label: e.target.value }))} /></Field>{Boolean(actionError) && <Alert error={actionError} attention="focus">{accountErrorHint(actionError)}</Alert>}</form></Modal>
    <AppleAuthModal {...appleAuth.modalProps} />
    <PendingKeysModal open={pendingKeys.open} onOpenChange={open => pendingKeys.handleOpenChange(open, busy)} keys={pendingKeys.keys} keysMore={pendingKeys.more} keysSaved={pendingKeys.saved} keysError={pendingKeys.error} busy={busy} blocked={blocked} recovery={recovery} keyExports={pendingKeys.exports} keysRefreshFeedback={pendingKeys.refreshFeedback} onLoad={() => void pendingKeys.load()} onReveal={full => void pendingKeys.reveal(full)} onComplete={() => void pendingKeys.complete()} onAck={() => void pendingKeys.ack()} onSavedChange={checked => pendingKeys.setSaved(checked)} onRefreshFeedbackChange={pendingKeys.setRefreshFeedback} />
  </div>
}
