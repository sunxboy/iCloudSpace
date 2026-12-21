import { Mail } from 'lucide-react'
import { Alert, Badge, Button, Modal } from '../components/ui'
import { useMailComposer } from './mail-compose/use-mail-composer'
import type { Sender } from './mail-compose/model'
import { ComposerSurface } from './mail-compose/surface'
import { ComposerFooter } from './mail-compose/footer'
import { ResultView } from './mail-compose/result-view'
import { PreviewView } from './mail-compose/preview-view'
import { WritingView } from './mail-compose/writing-view'
import { ComposerDetails } from './mail-compose/details'

/**
 * Mail composer dialog. State and the send/query tri-state live in
 * useMailComposer; this shell only picks the view (writing / preview /
 * result), the dialog title and the close-with-unsaved warning.
 */
export function MailComposer({ alias, onClose }: { alias: Sender; onClose: () => void }) {
  const composer = useMailComposer(alias, onClose)
  const { preview, reading, closing, setClosing, editingRetry, actions } = composer
  const { busy, submitted, showingResult } = composer.view
  return <Modal open onOpenChange={open => { if (!open && !busy && !reading) { if (preview) actions.returnToEditor(); else actions.requestClose() } }} title={showingResult ? '发送状态' : preview ? '预览邮件' : editingRetry ? '修改邮件' : '撰写邮件'} description={showingResult ? '查看这封邮件的处理结果' : '收件人将看到下方隐私邮箱作为发件人'} wide className="mail-composer-dialog" bodyClassName="mail-composer-body" footer={<ComposerFooter composer={composer} />}>
    <ComposerSurface view={showingResult ? 'result' : preview ? 'preview' : 'writing'}>
      <div className="composer-sender"><Mail size={15} aria-hidden="true" /><span>发件人</span><strong>{alias.address}</strong><Badge>隐私邮箱</Badge></div>
      {closing && <Alert tone="warning" attention="focus" title="放弃这封草稿？" actions={<><Button size="sm" onClick={() => setClosing(false)}>{showingResult ? '返回发送状态' : '继续编辑'}</Button><Button size="sm" variant="outline" className="alert-discard-action" onClick={onClose}>放弃草稿</Button></>}>
        关闭后，当前草稿的收件人、正文和附件不会保留。{submitted && '已提交的发送记录仍可查询。'}
      </Alert>}

      {showingResult ? <ResultView composer={composer} /> : preview ? <PreviewView composer={composer} /> : <WritingView composer={composer} />}

      <ComposerDetails composer={composer} />
    </ComposerSurface>
  </Modal>
}
