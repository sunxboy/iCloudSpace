// Shared local-cleanup presentation + recovery-ledger access, used by
// the shell status banner (components/) and the cleanup dialog
// (features/). Only original request identifiers are durable.
import { CleanupRecoveryLedger } from '../control/cleanup-recovery'
import type { LocalCleanupReceipt } from '../control/local-cleanup-contracts'

export const cleanupUpdatedEvent = 'icloudspace:local-cleanup-updated'
export function notifyLocalCleanup(receipt?: LocalCleanupReceipt) { window.dispatchEvent(new CustomEvent(cleanupUpdatedEvent, { detail: receipt })) }
export function cleanupLedger(basePath: string) { return new CleanupRecoveryLedger(window.localStorage, basePath) }
export function cleanupDetails(receipt: LocalCleanupReceipt): string {
  const counts = receipt.counts
  return `正文总计 ${counts.objects}，待处理 ${counts.pending}，已回收 ${counts.collected}，原已不存在 ${counts.absent}，仍被其他邮箱引用 ${counts.shared}，受保护 ${counts.protected}，待核对 ${counts.needs_review}。未领取凭据 ${counts.unacknowledged}，未决操作 ${counts.unresolved_operations}。`
}
export function cleanupTone(receipt?: LocalCleanupReceipt) {
  return receipt?.state === 'complete' ? 'success' : !receipt || receipt.state === 'blocked' ? 'warning' : 'info'
}
export function cleanupDescription(receipt: LocalCleanupReceipt): string {
  const state = { retired: '已停止访问，正在准备本地清理。', cleaning: '正在清理已确认的本地正文。', blocked: '仍有待确认或无法验证的内容，清理尚未完成。', complete: '本地清理已完成。' }[receipt.state]
  return state
}

