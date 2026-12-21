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
