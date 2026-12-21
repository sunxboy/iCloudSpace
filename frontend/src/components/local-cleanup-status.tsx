import { useEffect, useState } from 'react'
import { useControl } from '../lib/control'
import { decodeLocalCleanupReceipt } from '../control/local-cleanup-contracts'
import type { LocalCleanupReceipt, LocalCleanupRecovery } from '../control/local-cleanup-contracts'
import { Alert, Button } from './ui'
import { cleanupDescription, cleanupDetails, cleanupLedger, cleanupTone, cleanupUpdatedEvent, notifyLocalCleanup } from '../lib/local-cleanup-shared'

const cleanupReferenceKey = (value: Pick<LocalCleanupRecovery, 'kind' | 'source_id' | 'address_id' | 'operation_key'>) => [value.kind, value.source_id, value.address_id || '', value.operation_key].join(':')

/** Stays above route changes so a retired source's original request can still
 * be queried even after it disappears from ordinary source/address lists. */
export function LocalCleanupStatus() {
  const control = useControl()
  const [tasks, setTasks] = useState<LocalCleanupRecovery[]>([])
  const [receipts, setReceipts] = useState<Record<string, LocalCleanupReceipt>>({})
  const [error, setError] = useState<unknown>(null), [busy, setBusy] = useState('')
  useEffect(() => {
    const refresh = (event?: Event) => {
      try {
        const state=cleanupLedger(control.basePath).inspect();setTasks(state.records); setError(state.error)
        const value = (event as CustomEvent<unknown> | undefined)?.detail
        if (value) { const receipt = decodeLocalCleanupReceipt(value); setReceipts(old => ({ ...old, [cleanupReferenceKey(receipt)]: receipt })) }
      } catch (e) { setError(e) }
    }
    refresh(); window.addEventListener(cleanupUpdatedEvent, refresh); window.addEventListener('storage', refresh)
    return () => { window.removeEventListener(cleanupUpdatedEvent, refresh); window.removeEventListener('storage', refresh) }
  }, [control.basePath])
  async function query(task: LocalCleanupRecovery) {
    if (busy) return
    setBusy(task.operation_key); setError(null)
    try { const receipt = (await control.localCleanup.query(task)).result; setReceipts(old => ({ ...old, [cleanupReferenceKey(task)]: receipt })) }
    catch (e) { setError(e) } finally { setBusy('') }
  }
  if (!tasks.length && !error) return null
  return <div className="stack mb-5" aria-label="本地清理进度">
    {!!error && <Alert error={error} />}
    {tasks.map(task => {
      const receipt = receipts[cleanupReferenceKey(task)]
      return <Alert key={cleanupReferenceKey(task)} tone={cleanupTone(receipt)}><div className="stack" style={{ gap: 8 }}><strong>{task.kind === 'source_delete' ? '主号已申请本地删除' : '邮箱已申请本地清理'}</strong><span>{receipt ? cleanupDescription(receipt) : '原请求尚未核对。仅查询该请求，不会再次提交删除。'}</span><details className="operation-details"><summary>清理详情与原请求编号</summary>{receipt && <p>{cleanupDetails(receipt)}</p>}<code>{task.operation_key}</code></details><div className="row-actions"><Button size="sm" variant="outline" disabled={!!busy} loading={busy === task.operation_key} loadingLabel="正在核对…" onClick={() => void query(task)}>查询原请求</Button>{receipt?.state === 'complete' && <Button size="sm" variant="ghost" onClick={() => { try { cleanupLedger(control.basePath).forget(task); notifyLocalCleanup() } catch (e) { setError(e) } }}>关闭提示</Button>}</div></div></Alert>
    })}
  </div>
}

