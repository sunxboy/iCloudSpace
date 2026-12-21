import { Search } from 'lucide-react'
import { Button, Field, Input, Select } from '../../components/ui'
import { AnimatePresence, AnimatedSection } from '../../lib/motion'
import { sourceLabel } from './list-model'
import type { AddressGroup as Group } from '../../control/address-contracts'
import type { Account } from '../../control/contracts'

/** Free-text search slice, consumed by the search field + form. */
export interface AliasSearchFilter {
  queryDraft: string
  onQueryDraft: (value: string) => void
  onSearch: () => void
  onReset: () => void
}
/** Account filter slice: select + expandable server search. Hidden
 * entirely when the list is embedded under one account. */
export interface AliasAccountFilter {
  accountId: string | undefined
  selectedAccount: string
  accountOptions: Account[]
  onSelectAccount: (value: string) => void
  showAccountSearch: boolean
  onToggleAccountSearch: () => void
  accountSearch: string
  onAccountSearch: (value: string) => void
}
/** Group / mail-presence filter slice. */
export interface AliasGroupFilter {
  groupId: string
  groups: Group[]
  onChangeGroup: (value: string) => void
  withoutMail: boolean
  onWithoutMail: (value: boolean) => void
}

function AccountFilterField({ account }: { account: AliasAccountFilter }) {
  if (account.accountId) return null
  return (
    <Field label="所属主号">
      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <Select
          style={{ width: 175, minWidth: 0, maxWidth: '100%' }}
          value={account.selectedAccount}
          onChange={event => account.onSelectAccount(event.target.value)}
        >
          <option value="">全部主号</option>
          {account.accountOptions.map(option => (
            <option key={option.id} value={option.id}>
              {sourceLabel(option)}{option.display_name ? ` · ${option.display_name}` : ''}
            </option>
          ))}
        </Select>
        <Button
          variant="secondary"
          size="icon"
          type="button"
          title="搜索更多主号"
          aria-label="搜索更多主号"
          aria-expanded={account.showAccountSearch}
          onClick={account.onToggleAccountSearch}
        >
          <Search size={14} />
        </Button>
      </div>
    </Field>
  )
}

function AccountSearchSection({ account }: { account: AliasAccountFilter }) {
  return (
    <AnimatePresence initial={false}>
      {account.showAccountSearch && !account.accountId && (
        <AnimatedSection key="account-search" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden', maxWidth: 360 }}>
          <div style={{ paddingTop: 14 }}>
            <Field label="检索主号" description="从服务端搜索主号，每次最多显示 50 个匹配项。">
              <Input value={account.accountSearch} placeholder="主号邮箱或名称" onChange={event => account.onAccountSearch(event.target.value)} />
            </Field>
          </div>
        </AnimatedSection>
      )}
    </AnimatePresence>
  )
}

function GroupMailFields({ filters, archived }: { filters: AliasGroupFilter; archived: boolean }) {
  return <>
    <Field label="分组">
      <Select style={{ minWidth: 0, width: 140 }} value={filters.groupId} onChange={event => filters.onChangeGroup(event.target.value)}>
        <option value="">全部分组</option>
        <option value="none">未分组</option>
        {filters.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </Select>
    </Field>
    <Field label="邮件">
      <Select style={{ minWidth: 0, width: 125 }} value={filters.withoutMail ? 'none' : ''} onChange={event => filters.onWithoutMail(event.target.value === 'none')}>
        <option value="">全部</option>
        <option value="none">{archived ? '无历史邮件' : '无邮件'}</option>
      </Select>
    </Field>
  </>
}

export function AliasFilterBar({ archived, search, account, filters }: {
  archived: boolean
  search: AliasSearchFilter
  account: AliasAccountFilter
  filters: AliasGroupFilter
}) {
  return (
    <div>
      <form
        className="toolbar"
        style={{ alignItems: 'flex-end' }}
        role="search"
        onSubmit={event => { event.preventDefault(); search.onSearch() }}
      >
        <Field label="邮箱或用途备注">
          <Input
            style={{ width: 220, minWidth: 160, maxWidth: '100%' }}
            value={search.queryDraft}
            maxLength={200}
            placeholder="搜索邮箱地址或用途"
            onChange={event => search.onQueryDraft(event.target.value)}
          />
        </Field>
        <AccountFilterField account={account} />
        <GroupMailFields filters={filters} archived={archived} />
        <Button type="submit" variant="secondary"><Search size={15} />查询</Button>
        <Button type="button" variant="secondary" onClick={search.onReset}>重置</Button>
      </form>
      <AccountSearchSection account={account} />
    </div>
  )
}
