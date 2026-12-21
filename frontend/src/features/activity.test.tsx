// Characterization tests for ActivityPage (Cycle 22; the page had no
// render-level tests). Mocks: ../lib/control only; mergeRuntimeEntries,
// useResource and UI primitives render for real.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ToastProvider } from '../components/ui'
import { ActivityPage, RuntimeLogDialog, mergeRuntimeEntries } from './activity'
import type { RuntimeEvent } from '../control/event-contracts'

const entry = (id: string, overrides: Partial<RuntimeEvent> = {}): RuntimeEvent => ({
  id, occurred_at: '2026-12-19T00:00:00Z', level: 'info', source_id: null,
  round_key: '', attempt: 0, phase: 'mail', outcome: 'succeeded',
  error_code: '', message: 'message-' + id, fields: {}, ...overrides,
})

const hoisted = vi.hoisted(() => {
  const result = (value: unknown) => ({ result: value })
  const page = (items: unknown[]) => ({
    stream: 'live', generation: 'gen-1', items, limit: 20, before_id: null,
    after_id: null, next_before_id: null, earliest_id: null, latest_id: null,
    evicted: false, total: items.length,
  })
  const fake = {
    events: {
      runtime: vi.fn(async () => result(page([]))),
      audits: vi.fn(async () => result({ items: [], total: 0, page: 1, page_size: 20 })),
    },
    accounts: { list: vi.fn(async () => result({ items: [], total: 0, page: 1, page_size: 50 })) },
    synchronization: { events: vi.fn(async () => result({ items: [], lost: '0' })) },
  }
  return { fake, page }
})

vi.mock('../lib/control', () => ({
  useControl: () => hoisted.fake,
  useControlSession: () => ({ phase: 'authenticated', operator: { id: '7' } }),
}))

const fake = hoisted.fake

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => cleanup())

describe('mergeRuntimeEntries characterization', () => {
  it('dedupes by id with next winning, sorts descending, applies limit', () => {
    const merged = mergeRuntimeEntries(
      [entry('3'), entry('2', { message: 'newer-2' })],
      [entry('2', { message: 'older-2' }), entry('1')],
      2,
    )
    expect(merged.map(e => e.id)).toEqual(['3', '2'])
    expect(merged[1].message).toBe('newer-2')
  })
  it('drops entries older than the earliest retained id', () => {
    const merged = mergeRuntimeEntries([entry('5')], [entry('4'), entry('9')], 10, '5')
    expect(merged.map(e => e.id)).toEqual(['9', '5'])
  })
})

describe('ActivityPage characterization', { timeout: 20000 }, () => {
  it('renders runtime logs and refilters by keyword', async () => {
    fake.events.runtime.mockResolvedValue({ result: hoisted.page([entry('10', { message: 'sync finished ok' })]) })
    render(<MemoryRouter><ToastProvider><ActivityPage /></ToastProvider></MemoryRouter>)
    expect(await screen.findByText('sync finished ok', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getAllByText('运行日志').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByLabelText('日志关键词'), { target: { value: 'sync' } })
    fireEvent.click(screen.getByRole('button', { name: /筛选/ }))
    await vi.waitFor(() => {
      const calls = fake.events.runtime.mock.calls as unknown as Array<[Record<string, unknown>]>
      expect(calls.some(([query]) => query.query === 'sync')).toBe(true)
    })
  })

  it('switches to audit records with action labels', async () => {
    fake.events.audits.mockResolvedValue({
      result: {
        items: [{
          id: '1', occurred_at: '2026-12-19T00:00:00Z', actor_kind: 'operator', actor_ref: '7',
          actor_display: 'admin', action: 'credentials.rotate_api_key', resource_kind: 'address',
          resource_ref: '2', outcome: 'success', source_id: null, correlation_key: 'corr-1',
          origin: 'web', detail: '', fields: {},
        }],
        total: 1, page: 1, page_size: 20,
      },
    })
    render(<MemoryRouter><ToastProvider><ActivityPage /></ToastProvider></MemoryRouter>)
    fireEvent.mouseDown(await screen.findByRole('tab', { name: '操作记录' }), { button: 0 })
    expect(await screen.findByText('轮换 API Key', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('邮箱 #2')).toBeInTheDocument()
  })
})

describe('RuntimeLogDialog characterization', { timeout: 20000 }, () => {
  it('shows single-entry detail with diagnostics', async () => {
    const log = {
      ...entry('10', { level: 'error', error_code: 'E_SYNC', fields: { request_id: 'req-1' } }),
      stream: 'live' as const, generation: 'gen-1', record_key: 'live:gen-1:10',
    }
    render(<MemoryRouter><ToastProvider><RuntimeLogDialog log={log} onClose={() => {}} /></ToastProvider></MemoryRouter>)
    expect(await screen.findByText('日志详情')).toBeInTheDocument()
    expect(screen.getByText('E_SYNC')).toBeInTheDocument()
    expect(screen.getAllByText('req-1').length).toBeGreaterThan(0)
  })
})
