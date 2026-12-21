import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { useControl } from '../../lib/control'
import { Composition } from '../../mail/composition'
import type { CompositionSnapshot } from '../../mail/composition'
import type { ComposerAttachment as Attachment, ComposerDraft as Draft } from '../../mail/compose-adapter'
import { safeBrowserStorage } from '../../control/client-state-handoff'
import type { ComposerIssue } from '../../mail/composer-presentation'
import { blankDraft, deriveComposerView, type Sender } from './model'
import * as draftActions from './draft-actions'
import * as submissionActions from './submission-actions'

/**
 * Composition root for the mail composer: owns all state (draft, the
 * Composition send/query store, preview, flags, focus refs) and binds the
 * draft-editing and submission actions to it. Views receive this one
 * object and render; they hold no state of their own. Deleting the hook
 * would scatter the tri-state submission fence across every view, which
 * is the complexity it hides.
 */
export function useMailComposer(alias: Sender, onClose: () => void) {
  const { mailout, basePath } = useControl()
  const mounted = useRef(true)
  const [draft, setDraft] = useState<Draft>(blankDraft)
  const draftRef = useRef(draft); draftRef.current = draft
  const [receipt, setReceipt] = useState<CompositionSnapshot>({ contextKey: '', submissionKey: '', context: null, submission: null, pending: null, contextUncertain: false, submissionNotSent: false, error: null })
  const [composition] = useState(() => new Composition(mailout, basePath, alias.id, safeBrowserStorage(() => window.localStorage), state => { if (mounted.current) setReceipt(state) }))
  const [reading, setReading] = useState(false), [previewing, setPreviewing] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [preview, setPreview] = useState<{ html: string; text: string } | null>(null)
  const [previewTab, setPreviewTab] = useState('html')
  const [draftRetained, setDraftRetained] = useState(false)
  const [editingRetry, setEditingRetry] = useState(false), [formatOptions, setFormatOptions] = useState(false)
  const [issue, setIssue] = useState<ComposerIssue | null>(null)
  const [dragging, setDragging] = useState(false)
  const [closing, setClosing] = useState(false)
  const refs = {
    editor: useRef<HTMLTextAreaElement>(null), previewPanel: useRef<HTMLDivElement>(null),
    recipient: useRef<HTMLInputElement>(null), subject: useRef<HTMLInputElement>(null),
    resultPanel: useRef<HTMLElement>(null),
    files: useRef<HTMLInputElement>(null), images: useRef<HTMLInputElement>(null),
    editorActions: useRef<HTMLDivElement>(null),
  }
  const restoreEditorFocus = useRef(false)
  const readingRef = useRef(false), previewAbort = useRef<AbortController | null>(null)
  const view = deriveComposerView(receipt, editingRetry, reading, draft, composition.canStartAnother)
  const { hasUnsavedContent, showingResult } = view

  useEffect(() => {
    if (!hasUnsavedContent) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasUnsavedContent])

  useEffect(() => {
    mounted.current = true
    void composition.recover()
    return () => { mounted.current = false; previewAbort.current?.abort() }
  }, [composition])

  useEffect(() => {
    if (!showingResult) return
    refs.resultPanel.current?.focus()
  }, [showingResult, refs.resultPanel])
  useEffect(() => {
    if (preview) refs.previewPanel.current?.focus()
    else if (restoreEditorFocus.current) { refs.editor.current?.focus(); restoreEditorFocus.current = false }
  }, [preview, refs.previewPanel, refs.editor])

  const core = {
    alias, onClose, mailout, composition, view, preview, draftRetained,
    reading, previewing, locked: view.locked,
    mounted, draftRef, readingRef, previewAbort, restoreEditorFocus,
    setDraft, setIssue, setError, setReading, setPreview, setPreviewTab,
    setPreviewing, setDraftRetained, setEditingRetry, setFormatOptions, setClosing,
    refs,
  }
  const actions = {
    requestClose: () => submissionActions.requestClose({ view, onClose, setClosing }),
    returnToEditor: () => submissionActions.returnToEditor({ restoreEditorFocus, setPreview }),
    previewMail: () => submissionActions.previewMail({
      alias, mailout, reading, previewing, mounted, draftRef, previewAbort,
      setError, setPreview, setPreviewTab, setPreviewing,
    }),
    sendDraft: (retry = false) => submissionActions.sendDraft({
      view, composition, draftRetained, hasPreview: Boolean(preview),
      mounted, draftRef, readingRef, refs,
      returnToEditor: () => submissionActions.returnToEditor({ restoreEditorFocus, setPreview }),
      ui: { setIssue, setError, setPreview, setDraftRetained, setEditingRetry },
    }, retry),
    checkResult: () => submissionActions.checkResult({ composition }),
    startRetry: () => submissionActions.startRetry({ setPreview, setError, setEditingRetry, refs }),
    newDraft: () => submissionActions.newDraft({
      composition, setDraft, setIssue, setError, setPreview,
      setDraftRetained, setEditingRetry, setFormatOptions, refs,
    }),
    changeDraft: (change: Partial<Draft>) => draftActions.changeDraft(core, change),
    insertAtCursor: (prefix: string, suffix?: string, placeholder?: string) =>
      draftActions.insertAtCursor(core, prefix, suffix, placeholder),
    addFiles: (files: File[], inline = false) => draftActions.addFiles(core, files, inline),
    pasteImages: (event: ClipboardEvent<HTMLTextAreaElement>) => draftActions.pasteImages(core, event),
    removeAttachment: (file: Attachment) => draftActions.removeAttachment(core, file),
  }

  return {
    alias, onClose, composition, receipt, draft, view,
    preview, previewTab, setPreviewTab, issue, error,
    reading, previewing, draftRetained, editingRetry,
    formatOptions, setFormatOptions, dragging, setDragging,
    closing, setClosing, refs, actions,
  }
}
export type MailComposerState = ReturnType<typeof useMailComposer>
