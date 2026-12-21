// Characterization tests for MailViewer, written before the Cycle 13
// depth extraction of mail-view.tsx (CCN 118). Mocks: ../lib/control
// (mail client) and ../mail/download. Everything else renders for
// real: useResource, UI primitives, mail display formatting and the
// isolated-document builder.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { ToastProvider } from '../components/ui'
import { HttpError } from '../transport/errors'
import { MailViewer } from './mail-view'

const hoisted = vi.hoisted(() => {
  const metadata = (over: Record<string, unknown> = {}) => ({
    entry_id: 'e5', message_id: 'm5', uid: 5,
    remote: { source_generation: '1', mailbox: 'INBOX', uid_validity: 1, uid: 5 },
    rfc_message_id: '<r5>', subject: '登录验证码',
    from: [{ name: 'Apple', address: 'noreply@apple.com' }],
    to: [{ address: 'one@icloud.com' }], cc: [],
    sent_at: null, received_at: '2026-12-06T00:00:00Z', visible_at: null,
    seen: false, content_state: 'complete', raw_state: 'available',
    declared_body_size: '100', declared_body_truncated: false, preview: '',
    ...over,
  })
  const message = (over: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) => ({
    metadata: metadata(meta), text: '纯文本正文 123456', html: '<p>格式化正文</p>',
    attachments: [
      { part: '2', filename: '发票.pdf', media_type: 'application/pdf', disposition: 'attachment', content_id: '', inline: false, byte_size: '2048', complete: true },
      { part: '3', filename: '', media_type: 'application/octet-stream', disposition: 'attachment', content_id: '', inline: false, byte_size: '10', complete: false },
    ],
    body_complete: true, ...over,
  })
  const page = (items: unknown[], over: Record<string, unknown> = {}) => ({ items, more: false, next_time: null, next_id: null, ...over })
  const result = (value: unknown) => ({ result: value })
  const mail = {
    messages: vi.fn(async (_id: string, _query: { before_id?: string }, _signal?: unknown) => result(page([metadata(), metadata({ entry_id: 'e4', message_id: 'm4', uid: 4, subject: '旧邮件', seen: true })]))),
    codes: vi.fn(async () => result([{ code: '123456', entry_id: 'e5', uid: 5, received_at: '2026-12-06T00:00:00Z' }])),
    latest: vi.fn(async () => result({ reference: {}, message: message(), consumed: false })),
    message: vi.fn(async (_id: string, uid: number) => result(message({}, { uid, entry_id: 'e' + uid, subject: '邮件 ' + uid }))),
    raw: vi.fn(async () => ({ stream: new ReadableStream(), status: 200, media_type: 'message/rfc822', byte_size: '9', range: null, meta: {} })),
    attachment: vi.fn(async () => ({ stream: new ReadableStream(), status: 200, media_type: 'application/pdf', byte_size: '9', range: null, meta: {} })),
  }
  const saveMailDownload = vi.fn(async () => {})
  return { mail, saveMailDownload, metadata, message, page, result }
})

vi.mock('../lib/control', () => ({ useControl: () => ({ mail: hoisted.mail }) }))
vi.mock('../mail/download', () => ({ saveMailDownload: hoisted.saveMailDownload }))

HTMLElement.prototype.scrollIntoView = vi.fn()
HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
HTMLElement.prototype.setPointerCapture = vi.fn()
HTMLElement.prototype.releasePointerCapture = vi.fn()

const mail = hoisted.mail
function renderViewer(props: Record<string, unknown> = {}) {
  const onClose = vi.fn()
  render(<ToastProvider><MailViewer addressID="a1" address="one@icloud.com" onClose={onClose} {...props} /></ToastProvider>)
  return { onClose }
}

describe('MailViewer characterization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mail.messages.mockReset().mockImplementation(async () => hoisted.result(hoisted.page([hoisted.metadata(), hoisted.metadata({ entry_id: 'e4', message_id: 'm4', uid: 4, subject: '旧邮件', seen: true })])))
    mail.codes.mockReset().mockImplementation(async () => hoisted.result([{ code: '123456', entry_id: 'e5', uid: 5, received_at: '2026-12-06T00:00:00Z' }]))
    mail.latest.mockReset().mockImplementation(async () => hoisted.result({ reference: {}, message: hoisted.message(), consumed: false }))
    mail.message.mockReset().mockImplementation(async (_id: string, uid: number) => hoisted.result(hoisted.message({}, { uid, entry_id: 'e' + uid, subject: '邮件 ' + uid })))
    mail.raw.mockReset().mockImplementation(async () => ({ stream: new ReadableStream(), status: 200, media_type: 'message/rfc822', byte_size: '9', range: null, meta: {} }))
    mail.attachment.mockReset().mockImplementation(async () => ({ stream: new ReadableStream(), status: 200, media_type: 'application/pdf', byte_size: '9', range: null, meta: {} }))
    hoisted.saveMailDownload.mockReset().mockImplementation(async () => {})
  })
  afterEach(() => cleanup())

  it('renders latest message, code, history and exact API params', async () => {
    renderViewer()
    expect(await screen.findByRole('heading', { name: '登录验证码' }, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('查看邮件')).toBeInTheDocument()
    expect(screen.getByText('Apple <noreply@apple.com>')).toBeInTheDocument()
    expect(screen.getAllByText('未取件').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('123456')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /复制验证码/ })).toBeInTheDocument()
    expect(screen.getByText(/查看与下载不会消费邮件或标记已读/)).toBeInTheDocument()
    expect(mail.messages).toHaveBeenCalledWith('a1', { limit: 20 }, expect.anything())
    expect(mail.codes).toHaveBeenCalledWith('a1', 100, expect.anything())
    expect(mail.latest).toHaveBeenCalledWith('a1', expect.anything())
    expect(mail.message).not.toHaveBeenCalled()
    const frame = await screen.findByTitle('邮件正文', {}, { timeout: 8000 })
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('srcdoc')).toContain('格式化正文')
    fireEvent.mouseDown(screen.getByRole('tab', { name: '纯文本' }))
    expect(await screen.findByText('纯文本正文 123456')).toBeInTheDocument()
  }, 20000)

  it('downloads raw and complete attachment; incomplete attachment disabled', async () => {
    renderViewer()
    await screen.findByRole('heading', { name: '登录验证码' }, { timeout: 8000 })
    const incomplete = screen.getByRole('button', { name: /未命名附件/ })
    expect(incomplete).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /下载原始邮件/ }))
    await waitFor(() => expect(mail.raw).toHaveBeenCalledWith('a1', 5, { signal: expect.anything() }))
    await waitFor(() => expect(hoisted.saveMailDownload).toHaveBeenCalledWith(expect.anything(), 'mail-5.eml'))
    fireEvent.click(screen.getByRole('button', { name: /发票\.pdf/ }))
    await waitFor(() => expect(mail.attachment).toHaveBeenCalledWith('a1', 5, '2', expect.anything()))
    await waitFor(() => expect(hoisted.saveMailDownload).toHaveBeenCalledWith(expect.anything(), '发票.pdf'))
  }, 20000)

  it('download failure toasts once and re-enables the button', async () => {
    mail.raw.mockRejectedValueOnce(new Error('下载通道暂时不可用'))
    renderViewer()
    await screen.findByRole('heading', { name: '登录验证码' }, { timeout: 8000 })
    const button = screen.getByRole('button', { name: /下载原始邮件/ })
    fireEvent.click(button)
    expect(await screen.findByText('下载通道暂时不可用', {}, { timeout: 8000 })).toBeInTheDocument()
    await waitFor(() => expect(button).not.toBeDisabled())
    expect(mail.raw).toHaveBeenCalledTimes(1)
    expect(hoisted.saveMailDownload).not.toHaveBeenCalled()
  }, 20000)

  it('latest 404 MAIL_NOT_FOUND with no history is the empty state, not an error', async () => {
    mail.latest.mockRejectedValueOnce(new HttpError(404, {}, { kind: 'not_found', code: 'MAIL_NOT_FOUND' }))
    mail.messages.mockResolvedValueOnce(hoisted.result(hoisted.page([])))
    mail.codes.mockResolvedValueOnce(hoisted.result([]))
    renderViewer()
    expect(await screen.findByText('当前没有可展示的邮件', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText(/同步完成后可刷新查看/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重新读取' })).not.toBeInTheDocument()
  }, 20000)

  it('message error shows alert; refresh re-reads message+history but not codes', async () => {
    mail.latest.mockRejectedValue(new Error('读取通道失败'))
    mail.messages.mockResolvedValue(hoisted.result(hoisted.page([])))
    renderViewer()
    expect(await screen.findByRole('button', { name: '重新读取' }, { timeout: 8000 })).toBeInTheDocument()
    const latestCalls = mail.latest.mock.calls.length
    const codesCalls = mail.codes.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(mail.latest.mock.calls.length).toBeGreaterThan(latestCalls))
    expect(mail.codes.mock.calls.length).toBe(codesCalls)
  }, 20000)

  it('archived auto-selects first history uid, never calls latest, hides latest button', async () => {
    mail.messages.mockResolvedValue(hoisted.result(hoisted.page([
      hoisted.metadata({ entry_id: 'e9', uid: 9, subject: '归档一' }),
      hoisted.metadata({ entry_id: 'e8', uid: 8, subject: '归档二' }),
    ])))
    renderViewer({ archived: true })
    expect(await screen.findByRole('heading', { name: '邮件 9' }, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('归档历史邮件')).toBeInTheDocument()
    expect(mail.latest).not.toHaveBeenCalled()
    expect(mail.message).toHaveBeenCalledWith('a1', 9, expect.anything())
    expect(screen.queryByRole('button', { name: '最新邮件' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /更早邮件/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /归档二/ }))
    expect(await screen.findByRole('heading', { name: '邮件 8' }, { timeout: 8000 })).toBeInTheDocument()
    expect(mail.message).toHaveBeenCalledWith('a1', 8, expect.anything())
  }, 20000)

  it('history pagination sends cursor params and returns to first page', async () => {
    mail.messages.mockImplementation(async (_id: string, query: { before_id?: string }) =>
      query.before_id
        ? hoisted.result(hoisted.page([hoisted.metadata({ entry_id: 'e3', uid: 3, subject: '更早一封' })]))
        : hoisted.result(hoisted.page([hoisted.metadata()], { more: true, next_time: '2026-12-01T00:00:00Z', next_id: 'e5' })))
    renderViewer()
    await screen.findByRole('heading', { name: '登录验证码' }, { timeout: 8000 })
    fireEvent.click(screen.getByRole('button', { name: /更早邮件/ }))
    await waitFor(() => expect(mail.messages).toHaveBeenCalledWith('a1',
      { limit: 20, before_time: '2026-12-01T00:00:00Z', before_id: 'e5' }, expect.anything()))
    expect(await screen.findByRole('button', { name: /更早一封/ }, { timeout: 8000 })).toBeInTheDocument()
    const prev = screen.getByRole('button', { name: '上一页' })
    expect(prev).not.toBeDisabled()
    fireEvent.click(prev)
    await waitFor(() => expect(mail.messages).toHaveBeenLastCalledWith('a1', { limit: 20 }, expect.anything()))
  }, 20000)

  it('incomplete body warns, evicted raw disables download, missing code is labelled', async () => {
    mail.latest.mockResolvedValueOnce(hoisted.result({
      reference: {}, consumed: false,
      message: hoisted.message({ body_complete: false, attachments: [] }, { raw_state: 'evicted', subject: '', seen: true }),
    }))
    mail.codes.mockResolvedValueOnce(hoisted.result([]))
    renderViewer()
    expect(await screen.findByText('当前保存的正文不完整。原始邮件可用时，可以下载核对。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByText('已按留存策略清理')).toBeInTheDocument()
    expect(screen.getByText('本封未提取到验证码')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /下载原始邮件/ })).toBeDisabled()
    expect(screen.queryByRole('heading', { name: '附件' })).not.toBeInTheDocument()
  }, 20000)

  it('close button calls onClose', async () => {
    const { onClose } = renderViewer()
    await screen.findByRole('heading', { name: '登录验证码' }, { timeout: 8000 })
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' }).find(el => el.textContent === '关闭')!)
    expect(onClose).toHaveBeenCalledTimes(1)
  }, 20000)
})
