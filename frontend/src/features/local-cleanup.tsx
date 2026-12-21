import { useEffect, useRef, useState } from 'react'
import { useControl } from '../lib/control'
import type { LocalCleanupReceipt, LocalCleanupRecovery } from '../control/local-cleanup-contracts'
import { ControlError } from '../transport'
import { Alert, Button, Field, Input, Modal } from '../components/ui'
import { cleanupDescription, cleanupDetails, cleanupLedger, cleanupTone, notifyLocalCleanup } from '../lib/local-cleanup-shared'

export function LocalCleanupDialog({ sourceID, addressID = null, revision, confirmation, historical = false, onClose, onAccepted }: {
  sourceID: string; addressID?: string | null; revision: string; confirmation: string; historical?: boolean; onClose: () => void; onAccepted: (receipt: LocalCleanupReceipt) => void
}) {
  const control = useControl(), lock = useRef(false)
  const [text, setText] = useState(''), [operation, setOperation] = useState<'submit' | 'query' | null>(null), [error, setError] = useState<unknown>(null)
  const [recovery, setRecovery] = useState<LocalCleanupRecovery | null>(null)
  const [receipt, setReceipt] = useState<LocalCleanupReceipt | null>(null)
  const busy = operation !== null
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  function accepted(value: LocalCleanupReceipt) { notifyLocalCleanup(value); if (mounted.current) { setReceipt(value); onAccepted(value) } }
  async function submit() {
    if (lock.current || recovery || text !== confirmation) return
    lock.current = true; setOperation('submit'); setError(null)
    const original: LocalCleanupRecovery = { version: 1, kind: addressID === null ? 'source_delete' : 'address_purge', source_id: sourceID, address_id: addressID, operation_key: crypto.randomUUID() }
    let saved = false
    try {
      cleanupLedger(control.basePath).remember(original); saved = true; setRecovery(original)
      const command = { operation_key: original.operation_key, expected_revision: revision, confirmation: text }
      const result = addressID === null ? await control.localCleanup.retireSource(sourceID, command) : await control.localCleanup.purgeAddress(sourceID, addressID, command)
      accepted(result.result)
    } catch (e) {
      if (saved && e instanceof ControlError && e.outcome === 'not_sent') {
        try { cleanupLedger(control.basePath).forget(original); notifyLocalCleanup(); if (mounted.current) setRecovery(null) } catch { /* Keep the original query identity when storage cannot be updated. */ }
      }
      if (saved) notifyLocalCleanup()
      if (mounted.current) setError(e)
    } finally { lock.current = false; if (mounted.current) setOperation(null) }
  }
  async function query() {
    if (lock.current || !recovery) return
    lock.current = true; setOperation('query'); setError(null)
    try { accepted((await control.localCleanup.query(recovery)).result) } catch (e) { if (mounted.current) setError(e) }
    finally { lock.current = false; if (mounted.current) setOperation(null) }
  }
  return <Modal open onOpenChange={open => { if (!open && !busy) onClose() }} title={addressID === null ? '删除主号及本地数据' : historical ? '清理历史已移除邮箱' : '清理本地归档邮箱'} description={confirmation} footer={<><Button variant="outline" disabled={busy} onClick={onClose}>关闭</Button>{recovery && operation !== 'submit' ? <Button variant="secondary" disabled={busy} loading={busy} loadingLabel="正在核对…" onClick={() => void query()}>查询原请求</Button> : <Button variant="destructive" disabled={busy || text !== confirmation} loading={busy} loadingLabel="正在处理…" onClick={() => void submit()}>确认本地删除</Button>}</>}><div className="stack"><Alert tone="warning">{addressID === null ? '停止主号及所属邮箱的访问，撤销取件权限，并清理可证明归属的本地正文。不会删除 Apple 账号或远端邮箱。' : historical ? '清理这个已移除邮箱的本地内容，保持原删除状态，不恢复邮箱。其他邮箱仍引用的正文继续保留。' : '清理这个已归档邮箱的本地邮件内容，不向 Apple 发起操作。其他邮箱仍引用的正文继续保留。'} 未领取凭据、消费、UID 和未决请求的必要事实保留；受保护或证据不完整的内容会明确显示为未完成。</Alert>{receipt ? <Alert tone={cleanupTone(receipt)}>{cleanupDescription(receipt)}<details className="operation-details"><summary>查看清理明细</summary>{cleanupDetails(receipt)}</details></Alert> : operation === 'submit' ? null : recovery ? <Alert tone="warning">请查询原请求确认结果。关闭页面后仍可在清理进度提示中查询，不会重发删除。</Alert> : <Field label={`输入完整${addressID === null ? '主号命名空间' : '邮箱地址'}确认`}><Input value={text} onChange={event => setText(event.target.value)} autoComplete="off" /></Field>}{!!error && <Alert error={error} attention="focus" />}</div></Modal>
}
