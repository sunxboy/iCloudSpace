// Characterization tests (Cycle 13 batch C, test-first): Alert tone /
// heading / role derivation, empty render, diagnostics detail rows.
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Alert, ToastProvider } from './ui'
import { ControlError } from '../transport/errors'

afterEach(cleanup)
const show = (node: React.ReactNode) => render(<ToastProvider>{node}</ToastProvider>)

describe('Alert', () => {
  it('renders nothing without error or children', () => {
    const { container } = show(<Alert />)
    expect(container.querySelector('.system-alert')).toBeNull()
  })
  it('plain children render as info status with the children as message', () => {
    show(<Alert>提示内容</Alert>)
    const alert = screen.getByRole('status')
    expect(alert.getAttribute('data-tone')).toBe('info')
    expect(alert.textContent).toContain('提示内容')
  })
  it('a definitive control error is a danger alert headed 操作未完成 with diagnostics', () => {
    const error = new ControlError('http', 'SOME_CODE', 'boom', { requestId: 'req-1', outcome: 'rejected' })
    show(<Alert error={error} />)
    const alert = screen.getByRole('alert')
    expect(alert.getAttribute('data-tone')).toBe('danger')
    expect(alert.textContent).toContain('操作未完成')
    expect(alert.textContent).toContain('SOME_CODE')
    expect(alert.textContent).toContain('req-1')
  })
  it('an unknown-outcome control error is a warning headed 结果待确认 (never danger)', () => {
    const error = new ControlError('transport', 'NETWORK', 'boom', { outcome: 'unknown' })
    show(<Alert error={error} />)
    const alert = screen.getByRole('status')
    expect(alert.getAttribute('data-tone')).toBe('warning')
    expect(alert.textContent).toContain('结果待确认')
  })
  it('an UNKNOWN code is uncertain even without outcome; explicit tone/title win', () => {
    const error = new ControlError('http', 'HME_OPERATION_UNSETTLED', 'boom', {})
    show(<Alert error={error} tone="success" title="自定义标题" />)
    const alert = screen.getByRole('status')
    expect(alert.getAttribute('data-tone')).toBe('success')
    expect(alert.textContent).toContain('自定义标题')
    expect(alert.textContent).not.toContain('结果待确认')
  })
  it('message plus children keeps children as context; actions render', () => {
    const error = new ControlError('http', 'X', 'boom', { outcome: 'rejected' })
    show(<Alert error={error} actions={<button>重试查询</button>}>附加说明</Alert>)
    expect(screen.getByText('附加说明')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试查询' })).toBeTruthy()
    expect(screen.getByRole('alert').getAttribute('data-has-actions')).toBe('true')
  })
})
