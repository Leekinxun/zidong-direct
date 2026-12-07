import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Database,
  ExternalLink,
  KeyRound,
  Layers,
  LogOut,
  Monitor,
  PanelLeft,
  PanelRight,
  Plus,
  Send,
  Settings,
  Shield,
  Sparkles,
  Table2,
  Terminal,
  TerminalSquare,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { aiApi, type AIPromptTemplate, type AISessionSummary } from './api/ai';
import {
  apiClient,
  createDefaultAPIRequest,
  methodBadgeColor,
  type APICollection,
  type APIEnvironment,
  type APIHistoryItem,
  type APIRequestDef,
} from './api/apiClient';
import { api } from './api/client';
import { AgentSidebar } from './components/AgentSidebar';
import { AgentWorkspace } from './components/AgentWorkspace';
import { ApiSidebar } from './components/ApiSidebar';
import { ApiWorkspace } from './components/ApiWorkspace';
import { BrandLogo } from './components/BrandLogo';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { BrowserProxyDialog, type BrowserProxyHost } from './components/BrowserProxyDialog';
import { ConnectionModal } from './components/ConnectionModal';
import { DataGridTab } from './components/DataGridTab';
import { ImportExportModal } from './components/ImportExportModal';
import { LoginModal } from './components/LoginModal';
import { MilvusCreateCollectionView, MilvusWorkspace } from './components/MilvusWorkspace';
import { MongoCreateCollectionView, MongoWorkspace } from './components/MongoWorkspace';
import { ObjectBrowserPane, type ObjectCategory } from './components/ObjectBrowserPane';
import { PrivacyLockScreen } from './components/PrivacyLockScreen';
import { RedisWorkspace } from './components/RedisWorkspace';
import { RightInfoPane } from './components/RightInfoPane';
import { SearchCreateIndexView, SearchWorkspace } from './components/SearchWorkspace';
import { SSHHostModal } from './components/SSHHostModal';
import { SSHSidebar } from './components/SSHSidebar';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { SidebarTree, type SelectedTreeContext } from './components/SidebarTree';
import { SqlWorkspace } from './components/SqlWorkspace';
import { StructureDesigner } from './components/StructureDesigner';
import type { TerminalEncoding, TerminalSSHSettings, TerminalTarget } from './components/TerminalSession';
import { TransferProgressPopover } from './components/TransferProgressPopover';
import { UninstallModal } from './components/UninstallModal';
import { VectorStoreCreateCollectionView, VectorStoreWorkspace } from './components/VectorStoreWorkspace';
import { isDesktop, readSidebarWidth, saveSidebarWidth, SIDEBAR_WIDTH } from './preferences';
import {
  isSessionLocked,
  readPrivacyLockConfig,
  setSessionLocked,
  type PrivacyLockConfig,
} from './privacyLock';
import type {
  ConnectionView,
  DatabaseObject,
  EngineCapabilities,
  EngineType,
  SSHHostSaveInput,
  SSHHostView,
  WorkbenchTab,
} from './types/db';

const OBJECTS_TAB_ID = '__objects__';
const TerminalPanes = React.lazy(() =>
  import('./components/TerminalPanes').then(({ TerminalPanes }) => ({ default: TerminalPanes })),
);
const terminalOnly = new URLSearchParams(window.location.search).get('workspace') === 'terminal';
const terminalWindowURL = `${window.location.pathname}?workspace=terminal`;

type TerminalTab = {
  id: string;
  kind: 'terminal';
  title: string;
  initialSource?: 'direct' | 'saved' | 'local';
  initialSettings?: TerminalSSHSettings;
  savedConnectionId?: string;
  savedHostId?: string;
  encoding?: TerminalEncoding;
  autoConnect?: boolean;
};

type AgentTab = {
  id: string;
  kind: 'agent';
  sessionId: string;
  title: string;
  initialPrompt?: string;
};

type ApiTab = {
  id: string;
  kind: 'api';
  title: string;
  request: APIRequestDef;
  collectionId?: string;
  folderId?: string;
  dirty?: boolean;
};

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [currentUser, setCurrentUser] = useState('');

  const [connections, setConnections] = useState<ConnectionView[]>([]);
  const [sshHosts, setSSHHosts] = useState<SSHHostView[]>([]);
  const [sshHostError, setSSHHostError] = useState('');
  const [aiSessions, setAISessions] = useState<AISessionSummary[]>([]);
  const [apiCollections, setApiCollections] = useState<APICollection[]>([]);
  const [apiEnvironments, setApiEnvironments] = useState<APIEnvironment[]>([]);
  const [apiHistory, setApiHistory] = useState<APIHistoryItem[]>([]);
  const [activeApiEnvId, setActiveApiEnvId] = useState<string>(() => {
    try {
      return localStorage.getItem('zidong_api_env_id') || '';
    } catch {
      return '';
    }
  });
  const [capabilities, setCapabilities] = useState<Record<EngineType, EngineCapabilities>>(
    {} as Record<EngineType, EngineCapabilities>,
  );

  // Do NOT auto-select or auto-query any connection on initial load
  const [selectedContext, setSelectedContext] = useState<SelectedTreeContext | null>(null);
  const [selectedObject, setSelectedObject] = useState<DatabaseObject | null>(null);
  const [objectCategory, setObjectCategory] = useState<ObjectCategory>('tables');
  const [objectsTabOpen, setObjectsTabOpen] = useState(false);
  const [tabs, setTabs] = useState<Array<WorkbenchTab | TerminalTab | AgentTab | ApiTab>>(() =>
    terminalOnly ? [{ id: 'terminal:0', kind: 'terminal', title: 'SSH 终端' }] : [],
  );
  const [activeTabId, setActiveTabId] = useState(terminalOnly ? 'terminal:0' : '');
  const [activeNav, setActiveNav] = useState<'database' | 'terminal' | 'agent' | 'api'>(terminalOnly ? 'terminal' : 'database');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() => readSidebarWidth());
  const [tabContextMenu, setTabContextMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const nextTerminalId = useRef(0);
  const [browserProxyHost, setBrowserProxyHost] = useState<BrowserProxyHost | null>(null);

  const [connModalOpen, setConnModalOpen] = useState(false);
  const [initialModalEngine, setInitialModalEngine] = useState<EngineType | undefined>(undefined);
  const [editingConn, setEditingConn] = useState<ConnectionView | null>(null);
  const [showRightPane, setShowRightPane] = useState(false);
  const [inspectorRevision, setInspectorRevision] = useState(0);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [globalIoModal, setGlobalIoModal] = useState<'import' | 'export' | null>(null);
  const [uninstallModalOpen, setUninstallModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('appearance');
  const [editingSSHHost, setEditingSSHHost] = useState<SSHHostView | null>(null);
  const [sshHostModalOpen, setSSHHostModalOpen] = useState(false);

  const openAISettings = () => {
    setSettingsInitialTab('ai');
    setSettingsOpen(true);
  };

  // Privacy protection & auto-lock state
  const [privacyConfig, setPrivacyConfig] = useState<PrivacyLockConfig>(() => readPrivacyLockConfig());
  const [isLocked, setIsLocked] = useState(() => isSessionLocked() && readPrivacyLockConfig().enabled && Boolean(readPrivacyLockConfig().passwordHash));
  const lastActivityRef = useRef<number>(Date.now());

  useEffect(() => {
    if (!privacyConfig.enabled || !privacyConfig.passwordHash) {
      if (isLocked) {
        setIsLocked(false);
        setSessionLocked(false);
      }
      return;
    }

    const onUserActivity = () => {
      lastActivityRef.current = Date.now();
    };

    const events: Array<keyof WindowEventMap> = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, onUserActivity, { passive: true }));

    const timer = setInterval(() => {
      if (isLocked) return;
      const idleMs = Date.now() - lastActivityRef.current;
      const timeoutMs = (privacyConfig.timeoutMinutes || 5) * 60 * 1000;
      if (idleMs >= timeoutMs) {
        setIsLocked(true);
        setSessionLocked(true);
      }
    }, 3000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, onUserActivity));
      clearInterval(timer);
    };
  }, [privacyConfig, isLocked]);

  const handleUnlock = () => {
    setIsLocked(false);
    setSessionLocked(false);
    lastActivityRef.current = Date.now();
  };

  const handleLockImmediately = () => {
    setIsLocked(true);
    setSessionLocked(true);
  };

  const showObjectDetails = () => {
    setInspectorRevision((revision) => revision + 1);
    setShowRightPane(true);
  };

  useEffect(() => {
    const close = () => {
      setTabContextMenu(null);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const refreshAISessions = async () => {
    try {
      const { sessions } = await aiApi.listSessions();
      const list = sessions || [];
      setAISessions(list);
      // Sync open AgentTab titles with persisted titles
      setTabs((prev) =>
        prev.map((t) => {
          if (t.kind !== 'agent') return t;
          const found = list.find((s) => s.id === t.sessionId);
          return found && found.title !== t.title ? { ...t, title: found.title } : t;
        }),
      );
    } catch {
      // ignore if AI store unavailable
    }
  };

  const openAgentSession = (sessionId: string, title?: string, initialPrompt?: string) => {
    const tabId = `agent:${sessionId}`;
    const existing = tabs.find((t) => t.id === tabId);
    if (!existing) {
      const found = aiSessions.find((s) => s.id === sessionId);
      setTabs((prev) => [
        ...prev,
        {
          id: tabId,
          kind: 'agent',
          sessionId,
          title: title || found?.title || '新对话',
          initialPrompt,
        },
      ]);
    }
    setActiveTabId(tabId);
  };

  const handleNewAgentSession = async (tpl?: AIPromptTemplate) => {
    try {
      const { session } = await aiApi.createSession({
        title: tpl ? tpl.title : '新对话',
      });
      await refreshAISessions();
      openAgentSession(session.id, session.title, tpl?.prompt);
    } catch (err) {
      console.error('新建 AI 会话失败:', err);
    }
  };

  const handleRenameAgentSession = async (sessionId: string, newTitle: string) => {
    try {
      await aiApi.updateSession(sessionId, { title: newTitle });
      await refreshAISessions();
    } catch (err) {
      console.error('重命名 AI 会话失败:', err);
    }
  };

  const handleDeleteAgentSession = async (sessionId: string) => {
    if (!window.confirm('确认删除该 AI 对话历史吗？')) return;
    try {
      await aiApi.deleteSession(sessionId);
      setTabs((prev) => prev.filter((t) => !(t.kind === 'agent' && t.sessionId === sessionId)));
      if (activeTabId === `agent:${sessionId}`) {
        setActiveTabId('');
      }
      await refreshAISessions();
    } catch (err) {
      console.error('删除 AI 会话失败:', err);
    }
  };

  const loadWorkspaceData = async () => {
    const [capsRes, connsRes] = await Promise.all([api.capabilities(), api.listConnections()]);
    const capMap = {} as Record<EngineType, EngineCapabilities>;
    for (const c of capsRes.engines || []) {
      capMap[c.engine] = c;
    }
    setCapabilities(capMap);
    setConnections(connsRes.connections || []);
    try {
      const { hosts } = await api.listSSHHosts();
      setSSHHosts(hosts || []);
      setSSHHostError('');
    } catch (error) {
      setSSHHostError(error instanceof Error ? error.message : '无法读取 SSH 主机');
    }
    await refreshAISessions();
    await refreshApiClientData();
  };

  const refreshApiClientData = async () => {
    try {
      const [colRes, envRes, hisRes] = await Promise.all([
        apiClient.listCollections(),
        apiClient.listEnvironments(),
        apiClient.listHistory(),
      ]);
      setApiCollections(colRes.collections || []);
      setApiEnvironments(envRes.environments || []);
      setApiHistory(hisRes.history || []);
    } catch {
      // ignore if API client store unavailable
    }
  };

  const handleChangeApiEnv = (envId: string) => {
    setActiveApiEnvId(envId);
    try {
      localStorage.setItem('zidong_api_env_id', envId);
    } catch {
      // ignore
    }
  };

  const openApiRequest = (req: APIRequestDef, location?: { collectionId?: string; folderId?: string }) => {
    const tabId = `api:${req.id}`;
    setTabs((prev) => {
      const existing = prev.find((t) => t.id === tabId);
      if (existing) return prev;
      return [
        ...prev,
        {
          id: tabId,
          kind: 'api',
          title: req.name || req.url || '新建请求',
          request: JSON.parse(JSON.stringify(req)),
          collectionId: location?.collectionId,
          folderId: location?.folderId,
          dirty: false,
        },
      ];
    });
    setActiveTabId(tabId);
  };

  const handleNewApiRequest = () => {
    const seq = tabs.filter((t) => t.kind === 'api').length + 1;
    const req = createDefaultAPIRequest({ name: `新建请求 #${seq}` });
    openApiRequest(req);
  };

  useEffect(() => {
    api
      .authStatus()
      .then(async (res) => {
        setAuthEnabled(res.authEnabled);
        setAuthenticated(res.authenticated);
        setCurrentUser(res.username || '');
        if (res.authenticated) {
          await loadWorkspaceData();
        }
      })
      .catch(() => {
        setAuthenticated(false);
      })
      .finally(() => {
        setAuthLoading(false);
      });
  }, []);

  const handleLoginSuccess = async (user: string) => {
    setAuthenticated(true);
    setCurrentUser(user);
    await loadWorkspaceData();
  };

  const handleLogout = async () => {
    await api.logout();
    setAuthenticated(false);
    setTabs([]);
    setSSHHosts([]);
    setObjectsTabOpen(false);
    setActiveTabId('');
  };

  const openNewConnectionModal = (engine?: EngineType) => {
    setEditingConn(null);
    setInitialModalEngine(engine);
    setConnModalOpen(true);
  };

  const openTab = (tab: WorkbenchTab | TerminalTab | AgentTab | ApiTab) => {
    setTabs((prev) => {
      const existing = prev.find((t) => t.id === tab.id);
      if (existing) return prev;
      return [...prev, tab];
    });
    setActiveTabId(tab.id);
  };

  const openTerminal = ({ settings, saved, host, autoConnect, encoding, title, initialSource }: {
    settings?: TerminalSSHSettings;
    saved?: ConnectionView;
    host?: SSHHostView;
    encoding?: TerminalEncoding;
    title?: string;
    autoConnect?: boolean;
    initialSource?: 'direct' | 'saved' | 'local';
  } = {}) => {
    const effectiveSource = !isDesktop && initialSource === 'local' ? 'direct' : initialSource;
    const id = `terminal:${++nextTerminalId.current}`;
    openTab({
      id,
      kind: 'terminal',
      title: title || (effectiveSource === 'local' ? '本机终端 (CMD)' : (host?.name || saved?.name || settings?.host || 'SSH 终端')),
      initialSource: effectiveSource,
      initialSettings: settings,
      savedConnectionId: saved?.id,
      savedHostId: host?.id,
      autoConnect: autoConnect ?? Boolean(saved || host || effectiveSource === 'local'),
      encoding,
    });
    setActiveNav('terminal');
    setSidebarOpen(true);
  };

  const handleCloneTerminal = (target: TerminalTarget, title?: string, encoding?: TerminalEncoding) => {
    if ('local' in target) {
      if (!isDesktop) return;
      openTerminal({
        initialSource: 'local',
        autoConnect: true,
        title: title || (target.shell === 'powershell' ? '本机终端 (PowerShell)' : '本机终端 (CMD)'),
        encoding,
      });
    } else if ('sshHostId' in target) {
      const host = sshHosts.find((h) => h.id === target.sshHostId);
      if (host) openTerminal({ host, title, encoding });
    } else if ('connectionId' in target) {
      const saved = connections.find((entry) => entry.id === target.connectionId);
      if (saved?.ssh.enabled) openTerminal({ saved, title, encoding });
    } else {
      openTerminal({ settings: target.ssh, autoConnect: true, title, encoding });
    }
  };

  const showBrowserProxy = (target: TerminalTarget) => {
    const ssh = 'ssh' in target ? target.ssh
      : 'sshHostId' in target ? sshHosts.find((host) => host.id === target.sshHostId)
      : 'connectionId' in target ? connections.find((entry) => entry.id === target.connectionId)?.ssh
      : undefined;
    if (ssh) setBrowserProxyHost({ host: ssh.host, port: ssh.port, username: ssh.username });
  };

  const saveSSHHost = async (input: SSHHostSaveInput) => {
    const { host } = await api.createSSHHost(input);
    setSSHHosts((previous) => [...previous, host]);
    setSSHHostError('');
    return host;
  };

  const removeSSHHost = async (host: SSHHostView) => {
    if (!window.confirm(`确认删除 SSH 主机「${host.name}」吗？`)) return;
    try {
      await api.deleteSSHHost(host.id);
      setSSHHosts((previous) => previous.filter((item) => item.id !== host.id));
      setSSHHostError('');
    } catch (error) {
      setSSHHostError(error instanceof Error ? error.message : '删除 SSH 主机失败');
    }
  };

  const closeTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (id === OBJECTS_TAB_ID) {
      setObjectsTabOpen(false);
      if (activeTabId === OBJECTS_TAB_ID) {
        setActiveTabId(tabs.length > 0 ? tabs[tabs.length - 1].id : '');
      }
      return;
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        if (next.length > 0) {
          setActiveTabId(next[next.length - 1].id);
        } else if (objectsTabOpen) {
          setActiveTabId(OBJECTS_TAB_ID);
        } else {
          setActiveTabId('');
        }
      }
      return next;
    });
  };

  const closeOtherTabs = (tabId: string) => {
    setTabs((prev) => prev.filter((t) => t.id === tabId));
    if (tabId === OBJECTS_TAB_ID) {
      setTabs([]);
      setActiveTabId(OBJECTS_TAB_ID);
    } else {
      setObjectsTabOpen(false);
      setActiveTabId(tabId);
    }
  };

  const closeTabsToRight = (tabId: string) => {
    if (tabId === OBJECTS_TAB_ID) {
      setTabs([]);
      return;
    }
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      if (idx === -1) return prev;
      return prev.slice(0, idx + 1);
    });
  };

  const closeAllTabs = () => {
    setTabs([]);
    setObjectsTabOpen(false);
    setActiveTabId('');
  };

  // Global shortcut: Ctrl+B or Cmd+B to toggle left sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    let shouldCollapse = false;
    let latestW = startW;

    const onMove = (moveEvent: MouseEvent) => {
      const rawW = startW + (moveEvent.clientX - startX);
      if (rawW < 120) {
        shouldCollapse = true;
        setSidebarWidth(120);
      } else {
        shouldCollapse = false;
        latestW = Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, rawW));
        setSidebarWidth(latestW);
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (shouldCollapse) {
        setSidebarOpen(false);
      } else {
        saveSidebarWidth(latestW);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleNavClick = (nav: 'database' | 'terminal' | 'agent' | 'api') => {
    if (activeNav === nav) {
      setSidebarOpen((v) => !v);
    } else {
      setActiveNav(nav);
      setSidebarOpen(true);
      if (nav === 'agent' && !tabs.some((t) => t.kind === 'agent')) {
        if (aiSessions.length > 0) {
          openAgentSession(aiSessions[0].id, aiSessions[0].title);
        } else {
          void handleNewAgentSession();
        }
      }
      if (nav === 'api' && !tabs.some((t) => t.kind === 'api')) {
        handleNewApiRequest();
      }
    }
  };

  const openObjectsOverview = (cat: ObjectCategory, ctx?: SelectedTreeContext) => {
    if (ctx) {
      setSelectedContext(ctx);
    } else if (!selectedContext && connections.length > 0) {
      setSelectedContext({
        connection: connections[0],
        database: connections[0].database || '',
        schema: '',
      });
    }
    setObjectCategory(cat);
    setObjectsTabOpen(true);
    setActiveTabId(OBJECTS_TAB_ID);
  };

  const handleOpenTableData = (conn: ConnectionView, database: string, schema: string, table: string) => {
    setSelectedContext({ connection: conn, database, schema });
    setSelectedObject({ name: table, type: 'TABLE', schema });
    const id = `data:${conn.id}:${database}:${schema}:${table}`;
    openTab({
      id,
      kind: 'data',
      title: `${table}`,
      connectionId: conn.id,
      engine: conn.engine,
      database,
      schema,
      table,
    });
  };

  const handleDesignTable = (
    conn: ConnectionView,
    database: string,
    schema: string,
    table: string,
    mode: 'create' | 'alter',
  ) => {
    setSelectedContext({ connection: conn, database, schema });
    const id =
      mode === 'create'
        ? `design:create:${conn.id}:${database}:${schema}:${Date.now()}`
        : `design:alter:${conn.id}:${database}:${schema}:${table}`;
    openTab({
      id,
      kind: 'design',
      title: mode === 'create' ? `新建表 (${database || conn.name})` : `设计 · ${table}`,
      connectionId: conn.id,
      engine: conn.engine,
      database,
      schema,
      table,
      mode,
    });
  };

  const handleOpenQuery = (conn: ConnectionView, database: string, schema: string, initialSql?: string) => {
    setSelectedContext({ connection: conn, database, schema });
    const seq = tabs.filter((t) => t.kind === 'query').length + 1;
    const id = `query:${conn.id}:${Date.now()}`;
    openTab({
      id,
      kind: 'query',
      title: `查询 #${seq} · ${conn.name}`,
      connectionId: conn.id,
      engine: conn.engine,
      database,
      schema,
      initialSql,
    });
  };

  const resolveActiveTarget = (): { conn: ConnectionView; database: string; schema: string } | null => {
    if (connections.length === 0) return null;
    const active = tabs.find((t) => t.id === activeTabId);
    if (active && active.kind !== 'terminal' && active.kind !== 'agent' && active.kind !== 'api') {
      const conn = connections.find((c) => c.id === active.connectionId) || connections[0];
      return { conn, database: active.database, schema: active.schema };
    }
    if (selectedContext) {
      const conn = connections.find((c) => c.id === selectedContext.connection.id) || connections[0];
      return {
        conn,
        database: selectedContext.database || conn.database || '',
        schema: selectedContext.schema,
      };
    }
    return { conn: connections[0], database: connections[0].database || '', schema: '' };
  };

  const handleQuickNewQuery = () => {
    const target = resolveActiveTarget();
    if (!target) {
      openNewConnectionModal();
      return;
    }
    handleOpenQuery(target.conn, target.database, target.schema);
  };

  const handleDeleteConnection = async (conn: ConnectionView) => {
    if (!window.confirm(`确认删除连接「${conn.name}」吗？`)) return;
    await api.deleteConnection(conn.id);
    setConnections((prev) => prev.filter((c) => c.id !== conn.id));
    setTabs((prev) => prev.filter((t) => t.kind === 'terminal' || t.kind === 'agent' || t.kind === 'api' || t.connectionId !== conn.id));
    if (selectedContext?.connection.id === conn.id) {
      setSelectedContext(null);
      setSelectedObject(null);
    }
  };

  const handleDisconnectConnection = async (conn: ConnectionView) => {
    await api.disconnectConnection(conn.id);
  };

  if (authLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface-base text-xs font-medium text-content-muted">
        正在加载 紫东直连...
      </div>
    );
  }

  if (authEnabled && !authenticated) {
    return <LoginModal onSuccess={(user) => void handleLoginSuccess(user)} />;
  }

  const activeTarget = resolveActiveTarget();
  const hasAnyOpenTab = objectsTabOpen || tabs.length > 0;
  const terminalTabs = tabs.filter((tab): tab is TerminalTab => tab.kind === 'terminal');
  const activeTerminal = terminalTabs.find((tab) => tab.id === activeTabId);
  const sshNavigation = (
    <SSHSidebar
      connections={connections}
      hosts={sshHosts}
      sessions={terminalTabs}
      activeTabId={activeTabId}
      error={sshHostError}
      onNew={() => openTerminal()}
      onNewLocal={
        isDesktop
          ? (shell) =>
              openTerminal({
                initialSource: 'local',
                title: shell === 'powershell' ? '本机终端 (PowerShell)' : '本机终端 (CMD)',
              })
          : undefined
      }
      onOpenHost={(host) => openTerminal({ host })}
      onEditHost={(host) => {
        setEditingSSHHost(host);
        setSSHHostModalOpen(true);
      }}
      onDeleteHost={(host) => void removeSSHHost(host)}
      onOpenSaved={(saved) => openTerminal({ saved })}
      onSelectSession={setActiveTabId}
      onCloseSession={(id) => {
        const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
        closeTab(id, synthetic);
      }}
      onToggleCollapse={() => setSidebarOpen(false)}
    />
  );
  const newTerminalWindow = (
    <a href={terminalWindowURL} target="_blank" rel="noopener noreferrer" className="apple-btn-secondary"
      title="在新浏览器标签中打开终端">
      <ExternalLink className="h-4 w-4" /> 新终端页面
    </a>
  );

  const getTabInfo = (tab: WorkbenchTab | TerminalTab | AgentTab | ApiTab) => {
    if (tab.kind === 'api') {
      const m = (tab.request.method || 'GET').toUpperCase();
      return {
        icon: (
          <span className={`font-mono text-[9.5px] font-bold shrink-0 ${methodBadgeColor(m)}`}>
            {m.slice(0, 4)}
          </span>
        ),
        title: `${tab.request.name || tab.title}${tab.dirty ? ' *' : ''}`,
        subtitle: tab.request.url || 'HTTP 接口测试',
        indicatorColor: 'bg-amber-400',
      };
    }
    if (tab.kind === 'agent') {
      return {
        icon: <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-400" />,
        title: tab.title,
        subtitle: 'AI Agent',
        indicatorColor: 'bg-indigo-400',
      };
    }
    if (tab.kind === 'terminal') {
      const isLocal = tab.initialSource === 'local' || tab.title.includes('本机');
      return {
        icon: isLocal ? (
          <Monitor className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
        ) : (
          <Terminal className="h-3.5 w-3.5 shrink-0 text-icon-cyan" />
        ),
        title: tab.title,
        subtitle: isLocal ? 'Local Pipe' : 'SSH 远程',
        indicatorColor: 'bg-emerald-400',
      };
    }
    if (tab.kind === 'data') {
      const conn = connections.find((c) => c.id === tab.connectionId);
      const sub = conn ? `${conn.name} · ${tab.database}` : tab.database;
      if (tab.engine === 'milvus') {
        return {
          icon: <Layers className="h-3.5 w-3.5 shrink-0 text-violet-400" />,
          title: tab.table,
          subtitle: sub,
          indicatorColor: 'bg-violet-400',
        };
      }
      if (tab.engine === 'redis') {
        return {
          icon: <KeyRound className="h-3.5 w-3.5 shrink-0 text-rose-400" />,
          title: `Redis · ${tab.database || 'db0'}`,
          subtitle: conn ? conn.name : 'Redis',
          indicatorColor: 'bg-rose-400',
        };
      }
      if (tab.engine === 'mongodb') {
        return {
          icon: <Layers className="h-3.5 w-3.5 shrink-0 text-emerald-400" />,
          title: tab.table,
          subtitle: sub,
          indicatorColor: 'bg-emerald-400',
        };
      }
      if (tab.engine === 'elasticsearch' || tab.engine === 'opensearch') {
        return {
          icon: <Database className="h-3.5 w-3.5 shrink-0 text-amber-400" />,
          title: tab.table,
          subtitle: sub,
          indicatorColor: 'bg-amber-400',
        };
      }
      if (tab.engine === 'qdrant' || tab.engine === 'weaviate' || tab.engine === 'tencent_vectordb') {
        return {
          icon: <Layers className="h-3.5 w-3.5 shrink-0 text-violet-400" />,
          title: tab.table,
          subtitle: sub,
          indicatorColor: 'bg-violet-400',
        };
      }
      return {
        icon: <Table2 className="h-3.5 w-3.5 shrink-0 text-icon-cyan" />,
        title: tab.table,
        subtitle: sub,
        indicatorColor: 'bg-sky-400',
      };
    }
    if (tab.kind === 'query') {
      const conn = connections.find((c) => c.id === tab.connectionId);
      const sub = conn ? `${conn.name} · ${tab.database}` : tab.database || 'SQL';
      return {
        icon: <Terminal className="h-3.5 w-3.5 shrink-0 text-icon-green" />,
        title: tab.title,
        subtitle: sub,
        indicatorColor: 'bg-emerald-400',
      };
    }
    if (tab.kind === 'design') {
      const conn = connections.find((c) => c.id === tab.connectionId);
      const sub = conn ? `${conn.name} · ${tab.database}` : tab.database;
      const isSearchEng = tab.engine === 'elasticsearch' || tab.engine === 'opensearch';
      const isColEngine =
        tab.engine === 'milvus' ||
        tab.engine === 'mongodb' ||
        tab.engine === 'qdrant' ||
        tab.engine === 'weaviate' ||
        tab.engine === 'tencent_vectordb';
      return {
        icon: isSearchEng
          ? <Database className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          : isColEngine
          ? <Layers className={`h-3.5 w-3.5 shrink-0 ${tab.engine === 'mongodb' ? 'text-emerald-400' : 'text-violet-400'}`} />
          : <Wrench className="h-3.5 w-3.5 shrink-0 text-icon-orange" />,
        title: isSearchEng ? '新建索引' : isColEngine ? '新建集合' : tab.table ? `设计: ${tab.table}` : '新建表',
        subtitle: sub,
        indicatorColor: isSearchEng ? 'bg-amber-400' : isColEngine ? 'bg-violet-400' : 'bg-amber-400',
      };
    }
    return {
      icon: <Layers className="h-3.5 w-3.5 shrink-0 text-icon-blue" />,
      title: '工作区',
      subtitle: '',
      indicatorColor: 'bg-slate-400',
    };
  };

  return (
    <div className="flex h-screen flex-col bg-surface-base text-content select-none">
      {/* Top Navigation / Action Bar */}
      {terminalOnly ? (
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-interaction/[0.08] bg-surface-toolbar px-3 text-sm">
          <div className="flex items-center gap-2">
            <BrandLogo className="h-5 w-5 shrink-0 drop-shadow-xs" />
            <span className="font-semibold text-strong">SSH 终端</span>
          </div>
          <div className="flex items-center gap-2">
            <TransferProgressPopover />
            <ThemeSwitcher />
            {newTerminalWindow}
            {authEnabled && (
              <button type="button" onClick={() => void handleLogout()} className="apple-btn-secondary px-2 py-1 text-xs">
                <LogOut className="h-3.5 w-3.5" /> 退出
              </button>
            )}
          </div>
        </header>
      ) : (
      <header className="relative z-30 flex h-10 shrink-0 items-center justify-between border-b border-interaction/[0.08] bg-surface-toolbar/95 px-3 backdrop-blur-xl">
        <div className="flex items-center gap-3">
          {/* App Brand & Sidebar Toggle */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className={`rounded-md p-1.5 transition-colors ${
                sidebarOpen
                  ? 'text-strong bg-interaction/[0.08] hover:bg-interaction/[0.15]'
                  : 'text-content-muted hover:bg-interaction/[0.1] hover:text-strong'
              }`}
              title={sidebarOpen ? '收起左侧栏 (Ctrl+B)' : '展开左侧栏 (Ctrl+B)'}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <BrandLogo className="h-5 w-5 shrink-0 drop-shadow-xs" />
            <span className="text-[13px] font-semibold tracking-tight text-strong">紫东直连</span>
            <span className="rounded bg-interaction/[0.08] px-1.5 py-0.5 text-[10px] font-medium text-content-muted">
              Web
            </span>
          </div>

          {/* Active Context Breadcrumb */}
          {activeTarget && (
            <div className="hidden items-center gap-1.5 text-xs text-content-muted md:flex">
              <span className="text-interaction/[0.3]">/</span>
              <span className="font-medium text-strong">{activeTarget.conn.name}</span>
              {activeTarget.database && (
                <>
                  <span className="text-interaction/[0.3]">·</span>
                  <span className="font-mono text-content-detail">{activeTarget.database}</span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Right Side Controls */}
        <div className="flex items-center gap-2">
          <TransferProgressPopover />
          <ThemeSwitcher />
          {newTerminalWindow}
          {!activeTerminal && (
            <button
              type="button"
              onClick={() => setShowRightPane((v) => !v)}
              className={showRightPane ? 'apple-btn-primary px-2.5 py-1 text-xs' : 'apple-btn-secondary px-2.5 py-1 text-xs'}
              title="显示/隐藏右侧属性、注释与 DDL 检查器"
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span className="hidden md:inline">注释与属性</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setUninstallModalOpen(true)}
            className="apple-btn-secondary px-2 py-1 text-xs text-icon-red hover:text-strong"
            title="卸载服务或清理重置工作台数据"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">卸载 / 清理</span>
          </button>

          {isDesktop && (
            <span
              className="hidden items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400 lg:inline-flex"
              title="所有密码与 SSH 私钥均通过 Windows DPAPI 或安全密钥环加密"
            >
              <Shield className="h-3 w-3" />
              DPAPI 安全保护
            </span>
          )}

          {authEnabled && (
            <div className="flex items-center gap-2 border-l border-interaction/[0.08] pl-2 text-xs text-content-muted">
              <span className="hidden font-medium text-content-secondary md:inline">{currentUser}</span>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="apple-btn-secondary px-2 py-1 text-xs"
                title="退出当前登录账户"
              >
                <LogOut className="h-3 w-3" />
                退出
              </button>
            </div>
          )}
        </div>
      </header>
      )}

      {/* Main Split Area */}
      <div className="flex min-h-0 flex-1">
        {/* Left Activity Bar (44px wide) */}
        {!terminalOnly && (
          <nav
            aria-label="活动栏"
            className="flex w-11 shrink-0 flex-col items-center justify-between border-r border-interaction/[0.08] bg-surface-toolbar/70 py-2 select-none"
          >
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleNavClick('database')}
                className={`activity-bar-btn ${activeNav === 'database' && sidebarOpen ? 'activity-bar-btn-active' : ''}`}
                title="数据库对象浏览器 (点击折叠/展开)"
              >
                <Database className="h-5 w-5 text-icon-blue" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('terminal')}
                className={`activity-bar-btn ${activeNav === 'terminal' && sidebarOpen ? 'activity-bar-btn-active' : ''}`}
                title={isDesktop ? '终端与主机 (SSH · 本机终端)' : '终端与主机 (SSH 远程终端 · SFTP · Docker)'}
              >
                <Terminal className="h-5 w-5 text-icon-cyan" strokeWidth={1.8} />
                {terminalTabs.length > 0 && (
                  <span className="absolute right-1.5 top-1.5 flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75"></span>
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-500"></span>
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('agent')}
                className={`activity-bar-btn ${activeNav === 'agent' && sidebarOpen ? 'activity-bar-btn-active' : ''}`}
                title="AI Agent 智能运维与跨资产协同"
              >
                <Sparkles className="h-5 w-5 text-indigo-400" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={() => handleNavClick('api')}
                className={`activity-bar-btn ${activeNav === 'api' && sidebarOpen ? 'activity-bar-btn-active' : ''}`}
                title="接口测试 (Postman / HTTP / SSH 跳板机透传)"
              >
                <Send className="h-5 w-5 text-amber-400" strokeWidth={1.8} />
              </button>
            </div>

            {/* Bottom tools in Activity Bar */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('appearance');
                  setSettingsOpen(true);
                }}
                className={`activity-bar-btn ${settingsOpen ? 'activity-bar-btn-active' : ''}`}
                title="偏好设置"
              >
                <Settings className="h-5 w-5" strokeWidth={1.8} />
              </button>
              {!activeTerminal && (
                <button
                  type="button"
                  onClick={() => setShowRightPane((v) => !v)}
                  className={`activity-bar-btn ${showRightPane ? 'activity-bar-btn-active' : ''}`}
                  title="右侧属性与 DDL 检查器"
                >
                  <PanelRight className="h-5 w-5" strokeWidth={1.8} />
                </button>
              )}
            </div>
          </nav>
        )}

        {/* Secondary Left Sidebar */}
        {terminalOnly ? (
          <aside className="w-64 shrink-0 overflow-y-auto border-r border-interaction/[0.08] bg-surface-panel">
            {sshNavigation}
          </aside>
        ) : (
          sidebarOpen && (
            activeNav === 'api' ? (
              <aside
                style={{ width: `${sidebarWidth}px` }}
                className="relative flex h-full shrink-0 flex-col border-r border-interaction/[0.08] bg-surface-panel select-none"
              >
                <ApiSidebar
                  collections={apiCollections}
                  environments={apiEnvironments}
                  history={apiHistory}
                  activeEnvId={activeApiEnvId}
                  activeRequestId={activeTabId.startsWith('api:') ? activeTabId.slice(4) : undefined}
                  onChangeActiveEnv={handleChangeApiEnv}
                  onRefreshAll={refreshApiClientData}
                  onOpenRequest={openApiRequest}
                  onNewRequest={handleNewApiRequest}
                />
                <div
                  onMouseDown={startSidebarResize}
                  onDoubleClick={() => {
                    setSidebarWidth(SIDEBAR_WIDTH.initial);
                    saveSidebarWidth(SIDEBAR_WIDTH.initial);
                  }}
                  title="左右拖动调整侧边栏宽度（双击恢复默认宽度）"
                  className="group absolute -right-1.5 top-0 z-30 flex h-full w-3 cursor-col-resize items-center justify-center transition-colors hover:bg-accent/40"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSidebarOpen(false);
                    }}
                    title="收起接口测试侧边栏 (Ctrl+B)"
                    className="flex h-10 w-3 items-center justify-center rounded-r border border-l-0 border-interaction/[0.18] bg-surface-panel/90 text-content-muted shadow-xs hover:w-4 hover:bg-surface-popup hover:text-strong transition-all"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                </div>
              </aside>
            ) : activeNav === 'agent' ? (
              <aside
                style={{ width: `${sidebarWidth}px` }}
                className="relative flex h-full shrink-0 flex-col border-r border-interaction/[0.08] bg-surface-panel select-none"
              >
                <AgentSidebar
                  sessions={aiSessions}
                  activeSessionId={activeTabId.startsWith('agent:') ? activeTabId.slice(6) : null}
                  onNewSession={() => void handleNewAgentSession()}
                  onSelectSession={(id) => openAgentSession(id)}
                  onRenameSession={(id, nextTitle) => void handleRenameAgentSession(id, nextTitle)}
                  onDeleteSession={(id) => void handleDeleteAgentSession(id)}
                  onStartFromTemplate={(tpl) => void handleNewAgentSession(tpl)}
                  onToggleCollapse={() => setSidebarOpen(false)}
                />
                <div
                  onMouseDown={startSidebarResize}
                  onDoubleClick={() => {
                    setSidebarWidth(SIDEBAR_WIDTH.initial);
                    saveSidebarWidth(SIDEBAR_WIDTH.initial);
                  }}
                  title="左右拖动调整侧边栏宽度（双击恢复默认宽度）"
                  className="group absolute -right-1.5 top-0 z-30 flex h-full w-3 cursor-col-resize items-center justify-center transition-colors hover:bg-accent/40"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSidebarOpen(false);
                    }}
                    title="收起 AI 会话侧边栏 (Ctrl+B)"
                    className="flex h-10 w-3 items-center justify-center rounded-r border border-l-0 border-interaction/[0.18] bg-surface-panel/90 text-content-muted shadow-xs hover:w-4 hover:bg-surface-popup hover:text-strong transition-all"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                </div>
              </aside>
            ) : activeNav === 'terminal' ? (
              <aside
                style={{ width: `${sidebarWidth}px` }}
                className="relative flex h-full shrink-0 flex-col border-r border-interaction/[0.08] bg-surface-panel select-none"
              >
                {sshNavigation}
                <div
                  onMouseDown={startSidebarResize}
                  onDoubleClick={() => {
                    setSidebarWidth(SIDEBAR_WIDTH.initial);
                    saveSidebarWidth(SIDEBAR_WIDTH.initial);
                  }}
                  title="左右拖动调整侧边栏宽度（双击恢复默认宽度）"
                  className="group absolute -right-1.5 top-0 z-30 flex h-full w-3 cursor-col-resize items-center justify-center transition-colors hover:bg-accent/40"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSidebarOpen(false);
                    }}
                    title="收起终端侧边栏 (Ctrl+B)"
                    className="flex h-10 w-3 items-center justify-center rounded-r border border-l-0 border-interaction/[0.18] bg-surface-panel/90 text-content-muted shadow-xs hover:w-4 hover:bg-surface-popup hover:text-strong transition-all"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                </div>
              </aside>
            ) : (
              <SidebarTree
                connections={connections}
                capabilities={capabilities}
                selectedContext={selectedContext}
                selectedObject={selectedObject}
                onSelectContext={(ctx) => setSelectedContext(ctx)}
                onSelectObject={(obj) => setSelectedObject(obj)}
                onOpenObjectsOverview={(cat, ctx) => openObjectsOverview(cat, ctx)}
                onNewConnection={(eng) => openNewConnectionModal(eng)}
                onEditConnection={(c) => {
                  setEditingConn(c);
                  setConnModalOpen(true);
                }}
                onDeleteConnection={(c) => void handleDeleteConnection(c)}
                onDisconnectConnection={(c) => void handleDisconnectConnection(c)}
                onOpenTableData={handleOpenTableData}
                onDesignTable={handleDesignTable}
                onOpenQuery={handleOpenQuery}
                onShowDetails={showObjectDetails}
                onOpenTerminal={(saved) => openTerminal({ saved })}
                onSaveSSHHost={async (connection) => {
                  await saveSSHHost({ connectionId: connection.id, name: connection.ssh.host });
                }}
                onOpenImportExport={(mode, ctx, table) => {
                  setSelectedContext(ctx);
                  if (table) setSelectedObject({ name: table, type: 'TABLE' });
                  setGlobalIoModal(mode);
                }}
                refreshSignal={refreshSignal}
                onToggleCollapse={() => setSidebarOpen(false)}
              />
            )
          )
        )}

        {/* Center Multi-Tab Workspace */}
        <main className="relative flex min-w-0 flex-1 flex-col bg-surface-base">
          {/* Folded Sidebar Quick Expand Pill */}
          {!sidebarOpen && !terminalOnly && (
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              title="展开左侧栏 (Ctrl+B)"
              className="absolute left-0 top-1/2 z-30 -translate-y-1/2 flex h-14 w-3.5 items-center justify-center rounded-r-md border border-l-0 border-interaction/[0.18] bg-surface-panel/95 text-content-muted shadow-md hover:w-5 hover:bg-surface-popup hover:text-strong transition-all"
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          )}
          {/* HexHub / VS Code Style Tab Bar (Only shown when at least 1 tab is open) */}
          {hasAnyOpenTab && (
            <div className="flex items-center gap-1 overflow-x-auto border-b border-interaction/[0.08] bg-surface-panel px-2 py-1">
              {objectsTabOpen && (
                <div
                  onClick={() => setActiveTabId(OBJECTS_TAB_ID)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTabContextMenu({ x: e.clientX, y: e.clientY, tabId: OBJECTS_TAB_ID });
                  }}
                  className={`group studio-tab ${activeTabId === OBJECTS_TAB_ID ? 'studio-tab-active' : ''}`}
                  title={`对象总览 (${selectedContext?.database || ''}) - 右键更多操作`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400 opacity-90" />
                    <Layers className="h-3.5 w-3.5 shrink-0 text-icon-blue" />
                    <div className="flex flex-col text-left leading-none min-w-0">
                      <span className="max-w-[120px] truncate text-[12px] font-medium text-strong">
                        {objectCategory === 'tables' ? '表总览' : objectCategory === 'views' ? '视图总览' : '查询历史'}
                      </span>
                      {selectedContext?.database && (
                        <span className="max-w-[120px] truncate pt-0.5 text-[9.5px] font-mono text-content-muted opacity-80">
                          {selectedContext.database}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => closeTab(OBJECTS_TAB_ID, e)}
                    aria-label="关闭对象总览"
                    className="studio-tab-close"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              {tabs.map((tab) => {
                const isActive = tab.id === activeTabId;
                const info = getTabInfo(tab);
                return (
                  <div
                    key={tab.id}
                    onClick={() => setActiveTabId(tab.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setTabContextMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
                    }}
                    className={`group studio-tab ${isActive ? 'studio-tab-active' : ''}`}
                    title={`${info.title} (${info.subtitle}) - 右键更多操作`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${info.indicatorColor} opacity-90`} />
                      {info.icon}
                      <div className="flex flex-col text-left leading-none min-w-0">
                        <span className="max-w-[130px] truncate text-[12px] font-medium text-strong">
                          {info.title}
                        </span>
                        {info.subtitle && (
                          <span className="max-w-[130px] truncate pt-0.5 text-[9.5px] font-mono text-content-muted opacity-80">
                            {info.subtitle}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => closeTab(tab.id, e)}
                      aria-label={`关闭 ${info.title}`}
                      className="studio-tab-close"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}

              {/* Quick New Query Tab Button */}
              <button
                type="button"
                onClick={handleQuickNewQuery}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                title="新建 SQL 查询标签"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Tab Context Menu */}
          {tabContextMenu && (
            <div
              className="fixed z-50 min-w-[130px] rounded-lg border border-interaction/[0.12] bg-surface-menu/95 p-1 text-[12px] shadow-2xl backdrop-blur-2xl"
              style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                  closeTab(tabContextMenu.tabId, synthetic);
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <X className="h-3.5 w-3.5" />
                关闭标签
              </button>
              <button
                type="button"
                onClick={() => {
                  closeOtherTabs(tabContextMenu.tabId);
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <span>关闭其他标签</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  closeTabsToRight(tabContextMenu.tabId);
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <span>关闭右侧标签</span>
              </button>
              <div className="my-1 border-t border-interaction/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  closeAllTabs();
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-rose-400 hover:bg-rose-500/20"
              >
                <span>关闭所有标签</span>
              </button>
            </div>
          )}

          {/* Tab Content or Clean Apple Empty State */}
          <div className="min-h-0 flex-1">
            {!hasAnyOpenTab && terminalOnly ? (
              <div className="flex h-full items-center justify-center">
                <button type="button" className="apple-btn-primary" onClick={() => openTerminal()}>
                  <Plus className="h-4 w-4" /> 新建 SSH 终端
                </button>
              </div>
            ) : !hasAnyOpenTab ? (
              <div className="flex h-full flex-col items-center justify-center gap-6 p-8 text-center">
                <BrandLogo className="h-20 w-20 drop-shadow-xl" />
                <div className="space-y-2">
                  <h2 className="text-[18px] font-semibold tracking-tight text-strong">
                    {connections.length > 0 ? '从左侧导航树选择数据表开始操作' : '欢迎使用 紫东直连'}
                  </h2>
                  <p className="max-w-lg text-[14px] leading-relaxed text-content-muted">
                    {connections.length > 0
                      ? '在左侧展开连接与数据库后，点击任意表或 Milvus 集合即可直接打开工作台；也可随时新建 SQL 查询或设计新表。'
                      : '支持 MySQL、PostgreSQL、SQLite、SQL Server、Oracle、达梦 DM8 与 Milvus 向量数据库，内置 SSH 隧道与可视化设计器。'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  {connections.length > 0 && (
                    <button
                      type="button"
                      onClick={handleQuickNewQuery}
                      className="apple-btn-primary px-5 py-2 text-[14px]"
                    >
                      <Terminal className="h-4 w-4" />
                      新建 SQL 查询
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openNewConnectionModal()}
                    className={
                      connections.length > 0
                        ? 'apple-btn-secondary px-5 py-2 text-[14px]'
                        : 'apple-btn-primary px-5 py-2 text-[14px]'
                    }
                  >
                    <Plus className="h-4 w-4" />
                    新建数据库连接
                  </button>
                </div>
              </div>
            ) : (
              <>
                {objectsTabOpen && (
                  <div className={activeTabId === OBJECTS_TAB_ID ? 'h-full' : 'hidden'}>
                    <ObjectBrowserPane
                      connections={connections}
                      capabilities={capabilities}
                      connection={selectedContext?.connection || connections[0] || null}
                      database={selectedContext?.database || ''}
                      schema={selectedContext?.schema || ''}
                      category={objectCategory}
                      onCategoryChange={setObjectCategory}
                      selectedObject={selectedObject}
                      onSelectObject={setSelectedObject}
                      onSelectDatabaseSchema={(conn, dbName, schName) => {
                        setSelectedContext({ connection: conn, database: dbName, schema: schName });
                      }}
                      onOpenTableData={handleOpenTableData}
                      onDesignTable={handleDesignTable}
                      onOpenQuery={handleOpenQuery}
                      onNewConnection={(eng) => openNewConnectionModal(eng)}
                      refreshSignal={refreshSignal}
                      onObjectsChanged={() => setRefreshSignal((n) => n + 1)}
                      onShowDetails={showObjectDetails}
                    />
                  </div>
                )}

                {tabs.map((tab) => {
                  const hidden = tab.id !== activeTabId;
                  return (
                    <div key={tab.id} className={hidden ? 'hidden' : 'h-full'}>
                      {tab.kind === 'api' && (
                        <ApiWorkspace
                          request={tab.request}
                          collectionId={tab.collectionId}
                          folderId={tab.folderId}
                          collections={apiCollections}
                          environments={apiEnvironments}
                          activeEnvId={activeApiEnvId}
                          sshHosts={sshHosts}
                          connections={connections}
                          onChangeRequest={(nextReq, dirty) => {
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.id === tab.id && t.kind === 'api'
                                  ? {
                                      ...t,
                                      title: nextReq.name || nextReq.url || '新建请求',
                                      request: nextReq,
                                      dirty: dirty ?? t.dirty,
                                    }
                                  : t,
                              ),
                            );
                          }}
                          onSavedToCollection={(colId, fldId) => {
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.id === tab.id && t.kind === 'api'
                                  ? { ...t, collectionId: colId, folderId: fldId, dirty: false }
                                  : t,
                              ),
                            );
                          }}
                          onRefreshAll={refreshApiClientData}
                        />
                      )}
                      {tab.kind === 'agent' && (
                        <AgentWorkspace
                          sessionId={tab.sessionId}
                          sshHosts={sshHosts}
                          connections={connections}
                          onSessionChanged={() => void refreshAISessions()}
                          onOpenAISettings={openAISettings}
                          initialPrompt={tab.initialPrompt}
                        />
                      )}
                      {tab.kind === 'terminal' && (
                        <React.Suspense fallback={<div role="status" className="p-4 text-sm text-slate-400">正在加载 SSH 终端</div>}>
                          <TerminalPanes
                            active={!hidden}
                            initialTitle={tab.title}
                            connections={connections}
                            sshHosts={sshHosts}
                            initialSource={tab.initialSource ?? (tab.savedConnectionId || tab.savedHostId ? 'saved' : 'direct')}
                            initialConnectionId={tab.savedConnectionId || selectedContext?.connection.id}
                            initialHostId={tab.savedHostId}
                            autoConnect={tab.autoConnect ?? Boolean(tab.savedConnectionId || tab.savedHostId || tab.initialSource === 'local')}
                            initialSettings={tab.initialSettings}
                            initialEncoding={tab.encoding}
                            onSaveHost={saveSSHHost}
                            onDestinationChange={(title) => setTabs((previous) =>
                              previous.map((item) => item.id === tab.id && item.title !== title ? { ...item, title } : item),
                            )}
                            onCloneTerminal={handleCloneTerminal}
                            onBrowserProxy={showBrowserProxy}
                            onOpenAISettings={openAISettings}
                          />
                        </React.Suspense>
                      )}
                      {tab.kind === 'data' && tab.engine === 'milvus' && (
                        <MilvusWorkspace
                          connectionId={tab.connectionId}
                          database={tab.database}
                          collection={tab.table}
                          initialSubTab={tab.initialMilvusTab}
                          onCollectionChanged={() => setRefreshSignal((n) => n + 1)}
                          onCollectionDropped={() => {
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                          }}
                        />
                      )}
                      {tab.kind === 'data' && tab.engine === 'redis' && (
                        <RedisWorkspace
                          connectionId={tab.connectionId}
                          database={tab.database || 'db0'}
                        />
                      )}
                      {tab.kind === 'data' && tab.engine === 'mongodb' && (
                        <MongoWorkspace
                          connectionId={tab.connectionId}
                          database={tab.database}
                          collection={tab.table}
                          onCollectionChanged={() => setRefreshSignal((n) => n + 1)}
                          onCollectionDropped={() => {
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                          }}
                        />
                      )}
                      {tab.kind === 'data' && (tab.engine === 'elasticsearch' || tab.engine === 'opensearch') && (
                        <SearchWorkspace
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          indexName={tab.table}
                          onIndexChanged={() => setRefreshSignal((n) => n + 1)}
                          onIndexDropped={() => {
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                          }}
                        />
                      )}
                      {tab.kind === 'data' &&
                        (tab.engine === 'qdrant' || tab.engine === 'weaviate' || tab.engine === 'tencent_vectordb') && (
                        <VectorStoreWorkspace
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          database={tab.database}
                          collection={tab.table}
                          onCollectionChanged={() => setRefreshSignal((n) => n + 1)}
                          onCollectionDropped={() => {
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                          }}
                        />
                      )}
                      {tab.kind === 'data' &&
                        tab.engine !== 'milvus' &&
                        tab.engine !== 'redis' &&
                        tab.engine !== 'mongodb' &&
                        tab.engine !== 'elasticsearch' &&
                        tab.engine !== 'opensearch' &&
                        tab.engine !== 'qdrant' &&
                        tab.engine !== 'weaviate' &&
                        tab.engine !== 'tencent_vectordb' && (
                        <DataGridTab
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          database={tab.database}
                          schema={tab.schema}
                          table={tab.table}
                          onOpenDesign={() => {
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            if (conn) {
                              handleDesignTable(conn, tab.database, tab.schema, tab.table, 'alter');
                            }
                          }}
                          onOpenSql={(sqlText) => {
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            if (conn) {
                              handleOpenQuery(conn, tab.database, tab.schema, sqlText);
                            }
                          }}
                        />
                      )}
                      {tab.kind === 'query' && (
                        <SqlWorkspace
                          connections={connections}
                          capabilities={capabilities}
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          database={tab.database}
                          schema={tab.schema}
                          initialSql={tab.initialSql}
                          onContextChange={(conn, dbName, schName) => {
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.id === tab.id && t.kind === 'query'
                                  ? {
                                      ...t,
                                      connectionId: conn.id,
                                      engine: conn.engine,
                                      database: dbName,
                                      schema: schName,
                                      title: `查询 · ${conn.name}`,
                                    }
                                  : t,
                              ),
                            );
                          }}
                          onOpenAISettings={openAISettings}
                        />
                      )}
                      {tab.kind === 'design' && tab.engine === 'milvus' && (
                        <MilvusCreateCollectionView
                          connectionId={tab.connectionId}
                          database={tab.database}
                          onCreated={(colName) => {
                            setRefreshSignal((n) => n + 1);
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                            if (conn) {
                              handleOpenTableData(conn, tab.database, '', colName);
                            }
                          }}
                        />
                      )}
                      {tab.kind === 'design' && tab.engine === 'mongodb' && (
                        <MongoCreateCollectionView
                          connectionId={tab.connectionId}
                          database={tab.database}
                          onCreated={(colName) => {
                            setRefreshSignal((n) => n + 1);
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                            if (conn) {
                              handleOpenTableData(conn, tab.database, '', colName);
                            }
                          }}
                        />
                      )}
                      {tab.kind === 'design' && (tab.engine === 'elasticsearch' || tab.engine === 'opensearch') && (
                        <SearchCreateIndexView
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          onCreated={(idxName) => {
                            setRefreshSignal((n) => n + 1);
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                            if (conn) {
                              handleOpenTableData(conn, tab.database, '', idxName);
                            }
                          }}
                        />
                      )}
                      {tab.kind === 'design' &&
                        (tab.engine === 'qdrant' || tab.engine === 'weaviate' || tab.engine === 'tencent_vectordb') && (
                        <VectorStoreCreateCollectionView
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          database={tab.database}
                          onCreated={(colName) => {
                            setRefreshSignal((n) => n + 1);
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            const synthetic = { stopPropagation: () => {} } as React.MouseEvent;
                            closeTab(tab.id, synthetic);
                            if (conn) {
                              handleOpenTableData(conn, tab.database, '', colName);
                            }
                          }}
                        />
                      )}
                      {tab.kind === 'design' &&
                        tab.engine !== 'milvus' &&
                        tab.engine !== 'mongodb' &&
                        tab.engine !== 'elasticsearch' &&
                        tab.engine !== 'opensearch' &&
                        tab.engine !== 'qdrant' &&
                        tab.engine !== 'weaviate' &&
                        tab.engine !== 'tencent_vectordb' && (
                        <StructureDesigner
                          connectionId={tab.connectionId}
                          engine={tab.engine}
                          capabilities={capabilities[tab.engine]}
                          database={tab.database}
                          schema={tab.schema}
                          table={tab.table}
                          mode={tab.mode}
                          onApplied={(finalTable) => {
                            setRefreshSignal((n) => n + 1);
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.id === tab.id && t.kind === 'design'
                                  ? { ...t, table: finalTable, mode: 'alter', title: `设计 · ${finalTable}` }
                                  : t,
                              ),
                            );
                          }}
                          onOpenData={(tblName) => {
                            const conn = connections.find((c) => c.id === tab.connectionId);
                            if (conn) {
                              handleOpenTableData(conn, tab.database, tab.schema, tblName);
                            }
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </main>

        {/* Right Collapsible Property & DDL Inspector */}
        {showRightPane && !activeTerminal && (
          <RightInfoPane
            key={inspectorRevision}
            connection={selectedContext?.connection || connections[0] || null}
            database={selectedContext?.database || ''}
            schema={selectedContext?.schema || ''}
            selectedObject={selectedObject}
            onOpenTableData={handleOpenTableData}
            onDesignTable={handleDesignTable}
            onOpenQuery={handleOpenQuery}
            onCommentUpdated={() => setRefreshSignal((n) => n + 1)}
          />
        )}
      </div>

      {/* Bottom macOS Status Bar */}
      <footer className="flex h-8 shrink-0 items-center justify-between border-t border-interaction/[0.08] bg-surface-panel px-4 text-[12.5px] text-content-muted">
        <div className="flex items-center gap-2.5 truncate">
          {activeTerminal ? (
            <span className="inline-flex min-w-0 items-center gap-2">
              <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-icon-lavender" />
              <span className="truncate">{activeTerminal.title}</span>
            </span>
          ) : selectedContext?.connection ? (
            <>
              <span className="flex items-center gap-1.5 font-medium text-content-secondary">
                <span className="h-2 w-2 rounded-full bg-icon-green" />
                <span>{selectedContext.connection.name}</span>
                <span className="text-content-subtle">({selectedContext.connection.engine.toUpperCase()})</span>
              </span>
              {selectedContext.database && (
                <>
                  <span className="text-interaction/[0.15]">/</span>
                  <span>{selectedContext.database}</span>
                </>
              )}
              {selectedContext.schema && (
                <>
                  <span className="text-interaction/[0.15]">/</span>
                  <span>{selectedContext.schema}</span>
                </>
              )}
              {selectedObject && (
                <>
                  <span className="text-interaction/[0.15]">/</span>
                  <span className="font-mono text-icon-blue">{selectedObject.name}</span>
                </>
              )}
              {selectedContext.connection.ssh.enabled && (
                <>
                  <span className="text-interaction/[0.15]">·</span>
                  <span className="inline-flex items-center gap-1 text-icon-orange">
                    <KeyRound className="h-3 w-3" />
                    SSH ({selectedContext.connection.ssh.host}:{selectedContext.connection.ssh.port})
                  </span>
                </>
              )}
            </>
          ) : (
            <span>{terminalOnly ? '就绪' : '就绪 · 请在左侧展开数据库连接'}</span>
          )}
        </div>
        {!activeTerminal && !terminalOnly && (
          <div className="hidden items-center gap-2 text-content-subtle sm:flex">
            <span>20 种数据库/向量引擎 · SSH / SFTP / Docker · AI Agent · API 调试</span>
          </div>
        )}
      </footer>

      {connModalOpen && (
        <ConnectionModal
          editing={editingConn}
          initialEngine={initialModalEngine}
          onClose={() => setConnModalOpen(false)}
          onOpenSSHTerminal={(settings) => {
            openTerminal({ settings });
            setConnModalOpen(false);
          }}
          onSaveSSHHost={async (input) => {
            await saveSSHHost(input);
          }}
          onSaved={(saved) => {
            setConnections((prev) => {
              const idx = prev.findIndex((c) => c.id === saved.id);
              if (idx >= 0) {
                return prev.map((c) => (c.id === saved.id ? saved : c));
              }
              return [...prev, saved];
            });
            setConnModalOpen(false);
          }}
        />
      )}

      {globalIoModal && activeTarget && (
        <ImportExportModal
          mode={globalIoModal}
          connectionId={activeTarget.conn.id}
          database={activeTarget.database}
          schema={activeTarget.schema || (activeTarget.conn.engine === 'sqlite' ? 'main' : '')}
          table={selectedObject?.name || ''}
          onClose={() => setGlobalIoModal(null)}
          onImported={() => setRefreshSignal((n) => n + 1)}
        />
      )}

      {uninstallModalOpen && (
        <UninstallModal
          onClose={() => setUninstallModalOpen(false)}
          onResetCompleted={() => {
            setTabs([]);
            setSSHHosts([]);
            setObjectsTabOpen(false);
            setActiveTabId('');
            setSelectedContext(null);
            setSelectedObject(null);
            void loadWorkspaceData();
          }}
        />
      )}
      {browserProxyHost && <BrowserProxyDialog host={browserProxyHost} onClose={() => setBrowserProxyHost(null)} />}

      {/* SSH Host Edit / Add Modal */}
      <SSHHostModal
        host={editingSSHHost}
        open={sshHostModalOpen}
        onClose={() => {
          setSSHHostModalOpen(false);
          setEditingSSHHost(null);
        }}
        onSaved={(savedHost) => {
          setSSHHosts((prev) => {
            const idx = prev.findIndex((h) => h.id === savedHost.id);
            if (idx >= 0) {
              return prev.map((h) => (h.id === savedHost.id ? savedHost : h));
            }
            return [...prev, savedHost];
          });
          setSSHHostModalOpen(false);
          setEditingSSHHost(null);
        }}
      />

      {/* Settings Modal (Theme, Font Sizes, AI, Privacy Lock, About) */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setSettingsOpen(false)}
        privacyConfig={privacyConfig}
        onUpdatePrivacyConfig={setPrivacyConfig}
        onLockImmediately={handleLockImmediately}
      />

      {/* Privacy Lock Screen Overlay */}
      {isLocked && (
        <PrivacyLockScreen
          config={privacyConfig}
          onUnlock={handleUnlock}
          onLogout={authEnabled && authenticated ? () => void handleLogout() : undefined}
        />
      )}
    </div>
  );
}
