import { useEffect, useRef, type FormEvent } from 'react'
import { Alert, Button, Field, Input, Modal, Select } from '../../components/ui'
import { AnimatePresence, AnimatedSection } from '../../lib/motion'
import { feedbackDetails, ReceiptError } from '../../lib/feedback'
import { accountErrorHint } from './model'
import { accountRecoveryLabel, appleVerificationAction, deviceDispatchAccepted, providerLabels } from './recovery'
import type { AccountRecovery } from '../../control/account-recovery'
import type { ProviderAction, ProviderAuthResult } from '../../control/provider-session-contracts'

export type AppleResumeIntent = 'sync-aliases' | 'enable-auto' | null
export interface AppleAuthForm { appleId: string; password: string; region: string; code: string; challengeId: string; flow: string }

/** Dialog shell state: visibility plus the page-wide busy/blocked gate. */
export interface AppleAuthDialog {
  open: boolean
  blocked: boolean
  busy: string
  onClose: () => void
}
/** Flow state the sections render from. Presentation derivations
 * (action, labels, trust/code mode, error title) are computed here
 * from this state, not passed in as separate props. */
export interface AppleAuthFlow {
  pending: Extract<AccountRecovery, { kind: 'provider' }> | null | undefined
  result: ProviderAuthResult | null
  inFlight: AccountRecovery | null
  intent: AppleResumeIntent
  step: 'login' | 'verification'
  error: unknown
  factor: 'device' | 'sms'
}
/** Editable input state, consumed by the login/code field sections. */
export interface AppleAuthInput {
  form: AppleAuthForm
  phone: string
  onFormChange: (patch: Partial<AppleAuthForm>) => void
  onFactorChange: (factor: 'device' | 'sms') => void
  onPhoneChange: (phone: string) => void
}
/** Commands the footer / pending alert dispatch. */
export interface AppleAuthActions {
  onSubmit: (event: FormEvent) => void
  onExplicitAction: (action: 'send_device_code' | 'send_sms' | 'trust_browser' | 'decline_trust') => void
  onQuerySaved: () => void
  onRestartExpired: () => void
  onBackToLogin: () => void
}

interface AppleModalView {
  action: ProviderAction | ''
  actionLabel: string
  loadingLabel: string
  choosingTrust: boolean
  progressStep: ProviderAction | null
  needsCode: boolean
  errorTitle: string | undefined
  submitting: boolean
  receiptError: boolean
  title: string
  description: string | undefined
}

function deriveAppleModalView(flow: AppleAuthFlow, busy: string): AppleModalView {
  const action = appleVerificationAction(flow.result, flow.factor)
  const receiptError = flow.error instanceof ReceiptError
  const errorTitle = receiptError && flow.result?.receipt ? ({
    login: 'Apple 登录未完成', verify_device_code: '设备验证码未通过', verify_sms: '短信验证码未通过',
    send_device_code: '设备验证码发送未确认', send_sms: '短信发送未完成', trust_browser: '浏览器信任未完成',
    exchange_token: '登录会话未建立',
  } as Partial<Record<ProviderAction, string>>)[flow.result.receipt.action] : undefined
  const actionLabel = action && providerLabels[action] || (action === 'verify_security_key' ? '验证安全密钥' : 'Apple 认证')
  const choosingTrust = flow.step === 'verification' && action === 'trust_browser'
  const needsCode = flow.step === 'verification' && (action === 'verify_device_code' || action === 'verify_sms')
  return {
    action, actionLabel, choosingTrust, needsCode, errorTitle, receiptError,
    loadingLabel: flow.inFlight?.kind === 'provider' ? '正在' + providerLabels[flow.inFlight.action] + '…' : '正在登录…',
    progressStep: flow.inFlight?.kind === 'provider' && busy ? flow.inFlight.action : null,
    submitting: busy === 'apple-auth',
    title: flow.pending ? '核对 Apple 登录' : choosingTrust ? '要信任此登录环境吗？' : needsCode ? (action === 'verify_sms' ? '输入短信验证码' : '输入设备验证码') : flow.step === 'verification' ? actionLabel : '登录 Apple 账户',
    description: flow.step === 'verification' ? (needsCode ? '请输入受信任设备或手机上显示的六位数字。' : undefined) : '如需设备验证，继续后会请求一次验证码。',
  }
}

function AppleModalFooter({ dialog, flow, view, actions }: {
  dialog: AppleAuthDialog; flow: AppleAuthFlow; view: AppleModalView; actions: AppleAuthActions
}) {
  const { blocked, busy, onClose } = dialog
  return <>
    <Button variant="outline" disabled={Boolean(busy)} onClick={onClose}>取消</Button>
    {flow.step === 'verification' && !view.choosingTrust && !flow.pending && <Button variant="ghost" disabled={blocked} onClick={actions.onBackToLogin}>返回登录</Button>}
    {view.choosingTrust && !flow.pending && <>
      <Button type="button" variant="outline" disabled={blocked} loading={busy === 'decline_trust'} loadingLabel="正在选择…" onClick={() => void actions.onExplicitAction('decline_trust')}>仅本次登录</Button>
      <Button type="button" variant="secondary" disabled={blocked} loading={busy === 'trust_browser'} loadingLabel="正在请求信任…" onClick={() => void actions.onExplicitAction('trust_browser')}>信任此登录环境</Button>
    </>}
    {!flow.pending && !view.choosingTrust && <Button type="submit" form="apple-auth" disabled={blocked || flow.step === 'verification' && (!view.action || view.action === 'verify_security_key')} aria-live="polite" loading={view.submitting} loadingLabel={view.loadingLabel}>{flow.step === 'verification' ? (view.needsCode ? '验证验证码' : view.actionLabel) : '继续'}</Button>}
  </>
}

/** Pending original request: query-only, never resubmit. Expired
 * results may keep the receipt and restart explicitly. */
function ApplePendingAlert({ flow, busy, actions }: {
  flow: AppleAuthFlow; busy: string; actions: Pick<AppleAuthActions, 'onQuerySaved' | 'onRestartExpired'>
}) {
  const pending = flow.pending!
  return <Alert tone="warning" title="核对上次登录" error={flow.error || undefined} diagnostics={{ ...feedbackDetails(flow.error), requestId: pending.request_key }}><div className="stack"><span>{flow.result?.state === 'expired' ? '上次登录已过期，可以保留原回执并开始新的登录。' : !flow.error && '上次请求尚无确认结果，请查询后继续。'}</span>
    <Button type="button" variant="outline" disabled={Boolean(busy)} loading={busy === 'query-saved:' + accountRecoveryLabel(pending)} loadingLabel="正在查询…" onClick={() => void actions.onQuerySaved()}>查询原认证结果</Button>
    {flow.result?.state === 'expired' && <Button type="button" disabled={Boolean(busy)} onClick={() => void actions.onRestartExpired()}>保留回执并重新登录</Button>}
  </div></Alert>
}

function AppleLoginFields({ input, blocked }: { input: AppleAuthInput; blocked: boolean }) {
  return <>
    <Field label="Apple ID"><Input required autoComplete="username" value={input.form.appleId} disabled /></Field>
    <Field label="Apple 账户密码"><Input required type="password" autoComplete="current-password" value={input.form.password} disabled={blocked} onChange={e => input.onFormChange({ password: e.target.value })} /></Field>
    <Field label="Apple 服务区域"><Select value={input.form.region} disabled><option value="global">全球</option><option value="cn">中国大陆</option></Select></Field>
  </>
}

function AppleVerificationPanel({ flow, input, view, dialog, onExplicitAction }: {
  flow: AppleAuthFlow; input: AppleAuthInput; view: AppleModalView
  dialog: Pick<AppleAuthDialog, 'blocked' | 'busy'>
  onExplicitAction: AppleAuthActions['onExplicitAction']
}) {
  const { blocked, busy } = dialog
  const result = flow.result
  return <>
    {view.choosingTrust && <div className="stack"><strong>身份验证已通过</strong><p>选择“仅本次登录”可继续建立当前会话。选择“信任此登录环境”会让 Apple 记住 iCloudSpace 的登录环境，以后可能减少验证次数。</p></div>}
    {view.action === 'exchange_token' && <p role="status">{result?.receipt?.action === 'trust_browser' ? 'Apple 已接受信任请求。' : result?.receipt?.action === 'decline_trust' ? '已选择仅本次登录。' : 'Apple 已接受登录凭据。'}点击“完成登录”建立并保存主号会话。</p>}
    {view.action === 'validate_session' && <p>请验证已保存的会话。验证成功后会更新主号登录状态。</p>}
    {!view.action && !view.progressStep && !flow.error && <p role="status">{result?.state === 'complete' && result.session?.authenticated ? '此认证流程已完成，主号已登录。可以关闭窗口。' : '本次认证尚无可执行的下一步。请关闭窗口后核对主号状态。'}</p>}
    {view.action === 'verify_security_key' && <Alert tone="warning">此账户要求使用硬件安全密钥，请前往 Apple 完成验证。</Alert>}
    {view.action === 'load_challenge' && <p>请重新读取 Apple 为本次登录提供的验证方式。</p>}
    {view.needsCode && <>
      {!busy && deviceDispatchAccepted(result) && view.action === 'verify_device_code' && <p role="status">Apple 已受理发码请求，请查看受信任设备上的验证码。</p>}
      {!busy && result?.receipt?.action === 'send_sms' && result.receipt.outcome === 'accepted' && view.action === 'verify_sms' && <p role="status">已请求短信验证码，请查看接收短信的手机。</p>}
      <div className="row-actions">
        {result?.options?.trusted_device && result.options.sms && <Select aria-label="验证方式" value={view.action === 'verify_sms' ? 'sms' : 'device'} disabled={blocked} onChange={e => input.onFactorChange(e.target.value === 'sms' ? 'sms' : 'device')}><option value="device">受信任设备</option><option value="sms">短信验证码</option></Select>}
        {view.action === 'verify_device_code' && <Button type="button" variant="outline" disabled={blocked} loading={busy === 'send_device_code'} loadingLabel="正在发送…" onClick={() => void onExplicitAction('send_device_code')}>重新发送设备验证码</Button>}
        {view.action === 'verify_sms' && result?.options && <><Select aria-label="电话号码" value={input.phone} disabled={blocked} onChange={e => input.onPhoneChange(e.target.value)}>{result.options.phones.map(p => <option key={p.id} value={p.id}>{p.display}</option>)}</Select><Button type="button" variant="outline" disabled={blocked} loading={busy === 'send_sms'} loadingLabel="正在发送…" onClick={() => void onExplicitAction('send_sms')}>发送短信</Button></>}
      </div>
      {!busy && view.action === 'verify_device_code' && result?.receipt?.action !== 'send_device_code' && <p>在受信任设备上允许登录，随后输入显示的验证码。</p>}
      <Field label="6 位验证码"><Input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={input.form.code} disabled={blocked} onChange={e => input.onFormChange({ code: e.target.value })} /></Field>
    </>}
  </>
}

export function AppleAuthModal({ dialog, flow, input, actions }: {
  dialog: AppleAuthDialog; flow: AppleAuthFlow; input: AppleAuthInput; actions: AppleAuthActions
}) {
  const view = deriveAppleModalView(flow, dialog.busy)
  const appleStepPanel = useRef<HTMLDivElement>(null)
  const focusAppleStep = () => { if (appleStepPanel.current && !appleStepPanel.current.inert) appleStepPanel.current.querySelector<HTMLInputElement>('input')?.focus() }
  useEffect(() => {
    if (dialog.open && view.needsCode && !dialog.blocked && !flow.error) appleStepPanel.current?.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')?.focus()
  }, [dialog.open, view.needsCode, dialog.blocked, flow.error])
  return (
    <Modal open={dialog.open} onOpenChange={open => { if (!open) dialog.onClose() }}
      title={view.title} description={view.description}
      footer={<AppleModalFooter dialog={dialog} flow={flow} view={view} actions={actions} />}>
      <form id="apple-auth" className="stack" onSubmit={actions.onSubmit}>
        {flow.pending && <ApplePendingAlert flow={flow} busy={dialog.busy} actions={actions} />}
        {!flow.pending && Boolean(flow.error) && <Alert error={flow.error} title={view.errorTitle} tone={view.receiptError && flow.result?.receipt?.action === 'send_device_code' && flow.result.receipt.outcome === 'rejected' ? 'warning' : undefined} attention="focus">{accountErrorHint(flow.error)}</Alert>}
        {view.progressStep && !flow.pending && <p role="status" className="request-progress">{view.loadingLabel}</p>}
        <AnimatePresence initial={false}>{flow.pending ? null : flow.step === 'login' ?
          <AnimatedSection key="apple-login" className="stack" ref={appleStepPanel} onAnimationComplete={focusAppleStep}>
            <AppleLoginFields input={input} blocked={dialog.blocked} />
          </AnimatedSection> :
          <AnimatedSection key="apple-verification" className="stack" ref={appleStepPanel} onAnimationComplete={focusAppleStep}>
            <AppleVerificationPanel flow={flow} input={input} view={view} dialog={dialog} onExplicitAction={actions.onExplicitAction} />
          </AnimatedSection>}</AnimatePresence>
        {flow.intent && <p className="text-muted">会话确认后继续您已选择的{flow.intent === 'sync-aliases' ? '同步隐私邮箱目录' : '开启自动创建'}。</p>}
      </form>
    </Modal>
  )
}
