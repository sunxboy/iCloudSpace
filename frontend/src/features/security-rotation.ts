import { useEffect, useState, type FormEvent, type MutableRefObject } from 'react'
import type { useControl } from '../lib/control'
import { FULL_ROTATION_CONFIRMATION } from '../control/credential-contracts'
import type { CredentialRotation, CredentialScope } from '../control/credential-contracts'
import { ControlError, HttpError, RequestConfigurationError } from '../transport'
import { previousControlBase } from '../control/entry-handoff'
import { inspectPendingRotations, persistPendingRotation, forgetPendingRotation } from '../control/rotation-recovery'
import type { PendingRotation, RotationRecovery } from '../control/rotation-recovery'

function rotationStoragePrefix(origin: string, basePath: string): string {
  return 'icloudspace:control:rotation-all:v1:' + encodeURIComponent(origin) + ':' + encodeURIComponent(basePath) + ':'
}
function readPendingRotations(prefix: string, previousPrefix?: string): RotationRecovery {
  try {
    return inspectPendingRotations(window.localStorage, prefix, previousPrefix)
  } catch {
    return { prefix, pending: [], error: new Error('无法读取或校验已保存的原操作引用。请先核对本入口的操作记录，本页不会发起新的全量轮换。') }
  }
}
function sameScope(left: CredentialScope, right: CredentialScope): boolean {
  return left.digest === right.digest && left.address_count === right.address_count && left.eligible_count === right.eligible_count
}
function matchRotation(result: CredentialRotation, original: PendingRotation): void {
  if (result.operation_key !== original.operation_key || result.kind !== 'all' || result.scope_digest !== original.scope.digest ||
    result.state === 'committed' && BigInt(result.items.length) !== BigInt(original.scope.eligible_count)) throw new Error('原操作回执与已确认范围不一致，请保留原引用并继续核对。')
}

interface RotationDialog {
  open: boolean
  step: number
  password: string
  confirmation: string
  error: any
  busy: boolean
  queryKey: string | null
  scope: CredentialScope | null
}
interface RecoveryNotice {
  recovery: RotationRecovery
  error: unknown
  notice: string
  tone: 'info' | 'success' | 'warning'
}
interface RotationEnv {
  credentials: ReturnType<typeof useControl>['credentials']
  actionLock: MutableRefObject<boolean>
  toast: (message: string, tone?: 'success' | 'error' | 'info') => void
  storagePrefix: string
  previousPrefix: string | undefined
  pending: PendingRotation[]
  patchDialog: (patch: Partial<RotationDialog>) => void
  patchNotice: (patch: Partial<RecoveryNotice>) => void
  removePending: (original: PendingRotation) => boolean
  refreshRecovery: () => void
}

/** Query the saved original rotation only; a prepared result keeps
 * the reference, committed/cancelled settles it. Never resubmits. */
async function queryOriginalRotation(env: RotationEnv, original: PendingRotation) {
  if (env.actionLock.current || !env.pending.includes(original)) return
  env.actionLock.current = true
  env.patchDialog({ busy: true, queryKey: original.operation_key })
  env.patchNotice({ error: null, notice: '' })
  try {
    const result = (await env.credentials.queryRotation(original.operation_key)).result
    matchRotation(result, original)
    if (result.state === 'prepared') {
      env.patchNotice({ tone: 'warning', notice: '原操作尚未完成或取消，仍需核对。请保留原引用，勿再次发起轮换。' })
      return
    }
    if (env.removePending(original)) {
      env.patchNotice({
        tone: result.state === 'committed' ? 'success' : 'info',
        notice: result.state === 'committed' ? `已确认原操作完成，轮换了 ${result.items.length} 个符合条件的地址。当前新登录会话不受这次只读查询影响。` : '已确认原操作已取消，未按该操作继续轮换。再次操作需要读取并确认新的范围。',
      })
    }
  } catch (error) {
    env.patchNotice({
      error: error instanceof HttpError && error.status === 404
        ? new Error('原操作暂时不可见，引用已保留。请稍后再次查询，勿重复提交轮换。')
        : error instanceof ControlError || error instanceof Error ? error : new Error('无法核对原操作，引用已保留。'),
    })
  } finally {
    env.actionLock.current = false
    env.patchDialog({ busy: false, queryKey: null })
  }
}

/** Two-step rotate-all: step 1 reads the scope, step 2 re-reads and
 * aborts on any scope change. The original reference is persisted
 * before dispatch; an uncertain outcome keeps it query-only. */
async function rotateAll(env: RotationEnv, dialog: RotationDialog, expectedConfirmation: string, event: FormEvent) {
  event.preventDefault()
  if (env.actionLock.current) return
  env.patchDialog({ error: null })
  const currentRecovery = readPendingRotations(env.storagePrefix, env.previousPrefix)
  env.patchNotice({ recovery: currentRecovery })
  if (currentRecovery.error || currentRecovery.pending.length > 0) {
    env.patchDialog({ error: new Error('请先核对已保存的原操作。本页不会再次提交或取消结果不确定的轮换。') }); return
  }
  if (!dialog.password) { env.patchDialog({ error: new Error('请输入当前管理员密码。') }); return }
  if (dialog.step !== 1 && (!dialog.scope || dialog.confirmation !== expectedConfirmation || dialog.scope.eligible_count === '0')) {
    env.patchDialog({ error: new Error('请按当前可轮换数量填写完整确认内容。') }); return
  }
  env.actionLock.current = true
  env.patchDialog({ busy: true })
  let original: PendingRotation | undefined
  let dispatched = false
  try {
    const scope = (await env.credentials.scope()).result
    if (dialog.step === 1) {
      env.patchDialog({ scope, step: 2, confirmation: '' })
      return
    }
    if (!dialog.scope || !sameScope(scope, dialog.scope)) {
      env.patchDialog({
        scope: null, step: 1, password: '', confirmation: '',
        error: new Error('地址范围已经变化，旧确认已失效。请重新读取范围并确认。'),
      })
      return
    }
    if (typeof globalThis.crypto?.randomUUID !== 'function') throw new Error('当前环境无法生成安全操作引用，未发起轮换。')
    original = { version: 1, operation_key: 'rotation_' + globalThis.crypto.randomUUID(), scope: { ...scope } }
    try { persistPendingRotation(window.localStorage, env.storagePrefix, original) } catch { throw new Error('无法保存原操作引用，尚未发起轮换。请允许本入口使用本地存储后重试。') }
    env.refreshRecovery()
    dispatched = true
    const write = env.credentials.rotateAll({
      operation_key: original.operation_key, expected_scope_digest: scope.digest,
      confirmation: FULL_ROTATION_CONFIRMATION, current_password: dialog.password,
    })
    env.patchDialog({ password: '', confirmation: '' })
    const result = (await write).result
    matchRotation(result, original)
    env.removePending(original)
    env.patchDialog({ open: false, scope: null })
    env.toast(`已轮换 ${result.items.length} 个符合条件的地址凭据。请重新登录后按需获取新凭据。`, 'success')
  } catch (error) {
    env.patchDialog({ password: '', confirmation: '' })
    if (!dispatched || error instanceof RequestConfigurationError && error.outcome === 'not_sent') {
      if (original) env.removePending(original)
      env.patchDialog({
        step: 1, scope: null,
        error: error instanceof ControlError || error instanceof Error ? error : new Error('未发起轮换，请重新确认。'),
      })
      return
    }
    // The original reference was persisted before dispatch. Root invalidates
    // the uncertain session; a later login can only query this same key.
    env.patchDialog({ open: false, scope: null })
    env.patchNotice({
      tone: 'warning', notice: '轮换结果尚未确认，原操作引用已保存。重新登录后请查询原操作，勿再次提交。',
      error: error instanceof ControlError ? error : new Error('轮换回执未能确认，原操作引用已保留。'),
    })
  } finally {
    env.actionLock.current = false
    env.patchDialog({ busy: false })
  }
}

/** Credential-rotation state: dialog, saved-original recovery
 * (localStorage, cross-tab refresh), and the query/rotate commands.
 * State alone does not prevent two clicks before React commits a
 * render, so commands share the page action lock. */
export function useCredentialRotation(deps: {
  credentials: ReturnType<typeof useControl>['credentials']
  basePath: string
  actionLock: MutableRefObject<boolean>
  toast: (message: string, tone?: 'success' | 'error' | 'info') => void
}) {
  const { credentials, basePath, actionLock, toast } = deps
  const storagePrefix = rotationStoragePrefix(window.location.origin, basePath)
  const previousBase = previousControlBase(basePath)
  const previousPrefix = previousBase ? rotationStoragePrefix(window.location.origin, previousBase) : undefined
  const [dialog, setDialog] = useState<RotationDialog>({
    open: false, step: 1, password: '', confirmation: '',
    error: null, busy: false, queryKey: null, scope: null,
  })
  const [notice, setNotice] = useState<RecoveryNotice>(() => ({
    recovery: readPendingRotations(storagePrefix, previousPrefix),
    error: null, notice: '', tone: 'info',
  }))
  const patchDialog = (patch: Partial<RotationDialog>) => setDialog(previous => ({ ...previous, ...patch }))
  const patchNotice = (patch: Partial<RecoveryNotice>) => setNotice(previous => ({ ...previous, ...patch }))
  const recoveryReady = notice.recovery.prefix === storagePrefix
  const pending = recoveryReady ? notice.recovery.pending : []
  const blocked = !recoveryReady || notice.recovery.error !== null || pending.length > 0
  const expectedConfirmation = dialog.scope ? 'ROTATE_ALL ' + dialog.scope.eligible_count : ''

  useEffect(() => {
    patchNotice({ recovery: readPendingRotations(storagePrefix, previousPrefix), error: null, notice: '' })
    patchDialog({ open: false, scope: null, password: '', confirmation: '', step: 1 })
    const refresh = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(storagePrefix) || previousPrefix && event.key.startsWith(previousPrefix)) {
        patchNotice({ recovery: readPendingRotations(storagePrefix, previousPrefix) })
      }
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [storagePrefix])

  function toggleRotation(open: boolean) {
    if (dialog.busy) return
    setDialog({ open, step: 1, password: '', confirmation: '', error: null, busy: dialog.busy, queryKey: dialog.queryKey, scope: null })
  }
  function removePending(original: PendingRotation): boolean {
    try {
      forgetPendingRotation(window.localStorage, storagePrefix, original)
      patchNotice({ recovery: readPendingRotations(storagePrefix, previousPrefix) })
      return true
    } catch {
      patchNotice({ error: new Error('原操作已经核对，但本地引用暂时无法清除。请保留引用，勿再次发起轮换。') })
      return false
    }
  }
  const env: RotationEnv = {
    credentials, actionLock, toast, storagePrefix, previousPrefix, pending,
    patchDialog, patchNotice, removePending,
    refreshRecovery: () => patchNotice({ recovery: readPendingRotations(storagePrefix, previousPrefix) }),
  }
  return {
    dialog, patchDialog, notice, pending, blocked, expectedConfirmation,
    toggleRotation,
    queryOriginal: (original: PendingRotation) => queryOriginalRotation(env, original),
    rotateAll: (event: FormEvent) => rotateAll(env, dialog, expectedConfirmation, event),
  }
}
