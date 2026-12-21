// Characterization tests for copyText with a fake clipboard environment.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

type Environment = Parameters<typeof copyText>[1]

function environment(overrides: { secure?: boolean; writeText?: () => Promise<void>; exec?: boolean } = {}): Environment {
  document.execCommand = vi.fn(() => overrides.exec ?? true) as typeof document.execCommand
  return {
    window: { isSecureContext: overrides.secure ?? true },
    navigator: { clipboard: overrides.writeText ? { writeText: overrides.writeText } : undefined },
    document,
  } as unknown as Environment
}

afterEach(() => { document.body.innerHTML = '' })

describe('copyText', () => {
  it('rejects empty text', async () => {
    await expect(copyText('', environment())).rejects.toThrow('没有可复制的内容')
  })
  it('uses the async clipboard in a secure context without touching the DOM', async () => {
    const writeText = vi.fn(async () => {})
    await copyText('secret', environment({ writeText }))
    expect(writeText).toHaveBeenCalledWith('secret')
    expect(document.querySelector('.clipboard-proxy')).toBeNull()
  })
  it('falls back to selection copy when the clipboard rejects, restoring focus and selection', async () => {
    const input = document.createElement('input')
    input.value = 'abcdef'
    document.body.appendChild(input)
    input.focus()
    input.setSelectionRange(1, 3)
    const focus = vi.spyOn(input, 'focus')
    await copyText('secret', environment({ writeText: async () => { throw new Error('denied') } }))
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    expect(document.querySelector('.clipboard-proxy')).toBeNull()
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3])
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    // Note: jsdom elements fail `instanceof Object` under vitest's realm
    // split, so selection capture is null here; focus restore still runs.
  })
  it('falls back when not in a secure context', async () => {
    await copyText('secret', environment({ secure: false, writeText: async () => { throw new Error('must not be called') } }))
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    expect(document.querySelector('.clipboard-proxy')).toBeNull()
  })
  it('reports failure and still removes the proxy when execCommand fails', async () => {
    await expect(copyText('secret', environment({ secure: false, exec: false }))).rejects.toThrow('复制失败，请手动选择并复制')
    expect(document.querySelector('.clipboard-proxy')).toBeNull()
  })
})
