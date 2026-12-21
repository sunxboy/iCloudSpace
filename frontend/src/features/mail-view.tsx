import { useEffect, useRef, useState } from 'react'
import { useControl } from '../lib/control'
import { Alert, Button, Loading, Sheet } from '../components/ui'
import { RefreshButton } from '../components/refresh-button'
import type { MailPageQuery } from '../mail/contracts'
import { mailReaderEmpty, mailReaderError, mailReaderReading, useMailResources } from './mail-view/use-mail-resources'
import { useMailDocument } from './mail-view/use-mail-document'
import { useMailDownload } from './mail-view/use-mail-download'
import { MailHistoryPanel } from './mail-view/history-panel'
import { MailMessagePanel } from './mail-view/message-panel'
import { MailPrimaryActions, MailReaderFallback, MailReaderToolbar } from './mail-view/reader-chrome'

/** Operator viewing has no public credential reveal, consume or Seen mutation. */
export function MailViewer({ addressID, address, archived = false, onClose }: { addressID: string; address: string; archived?: boolean; onClose: () => void }) {
  const { mail } = useControl()
  const [cursor, setCursor] = useState<MailPageQuery>({ limit: 20 })
  const [pages, setPages] = useState<MailPageQuery[]>([])
  const [uid, setUID] = useState<number | null>(null)
  const [showList, setShowList] = useState(false)
  const [tab, setTab] = useState('html')
  const historyList = useRef<HTMLDivElement | null>(null)
  const messageContent = useRef<HTMLDivElement | null>(null)
  const { history, codes, message, firstHistoryUID, current, code, refresh } =
    useMailResources({ mail, addressID, archived, uid, cursor })
  const { documentHTML, frameError } = useMailDocument(mail, addressID, current)
  const { download, downloading, downloadPart, downloadError, clearDownloadError } =
    useMailDownload(mail, addressID, current?.metadata.uid)
  useEffect(() => {
    if (archived && uid === null && firstHistoryUID !== null && !history.loading && !history.stale && !history.error) {
      setUID(firstHistoryUID)
    }
  }, [archived, uid, firstHistoryUID, history.loading, history.stale, history.error])
  useEffect(() => { if (historyList.current) historyList.current.scrollTop = 0 }, [addressID, cursor.before_time, cursor.before_id])
  useEffect(() => { if (messageContent.current) messageContent.current.scrollTop = 0 }, [addressID, uid, tab])
  const hasHistory = Boolean(history.data?.items.length || pages.length)
  const error = mailReaderError([downloadError, frameError, message.error, history.error, codes.error])
  const reading = mailReaderReading({
    messageLoading: message.loading, archived, uid, firstHistoryUID,
    historyError: history.error, historyLoading: history.loading, hasCurrent: Boolean(current),
  })
  const empty = mailReaderEmpty({
    historyLoading: history.loading, historyStale: history.stale, messageLoading: message.loading,
    hasCurrent: Boolean(current), hasHistory, error,
  })
  const listOpen = hasHistory && showList
  const refreshPending = message.refreshing || history.refreshing || codes.manualRefreshing
  function selectMessage(selected: number) {
    setUID(selected)
    setTab('html')
    setShowList(false)
    clearDownloadError()
  }
  function selectLatest() {
    setUID(null)
    setTab('html')
    setShowList(false)
    clearDownloadError()
  }
  function prevPage() {
    setCursor(pages[pages.length - 1])
    setPages(pages.slice(0, -1))
  }
  function nextPage() {
    if (history.data?.next_time && history.data.next_id) {
      setPages([...pages, cursor])
      setCursor({ limit: 20, before_time: history.data.next_time, before_id: history.data.next_id })
    }
  }
  const footer = (
    <>
      <Button variant="secondary" onClick={onClose}>关闭</Button>
      <RefreshButton variant="secondary" pending={refreshPending} onRefresh={refresh}>刷新</RefreshButton>
    </>
  )
  return (
    <Sheet
      open
      wide
      className="mail-reader-sheet"
      bodyClassName="mail-reader-body"
      title={archived ? '归档历史邮件' : '查看邮件'}
      description={address}
      onOpenChange={open => { if (!open) onClose() }}
      footer={footer}
    >
      <div className="stack mailbox-detail" data-history={hasHistory} data-empty={empty} data-list-open={listOpen}>
        <MailReaderToolbar archived={archived} hasHistory={hasHistory} listOpen={listOpen} onToggleList={() => setShowList(!showList)} />
        {error ? (
          <Alert error={error} context="read">
            <RefreshButton variant="outline" size="sm" pending={refreshPending} onRefresh={refresh}>重新读取</RefreshButton>
          </Alert>
        ) : null}
        <MailPrimaryActions
          archived={archived}
          uid={uid}
          hasCurrent={Boolean(current)}
          currentUID={current?.metadata.uid}
          rawState={current?.metadata.raw_state}
          downloading={downloading}
          downloadPart={downloadPart}
          onLatest={selectLatest}
          onDownloadRaw={() => void download()}
        />
        <div className="mail-reader-layout" data-history={hasHistory} data-empty={empty} data-list-open={listOpen}>
          {hasHistory && (
            <MailHistoryPanel
              items={history.data?.items}
              refreshing={history.refreshing}
              loading={history.loading}
              stale={history.stale}
              hasError={Boolean(history.error)}
              currentUID={current?.metadata.uid}
              canPrev={pages.length > 0}
              canNext={Boolean(history.data?.more)}
              listRef={historyList}
              onPrev={prevPage}
              onNext={nextPage}
              onSelect={selectMessage}
            />
          )}
          <div ref={messageContent} className="stack mail-reader-content" role="region" aria-label="邮件正文" tabIndex={0}>
            {reading
              ? <Loading label={archived && !hasHistory ? '正在读取历史目录' : '正在读取正文'} />
              : current
                ? (
                  <MailMessagePanel
                    current={current}
                    address={address}
                    code={code}
                    codesLoading={codes.loading}
                    tab={tab}
                    onTab={setTab}
                    documentHTML={documentHTML}
                    frameError={frameError}
                    downloading={downloading}
                    downloadPart={downloadPart}
                    onDownload={(part, filename) => void download(part, filename)}
                  />
                )
                : (
                  <MailReaderFallback
                    empty={empty}
                    archived={archived}
                    hasError={Boolean(error)}
                    hasHistory={hasHistory}
                    historyLoading={history.loading}
                    historyStale={history.stale}
                    firstHistoryUID={firstHistoryUID}
                    onSelectFirst={selectMessage}
                  />
                )}
          </div>
        </div>
      </div>
    </Sheet>
  )
}
