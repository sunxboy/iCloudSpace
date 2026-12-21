// Characterization tests for SyncState label/tone and the ImapPanel
// directory-login-restored hint.
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ImapPanel, SyncState } from './imap-panel'
import type { AccountView } from './model'

afterEach(() => { cleanup() })

function account(overrides: Record<string, unknown> = {}): AccountView {
  return {
    enabled: true, syncObserved: true, syncProgress: null, lastSyncedAt: null,
    lastSyncStatus: 'ok', lastSyncError: '', lastSyncErrorLog: '',
    mailboxType: 'icloud', imapHost: 'imap.mail.me.com', imapPort: 993,
    imapUsername: 'user@icloud.com', aliasCount: 3, emailSuffix: 'icloud.com',
    ...overrides,
  } as unknown as AccountView
}

const activeProgress = {
  active: true, state: 'running', phase: 'mail', frontier: null,
} as unknown as AccountView['syncProgress']

describe('SyncState', () => {
  it('shows 已停用 when disabled, even with active progress', () => {
    render(<SyncState account={account({ enabled: false, syncProgress: activeProgress })} />)
    expect(screen.getByText('已停用')).toBeInTheDocument()
    expect(screen.queryByText(/邮件同步/)).toBeNull()
  })
  it('shows 详情查看 when sync was never observed', () => {
    render(<SyncState account={account({ syncObserved: false })} />)
    expect(screen.getByText('详情查看')).toBeInTheDocument()
  })
  it('shows the active progress label and stage', () => {
    render(<SyncState account={account({ syncProgress: activeProgress })} details />)
    expect(screen.getByText('处理中')).toBeInTheDocument()
    expect(screen.getByText(/邮件同步/)).toBeInTheDocument()
  })
  it('shows 暂无当前进度 for pending with a past sync and no progress', () => {
    render(<SyncState account={account({ lastSyncStatus: 'pending', lastSyncedAt: '2026-12-01T00:00:00Z' })} />)
    expect(screen.getByText('暂无当前进度')).toBeInTheDocument()
  })
  it.each([
    ['ok', '同步正常', 'text-emerald-700'],
    ['error', '同步异常', 'text-destructive'],
    ['degraded', '部分完成', 'text-amber-700'],
    ['unknown', '结果待确认', 'text-amber-700'],
    ['cancelled', '已取消', 'text-muted-foreground'],
    ['superseded', '配置已变更', 'text-muted-foreground'],
    ['pending', '待同步', 'text-muted-foreground'],
  ])('maps status %s to label %s with tone class %s', (status, label, toneClass) => {
    render(<SyncState account={account({ lastSyncStatus: status })} />)
    expect(screen.getByText(label)).toHaveClass(toneClass)
  })
})

describe('ImapPanel', () => {
  const panel = (overrides: Record<string, unknown>, authenticated: boolean) => (
    <MemoryRouter>
      <ImapPanel account={account(overrides)} id="1" custom={false} authenticated={authenticated}
        blocked={false} busy="" sourceSecret={null} onRevealSource={() => {}} onCloseSecret={() => {}} />
    </MemoryRouter>
  )
  it('explains a restored directory login when authenticated again', () => {
    render(panel({ lastSyncError: 'directory_authentication_required' }, true))
    expect(screen.getByText(/当前已登录，可以再次同步隐私邮箱/)).toBeInTheDocument()
  })
  it('shows the generic sync hint when not authenticated', () => {
    render(panel({ lastSyncError: 'directory_authentication_required' }, false))
    expect(screen.queryByText(/当前已登录/)).toBeNull()
    expect(screen.getByText('查看同步诊断')).toBeInTheDocument()
  })
})
