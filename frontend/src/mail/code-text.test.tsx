// Characterization tests for readCodeText: exact six digits, and an error
// page is never decoded as an OTP.
import { describe, expect, it } from 'vitest'
import { readCodeText } from './code-text'
import { InvalidResponseError, TransportError } from '../transport/index.ts'

const plain = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain' } })

describe('readCodeText', () => {
  it('returns null for 204', async () => {
    await expect(readCodeText(new Response(null, { status: 204 }), {})).resolves.toBeNull()
  })
  it('reads exactly six digits, tolerating charset and case in Content-Type', async () => {
    const response = new Response('012345', { status: 200, headers: { 'Content-Type': 'Text/Plain; charset=utf-8' } })
    await expect(readCodeText(response, {})).resolves.toBe('012345')
  })
  it('reads digits split across chunks', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('123'))
        controller.enqueue(new TextEncoder().encode('456'))
        controller.close()
      },
    })
    const response = new Response(stream, { status: 200, headers: { 'Content-Type': 'text/plain' } })
    await expect(readCodeText(response, {})).resolves.toBe('123456')
  })
  it.each([
    ['error status with digit body', plain('123456', 500)],
    ['html error page', new Response('<html>123456</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['five digits', plain('12345')],
    ['seven digits', plain('1234567')],
    ['non-digit', plain('12345a')],
    ['empty body', plain('')],
    ['missing body', new Response(null, { status: 200, headers: { 'Content-Type': 'text/plain' } })],
  ])('rejects %s as invalid response', async (_name, response) => {
    await expect(readCodeText(response, {})).rejects.toBeInstanceOf(InvalidResponseError)
  })
  it('maps a stream failure to TransportError, aborted when the signal aborted', async () => {
    const failing = () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('boom')) } }),
      { status: 200, headers: { 'Content-Type': 'text/plain' } })
    const error = await readCodeText(failing(), {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TransportError)
    expect((error as TransportError).reason).toBe('body_read')
    const controller = new AbortController()
    controller.abort()
    const aborted = await readCodeText(failing(), {}, controller.signal).catch((e: unknown) => e)
    expect(aborted).toBeInstanceOf(TransportError)
    expect((aborted as TransportError).reason).toBe('aborted')
  })
})
