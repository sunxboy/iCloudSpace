// Characterization tests for MailComposer (render level), written before the
// Cycle 12 depth extraction of mail-compose.tsx (CCN 152). Only the control
// boundary is mocked: useControl returns a fake mailout port. Composition,
// composer-presentation, compose-adapter, draft-content validation, the
// localStorage handoff and all UI primitives run for real, so the tri-state
// send rules (accepted / not_sent-retryable / unknown-query-only) are locked
// through the real state machine, not around it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { ToastProvider } from '../components/ui'
import { MailComposer } from './mail-compose'
import { compositionStorageKey } from '../control/client-state-handoff'
import { ControlError } from '../transport/index.ts'

const BASE_PATH = '/admin/api/control/v1'
const ALIAS = { id: '42', address: 'quiet-river@icloud.com' }

const hoisted = vi.hoisted(() => {
  const mailout = {
    preview: vi.fn(),
    send: vi.fn(),
    query: vi.fn(),
    queryContext: vi.fn(),
    refreshContext: vi.fn(),
  }
  return { mailout }
})
const mailout = hoisted.mailout

vi.mock('../lib/control', () => ({
  useControl: () => ({ mailout: hoisted.mailout, basePath: '/admin/api/control/v1' }),
}))

// Radix Select/Dialog need pointer-capture + scrollIntoView, absent in jsdom.
HTMLElement.prototype.scrollIntoView = vi.fn()
HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
HTMLElement.prototype.setPointerCapture = vi.fn()
HTMLElement.prototype.releasePointerCapture = vi.fn()

type Outcome = 'accepted' | 'rejected' | 'not_sent' | 'unknown'
function submission(key: string, outcome: Outcome, over: Record<string, unknown> = {}) {
  return {
    result: {
      key, address_id: ALIAS.id, state: 'finished', outcome,
      query_only: outcome === 'unknown', durable: true, code: '', fingerprint_version: '1',
      ...over,
    },
  }
}
/** Make send() answer with the given outcome, echoing the request key it got. */
function sendAnswers(outcome: Outcome, over: Record<string, unknown> = {}) {
  mailout.send.mockImplementation(async (_id: string, value: { request_key: string }) =>
    submission(value.request_key, outcome, over))
}
function queryAnswers(outcome: Outcome, over: Record<string, unknown> = {}) {
  mailout.query.mockImplementation(async (_id: string, key: string) => submission(key, outcome, over))
}

function renderComposer(onClose = vi.fn()) {
  const utils = render(
    <ToastProvider>
      <MailComposer alias={ALIAS} onClose={onClose} />
    </ToastProvider>,
  )
  return { ...utils, onClose }
}
const recipient = () => screen.getByPlaceholderText('填写对方的邮箱地址')
const subject = () => screen.getByPlaceholderText('为这封邮件写个主题')
const body = () => screen.getByLabelText('正文')
function fillDraft(to = 'friend@example.com', subj = '你好', text = '正文内容') {
  fireEvent.change(recipient(), { target: { value: to } })
  fireEvent.change(subject(), { target: { value: subj } })
  fireEvent.change(body(), { target: { value: text } })
}
const sendButton = () => screen.getByRole('button', { name: /发送邮件|重新发送/ })

describe('MailComposer characterization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mailout.preview.mockResolvedValue({ result: { html: '<p>渲染后</p>', text: '纯文本正文', attachments: 0 } })
    sendAnswers('accepted')
    queryAnswers('accepted')
  })
  afterEach(() => cleanup())

  it('renders the writing view with sender, fields and footer actions', () => {
    renderComposer()
    expect(screen.getByText('撰写邮件')).toBeInTheDocument()
    expect(screen.getByText('收件人将看到下方隐私邮箱作为发件人')).toBeInTheDocument()
    expect(screen.getByText(ALIAS.address)).toBeInTheDocument()
    expect(screen.getByText('隐私邮箱')).toBeInTheDocument()
    expect(recipient()).toBeEnabled()
    expect(subject()).toHaveAttribute('maxlength', '998')
    expect(body()).toHaveAttribute('placeholder', '在这里写下你想说的话…')
    expect(screen.getByRole('button', { name: /取消/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /预览/ })).toBeEnabled()
    expect(sendButton()).toBeEnabled()
    expect(screen.getByText('可拖入文件，或粘贴图片')).toBeInTheDocument()
    expect(screen.getByText('0 字符')).toBeInTheDocument()
    expect(screen.getByText('草稿仅保留在当前窗口，关闭前请确认内容。')).toBeInTheDocument()
    expect(mailout.send).not.toHaveBeenCalled()
    expect(mailout.query).not.toHaveBeenCalled()
  })

  it('edits the draft, counts characters and applies a markdown tool', async () => {
    renderComposer()
    fillDraft()
    expect(screen.getByText('4 字符')).toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: /格式选项/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const format = screen.getByLabelText('正文格式')
    format.focus()
    fireEvent.keyDown(format, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: /Markdown 排版/ }))
    expect(await screen.findByRole('group', { name: '正文格式工具' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Markdown/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '粗体' }))
    expect(body()).toHaveValue('正文内容**内容**')
  })

  it('validation focuses the first invalid field and never calls send', async () => {
    renderComposer()
    fireEvent.click(sendButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写一个有效的收件邮箱地址。')
    expect(recipient()).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(document.activeElement).toBe(recipient()))

    fireEvent.change(recipient(), { target: { value: 'friend@example.com' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(sendButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写有效主题')
    expect(subject()).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(document.activeElement).toBe(subject()))

    fireEvent.change(subject(), { target: { value: '你好' } })
    fireEvent.click(sendButton())
    expect(await screen.findByText('请填写正文或添加附件；正文最多 100 KiB。')).toBeInTheDocument()
    expect(body()).toHaveAttribute('aria-invalid', 'true')
    expect(body()).toHaveAttribute('aria-describedby', 'composer-body-error')
    await waitFor(() => expect(document.activeElement).toBe(body()))
    expect(mailout.send).not.toHaveBeenCalled()
  })

  it('preview sends only the body, shows both tabs and returns to the draft', async () => {
    renderComposer()
    fillDraft()
    fireEvent.click(screen.getByRole('button', { name: /预览/ }))
    expect(await screen.findByText('预览邮件')).toBeInTheDocument()
    expect(mailout.preview).toHaveBeenCalledTimes(1)
    expect(mailout.preview.mock.calls[0][0]).toBe(ALIAS.id)
    expect(mailout.preview.mock.calls[0][1]).toEqual({
      recipient: '', subject: '', body: { format: 'text', source: '正文内容' }, attachments: [],
    })
    expect(mailout.preview.mock.calls[0][2]).toBeInstanceOf(AbortSignal)
    // Text format opens on the plain-text tab; envelope shows the draft.
    expect(screen.getByText('纯文本正文')).toBeInTheDocument()
    expect(screen.getByText('friend@example.com')).toBeInTheDocument()
    expect(screen.getByText('预览不会发送邮件；外部图片不加载。')).toBeInTheDocument()
    const htmlTab = screen.getByRole('tab', { name: '邮件效果' })
    fireEvent.mouseDown(htmlTab, { button: 0 })
    fireEvent.click(htmlTab)
    const frame = await screen.findByTitle('邮件正文隔离预览')
    expect(frame).toHaveAttribute('sandbox', '')
    expect(frame.getAttribute('srcdoc')).toContain('渲染后')
    expect(mailout.send).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /继续编辑/ }))
    expect(await screen.findByText('撰写邮件')).toBeInTheDocument()
    expect(recipient()).toHaveValue('friend@example.com')
    expect(body()).toHaveValue('正文内容')
  })

  it('accepted send posts the normalized wire draft once and offers query + new draft', async () => {
    renderComposer()
    fillDraft('  friend@example.com  ', '  你好  ', '正文内容')
    fireEvent.click(sendButton())
    expect(await screen.findByText('邮件已提交')).toBeInTheDocument()
    expect(screen.getByText(/Apple 已接受发送请求/)).toBeInTheDocument()
    expect(mailout.send).toHaveBeenCalledTimes(1)
    const [addressID, value] = mailout.send.mock.calls[0]
    expect(addressID).toBe(ALIAS.id)
    expect(value.request_key).toMatch(/^[0-9a-f-]{36}$/)
    expect(value.draft).toEqual({
      recipient: 'friend@example.com', subject: '你好',
      body: { format: 'text', source: '正文内容' }, attachments: [],
    })
    // Retained envelope, result actions, no resubmit path.
    expect(screen.getByText('friend@example.com')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改后重试/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /发送邮件/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /查看发送结果/ }))
    await waitFor(() => expect(mailout.query).toHaveBeenCalledWith(ALIAS.id, value.request_key))
    expect(mailout.send).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /写新邮件/ }))
    expect(await screen.findByText('撰写邮件')).toBeInTheDocument()
    expect(recipient()).toHaveValue('friend@example.com') // email input trims; recipient retained
    expect(subject()).toHaveValue('')
    expect(body()).toHaveValue('')
  })

  it('unknown outcome locks resubmission: query-only, never auto-retried', async () => {
    sendAnswers('unknown', { retryable: false })
    queryAnswers('unknown', { retryable: false })
    renderComposer()
    fillDraft()
    fireEvent.click(sendButton())
    expect(await screen.findByText('发送结果待确认')).toBeInTheDocument()
    expect(screen.getByText('发送结果尚未确认。请查询原结果，不要重复发送。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改后重试/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /写新邮件/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /发送邮件|重新发送/ })).not.toBeInTheDocument()
    const key = mailout.send.mock.calls[0][1].request_key
    expect(screen.getByText(key)).toBeInTheDocument()
    expect(screen.getByText(/结果未知时不会自动重发/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /查看发送结果/ }))
    await waitFor(() => expect(mailout.query).toHaveBeenCalledWith(ALIAS.id, key))
    expect(await screen.findByText('发送结果待确认')).toBeInTheDocument()
    expect(mailout.send).toHaveBeenCalledTimes(1)
  })

  it('not_sent outcome keeps the draft and retries only on explicit edit + resend', async () => {
    sendAnswers('not_sent', { retryable: true })
    renderComposer()
    fillDraft()
    fireEvent.click(sendButton())
    expect(await screen.findByText('这封邮件尚未发送')).toBeInTheDocument()
    expect(screen.getByText(/草稿和附件仍在当前窗口/)).toBeInTheDocument()
    expect(mailout.send).toHaveBeenCalledTimes(1)
    const firstKey = mailout.send.mock.calls[0][1].request_key

    sendAnswers('accepted')
    fireEvent.click(screen.getByRole('button', { name: /修改后重试/ }))
    expect(await screen.findByText('修改邮件')).toBeInTheDocument()
    expect(screen.getByText(/上次邮件未发送成功。修改后点击「重新发送」才会提交新请求。/)).toBeInTheDocument()
    expect(body()).toHaveValue('正文内容')
    expect(mailout.send).toHaveBeenCalledTimes(1)

    fireEvent.change(body(), { target: { value: '改好的正文' } })
    fireEvent.click(screen.getByRole('button', { name: /重新发送/ }))
    expect(await screen.findByText('邮件已提交')).toBeInTheDocument()
    expect(mailout.send).toHaveBeenCalledTimes(2)
    const second = mailout.send.mock.calls[1][1]
    expect(second.request_key).not.toBe(firstKey)
    expect(second.draft.body).toEqual({ format: 'text', source: '改好的正文' })
  })

  it('a thrown not_sent error is retryable; a thrown unknown error is not', async () => {
    mailout.send.mockRejectedValueOnce(
      new ControlError('transport', 'NET_DOWN', 'network down', { outcome: 'not_sent' }))
    const first = renderComposer()
    fillDraft()
    fireEvent.click(sendButton())
    expect(await screen.findByText('这封邮件尚未发送')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /修改后重试/ })).toBeEnabled()
    first.unmount()
    window.localStorage.clear()

    mailout.send.mockRejectedValueOnce(new Error('boom'))
    renderComposer()
    fillDraft()
    fireEvent.click(sendButton())
    expect(await screen.findByText('发送结果待确认')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改后重试/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /写新邮件/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /查看发送结果/ })).toBeEnabled()
    expect(mailout.send).toHaveBeenCalledTimes(2)
  })

  it('rejected with retryable=false offers query only', async () => {
    sendAnswers('rejected', { retryable: false, code: 'APPLE_MAIL_REJECTED' })
    renderComposer()
    fillDraft()
    fireEvent.click(sendButton())
    expect(await screen.findByText('邮件未能发送')).toBeInTheDocument()
    expect(screen.getByText(/请查询原结果，勿重复提交/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改后重试/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /写新邮件/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /查看发送结果/ })).toBeEnabled()
  })

  it('closing with unsaved content warns first; empty draft closes directly', async () => {
    const { onClose } = renderComposer()
    fireEvent.change(body(), { target: { value: '未保存' } })
    fireEvent.click(screen.getByRole('button', { name: /取消/ }))
    expect(await screen.findByText('放弃这封草稿？')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /继续编辑/ }))
    await waitFor(() => expect(screen.queryByText('放弃这封草稿？')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /取消/ }))
    fireEvent.click(await screen.findByRole('button', { name: /放弃草稿/ }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('empty draft cancel closes without a warning', () => {
    const { onClose } = renderComposer()
    fireEvent.click(screen.getByRole('button', { name: /取消/ }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('放弃这封草稿？')).not.toBeInTheDocument()
  })

  it('adds and removes an attachment, then sends its bytes on the wire', async () => {
    renderComposer()
    fillDraft()
    const input = document.querySelectorAll('input[type="file"]')[0]
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' })
    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByText('note.txt')).toBeInTheDocument()
    expect(screen.getByText('5 B')).toBeInTheDocument()
    expect(screen.getByText(/1 \/ 10 个附件/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '移除 note.txt' }))
    await waitFor(() => expect(screen.queryByText('note.txt')).not.toBeInTheDocument())
    expect(screen.getByText('可拖入文件，或粘贴图片')).toBeInTheDocument()

    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByText('note.txt')).toBeInTheDocument()
    fireEvent.click(sendButton())
    expect(await screen.findByText('邮件已提交')).toBeInTheDocument()
    expect(mailout.send.mock.calls[0][1].draft.attachments).toEqual([{
      filename: 'note.txt', media_type: 'text/plain', content_id: '', inline: false,
      bytes: Uint8Array.from([104, 101, 108, 108, 111]),
    }])
    expect(screen.getByText(/1 个附件 · 5 B/)).toBeInTheDocument()
  })

  it('recovers a prior submission by querying it, never by resending', async () => {
    window.localStorage.setItem(
      compositionStorageKey(BASE_PATH, ALIAS.id),
      JSON.stringify({ version: 1, address_id: ALIAS.id, submission_key: 'prior-key-1' }),
    )
    renderComposer()
    expect(await screen.findByText('邮件已提交')).toBeInTheDocument()
    expect(mailout.query).toHaveBeenCalledWith(ALIAS.id, 'prior-key-1')
    expect(mailout.send).not.toHaveBeenCalled()
    expect(screen.getByText(/这是上次发送的记录。为保护隐私，正文和附件未保存在浏览器中。/)).toBeInTheDocument()
    expect(screen.getByText('prior-key-1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /写新邮件/ })).toBeEnabled()
  })
})
