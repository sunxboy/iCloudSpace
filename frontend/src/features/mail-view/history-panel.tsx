import type { RefObject } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button, Loading } from '../../components/ui'
import { formatMailTime } from '../../mail/display'
import type { MailMetadata } from '../../mail/contracts'

function HistoryItem({ item, currentUID, stale, onSelect }: {
  item: MailMetadata
  currentUID: number | null | undefined
  stale: boolean
  onSelect: (uid: number) => void
}) {
  return (
    <Button
      title={item.subject || '无主题'}
      aria-pressed={currentUID === item.uid}
      variant={currentUID === item.uid ? 'secondary' : 'ghost'}
      className="mail-history-item"
      disabled={stale || item.uid === null}
      onClick={() => { if (item.uid !== null) onSelect(item.uid) }}
    >
      <span>
        <span className="mail-history-subject" title={item.subject || '无主题'}>{item.subject || '无主题'}</span>
        <small className="mail-history-meta">
          <time>{formatMailTime(item.received_at)}</time>
          <span>{item.seen ? '已取件' : '未取件'}</span>
        </small>
      </span>
    </Button>
  )
}

export function MailHistoryPanel(props: {
  items: MailMetadata[] | undefined
  refreshing: boolean
  loading: boolean
  stale: boolean
  hasError: boolean
  currentUID: number | null | undefined
  canPrev: boolean
  canNext: boolean
  listRef: RefObject<HTMLDivElement | null>
  onPrev: () => void
  onNext: () => void
  onSelect: (uid: number) => void
}) {
  return (
    <section className="mail-reader-history" aria-label="历史邮件目录">
      <header className="mail-history-header">
        <h3>历史邮件</h3>
        {props.refreshing && <small className="text-muted">正在更新…</small>}
      </header>
      <div ref={props.listRef} className="stack mail-history-list">
        {props.items?.length
          ? props.items.map(item => (
              <HistoryItem key={item.entry_id} item={item} currentUID={props.currentUID} stale={props.stale} onSelect={props.onSelect} />
            ))
          : props.loading
            ? <Loading label="正在读取邮件目录" />
            : !props.hasError
              ? <p className="text-muted">本页没有历史条目，可返回上一页查看。</p>
              : null}
      </div>
      <footer className="toolbar mail-history-pagination">
        <Button variant="secondary" size="sm" disabled={!props.canPrev || props.loading} onClick={props.onPrev}>
          <ArrowLeft size={14} />上一页
        </Button>
        <Button variant="secondary" size="sm" disabled={!props.canNext || props.loading || props.stale} onClick={props.onNext}>
          更早邮件
        </Button>
      </footer>
    </section>
  )
}
