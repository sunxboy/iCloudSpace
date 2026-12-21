import { Paperclip } from 'lucide-react'
import { Alert, Badge, Button, CopyButton, Loading, Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui'
import { formatMailSize, formatMailTime, mailContentLabel } from '../../mail/display'
import type { MailMessage } from '../../mail/contracts'

function MessageHeader({ current, address }: { current: MailMessage; address: string }) {
  return (
    <section className="detail-section">
      <div className="detail-section-heading">
        <h3>{current.metadata.subject || '无主题'}</h3>
        <Badge>{current.metadata.seen ? '已取件' : '未取件'}</Badge>
      </div>
      <dl className="detail-list">
        <dt>发件人</dt>
        <dd>{current.metadata.from.map(sender => sender.name ? sender.name + ' <' + sender.address + '>' : sender.address).join(', ') || '—'}</dd>
        <dt>收件人</dt>
        <dd>{current.metadata.to.map(receiver => receiver.address).join(', ') || address}</dd>
        <dt>收件时间</dt>
        <dd>{formatMailTime(current.metadata.received_at)}</dd>
        <dt>原始内容</dt>
        <dd>{mailContentLabel(current.metadata.raw_state)}</dd>
      </dl>
    </section>
  )
}

function CodeNotice({ code, codesLoading }: { code: string | undefined; codesLoading: boolean }) {
  return (
    <div className="notice toolbar" aria-label="本封邮件验证码">
      <span className="text-muted">验证码</span>
      {code
        ? <><strong className="font-mono text-lg tracking-widest">{code}</strong><CopyButton value={code} label="复制验证码" /></>
        : <span>{codesLoading ? '读取中…' : '本封未提取到验证码'}</span>}
    </div>
  )
}

function BodyTabs(props: {
  current: MailMessage
  tab: string
  onTab: (tab: string) => void
  documentHTML: string | null
  frameError: unknown
}) {
  return (
    <>
      {!props.current.body_complete && <Alert tone="warning">当前保存的正文不完整。原始邮件可用时，可以下载核对。</Alert>}
      <Tabs value={props.tab} onValueChange={props.onTab}>
        <TabsList>
          <TabsTrigger value="html">格式化正文</TabsTrigger>
          <TabsTrigger value="text">纯文本</TabsTrigger>
        </TabsList>
        <TabsContent value="html">
          {props.documentHTML
            ? <iframe title="邮件正文" sandbox="" referrerPolicy="no-referrer" srcDoc={props.documentHTML} className="min-h-[40vh] w-full rounded-lg border bg-white" />
            : props.frameError
              ? <p className="text-muted">格式化正文未能打开，可切换纯文本或重新读取。</p>
              : <Loading label="正在准备隔离正文" />}
        </TabsContent>
        <TabsContent value="text">
          <pre className="whitespace-pre-wrap break-words">{props.current.text || '无纯文本正文'}</pre>
        </TabsContent>
      </Tabs>
    </>
  )
}

function Attachments(props: {
  current: MailMessage
  downloading: boolean
  downloadPart: string | null
  onDownload: (part?: string, filename?: string) => void
}) {
  const { current } = props
  if (current.attachments.length === 0) return null
  return (
    <section className="detail-section">
      <h3>附件</h3>
      <div className="stack">
        {current.attachments.map(part => (
          <Button
            variant="secondary"
            className="mail-attachment"
            key={part.part}
            disabled={props.downloading || !part.complete || current.metadata.uid === null || current.metadata.raw_state !== 'available'}
            loading={props.downloadPart === (part.part || 'root')}
            loadingLabel="正在下载附件…"
            onClick={() => props.onDownload(part.part || 'root', part.filename || 'attachment')}
          >
            <Paperclip size={14} />
            <span className="truncate" title={part.filename || '未命名附件'}>{part.filename || '未命名附件'}</span>
            <small title={part.byte_size + ' 字节'}>{formatMailSize(part.byte_size)}</small>
          </Button>
        ))}
      </div>
    </section>
  )
}

export function MailMessagePanel(props: {
  current: MailMessage
  address: string
  code: string | undefined
  codesLoading: boolean
  tab: string
  onTab: (tab: string) => void
  documentHTML: string | null
  frameError: unknown
  downloading: boolean
  downloadPart: string | null
  onDownload: (part?: string, filename?: string) => void
}) {
  return (
    <>
      <MessageHeader current={props.current} address={props.address} />
      <CodeNotice code={props.code} codesLoading={props.codesLoading} />
      <BodyTabs current={props.current} tab={props.tab} onTab={props.onTab} documentHTML={props.documentHTML} frameError={props.frameError} />
      <Attachments current={props.current} downloading={props.downloading} downloadPart={props.downloadPart} onDownload={props.onDownload} />
    </>
  )
}
