import { Alert, Button, CopyButton } from '../../components/ui'
import type { AccountRecovery } from '../../control/account-recovery'
import { accountRecoveryCopyValue, accountRecoveryLabel, type Recovery } from './recovery'

/** Detail-page status banners: derives which of the five top Alert blocks
 * are visible from the page's error/recovery domain state (action-error
 * suppression while a dialog is open, provider-record filtering while the
 * Apple flow is open) and renders them. Pure render; state lives in the
 * parent, actions are callbacks. */
export function DetailBanners({ accountId, busy, errors, recovery, saved, actions }: {
  accountId: string
  busy: string
  errors: { action: unknown; resource: unknown; read: readonly unknown[] | undefined; actionSuppressed: boolean }
  recovery: Recovery | null
  saved: { blocked: boolean; records: readonly AccountRecovery[]; appleOpen: boolean }
  actions: {
    onQueryRecovery: () => void
    onRefreshSavedRecovery: () => void
    onQuerySaved: (original: AccountRecovery) => void
  }
}) {
  const actionErrorVisible = !errors.actionSuppressed && errors.action
  const recoveries = saved.records.filter(record => !saved.appleOpen || record.kind !== 'provider')
  return <>
    {(actionErrorVisible || errors.resource) && <Alert context={actionErrorVisible ? 'action' : 'read'} error={actionErrorVisible || errors.resource} attention={errors.action ? "focus" : "notify"} />}{errors.read?.map((error,index)=><Alert key={index} context="read" error={error}/>)}{recovery && <Alert tone="warning"><div className="stack"><span>原操作结果尚未确认，保留原引用，仅查询，不会重新提交。</span>{recovery.kind==='attempt'&&<code>原尝试 #{recovery.id}</code>}<Button variant="outline" disabled={Boolean(busy)} loading={busy === 'query-original'} loadingLabel="正在查询…" onClick={()=>actions.onQueryRecovery()}>查询原操作结果</Button></div></Alert>}
    {saved.blocked&&<Alert tone="warning"><div className="stack"><span>原操作记录暂不可完整读取或保存。已读取的原标识仍可查询；新的提交暂时停用，请保留浏览器数据。</span><Button variant="outline" disabled={Boolean(busy)} onClick={actions.onRefreshSavedRecovery}>重新读取操作记录</Button></div></Alert>}
    {recoveries.length > 0&&<Alert tone="warning"><div className="stack"><span>已保留主号 #{accountId} 的原操作引用。查询不会重新提交、确认凭据或发起新的认证动作。</span>{recoveries.map(original=><div className="stack" key={accountRecoveryLabel(original)}><details><summary>查看原操作标识</summary><code className="mono break-all">{accountRecoveryLabel(original)}</code></details><div className="row-actions"><CopyButton value={accountRecoveryCopyValue(original)} label="复制原标识"/><Button variant="outline" disabled={Boolean(busy)} loading={busy === 'query-saved:'+accountRecoveryLabel(original)} loadingLabel="正在查询…" onClick={()=>actions.onQuerySaved(original)}>查询原请求</Button></div></div>)}</div></Alert>}
  </>
}
