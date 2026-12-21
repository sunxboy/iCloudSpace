import { Alert, Badge, Button, Checkbox, CopyButton, Empty, Modal } from '../../components/ui'
import { RefreshButton } from '../../components/refresh-button'
import { RefreshRegion } from '../../components/refresh-region'
import { accountErrorHint, pendingKeyMaterialStatus, pendingKeyStatus, type PendingKeyView } from './model'
import type { Recovery } from '../accounts'

export interface PendingKeyExports { otp: string | null; imap: string | null; jsonl: string }

export function PendingKeysModal({ open, keys, keysMore, keysSaved, keysError, busy, blocked, recovery, keyExports, keysRefreshFeedback, onOpenChange, onLoad, onReveal, onComplete, onAck, onSavedChange, onRefreshFeedbackChange }: {
  open: boolean
  keys: PendingKeyView[] | null
  keysMore: boolean
  keysSaved: boolean
  keysError: unknown
  busy: string
  blocked: boolean
  recovery: Recovery | null
  keyExports: PendingKeyExports
  keysRefreshFeedback: boolean
  onOpenChange: (open: boolean) => void
  onLoad: () => void
  onReveal: (full: boolean) => void
  onComplete: () => void
  onAck: () => void
  onSavedChange: (checked: boolean) => void
  onRefreshFeedbackChange: (value: boolean) => void
}) {
  const { otp: otpExport, imap: imapExport, jsonl: jsonlExport } = keyExports
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="凭据待领取" description="读取不会清空队列。保存到可信位置后，再明确确认；确认不会删除邮箱或改变其状态。" wide footer={<>
      <RefreshButton variant="outline" pending={busy === 'keys-load'} disabled={blocked} onRefresh={onLoad} onBusyChange={onRefreshFeedbackChange} loadingLabel="正在查询…">重新查询</RefreshButton>
      <Button disabled={blocked || !keysSaved || !keys?.length || !jsonlExport || recovery!==null || keys?.some(k=>!k.apiKey&&!k.bundle)} loading={busy === 'keys-ack'} loadingLabel="正在确认…" onClick={() => void onAck()}>确认已保存</Button>
    </>}><div className="stack">
      {Boolean(keysError) && <Alert error={keysError} attention="focus">{accountErrorHint(keysError)}</Alert>}
      <RefreshRegion loading={busy === 'keys-load' || keysRefreshFeedback} label="正在读取凭据…"><div className="stack">{keys?.length ? <>
        <p>本批 {keys.length} 条待领取记录。凭据仅在明确读取后用于复制，不在列表中显示。</p>
        {keysMore&&<Alert tone="warning">当前批次最多1000条，保存并确认后重新查询余下记录。</Alert>}
        <div className="row-actions">
          <Button variant="outline" disabled={blocked} loading={busy === 'keys-reveal'} loadingLabel="正在读取…" onClick={() => void onReveal(false)}>读取取码凭据</Button>
          <Button variant="outline" disabled={blocked||!keys.some(k=>k.delivery.bundle_available&&!k.revoked)} loading={busy === 'keys-reveal-full'} loadingLabel="正在读取…" onClick={() => void onReveal(true)}>读取已生成的完整凭据</Button>
          {keys.some(k=>k.delivery.current&&!k.delivery.deleted&&k.delivery.lifecycle==='confirmed'&&!k.delivery.bundle_available&&!k.revoked)&&<Button variant="outline" disabled={blocked} loading={busy === 'keys-complete'} loadingLabel="正在补齐…" onClick={() => void onComplete()}>补齐缺少的完整凭据</Button>}
        </div>
        <div className="row-actions">{otpExport&&<CopyButton value={otpExport} label="复制取码格式" />}{imapExport&&<CopyButton value={imapExport} label="复制 IMAP/OAuth 格式" />}{jsonlExport&&<CopyButton value={jsonlExport} label="复制 JSONL 备份" />}</div>
        <p className="text-muted">标准格式仅包含当前未撤销凭据。旧凭据可单独保存在 JSONL 备份中；归档、停用和待确认邮箱仍不能取件。</p>
        <ul className="stack">{keys.map(key=><li key={key.delivery.delivery_key} className="detail-section">
          <div className="detail-section-heading"><strong className="break-all">{key.delivery.address}</strong><Badge>{pendingKeyStatus(key)}</Badge></div>
          <p className="text-muted">{key.delivery.label&&<>{key.delivery.label} · </>}{key.delivery.source_label} · {pendingKeyMaterialStatus(key)}</p>
          <details className="operation-details"><summary>查看交付标识</summary><p className="mono">地址 #{key.delivery.address_id} · 代次 {key.delivery.generation} · {key.delivery.delivery_key}</p></details>
        </li>)}</ul>
        <label className="checkbox-label"><Checkbox checked={keysSaved} onCheckedChange={checked => onSavedChange(checked === true)} /><span>我已将本批所需凭据保存到可信位置</span></label>
      </> : keys ? <Empty title={keysMore?'当前批次已确认':'没有待确认凭据'} description={keysMore?'请重新查询余下待领取记录。':'已签发的凭据仍可在邮箱列表按需复制。'} /> : <div className="min-h-24" />}</div></RefreshRegion>
    </div></Modal>
  )
}
