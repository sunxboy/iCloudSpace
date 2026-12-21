// Characterization tests for AccountDetailPage (render level).
// Lock current behaviour before Cycle 3 splits the component.
// Mocks: ../lib/control (context is not exported, so module-mock it),
// ./aliases AliasList and ./local-cleanup LocalCleanupDialog (both pull
// in their own control usage). Everything else renders for real:
// model.ts, recovery.ts, useResource, AccountRecoveryStore (real
// localStorage), UI primitives, Modal.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { ToastProvider } from '../components/ui'
import { AccountDetailPage } from './accounts'
import type { Account } from '../control/contracts'
import type { CreationPolicy } from '../control/creation-contracts'
import type { ProviderSessionStatus } from '../control/provider-session-contracts'
import { ControlError } from '../transport/errors'
import { AccountRecoveryStore } from '../control/account-recovery'
import { safeBrowserStorage } from '../control/client-state-handoff'

const hoisted = vi.hoisted(() => {
  const result = (value: unknown) => ({ result: value })
  const fn = (value?: unknown) => vi.fn(async () => result(value))
  const fake = {
    basePath: '/admin/api/control/v1',
    accounts: { get: fn(), patch: fn({ source: null, source_changed: false, credentials_changed: false, previous_source_generation: '1' }), reveal: fn({ source: null, credentials: { imap_password: 'secret-1' } }) },
    synchronization: { get: fn({ source_id: '1', automatic_after: null, last_terminal_at: null, progress: null }), wake: fn({ source_id: '1', disposition: 'queued', round_id: null, follow_up: false }) },
    addresses: { list: fn({ items: [], total: 3, page: 1, page_size: 1 }), create: fn({ id: 'a-1' }), random: fn([{ id: 'a-1' }]) },
    providerSessions: { status: fn({ source_id: '1', principal_revision: '1', revision: '1', authenticated: true, saved_at: null, last_validated_at: null, expires_at: null }), login: fn(), action: fn(), clear: fn(), query: fn() },
    creation: { get: fn(null), set: fn(null), enable: fn(null), disable: fn(null), attempt: fn(null), resolve: fn(null) },
    hme: { reconcile: fn({ imported: 0, existing: 0, archived: 0, rediscovered: 0, active: 0, inactive: 0, skipped_forward: 0, conflicts: 0, pending: 0 }), create: fn(null), queryCreate: fn(null) },
    credentials: { pending: fn({ items: [], next_after_id: null }), revealPending: fn(null), revealPendingBundle: fn(null), completePending: fn(null), acknowledge: fn({ result: null }), delivery: fn(null) },
  }
  return { fake }
})

vi.mock('../lib/control', () => ({
  useControl: () => hoisted.fake,
  useControlSession: () => ({ phase: 'authenticated', operator: { id: '7' } }),
}))
vi.mock('./aliases', () => ({ AliasList: () => <div data-testid="alias-list">aliases</div> }))
vi.mock('./local-cleanup', () => ({ LocalCleanupDialog: () => <div data-testid="local-cleanup-dialog">cleanup</div> }))

const fake = hoisted.fake as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: '1',
    kind: 'apple_direct',
    display_name: 'Test 主号',
    address_namespace: 'user@icloud.com',
    endpoint: { host: 'imap.mail.me.com', port: 993, username: 'user@icloud.com' },
    address_suffix: 'icloud.com',
    enabled: true,
    address_count: '3',
    revision: '1',
    source_generation: '1',
    credential_generation: '1',
    last_sync_state: 'mail_succeeded',
    last_sync_error: '',
    last_synced_at: '2026-12-06T00:00:00Z',
    created_at: '2026-12-06T00:00:00Z',
    updated_at: '2026-12-06T00:00:00Z',
    apple: { apple_id: 'user@icloud.com', region: 'global', revision: '1' },
    ...overrides,
  }
}

function makePolicy(overrides: Partial<CreationPolicy> = {}): CreationPolicy {
  return {
    source_id: '1', revision: '1', enabled: false, schedule_kind: 'scheduled',
    interval_milliseconds: null, maximum_addresses: 0, attempts_per_round: 5,
    cooldown_until: null, last_attempted_at: null, last_confirmed_at: null,
    paused_reason: '', last_address: '', last_error_detail: '',
    created_at: '2026-12-06T00:00:00Z', updated_at: '2026-12-06T00:00:00Z',
    slots: [], pending_attempt: null,
    ...overrides,
  }
}

function makeSession(overrides: Partial<ProviderSessionStatus> = {}): ProviderSessionStatus {
  return { source_id: '1', principal_revision: '1', revision: '1', authenticated: true, saved_at: null, last_validated_at: null, expires_at: null, ...overrides }
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/accounts/1']}>
      <ToastProvider>
        <Routes><Route path="/accounts/:id" element={<AccountDetailPage />} /></Routes>
      </ToastProvider>
    </MemoryRouter>,
  )
}

function setDefaults(account: Account = makeAccount()) {
  fake.accounts.get.mockResolvedValue({ result: account })
  fake.synchronization.get.mockResolvedValue({ result: { source_id: '1', automatic_after: null, last_terminal_at: null, progress: null } })
  fake.addresses.list.mockResolvedValue({ result: { items: [], total: 3, page: 1, page_size: 1 } })
  fake.providerSessions.status.mockResolvedValue({ result: makeSession() })
  fake.creation.get.mockResolvedValue({ result: makePolicy() })
}

beforeEach(() => {
  window.localStorage.clear()
  vi.clearAllMocks()
  setDefaults()
})

afterEach(() => { cleanup() })

describe('AccountDetailPage render characterization', () => {
  it('shows loading state while the detail is being read', async () => {
    let resolveGet!: (v: { result: Account }) => void
    const pending = new Promise<{ result: Account }>(resolve => { resolveGet = resolve })
    fake.accounts.get.mockReturnValue(pending)
    renderDetail()
    expect(await screen.findByText('正在读取主号…')).toBeInTheDocument()
    resolveGet({ result: makeAccount() })
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
  })

  it('shows the loading error with a retry button when the read fails', async () => {
    fake.accounts.get.mockRejectedValue(new Error('read failed'))
    renderDetail()
    expect(await screen.findByText('重新读取')).toBeInTheDocument()
    expect(screen.getByText('主号详情')).toBeInTheDocument()
  })

  it('renders the IMAP panel and authenticated Apple panel for an iCloud account', async () => {
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(screen.getByText('IMAP 连接与同步')).toBeInTheDocument()
    expect(screen.getByText('Apple 账户')).toBeInTheDocument()
    expect(screen.getByText('Apple 已登录')).toBeInTheDocument()
    expect(screen.getByText('自动创建隐私邮箱')).toBeInTheDocument()
    expect(screen.getByTestId('alias-list')).toBeInTheDocument()
    expect(screen.getByText('所属隐私邮箱')).toBeInTheDocument()
    expect(screen.getByText('主号操作')).toBeInTheDocument()
  })

  it('renders the custom-mailbox generate panel instead of the Apple panel', async () => {
    const custom = makeAccount({ kind: 'custom', address_namespace: 'box@example.com', address_suffix: 'example.com', apple: undefined })
    setDefaults(custom)
    renderDetail()
    expect(await screen.findByText('@example.com')).toBeInTheDocument()
    expect(screen.getByText('生成自定义邮箱')).toBeInTheDocument()
    expect(screen.queryByText('Apple 账户')).not.toBeInTheDocument()
    expect(screen.getByLabelText('本次生成数量（1–1000）')).toBeInTheDocument()
  })

  it('shows the last-sync hint and opens the full diagnostic modal', async () => {
    const failed = makeAccount({ last_sync_state: 'mail_failed', last_sync_error: 'SYNC_TIMEOUT' })
    setDefaults(failed)
    renderDetail()
    expect(await screen.findByText('上次同步提示')).toBeInTheDocument()
    fireEvent.click(screen.getByText('查看同步诊断'))
    expect(await screen.findByText('完整同步诊断')).toBeInTheDocument()
    expect(screen.getAllByText(/SYNC_TIMEOUT/).length).toBeGreaterThan(0)
  })

  it('shows the Apple login button and opens the login modal when not authenticated', async () => {
    fake.providerSessions.status.mockResolvedValue({ result: makeSession({ authenticated: false }) })
    renderDetail()
    expect(await screen.findByText('Apple 未登录')).toBeInTheDocument()
    fireEvent.click(screen.getByText('登录 Apple'))
    expect(await screen.findByText('登录 Apple 账户')).toBeInTheDocument()
    expect(screen.getByLabelText('Apple 账户密码')).toBeInTheDocument()
  })

  it('reports an error when submitting Apple login with an empty password', async () => {
    fake.providerSessions.status.mockResolvedValue({ result: makeSession({ authenticated: false }) })
    renderDetail()
    expect(await screen.findByText('Apple 未登录')).toBeInTheDocument()
    fireEvent.click(screen.getByText('登录 Apple'))
    expect(await screen.findByText('登录 Apple 账户')).toBeInTheDocument()
    fireEvent.submit(document.querySelector('#apple-auth')!)
    expect(await screen.findByText('请填写 Apple 账户密码。')).toBeInTheDocument()
    expect(fake.providerSessions.login).not.toHaveBeenCalled()
  })

  it('calls synchronization.wake when sync mail is clicked', async () => {
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('同步邮件'))
    await waitFor(() => expect(fake.synchronization.wake).toHaveBeenCalledWith('1'))
  })

  it('opens the disable confirm modal and patches enabled=false on confirm', async () => {
    fake.accounts.patch.mockResolvedValue({ result: { source: makeAccount({ enabled: false }), source_changed: false, credentials_changed: false, previous_source_generation: '1' } })
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('停用主号'))
    expect(await screen.findByText('停用主号', { selector: '[id^="radix-"]' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('确认操作'))
    await waitFor(() => expect(fake.accounts.patch).toHaveBeenCalledWith('1', expect.objectContaining({ enabled: false })))
  })

  it('opens the add-alias modal and rejects an invalid address', async () => {
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('手动登记'))
    expect(await screen.findByText('手动登记邮箱')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'not-an-email' } })
    fireEvent.submit(document.querySelector('#register-alias')!)
    expect(await screen.findByText('请填写有效邮箱地址，备注最多 100 个字符。')).toBeInTheDocument()
    expect(screen.getAllByText('请填写有效邮箱地址，备注最多 100 个字符。')).toHaveLength(1)
    expect(fake.addresses.create).not.toHaveBeenCalled()
  })

  it('opens the pending-keys modal and lists the pending delivery', async () => {
    const delivery = { id: '1', source_id: '1', address_id: '10', generation: 1, delivery_key: 'k-1', created_at: '2026-12-06T00:00:00Z', acknowledged_at: null, address: 'a1@icloud.com', label: '', source_label: 'iCloud', lifecycle: 'confirmed', deleted: false, enabled: true, current: true, bundle_available: false }
    fake.credentials.pending.mockResolvedValue({ result: { items: [delivery], next_after_id: null } })
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('领取自动创建凭据'))
    expect(await screen.findByText('凭据待领取')).toBeInTheDocument()
    expect(await screen.findByText('a1@icloud.com')).toBeInTheDocument()
    expect(screen.getByText('当前代待领取')).toBeInTheDocument()
    expect(fake.credentials.pending).toHaveBeenCalledWith('1', { limit: 1000 })
  })

  it('reveals the source secret when viewing connection credentials', async () => {
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('查看连接凭据'))
    expect(await screen.findByText('连接凭据')).toBeInTheDocument()
    expect(await screen.findByLabelText('当前连接密码')).toHaveValue('secret-1')
    expect(fake.accounts.reveal).toHaveBeenCalledWith('1')
  })
})

// Characterization tests for the detail-page status-banner zone
// (Cycle 4 target: extract the five top banners into DetailBanners).
// Each banner is driven through the real page handlers + the real
// AccountRecoveryStore (localStorage), not through the child component.
describe('AccountDetailPage status banners', () => {
  const requestKey = 'apple_0123456789abcdef0123456789abcdef'

  function seedProviderRecord() {
    const store = new AccountRecoveryStore(
      safeBrowserStorage(() => window.localStorage), '/admin/api/control/v1', '7')
    return store.remember({
      kind: 'provider', source_id: '1', action: 'login', request_key: requestKey,
    })
  }

  it('shows the action-error banner when mail sync fails', async () => {
    fake.synchronization.wake.mockRejectedValue(new Error('同步失败测试'))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('同步邮件'))
    expect(await screen.findByText('同步失败测试')).toBeInTheDocument()
    expect(screen.queryByText(/原操作结果尚未确认/)).not.toBeInTheDocument()
  })

  it('shows the recovery banner for an unknown sync outcome and queries the original', async () => {
    fake.synchronization.wake.mockRejectedValue(
      new ControlError('transport', 'SYNC_UNKNOWN', '同步结果未知', { outcome: 'unknown' }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('同步邮件'))
    expect(await screen.findByText('原操作结果尚未确认，保留原引用，仅查询，不会重新提交。')).toBeInTheDocument()
    const callsBefore = fake.synchronization.get.mock.calls.length
    fireEvent.click(screen.getByText('查询原操作结果'))
    await waitFor(() =>
      expect(fake.synchronization.get.mock.calls.length).toBeGreaterThan(callsBefore))
  })

  it('shows the retained-recovery banner for a saved provider record and settles it on query', async () => {
    seedProviderRecord()
    fake.providerSessions.query.mockResolvedValue({ result: {
      request_key: requestKey,
      challenge_token: '0'.repeat(64),
      challenge_revision: null,
      state: 'complete',
      session: makeSession(),
      receipt: {
        request_key: requestKey, action: 'login', outcome: 'accepted',
        error_code: '', prepared: false,
        started_at: '2026-12-06T00:00:00Z', finished_at: '2026-12-06T00:00:00Z',
      },
      options: null, next_action: '', durable: true,
    } })
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(await screen.findByText(/已保留主号 #1 的原操作引用/)).toBeInTheDocument()
    expect(screen.getByText(`登录 Apple · ${requestKey}`)).toBeInTheDocument()
    fireEvent.click(screen.getByText('查询原请求'))
    await waitFor(() => expect(fake.providerSessions.query).toHaveBeenCalledWith(
      '1', { action: 'login', request_key: requestKey }, expect.anything()))
    await waitFor(() =>
      expect(screen.queryByText(/已保留主号 #1 的原操作引用/)).not.toBeInTheDocument())
  })

  it('does not show the retained-recovery banner when no record is saved', async () => {
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(screen.queryByText(/已保留主号 #1 的原操作引用/)).not.toBeInTheDocument()
  })

  it('shows the blocked-records banner when a saved record is unreadable', async () => {
    window.localStorage.setItem(
      'icloudspace:account-recovery:v1:%2Fadmin%2Fapi%2Fcontrol%2Fv1:7:1:hme', '{not json')
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(await screen.findByText('原操作记录暂不可完整读取或保存。已读取的原标识仍可查询；新的提交暂时停用，请保留浏览器数据。')).toBeInTheDocument()
    expect(screen.getByText('重新读取操作记录')).toBeInTheDocument()
  })

  it('shows a read-error banner for a failed sub-resource read', async () => {
    fake.synchronization.get.mockRejectedValue(new Error('同步状态读取失败'))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(await screen.findByText('同步状态读取失败')).toBeInTheDocument()
  })

  it('suppresses the action-error banner while the confirm dialog is open', async () => {
    fake.accounts.patch.mockRejectedValue(new Error('停用失败测试'))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('停用主号'))
    fireEvent.click(await screen.findByText('确认操作'))
    expect(await screen.findByText('停用失败测试')).toBeInTheDocument()
    // Only the dialog's own alert shows; the page banner is suppressed.
    expect(screen.getAllByText('停用失败测试')).toHaveLength(1)
  })

  it('hides the retained provider banner while the Apple flow is open', async () => {
    seedProviderRecord()
    fake.providerSessions.status.mockResolvedValue({ result: makeSession({ authenticated: false }) })
    fake.providerSessions.query.mockReturnValue(new Promise(() => {}))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(await screen.findByText(/已保留主号 #1 的原操作引用/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('查询原认证'))
    expect((await screen.findAllByText('核对 Apple 登录')).length).toBeGreaterThan(0)
    await waitFor(() =>
      expect(screen.queryByText(/已保留主号 #1 的原操作引用/)).not.toBeInTheDocument())
  })

  it('shows the attempt id in the recovery banner and disables its query while busy', async () => {
    fake.creation.get.mockResolvedValue({ result: makePolicy({ pending_attempt: {
      id: '42', source_id: '1', policy_revision: '1', scheduled_for: '2026-12-06T00:00:00Z',
      ordinal: 1, state: 'unknown', operation_key: null, claimed_at: null, finished_at: null,
      error_code: '', created_at: '2026-12-06T00:00:00Z', operation_state: null,
      address_id: null, query_only: true,
    } }) })
    fake.creation.resolve.mockRejectedValue(
      new ControlError('transport', 'RESOLVE_UNKNOWN', '解析结果未知', { outcome: 'unknown' }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(await screen.findByText('解析原尝试'))
    expect(await screen.findByText('原尝试 #42')).toBeInTheDocument()
    fake.creation.attempt.mockReturnValue(new Promise(() => {}))
    fireEvent.click(screen.getByText('查询原操作结果'))
    const querying = await screen.findByText('正在查询…')
    expect(querying.closest('button')).toBeDisabled()
  })

  it('keeps non-provider retained records visible while the Apple flow is open', async () => {
    seedProviderRecord()
    const store = new AccountRecoveryStore(
      safeBrowserStorage(() => window.localStorage), '/admin/api/control/v1', '7')
    store.remember({ kind: 'hme', source_id: '1', operation_key: 'hme_test_operation_key' })
    fake.providerSessions.status.mockResolvedValue({ result: makeSession({ authenticated: false }) })
    fake.providerSessions.query.mockReturnValue(new Promise(() => {}))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    expect(await screen.findByText(/已保留主号 #1 的原操作引用/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('查询原认证'))
    expect((await screen.findAllByText('核对 Apple 登录')).length).toBeGreaterThan(0)
    // Provider record is filtered out of the banner; the hme record remains.
    await waitFor(() =>
      expect(screen.queryByText(`登录 Apple · ${requestKey}`)).not.toBeInTheDocument())
    expect(screen.getByText(/已保留主号 #1 的原操作引用/)).toBeInTheDocument()
    expect(screen.getByText(/创建邮箱 · hme_/)).toBeInTheDocument()
  })
})

// Characterization tests for the pending-keys workflow (Cycle 5 target:
// extract usePendingKeys). Driven through the real page + modal.
describe('AccountDetailPage pending keys workflow', () => {
  const delivery = { id: '1', source_id: '1', address_id: '10', generation: '1', delivery_key: 'k-1', created_at: '2026-12-06T00:00:00Z', acknowledged_at: null, address: 'a1@icloud.com', label: '', source_label: 'iCloud', lifecycle: 'confirmed', deleted: false, enabled: true, current: true, bundle_available: false }

  async function openKeysModal() {
    fake.credentials.pending.mockResolvedValue({ result: { items: [delivery], next_after_id: null } })
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'user@icloud.com' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('领取自动创建凭据'))
    expect(await screen.findByText('a1@icloud.com')).toBeInTheDocument()
  }

  it('reveals otp credentials and only acknowledges after saved confirmation', async () => {
    fake.credentials.revealPending.mockResolvedValue({ result: {
      delivery, revoked: false, secret: { version: 1, api_key: 'key-1' },
      links: { otp: '/api/v1/otp?x=1', recent: '/api/v1/mail/recent?x=1', raw: '/api/v1/mail/recent/?x=1' },
    } })
    fake.credentials.acknowledge.mockResolvedValue({ result: null })
    await openKeysModal()
    const ack = screen.getByText('确认已保存').closest('button')!
    expect(ack).toBeDisabled()
    fireEvent.click(screen.getByText('读取取码凭据'))
    await waitFor(() => expect(fake.credentials.revealPending).toHaveBeenCalledWith('1', 'k-1', expect.anything()))
    expect(await screen.findByText('复制 JSONL 备份')).toBeInTheDocument()
    expect(screen.getByText('确认已保存').closest('button')).toBeDisabled()
    fireEvent.click(screen.getByText('我已将本批所需凭据保存到可信位置'))
    await waitFor(() => expect(screen.getByText('确认已保存').closest('button')).not.toBeDisabled())
    fireEvent.click(screen.getByText('确认已保存'))
    await waitFor(() => expect(fake.credentials.acknowledge).toHaveBeenCalledWith('1', ['k-1']))
    expect(await screen.findByText('没有待确认凭据')).toBeInTheDocument()
  })

  it('completes a missing bundle and then offers full reveal', async () => {
    fake.credentials.completePending.mockResolvedValue({ result: { ...delivery, bundle_available: true } })
    await openKeysModal()
    expect(screen.getByText('读取已生成的完整凭据').closest('button')).toBeDisabled()
    fireEvent.click(screen.getByText('补齐缺少的完整凭据'))
    await waitFor(() => expect(fake.credentials.completePending).toHaveBeenCalledWith('1', 'k-1', '1'))
    await waitFor(() =>
      expect(screen.queryByText('补齐缺少的完整凭据')).not.toBeInTheDocument())
    expect(screen.getByText('读取已生成的完整凭据').closest('button')).not.toBeDisabled()
  })
})

// Characterization tests for the Apple-auth flow (Cycle 6 target:
// extract useAppleAuth from AccountDetailPage). Driven through the
// real page + modal + AccountRecoveryStore; providerSessions faked
// at the control boundary, echoing the request_key it was given so
// recovery prepare/settle runs for real.
describe('AccountDetailPage Apple auth flow', () => {
  const options = { auth_type: 'hsa2', trusted_device: true, sms: false, phones: [], security_keys: [] }
  function authResult(requestKey: string, action: string, overrides: Record<string, unknown> = {}) {
    return {
      request_key: requestKey, challenge_token: '0'.repeat(64),
      challenge_revision: null, state: 'mfa', session: null,
      receipt: {
        request_key: requestKey, action, outcome: 'accepted',
        error_code: '', prepared: false,
        started_at: '2026-12-06T00:00:00Z', finished_at: '2026-12-06T00:00:00Z',
      },
      options, next_action: 'verify_device_code', durable: true,
      ...overrides,
    }
  }
  async function openLogin() {
    fake.providerSessions.status.mockResolvedValue({ result: makeSession({ authenticated: false }) })
    renderDetail()
    expect(await screen.findByText('Apple 未登录')).toBeInTheDocument()
    fireEvent.click(screen.getByText('登录 Apple'))
    expect(await screen.findByText('登录 Apple 账户')).toBeInTheDocument()
  }
  function mockMfaLogin() {
    fake.providerSessions.login.mockImplementation(async (_id: string, body: { request_key: string }) =>
      ({ result: authResult(body.request_key, 'login') }))
    fake.providerSessions.action.mockImplementation(async (_id: string, body: { request_key: string; action: string }) =>
      ({ result: authResult(body.request_key, body.action) }))
  }

  it('logs in, auto-sends the device code, and rejects a malformed code locally', async () => {
    mockMfaLogin()
    await openLogin()
    fireEvent.change(screen.getByLabelText('Apple 账户密码'), { target: { value: 'pw-1' } })
    fireEvent.submit(document.querySelector('#apple-auth')!)
    expect(await screen.findByText('输入设备验证码')).toBeInTheDocument()
    expect(fake.providerSessions.login).toHaveBeenCalledWith('1',
      expect.objectContaining({ password: 'pw-1' }))
    // login -> verify_device_code with trusted device auto-advances to
    // send_device_code in the same submit (nextAppleLoginAction).
    await waitFor(() => expect(fake.providerSessions.action).toHaveBeenCalledWith('1',
      expect.objectContaining({ action: 'send_device_code' })))
    expect(await screen.findByText(/Apple 已受理发码请求/)).toBeInTheDocument()
    // Explicit resend uses a fresh request_key.
    const firstKey = fake.providerSessions.action.mock.calls[0][1].request_key
    fireEvent.click(screen.getByText('重新发送设备验证码'))
    await waitFor(() => expect(fake.providerSessions.action).toHaveBeenCalledTimes(2))
    expect(fake.providerSessions.action.mock.calls[1][1].request_key).not.toBe(firstKey)
    // Malformed code is rejected locally; no verify call is made.
    fireEvent.change(screen.getByLabelText('6 位验证码'), { target: { value: '123' } })
    fireEvent.submit(document.querySelector('#apple-auth')!)
    expect(await screen.findByText('请输入 6 位数字验证码。')).toBeInTheDocument()
    expect(fake.providerSessions.action.mock.calls.some(
      (call: unknown[]) => (call[1] as { action: string }).action === 'verify_device_code')).toBe(false)
  })

  it('verifies the device code, closes the modal, and settles the recovery record', async () => {
    mockMfaLogin()
    fake.providerSessions.action.mockImplementation(async (_id: string, body: { request_key: string; action: string }) =>
      body.action === 'verify_device_code'
        ? { result: authResult(body.request_key, body.action, {
            state: 'complete', session: makeSession(), next_action: '', options: null }) }
        : { result: authResult(body.request_key, body.action) })
    await openLogin()
    fireEvent.change(screen.getByLabelText('Apple 账户密码'), { target: { value: 'pw-1' } })
    fireEvent.submit(document.querySelector('#apple-auth')!)
    expect(await screen.findByLabelText('6 位验证码')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('6 位验证码'), { target: { value: '123456' } })
    fireEvent.submit(document.querySelector('#apple-auth')!)
    await waitFor(() => expect(fake.providerSessions.action).toHaveBeenCalledWith('1',
      expect.objectContaining({ action: 'verify_device_code', code: '123456' })))
    expect(await screen.findByText('Apple 会话已确认。')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText('输入设备验证码')).not.toBeInTheDocument())
    const store = new AccountRecoveryStore(
      safeBrowserStorage(() => window.localStorage), '/admin/api/control/v1', '7')
    expect(store.read('1').filter(record => record.kind === 'provider')).toHaveLength(0)
  })

  it('resumes the chosen sync after auth completes from the sync entry point', async () => {
    fake.providerSessions.login.mockImplementation(async (_id: string, body: { request_key: string }) =>
      ({ result: authResult(body.request_key, 'login', {
          state: 'complete', session: makeSession(), next_action: '', options: null }) }))
    fake.providerSessions.status.mockResolvedValue({ result: makeSession({ authenticated: false }) })
    renderDetail()
    expect(await screen.findByText('Apple 未登录')).toBeInTheDocument()
    fireEvent.click(screen.getByText('同步隐私邮箱'))
    expect(await screen.findByText('登录 Apple 账户')).toBeInTheDocument()
    expect(screen.getByText(/会话确认后继续您已选择的同步隐私邮箱目录/)).toBeInTheDocument()
    expect(fake.hme.reconcile).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Apple 账户密码'), { target: { value: 'pw-1' } })
    fireEvent.submit(document.querySelector('#apple-auth')!)
    await waitFor(() => expect(fake.hme.reconcile).toHaveBeenCalledWith('1',
      expect.objectContaining({ credential_profile: 'mailbox' })))
  })
})
