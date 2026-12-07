import { useEffect, useState } from 'react';
import {
  Bot,
  Database,
  Edit2,
  MessageSquare,
  PanelLeftClose,
  Plus,
  Search,
  Server,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { BUILTIN_PROMPT_TEMPLATES, type AIPromptTemplate, type AISessionSummary } from '../api/ai';

interface Props {
  sessions: AISessionSummary[];
  activeSessionId: string | null;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onDeleteSession: (id: string) => void;
  onStartFromTemplate: (tpl: AIPromptTemplate) => void;
  onToggleCollapse?: () => void;
}

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function AgentSidebar({
  sessions,
  activeSessionId,
  onNewSession,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onStartFromTemplate,
  onToggleCollapse,
}: Props) {
  const [search, setSearch] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; session: AISessionSummary } | null>(null);

  useEffect(() => {
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const filtered = sessions.filter((s) => {
    if (!search.trim()) return true;
    return s.title.toLowerCase().includes(search.toLowerCase());
  });

  const promptRename = (s: AISessionSummary) => {
    const next = window.prompt('请输入新的会话名称：', s.title);
    if (next && next.trim() && next.trim() !== s.title) {
      onRenameSession(s.id, next.trim());
    }
  };

  return (
    <section aria-label="AI Agent 会话导航" className="flex h-full flex-col select-none">
      {/* Header */}
      <header className="sticky top-0 z-10 flex shrink-0 items-center justify-between border-b border-interaction/[0.06] bg-surface-panel px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
          <h2 className="text-[12.5px] font-semibold tracking-wide text-content-caption">AI Agent</h2>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onNewSession}
            title="新建全局 AI 对话"
            className="flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-[11px] font-medium text-on-accent transition-colors hover:opacity-90"
          >
            <Plus className="h-3 w-3" />
            <span>新对话</span>
          </button>
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="收起左侧栏 (Ctrl+B)"
              className="rounded p-1 text-content-muted transition-colors hover:bg-interaction/[0.1] hover:text-strong"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Search */}
      <div className="border-b border-interaction/[0.06] px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-subtle" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索历史对话..."
            className="w-full rounded-md border border-interaction/[0.1] bg-surface-base/70 py-1 pl-8 pr-2.5 text-xs text-strong placeholder-content-subtle outline-none focus:border-accent"
          />
        </div>
      </div>

      {/* Session List */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-2.5">
        <div>
          <div className="px-2 py-1 text-[11px] font-semibold text-content-muted">
            历史对话 ({filtered.length})
          </div>
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-[11.5px] text-content-subtle">
              {search ? '无匹配对话' : '暂无历史对话，点击右上角「新对话」开启跨资产 AI 协同'}
            </div>
          ) : (
            <ul className="mt-0.5 space-y-0.5">
              {filtered.map((sess) => {
                const active = sess.id === activeSessionId;
                const hostCount = sess.boundHostIds?.length || 0;
                const connCount = sess.boundConnIds?.length || 0;
                return (
                  <li
                    key={sess.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu({ x: e.clientX, y: e.clientY, session: sess });
                    }}
                    className={`group flex items-start gap-1 rounded-md transition-colors ${
                      active ? 'bg-accent/20 text-strong shadow-xs' : 'hover:bg-interaction/[0.06]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectSession(sess.id)}
                      className="flex min-w-0 flex-1 flex-col px-2.5 py-2 text-left"
                    >
                      <div className="flex w-full items-center gap-1.5">
                        <MessageSquare
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? 'text-indigo-400' : 'text-content-muted'
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
                          {sess.title}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 pl-5 text-[10px] text-content-subtle">
                        <span>{formatRelativeTime(sess.updatedAt)}</span>
                        <span>· {sess.messageCount} 条</span>
                        {hostCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-icon-cyan">
                            <Server className="h-2.5 w-2.5" />
                            {hostCount}
                          </span>
                        )}
                        {connCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-amber-400">
                            <Database className="h-2.5 w-2.5" />
                            {connCount}
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5 pr-1 pt-1.5 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => promptRename(sess)}
                        title="重命名对话"
                        className="rounded p-1 text-content-muted hover:bg-interaction/[0.15] hover:text-strong"
                      >
                        <Edit2 className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSession(sess.id)}
                        title="删除对话"
                        className="rounded p-1 text-content-muted hover:bg-rose-500/15 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Builtin Ops Templates Shortcut */}
        <div className="border-t border-interaction/[0.06] pt-3">
          <div className="px-2 py-1 text-[11px] font-semibold text-content-muted flex items-center gap-1">
            <Bot className="h-3 w-3 text-indigo-400" />
            <span>常用运维排障模板</span>
          </div>
          <div className="mt-1 space-y-1">
            {BUILTIN_PROMPT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onStartFromTemplate(tpl)}
                title={tpl.prompt}
                className="flex w-full items-center gap-2 rounded-md border border-interaction/[0.06] bg-surface-base/40 px-2.5 py-1.5 text-left text-[11.5px] text-content-caption transition-colors hover:border-indigo-500/40 hover:bg-interaction/[0.08] hover:text-strong"
              >
                <Sparkles className="h-3 w-3 shrink-0 text-indigo-400/80" />
                <span className="truncate">{tpl.title}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          style={{
            top: Math.min(contextMenu.y, window.innerHeight - 120),
            left: Math.min(contextMenu.x, window.innerWidth - 180),
          }}
          className="fixed z-50 w-44 rounded-lg border border-interaction/[0.15] bg-surface-panel p-1 text-xs shadow-2xl backdrop-blur-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const s = contextMenu.session;
              setContextMenu(null);
              promptRename(s);
            }}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
          >
            <Edit2 className="h-3.5 w-3.5" />
            <span>重命名对话</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const s = contextMenu.session;
              setContextMenu(null);
              onDeleteSession(s.id);
            }}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-rose-400 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除对话</span>
          </button>
        </div>
      )}
    </section>
  );
}
