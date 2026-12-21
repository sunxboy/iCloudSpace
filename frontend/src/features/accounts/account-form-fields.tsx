import { Button, Field, Input, Modal, Panel, Select, Switch } from '../../components/ui'
import type { AccountPatch } from '../../control/contracts'
import { formatIMAPEndpoint, receiveLabel, type AccountForm, type AccountView } from './model'

// Account form field sections extracted from AccountFormPage
// (Cycle 22): identity fields, IMAP fields, and the source-change
// confirmation modal. The page keeps state, save, and unknown-outcome
// handling; these components only render and report field edits.

export interface AccountFormFieldState {
  form: AccountForm
  busy: boolean
  isCustom: boolean
  genericPassword: boolean
  lockedIdentity: boolean
  isEdit: boolean
  onField: <K extends keyof AccountForm>(key: K, value: AccountForm[K]) => void
  onImapUsername: (value: string) => void
}

function IdentityFields({ state }: { state: AccountFormFieldState }) {
  const { form, busy, isCustom, lockedIdentity, onField: field } = state
  return <>
    <Field label="备注"><Input value={form.name} maxLength={80} disabled={busy} onChange={e => field('name', e.target.value)} placeholder="例如：个人主号" /></Field>
    <Field label="邮箱类型" description={lockedIdentity ? '已有隐私邮箱，不能更改邮箱模式、身份或后缀。' : undefined}><Select disabled={busy || lockedIdentity} value={form.mailboxType} onChange={e => field('mailboxType', e.target.value)}><option value="icloud">iCloud 隐私邮箱</option><option value="custom">自定义邮箱</option></Select></Field>
    {isCustom ? <Field label="邮箱后缀" description="同一后缀只能配置一个主号。随机地址会在此后缀下生成。"><Input required disabled={busy || lockedIdentity} value={form.emailSuffix} onChange={e => field('emailSuffix', e.target.value)} placeholder="example.com" /></Field> : <Field label="iCloud 主号邮箱"><Input required type="email" disabled={busy || lockedIdentity} value={form.email} onChange={e => field('email', e.target.value)} placeholder="name@icloud.com" autoComplete="email" /></Field>}
    <Field label="实际收件邮箱" description="填写邮件最终投递的邮箱地址；它与 Apple ID 和 IMAP 登录用户名分别保存。"><Input required type="email" disabled={busy || lockedIdentity} value={form.receivingAddress} onChange={e => field('receivingAddress', e.target.value)} /></Field>
    {!isCustom && <Field label="Apple 服务区域"><Select disabled={busy || lockedIdentity} value={form.appleRegion} onChange={e => { if (e.target.value === 'global' || e.target.value === 'china') field('appleRegion', e.target.value) }}><option value="global">全球</option><option value="china">中国大陆</option></Select></Field>}
  </>
}

function ImapFields({ state }: { state: AccountFormFieldState }) {
  const { form, busy, genericPassword, isEdit, onField: field } = state
  return <>
    <Field label="IMAP 用户名" description="如经第三方转发，填写最终物理投递邮箱的 IMAP 登录身份。"><Input required disabled={busy} value={form.imapUsername} onChange={e => state.onImapUsername(e.target.value)} autoComplete="username" /></Field>
    <Field label="IMAP 主机" description="填写主机名或 IP，不包含协议、端口或路径。"><Input required disabled={busy} value={form.imapHost} onChange={e => field('imapHost', e.target.value)} /></Field>
    <Field label="IMAP 端口" description="使用隐式 TLS，默认 993。"><Input required type="number" min={1} max={65535} disabled={busy} value={form.imapPort} onChange={e => field('imapPort', e.target.value)} /></Field>
    <Field label={genericPassword ? 'IMAP 密码' : 'App 专用密码'} description={isEdit ? '留空保留原密码；密码不会回显。' : '密码加密保存，不会在页面回显。'}><Input type="password" disabled={busy} required={!isEdit} value={form.imapPassword} onChange={e => field('imapPassword', e.target.value)} autoComplete="new-password" /></Field>
  </>
}

export function AccountFormPanel({ state }: { state: AccountFormFieldState }) {
  const { form, busy, isCustom, genericPassword, isEdit, onField: field } = state
  return <Panel title="邮箱来源" description="支持直连 iCloud、iCloud 转发至第三方 IMAP，以及自定义域名邮箱。">
    <div className="grid-2">
      <IdentityFields state={state} />
      <ImapFields state={state} />
    </div>
    <div className="notice"><strong>{receiveLabel(form)}</strong><p className="text-muted">{isCustom ? '按原始收件标头识别自定义地址，不调用 Apple 目录与创建接口。' : genericPassword ? '邮箱类型保持 iCloud；从第三方 IMAP 读取转发邮件，需保留可验证的原始投递标头。' : '按 Apple 原始投递标头匹配隐私邮箱；这里使用 App 专用密码。'}</p></div>
    {isEdit && <label className="checkbox-label"><Switch checked={form.enabled} disabled={busy} onCheckedChange={checked => field('enabled', checked)} aria-label="启用主号同步" /><span>启用主号同步<small className="text-muted" style={{ display: 'block' }}>停用后，所属隐私邮箱的全部取件凭据立即失效。</small></span></label>}
  </Panel>
}

export function SourceChangeModal({ pending, baseline, busy, onClose, onConfirm }: {
  pending: AccountPatch | null
  baseline: AccountView | null
  busy: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  return <Modal open={Boolean(pending)} onOpenChange={open => { if (!open && !busy) onClose() }} title="确认切换 IMAP 来源" description="确认后建立新的收件来源代际。历史邮件保留，旧来源工作不能推进新游标；请核对实际收件邮箱、IMAP 主机和登录身份。" footer={<><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button variant="destructive" disabled={busy} loading={busy} loadingLabel="正在切换…" onClick={onConfirm}>确认切换</Button></>}>
    <div className="stack">
      <div className="notice"><small className="text-muted">旧来源</small><p className="mono">{baseline?.imapUsername} · {baseline && formatIMAPEndpoint(baseline)}</p></div>
      <div className="notice"><small className="text-muted">新来源</small><p className="mono">{pending?.endpoint?.username} · {pending?.endpoint && formatIMAPEndpoint(pending.endpoint.host, pending.endpoint.port)}</p></div>
    </div>
  </Modal>
}
