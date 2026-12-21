// Characterization fences for the open blind-review minors not covered
// by cycle13-alias-operations: rotate key/cancelled tri-state toasts,
// the remaining query-operation states, local/archived delete wording,
// and the export modal's action (success toast + close, stale-filter
// invalidation discarding a late download).
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAliasOperations } from './use-alias-operations'

vi.mock('../../lib/clipboard', () => ({ copyText: vi.fn(async () => {}) }))

const alias = (over: Record<string, unknown> = {}) => ({
  id: 'a1', source_id: 's1', address: 'x@icloud.com', kind: 'apple',
  lifecycle: 'confirmed', enabled: true, revision: '3',
  credential_profile: 'mailbox', ...over,
})
function setup(over: Record<string, unknown> = {}) {
  const toast = vi.fn(); const changed = vi.fn(); const clearSelection = vi.fn()
  const actions = {
    query: vi.fn(async () => 'confirmed'),
    rotate: vi.fn(async () => ({ state: 'committed' })),
    remove: vi.fn(async () => ({ operation: { state: 'confirmed' } })),
    export: vi.fn(async () => ({ count: '2', filename: 'creds.jsonl', blob: new Blob(['x']) })),
  }
  const control = {
    addresses: { move: vi.fn(async () => {}), patch: vi.fn(async () => {}) },
    credentialExports: { copy: vi.fn(async () => ({ count: 1, text: 'otp' })) },
  }
  const deps = {
    control, actions, scope: 's1', view: 'all', interactionScope: 'i1',
    filterKey: 'f1',
    filters: { source: '', group: '', query: '', withoutMail: false, archive: '' },
    total: 2, changed, clearSelection,
    toast, reportError: vi.fn(), ...over,
  }
  const hook = renderHook(
    (props: Record<string, unknown>) => useAliasOperations({ ...deps, ...props } as never),
    { initialProps: {} },
  )
  return { deps, actions, control, toast, changed, hook }
}
const flush = async () => { await act(async () => { await Promise.resolve() }) }

afterEach(() => { vi.restoreAllMocks() })

describe('rotate tri-state toasts', () => {
  it('committed key rotate keeps IMAP/OAuth wording', async () => {
    const { hook, toast } = setup()
    act(() => hook.result.current.openConfirmation('rotate', alias({ credential_profile: 'api_key_only' }) as never))
    expect(hook.result.current.rotationKind).toBe('key')
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('API Key 已轮换，独立 IMAP/OAuth 凭据保持原值。', 'success')
  })
  it('cancelled rotate is info, any other unconfirmed state queries original', async () => {
    const { hook, actions, toast } = setup()
    actions.rotate.mockResolvedValue({ state: 'cancelled' })
    act(() => hook.result.current.openConfirmation('rotate', alias() as never))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('原轮换请求已取消。', 'info')
    actions.rotate.mockResolvedValue({ state: 'failed' })
    act(() => hook.result.current.openConfirmation('rotate', alias() as never))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('轮换尚未确认，请查询原请求；不会重复提交。', 'info')
  })
})

describe('query operation tri-state toasts', () => {
  it('covers committed/cancelled/failed/present states', async () => {
    const { hook, actions, toast } = setup()
    const cases: Array<[string, string, string]> = [
      ['committed', '原请求已确认。', 'success'],
      ['cancelled', '原操作已取消。', 'info'],
      ['failed', '原操作未能完成，请核对邮箱状态。', 'info'],
      ['present', '邮箱仍在，请核对原操作。', 'info'],
    ]
    for (const [state, message, tone] of cases) {
      actions.query.mockResolvedValue(state)
      act(() => hook.result.current.queryOperation({ key: 'k1', sourceID: 's1' } as never))
      await flush()
      expect(toast).toHaveBeenLastCalledWith(message, tone)
    }
  })
})

describe('delete tri-state toasts', () => {
  it('local delete success wording and credential sheet cleared for same alias', async () => {
    const { hook, actions, toast } = setup()
    actions.remove.mockResolvedValue({} as never)
    const local = alias({ kind: 'manual' })
    act(() => hook.result.current.setCredentialAlias(local as never))
    act(() => hook.result.current.openConfirmation('delete', local as never))
    act(() => hook.result.current.setDeleteText('x@icloud.com'))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith(
      '本地邮箱已归档并撤销访问，历史内容保留，可在归档页单独清理。', 'success')
    expect(hook.result.current.credentialAlias).toBeNull()
  })
  it('archived apple delete uses local wording, not remote-confirmed', async () => {
    const { hook, toast } = setup()
    const archived = alias({ lifecycle: 'archived' })
    act(() => hook.result.current.openConfirmation('delete', archived as never))
    act(() => hook.result.current.setDeleteText('x@icloud.com'))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith(
      '本地邮箱已归档并撤销访问，历史内容保留，可在归档页单独清理。', 'success')
  })
})

function stubDownload() {
  const create = vi.fn(() => 'blob:export')
  URL.createObjectURL = create as never
  URL.revokeObjectURL = vi.fn() as never
  const clicks: Array<{ href: string; download: string }> = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
    function (this: HTMLAnchorElement) { clicks.push({ href: this.href, download: this.download }) })
  return { create, clicks }
}

describe('export modal action', () => {
  it('success downloads, closes the modal choice and toasts without confirming delivery', async () => {
    const { create, clicks } = stubDownload()
    const { hook, actions, toast } = setup()
    act(() => hook.result.current.setExportChoice({ kind: 'mailbox', ids: ['a1', 'a2'] }))
    act(() => hook.result.current.setExportFormat('csv'))
    act(() => hook.result.current.exportCredentials()); await flush()
    expect(actions.export).toHaveBeenCalledWith(
      'mailbox', 'csv', { archive: 'all' }, ['a1', 'a2'], expect.any(AbortSignal))
    expect(create).toHaveBeenCalledTimes(1)
    expect(clicks).toEqual([{ href: 'blob:export', download: 'creds.jsonl' }])
    expect(hook.result.current.exportChoice).toBeNull()
    expect(toast).toHaveBeenCalledWith(
      '已完整导出 2 个邮箱的 IMAP/OAuth凭证，未确认任何交付。', 'success')
  })
  it('api_key export toast wording', async () => {
    stubDownload()
    const { hook, toast } = setup()
    act(() => hook.result.current.setExportChoice({ kind: 'api_key' }))
    act(() => hook.result.current.exportCredentials()); await flush()
    expect(toast).toHaveBeenCalledWith(
      '已完整导出 2 个邮箱的 API凭证，未确认任何交付。', 'success')
  })
  it('filter change during export discards the late download silently', async () => {
    const { create, clicks } = stubDownload()
    let resolveExport!: (value: unknown) => void
    const { hook, actions, toast } = setup()
    actions.export.mockImplementation(
      () => new Promise(resolve => { resolveExport = resolve }) as never)
    act(() => hook.result.current.setExportChoice({ kind: 'api_key', ids: ['a1'] }))
    act(() => hook.result.current.exportCredentials())
    hook.rerender({ filterKey: 'f2' })
    expect(hook.result.current.exportChoice).toBeNull()
    await act(async () => {
      resolveExport({ count: '1', filename: 'late.jsonl', blob: new Blob(['x']) })
      await Promise.resolve()
    })
    expect(create).not.toHaveBeenCalled()
    expect(clicks).toEqual([])
    expect(toast).not.toHaveBeenCalled()
  })
  it('copy with zero complete credentials toasts info, partial copy reports skipped', async () => {
    const { hook, control, toast } = setup()
    control.credentialExports.copy.mockResolvedValue({ count: 0, text: '' })
    act(() => hook.result.current.copyAliases('otp')); await flush()
    expect(toast).toHaveBeenCalledWith(
      '没有可复制的完整凭据；已跳过权限受限、归档和等待目录确认的邮箱。', 'info')
    control.credentialExports.copy.mockResolvedValue({ count: 1, text: 'otp' })
    act(() => hook.result.current.copyAliases('imap')); await flush()
    expect(toast).toHaveBeenCalledWith(
      '已复制当前筛选下 1 个邮箱的IMAP/OAuth格式，已跳过 1 个无完整凭据的邮箱。', 'success')
  })
})
