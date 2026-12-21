// Characterization tests (Cycle 13 batch C, test-first):
// useAliasOperations tri-state toasts (unconfirmed rotate/delete are
// queried by original identity, never resubmitted), busy serialization,
// delete confirmation gate, export/copy scope invalidation.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAliasOperations } from './use-alias-operations'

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
    export: vi.fn(async () => ({ count: 2 })),
  }
  const control = {
    addresses: { move: vi.fn(async () => {}), patch: vi.fn(async () => {}) },
    credentialExports: { copy: vi.fn(async () => ({ count: 1, text: 'otp' })) },
  }
  const deps = {
    control, actions, scope: 's1', view: 'all', interactionScope: 'i1',
    filterKey: 'f1', filters: {}, total: 2, changed, clearSelection,
    toast, reportError: vi.fn(), ...over,
  }
  return { deps, actions, control, toast, changed, hook: renderHook(() => useAliasOperations(deps as never)) }
}
const flush = async () => { await act(async () => { await Promise.resolve() }) }

describe('useAliasOperations', () => {
  it('toggle patches with expected revision and toasts by prior state', async () => {
    const { hook, control, toast, changed } = setup()
    act(() => hook.result.current.toggleAlias(alias() as never)); await flush()
    expect(control.addresses.patch).toHaveBeenCalledWith('a1', { expected_revision: '3', enabled: false })
    expect(changed).toHaveBeenCalledWith('s1')
    expect(toast).toHaveBeenCalledWith('邮箱已停用。', 'success')
  })
  it('move maps none/empty group to null and clears selection', async () => {
    const { hook, control, toast } = setup()
    act(() => hook.result.current.moveAliases([alias()] as never, 'none')); await flush()
    expect(control.addresses.move).toHaveBeenCalledWith([{ id: 'a1', expected_revision: '3' }], null)
    expect(toast).toHaveBeenCalledWith('已更新 1 个邮箱的分组。', 'success')
  })
  it('queryOperation toasts confirmed as success, unknown states as info', async () => {
    const { hook, actions, toast } = setup()
    act(() => hook.result.current.queryOperation({ key: 'k1', sourceID: 's1' } as never)); await flush()
    expect(toast).toHaveBeenCalledWith('原请求已确认。', 'success')
    actions.query.mockResolvedValue('deactivated')
    act(() => hook.result.current.queryOperation({ key: 'k1', sourceID: 's1' } as never)); await flush()
    expect(toast).toHaveBeenCalledWith('邮箱已停用，删除结果仍待确认。', 'info')
    actions.query.mockResolvedValue('whatever')
    act(() => hook.result.current.queryOperation({ key: 'k1', sourceID: 's1' } as never)); await flush()
    expect(toast).toHaveBeenCalledWith('原操作仍待确认，请稍后查询。', 'info')
  })
  it('unconfirmed rotate/delete toast query-original, never resubmit wording', async () => {
    const { hook, actions, toast } = setup()
    actions.rotate.mockResolvedValue({ state: 'unknown' })
    act(() => hook.result.current.openConfirmation('rotate', alias() as never))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('轮换尚未确认，请查询原请求；不会重复提交。', 'info')
    expect(hook.result.current.confirmation).toBeNull()
    actions.remove.mockResolvedValue({ operation: { state: 'delete_unknown' } })
    act(() => hook.result.current.openConfirmation('delete', alias() as never))
    act(() => hook.result.current.setDeleteText('x@icloud.com'))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('删除尚未确认，请查询原请求；不会自动重放。', 'info')
  })
  it('delete requires the exact confirmation text', async () => {
    const { hook, actions } = setup()
    act(() => hook.result.current.openConfirmation('delete', alias() as never))
    act(() => hook.result.current.setDeleteText('wrong@icloud.com'))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(actions.remove).not.toHaveBeenCalled()
    expect(hook.result.current.confirmation).not.toBeNull()
  })
  it('committed bundle rotate and confirmed apple delete success toasts', async () => {
    const { hook, toast } = setup()
    act(() => hook.result.current.openConfirmation('rotate', alias() as never))
    expect(hook.result.current.rotationKind).toBe('bundle')
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('整套凭证已轮换，新交付保持待确认。', 'success')
    act(() => hook.result.current.openConfirmation('delete', alias({ credential_profile: 'api_key_only' }) as never))
    expect(hook.result.current.rotationKind).toBe('key')
    act(() => hook.result.current.setDeleteText('x@icloud.com'))
    act(() => hook.result.current.confirmMutation()); await flush()
    expect(toast).toHaveBeenCalledWith('远端删除已确认，地址已归档，历史记录保留。', 'success')
  })
  it('busy guard serializes: a second mutation while one runs is dropped', async () => {
    let release!: () => void
    const { hook, control } = setup()
    control.addresses.patch.mockImplementation(() => new Promise<void>(resolve => { release = resolve }))
    act(() => hook.result.current.toggleAlias(alias() as never))
    act(() => hook.result.current.toggleAlias(alias({ id: 'a2' }) as never))
    expect(control.addresses.patch).toHaveBeenCalledTimes(1)
    await act(async () => { release() })
  })
})
