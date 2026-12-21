// Characterization tests for the two components -> features edges in
// app-shell.tsx, written before Cycle 3 moves the route helpers down to
// lib/ and the cleanup status banner down to components/. Assertions
// lock current behaviour; the only edits the move may make here are
// the two import paths (assertions unchanged).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { aliasGroupPath, aliasViewPath } from '../lib/alias-routes'
import { LocalCleanupStatus } from './local-cleanup-status'

vi.mock('../lib/control', () => ({
  useControl: () => ({ basePath: '/admin/api/control/v1', localCleanup: { query: vi.fn() } }),
}))

describe('alias route paths', () => {
  it('current view keeps other params, drops archived', () => {
    expect(aliasViewPath('current')).toBe('/aliases')
    expect(aliasViewPath('current', new URLSearchParams('archived=true&groupId=3')))
      .toBe('/aliases?groupId=3')
  })
  it('archived view path', () => {
    expect(aliasViewPath('archived')).toBe('/aliases/archived')
    expect(aliasViewPath('archived', new URLSearchParams('sourceId=7')))
      .toBe('/aliases/archived?sourceId=7')
  })
  it('does not mutate the caller params', () => {
    const params = new URLSearchParams('archived=true')
    aliasViewPath('current', params)
    expect(params.get('archived')).toBe('true')
  })
  it('group path sets groupId and drops manageGroups/page', () => {
    expect(aliasGroupPath('5', new URLSearchParams('manageGroups=1&page=2&archived=true')))
      .toBe('/aliases?groupId=5')
    expect(aliasGroupPath('none')).toBe('/aliases?groupId=none')
  })
  it('empty group id deletes groupId', () => {
    expect(aliasGroupPath('', new URLSearchParams('groupId=5'))).toBe('/aliases')
  })
})

describe('LocalCleanupStatus', () => {
  beforeEach(() => { window.localStorage.clear() })

  it('renders nothing with no recovery records', () => {
    const { container } = render(<LocalCleanupStatus />)
    expect(container.firstChild).toBeNull()
  })

  it('renders the banner for a seeded source_delete record', () => {
    window.localStorage.setItem(
      'icloudspace:local-cleanup:v1:/admin/api/control/v1',
      JSON.stringify([{ version: 1, kind: 'source_delete', source_id: '7', address_id: null, operation_key: 'op-1' }]),
    )
    render(<LocalCleanupStatus />)
    expect(screen.getByText('主号已申请本地删除')).toBeInTheDocument()
    expect(screen.getByText(/原请求尚未核对/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查询原请求' })).toBeInTheDocument()
  })
})
