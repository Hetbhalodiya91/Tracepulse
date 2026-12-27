import { BackupNotice, StorageHealth } from '../components/StorageHealth';
import { preferences } from '../services/preferences';
import { csvCell } from '../services/csv';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Bell,
  Boxes,
  Check,
  Globe2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Cpu,
  Download,
  History,
  Link2,
  TrendingUp,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ScanSearch,
  HeartPulse,
  Rocket,
  LogOut,
  Mail,
  Menu,
  Plus,
  Scale,
  ShieldCheck,
  Search,
  Server,
  X,
} from 'lucide-react';
import { AccountSecurity } from '../components/AccountSecurity';
import { api, request } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import type { ClusterMode, Workload } from '../types/api';
import { RegisterClusterDialog } from '../components/RegisterClusterDialog';
import { AlertDestinations, NotificationsPanel } from '../components/NotificationsPanel';
import { ScalingPoliciesView } from '../components/ScalingPoliciesView';
import { IncidentsView } from '../components/IncidentsView';
import { AgentEnrollmentPanel } from '../components/AgentEnrollmentPanel';
import { HostsView, WebsiteChecks } from '../components/HostsView';
import { CommandPalette } from '../components/CommandPalette';
import { WorkloadsView } from '../components/workloads/WorkloadsView';
import { EmptyState, PanelSkeleton, StatusBadge, ThemeToggle } from '../components/ui';

const allPages = [
  { id: 'security', label: 'Security', icon: ShieldCheck, group: 'Account' },
  { id: 'overview', label: 'Overview', icon: Activity, group: 'Workspace' },
  { id: 'websites', label: 'Websites', icon: Globe2, group: 'Workspace' },
  { id: 'hosts', label: 'Docker & Linux', icon: Server, group: 'Workspace' },
  { id: 'workloads', label: 'Workloads', icon: Boxes, group: 'Workspace' },
  { id: 'logs', label: 'Deployment logs', icon: ClipboardList, group: 'Workspace' },
  { id: 'policies', label: 'Scaling Policies', icon: Scale, group: 'Automation' },
  { id: 'forecast', label: 'Predictive Scaling', icon: TrendingUp, group: 'Automation' },
  { id: 'simulation', label: 'Time Machine', icon: History, group: 'Automation' },
  { id: 'recovery', label: 'Self-Healing', icon: HeartPulse, group: 'Automation' },
  { id: 'release', label: 'Deploy Intel', icon: Rocket, group: 'Automation' },
  { id: 'investigation', label: 'Root Cause', icon: ScanSearch, group: 'Intelligence' },
  { id: 'topology', label: 'Service Topology', icon: Network, group: 'Intelligence' },
  { id: 'optimization', label: 'Optimization', icon: Cpu, group: 'Intelligence' },
  { id: 'incidents', label: 'Incidents', icon: AlertTriangle, group: 'Reliability' },
  { id: 'notifications', label: 'Alerts', icon: Mail, group: 'Reliability' },
  { id: 'storage', label: 'Storage health', icon: Server, group: 'Administration' },
  { id: 'audit', label: 'Audit Logs', icon: ClipboardList, group: 'Administration' },
] as const;
type ActiveTab = (typeof allPages)[number]['id'] | 'metrics';

const MetricsView = lazy(() => import('../components/MetricsView'));
const LogExplorer = lazy(() => import('../components/WebsitesView').then(module => ({ default: module.LogExplorer })));
const WebsitesView = lazy(() => import('../components/WebsitesView'));
const IntelligenceViews = lazy(() => import('../components/IntelligenceViews'));
const TopologyView = lazy(() => import('../components/TopologyView'));
const analysisTabs = ['simulation', 'optimization', 'forecast', 'investigation', 'recovery', 'release'] as const;

function isAnalysisTab(tab: ActiveTab): tab is (typeof analysisTabs)[number] {
  return (analysisTabs as readonly string[]).includes(tab);
}

export function DashboardPage() {
  const queryClient = useQueryClient();
  const { user, organizationName, logout } = useAuthStore();

  const admin = user?.role === 'ADMIN';
  const navigation = allPages.filter(page => admin || ['security','overview','workloads','hosts','incidents','topology','websites'].includes(page.id));
  const navigationGroups = [...new Set(navigation.map(item => item.group))];
  const [link] = useState(() => new URLSearchParams(window.location.search));
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    navigation.find(item => item.id === link.get('view'))?.id ?? 'websites');
  const [metricsBack, setMetricsBack] = useState<ActiveTab>('workloads');
  const [selectedClusterId, setSelectedClusterId] = useState<string>('');
  const [selectedNamespace, setSelectedNamespace] = useState<string>('');
  const [workloadSearch, setWorkloadSearch] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [metricsTarget, setMetricsTarget] = useState<Workload | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [copiedView, setCopiedView] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState('ALL');
  const [desktopCollapsed, setSidebarCollapsed] = useState(() => {
    try { return preferences.getItem('tracepulse-sidebar-collapsed') === 'true'; } catch { return false; }
  });
  const [mobileMenuLayout, setMobileMenuLayout] = useState(() => window.matchMedia('(max-width: 860px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 860px)');
    const update = () => setMobileMenuLayout(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const sidebarCollapsed = desktopCollapsed && !mobileMenuLayout;
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>(() => {
    try {
      const raw = preferences.getItem('tracepulse-nav-collapsed-groups');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  });
  const [statusMessage, setStatusMessage] = useState<string>('');

  function toggleSidebar() {
    const next = !desktopCollapsed;
    setSidebarCollapsed(next);
    try { preferences.setItem('tracepulse-sidebar-collapsed', String(next)); } catch { /* ignore */ }
    window.setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
  }

  function toggleNavGroup(group: string) {
    const next = collapsedGroups.includes(group) ? collapsedGroups.filter((g) => g !== group) : [...collapsedGroups, group];
    setCollapsedGroups(next);
    try { preferences.setItem('tracepulse-nav-collapsed-groups', JSON.stringify(next)); } catch { /* ignore */ }
  }

  // `[` shortcut to toggle sidebar icon-rail mode.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.key === '[') {
        e.preventDefault();
        setSidebarCollapsed((prev) => {
          const next = !prev;
          try { preferences.setItem('tracepulse-sidebar-collapsed', String(next)); } catch { /* ignore */ }
          window.setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function handleCopyViewLink() {
    const url = new URL(window.location.pathname, window.location.origin);
    url.searchParams.set('view', activeTab === 'metrics' ? 'workloads' : activeTab);
    if (activeTab === 'metrics' || activeTab === 'overview') {
      const current = new URLSearchParams(window.location.search);
      for (const key of ['range', 'compare', 'chartLayout']) {
        const value = current.get(key);
        if (value) url.searchParams.set(key, value);
      }
    }
    if (activeTab === 'metrics' && metricsTarget) url.searchParams.set('workload', metricsTarget.id);
    if (selectedClusterId) url.searchParams.set('cluster', selectedClusterId);
    if (selectedNamespace && ['overview', 'workloads'].includes(activeTab)) url.searchParams.set('ns', selectedNamespace);
    try {
      await navigator.clipboard.writeText(url.toString());
    } catch {
      window.prompt('Copy this view link', url.toString());
      return;
    }
    setCopiedView(true);
    setStatusMessage('Shareable view link copied.');
    window.setTimeout(() => setCopiedView(false), 1800);
  }

  // Global Cmd+K / Ctrl+K shortcut for Command Palette.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const title = navigation.find((item) => item.id === activeTab)?.label ?? 'Workload Metrics';
    document.title = `${title} | TracePulse`;
  }, [activeTab]);

  // Auto-dismiss non-blocking toast notifications after 5 seconds.
  useEffect(() => {
    if (!statusMessage) return;
    const timer = window.setTimeout(() => setStatusMessage(''), 5000);
    return () => window.clearTimeout(timer);
  }, [statusMessage]);

  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  const clustersQuery = useQuery({
    queryKey: ['clusters'],
    queryFn: api.listClusters,
    refetchInterval: 15000,
  });

  useEffect(() => {
    if (!selectedClusterId && clustersQuery.data && clustersQuery.data.length > 0) {
      const requested = clustersQuery.data.find(c => c.id === link.get('cluster'));
      setSelectedClusterId((requested ?? clustersQuery.data.find(c => c.mode !== 'SIMULATED') ?? clustersQuery.data[0]).id);
      if (requested) setSelectedNamespace(link.get('ns') ?? '');
    }
  }, [clustersQuery.data, selectedClusterId, link]);

  const activeCluster = clustersQuery.data?.find((c) => c.id === selectedClusterId) ?? null;
  const showClusterPicker = activeTab !== 'security' && activeTab !== 'storage' && activeTab !== 'audit' && activeTab !== 'metrics' && activeTab !== 'hosts';
  const discoveryNamespace = activeTab === 'workloads' ? selectedNamespace : '';

  const namespacesQuery = useQuery({
    queryKey: ['namespaces', selectedClusterId],
    queryFn: () => api.listNamespaces(selectedClusterId),
    enabled: Boolean(selectedClusterId) && (activeTab === 'workloads' || activeTab === 'overview'),
  });

  const paletteIncidentsQuery = useQuery({
    queryKey: ['incidents'],
    queryFn: api.listIncidents,
    refetchInterval: activeTab === 'incidents' ? false : 30_000,
  });

  const openIncidentCount = (paletteIncidentsQuery.data ?? []).filter((i) => !i.resolvedAt && !i.acknowledgedAt).length;

  const workloadsQuery = useQuery({
    queryKey: ['workloads', selectedClusterId, discoveryNamespace],
    queryFn: () => api.listWorkloads(selectedClusterId, discoveryNamespace || undefined),
    enabled: Boolean(selectedClusterId) && (isAnalysisTab(activeTab) || (activeTab === 'logs' && admin && activeCluster?.mode === 'KUBERNETES' && !activeCluster.agentUrl) || ['websites', 'workloads', 'policies', 'topology'].includes(activeTab)),
    refetchInterval: activeTab === 'websites' ? 20000 : false,
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs'],
    queryFn: api.listAuditLogs,
    enabled: activeTab === 'audit',
  });

  const registerClusterMutation = useMutation({
    mutationFn: (payload: {
      name: string;
      mode: ClusterMode;
      agentUrl?: string;
      kubeconfigPath?: string;
      kubeContext?: string;
    }) => api.registerCluster(payload),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['clusters'] });
      setSelectedClusterId(created.id);
      setSelectedNamespace('');
      setWorkloadSearch('');
      if (created.mode === 'AGENT') {
        setStatusMessage(`Registered "${created.name}". Issue an agent token to connect it.`);
      } else {
        setStatusMessage(created.status === 'CONNECTED'
          ? `Connected cluster "${created.name}" (${created.mode}).`
          : `Registered "${created.name}". Check its connection settings.`);
      }
    },
  });

  async function handleScaleConfirm(workloadId: string, desiredReplicas: number, reason: string, bulk = false) {
    const outcome = await api.scaleWorkload(workloadId, desiredReplicas, reason);
    await Promise.all([
      !bulk && queryClient.invalidateQueries({ queryKey: ['workloads', selectedClusterId] }),
      queryClient.invalidateQueries({ queryKey: ['workload-pods', workloadId] }),
      queryClient.invalidateQueries({ queryKey: ['workload-events', workloadId] }),
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] }),
    ]);
    setStatusMessage(outcome.result.message);
  }

  const workloads = workloadsQuery.data ?? [];
  const [linkedWorkload, setLinkedWorkload] = useState(() => link.get('workload'));
  useEffect(() => {
    if (!linkedWorkload || !workloadsQuery.data || activeTab !== 'workloads') return;
    setLinkedWorkload(null);
    const target = workloadsQuery.data.find(w => w.id === linkedWorkload);
    if (target) {
      setMetricsTarget(target);
      setActiveTab('metrics');
    } else setStatusMessage('The linked workload is unavailable.');
  }, [linkedWorkload, workloadsQuery.data, activeTab]);
  const degradedWorkloadCount = workloads.filter((w) => w.readyReplicas < w.desiredReplicas).length;

  function navigate(tab: ActiveTab) {
    if (tab !== 'metrics' && !navigation.some(page => page.id === tab)) {
      setStatusMessage('This section requires administrator access.');
      return;
    }
    setLinkedWorkload(null);
    setActiveTab(tab);
    setMenuOpen(false);
    document.getElementById('main-content')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function prefetchTab(tab: ActiveTab) {
    if (tab === 'topology') void import('../components/TopologyView');
    else if (tab === 'websites') void import('../components/WebsitesView');
    else if (tab === 'overview' || tab === 'metrics') void import('../components/MetricsView');
    else if (isAnalysisTab(tab)) void import('../components/IntelligenceViews');
  }

  return (
    <div className="tp-shell" data-collapsed={sidebarCollapsed}>
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to content
      </a>

      <div aria-live="polite" className="visually-hidden">
        {statusMessage}
      </div>

      <aside className="tp-sidebar">
        <div className="tp-sidebar-header shrink-0" style={{ paddingInline: sidebarCollapsed ? '0.75rem' : '1rem' }}>
          <div className="tp-brand min-w-0">
            <span className="tp-brand-mark"><Activity size={19} aria-hidden="true" /></span>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <span className="block truncate leading-tight">TracePulse</span>
                <span className="block truncate text-[11px] font-medium text-slate-400" title={organizationName ?? undefined}>
                  {organizationName || 'Workspace'}
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={toggleSidebar}
            className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-md border text-slate-400 hover:text-white min-[861px]:inline-flex"
            style={{ borderColor: 'var(--tp-border)', background: 'var(--tp-surface)' }}
            title={sidebarCollapsed ? 'Expand sidebar ([)' : 'Collapse sidebar ([)'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={14} aria-hidden="true" /> : <PanelLeftClose size={14} aria-hidden="true" />}
          </button>
          <button type="button" className="tp-mobile-menu tp-button" aria-controls="dashboard-navigation"
            aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
            Menu
          </button>
        </div>

        <div id="dashboard-navigation" className="tp-sidebar-collapse flex min-h-0 flex-1 flex-col" data-open={menuOpen} inert={mobileMenuLayout && !menuOpen}>
          <div className="tp-sidebar-content flex min-h-0 flex-1 flex-col" style={{ padding: sidebarCollapsed ? '0.75rem 0.5rem' : '0.75rem' }}>
            <nav aria-label="Primary" className="tp-navigation tp-nav-scroll flex-1 overflow-y-auto pr-0.5">
              {navigationGroups.map((group) => {
                const isGroupCollapsed = !sidebarCollapsed && collapsedGroups.includes(group);
                return (
                  <div role="group" key={group} aria-label={group} className="tp-nav-group">
                    {!sidebarCollapsed && (
                      <button
                        type="button"
                        onClick={() => toggleNavGroup(group)}
                        className="mb-1 flex w-full items-center justify-between px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:text-white"
                      >
                        <span>{group}</span>
                        {isGroupCollapsed ? <ChevronRight size={11} aria-hidden="true" /> : <ChevronDown size={11} aria-hidden="true" />}
                      </button>
                    )}
                    {!isGroupCollapsed &&
                      navigation.filter((item) => item.group === group).map(({ id, label, icon: Icon }) => {
                        const selected = activeTab === id || (id === 'workloads' && activeTab === 'metrics');
                        const showIncidentBadge = id === 'incidents' && openIncidentCount > 0;
                        const showWorkloadDot = id === 'workloads' && degradedWorkloadCount > 0;
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => navigate(id)}
                            onMouseEnter={() => prefetchTab(id)}
                            onFocus={() => prefetchTab(id)}
                            aria-current={selected ? 'page' : undefined}
                            aria-label={({ simulation: 'Scaling Time Machine', optimization: 'Resource Optimization', investigation: 'Root Cause Analysis', release: 'Deployment Intelligence' } as Record<string, string>)[id] ?? label}
                            title={sidebarCollapsed ? label : undefined}
                            className="tp-nav-link"
                            style={sidebarCollapsed ? { justifyContent: 'center', paddingInline: 0 } : { minHeight: '34px' }}
                          >
                            <Icon size={16} className="shrink-0" aria-hidden="true" />
                            {!sidebarCollapsed && <span className="flex-1 truncate whitespace-nowrap">{label}</span>}
                            {!sidebarCollapsed && showIncidentBadge && (
                              <span className="rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums" style={{ background: 'var(--tp-danger-soft)', color: 'var(--tp-danger-text)', border: '1px solid var(--tp-danger-border)' }}>
                                {openIncidentCount}
                              </span>
                            )}
                            {!sidebarCollapsed && showWorkloadDot && (
                              <span className="h-2 w-2 rounded-full" style={{ background: 'var(--tp-warning)' }} aria-label="Degraded workloads" />
                            )}
                            {sidebarCollapsed && (showIncidentBadge || showWorkloadDot) && (
                              <span
                                className="absolute right-2 top-2 h-2 w-2 rounded-full"
                                style={{ background: showIncidentBadge ? 'var(--tp-danger)' : 'var(--tp-warning)' }}
                              />
                            )}
                          </button>
                        );
                      })}
                  </div>
                );
              })}
            </nav>

            <div className="tp-account shrink-0 border-t">
              {user && (
                <div className={`flex min-w-0 items-center ${sidebarCollapsed ? 'justify-center' : 'gap-2.5'}`}>
                  <span className="tp-avatar" aria-hidden="true" title={user.fullName}>{ (user.fullName || user.email).slice(0, 1).toUpperCase() }</span>
                  {!sidebarCollapsed && (
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-100" title={user.fullName}>{user.fullName}</p>
                      <p className="truncate text-xs text-slate-400" title={user.email}>{user.email}</p>
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={async () => {
                  try { await request('/api/v1/auth/logout', { method: 'POST' }); }
                  catch { window.alert('Server sign-out could not be confirmed. The local session will be cleared.'); }
                  finally { logout(); queryClient.clear(); }
                }}
                title="Sign Out"
                aria-label="Sign Out"
                className="tp-button min-h-9 w-full justify-center px-2 text-xs"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {!sidebarCollapsed && 'Sign Out'}
              </button>
            </div>
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="tp-topbar">
          {/* Left Context Group: Cluster + Namespace */}
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {showClusterPicker && (
              <div className="tp-cluster-picker w-auto min-w-[160px] max-w-[230px] shrink-0">
                <Server size={15} aria-hidden="true" />
                <label className="visually-hidden" htmlFor="cluster-select">Cluster</label>
                <select id="cluster-select" value={selectedClusterId}
                  disabled={!clustersQuery.data?.length}
                  onChange={(event) => {
                    setSelectedClusterId(event.target.value);
                    setSelectedNamespace('');
                    setWorkloadSearch('');
                  }}>
                  {!selectedClusterId && <option value="">{clustersQuery.isPending ? 'Loading clusters…' : 'Select cluster'}</option>}
                  {clustersQuery.data?.map((cluster) => <option key={cluster.id} value={cluster.id}>{cluster.name}</option>)}
                  {selectedClusterId && !activeCluster && <option value={selectedClusterId}>Loading cluster…</option>}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </div>
            )}
            {activeTab === 'overview' && selectedClusterId && (
              <select
                aria-label="Global namespace filter"
                value={selectedNamespace}
                onChange={(e) => setSelectedNamespace(e.target.value)}
                className="tp-input hidden w-auto min-w-[126px] max-w-[160px] shrink-0 rounded-lg border px-2 py-1 text-xs sm:block"
                style={{ minBlockSize: '36px' }}
              >
                <option value="">All namespaces</option>
                {namespacesQuery.data?.map((ns) => (
                  <option key={ns} value={ns}>{ns}</option>
                ))}
              </select>
            )}
          </div>

          {/* Right Utility Group: Search ⌘K | Link | Incidents Bell | Theme | Connect */}
          <div className="tp-topbar-actions min-w-0 shrink-0 flex-nowrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="tp-button hidden h-9 min-h-[36px] w-48 shrink-0 items-center justify-between gap-2 px-3 text-xs text-slate-400 lg:inline-flex xl:w-60"
              aria-label="Open command palette"
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <Search size={14} aria-hidden="true" />
                Search…
              </span>
              <kbd
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface-elevated)' }}
              >
                <span>⌘</span><span>K</span>
              </kbd>
            </button>

            <span className="hidden h-5 w-px lg:block" style={{ background: 'var(--tp-border-strong)' }} aria-hidden="true" />

            <button
              type="button"
              onClick={handleCopyViewLink}
              className="tp-icon-button h-9 w-9 shrink-0"
              aria-label="Copy shareable view link"
              title={copiedView ? 'Copied!' : 'Copy shareable view link'}
            >
              {copiedView ? <Check size={15} style={{ color: 'var(--tp-signal)' }} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={() => navigate('incidents')}
              className="tp-icon-button relative h-9 w-9 shrink-0"
              aria-label="View incidents"
              title={openIncidentCount > 0 ? `${openIncidentCount} open incident(s)` : 'Incidents'}
            >
              <Bell size={15} aria-hidden="true" />
              {openIncidentCount > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full" style={{ background: 'var(--tp-danger)' }} />
              )}
            </button>

            <ThemeToggle compact />

            {admin && activeTab !== 'hosts' && activeTab !== 'security' && (
              <button
                type="button"
                className="tp-button hidden h-9 min-h-[36px] shrink-0 px-2.5 text-xs sm:inline-flex"
                onClick={() => setRegisterOpen(true)}
                title="Connect a new Kubernetes cluster"
              >
                <Plus size={14} aria-hidden="true" />
                Connect
              </button>
            )}
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="tp-main">
          {admin && !offline && activeTab === 'overview' && <BackupNotice openStorage={() => navigate('storage')} />}
          {offline && (
            <p
              role="alert"
              className="tp-notice"
              style={{ borderColor: 'var(--tp-warning-border)', background: 'var(--tp-warning-soft)', color: 'var(--tp-warning-text)' }}
            >
              Offline. Displayed data may be out of date.
            </p>
          )}
          {activeTab === 'overview' && clustersQuery.data && clustersQuery.data.length > 1 && (
            <details className="mb-3 rounded-xl border border-slate-500/30 p-3">
              <summary className="cursor-pointer text-sm">All clusters ({clustersQuery.data.length})</summary>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {clustersQuery.data.map(c => (
                  <button key={c.id} type="button" aria-pressed={c.id === selectedClusterId}
                    className="min-w-0 rounded-lg border border-slate-500/30 p-3 text-left text-sm hover:bg-slate-500/10 aria-pressed:border-sky-500"
                    onClick={() => {
                      setSelectedClusterId(c.id);
                      setSelectedNamespace('');
                      setWorkloadSearch('');
                    }}>
                    <strong className="block break-all">{c.name}</strong>
                    <span className="block">{c.mode} · {c.status}</span>
                    <span className="block text-xs">Last contact {c.lastHeartbeatAt ? new Date(c.lastHeartbeatAt).toLocaleString() : 'unknown'}</span>
                    <span className="block text-xs">{paletteIncidentsQuery.isSuccess
                      ? (paletteIncidentsQuery.data ?? []).filter(i => i.clusterId === c.id && !i.resolvedAt).length + ' unresolved incidents'
                      : 'Incident status unavailable'}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
          {clustersQuery.isError && (
            <div role="alert" className="tp-notice border-rose-500/30 bg-rose-950/30 text-rose-200">
              <span>Couldn’t load clusters. {clustersQuery.error.message}</span>
              <button type="button" className="tp-button" onClick={() => clustersQuery.refetch()} disabled={clustersQuery.isFetching}>Retry</button>
            </div>
          )}

          <div className="tp-view" key={activeTab}>
            {activeTab === 'storage' && admin && <StorageHealth />}
            {activeTab === 'security' && <AccountSecurity />}
            {activeTab === 'hosts' && <HostsView admin={user?.role === 'ADMIN'} onOpenAlerts={() => navigate('notifications')} />}
            {activeTab === 'logs' && admin && (
              activeCluster?.mode !== 'KUBERNETES' || activeCluster.agentUrl
                ? (
                  <section className="space-y-4">
                    <div className="tp-page-heading">
                      <h1>Deployment logs</h1>
                      <p>Choose a deployment and pod to follow its latest log lines.</p>
                    </div>
                    <p
                      className="tp-notice"
                      style={{ borderColor: 'var(--tp-border-strong)', background: 'var(--tp-surface)', color: 'var(--tp-text-secondary)' }}
                    >
                      Select a direct Kubernetes cluster to read deployment logs.
                    </p>
                  </section>
                )
                : workloadsQuery.isError ? (
                  <section className="space-y-4">
                    <div className="tp-page-heading">
                      <h1>Deployment logs</h1>
                      <p>Choose a deployment and pod to follow its latest log lines.</p>
                    </div>
                    <p role="alert" style={{ color: 'var(--tp-danger-text)' }}>{workloadsQuery.error.message}</p>
                  </section>
                )
                : workloadsQuery.isPending ? <PanelSkeleton rows={3} label="Loading deployments…" />
                : <Suspense fallback={<PanelSkeleton rows={3} label="Loading log viewer…" />}>
                    <LogExplorer key={activeCluster.id} workloads={workloads} />
                  </Suspense>
            )}
            {activeTab === 'websites' && <WebsiteChecks manage={() => navigate('hosts')} />}
            {activeTab === 'websites' && activeCluster && (
              <Suspense fallback={<PanelSkeleton rows={3} label="Discovering websites…" />}>
                <WebsitesView key={activeCluster.id} cluster={activeCluster} workloads={workloads}
                  loading={workloadsQuery.isPending} error={workloadsQuery.error?.message}
                  admin={user?.role === 'ADMIN'} connect={() => setRegisterOpen(true)}
                  openTopology={() => navigate('topology')}
                  refresh={() => workloadsQuery.refetch()} alerts={() => navigate('notifications')}
                  metrics={w => { setMetricsBack('websites'); setMetricsTarget(w); navigate('metrics'); }} />
              </Suspense>
            )}
            {activeTab === 'websites' && !activeCluster && !clustersQuery.isError && (
              clustersQuery.isPending
                ? <PanelSkeleton rows={2} label="Loading connections…" />
                : <EmptyState
                    icon={<Globe2 size={20} />}
                    title="Welcome to TracePulse"
                    description="Connect a Kubernetes cluster to discover websites, inspect live metrics, and configure database-aware scaling."
                    action={admin && (
                      <button type="button" className="tp-button tp-button-primary" onClick={() => setRegisterOpen(true)}>
                        <Plus size={16} aria-hidden="true" />
                        Connect cluster
                      </button>
                    )}
                  />
            )}
            {(activeTab === 'overview' || activeTab === 'metrics') && (
              <Suspense fallback={<PanelSkeleton rows={4} label="Loading metrics…" />}>
                {activeTab === 'overview' && <MetricsView key={selectedClusterId} clusterId={selectedClusterId} clusterMode={activeCluster?.mode}
                  clusterLoading={clustersQuery.isPending || Boolean(clustersQuery.data?.length && !selectedClusterId)}
                  namespaceFilter={selectedNamespace}
                  onViewWorkloads={() => navigate('workloads')}
                  onNavigate={admin ? (tab) => navigate(tab) : undefined} />}
                {activeTab === 'metrics' && metricsTarget && (
                  <MetricsView key={metricsTarget.id} clusterId={metricsTarget.clusterId} workload={metricsTarget}
                    clusterMode={clustersQuery.data?.find((cluster) => cluster.id === metricsTarget.clusterId)?.mode}
                    onBack={() => navigate(metricsBack)}
                    onNavigate={admin ? (tab) => navigate(tab) : undefined} />
                )}
              </Suspense>
            )}
            {activeTab === 'policies' && <ScalingPoliciesView serverManaged={!!activeCluster && activeCluster.mode !== 'AGENT'} key={selectedClusterId} workloads={workloads}
              loading={workloadsQuery.isLoading} error={workloadsQuery.error?.message}
              onNavigate={admin ? (tab) => navigate(tab) : undefined} />}
            {activeTab === 'incidents' && <IncidentsView clusters={clustersQuery.data ?? []} clusterId={selectedClusterId} />}

            {activeTab === 'workloads' && activeCluster?.mode === 'AGENT' && user?.role === 'ADMIN' && (
              <AgentEnrollmentPanel key={activeCluster.id} cluster={activeCluster} />
            )}

            {activeTab === 'workloads' && (
              <WorkloadsView
                cluster={activeCluster}
                clustersLoading={clustersQuery.isPending}
                workloads={workloads}
                workloadsLoading={workloadsQuery.isLoading}
                workloadsFetching={workloadsQuery.isFetching}
                workloadsError={workloadsQuery.error as Error | null}
                workloadsSuccess={workloadsQuery.isSuccess}
                namespaces={namespacesQuery.data ?? []}
                namespacesError={namespacesQuery.isError}
                selectedNamespace={selectedNamespace}
                onSelectNamespace={setSelectedNamespace}
                search={workloadSearch}
                onSearchChange={setWorkloadSearch}
                onRefresh={() => {
                  void workloadsQuery.refetch();
                }}
                onRetryNamespaces={() => {
                  void namespacesQuery.refetch();
                }}
                onScaleConfirm={handleScaleConfirm}
                onOpenMetrics={(w) => {
                  setMetricsBack('workloads');
                  setMetricsTarget(w);
                  navigate('metrics');
                }}
                onOpenTopology={() => navigate('topology')}
                onConnectCluster={() => setRegisterOpen(true)}
                onStatus={setStatusMessage}
              />
            )}

            {isAnalysisTab(activeTab) && (
              <Suspense fallback={<PanelSkeleton rows={4} label="Loading analysis workspace…" />}>
                <IntelligenceViews key={activeTab + selectedClusterId} view={activeTab} workloads={workloads} clusterId={selectedClusterId}
                  loading={workloadsQuery.isFetching && !workloadsQuery.data} error={workloadsQuery.error?.message} />
              </Suspense>
            )}

            {activeTab === 'topology' && (
              <Suspense fallback={<PanelSkeleton rows={3} label="Loading service topology…" />}>
                <TopologyView key={selectedClusterId} clusterId={selectedClusterId} workloads={workloads} />
              </Suspense>
            )}

            {activeTab === 'notifications' && (
              <>
                <div className="tp-page-heading">
                  <h1>Alerts &amp; Notification Channels</h1>
                  <p>Email recipients apply across the organization. Webhooks are configured per cluster.</p>
                </div>
                {activeCluster && <AlertDestinations clusterId={activeCluster.id} />}
                <NotificationsPanel onStatus={setStatusMessage} />
              </>
            )}

            {activeTab === 'audit' && (() => {
              const allEntries = auditQuery.data ?? [];
              const actionTypes = ['ALL', ...new Set(allEntries.map((e) => e.action))];
              const q = auditSearch.trim().toLowerCase();
              const filtered = allEntries.filter((entry) => {
                if (auditActionFilter !== 'ALL' && entry.action !== auditActionFilter) return false;
                if (q && ![entry.action, entry.actorEmail, entry.details].some((v) => v?.toLowerCase().includes(q))) return false;
                return true;
              });
              const toneForAction = (action: string) =>
                /SCALED|SCALE/.test(action) ? 'primary' : /REGISTERED|CREATED/.test(action) ? 'success' : /POLICY|ALERT/.test(action) ? 'warning' : 'neutral';
              const relativeTime = (ts: string) => {
                const secs = Math.max(0, Math.floor((Date.now() - Date.parse(ts)) / 1000));
                if (secs < 60) return `${secs}s ago`;
                if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
                if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
                return `${Math.floor(secs / 86400)}d ago`;
              };
              function exportAuditCsv() {
                const header = 'action,actorEmail,details,createdAt';
                const rows = filtered.map((e) => [e.action, e.actorEmail, e.details, e.createdAt].map(csvCell).join(','));
                const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'tracepulse-audit-logs.csv';
                a.click();
                URL.revokeObjectURL(url);
              }
              return (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="tp-page-heading">
                      <h1>Audit logs</h1>
                      <p>Review cluster registrations, manual scaling, and alert channel changes.</p>
                    </div>
                    <button type="button" disabled={!filtered.length} onClick={exportAuditCsv} className="tp-button min-h-9 px-3 text-xs">
                      <Download size={14} aria-hidden="true" />
                      Export CSV
                    </button>
                  </div>

                  {allEntries.length > 0 && (
                    <div className="tp-panel flex flex-wrap items-center gap-2 p-3">
                      <span className="tp-search min-h-9 min-w-[200px] flex-1">
                        <Search size={14} aria-hidden="true" />
                        <input
                          type="search"
                          aria-label="Filter audit logs"
                          placeholder="Search actor, action, or details"
                          value={auditSearch}
                          onChange={(e) => setAuditSearch(e.target.value)}
                        />
                      </span>
                      <select
                        aria-label="Action type filter"
                        className="tp-input rounded-lg border px-2.5 py-1 text-xs"
                        style={{ minBlockSize: '38px' }}
                        value={auditActionFilter}
                        onChange={(e) => setAuditActionFilter(e.target.value)}
                      >
                        {actionTypes.map((type) => (
                          <option key={type} value={type}>{type === 'ALL' ? 'All actions' : type}</option>
                        ))}
                      </select>
                      <span className="text-xs tabular-nums text-slate-400">{filtered.length} / {allEntries.length}</span>
                    </div>
                  )}

                  {auditQuery.isPending && <PanelSkeleton rows={5} label="Loading audit logs…" />}
                  {auditQuery.isError && <div role="alert" className="tp-notice border-rose-500/30 bg-rose-950/30 text-rose-200">
                    <span>{auditQuery.error.message}</span>
                    <button type="button" className="tp-button" onClick={() => auditQuery.refetch()} disabled={auditQuery.isFetching}>Retry</button>
                  </div>}
                  {auditQuery.data?.length === 0 && (
                    <EmptyState
                      icon={<ClipboardList size={20} />}
                      title="No audit activity yet"
                      description="Cluster registrations, manual scaling, and alert channel updates will appear here."
                    />
                  )}
                  {Boolean(filtered.length) && (
                    <div tabIndex={0} role="region" aria-labelledby="audit-caption" className="table-wrapper tp-panel">
                      <table className="tp-table text-left text-sm">
                        <caption id="audit-caption" className="visually-hidden">Recent organization audit logs</caption>
                        <thead>
                          <tr className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400">
                            <th scope="col" className="py-3 px-4 font-semibold">Action</th>
                            <th scope="col" className="py-3 px-4 font-semibold">Actor</th>
                            <th scope="col" className="py-3 px-4 font-semibold">Details</th>
                            <th scope="col" className="py-3 px-4 font-semibold">Timestamp</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {filtered.map((entry) => (
                            <tr key={entry.id}>
                              <th scope="row" className="py-3 px-4">
                                <StatusBadge tone={toneForAction(entry.action)}>
                                  <span className="font-mono text-[11px]">{entry.action}</span>
                                </StatusBadge>
                              </th>
                              <td data-label="Actor" className="py-3 px-4 text-xs text-slate-300">{entry.actorEmail}</td>
                              <td data-label="Details" className="py-3 px-4 text-xs text-slate-300">{entry.details}</td>
                              <td data-label="Timestamp" className="py-3 px-4 text-xs tabular-nums text-slate-400" title={new Date(entry.createdAt).toLocaleString()}>
                                {relativeTime(entry.createdAt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </main>
      </div>

      <RegisterClusterDialog
        open={registerOpen}
        onClose={() => setRegisterOpen(false)}
        onSubmit={async (payload) => {
          await registerClusterMutation.mutateAsync(payload);
          setActiveTab('websites');
        }}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        pages={navigation}
        workloads={workloads}
        incidents={paletteIncidentsQuery.data ?? []}
        onSelectPage={(id) => navigate(id as ActiveTab)}
        onSelectWorkload={(w) => {
          setMetricsBack(activeTab === 'metrics' ? 'workloads' : activeTab);
          setMetricsTarget(w);
          navigate('metrics');
        }}
        onSelectIncident={() => navigate('incidents')}
      />

      {statusMessage && (
        <div role="status" aria-live="polite" className="tp-toast">
          <div className="flex min-w-0 items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--tp-signal)' }} aria-hidden="true" />
            <span className="truncate">{statusMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage('')}
            aria-label="Dismiss notification"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
