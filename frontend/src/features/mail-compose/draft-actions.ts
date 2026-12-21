import type { ClipboardEvent, Dispatch, RefObject, SetStateAction } from 'react'
import { validateMailAttachments } from '../../mail/draft-content.js'
import type { ComposerAttachment as Attachment, ComposerDraft as Draft } from '../../mail/compose-adapter'
import type { ComposerIssue } from '../../mail/composer-presentation'

/** The slice of composer state draft editing needs; the hook owns the
 * state, these actions own the editing rules (attachment validation,
 * inline-image insertion, cursor placement). */
export interface DraftCore {
  locked: boolean
  mounted: RefObject<boolean>
  draftRef: RefObject<Draft>
  readingRef: RefObject<boolean>
  setDraft: Dispatch<SetStateAction<Draft>>
  setIssue: Dispatch<SetStateAction<ComposerIssue | null>>
  setError: Dispatch<SetStateAction<unknown>>
  setReading: Dispatch<SetStateAction<boolean>>
  refs: {
    editor: RefObject<HTMLTextAreaElement | null>
    editorActions: RefObject<HTMLDivElement | null>
  }
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'))
    reader.readAsDataURL(file)
  })
}
const focusAttachmentButton = (core: DraftCore) =>
  core.refs.editorActions.current?.querySelector<HTMLButtonElement>('[data-composer-attach]')?.focus()

export function changeDraft(core: DraftCore, change: Partial<Draft>) {
  core.setDraft(current => ({ ...current, ...change })); core.setIssue(null)
}

export function insertAtCursor(core: DraftCore, prefix: string, suffix = '', placeholder = '内容', source = core.draftRef.current) {
  const start = core.refs.editor.current?.selectionStart ?? source.text.length, end = core.refs.editor.current?.selectionEnd ?? start
  const text = source.text.slice(start, end) || placeholder
  core.setDraft({ ...source, text: source.text.slice(0, start) + prefix + text + suffix + source.text.slice(end) })
  requestAnimationFrame(() => { core.refs.editor.current?.focus(); core.refs.editor.current?.setSelectionRange(start + prefix.length, start + prefix.length + text.length) })
}

export async function addFiles(core: DraftCore, files: File[], inline = false) {
  if (core.locked || core.readingRef.current || !files.length) return
  const pending = files.map(file => ({ key: crypto.randomUUID(), filename: file.name, size: file.size,
    content_type: file.type.split(';')[0] || 'application/octet-stream', content_id: inline ? `img-${crypto.randomUUID()}@icloudspace.local` : '', file }))
  const invalid = validateMailAttachments([...core.draftRef.current.attachments, ...pending])
  if (invalid) { core.setError(new Error(invalid)); return }
  core.readingRef.current = true; core.setReading(true); core.setError(null); core.setIssue(null)
  try {
    const ready = await Promise.all(pending.map(async ({ file, ...entry }) => ({ ...entry, data: await readBase64(file) })))
    if (!core.mounted.current) return
    const next: Draft = { ...core.draftRef.current, attachments: [...core.draftRef.current.attachments, ...ready], body_format: inline && core.draftRef.current.body_format === 'text' ? 'markdown' : core.draftRef.current.body_format }
    if (inline) insertAtCursor(core, ready.map(file => next.body_format === 'html' ? '<p><img src="cid:' + file.content_id + '" alt="图片"></p>' : '\n![图片](cid:' + file.content_id + ')\n').join(''), '', '', next)
    else { core.setDraft(next); requestAnimationFrame(() => focusAttachmentButton(core)) }
  } catch (failure) { if (core.mounted.current) core.setError(failure) }
  finally { core.readingRef.current = false; if (core.mounted.current) core.setReading(false) }
}

export function pasteImages(core: DraftCore, event: ClipboardEvent<HTMLTextAreaElement>) {
  const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
  if (images.length && !core.locked) { event.preventDefault(); void addFiles(core, images, true) }
}

export function removeAttachment(core: DraftCore, file: Attachment) {
  if (core.locked) return
  core.setIssue(null)
  focusAttachmentButton(core)
  core.setDraft(current => ({ ...current, attachments: current.attachments.filter(item => item.key !== file.key),
    text: file.content_id ? current.text.replaceAll('\n![图片](cid:' + file.content_id + ')\n', '').replaceAll('<p><img src="cid:' + file.content_id + '" alt="图片"></p>', '') : current.text }))
}
