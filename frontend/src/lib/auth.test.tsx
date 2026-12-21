// Characterization tests for loginNoticeMessage and AuthProvider
// notice/redirect semantics (control layer mocked).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const hoisted = vi.hoisted(() => ({
  sessionModel: {
    invalidate: vi.fn(), refresh: vi.fn(async () => {}), cancelRead: vi.fn(),
    login: vi.fn(async () => {}), logout: vi.fn(async () => {}),
  },
  state: { phase: 'unresolved', operator: null as null | { username: string }, expires_at: undefined, error: null as unknown },
}))
vi.mock('./control', () => ({
  useControl: () => ({ sessionModel: hoisted.sessionModel }),
  useControlSession: () => hoisted.state,
}))

import { AuthProvider, loginNoticeMessage, useAuth } from './auth'

describe('loginNoticeMessage', () => {
  it.each([
    ['session_expired', '登录会话已过期，请重新登录。'],
    ['password_changed', '管理员密码已更新，请使用新密码重新登录。'],
    ['credentials_rotated', '邮箱凭据已轮换，请重新登录后确认操作记录。'],
    ['rotation_status_unknown', '轮换结果尚未确认，请重新登录后查询原操作；不要再次提交。'],
    ['credentials_changed', '登录凭据已经变化，请重新登录并确认操作记录。'],
    ['session_error', '未能确认现有会话，请重新登录。'],
    ['unknown_notice', ''],
    ['', ''],
  ])('maps %s', (notice, message) => {
    expect(loginNoticeMessage({ notice })).toBe(message)
  })
  it('defaults to empty', () => {
    expect(loginNoticeMessage({})).toBe('')
  })
})

let captured: ReturnType<typeof useAuth> | null = null
function Probe() {
  captured = useAuth()
  const location = useLocation()
  return <div data-testid="probe">{location.pathname + location.search}|{captured.sessionNotice}|{String(captured.checking)}</div>
}

function renderProvider(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthProvider><Probe /></AuthProvider>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  captured = null
  window.history.pushState({}, '', '/')
})

describe('AuthProvider', () => {
  it('invalidates the session and surfaces a password_changed URL notice', () => {
    window.history.pushState({}, '', '/?notice=password_changed')
    renderProvider('/login?notice=password_changed')
    expect(hoisted.sessionModel.invalidate).toHaveBeenCalled()
    expect(hoisted.sessionModel.refresh).not.toHaveBeenCalled()
    expect(screen.getByTestId('probe')).toHaveTextContent('password_changed')
  })
  it('refreshes the session when there is no notice', () => {
    renderProvider('/accounts')
    expect(hoisted.sessionModel.refresh).toHaveBeenCalled()
    expect(hoisted.sessionModel.invalidate).not.toHaveBeenCalled()
  })
  it.each([
    ['/login?redirect=/aliases', '/aliases'],
    ['/login?redirect=//evil.example', '/accounts'],
    ['/login?redirect=/login', '/accounts'],
    ['/login?redirect=https://evil.example', '/accounts'],
    ['/login', '/accounts'],
  ])('login from %s lands on %s', async (entry, target) => {
    renderProvider(entry)
    await act(async () => { await captured!.login('admin', 'pw') })
    expect(hoisted.sessionModel.login).toHaveBeenCalledWith({ username: 'admin', password: 'pw' })
    expect(screen.getByTestId('probe')).toHaveTextContent(target + '|')
  })
})
