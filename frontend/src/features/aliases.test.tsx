// Characterization tests for AliasList (render level), written before
// the Cycle 10 depth extraction of aliases.tsx (CCN 204). Mocks:
// ../lib/control, mail compose/view, local-cleanup, historical
// removals, clipboard. Everything else renders for real: AliasActions,
// alias-archive access rules, useResource, UI primitives.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { ToastProvider } from '../components/ui'
import { AliasList, AliasesPage } from './aliases'

const hoisted = vi.hoisted(() => {
  const result = (value: unknown) => ({ result: value })
  const fn = (value?: unknown) => vi.fn(async () => result(value))
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'a1', source_id: 's1', source_label: '主号甲', source_kind: 'apple_direct',
    address: 'one@icloud.com', kind: 'apple', label: '购物', group_id: null,
    lifecycle: 'confirmed', enabled: true, credential_profile: 'mailbox',
    registration_banned: false, registration_banned_at: null,
    latest_received_at: null, revision: '3', auth_generation: '2',
    uid_validity: '1', uid_next: '1', has_mail: true, capabilities: [],
    archive_notice: null, last_sync_state: 'ok', last_sync_error: '',
    last_synced_at: null, last_accessed_at: null,
    created_at: '2026-12-06T00:00:00Z', updated_at: '2026-12-06T00:00:00Z',
    ...over,
  })
  const rows = [row(), row({ id: 'a2', address: 'two@icloud.com', label: '', enabled: false, last_sync_state: 'syncing', credential_profile: 'api_key_only' })]
  const fake = {
    basePath: '/admin/api/control/v1',
    addresses: {
      groups: fn([{ id: 'g1', name: '工作', revision: '1', address_count: '2' }]),
      list: fn({ items: rows, total: 2, page: 1, page_size: 20 }),
      move: fn(null), patch: fn(null), get: fn(rows[0]),
      createGroup: fn(null), renameGroup: fn(null), deleteGroup: fn(null),
      delete: fn({}), purge: fn({ state: 'confirmed' }),
      queryPurge: fn({ source_id: 's1', state: 'confirmed' }),
    },
    accounts: { list: fn({ items: [], total: 0, page: 1, page_size: 50 }) },
    credentials: {
      revealAPIKey: fn({ api: { key: 'k' } }), revealBundle: fn({ bundle: null }),
      addressScope: fn({ digest: 'd' }), rotateBundle: fn({ state: 'committed' }),
      rotateKey: fn({ state: 'committed' }), queryRotation: fn({ kind: 'bundle', state: 'committed', items: [] }),
    },
    credentialExports: {
      copy: fn({ count: 1, text: 'otp-text', links: [] }),
      download: vi.fn(async () => ({ blob: new Blob(['x']), filename: 'f.jsonl', count: 2 })),
    },
    hme: { delete: fn({ operation: { state: 'confirmed' } }), queryDelete: fn({ operation: { state: 'confirmed' } }) },
    synchronization: { get: fn({ progress: null }), events: fn({ items: [] }) },
  }
  return { fake, rows }
})

vi.mock('../lib/control', () => ({
  useControl: () => hoisted.fake,
  useControlSession: () => ({ phase: 'authenticated', operator: { id: '7' } }),
}))
vi.mock('./mail-compose', () => ({ MailComposer: () => <div>compose</div> }))
vi.mock('./mail-view', () => ({ MailViewer: () => <div>mail</div> }))
vi.mock('./local-cleanup', () => ({ LocalCleanupDialog: () => <div>cleanup</div> }))
vi.mock('./historical-removals', () => ({ HistoricalRemovals: () => <div>history</div> }))
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async () => {}) }))

// Radix Select needs pointer-capture + scrollIntoView, absent in jsdom.
HTMLElement.prototype.scrollIntoView = vi.fn()
HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
HTMLElement.prototype.setPointerCapture = vi.fn()
HTMLElement.prototype.releasePointerCapture = vi.fn()

const fake = hoisted.fake as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>

function renderList(entry = '/aliases', props: Record<string, unknown> = {}) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <AliasList {...props} />
      </ToastProvider>
    </MemoryRouter>,
  )
}

describe('AliasList characterization', () => {
  beforeEach(() => {
    vi.clearAllMocks(); window.sessionStorage.clear()
    fake.credentials.rotateBundle.mockResolvedValue({ result: { state: 'committed' } })
    fake.addresses.list.mockReset().mockResolvedValue({ result: { items: hoisted.rows, total: 2, page: 1, page_size: 20 } })
    fake.accounts.list.mockReset().mockResolvedValue({ result: { items: [], total: 0, page: 1, page_size: 50 } })
    fake.addresses.groups.mockReset().mockResolvedValue({ result: [{ id: 'g1', name: '工作', revision: '1', address_count: '2' }] })
  })
  afterEach(() => cleanup())

  it('renders rows with status and credential labels, lists page 1 size 20', async () => {
    renderList()
    expect(await screen.findByText('one@icloud.com', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('two@icloud.com')).toBeInTheDocument()
    expect(screen.getByText('同步正常')).toBeInTheDocument()
    expect(screen.getByText('已停用')).toBeInTheDocument()
    expect(screen.getByText('IMAP/OAuth')).toBeInTheDocument()
    expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, page_size: 20, archive: 'unarchived' }),
      expect.anything(),
    )
  }, 20000)

  it('search submit queries with trimmed text', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.change(screen.getByPlaceholderText('搜索邮箱地址或用途'), { target: { value: '  shop ' } })
    fireEvent.click(screen.getByRole('button', { name: /查询/ }))
    await waitFor(() => expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'shop' }), expect.anything()))
  }, 20000)

  it('batch move sends id+revision pairs and group id', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('勾选 one@icloud.com'))
    const select = await screen.findByLabelText('将勾选邮箱移动到分组')
    select.focus()
    fireEvent.keyDown(select, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: /工作/ }))
    await waitFor(() => expect(fake.addresses.move).toHaveBeenCalledWith(
      [{ id: 'a1', expected_revision: '3' }], 'g1'))
  }, 20000)

  it('row copy-otp calls credentialExports.copy with selected id', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByTitle('复制 one@icloud.com 的取码格式'))
    await waitFor(() => expect(fake.credentialExports.copy).toHaveBeenCalledWith(
      'otp', { selected_ids: ['a1'] }, window.location.origin, expect.anything()))
  }, 20000)

  it('credential sheet toggle patches enabled with revision', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('管理 one@icloud.com'))
    const toggle = await screen.findByRole('button', { name: '停用邮箱' })
    fireEvent.click(toggle)
    await waitFor(() => expect(fake.addresses.patch).toHaveBeenCalledWith(
      'a1', { expected_revision: '3', enabled: false }))
  }, 20000)

  it('delete confirmation requires exact address before enabling', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('管理 one@icloud.com'))
    fireEvent.click(await screen.findByRole('button', { name: /删除邮箱/ }))
    const confirm = await screen.findByRole('button', { name: '确认删除' })
    expect(confirm).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/输入完整邮箱地址确认/), { target: { value: 'one@icloud.com' } })
    expect(confirm).not.toBeDisabled()
    fireEvent.click(confirm)
    await waitFor(() => expect(fake.hme.delete).toHaveBeenCalledWith(
      's1', 'a1', expect.objectContaining({ expected_revision: '3', confirm_address: 'one@icloud.com' })))
  }, 20000)

  it('rotate bundle committed toasts success and sends generation', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('管理 one@icloud.com'))
    fireEvent.click(await screen.findByRole('button', { name: /轮换凭证/ }))
    fireEvent.click(await screen.findByRole('button', { name: '确认轮换' }))
    await waitFor(() => expect(fake.credentials.rotateBundle).toHaveBeenCalledWith(
      'a1', expect.objectContaining({ expected_generation: '2' })))
    expect(await screen.findByText('整套凭证已轮换，新交付保持待确认。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(fake.credentials.rotateBundle).toHaveBeenCalledTimes(1)
  }, 20000)

  it('rotate unconfirmed toasts query-only and never resubmits', async () => {
    fake.credentials.rotateBundle.mockResolvedValue({ result: { state: 'pending' } })
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('管理 one@icloud.com'))
    fireEvent.click(await screen.findByRole('button', { name: /轮换凭证/ }))
    fireEvent.click(await screen.findByRole('button', { name: '确认轮换' }))
    expect(await screen.findByText('轮换尚未确认，请查询原请求；不会重复提交。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(await screen.findByText('以下原请求尚未确认；仅查询原标识，不会重复提交。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(fake.credentials.rotateBundle).toHaveBeenCalledTimes(1)
  }, 20000)

  // Cycle 13 additions: paths in aliases.tsx itself not covered above.
  it('archived view: archive param, no copy/export bars, history shown', async () => {
    renderList('/aliases/archived', { view: 'archived' })
    expect(await screen.findByText('one@icloud.com', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '归档邮箱' })).toBeInTheDocument()
    expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ archive: 'archived' }), expect.anything())
    expect(screen.queryByRole('button', { name: /全部取码/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /全部 API/ })).not.toBeInTheDocument()
    expect(screen.getByText('history')).toBeInTheDocument()
  }, 20000)

  it('embedded with accountId hides header and account filter, scopes list', async () => {
    renderList('/accounts/s1', { accountId: '1', embedded: true })
    expect(await screen.findByText('one@icloud.com', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '邮箱' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('所属主号')).not.toBeInTheDocument()
    expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: '1' }), expect.anything())
  }, 20000)

  it('empty without filters offers accounts link; filtered empty resets', async () => {
    fake.addresses.list.mockResolvedValue({ result: { items: [], total: 0, page: 1, page_size: 20 } })
    renderList()
    expect(await screen.findByText('还没有邮箱', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '前往主号' })).toHaveAttribute('href', '/accounts')
    fireEvent.change(screen.getByPlaceholderText('搜索邮箱地址或用途'), { target: { value: 'nomatch' } })
    fireEvent.click(screen.getByRole('button', { name: /查询/ }))
    expect(await screen.findByText('没有匹配的邮箱', {}, { timeout: 8000 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }))
    await waitFor(() => expect(fake.addresses.list).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ query: 'nomatch' }), expect.anything()))
    expect(screen.getByPlaceholderText('搜索邮箱地址或用途')).toHaveValue('')
  }, 20000)

  it('rows error shows unavailable placeholder and reload retries list', async () => {
    fake.addresses.list.mockRejectedValue(new Error('列表读取失败'))
    renderList()
    expect(await screen.findByText('邮箱暂不可用', {}, { timeout: 8000 })).toBeInTheDocument()
    const calls = fake.addresses.list.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(fake.addresses.list.mock.calls.length).toBeGreaterThan(calls))
  }, 20000)

  it('group and without-mail filters send group_id and has_mail params', async () => {
    fake.addresses.groups.mockResolvedValue({ result: [{ id: '2', name: '工作', revision: '1', address_count: '2' }] })
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    const group = screen.getByLabelText('分组')
    group.focus(); fireEvent.keyDown(group, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: '工作' }))
    await waitFor(() => expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ group_id: '2' }), expect.anything()))
    const mail = screen.getByLabelText('邮件')
    mail.focus(); fireEvent.keyDown(mail, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: '无邮件' }))
    await waitFor(() => expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ group_id: '2', has_mail: false }), expect.anything()))
  }, 20000)

  it('account options label custom/apple sources; search debounces to server query', async () => {
    fake.accounts.list.mockResolvedValue({ result: { items: [
      { id: '1', kind: 'apple', address_suffix: '', address_namespace: 'ns1', display_name: '甲', apple: { apple_id: 'a@example.com' } },
      { id: '2', kind: 'custom', address_suffix: 'example.org', address_namespace: 'ns2', display_name: '', apple: null },
    ], total: 2, page: 1, page_size: 50 } })
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    const source = screen.getByLabelText('所属主号')
    source.focus(); fireEvent.keyDown(source, { key: 'ArrowDown' })
    expect(await screen.findByRole('option', { name: /a@example\.com · 甲/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: '@example.org' }))
    await waitFor(() => expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: '2' }), expect.anything()))
    fireEvent.click(screen.getByRole('button', { name: '搜索更多主号' }))
    fireEvent.change(await screen.findByPlaceholderText('主号邮箱或名称'), { target: { value: '  bob ' } })
    await waitFor(() => expect(fake.accounts.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, page_size: 50, query: 'bob' }), expect.anything()), { timeout: 8000 })
  }, 20000)

  it('select-all batch bar counts selection, gates mailbox export, clears', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('勾选当前显示的邮箱'))
    expect(await screen.findByText('已选择当前显示的 2 个邮箱', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出 API（2）' })).not.toBeDisabled()
    // Row two is api_key_only, so mailbox export of the full selection is gated.
    expect(screen.getByRole('button', { name: '导出 IMAP' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '清空选择' }))
    await waitFor(() => expect(screen.queryByText('已选择当前显示的 2 个邮箱')).not.toBeInTheDocument())
  }, 20000)

  it('page size change re-lists with new page_size', async () => {
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    const size = screen.getByLabelText('每页条数')
    size.focus(); fireEvent.keyDown(size, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: '50' }))
    await waitFor(() => expect(fake.addresses.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, page_size: 50 }), expect.anything()))
  }, 20000)

  it('query-original-request fence: queries only, never resubmits rotation', async () => {
    fake.credentials.rotateBundle.mockResolvedValue({ result: { state: 'pending' } })
    fake.credentials.queryRotation.mockResolvedValue({ result: { kind: 'bundle', state: 'pending', items: [] } })
    renderList()
    await screen.findByText('one@icloud.com', {}, { timeout: 8000 })
    fireEvent.click(screen.getByLabelText('管理 one@icloud.com'))
    fireEvent.click(await screen.findByRole('button', { name: /轮换凭证/ }))
    fireEvent.click(await screen.findByRole('button', { name: '确认轮换' }))
    await screen.findByText('以下原请求尚未确认；仅查询原标识，不会重复提交。', {}, { timeout: 8000 })
    fireEvent.click(screen.getByRole('button', { name: '查询原请求', hidden: true }))
    expect(await screen.findByText('原操作仍待确认，请稍后查询。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(fake.credentials.queryRotation).toHaveBeenCalledTimes(1)
    expect(fake.credentials.rotateBundle).toHaveBeenCalledTimes(1)
  }, 20000)

  it('legacy archived param redirects to archived path keeping scope', async () => {
    render(
      <MemoryRouter initialEntries={['/aliases?archived=true&groupId=g1']}>
        <ToastProvider>
          <Routes>
            <Route path="/aliases" element={<AliasesPage />} />
            <Route path="/aliases/archived" element={<div>archived-route</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText('archived-route', {}, { timeout: 8000 })).toBeInTheDocument()
  }, 20000)
})
