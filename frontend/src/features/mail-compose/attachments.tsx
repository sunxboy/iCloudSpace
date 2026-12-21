import { Paperclip, X } from 'lucide-react'
import { AnimatePresence, AnimatedSection } from '../../lib/motion'
import { Button } from '../../components/ui'
import { sizeLabel } from './model'
import type { MailComposerState } from './use-mail-composer'

/** Attachment chips shared by the writing and preview views; removal is
 * only offered while editing (never in preview or on the result view). */
export function AttachmentList({ composer, showRemove }: { composer: MailComposerState; showRemove: boolean }) {
  const { draft, view, actions } = composer
  return <div className="composer-file-list" aria-label="邮件附件"><AnimatePresence initial={false}>{draft.attachments.map(file => <AnimatedSection className="composer-file-motion" key={file.key} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}><div className="composer-file">
    {file.content_id ? <img className="composer-thumbnail" src={`data:${file.content_type};base64,${file.data}`} alt="" /> : <Paperclip size={16} />}
    <span>{file.filename}<small>{sizeLabel(file.size)}{file.content_id ? ' · 正文图片' : ''}</small></span>
    {showRemove && <Button size="icon-sm" variant="ghost" disabled={view.locked} aria-label={`移除 ${file.filename}`} onClick={() => actions.removeAttachment(file)}><X size={14} /></Button>}
  </div></AnimatedSection>)}</AnimatePresence></div>
}
