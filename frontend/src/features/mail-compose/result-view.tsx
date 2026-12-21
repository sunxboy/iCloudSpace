import { Check, Clock3, CircleAlert, LoaderCircle } from 'lucide-react'
import { sizeLabel } from './model'
import type { MailComposerState } from './use-mail-composer'

/** Send-result view: outcome headline, retained envelope (only when this
 * window still holds the draft) and the privacy note for restored records. */
export function ResultView({ composer }: { composer: MailComposerState }) {
  const { draft, receipt, composition, draftRetained, refs } = composer
  const { busy, checking, result } = composer.view
  return <div key="result" className="composer-result-view composer-view-enter">
    <section ref={refs.resultPanel} tabIndex={-1} className="composer-result" data-tone={result.tone} aria-label="发送结果">
      <div className="composer-result-icon" aria-hidden="true"><span key={busy || checking ? 'busy' : result.tone} className="composer-status-symbol">{busy || checking ? <LoaderCircle className="animate-spin" size={24} /> : result.tone === 'success' ? <Check className="composer-success-check" size={24} /> : receipt.submission?.outcome === 'unknown' ? <Clock3 size={24} /> : <CircleAlert size={24} />}</span></div>
      <div role="status" aria-live="polite"><h3>{result.title}</h3><p>{result.detail}</p></div>
    </section>
    {draftRetained && <div className="composer-envelope"><dl><dt>收件人</dt><dd>{draft.to}</dd><dt>主题</dt><dd>{draft.subject}</dd></dl>{draft.attachments.length > 0 && <p>{draft.attachments.length} 个附件 · {sizeLabel(draft.attachments.reduce((sum, file) => sum + file.size, 0))}</p>}</div>}
    {composition.canRetry && draftRetained && <p className="composer-help">草稿和附件仍在当前窗口。你可以先修改内容，再重新发送。</p>}
    {!draftRetained && !busy && <p className="composer-help">这是上次发送的记录。为保护隐私，正文和附件未保存在浏览器中。</p>}
  </div>
}
