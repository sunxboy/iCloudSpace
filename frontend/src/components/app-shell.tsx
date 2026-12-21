import { feedbackMessage } from '../lib/feedback'
import { useEffect, useLayoutEffect, useState, Suspense, useId } from 'react'
import { Link, Outlet, useLocation, useSearchParams } from 'react-router-dom'
import { ChevronRight, Menu, Search } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { useControl } from '../lib/control'
import { LocalCleanupStatus } from './local-cleanup-status'
import type { AddressGroup } from '../control/address-contracts'
import { useResource } from '../lib/hooks'
import { AnimatePresence, AnimatedSection } from '../lib/motion'
import { LayoutGroup } from 'motion/react'
import { APP_VERSION } from '../lib/version'
import { SidebarToggleIcon } from './animated-icon'
import { Button, Sheet, Tip, Loading, useToast } from './ui'
import { CommandPalette, ContextNavigation, SidebarContent, navigation } from './app-shell-nav'

export { AppearanceMenu } from './app-shell-nav'

function ShellTopbar({ current, pathname, navigationLabel, compactViewport, collapsed, mobileOpen, scope, onToggle, onOpenCommand }: {
  current: string; pathname: string; navigationLabel: string
  compactViewport: boolean; collapsed: boolean; mobileOpen: boolean; scope: string
  onToggle: () => void; onOpenCommand: () => void
}) {
  return <header className="topbar"><div className="topbar-start"><Tip label={navigationLabel}><Button variant="ghost" size="icon" className="workspace-navigation-toggle" aria-label={navigationLabel} aria-expanded={compactViewport ? mobileOpen : !collapsed} aria-controls={compactViewport ? `${scope}-mobile-navigation` : `${scope}-sidebar`} aria-haspopup={compactViewport ? 'dialog' : undefined} onClick={onToggle}>{compactViewport ? <Menu /> : <SidebarToggleIcon collapsed={collapsed} size={16} />}</Button></Tip><span className="topbar-divider" aria-hidden="true" /><nav className="breadcrumb" aria-label="面包屑"><Link to="/accounts">工作空间</Link><ChevronRight /><span>{current}</span>{pathname.match(/accounts\/\d/) && <><ChevronRight /><span>主号详情</span></>}</nav></div><div className="topbar-end"><span className="connection-state"><span className="status-dot" />管理员会话</span><Button variant="ghost" size="icon" aria-label="快速前往" onClick={onOpenCommand}><Search /></Button></div></header>
}

export function AppShell() {
  const auth = useAuth(); const toast = useToast(); const location = useLocation(); const [search] = useSearchParams()
  const { addresses } = useControl()
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(() => { try { const value = localStorage.getItem('icloudspace-sidebar-collapsed'); return value === null ? null : value === 'true' } catch { return null } })
  const [compactViewport, setCompactViewport] = useState(() => matchMedia('(max-width: 1100px)').matches)
  const collapsed = compactViewport || manualCollapsed === true
  const scope = useId()
  const [mobileOpen, setMobileOpen] = useState(false); const [contextOpen, setContextOpen] = useState(false)
  const [groupsOpen, setGroupsOpen] = useState(true); const [commandOpen, setCommandOpen] = useState(false)
  const [commandQuery, setCommandQuery] = useState(''); const [loggingOut, setLoggingOut] = useState(false)
  const isAliases = location.pathname.startsWith('/aliases'); const isArchived = location.pathname === '/aliases/archived'; const isActivity = location.pathname.startsWith('/activity')
  const current = isArchived ? '归档邮箱' : navigation.find(item => location.pathname.startsWith(item.path))?.label || '安全设置'
  const groups = useResource<AddressGroup[]>(signal => isAliases ? addresses.groups(signal).then(response => response.result) : Promise.resolve([]), [isAliases, addresses])
  useEffect(() => { const refresh = () => { void groups.refresh() }; window.addEventListener('icloudspace:groups', refresh); return () => window.removeEventListener('icloudspace:groups', refresh) }, [groups.refresh])
  useEffect(() => { setMobileOpen(false); setContextOpen(false) }, [location.pathname, location.search])
  useLayoutEffect(() => { window.scrollTo(0, 0) }, [location.pathname])
  useEffect(() => { const media = matchMedia('(max-width: 1100px)'); const change = () => setCompactViewport(media.matches); media.addEventListener('change', change); return () => media.removeEventListener('change', change) }, [])
  useEffect(() => { const keys = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (document.querySelector('[role="dialog"]') && !document.querySelector('.command-list')) return; setCommandOpen(open => !open) } }; window.addEventListener('keydown', keys); return () => window.removeEventListener('keydown', keys) }, [])
  const toggleSidebar = () => { if (compactViewport) { setMobileOpen(true); return }; const value = !collapsed; setManualCollapsed(value); try { localStorage.setItem('icloudspace-sidebar-collapsed', String(value)) } catch {} }
  const navigationLabel = compactViewport ? '打开导航' : collapsed ? '展开侧边栏' : '收起侧边栏'
  const performLogout = async () => { if (loggingOut) return; setLoggingOut(true); try { await auth.logout() } catch (error: any) { toast(feedbackMessage(error), 'error') } finally { setLoggingOut(false) } }
  const openCommand = () => { setMobileOpen(false); setContextOpen(false); setCommandOpen(true) }
  const contextNavigation = <ContextNavigation pathname={location.pathname} search={search} groups={groups} groupsOpen={groupsOpen} onGroupsOpenChange={setGroupsOpen} />
  const sidebar = (compact: boolean, mobile = false) => <SidebarContent
    compact={compact} mobile={mobile} scope={scope} context={contextNavigation}
    route={{ pathname: location.pathname, isAliases, isActivity }}
    session={{ username: auth.session?.username, loggingOut, onLogout: performLogout }}
    actions={{ onOpenCommand: openCommand, onOpenContext: () => setContextOpen(true) }} />
  return <LayoutGroup id={`${scope}-workspace`}><div className="app-shell" data-collapsed={collapsed}>
    <Link className="skip-link" to={`${location.pathname}${location.search}#main-content`} onClick={event => { event.preventDefault(); const main = document.getElementById('main-content'); main?.focus(); main?.scrollIntoView({ block: 'start' }) }}>跳转到内容</Link>
    <aside id={`${scope}-sidebar`} className="sidebar" aria-label="工作台导航"><div className="sidebar-surface" aria-hidden="true" />{sidebar(collapsed)}</aside>
    <div className="content-shell"><ShellTopbar current={current} pathname={location.pathname} navigationLabel={navigationLabel} compactViewport={compactViewport} collapsed={collapsed} mobileOpen={mobileOpen} scope={scope} onToggle={toggleSidebar} onOpenCommand={openCommand} /><main className="main" id="main-content" tabIndex={-1}><LocalCleanupStatus /><Suspense fallback={<Loading label="正在打开页面" />}><AnimatedSection key={location.pathname} className="route-content"><Outlet /></AnimatedSection></Suspense></main><footer className="page-footer"><span>iCloudSpace <span className="version-label">v{APP_VERSION}</span></span><span>你的隐私邮箱空间</span></footer></div>
    <AnimatePresence initial={false} mode="wait">{mobileOpen ? <Sheet key="mobile-navigation" open onOpenChange={setMobileOpen} title="导航"><div id={`${scope}-mobile-navigation`} className="mobile-sidebar">{sidebar(false, true)}</div></Sheet> : contextOpen ? <Sheet key="context-navigation" open onOpenChange={setContextOpen} title={isAliases ? '邮箱空间' : '运行与记录'}>{contextNavigation}</Sheet> : commandOpen ? <CommandPalette key="command-navigation" query={commandQuery} onQueryChange={setCommandQuery} onClose={() => setCommandOpen(false)} /> : null}</AnimatePresence>
  </div></LayoutGroup>
}
