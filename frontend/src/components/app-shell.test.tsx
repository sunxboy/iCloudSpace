// Characterization fences for AppShell (Cycle 21 split into
// context-nav / sidebar / command-palette components). Pins primary
// navigation, alias context navigation with groups, breadcrumb,
// command palette filtering, and sidebar collapse persistence.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { ToastProvider, TooltipProvider } from './ui'
import { AppShell } from './app-shell'

const hoisted = vi.hoisted(() => {
  const fake = {
    basePath: '/admin/api/control/v1',
    addresses: {
      groups: vi.fn(async () => ({
        result: [{ id: 'g1', name: '工作', address_count: '4', revision: '1' }],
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
vi.mock('./local-cleanup-status', () => ({ LocalCleanupStatus: () => null }))

function renderShell(path = '/aliases') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><TooltipProvider>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="*" element={<div>page-body</div>} />
          </Route>
        </Routes>
      </TooltipProvider></ToastProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  window.matchMedia = window.matchMedia || ((query: string) => ({
    matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(), onchange: null,
  }) as never)
})
afterEach(cleanup)

describe('AppShell characterization', () => {
  it('renders primary navigation and the routed page', async () => {
    renderShell('/accounts')
    expect(screen.getByText('page-body')).toBeTruthy()
    for (const label of ['主号管理', '邮箱管理', '运行与记录', '安全设置']) {
      expect(screen.getAllByLabelText(label).length).toBeGreaterThan(0)
    }
    expect(screen.getByText('添加主号')).toBeTruthy()
  })

  it('alias context navigation lists groups with counts', async () => {
    renderShell('/aliases')
    expect(await screen.findByText('工作')).toBeTruthy()
    expect(screen.getByText('当前邮箱')).toBeTruthy()
    expect(screen.getByText('归档邮箱')).toBeTruthy()
    expect(screen.getByText('未分组')).toBeTruthy()
    expect(hoisted.fake.addresses.groups).toHaveBeenCalled()
  })

  it('archived route breadcrumbs to 归档邮箱', async () => {
    renderShell('/aliases/archived')
    await screen.findByText('工作')
    const breadcrumb = screen.getByLabelText('面包屑')
    expect(breadcrumb.textContent).toContain('归档邮箱')
  })

  it('command palette filters pages by query', async () => {
    renderShell('/accounts')
    fireEvent.click(screen.getByLabelText('快速前往'))
    const input = await screen.findByLabelText('搜索页面')
    fireEvent.change(input, { target: { value: '归档' } })
    await waitFor(() => expect(screen.getByText('查看已归档地址及历史邮件')).toBeTruthy())
    expect(screen.queryByText('连接新的邮箱来源')).toBeNull()
  })

  it('sidebar toggle collapses and persists the choice', async () => {
    renderShell('/accounts')
    fireEvent.click(screen.getByLabelText('收起侧边栏'))
    await waitFor(() => expect(window.localStorage.getItem('icloudspace-sidebar-collapsed')).toBe('true'))
    expect(screen.getByLabelText('展开侧边栏')).toBeTruthy()
  })
})
