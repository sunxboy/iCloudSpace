// Characterization fences for SecurityPage (Cycle 21 split into
// password / rotation hooks + panels). Pins: password validation and
// session leave, two-step rotation scope confirmation, scope-change
// abort, and pending-original query-only (never resubmit rotation).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ToastProvider } from '../components/ui'
import { SecurityPage } from './security'

const scope = { digest: 'a'.repeat(64), address_count: '3', eligible_count: '2' }

const hoisted = vi.hoisted(() => {
  const fake = {
    basePath: '/admin/api/control/v1',
    sessionModel: { changePassword: vi.fn(async () => ({})) },
    credentials: {
      scope: vi.fn(async () => ({ result: { digest: 'a'.repeat(64), address_count: '3', eligible_count: '2' } })),
      rotateAll: vi.fn(async (body: { operation_key: string }) => ({
        result: {
          operation_key: body.operation_key, kind: 'all', state: 'committed',
          scope_digest: 'a'.repeat(64), items: [{}, {}],
        },
      })),
      queryRotation: vi.fn(async () => ({
        result: {
          operation_key: 'rotation_pending1', kind: 'all', state: 'prepared',
          scope_digest: 'a'.repeat(64), items: [],
        },
      })),
    },
    auth: {
      session: { username: 'admin' }, checking: false,
      clearSession: vi.fn(), logout: vi.fn(async () => {}),
    },
  }
  return { fake }
})

vi.mock('../lib/control', () => ({ useControl: () => hoisted.fake }))
vi.mock('../lib/auth', () => ({ useAuth: () => hoisted.fake.auth }))

const fake = hoisted.fake

function renderPage() {
  return render(<MemoryRouter><ToastProvider><SecurityPage /></ToastProvider></MemoryRouter>)
}

function fillPassword(current: string, next: string, confirmation: string) {
  fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: current } })
  fireEvent.change(screen.getByLabelText(/^新密码/), { target: { value: next } })
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: confirmation } })
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  fake.sessionModel.changePassword.mockResolvedValue({})
  fake.credentials.scope.mockResolvedValue({ result: scope })
})
afterEach(cleanup)

describe('SecurityPage password characterization', () => {
  it('rejects a short new password locally without calling the API', async () => {
    renderPage()
    fillPassword('old-password', 'short', 'short')
    fireEvent.click(screen.getByRole('button', { name: /更新密码/ }))
    expect(await screen.findByText(/新密码长度需要在 12 到 72 字节之间/)).toBeTruthy()
    expect(fake.sessionModel.changePassword).not.toHaveBeenCalled()
  })

  it('rejects a mismatched confirmation locally', async () => {
    renderPage()
    fillPassword('old-password', 'new-password-1', 'new-password-2')
    fireEvent.click(screen.getByRole('button', { name: /更新密码/ }))
    expect(await screen.findByText(/两次填写的新密码不一致/)).toBeTruthy()
    expect(fake.sessionModel.changePassword).not.toHaveBeenCalled()
  })

  it('changes the password and leaves the session', async () => {
    renderPage()
    fillPassword('old-password', 'new-password-1', 'new-password-1')
    fireEvent.click(screen.getByRole('button', { name: /更新密码/ }))
    await waitFor(() => expect(fake.sessionModel.changePassword).toHaveBeenCalledWith(
      expect.objectContaining({ confirmation: 'new-password-1' })))
    await waitFor(() => expect(fake.auth.clearSession).toHaveBeenCalledWith('password_changed'))
  })
})

describe('SecurityPage rotation characterization', () => {
  async function openRotationToStep2() {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: '轮换全部凭据' }))
    fireEvent.change(await screen.findByLabelText('当前管理员密码'), { target: { value: 'admin-pw' } })
    fireEvent.click(screen.getByRole('button', { name: '继续确认' }))
    expect(await screen.findByText(/其中 2 个未删除邮箱参与轮换/)).toBeTruthy()
  }

  it('requires the exact ROTATE_ALL confirmation before dispatch', async () => {
    await openRotationToStep2()
    const submit = screen.getByRole('button', { name: '永久轮换全部' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/输入 ROTATE_ALL 2 确认/), { target: { value: 'ROTATE_ALL 2' } })
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await waitFor(() => expect(fake.credentials.rotateAll).toHaveBeenCalledTimes(1))
    expect(fake.credentials.rotateAll.mock.calls[0][0]).toEqual(expect.objectContaining({
      expected_scope_digest: scope.digest, confirmation: 'rotate-all-address-credentials',
    }))
    // The persisted original reference is cleared after a committed result.
    await waitFor(() => expect(window.localStorage.length).toBe(0))
  })

  it('aborts without dispatch when the scope changed between steps', async () => {
    await openRotationToStep2()
    fake.credentials.scope.mockResolvedValue({
      result: { ...scope, digest: 'b'.repeat(64), eligible_count: '1' },
    })
    fireEvent.change(screen.getByLabelText(/输入 ROTATE_ALL 2 确认/), { target: { value: 'ROTATE_ALL 2' } })
    fireEvent.click(screen.getByRole('button', { name: '永久轮换全部' }))
    expect(await screen.findByText(/地址范围已经变化，旧确认已失效/)).toBeTruthy()
    expect(fake.credentials.rotateAll).not.toHaveBeenCalled()
  })

  it('pending original blocks new rotation and is query-only', async () => {
    const prefix = 'icloudspace:control:rotation-all:v1:'
      + encodeURIComponent(window.location.origin) + ':'
      + encodeURIComponent(fake.basePath) + ':'
    window.localStorage.setItem(prefix + 'rotation_pending1', JSON.stringify({
      version: 1, operation_key: 'rotation_pending1', scope,
    }))
    renderPage()
    expect(await screen.findByText(/有 1 笔待核对的原操作/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '轮换全部凭据' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '查询原操作' }))
    await waitFor(() => expect(fake.credentials.queryRotation).toHaveBeenCalledWith('rotation_pending1'))
    expect(await screen.findByText(/原操作尚未完成或取消，仍需核对/)).toBeTruthy()
    expect(fake.credentials.rotateAll).not.toHaveBeenCalled()
    // Reference retained for further query, never cleared on prepared.
    expect(window.localStorage.getItem(prefix + 'rotation_pending1')).not.toBeNull()
  })
})
