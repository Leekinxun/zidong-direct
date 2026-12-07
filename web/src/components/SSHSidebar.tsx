import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Edit2,
  Monitor,
  PanelLeftClose,
  Plus,
  Search,
  Server,
  Terminal,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';
import type { ConnectionView, SSHHostView } from '../types/db';

interface Props {
  connections: ConnectionView[];
  hosts: SSHHostView[];
  sessions: { id: string; title: string; initialSource?: string }[];
  activeTabId: string;
  error?: string;
  onNew: () => void;
  onNewLocal?: (shell?: 'cmd' | 'powershell') => void;
  onOpenHost: (host: SSHHostView) => void;
  onEditHost?: (host: SSHHostView) => void;
  onDeleteHost: (host: SSHHostView) => void;
  onOpenSaved: (connection: ConnectionView) => void;
  onSelectSession: (id: string) => void;
  onCloseSession?: (id: string) => void;
  onToggleCollapse?: () => void;
}

type SSHContextMenu =
  | { kind: 'host'; x: number; y: number; host: SSHHostView }
  | { kind: 'session'; x: number; y: number; sessionId: string; sessionTitle: string }
  | { kind: 'tunnel'; x: number; y: number; connection: ConnectionView }
  | { kind: 'blank'; x: number; y: number };

const row =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-icon-blue';

export function SSHSidebar({
  connections,
  hosts,
  sessions,
  activeTabId,
  error,
  onNew,
  onNewLocal,
  onOpenHost,
  onEditHost,
  onDeleteHost,
  onOpenSaved,
  onSelectSession,
  onCloseSession,
  onToggleCollapse,
}: Props) {
  const [search, setSearch] = useState('');
  const [sessionsOpen, setSessionsOpen] = useState(true);
  const [hostsOpen, setHostsOpen] = useState(true);
  const [dbTunnelsOpen, setDbTunnelsOpen] = useState(true);
  const [contextMenu, setContextMenu] = useState<SSHContextMenu | null>(null);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  const savedConnections = connections.filter((connection) => connection.ssh.enabled);

  const filteredHosts = hosts.filter((h) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      h.name.toLowerCase().includes(q) ||
      h.host.toLowerCase().includes(q) ||
      h.username.toLowerCase().includes(q)
    );
  });

  const filteredTunnels = savedConnections.filter((c) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return c.name.toLowerCase().includes(q) || c.ssh.host.toLowerCase().includes(q);
  });

  return (
    <section
      aria-label="SSH 与本机终端导航"
      className="flex h-full flex-col select-none"
      onContextMenu={(e) => {
        e.preventDefault();
        setContextMenu({ kind: 'blank', x: e.clientX, y: e.clientY });
      }}
    >
      {/* Header */}
      <header className="sticky top-0 z-10 flex shrink-0 items-center justify-between border-b border-interaction/[0.06] bg-surface-panel px-3.5 py-2.5">
        <div>
          <h2 className="text-[12.5px] font-semibold tracking-wide text-content-caption">终端与主机</h2>
          <p className="text-[10.5px] text-content-muted">
            {onNewLocal ? 'SSH 远程 · 本机 CMD/PowerShell' : 'SSH 远程主机与会话'}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {onNewLocal && (
            <button
              type="button"
              onClick={() => onNewLocal('cmd')}
              aria-label="新建本机 CMD 终端"
              title="新建本机终端 (CMD)"
              className="apple-btn-secondary px-2 py-1 text-[11.5px]"
            >
              <Monitor aria-hidden="true" className="h-3 w-3 text-indigo-400" />
              CMD
            </button>
          )}
          <button
            type="button"
            onClick={onNew}
            aria-label="新建 SSH 终端"
            title="新建 SSH 远程连接"
            className="apple-btn-secondary px-2 py-1 text-[11.5px]"
          >
            <Plus aria-hidden="true" className="h-3 w-3 text-icon-blue" />
            SSH
          </button>
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="收起终端侧边栏"
              title="收起终端侧边栏 (Ctrl+B)"
              className="rounded p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Quick Launch & Search Bar */}
      <div className="border-b border-interaction/[0.06] bg-surface-toolbar/40 p-2">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-content-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索主机或跳板机..."
              className="w-full rounded-[6px] border border-interaction/[0.1] bg-surface-base py-1 pl-7 pr-6 text-[12px] text-content placeholder-content-muted focus:border-accent focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1.5 rounded p-0.5 text-content-muted hover:text-strong"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {error && <p role="alert" className="p-2 text-xs text-rose-300">{error}</p>}

      {/* Content scroll area */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
        {/* Active Sessions */}
        {sessions.length > 0 && (
          <div>
            <div
              onClick={() => setSessionsOpen((v) => !v)}
              className="flex cursor-pointer items-center justify-between px-2 py-1 text-[11px] font-semibold text-content-muted hover:text-strong"
            >
              <div className="flex items-center gap-1">
                {sessionsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                <span>已打开会话 ({sessions.length})</span>
              </div>
            </div>

            {sessionsOpen && (
              <ul aria-label="已打开的终端会话" className="mt-0.5 space-y-0.5">
                {sessions.map((session) => {
                  const active = session.id === activeTabId;
                  const isLocal = session.initialSource === 'local' || session.title.includes('本机');
                  return (
                    <li
                      key={session.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          kind: 'session',
                          x: e.clientX,
                          y: e.clientY,
                          sessionId: session.id,
                          sessionTitle: session.title,
                        });
                      }}
                      className="group flex items-center justify-between rounded-md"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectSession(session.id)}
                        aria-current={active ? 'true' : undefined}
                        title={`${session.title} - 右键更多操作`}
                        className={`${row} flex-1 ${
                          active
                            ? 'bg-accent/20 font-medium text-strong shadow-xs'
                            : 'text-content-caption hover:bg-interaction/[0.06] hover:text-strong'
                        }`}
                      >
                        {isLocal ? (
                          <Monitor aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        ) : (
                          <TerminalSquare aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-icon-cyan" />
                        )}
                        <span className="truncate">{session.title}</span>
                      </button>
                      {onCloseSession && (
                        <button
                          type="button"
                          onClick={() => onCloseSession(session.id)}
                          title="关闭会话"
                          className="mr-1 rounded p-1 text-content-muted opacity-0 hover:bg-interaction/[0.15] hover:text-strong group-hover:opacity-100"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {/* Local Terminal Launchers */}
        {onNewLocal && (
          <div>
            <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-content-muted">
              <span>本机终端</span>
            </div>
            <div className="mt-0.5 space-y-0.5">
              <button
                type="button"
                onClick={() => onNewLocal('cmd')}
                className={`${row} text-content-caption hover:bg-interaction/[0.06] hover:text-strong`}
                title="打开本机 Windows 命令提示符 (CMD)"
              >
                <Monitor className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                <span className="flex-1 truncate">Windows CMD (默认)</span>
                <span className="rounded bg-interaction/[0.08] px-1.5 py-0.2 font-mono text-[10px] text-content-muted">
                  Local
                </span>
              </button>
              <button
                type="button"
                onClick={() => onNewLocal('powershell')}
                className={`${row} text-content-caption hover:bg-interaction/[0.06] hover:text-strong`}
                title="打开本机 Windows PowerShell"
              >
                <Terminal className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="flex-1 truncate">Windows PowerShell</span>
                <span className="rounded bg-interaction/[0.08] px-1.5 py-0.2 font-mono text-[10px] text-content-muted">
                  PS
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Saved SSH Hosts */}
        <div>
          <div
            onClick={() => setHostsOpen((v) => !v)}
            className="flex cursor-pointer items-center justify-between px-2 py-1 text-[11px] font-semibold text-content-muted hover:text-strong"
          >
            <div className="flex items-center gap-1">
              {hostsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span>已保存的 SSH 主机 ({filteredHosts.length})</span>
            </div>
          </div>

          {hostsOpen && (
            <div className="mt-0.5">
              {filteredHosts.length === 0 ? (
                <div className="px-3 py-2 text-[11.5px] text-content-subtle">
                  {search ? '无匹配主机' : '暂无保存主机，可点击右上角「SSH」新建'}
                </div>
              ) : (
                <ul aria-label="已保存的 SSH 主机" className="space-y-0.5">
                  {filteredHosts.map((host) => (
                    <li
                      key={host.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          kind: 'host',
                          x: e.clientX,
                          y: e.clientY,
                          host,
                        });
                      }}
                      className="group flex items-center gap-1"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenHost(host)}
                        title={`${host.username}@${host.host}:${host.port || 22} - 右键更多操作`}
                        className={`${row} min-w-0 flex-1 text-content-caption hover:bg-interaction/[0.06] hover:text-strong`}
                      >
                        <Server aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-icon-cyan" />
                        <span className="min-w-0 flex-1 truncate">{host.name}</span>
                        {host.name !== host.host && (
                          <span className="max-w-[45%] truncate font-mono text-[10.5px] text-content-muted">
                            {host.host}
                          </span>
                        )}
                      </button>
                      {onEditHost && (
                        <button
                          type="button"
                          onClick={() => onEditHost(host)}
                          aria-label={`编辑 SSH 主机 ${host.name}`}
                          title="编辑 SSH 主机"
                          className="shrink-0 rounded p-1.5 text-content-muted opacity-0 hover:bg-interaction/[0.15] hover:text-indigo-400 focus-visible:opacity-100 group-hover:opacity-100 transition-colors"
                        >
                          <Edit2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteHost(host)}
                        aria-label={`删除 SSH 主机 ${host.name}`}
                        title="删除 SSH 主机"
                        className="shrink-0 rounded p-1.5 text-content-muted opacity-0 hover:bg-rose-500/10 hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Database SSH Settings */}
        {savedConnections.length > 0 && (
          <div>
            <div
              onClick={() => setDbTunnelsOpen((v) => !v)}
              className="flex cursor-pointer items-center justify-between px-2 py-1 text-[11px] font-semibold text-content-muted hover:text-strong"
            >
              <div className="flex items-center gap-1">
                {dbTunnelsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                <span>数据库 SSH 跳板机 ({filteredTunnels.length})</span>
              </div>
            </div>

            {dbTunnelsOpen && (
              <ul aria-label="数据库 SSH 设置" className="mt-0.5 space-y-0.5">
                {filteredTunnels.map((connection) => (
                  <li
                    key={connection.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu({
                        kind: 'tunnel',
                        x: e.clientX,
                        y: e.clientY,
                        connection,
                      });
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenSaved(connection)}
                      title={`${connection.ssh.username}@${connection.ssh.host}:${connection.ssh.port || 22} - 右键更多操作`}
                      className={`${row} text-content-caption hover:bg-interaction/[0.06] hover:text-strong`}
                    >
                      <Server aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-content-muted" />
                      <span className="min-w-0 flex-1 truncate">{connection.name}</span>
                      {connection.name !== connection.ssh.host && (
                        <span className="max-w-[45%] truncate font-mono text-[10.5px] text-content-muted">
                          {connection.ssh.host}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Right-Click Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 min-w-[150px] rounded-lg border border-interaction/[0.12] bg-surface-menu/95 p-1 text-[12px] shadow-2xl backdrop-blur-2xl"
          style={{
            left: Math.min(window.innerWidth - 170, contextMenu.x),
            top: Math.min(window.innerHeight - 200, contextMenu.y),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.kind === 'host' && (
            <>
              <div className="border-b border-interaction/[0.08] px-2.5 py-1 font-mono text-[11px] text-content-muted truncate max-w-[200px]">
                {contextMenu.host.name}
              </div>
              <button
                type="button"
                onClick={() => {
                  const h = contextMenu.host;
                  setContextMenu(null);
                  onOpenHost(h);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Terminal className="h-3.5 w-3.5 text-icon-cyan" />
                连接 SSH 终端
              </button>
              {onEditHost && (
                <button
                  type="button"
                  onClick={() => {
                    const h = contextMenu.host;
                    setContextMenu(null);
                    onEditHost(h);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
                >
                  <Edit2 className="h-3.5 w-3.5 text-indigo-400" />
                  编辑 SSH 主机...
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const connStr = `${contextMenu.host.username}@${contextMenu.host.host}:${contextMenu.host.port || 22}`;
                  void navigator.clipboard?.writeText(connStr);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制连接串
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.host.host);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制主机地址
              </button>
              <div className="my-1 border-t border-interaction/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  const h = contextMenu.host;
                  setContextMenu(null);
                  onDeleteHost(h);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-rose-400 hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除 SSH 主机
              </button>
            </>
          )}

          {contextMenu.kind === 'session' && (
            <>
              <div className="border-b border-interaction/[0.08] px-2.5 py-1 font-mono text-[11px] text-content-muted truncate max-w-[200px]">
                {contextMenu.sessionTitle}
              </div>
              <button
                type="button"
                onClick={() => {
                  const id = contextMenu.sessionId;
                  setContextMenu(null);
                  onSelectSession(id);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Terminal className="h-3.5 w-3.5 text-icon-cyan" />
                切换至此终端
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.sessionTitle);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制终端标题
              </button>
              {onCloseSession && (
                <>
                  <div className="my-1 border-t border-interaction/[0.08]" />
                  <button
                    type="button"
                    onClick={() => {
                      const id = contextMenu.sessionId;
                      setContextMenu(null);
                      onCloseSession(id);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-rose-400 hover:bg-rose-500/20"
                  >
                    <X className="h-3.5 w-3.5" />
                    关闭会话
                  </button>
                </>
              )}
            </>
          )}

          {contextMenu.kind === 'tunnel' && (
            <>
              <div className="border-b border-interaction/[0.08] px-2.5 py-1 font-mono text-[11px] text-content-muted truncate max-w-[200px]">
                {contextMenu.connection.name} (跳板机)
              </div>
              <button
                type="button"
                onClick={() => {
                  const conn = contextMenu.connection;
                  setContextMenu(null);
                  onOpenSaved(conn);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Terminal className="h-3.5 w-3.5 text-icon-cyan" />
                打开跳板机终端
              </button>
              <button
                type="button"
                onClick={() => {
                  const connStr = `${contextMenu.connection.ssh.username}@${contextMenu.connection.ssh.host}:${contextMenu.connection.ssh.port || 22}`;
                  void navigator.clipboard?.writeText(connStr);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制跳板机连接串
              </button>
            </>
          )}

          {contextMenu.kind === 'blank' && (
            <>
              <div className="border-b border-interaction/[0.08] px-2.5 py-1 font-mono text-[11px] text-content-muted">
                终端快捷操作
              </div>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  onNew();
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Plus className="h-3.5 w-3.5 text-icon-blue" />
                新建 SSH 终端...
              </button>
              {onNewLocal && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenu(null);
                      onNewLocal('cmd');
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
                  >
                    <Monitor className="h-3.5 w-3.5 text-indigo-400" />
                    新建本机终端 (CMD 默认)...
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenu(null);
                      onNewLocal('powershell');
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
                  >
                    <Terminal className="h-3.5 w-3.5 text-sky-400" />
                    新建本机终端 (PowerShell)...
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
