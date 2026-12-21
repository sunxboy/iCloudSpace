// Characterization tests for AccountsPage + AccountFormPage
// (Cycle 11; neither page had render-level tests). Mocks:
// ../lib/control only; model.ts, useResource and UI primitives
// render for real.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { ToastProvider } from '../components/ui'
import { AccountsPage, AccountFormPage } from './accounts'
import type { Account } from '../control/contracts'
import { ControlError } from '../transport/errors'

const hoisted = vi.hoisted(() => {
  const result = (value: unknown) => ({ result: value })
  const fn = (value?: unknown) => vi.fn(async () => result(value))
  const fake = {
    basePath: '/admin/api/control/v1',
    accounts: {
      list: fn({ items: [], total: 0, page: 1, page_size: 20 }),
      get: fn(), create: fn(), patch: fn(), export: vi.fn(async () => new Blob(['csv']).stream()),
      queryUnknownResource: vi.fn(async () => undefined),
    },
    addresses: { list: fn({ items: [], total: 0, page: 1, page_size: 1 }) },
    synchronization: { progress: fn({ items: [] }) },
  }
  return { fake }
})

vi.mock('../lib/control', () => ({
  useControl: () => hoisted.fake,
  useControlSession: () => ({ phase: 'authenticated', operator: { id: '7' } }),
}))

const fake = hoisted.fake as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: '1', kind: 'apple_direct', display_name: 'Test 主号',
    address_namespace: 'user@icloud.com',
    endpoint: { host: 'imap.mail.me.com', port: 993, username: 'user@icloud.com' },
    address_suffix: 'icloud.com', enabled: true, address_count: '3',
    revision: '1', source_generation: '1', credential_generation: '1',
    last_sync_state: 'mail_succeeded', last_sync_error: '',
    last_synced_at: '2026-12-06T00:00:00Z',
    created_at: '2026-12-06T00:00:00Z', updated_at: '2026-12-06T00:00:00Z',
    apple: { apple_id: 'user@icloud.com', region: 'global', revision: '1' },
    ...overrides,
  }
}

function renderPage(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <Routes>
          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/accounts/new" element={<AccountFormPage />} />
          <Route path="/accounts/:id/edit" element={<AccountFormPage />} />
          <Route path="/accounts/:id" element={<div>detail-page</div>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  // mockResolvedValue survives clearAllMocks; restore hoisted defaults.
  fake.accounts.list.mockResolvedValue({ result: { items: [], total: 0, page: 1, page_size: 20 } })
  fake.synchronization.progress.mockResolvedValue({ result: { items: [] } })
  fake.addresses.list.mockResolvedValue({ result: { items: [], total: 0, page: 1, page_size: 1 } })
})
afterEach(() => cleanup())

describe('AccountsPage characterization', { timeout: 20000 }, () => {
  it('lists accounts with identity, source and alias count', async () => {
    fake.accounts.list.mockResolvedValue({ result: { items: [makeAccount()], total: 1, page: 1, page_size: 20 } })
    fake.synchronization.progress.mockResolvedValue({ result: { items: [{ progress: null }] } })
    renderPage('/accounts')
    expect(await screen.findByText('user@icloud.com', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('Test 主号')).toBeInTheDocument()
    expect(screen.getByText('匹配主号')).toBeInTheDocument()
    expect(fake.accounts.list).toHaveBeenCalledWith(
      { query: '', page: 1, page_size: 20 }, expect.anything())
  })

  it('shows the empty state with an add action when no accounts exist', async () => {
    renderPage('/accounts')
    expect(await screen.findByText('添加第一个邮箱来源', {}, { timeout: 8000 })).toBeInTheDocument()
  })

  it('search submits the trimmed query and resets to page 1', async () => {
    fake.accounts.list.mockResolvedValue({ result: { items: [makeAccount()], total: 1, page: 1, page_size: 20 } })
    fake.synchronization.progress.mockResolvedValue({ result: { items: [{ progress: null }] } })
    renderPage('/accounts')
    expect(await screen.findByText('user@icloud.com', {}, { timeout: 8000 })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('搜索主号'), { target: { value: '  user ' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await waitFor(() => expect(fake.accounts.list).toHaveBeenCalledWith(
      { query: 'user', page: 1, page_size: 20 }, expect.anything()))
    expect(await screen.findByRole('button', { name: '清除' })).toBeInTheDocument()
  })

  it('opens the export modal scoped to the current filter', async () => {
    fake.accounts.list.mockResolvedValue({ result: { items: [makeAccount()], total: 1, page: 1, page_size: 20 } })
    fake.synchronization.progress.mockResolvedValue({ result: { items: [{ progress: null }] } })
    renderPage('/accounts')
    expect(await screen.findByText('user@icloud.com', {}, { timeout: 8000 })).toBeInTheDocument()
    fireEvent.click(screen.getByText('导出主号凭据'))
    expect(await screen.findByText('导出主号连接凭据', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('全部主号')).toBeInTheDocument()
    expect(screen.getByText('1 个主号')).toBeInTheDocument()
  })
})

describe('AccountFormPage characterization', { timeout: 20000 }, () => {
  it('rejects an empty create form locally without calling create', async () => {
    renderPage('/accounts/new')
    expect(await screen.findByText('添加主号', {}, { timeout: 8000 })).toBeInTheDocument()
    fireEvent.submit(document.querySelector('form.stack')!)
    expect(await screen.findByText('请填写 IMAP 用户名。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(fake.accounts.create).not.toHaveBeenCalled()
  })

  it('creates an iCloud account and navigates to its detail page', async () => {
    fake.accounts.create.mockResolvedValue({ result: makeAccount({ id: '9' }) })
    renderPage('/accounts/new')
    expect(await screen.findByText('添加主号', {}, { timeout: 8000 })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('iCloud 主号邮箱'), { target: { value: 'user@icloud.com' } })
    fireEvent.change(screen.getByLabelText('实际收件邮箱'), { target: { value: 'user@icloud.com' } })
    fireEvent.change(screen.getByLabelText('IMAP 用户名'), { target: { value: 'user@icloud.com' } })
    fireEvent.change(screen.getByLabelText('App 专用密码'), { target: { value: 'pw-1' } })
    fireEvent.click(screen.getByText('保存主号'))
    await waitFor(() => expect(fake.accounts.create).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'apple_direct',
      endpoint: { host: 'imap.mail.me.com', port: 993, username: 'user@icloud.com' },
      credentials: { version: 1, imap_password: 'pw-1' },
    })))
    expect(await screen.findByText('detail-page', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(await screen.findByText('主号已添加。', {}, { timeout: 8000 })).toBeInTheDocument()
  })

  it('locks resubmission after an unknown create outcome and offers candidate query', async () => {
    fake.accounts.create.mockRejectedValue(
      new ControlError('transport', 'CREATE_UNKNOWN', '创建结果未知', { outcome: 'unknown' }))
    fake.accounts.queryUnknownResource.mockResolvedValue({ result: makeAccount({ id: '9' }) })
    renderPage('/accounts/new')
    expect(await screen.findByText('添加主号', {}, { timeout: 8000 })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('iCloud 主号邮箱'), { target: { value: 'user@icloud.com' } })
    fireEvent.change(screen.getByLabelText('实际收件邮箱'), { target: { value: 'user@icloud.com' } })
    fireEvent.change(screen.getByLabelText('IMAP 用户名'), { target: { value: 'user@icloud.com' } })
    fireEvent.change(screen.getByLabelText('App 专用密码'), { target: { value: 'pw-1' } })
    fireEvent.click(screen.getByText('保存主号'))
    expect(await screen.findByText('本次保存未确认，请保留原结果并查询候选主号，不能重新提交。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存主号' })).toBeDisabled()
    fireEvent.click(screen.getByText('查询候选主号'))
    expect(await screen.findByText('detail-page', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(fake.accounts.create).toHaveBeenCalledTimes(1)
  })

  it('loads an existing account into the edit form', async () => {
    fake.accounts.get.mockResolvedValue({ result: makeAccount() })
    fake.addresses.list.mockResolvedValue({ result: { items: [], total: 3, page: 1, page_size: 1 } })
    renderPage('/accounts/1/edit')
    expect(await screen.findByText('编辑主号', {}, { timeout: 8000 })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('iCloud 主号邮箱')).toHaveValue('user@icloud.com'))
    expect(screen.getByLabelText('备注')).toHaveValue('Test 主号')
    expect(screen.getByLabelText('启用主号同步')).toBeInTheDocument()
  })
})
