import { Search } from 'lucide-react'
import { Button, Field, Input, Select } from '../../components/ui'
import { AnimatePresence, AnimatedSection } from '../../lib/motion'
import { sourceLabel } from './list-model'
import type { AddressGroup as Group } from '../../control/address-contracts'
import type { Account } from '../../control/contracts'

export function AliasFilterBar(props: {
  archived: boolean
  accountId: string | undefined
  queryDraft: string
  onQueryDraft: (value: string) => void
  onSearch: () => void
  onReset: () => void
  selectedAccount: string
  accountOptions: Account[]
  onSelectAccount: (value: string) => void
  showAccountSearch: boolean
  onToggleAccountSearch: () => void
  accountSearch: string
  onAccountSearch: (value: string) => void
  groupId: string
  groups: Group[]
  onChangeGroup: (value: string) => void
  withoutMail: boolean
  onWithoutMail: (value: boolean) => void
}) {
  return (
    <div>
      <form
        className="toolbar"
        style={{ alignItems: 'flex-end' }}
        role="search"
        onSubmit={event => { event.preventDefault(); props.onSearch() }}
      >
        <Field label="邮箱或用途备注">
          <Input
            style={{ width: 220, minWidth: 160, maxWidth: '100%' }}
            value={props.queryDraft}
            maxLength={200}
            placeholder="搜索邮箱地址或用途"
            onChange={event => props.onQueryDraft(event.target.value)}
          />
        </Field>
        {!props.accountId && (
          <Field label="所属主号">
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Select
                style={{ width: 175, minWidth: 0, maxWidth: '100%' }}
                value={props.selectedAccount}
                onChange={event => props.onSelectAccount(event.target.value)}
              >
                <option value="">全部主号</option>
                {props.accountOptions.map(account => (
                  <option key={account.id} value={account.id}>
                    {sourceLabel(account)}{account.display_name ? ` · ${account.display_name}` : ''}
                  </option>
                ))}
              </Select>
              <Button
                variant="secondary"
                size="icon"
                type="button"
                title="搜索更多主号"
                aria-label="搜索更多主号"
                aria-expanded={props.showAccountSearch}
                onClick={props.onToggleAccountSearch}
              >
                <Search size={14} />
              </Button>
            </div>
          </Field>
        )}
        <Field label="分组">
          <Select style={{ minWidth: 0, width: 140 }} value={props.groupId} onChange={event => props.onChangeGroup(event.target.value)}>
            <option value="">全部分组</option>
            <option value="none">未分组</option>
            {props.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </Select>
        </Field>
        <Field label="邮件">
          <Select style={{ minWidth: 0, width: 125 }} value={props.withoutMail ? 'none' : ''} onChange={event => props.onWithoutMail(event.target.value === 'none')}>
            <option value="">全部</option>
            <option value="none">{props.archived ? '无历史邮件' : '无邮件'}</option>
          </Select>
        </Field>
        <Button type="submit" variant="secondary"><Search size={15} />查询</Button>
        <Button type="button" variant="secondary" onClick={props.onReset}>重置</Button>
      </form>
      <AnimatePresence initial={false}>
        {props.showAccountSearch && !props.accountId && (
          <AnimatedSection key="account-search" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden', maxWidth: 360 }}>
            <div style={{ paddingTop: 14 }}>
              <Field label="检索主号" description="从服务端搜索主号，每次最多显示 50 个匹配项。">
                <Input value={props.accountSearch} placeholder="主号邮箱或名称" onChange={event => props.onAccountSearch(event.target.value)} />
              </Field>
            </div>
          </AnimatedSection>
        )}
      </AnimatePresence>
    </div>
  )
}
