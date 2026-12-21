// Characterization tests for App routing / LoginPage (Cycle 12 breadth,
// written before extracting login helpers from App.tsx). Auth and the
// app shell are mocked; routing, notices and redirect guard are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import App from './App'

const hoisted = vi.hoisted(() => ({
  auth: {
    checking: false,
    session: null as { username: string } | null,
    sessionError: null as unknown,
    sessionNotice: '',
    login: vi.fn(async () => {}),
  },
}))

vi.mock('./lib/auth', () => ({
  useAuth: () => hoisted.auth,
  loginNoticeMessage: ({ notice = '' }: { notice?: string }) =>
    notice === 'password_changed' ? '管理员密码已更新，请使用新密码重新登录。'
      : notice === 'session_expired' ? '登录会话已过期，请重新登录。' : '',
}))
vi.mock('./components/app-shell', async () => {
  const { Outlet } = await import('react-router-dom')
  return {
  AppShell: () => <div>app-shell<Outlet /></div>,
  AppearanceMenu: () => <div>appearance</div>,
  }
})

vi.mock('./features/accounts', () => ({
  AccountsPage: () => <div>accounts-page</div>,
  AccountDetailPage: () => <div>account-detail</div>,
  AccountFormPage: () => <div>account-form</div>,
}))
vi.mock('./features/aliases', () => ({ AliasesPage: () => <div>aliases-page</div> }))
vi.mock('./features/activity', () => ({ ActivityPage: () => <div>activity-page</div> }))
vi.mock('./features/security', () => ({ SecurityPage: () => <div>security-page</div> }))

function LocationProbe() {
  return <div data-testid="pathname">{useLocation().pathname}</div>
}
function renderAt(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>)
}

beforeEach(() => {
  hoisted.auth.checking = false
  hoisted.auth.session = null
  hoisted.auth.sessionError = null
  hoisted.auth.sessionNotice = ''
})
afterEach(() => { cleanup() })

describe('App login routing', () => {
  it('shows the login form with a success notice for password_changed', () => {
    renderAt('/login?notice=password_changed')
    expect(screen.getByText('欢迎回来')).toBeInTheDocument()
    const notice = screen.getByText('管理员密码已更新，请使用新密码重新登录。')
    expect(notice.closest('[data-tone]')?.getAttribute('data-tone')).toBe('success')
    expect(screen.getByLabelText(/管理员账户/)).toHaveValue('admin')
  })
  it('shows a warning notice for an expired session', () => {
    renderAt('/login?notice=session_expired')
    const notice = screen.getByText('登录会话已过期，请重新登录。')
    expect(notice.closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning')
  })
  it('redirects an authenticated user away from unsafe redirect targets', async () => {
    hoisted.auth.session = { username: 'admin' }
    renderAt('/login?redirect=' + encodeURIComponent('//evil.example/phish'))
    await waitFor(() => expect(screen.getByTestId('pathname')).toHaveTextContent('/accounts'))
    expect(screen.queryByText('欢迎回来')).toBeNull()
  })
  it('keeps a safe same-site redirect target', () => {
    hoisted.auth.session = { username: 'admin' }
    renderAt('/login?redirect=' + encodeURIComponent('/no-such-page'))
    expect(screen.getByText('页面不存在')).toBeInTheDocument()
  })
  it('sends unauthenticated users to login and shows checking state', () => {
    hoisted.auth.checking = true
    renderAt('/accounts')
    expect(screen.getByText('正在确认管理会话')).toBeInTheDocument()
  })
})
