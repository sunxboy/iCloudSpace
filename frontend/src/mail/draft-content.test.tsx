// Characterization tests for draft-content.js (Cycle 9, test-first).
// Vitest include is src/**/*.test.tsx; no JSX is used.
import { describe, expect, it } from 'vitest'
import {
  MAX_MAIL_ATTACHMENT_BYTES, canRetryMail, mailAttachmentSize, mailDraftPayload,
  mailPreviewDocument, mailSendFeedback, validateMailAttachments, validateMailDraft,
} from './draft-content.js'

const draft = { to: 'a@example.com', subject: 'Hi', text: 'Body', body_format: 'text', attachments: [] }

describe('validateMailDraft', () => {
  it('accepts a plain draft and an attachment-only draft', () => {
    expect(validateMailDraft(draft)).toBe('')
    expect(validateMailDraft({ ...draft, text: '  ', attachments: [{ filename: 'a.txt', content_type: 'text/plain', size: 3 }] })).toBe('')
    expect(validateMailDraft({ ...draft, body_format: '' })).toBe('')
    expect(validateMailDraft({ ...draft, body_format: undefined })).toBe('')
  })
  it('rejects malformed recipients (missing dot, spaces, angle brackets, multiple)', () => {
    for (const to of ['', 'a@example', 'a b@example.com', '<a@example.com>', 'a@example.com,b@example.com', 'a@@example.com'])
      expect(validateMailDraft({ ...draft, to })).toContain('收件邮箱')
    expect(validateMailDraft({ ...draft, to: '  a@example.com  ' })).toBe('')
  })
  it('rejects blank, newline/control-bearing or over-998-byte subjects', () => {
    for (const subject of ['', '   ', 'Hi\nBcc: x@example.com', 'Hi\rthere', 'x'.repeat(999), '汉'.repeat(333)])
      expect(validateMailDraft({ ...draft, subject })).toContain('主题')
    expect(validateMailDraft({ ...draft, subject: 'x'.repeat(998) })).toBe('')
  })
  it('rejects unknown body formats', () => {
    expect(validateMailDraft({ ...draft, body_format: 'rtf' })).toContain('正文格式')
    for (const body_format of ['text', 'markdown', 'html'])
      expect(validateMailDraft({ ...draft, body_format })).toBe('')
  })
  it('rejects empty body without attachments, NUL bytes and bodies over 100 KiB', () => {
    expect(validateMailDraft({ ...draft, text: '' })).toContain('正文')
    expect(validateMailDraft({ ...draft, text: 'a\0b' })).toContain('正文')
    expect(validateMailDraft({ ...draft, text: 'x'.repeat(100 * 1024 + 1) })).toContain('正文')
    expect(validateMailDraft({ ...draft, text: 'x'.repeat(100 * 1024) })).toBe('')
  })
  it('surfaces attachment errors after draft-level checks pass', () => {
    expect(validateMailDraft({ ...draft, attachments: [{ filename: '../evil', size: 1 }] })).toContain('文件名')
  })
})

describe('validateMailAttachments / mailAttachmentSize', () => {
  it('caps count at 10 and total size at 10 MiB', () => {
    const file = { filename: 'a.txt', content_type: 'text/plain', size: 1 }
    expect(validateMailAttachments(Array.from({ length: 11 }, () => file))).toContain('最多 10 个')
    expect(validateMailAttachments([{ ...file, size: MAX_MAIL_ATTACHMENT_BYTES }])).toBe('')
    expect(validateMailAttachments([{ ...file, size: MAX_MAIL_ATTACHMENT_BYTES + 1 }])).toContain('10 MiB')
    expect(validateMailAttachments([
      { ...file, size: MAX_MAIL_ATTACHMENT_BYTES - 1 }, { ...file, filename: 'b.txt', size: 2 },
    ])).toContain('10 MiB')
  })
  it('rejects path, dot, control-char and over-255-byte filenames', () => {
    for (const filename of ['', '.', '..', 'a/b.txt', 'a\\b.txt', 'a\nb.txt', 'x'.repeat(256)])
      expect(validateMailAttachments([{ filename, size: 1 }])).toContain('文件名')
    expect(validateMailAttachments([{ name: 'from-name.txt', size: 1 }])).toBe('')
  })
  it('inline images must be supported types with unique content ids', () => {
    const img = { filename: 'a.png', content_type: 'image/png', size: 1, content_id: 'img1' }
    expect(validateMailAttachments([img])).toBe('')
    expect(validateMailAttachments([{ ...img, content_type: 'image/svg+xml' }])).toContain('正文图片仅支持')
    expect(validateMailAttachments([img, { ...img, filename: 'b.png' }])).toContain('标识重复')
    // Non-inline files may repeat names/types freely.
    expect(validateMailAttachments([{ filename: 'a.txt', size: 1 }, { filename: 'a.txt', size: 1 }])).toBe('')
  })
  it('derives size from base64 data when size is absent or invalid, honoring padding', () => {
    expect(mailAttachmentSize({ size: 7, data: 'AAAA' })).toBe(7)
    expect(mailAttachmentSize({ data: 'QUJD' })).toBe(3) // "ABC"
    expect(mailAttachmentSize({ data: 'QUI=' })).toBe(2)
    expect(mailAttachmentSize({ data: 'QQ==' })).toBe(1)
    expect(mailAttachmentSize({ size: -1, data: 'QUJD' })).toBe(3)
    expect(mailAttachmentSize({})).toBe(0)
  })
})

describe('mailDraftPayload', () => {
  it('trims to/subject/filenames, defaults format, omits absent content_id', () => {
    expect(mailDraftPayload({
      to: ' a@example.com ', subject: ' Hi ', text: undefined, body_format: '',
      attachments: [
        { filename: ' a.txt ', content_type: 'text/plain', data: 'QQ==' },
        { filename: 'b.png', content_type: 'image/png', data: 'QQ==', content_id: 'img1' },
      ],
    }, 'req-1')).toEqual({
      request_id: 'req-1', to: 'a@example.com', subject: 'Hi', text: '', body_format: 'text',
      attachments: [
        { filename: 'a.txt', content_type: 'text/plain', data: 'QQ==' },
        { filename: 'b.png', content_type: 'image/png', data: 'QQ==', content_id: 'img1' },
      ],
    })
  })
})

describe('mailPreviewDocument', () => {
  const img = { content_id: 'img 1', content_type: 'image/png', data: 'QQ==' }
  it('inlines known cid images (URI-decoded) under a locked-down CSP', () => {
    const doc = mailPreviewDocument('<img src="cid:img%201">', [img])
    expect(doc).toContain('src="data:image/png;base64,QQ=="')
    expect(doc).toContain("default-src 'none'")
  })
  it('leaves unknown cids, bad URI escapes and non-base64/unsupported images untouched', () => {
    expect(mailPreviewDocument('<img src="cid:other">', [img])).toContain('src="cid:other"')
    expect(mailPreviewDocument('<img src="cid:%E0%A4%A">', [img])).toContain('src="cid:%E0%A4%A"')
    expect(mailPreviewDocument('<img src="cid:img%201">', [{ ...img, data: 'not base64!' }])).toContain('src="cid:img%201"')
    expect(mailPreviewDocument('<img src="cid:img%201">', [{ ...img, content_type: 'image/svg+xml' }])).toContain('src="cid:img%201"')
  })
})

describe('canRetryMail / mailSendFeedback', () => {
  it('only definite non-acceptance permits retry', () => {
    expect(canRetryMail({ status: 'rejected' })).toBe(true)
    expect(canRetryMail({ status: 'not_sent' })).toBe(true)
    for (const status of ['accepted', 'unknown', 'sending', undefined])
      expect(canRetryMail({ status })).toBe(false)
    expect(canRetryMail(null)).toBe(false)
    expect(canRetryMail(undefined)).toBe(false)
  })
  it('maps accepted / known-code rejection / unknown code / unconfirmed', () => {
    expect(mailSendFeedback({ status: 'accepted' }).type).toBe('success')
    const known = mailSendFeedback({ status: 'not_sent', code: 'APPLE_RATE_LIMITED' })
    expect(known).toEqual({ type: 'error', text: 'Apple 暂时限制了发信请求。' })
    expect(mailSendFeedback({ status: 'rejected', code: 'WHATEVER' }).text).toContain('未发送成功')
    expect(mailSendFeedback({ status: 'unknown' }).type).toBe('warning')
    expect(mailSendFeedback(null).type).toBe('warning')
  })
})
