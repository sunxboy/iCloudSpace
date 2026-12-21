import { ArrowLeft, Eye, Send } from 'lucide-react'
import { Button } from '../../components/ui'
import type { MailComposerState } from './use-mail-composer'

/** Result-branch actions: query is always offered for a submitted
 * operation, while retry/new-draft only appear when Composition says
 * another submission is allowed (never for an unknown outcome). */
function ResultActions({ composer }: { composer: MailComposerState }) {
  const { closing, draftRetained, composition, actions } = composer
  const { busy, checking, submitted, canNewDraft } = composer.view
  return <>
    {submitted && <Button variant={canNewDraft ? 'outline' : 'default'} disabled={busy || checking || closing} loading={checking} loadingLabel="正在查询…" onClick={() => void actions.checkResult()}>查看发送结果</Button>}
    {canNewDraft && (composition.canRetry && draftRetained ? <Button disabled={closing} onClick={actions.startRetry}>修改后重试</Button> : <Button disabled={closing} onClick={actions.newDraft}>写新邮件</Button>)}
  </>
}

function WritingActions({ composer }: { composer: MailComposerState }) {
  const { preview, reading, previewing, closing, editingRetry, receipt, composition, actions } = composer
  const { busy, checking } = composer.view
  return <>
    {!preview && <Button variant="outline" disabled={reading || previewing || closing} loading={previewing} loadingLabel="生成预览…" onClick={() => void actions.previewMail()}><Eye size={15} />预览</Button>}
    <Button className="composer-send-action" disabled={closing || busy || checking || reading || receipt.recoveryBlocked || editingRetry && !composition.canRetry} loading={busy} loadingLabel="正在发送…" onClick={() => void actions.sendDraft(editingRetry)}><Send size={15} />{editingRetry ? '重新发送' : '发送邮件'}</Button>
  </>
}

/** Dialog footer: back/cancel on the left, view actions on the right. */
export function ComposerFooter({ composer }: { composer: MailComposerState }) {
  const { preview, reading, actions } = composer
  const { busy, showingResult } = composer.view
  return <>
    <div className="composer-footer-start">{preview ? <Button variant="ghost" onClick={actions.returnToEditor}><ArrowLeft size={15} />继续编辑</Button> : <Button variant="ghost" disabled={busy || reading} onClick={actions.requestClose}>{showingResult ? '关闭' : '取消'}</Button>}</div>
    <div className="composer-footer-actions">
      {showingResult ? <ResultActions composer={composer} /> : <WritingActions composer={composer} />}
    </div>
  </>
}
