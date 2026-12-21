import { useState } from 'react'
import type { AccountRecovery, AccountRecoveryInput } from '../../control/account-recovery'
import type { CredentialsModel } from '../../control/credentials'
import { pendingKeyExports, type PendingKeyView } from './model'

/** Pending-credential delivery workflow for the account detail page.
 * Owns the modal state (open/list/more/saved/error/refresh feedback)
 * and the load / reveal / complete / acknowledge workflows, including
 * recovery-record prepare/settle around the mutating calls (complete,
 * ack) so an unknown outcome is queried, never resubmitted. The page
 * injects its run() guard, recovery-record helpers and liveness check
 * once; everything keys-specific lives here. */
export function usePendingKeys(deps: {
  accountId: string
  credentials: CredentialsModel
  run: (name: string, operation: () => Promise<void>, failure?: (error: unknown) => void, queryOnly?: boolean) => Promise<boolean>
  prepareSaved: (input: AccountRecoveryInput) => AccountRecovery
  settleSaved: (original: AccountRecovery) => void
  alive: (accountId: string) => boolean
  secretSignal: () => AbortSignal
  onAcknowledged: () => Promise<void>
}) {
  const { accountId: id, credentials, run, prepareSaved, settleSaved, alive, secretSignal, onAcknowledged } = deps
  const [open, setOpen] = useState(false)
  const [keys, setKeys] = useState<PendingKeyView[] | null>(null)
  const [more, setMore] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [refreshFeedback, setRefreshFeedback] = useState(false)

  function reset() {
    setOpen(false); setKeys(null); setMore(false); setSaved(false); setError(null); setRefreshFeedback(false)
  }
  function handleOpenChange(next: boolean, busy: string) {
    if (busy) return
    setOpen(next)
    if (!next) { setKeys(null); setSaved(false); setRefreshFeedback(false) }
  }
  async function load() {
    setOpen(true); setSaved(false); setError(null)
    await run('keys-load', async () => {
      const result = (await credentials.pending(id, { limit: 1000 })).result
      if (!alive(id)) return
      setKeys(result.items.map(delivery => ({ delivery }))); setMore(result.next_after_id !== null)
    }, setError, true)
  }
  async function reveal(full = false) {
    const selected = keys; if (!selected) return
    setSaved(false)
    await run(full ? 'keys-reveal-full' : 'keys-reveal', async () => {
      for (const entry of selected) {
        if (!alive(id)) return
        if (full) {
          if (!entry.delivery.bundle_available || entry.revoked) continue
          const original = (await credentials.revealPending(id, entry.delivery.delivery_key, secretSignal())).result
          if (!alive(id)) return
          if (original.revoked) { setKeys(previous => previous?.map(item => item.delivery.delivery_key === entry.delivery.delivery_key ? { delivery: original.delivery, apiKey: original.secret.api_key, revoked: true, links: null } : item) ?? null); continue }
          const result = (await credentials.revealPendingBundle(id, entry.delivery.delivery_key, entry.delivery.generation, secretSignal())).result
          if (alive(id)) setKeys(previous => previous?.map(item => item.delivery.delivery_key === entry.delivery.delivery_key ? { delivery: result.delivery, bundle: result.bundle, apiKey: result.bundle.api.key, links: result.links, revoked: false } : item) ?? null)
        } else {
          const result = (await credentials.revealPending(id, entry.delivery.delivery_key, secretSignal())).result
          if (alive(id)) setKeys(previous => previous?.map(item => item.delivery.delivery_key === entry.delivery.delivery_key ? { ...item, delivery: result.delivery, apiKey: result.secret.api_key, revoked: result.revoked, links: result.links } : item) ?? null)
        }
      }
    }, setError, true)
  }
  async function complete() {
    const selected = keys?.filter(entry => entry.delivery.current && !entry.delivery.deleted && entry.delivery.lifecycle === 'confirmed' && !entry.delivery.bundle_available && !entry.revoked)
    if (!selected?.length) return
    setSaved(false)
    await run('keys-complete', async () => {
      for (const entry of selected) {
        if (!alive(id)) return
        const original = prepareSaved({ kind: 'complete', source_id: id, delivery_key: entry.delivery.delivery_key, generation: entry.delivery.generation })
        const result = (await credentials.completePending(id, entry.delivery.delivery_key, entry.delivery.generation)).result
        if (alive(id)) { settleSaved(original); setKeys(previous => previous?.map(item => item.delivery.delivery_key === entry.delivery.delivery_key ? { ...item, delivery: result } : item) ?? null) }
      }
    }, setError)
  }
  async function ack() {
    if (!saved || !keys?.length || !pendingKeyExports(keys, window.location.origin).jsonl) return
    const selected = keys.filter(item => item.apiKey || item.bundle).map(item => item.delivery.delivery_key)
    if (selected.length !== keys.length) return
    await run('keys-ack', async () => {
      const original = prepareSaved({ kind: 'ack', source_id: id, delivery_keys: selected })
      await credentials.acknowledge(id, selected)
      if (!alive(id)) return
      settleSaved(original); setKeys([]); setSaved(false); await onAcknowledged()
    }, setError)
  }
  /** Apply a queried ack recovery record (querySaved in the page). */
  function applyQueryAck(original: AccountRecovery, acknowledged: boolean) {
    if (acknowledged) { settleSaved(original); setKeys([]); setSaved(false) }
    else setError(new Error('原确认仍有待核对记录，请保留凭据，不要重新提交。'))
  }
  /** Apply a queried complete recovery record (querySaved in the page). */
  function applyQueryComplete(original: AccountRecovery, item: PendingKeyView) {
    settleSaved(original); setSaved(false); setError(null); setOpen(true)
    setKeys(previous => previous?.some(entry => entry.delivery.delivery_key === item.delivery.delivery_key)
      ? previous.map(entry => entry.delivery.delivery_key === item.delivery.delivery_key ? item : entry)
      : [...(previous ?? []), item])
  }

  return {
    open, keys, more, saved, error, refreshFeedback,
    exports: pendingKeyExports(keys ?? [], window.location.origin),
    load, reveal, complete, ack, reset, handleOpenChange,
    setSaved, setRefreshFeedback, applyQueryAck, applyQueryComplete,
  }
}
