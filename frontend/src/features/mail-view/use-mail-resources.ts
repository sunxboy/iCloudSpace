import { useResource } from '../../lib/hooks'
import { HttpError } from '../../transport/errors'
import type { ControlServices } from '../../control/runtime'
import type { MailMessage, MailPageQuery } from '../../mail/contracts'

export type MailClient = ControlServices['mail']

interface MailResourceInput {
  mail: MailClient
  addressID: string
  archived: boolean
  uid: number | null
  cursor: MailPageQuery
}

/** History page, extracted codes and the selected (or latest) message.
 * Operator viewing only: no consume, Seen or credential mutation. */
export function useMailResources({ mail, addressID, archived, uid, cursor }: MailResourceInput) {
  const history = useResource(
    signal => mail.messages(addressID, cursor, signal).then(response => response.result),
    [addressID, cursor.before_time, cursor.before_id],
    { keepPreviousData: true },
  )
  const codes = useResource(
    signal => mail.codes(addressID, 100, signal).then(response => response.result),
    [addressID],
    { poll: false },
  )
  const message = useResource(
    signal => archived && uid === null
      ? Promise.resolve(null)
      : uid === null
        ? mail.latest(addressID, signal).then(response => response.result.message).catch(error => {
            if (error instanceof HttpError && error.status === 404 && error.code === 'MAIL_NOT_FOUND') return null
            throw error
          })
        : mail.message(addressID, uid, signal).then(response => response.result),
    [addressID, uid, archived],
  )
  const firstHistoryUID = history.data?.items.find(item => item.uid !== null)?.uid ?? null
  const current: MailMessage | null = message.data
  const code = codes.data?.find(item => item.uid === current?.metadata.uid)?.code
  async function refresh() {
    await Promise.all([message.refresh(), history.refresh(), ...(codes.error ? [codes.refresh()] : [])])
  }
  return { history, codes, message, firstHistoryUID, current, code, refresh }
}

export function mailReaderError(errors: unknown[]): unknown {
  return errors.find(Boolean) ?? null
}

export function mailReaderReading(input: {
  messageLoading: boolean
  archived: boolean
  uid: number | null
  firstHistoryUID: number | null
  historyError: unknown
  historyLoading: boolean
  hasCurrent: boolean
}): boolean {
  const selectingArchived = input.archived && input.uid === null && input.firstHistoryUID !== null && !input.historyError
  return Boolean(input.messageLoading || selectingArchived || input.archived && input.historyLoading && !input.hasCurrent)
}

export function mailReaderEmpty(input: {
  historyLoading: boolean
  historyStale: boolean
  messageLoading: boolean
  hasCurrent: boolean
  hasHistory: boolean
  error: unknown
}): boolean {
  return !input.historyLoading && !input.historyStale && !input.messageLoading
    && !input.hasCurrent && !input.hasHistory && !input.error
}
