import { Alert, Badge, Button, Checkbox, CopyButton, Empty, Modal } from '../../components/ui'
import { RefreshButton } from '../../components/refresh-button'
import { RefreshRegion } from '../../components/refresh-region'
import { accountErrorHint, pendingKeyMaterialStatus, pendingKeyStatus, type PendingKeyView } from './model'
import type { Recovery } from './recovery'

export interface PendingKeyExports { otp: string | null; imap: string | null; jsonl: string }

// Props grouped by concern (Cycle 22, was 17 flat props): dialog
// visibility, the current batch, page state, and actions. Footer,
// reveal actions, and the key list each consume only their groups.
export interface PendingKeysBatch {
  keys: PendingKeyView[] | null
  more: boolean
  saved: boolean
  error: unknown
  exports: PendingKeyExports
}
export interface PendingKeysState {
  busy: string
  blocked: boolean
  recovery: Recovery | null
  refreshFeedback: boolean
}
export interface PendingKeysActions {
  load: () => void
  reveal: (full: boolean) => void
  complete: () => void
  ack: () => void
  savedChange: (checked: boolean) => void
  refreshFeedbackChange: (value: boolean) => void
}

function PendingKeysFooter({ batch, state, actions }: { batch: PendingKeysBatch; state: PendingKeysState; actions: PendingKeysActions }) {
  const { keys, saved } = batch
  return <>
    <RefreshButton variant="outline" pending={state.busy === 'keys-load'} disabled={state.blocked} onRefresh={actions.load} onBusyChange={actions.refreshFeedbackChange} loadingLabel="正在查询…">重新查询</RefreshButton>
    <Button disabled={state.blocked || !saved || !keys?.length || !batch.exports.jsonl || state.recovery !== null || keys?.some(k => !k.apiKey && !k.bundle)} loading={state.busy === 'keys-ack'} loadingLabel="正在确认…" onClick={() => void actions.ack()}>确认已保存</Button>
  </>
}

function RevealActions({ batch, state, actions }: { batch: PendingKeysBatch; state: PendingKeysState; actions: PendingKeysActions }) {
  const keys = batch.keys || []
  const { otp: otpExport, imap: imapExport, jsonl: jsonlExport } = batch.exports
  return <>
    <div className="row-actions">
      <Button variant="outline" disabled={state.blocked} loading={state.busy === 'keys-reveal'} loadingLabel="正在读取…" onClick={() => void actions.reveal(false)}>读取取码凭据</Button>
      <Button variant="outline" disabled={state.blocked || !keys.some(k => k.delivery.bundle_available && !k.revoked)} loading={state.busy === 'keys-reveal-full'} loadingLabel="正在读取…" onClick={() => void actions.reveal(true)}>读取已生成的完整凭据</Button>
      {keys.some(k => k.delivery.current && !k.delivery.deleted && k.delivery.lifecycle === 'confirmed' && !k.delivery.bundle_available && !k.revoked) && <Button variant="outline" disabled={state.blocked} loading={state.busy === 'keys-complete'} loadingLabel="正在补齐…" onClick={() => void actions.complete()}>补齐缺少的完整凭据</Button>}
    </div>
    <div className="row-actions">{otpExport && <CopyButton value={otpExport} label="复制取码格式" />}{imapExport && <CopyButton value={imapExport} label="复制 IMAP/OAuth 格式" />}{jsonlExport && <CopyButton value={jsonlExport} label="复制 JSONL 备份" />}</div>
  </>
}

function KeyList({ keys }: { keys: PendingKeyView[] }) {
  return <ul className="stack">{keys.map(key => <li key={key.delivery.delivery_key} className="detail-section">
    <div className="detail-section-heading"><strong className="break-all">{key.delivery.address}</strong><Badge>{pendingKeyStatus(key)}</Badge></div>
    <p className="text-muted">{key.delivery.label && <>{key.delivery.label} · </>}{key.delivery.source_label} · {pendingKeyMaterialStatus(key)}</p>
    <details className="operation-details"><summary>查看交付标识</summary><p className="mono">地址 #{key.delivery.address_id} · 代次 {key.delivery.generation} · {key.delivery.delivery_key}</p></details>
  </li>)}</ul>
}

function PendingKeysBody({ batch, state, actions }: { batch: PendingKeysBatch; state: PendingKeysState; actions: PendingKeysActions }) {
  const { keys, more, saved, error } = batch
  return <div className="stack">
    {Boolean(error) && <Alert error={error} attention="focus">{accountErrorHint(error)}</Alert>}
    <RefreshRegion loading={state.busy === 'keys-load' || state.refreshFeedback} label="正在读取凭据…"><div className="stack">{keys?.length ? <>
      <p>本批 {keys.length} 条待领取记录。凭据仅在明确读取后用于复制，不在列表中显示。</p>
      {more && <Alert tone="warning">当前批次最多1000条，保存并确认后重新查询余下记录。</Alert>}
      <RevealActions batch={batch} state={state} actions={actions} />
      <p className="text-muted">标准格式仅包含当前未撤销凭据。旧凭据可单独保存在 JSONL 备份中；归档、停用和待确认邮箱仍不能取件。</p>
      <KeyList keys={keys} />
      <label className="checkbox-label"><Checkbox checked={saved} onCheckedChange={checked => actions.savedChange(checked === true)} /><span>我已将本批所需凭据保存到可信位置</span></label>
    </> : keys ? <Empty title={more ? '当前批次已确认' : '没有待确认凭据'} description={more ? '请重新查询余下待领取记录。' : '已签发的凭据仍可在邮箱列表按需复制。'} /> : <div className="min-h-24" />}</div></RefreshRegion>
  </div>
}

export function PendingKeysModal({ dialog, batch, state, actions }: {
  dialog: { open: boolean; onOpenChange: (open: boolean) => void }
  batch: PendingKeysBatch
  state: PendingKeysState
  actions: PendingKeysActions
}) {
  return (
    <Modal open={dialog.open} onOpenChange={dialog.onOpenChange} title="凭据待领取" description="读取不会清空队列。保存到可信位置后，再明确确认；确认不会删除邮箱或改变其状态。" wide
      footer={<PendingKeysFooter batch={batch} state={state} actions={actions} />}>
      <PendingKeysBody batch={batch} state={state} actions={actions} />
    </Modal>
  )
}
