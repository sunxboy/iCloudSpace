import { useEffect, useRef, useState } from 'react'
import { useErrorFeedback } from '../../components/ui'
import { saveMailDownload } from '../../mail/download'
import type { MailClient } from './use-mail-resources'

/** Raw/attachment download with a single-flight guard. Failures are
 * reported once through error feedback; nothing is retried. */
export function useMailDownload(mail: MailClient, addressID: string, selectedUID: number | null | undefined) {
  const reportError = useErrorFeedback()
  const [downloadError, setDownloadError] = useState<unknown>(null)
  const [downloadPart, setDownloadPart] = useState<string | null>(null)
  const downloads = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; downloads.current?.abort() }
  }, [])
  const downloading = downloadPart !== null
  async function download(part?: string, filename?: string) {
    if (downloading) return
    const selected = selectedUID
    if (selected === null || selected === undefined) return
    const controller = new AbortController()
    downloads.current = controller
    setDownloadPart(part ?? '')
    setDownloadError(null)
    try {
      const file = part
        ? await mail.attachment(addressID, selected, part, controller.signal)
        : await mail.raw(addressID, selected, { signal: controller.signal })
      await saveMailDownload(file, filename || 'mail-' + selected + '.eml')
    } catch (error) {
      if (mounted.current && !controller.signal.aborted) reportError(error, 'read', setDownloadError)
    } finally {
      if (mounted.current) setDownloadPart(null)
    }
  }
  return { download, downloading, downloadPart, downloadError, clearDownloadError: () => setDownloadError(null) }
}
