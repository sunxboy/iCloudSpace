import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Composition } from '../../mail/composition'
import type { MailoutModel } from '../../control/mailout'
import { mailPreviewDocument } from '../../mail/draft-content.js'
import { composerWireDraft, composerPreviewDraft } from '../../mail/compose-adapter'
import type { ComposerDraft as Draft } from '../../mail/compose-adapter'
import { composerIssue, type ComposerIssue } from '../../mail/composer-presentation'
import { blankDraft, type ComposerView, type Sender } from './model'

/** The slice of composer state submission needs. These actions are the
 * only paths that talk to Composition/mailout: send (explicit, once),
 * query (the unknown-outcome path), preview and close. Nothing here
 * retries on its own. */
export interface SubmissionCore {
  alias: Sender
  onClose: () => void
  mailout: MailoutModel
  composition: Composition
  view: ComposerView
  preview: { html: string; text: string } | null
  draftRetained: boolean
  reading: boolean
  previewing: boolean
  mounted: RefObject<boolean>
  draftRef: RefObject<Draft>
  readingRef: RefObject<boolean>
  previewAbort: RefObject<AbortController | null>
  restoreEditorFocus: RefObject<boolean>
  setDraft: Dispatch<SetStateAction<Draft>>
  setIssue: Dispatch<SetStateAction<ComposerIssue | null>>
  setError: Dispatch<SetStateAction<unknown>>
  setPreview: Dispatch<SetStateAction<{ html: string; text: string } | null>>
  setPreviewTab: Dispatch<SetStateAction<string>>
  setPreviewing: Dispatch<SetStateAction<boolean>>
  setDraftRetained: Dispatch<SetStateAction<boolean>>
  setEditingRetry: Dispatch<SetStateAction<boolean>>
  setFormatOptions: Dispatch<SetStateAction<boolean>>
  setClosing: Dispatch<SetStateAction<boolean>>
  refs: {
    recipient: RefObject<HTMLInputElement | null>
    subject: RefObject<HTMLInputElement | null>
    editor: RefObject<HTMLTextAreaElement | null>
  }
}

export function requestClose(core: SubmissionCore) {
  if (core.view.hasUnsavedContent) core.setClosing(true); else core.onClose()
}

export function returnToEditor(core: SubmissionCore) {
  core.restoreEditorFocus.current = true; core.setPreview(null)
}

export async function previewMail(core: SubmissionCore) {
  if (core.previewing || core.reading) return
  core.previewAbort.current?.abort()
  const controller = new AbortController(); core.previewAbort.current = controller
  core.setPreviewing(true); core.setError(null)
  const source = core.draftRef.current
  try {
    const response = await core.mailout.preview(core.alias.id, composerPreviewDraft(source), controller.signal)
    if (!core.mounted.current || controller.signal.aborted) return
    if (source.text !== core.draftRef.current.text || source.body_format !== core.draftRef.current.body_format) throw new Error('正文已改变，请重新预览。')
    core.setPreview({ html: mailPreviewDocument(response.result.html, source.attachments), text: response.result.text }); core.setPreviewTab(source.body_format === 'text' ? 'text' : 'html')
  } catch (failure) { if (core.mounted.current && !controller.signal.aborted) core.setError(failure) }
  finally { if (core.mounted.current) core.setPreviewing(false) }
}

export async function sendDraft(core: SubmissionCore, retry = false) {
  const { busy, checking, submitted } = core.view
  if (core.readingRef.current || busy || checking || (submitted && !retry) || retry && (!core.composition.canRetry || !core.draftRetained)) return
  const validation = composerIssue(core.draftRef.current)
  if (validation) {
    core.setIssue(validation)
    if (core.preview) returnToEditor(core)
    requestAnimationFrame(() => (validation.field === 'to' ? core.refs.recipient.current : validation.field === 'subject' ? core.refs.subject.current : core.refs.editor.current)?.focus())
    return
  }
  core.setIssue(null); core.setEditingRetry(false); core.setPreview(null)
  core.setError(null)
  core.setDraftRetained(true)
  try { await core.composition.submit(composerWireDraft(core.draftRef.current), retry); if (core.mounted.current) core.setDraftRetained(Boolean(core.composition.snapshot.submissionKey)) }
  catch (failure) { if (core.mounted.current) core.setError(failure) }
}

export async function checkResult(core: SubmissionCore) { await core.composition.querySubmission() }

export function startRetry(core: SubmissionCore) {
  core.setEditingRetry(true); core.setPreview(null); core.setError(null)
  requestAnimationFrame(() => core.refs.recipient.current?.focus())
}

export function newDraft(core: SubmissionCore) {
  if (core.composition.startAnother()) {
    core.setDraft(current => ({ ...blankDraft(), to: current.to })); core.setDraftRetained(false)
    core.setEditingRetry(false); core.setFormatOptions(false); core.setPreview(null); core.setIssue(null); core.setError(null)
    requestAnimationFrame(() => core.refs.recipient.current?.focus())
  }
}
