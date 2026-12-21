import { useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { useControl } from '../lib/control'
import { AnimatePresence, AnimatedSection } from '../lib/motion'
import { Alert, Button, Field, Input, Modal, PageHeader, Panel, useToast } from '../components/ui'
import { ControlError } from '../transport'
import { usePasswordChange } from './security-password'
import { useCredentialRotation } from './security-rotation'

type PasswordChange = ReturnType<typeof usePasswordChange>
type CredentialRotation = ReturnType<typeof useCredentialRotation>

function PasswordPanel({ password, rotationBusy, username }: {
  password: PasswordChange; rotationBusy: boolean; username: string | undefined
}) {
  const { passwords, setPasswords, busy, error, byteLength } = password
  return <Panel title="管理员密码" description="修改成功后，当前管理员的全部后台会话会失效。">
    <form className="stack" onSubmit={password.changePassword}>
      <div className="notice"><ShieldCheck size={17} /><span>当前登录：{username || '管理员'}</span></div>
      {error && <Alert error={error} attention="focus">{error instanceof ControlError && error.code === 'CURRENT_PASSWORD_INVALID' ? '当前管理员密码不正确。你仍保持登录，可以更正后重新提交。' : undefined}</Alert>}
      <Field label="当前密码"><Input type="password" autoComplete="current-password" required value={passwords.current} disabled={busy || rotationBusy} onChange={e => setPasswords({ ...passwords, current: e.target.value })} /></Field>
      <Field label="新密码" description={`12–72 字节，当前 ${byteLength} 字节。中文等字符可能占多个字节。`}><Input type="password" autoComplete="new-password" required value={passwords.next} disabled={busy || rotationBusy} onChange={e => setPasswords({ ...passwords, next: e.target.value })} /></Field>
      <Field label="确认新密码"><Input type="password" autoComplete="new-password" required value={passwords.confirmation} disabled={busy || rotationBusy} onChange={e => setPasswords({ ...passwords, confirmation: e.target.value })} /></Field>
      <div><Button type="submit" disabled={busy || rotationBusy} loading={busy} loadingLabel="正在更新…"><LockKeyhole size={15} />更新密码</Button></div>
    </form>
  </Panel>
}

function PendingRotations({ rotation, passwordBusy, auth }: {
  rotation: CredentialRotation; passwordBusy: boolean
  auth: { checking: boolean; session: unknown }
}) {
  const { pending, dialog, notice } = rotation
  if (!(pending.length > 0 && !(dialog.open && dialog.busy && !dialog.queryKey))) return null
  return <Alert tone="warning"><div className="stack">
    <span>本入口有 {pending.length} 笔待核对的原操作。确认结果前无法再发起全量轮换。</span>
    {pending.map(original => <div key={original.storage_key || original.operation_key}><details className="operation-details"><summary>查看原操作编号</summary><code>{original.operation_key}</code></details>
      <div><Button type="button" variant="outline" disabled={passwordBusy || dialog.busy || auth.checking || !auth.session} loading={dialog.busy && dialog.queryKey === original.operation_key} loadingLabel="正在查询…" onClick={() => void rotation.queryOriginal(original)}>查询原操作</Button></div></div>)}
  </div></Alert>
}

function RotationPanel({ rotation, passwordBusy, auth }: {
  rotation: CredentialRotation; passwordBusy: boolean
  auth: { checking: boolean; session: unknown }
}) {
  const { dialog, notice, blocked } = rotation
  return <Panel title="轮换全部邮箱凭据" description="在需要整体更换邮箱访问凭据时执行。">
    <div className="stack">
      <div className="notice"><KeyRound size={17} /><span>轮换全部未删除邮箱，包括停用、等待确认、归档和删除结果待确认的邮箱。</span></div>
      <p className="text-muted">本次范围内的旧 API Key、取码链接、IMAP 密码和 OAuth 凭据会失效；符合条件且仅有最新快照权限的地址会补齐完整邮箱凭据。邮件归档、消费记录与已读状态会保留。</p>
      <p className="text-muted">执行后需要重新登录。新凭据不会自动加载或保存，请在可信环境中按需获取。</p>
      {notice.recovery.error && <Alert error={notice.recovery.error} />}
      {notice.error != null && <Alert error={notice.error} attention="focus" />}
      {notice.notice && <Alert tone={notice.tone}>{notice.notice}</Alert>}
      <PendingRotations rotation={rotation} passwordBusy={passwordBusy} auth={auth} />
      <div><Button variant="destructive" disabled={passwordBusy || dialog.busy || blocked} onClick={() => rotation.toggleRotation(true)}>轮换全部凭据</Button></div>
    </div>
  </Panel>
}

function RotationModal({ rotation }: { rotation: CredentialRotation }) {
  const { dialog, patchDialog, blocked, expectedConfirmation } = rotation
  const scope = dialog.scope
  const rotationStepPanel = useRef<HTMLDivElement>(null)
  return <Modal open={dialog.open} onOpenChange={rotation.toggleRotation} title={dialog.step === 1 ? '验证身份' : '最终确认轮换'} description={dialog.step === 1 ? '输入当前管理员密码，继续读取并确认影响范围。' : '该操作不可撤销，已确认范围内的旧邮箱访问凭据会立即失效。'}>
    <form className="stack" onSubmit={rotation.rotateAll}>
      {dialog.error && <Alert error={dialog.error} attention="focus" />}
      <AnimatePresence initial={false} mode="wait"><AnimatedSection key={dialog.step} className="stack" ref={rotationStepPanel} onAnimationComplete={() => { if (rotationStepPanel.current && !rotationStepPanel.current.inert) rotationStepPanel.current.querySelector<HTMLInputElement>('input')?.focus() }}>{dialog.step === 1 ? <Field label="当前管理员密码"><Input type="password" autoComplete="current-password" value={dialog.password} onChange={e => patchDialog({ password: e.target.value })} disabled={dialog.busy} required /></Field>
        : <>
          <Alert tone="warning">全部后台会话将被撤销。若请求结果不确定，重新登录后只能查询已保存的原操作，不能重复轮换。</Alert>
          {scope && <>
            <p className="text-muted">当前范围共有 {scope.address_count} 个地址记录，其中 {scope.eligible_count} 个未删除邮箱参与轮换。只更换凭据，不启用邮箱、不改变归档状态，也不重发待确认的删除请求。</p>
            <details className="operation-details"><summary>查看核对摘要</summary><code>{scope.digest}</code></details>
            {scope.eligible_count === '0' && <Alert tone="warning">当前没有符合条件的地址，无需发起轮换。</Alert>}
          </>}
          <Field label={`输入 ${expectedConfirmation || '确认内容'} 确认`}><Input value={dialog.confirmation} onChange={e => patchDialog({ confirmation: e.target.value })} autoComplete="off" spellCheck={false} disabled={dialog.busy} required /></Field>
        </>}</AnimatedSection></AnimatePresence>
      <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
        <Button type="button" variant="outline" disabled={dialog.busy} onClick={() => rotation.toggleRotation(false)}>取消</Button>
        <Button type="submit" variant={dialog.step === 1 ? 'default' : 'destructive'} disabled={dialog.busy || blocked || (dialog.step === 1 ? !dialog.password : !scope || scope.eligible_count === '0' || dialog.confirmation !== expectedConfirmation)} loading={dialog.busy} loadingLabel="正在处理…">{dialog.step === 1 ? '继续确认' : '永久轮换全部'}</Button>
      </div>
    </form>
  </Modal>
}

export function SecurityPage() {
  const auth = useAuth()
  const { sessionModel, credentials, basePath } = useControl()
  const navigate = useNavigate()
  const toast = useToast()
  // State alone does not prevent two clicks before React commits a render.
  const actionLock = useRef(false)
  const password = usePasswordChange({
    sessionModel, actionLock,
    leaveSession: notice => {
      auth.clearSession(notice)
      navigate(`/login?notice=${encodeURIComponent(notice)}`, { replace: true })
    },
  })
  const rotation = useCredentialRotation({ credentials, basePath, actionLock, toast })
  return <div className="stack">
    <PageHeader eyebrow="SETTINGS" title="安全设置" description="管理后台登录密码和邮箱访问凭据。" />
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <PasswordPanel password={password} rotationBusy={rotation.dialog.busy} username={auth.session?.username} />
      <RotationPanel rotation={rotation} passwordBusy={password.busy} auth={auth} />
    </div>
    <RotationModal rotation={rotation} />
  </div>
}
