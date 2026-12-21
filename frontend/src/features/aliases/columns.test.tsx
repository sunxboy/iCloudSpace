// Characterization tests for buildAliasColumns / AliasStatus (Cycle 12
// breadth, written before extracting per-column builders).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AliasStatus, buildAliasColumns } from './columns'

afterEach(() => { cleanup() })

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1', source_id: 's1', address: 'one@icloud.com', label: '购物',
  group_id: 'g1', lifecycle: 'confirmed', enabled: true,
  credential_profile: 'mailbox', registration_banned: false,
  source_kind: 'apple_direct', last_sync_state: 'ok',
  last_accessed_at: null, latest_received_at: null, archive_notice: null,
  ...over,
}) as never

function deps(over: {
  embedded?: boolean; archived?: boolean; allSelected?: boolean; selected?: unknown[]
} = {}) {
  return {
    view: { embedded: false, archived: false, stale: false, blocked: false, ...over },
    selection: {
      aliases: [row()], selected: over.selected ?? [], allSelected: over.allSelected ?? false,
      selection: new Set<string>(), onSelectAll: vi.fn(), onToggleSelection: vi.fn(),
    },
    names: {
      groups: [{ id: 'g1', name: '工作' }],
      accountName: () => '主号甲', groupName: () => '工作',
    },
    actions: {
      onOpenCredential: vi.fn(), onMove: vi.fn(), onCopyOtp: vi.fn(),
      onOpenMail: vi.fn(), onCompose: vi.fn(),
    },
  } as never
}

function renderCell(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>)
}

describe('buildAliasColumns', () => {
  it('orders columns with account column when not embedded', () => {
    const columns = buildAliasColumns(deps())
    expect(columns.map(column => column.key)).toEqual(
      ['select', 'address', 'account', 'group', 'lastAccessed', 'status', 'actions'])
    expect(columns.map(column => column.width)).toEqual([44, 220, 170, 154, 160, 120, 196])
  })
  it('drops the account column when embedded and relabels archived time', () => {
    const columns = buildAliasColumns(deps({ embedded: true, archived: true }))
    expect(columns.map(column => column.key)).toEqual(
      ['select', 'address', 'group', 'archivedAt', 'status', 'actions'])
    expect(columns.find(column => column.key === 'archivedAt')?.label).toBe('归档时间 / 原因')
  })
  it('renders address, purpose fallback and banned badge', () => {
    const columns = buildAliasColumns(deps())
    const address = columns.find(column => column.key === 'address')!
    renderCell(<>{address.render(row({ label: '', registration_banned: true }))}</>)
    expect(screen.getByText('one@icloud.com')).toBeInTheDocument()
    expect(screen.getByText('未填写用途备注')).toBeInTheDocument()
    expect(screen.getByText('注册账户封禁')).toBeInTheDocument()
    expect(screen.getByLabelText('查看 one@icloud.com 的详情与凭证')).toBeInTheDocument()
  })
  it('renders archived actions as history mail without copy/compose', () => {
    const columns = buildAliasColumns(deps({ archived: true }))
    const actions = columns.find(column => column.key === 'actions')!
    renderCell(<>{actions.render(row({ lifecycle: 'archived' }))}</>)
    expect(screen.getByText('历史邮件')).toBeInTheDocument()
    expect(screen.queryByText('取码')).toBeNull()
    expect(screen.queryByLabelText('从 one@icloud.com 发信')).toBeNull()
    expect(screen.getByLabelText('管理 one@icloud.com')).toBeInTheDocument()
  })
  it('select-all checkbox reflects all/indeterminate/none', () => {
    const all = buildAliasColumns(deps({ allSelected: true, selected: [row()] }))
    renderCell(<>{all[0].label}</>)
    expect(screen.getByLabelText('勾选当前显示的邮箱')).toHaveAttribute('aria-checked', 'true')
    cleanup()
    const some = buildAliasColumns(deps({ selected: [row()] }))
    renderCell(<>{some[0].label}</>)
    expect(screen.getByLabelText('勾选当前显示的邮箱')).toHaveAttribute('aria-checked', 'mixed')
  })
  it('renders live actions with copy, mail and compose', () => {
    const columns = buildAliasColumns(deps())
    const actions = columns.find(column => column.key === 'actions')!
    renderCell(<>{actions.render(row())}</>)
    expect(screen.getByText('取码')).toBeInTheDocument()
    expect(screen.getByText('邮件')).toBeInTheDocument()
    expect(screen.getByLabelText('从 one@icloud.com 发信')).toBeInTheDocument()
  })
})

describe('AliasStatus', () => {
  it.each([
    [{ lifecycle: 'archived' }, '已归档'],
    [{ lifecycle: 'pending' }, '等待目录确认'],
    [{ lifecycle: 'deletion_pending' }, '删除状态待核对'],
    [{ enabled: false }, '已停用'],
    [{ last_sync_state: 'error' }, '同步异常'],
    [{ last_sync_state: 'ok' }, '同步正常'],
    [{ last_sync_state: 'syncing' }, '同步中'],
    [{ last_sync_state: 'idle' }, '已启用'],
  ])('renders %o as %s', (over, label) => {
    render(<AliasStatus alias={row(over)} />)
    expect(screen.getByText(label)).toBeInTheDocument()
  })
})
