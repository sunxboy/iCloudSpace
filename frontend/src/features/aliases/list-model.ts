import type { AddressMetadata as Alias, AddressGroup as Group } from '../../control/address-contracts'
import type { Account } from '../../control/contracts'

export function sourceLabel(source: Account): string {
  return source.kind === 'custom' ? '@' + source.address_suffix : source.apple?.apple_id || source.address_namespace
}

/** Keeps a previously selected account visible even when the current
 * account search page no longer contains it. */
export function accountOptionsFor(
  selectedOption: Account | null,
  selectedAccount: string,
  items: Account[] | undefined,
): Account[] {
  if (selectedOption && !items?.some(item => item.id === selectedAccount)) {
    return [selectedOption, ...(items || [])]
  }
  return items || []
}

export function accountNameFor(row: Alias, options: Account[]): string {
  if (row.source_label) return row.source_label
  const source = options.find(item => item.id === row.source_id)
  return source ? sourceLabel(source) : '查看主号'
}

export function groupNameFor(row: Alias, groups: Group[] | null | undefined): string {
  return groups?.find(group => group.id === row.group_id)?.name || '未分组'
}

export function hasAliasFilters(query: string, groupId: string, scope: string, withoutMail: boolean): boolean {
  return !!(query || groupId || scope || withoutMail)
}

export function aliasEmptyTexts(archived: boolean, hasFilters: boolean): { title: string; description: string } {
  const title = archived
    ? hasFilters ? '没有匹配的归档邮箱' : '暂无归档邮箱'
    : hasFilters ? '没有匹配的邮箱' : '还没有邮箱'
  const description = hasFilters
    ? '调整筛选条件，或重置当前视图的筛选后重试。'
    : archived
      ? '邮箱归档后会显示在这里，并保留已有历史邮件。'
      : '在主号详情中登记邮箱、同步 Apple 目录或生成自定义地址。'
  return { title, description }
}

export function allAliasesSelected(stale: boolean, aliasCount: number, selectedCount: number): boolean {
  return !stale && aliasCount > 0 && selectedCount === aliasCount
}
