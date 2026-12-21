// Characterization tests (Cycle 13 batch C, test-first): mailDownload
// range/metadata validation and createInlineImageURL CID selection,
// size proof and raster magic checks.
import { describe, expect, it, vi } from 'vitest'
import { mailDownload, type MailAttachment, type MailDownload } from './contracts.ts'
import { createInlineImageURL } from './public-client.ts'

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader(); const chunks: Uint8Array[] = []
  for (;;) { const part = await reader.read(); if (part.done) break; chunks.push(part.value) }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let offset = 0
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
  return out
}
const raw = (body: string, headers: Record<string, string> = {}, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'message/rfc822', ...headers } })

describe('mailDownload', () => {
  it('streams a full raw body and reports byte_size/meta', async () => {
    const download = await mailDownload(raw('hello', { 'Content-Length': '5', 'X-Request-ID': 'r1' }), 'raw', { requestId: 'r1' })
    expect(download.status).toBe(200)
    expect(download.byte_size).toBe('5')
    expect(download.range).toBeNull()
    expect(download.meta).toEqual({ request_id: 'r1' })
    expect(new TextDecoder().decode(await readAll(download.stream))).toBe('hello')
  })
  it('rejects non-200/206, wrong raw media type and a stray Content-Range on 200', async () => {
    await expect(mailDownload(raw('x', {}, 404), 'raw', {})).rejects.toMatchObject({ code: 'invalid_mail_download' })
    await expect(mailDownload(new Response('x', { headers: { 'Content-Type': 'text/plain' } }), 'raw', {}))
      .rejects.toMatchObject({ code: 'invalid_mail_download' })
    await expect(mailDownload(raw('x', { 'Content-Range': 'bytes 0-0/1' }), 'raw', {}))
      .rejects.toMatchObject({ code: 'invalid_mail_download' })
  })
  it('accepts an exact 206 range and rejects mismatched requested ranges', async () => {
    const headers = { 'Content-Range': 'bytes 2-4/10', 'Content-Length': '3' }
    const download = await mailDownload(raw('cde', headers, 206), 'raw', {}, undefined, 'bytes=2-4')
    expect(download.range).toEqual({ start: '2', end: '4', total: '10' })
    expect(new TextDecoder().decode(await readAll(download.stream))).toBe('cde')
    await expect(mailDownload(raw('cde', headers, 206), 'raw', {}, undefined, 'bytes=0-4'))
      .rejects.toMatchObject({ code: 'invalid_mail_download' })
    // suffix range: last 3 of 10 is 7-9, not 2-4
    await expect(mailDownload(raw('cde', headers, 206), 'raw', {}, undefined, 'bytes=-3'))
      .rejects.toMatchObject({ code: 'invalid_mail_download' })
    const suffix = await mailDownload(raw('hij', { 'Content-Range': 'bytes 7-9/10', 'Content-Length': '3' }, 206), 'raw', {}, undefined, 'bytes=-3')
    expect(suffix.range).toEqual({ start: '7', end: '9', total: '10' })
    // 206 is raw-only and needs a requested range
    await expect(mailDownload(raw('cde', headers, 206), 'attachment', {}, undefined, 'bytes=2-4'))
      .rejects.toMatchObject({ code: 'invalid_mail_download' })
    await expect(mailDownload(raw('cde', headers, 206), 'raw', {}))
      .rejects.toMatchObject({ code: 'invalid_mail_download' })
  })
  it('errors the stream (never retries) when bytes disagree with Content-Length', async () => {
    const short = await mailDownload(raw('hi', { 'Content-Length': '5' }), 'raw', {})
    await expect(readAll(short.stream)).rejects.toMatchObject({ code: 'body_read' })
    const long = await mailDownload(raw('hello!', { 'Content-Length': '5' }), 'raw', {})
    await expect(readAll(long.stream)).rejects.toMatchObject({ code: 'body_read' })
  })
})

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
const descriptor = (over: Record<string, unknown> = {}): MailAttachment => ({
  part: '2', filename: 'x.png', media_type: 'image/png', disposition: 'inline',
  content_id: 'img1', inline: true, byte_size: String(png.length), complete: true, ...over,
} as MailAttachment)
const downloadOf = (bytes: Uint8Array, over: Partial<MailDownload> = {}): MailDownload => ({
  stream: new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } }),
  status: 200, media_type: 'image/png', byte_size: String(bytes.length), range: null, meta: {}, ...over,
})

describe('createInlineImageURL', () => {
  it('resolves exactly one complete inline raster and revokes once', async () => {
    const create = vi.fn(() => 'blob:x'); const revoke = vi.fn()
    URL.createObjectURL = create as never; URL.revokeObjectURL = revoke as never
    const load = vi.fn(async () => downloadOf(png))
    const image = await createInlineImageURL('cid:img1', [descriptor()], load)
    expect(load).toHaveBeenCalledWith('2')
    expect(image?.url).toBe('blob:x')
    image?.revoke(); image?.revoke()
    expect(revoke).toHaveBeenCalledTimes(1)
    
  })
  it('returns null without loading for duplicates, incomplete, non-inline, svg or oversize', async () => {
    const load = vi.fn(async () => downloadOf(png))
    await expect(createInlineImageURL('cid:img1', [descriptor(), descriptor()], load)).resolves.toBeNull()
    await expect(createInlineImageURL('cid:img1', [descriptor({ complete: false })], load)).resolves.toBeNull()
    await expect(createInlineImageURL('cid:img1', [descriptor({ inline: false })], load)).resolves.toBeNull()
    await expect(createInlineImageURL('cid:img1', [descriptor({ media_type: 'image/svg+xml' })], load)).resolves.toBeNull()
    await expect(createInlineImageURL('cid:img1', [descriptor()], load, 4)).resolves.toBeNull()
    await expect(createInlineImageURL('cid:other', [descriptor()], load)).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
  })
  it('rejects malformed cid as invalid input before any load', async () => {
    const load = vi.fn(async () => downloadOf(png))
    await expect(createInlineImageURL('img1', [descriptor()], load)).rejects.toMatchObject({ code: 'invalid_mail_input' })
    await expect(createInlineImageURL('cid:%E0%A4%A', [descriptor()], load)).rejects.toMatchObject({ code: 'invalid_mail_input' })
    expect(load).not.toHaveBeenCalled()
  })
  it('rejects metadata mismatch, size mismatch and wrong magic bytes', async () => {
    await expect(createInlineImageURL('cid:img1', [descriptor()], async () => downloadOf(png, { media_type: 'image/gif' })))
      .rejects.toMatchObject({ code: 'inline_image_metadata' })
    await expect(createInlineImageURL('cid:img1', [descriptor()], async () => downloadOf(png.slice(0, 5), { byte_size: String(png.length) })))
      .rejects.toMatchObject({ code: 'inline_image_size' })
    const fake = new Uint8Array(png); fake[0] = 0
    await expect(createInlineImageURL('cid:img1', [descriptor()], async () => downloadOf(fake)))
      .rejects.toMatchObject({ code: 'inline_image_type' })
  })
  it('produces an inert data document source only for opaque documents', async () => {
    URL.createObjectURL = (() => 'blob:y') as never
    const image = await createInlineImageURL('cid:img1', [descriptor()], async () => downloadOf(png), 10 << 20, { opaqueDocument: true })
    expect(image?.documentSource).toMatch(/^data:image\/png;base64,/)
  })
})
