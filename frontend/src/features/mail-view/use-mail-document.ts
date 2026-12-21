import { useEffect, useState } from 'react'
import { buildMailDocument } from '../../mail/display'
import { createInlineImageURL } from '../../mail/public-client'
import type { MailDocument } from '../../mail/display'
import type { MailMessage } from '../../mail/contracts'
import type { MailClient } from './use-mail-resources'

/** Builds the isolated HTML document, resolving inline images through
 * the operator attachment read. Revokes object URLs on cleanup. */
export function useMailDocument(mail: MailClient, addressID: string, current: MailMessage | null) {
  const [documentHTML, setDocumentHTML] = useState<string | null>(null)
  const [frameError, setFrameError] = useState<unknown>(null)
  useEffect(() => {
    let active = true
    let frame: MailDocument | null = null
    const controller = new AbortController()
    setDocumentHTML(null)
    setFrameError(null)
    if (current) {
      void buildMailDocument(current.html, cid => current.metadata.uid === null
        ? Promise.resolve(null)
        : createInlineImageURL(cid, current.attachments, part => mail.attachment(addressID, current.metadata.uid!, part, controller.signal), 10 << 20, { opaqueDocument: true }))
        .then(result => {
          frame = result
          if (active) setDocumentHTML(result.html)
          else result.revoke()
        })
        .catch(error => { if (active) setFrameError(error) })
    }
    return () => { active = false; controller.abort(); frame?.revoke() }
  }, [mail, addressID, current])
  return { documentHTML, frameError }
}
