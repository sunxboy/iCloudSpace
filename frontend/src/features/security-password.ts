import { useState, type FormEvent, type MutableRefObject } from 'react'
import type { useControl } from '../lib/control'

/** Admin password change: local validation, submit under the shared
 * action lock, passwords never retained after a response or error,
 * success leaves the session (all admin sessions are revoked). */
export function usePasswordChange(deps: {
  sessionModel: ReturnType<typeof useControl>['sessionModel']
  actionLock: MutableRefObject<boolean>
  leaveSession: (notice: string) => void
}) {
  const { sessionModel, actionLock, leaveSession } = deps
  const [passwords, setPasswords] = useState({ current: '', next: '', confirmation: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<any>(null)
  const byteLength = new TextEncoder().encode(passwords.next).length

  async function changePassword(event: FormEvent) {
    event.preventDefault()
    if (actionLock.current) return
    setError(null)
    if (!passwords.current) { setError(new Error('请填写当前密码。')); return }
    if (byteLength < 12 || byteLength > 72) {
      setError(new Error('新密码长度需要在 12 到 72 字节之间。')); return
    }
    if (passwords.next !== passwords.confirmation) {
      setError(new Error('两次填写的新密码不一致。')); return
    }
    actionLock.current = true
    setBusy(true)
    try {
      await sessionModel.changePassword({
        current_password: passwords.current,
        new_password: passwords.next,
        confirmation: passwords.confirmation,
      })
      setPasswords({ current: '', next: '', confirmation: '' })
      leaveSession('password_changed')
    } catch (failure) {
      // Never retain submitted passwords after a response or transport error.
      setPasswords({ current: '', next: '', confirmation: '' })
      setError(failure)
    } finally {
      actionLock.current = false
      setBusy(false)
    }
  }

  return { passwords, setPasswords, busy, error, byteLength, changePassword }
}
