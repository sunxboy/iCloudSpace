import { useEffect, useRef, type FormEvent } from 'react'
import { Alert, Button, Field, Input, Modal, Select } from '../../components/ui'
import { AnimatePresence, AnimatedSection } from '../../lib/motion'
import { feedbackDetails } from '../../lib/feedback'
import { accountErrorHint } from './model'
import { accountRecoveryLabel, deviceDispatchAccepted } from './recovery'
import type { AccountRecovery } from '../../control/account-recovery'
import type { ProviderAction, ProviderAuthResult } from '../../control/provider-session-contracts'

export type AppleResumeIntent = 'sync-aliases' | 'enable-auto' | null
export interface AppleAuthForm { appleId: string; password: string; region: string; code: string; challengeId: string; flow: string }

export function AppleAuthModal({ open, applePending, appleResult, blocked, busy, inFlightRecord, intent, appleStep, appleForm, appleError, phone, factor, appleAction, appleActionLabel, appleLoadingLabel, choosingTrust, progressStep, appleNeedsCode, appleErrorTitle, submittingApple, receiptError, onClose, onSubmit, onExplicitAction, onQuerySaved, onRestartExpired, onBackToLogin, onFormChange, onFactorChange, onPhoneChange }: {
  open: boolean
  applePending: Extract<AccountRecovery, { kind: 'provider' }> | null | undefined
  appleResult: ProviderAuthResult | null
  blocked: boolean
  busy: string
  inFlightRecord: AccountRecovery | null
  intent: AppleResumeIntent
  appleStep: 'login' | 'verification'
  appleForm: AppleAuthForm
  appleError: unknown
  phone: string
  factor: 'device' | 'sms'
  appleAction: ProviderAction | ''
  appleActionLabel: string
  appleLoadingLabel: string
  choosingTrust: boolean
  progressStep: ProviderAction | null
  appleNeedsCode: boolean
  appleErrorTitle: string | undefined
  submittingApple: boolean
  receiptError: boolean
  onClose: () => void
  onSubmit: (event: FormEvent) => void
  onExplicitAction: (action: 'send_device_code' | 'send_sms' | 'trust_browser' | 'decline_trust') => void
  onQuerySaved: () => void
  onRestartExpired: () => void
  onBackToLogin: () => void
  onFormChange: (patch: Partial<AppleAuthForm>) => void
  onFactorChange: (factor: 'device' | 'sms') => void
  onPhoneChange: (phone: string) => void
}) {
  const appleStepPanel = useRef<HTMLDivElement>(null)
  const focusAppleStep = () => { if (appleStepPanel.current && !appleStepPanel.current.inert) appleStepPanel.current.querySelector<HTMLInputElement>('input')?.focus() }
  useEffect(() => {
    if (open && appleNeedsCode && !blocked && !appleError) appleStepPanel.current?.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')?.focus()
  }, [open, appleNeedsCode, blocked, appleError])
  return (
    <Modal open={open} onOpenChange={open => { if (!open) onClose() }}
      title={applePending ? '核对 Apple 登录' : choosingTrust ? '要信任此登录环境吗？' : appleNeedsCode ? (appleAction === 'verify_sms' ? '输入短信验证码' : '输入设备验证码') : appleStep === 'verification' ? appleActionLabel : '登录 Apple 账户'}
      description={appleStep === 'verification' ? (appleNeedsCode ? '请输入受信任设备或手机上显示的六位数字。' : undefined) : '如需设备验证，继续后会请求一次验证码。'}
      footer={<>
        <Button variant="outline" disabled={Boolean(busy)} onClick={onClose}>取消</Button>
        {appleStep === 'verification' && !choosingTrust && !applePending && <Button variant="ghost" disabled={blocked} onClick={onBackToLogin}>返回登录</Button>}
        {choosingTrust && !applePending && <>
          <Button type="button" variant="outline" disabled={blocked} loading={busy === 'decline_trust'} loadingLabel="正在选择…" onClick={() => void onExplicitAction('decline_trust')}>仅本次登录</Button>
          <Button type="button" variant="secondary" disabled={blocked} loading={busy === 'trust_browser'} loadingLabel="正在请求信任…" onClick={() => void onExplicitAction('trust_browser')}>信任此登录环境</Button>
        </>}
        {!applePending && !choosingTrust && <Button type="submit" form="apple-auth" disabled={blocked || appleStep === 'verification' && (!appleAction || appleAction === 'verify_security_key')} aria-live="polite" loading={submittingApple} loadingLabel={appleLoadingLabel}>{appleStep === 'verification' ? (appleNeedsCode ? '验证验证码' : appleActionLabel) : '继续'}</Button>}
      </>}>
      <form id="apple-auth" className="stack" onSubmit={onSubmit}>
        {applePending && <Alert tone="warning" title="核对上次登录" error={appleError || undefined} diagnostics={{ ...feedbackDetails(appleError), requestId:applePending.request_key }}><div className="stack"><span>{appleResult?.state === 'expired' ? '上次登录已过期，可以保留原回执并开始新的登录。' : !appleError && '上次请求尚无确认结果，请查询后继续。'}</span>
          <Button type="button" variant="outline" disabled={Boolean(busy)} loading={busy === 'query-saved:'+accountRecoveryLabel(applePending)} loadingLabel="正在查询…" onClick={() => void onQuerySaved()}>查询原认证结果</Button>
          {appleResult?.state === 'expired' && <Button type="button" disabled={Boolean(busy)} onClick={() => void onRestartExpired()}>保留回执并重新登录</Button>}
        </div></Alert>}
        {!applePending && Boolean(appleError) && <Alert error={appleError} title={appleErrorTitle} tone={receiptError && appleResult?.receipt?.action === 'send_device_code' && appleResult.receipt.outcome === 'rejected' ? 'warning' : undefined} attention="focus">{accountErrorHint(appleError)}</Alert>}
        {progressStep && !applePending && <p role="status" className="request-progress">{appleLoadingLabel}</p>}
        <AnimatePresence initial={false}>{applePending ? null : appleStep === 'login' ?
          <AnimatedSection key="apple-login" className="stack" ref={appleStepPanel} onAnimationComplete={focusAppleStep}>
            <Field label="Apple ID"><Input required autoComplete="username" value={appleForm.appleId} disabled /></Field>
            <Field label="Apple 账户密码"><Input required type="password" autoComplete="current-password" value={appleForm.password} disabled={blocked} onChange={e => onFormChange({ password: e.target.value })} /></Field>
            <Field label="Apple 服务区域"><Select value={appleForm.region} disabled><option value="global">全球</option><option value="cn">中国大陆</option></Select></Field>
          </AnimatedSection> :
          <AnimatedSection key="apple-verification" className="stack" ref={appleStepPanel} onAnimationComplete={focusAppleStep}>
            {choosingTrust && <div className="stack"><strong>身份验证已通过</strong><p>选择“仅本次登录”可继续建立当前会话。选择“信任此登录环境”会让 Apple 记住 iCloudSpace 的登录环境，以后可能减少验证次数。</p></div>}
            {appleAction === 'exchange_token' && <p role="status">{appleResult?.receipt?.action === 'trust_browser' ? 'Apple 已接受信任请求。' : appleResult?.receipt?.action === 'decline_trust' ? '已选择仅本次登录。' : 'Apple 已接受登录凭据。'}点击“完成登录”建立并保存主号会话。</p>}
            {appleAction === 'validate_session' && <p>请验证已保存的会话。验证成功后会更新主号登录状态。</p>}
            {!appleAction && !progressStep && !appleError && <p role="status">{appleResult?.state === 'complete' && appleResult.session?.authenticated ? '此认证流程已完成，主号已登录。可以关闭窗口。' : '本次认证尚无可执行的下一步。请关闭窗口后核对主号状态。'}</p>}
            {appleAction === 'verify_security_key' && <Alert tone="warning">此账户要求使用硬件安全密钥，请前往 Apple 完成验证。</Alert>}
            {appleAction === 'load_challenge' && <p>请重新读取 Apple 为本次登录提供的验证方式。</p>}
            {appleNeedsCode && <>
              {!busy && deviceDispatchAccepted(appleResult) && appleAction === 'verify_device_code' && <p role="status">Apple 已受理发码请求，请查看受信任设备上的验证码。</p>}
              {!busy && appleResult?.receipt?.action === 'send_sms' && appleResult.receipt.outcome === 'accepted' && appleAction === 'verify_sms' && <p role="status">已请求短信验证码，请查看接收短信的手机。</p>}
              <div className="row-actions">
                {appleResult?.options?.trusted_device && appleResult.options.sms && <Select aria-label="验证方式" value={appleAction === 'verify_sms' ? 'sms' : 'device'} disabled={blocked} onChange={e => onFactorChange(e.target.value === 'sms' ? 'sms' : 'device')}><option value="device">受信任设备</option><option value="sms">短信验证码</option></Select>}
                {appleAction === 'verify_device_code' && <Button type="button" variant="outline" disabled={blocked} loading={busy === 'send_device_code'} loadingLabel="正在发送…" onClick={() => void onExplicitAction('send_device_code')}>重新发送设备验证码</Button>}
                {appleAction === 'verify_sms' && appleResult?.options && <><Select aria-label="电话号码" value={phone} disabled={blocked} onChange={e => onPhoneChange(e.target.value)}>{appleResult.options.phones.map(p => <option key={p.id} value={p.id}>{p.display}</option>)}</Select><Button type="button" variant="outline" disabled={blocked} loading={busy === 'send_sms'} loadingLabel="正在发送…" onClick={() => void onExplicitAction('send_sms')}>发送短信</Button></>}
              </div>
              {!busy && appleAction === 'verify_device_code' && appleResult?.receipt?.action !== 'send_device_code' && <p>在受信任设备上允许登录，随后输入显示的验证码。</p>}
              <Field label="6 位验证码"><Input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={appleForm.code} disabled={blocked} onChange={e => onFormChange({ code: e.target.value })} /></Field>
            </>}
          </AnimatedSection>}</AnimatePresence>
        {intent && <p className="text-muted">会话确认后继续您已选择的{intent === 'sync-aliases' ? '同步隐私邮箱目录' : '开启自动创建'}。</p>}
      </form>
    </Modal>
  )
}
