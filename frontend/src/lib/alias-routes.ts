// Alias mailbox route paths, shared by the app shell navigation and the
// aliases feature. Pure path construction; no business requests.
export type AliasView = 'current' | 'archived'

export function aliasViewPath(view: AliasView, params = new URLSearchParams()) {
  const query = new URLSearchParams(params)
  query.delete('archived')
  const path = view === 'archived' ? '/aliases/archived' : '/aliases'
  return query.size ? `${path}?${query}` : path
}

// Sidebar folders are destinations in the current mailbox space. Filtering an
// archive by group remains available in that page's own filter controls.
export function aliasGroupPath(groupId: string, params = new URLSearchParams()) {
  const query = new URLSearchParams(params)
  query.delete('manageGroups')
  query.delete('page')
  groupId ? query.set('groupId', groupId) : query.delete('groupId')
  return aliasViewPath('current', query)
}
