import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui'
import { AttachmentList } from './attachments'
import type { MailComposerState } from './use-mail-composer'

/** Isolated preview: envelope, HTML (sandboxed iframe) and plain-text tabs. */
export function PreviewView({ composer }: { composer: MailComposerState }) {
  const { draft, preview, previewTab, setPreviewTab, refs } = composer
  if (!preview) return null
  return <div key="preview" ref={refs.previewPanel} className="composer-preview composer-view-enter" tabIndex={-1} role="region" aria-label="邮件预览">
    <div className="composer-envelope"><dl><dt>收件人</dt><dd>{draft.to || '尚未填写'}</dd><dt>主题</dt><dd>{draft.subject || '尚未填写'}</dd></dl></div>
    <Tabs value={previewTab} onValueChange={setPreviewTab}>
      <TabsList aria-label="预览格式"><TabsTrigger value="html">邮件效果</TabsTrigger><TabsTrigger value="text">纯文本</TabsTrigger></TabsList>
      <TabsContent value="html"><iframe title="邮件正文隔离预览" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} /></TabsContent>
      <TabsContent value="text"><pre>{preview.text || '（无正文）'}</pre></TabsContent>
    </Tabs>
    <AttachmentList composer={composer} showRemove={false} /><p className="composer-help">预览不会发送邮件；外部图片不加载。</p>
  </div>
}
