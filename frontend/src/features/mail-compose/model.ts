import type { CompositionSnapshot } from '../../mail/composition'
import type { ComposerDraft as Draft } from '../../mail/compose-adapter'
import { composerHasDraft, composerResult } from '../../mail/composer-presentation'

export type Sender = { id: string; address: string }

export const blankDraft = (): Draft => ({ to: '', subject: '', text: '', body_format: 'text', attachments: [] })

export const sizeLabel = (size: number) => size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(2)} MiB` : size >= 1024 ? `${(size / 1024).toFixed(1)} KiB` : `${size} B`

/**
 * Pure derivation of what the composer shows and what it allows, from the
 * Composition snapshot plus local editing flags. This is the tri-state
 * fence in one place: a submitted operation locks editing unless an
 * explicit retry edit is in progress, and the result view replaces the
 * form whenever a submission (or a blocked recovery) exists.
 */
export function deriveComposerView(receipt: CompositionSnapshot, editingRetry: boolean, reading: boolean, draft: Draft, canStartAnother: boolean) {
  const busy = receipt.pending === 'send' || receipt.pending === 'context'
  const checking = receipt.pending === 'query'
  const submitted = Boolean(receipt.submissionKey)
  const locked = busy || submitted && !editingRetry || reading || Boolean(receipt.recoveryBlocked)
  const showingResult = (submitted || Boolean(receipt.recoveryBlocked)) && !editingRetry
  return {
    busy, checking, submitted, requestId: receipt.submissionKey, locked, showingResult,
    result: composerResult(receipt),
    canNewDraft: canStartAnother,
    hasUnsavedContent: receipt.submission?.outcome !== 'accepted' && composerHasDraft(draft),
  }
}
export type ComposerView = ReturnType<typeof deriveComposerView>
