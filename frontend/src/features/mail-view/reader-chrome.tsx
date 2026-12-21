import { Download } from 'lucide-react'
import { Button, Empty, Loading } from '../../components/ui'
import type { MailMetadata } from '../../mail/contracts'

export function MailReaderToolbar(props: {
  archived: boolean
  hasHistory: boolean
  listOpen: boolean
  onToggleList: () => void
}) {
  return (
    <div className="mail-reader-toolbar">
      <p className="section-note">{props.archived ? '归档后已保存的历史内容仍可查看。' : ''}查看与下载不会消费邮件或标记已读。</p>
      {props.hasHistory && (
        <Button variant="secondary" size="sm" className="mail-history-toggle" aria-expanded={props.listOpen} onClick={props.onToggleList}>
          {props.listOpen ? '返回邮件正文' : '查看历史目录'}
        </Button>
      )}
    </div>
  )
}

export function MailPrimaryActions(props: {
  archived: boolean
  uid: number | null
  hasCurrent: boolean
  currentUID: number | null | undefined
  rawState: MailMetadata['raw_state'] | undefined
  downloading: boolean
  downloadPart: string | null
  onLatest: () => void
  onDownloadRaw: () => void
}) {
  if (!props.hasCurrent && (props.archived || props.uid === null)) return null
  return (
    <div className="detail-primary-actions mail-reader-actions">
      {!props.archived && (
        <Button variant={props.uid === null ? 'default' : 'secondary'} onClick={props.onLatest}>最新邮件</Button>
      )}
      {props.currentUID != null && (
        <Button
          variant="secondary"
          disabled={props.downloading || props.rawState !== 'available'}
          loading={props.downloadPart === ''}
          loadingLabel="正在下载…"
          onClick={props.onDownloadRaw}
        >
          <Download size={14} />下载原始邮件
        </Button>
      )}
    </div>
  )
}

export function MailReaderFallback(props: {
  empty: boolean
  archived: boolean
  hasError: boolean
  hasHistory: boolean
  historyLoading: boolean
  historyStale: boolean
  firstHistoryUID: number | null
  onSelectFirst: (uid: number) => void
}) {
  if (props.empty) {
    return (
      <div className="mail-reader-empty">
        <Empty
          title={props.archived ? '没有保留的历史邮件' : '当前没有可展示的邮件'}
          description={props.archived ? '此邮箱已归档，当前没有保留的历史邮件。' : '同步完成后可刷新查看。查看不会消费邮件或标记已读。'}
        />
      </div>
    )
  }
  if (!props.hasError && props.hasHistory) {
    return (
      <Empty
        compact
        title={props.archived ? '请选择历史邮件' : '查看已同步邮件'}
        description="从历史目录选择一封邮件，或直接打开最近一封。"
        action={props.firstHistoryUID !== null && (
          <Button variant="secondary" disabled={props.historyStale} onClick={() => props.onSelectFirst(props.firstHistoryUID!)}>查看最近一封邮件</Button>
        )}
      />
    )
  }
  if (!props.hasError && props.historyLoading) return <Loading label="正在读取邮件目录" />
  return null
}
