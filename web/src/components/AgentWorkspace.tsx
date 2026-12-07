import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  AtSign,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  History,
  Loader2,
  Plus,
  RotateCcw,
  Send,
  Server,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  aiApi,
  BUILTIN_PROMPT_TEMPLATES,
  deleteCustomPromptTemplate,
  readCustomPromptTemplates,
  saveCustomPromptTemplate,
  streamAIChat,
  type AIFileSnapshotView,
  type AIPromptTemplate,
  type AIProviderView,
  type AIUsage,
} from '../api/ai';
import type { ConnectionView, SSHHostView } from '../types/db';
import type { AgentToolCard } from './AgentDrawer';
import { AgentMarkdown } from './AgentMarkdown';
import { AgentToolsGroup } from './AgentToolsGroup';
import {
  FileDiffSnapshotCard,
  type AgentFileDiffCard,
} from './UnifiedDiffView';

interface GlobalMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  notices?: string[];
  tools?: AgentToolCard[];
  fileDiffs?: AgentFileDiffCard[];
  error?: string;
  streaming?: boolean;
}

interface Props {
  sessionId: string;
  sshHosts: SSHHostView[];
  connections: ConnectionView[];
  onSessionChanged: () => void;
  onOpenAISettings: () => void;
  initialPrompt?: string;
}

export function AgentWorkspace({
  sessionId,
  sshHosts,
  connections,
  onSessionChanged,
  onOpenAISettings,
  initialPrompt,
}: Props) {
  const [title, setTitle] = useState('新对话');
  const [boundHostIds, setBoundHostIds] = useState<string[]>([]);
  const [boundConnIds, setBoundConnIds] = useState<string[]>([]);
  const [messages, setMessages] = useState<GlobalMessage[]>([]);
  const [loadingSession, setLoadingSession] = useState(true);

  const [providers, setProviders] = useState<AIProviderView[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [providersLoaded, setProvidersLoaded] = useState(false);

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [usage, setUsage] = useState<AIUsage | null>(null);
  const [expandedThink, setExpandedThink] = useState<Record<string, boolean>>({});
  const [approvalBusy, setApprovalBusy] = useState<Record<string, boolean>>({});

  // Popovers / Drawers
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineSnapshots, setTimelineSnapshots] = useState<AIFileSnapshotView[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  // Custom prompt templates
  const [customTemplates, setCustomTemplates] = useState<AIPromptTemplate[]>(() => readCustomPromptTemplates());
  const [addingTpl, setAddingTpl] = useState(false);
  const [newTplTitle, setNewTplTitle] = useState('');
  const [newTplPrompt, setNewTplPrompt] = useState('');

  const activeRunIdRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<GlobalMessage[]>([]);
  messagesRef.current = messages;
  const initialPromptAppliedRef = useRef<string | null>(null);

  const loadProviders = async () => {
    try {
      const res = await aiApi.listProviders();
      const list = res.providers || [];
      setProviders(list);
      setSelectedProviderId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        const def = list.find((p) => p.isDefault) || list[0];
        return def ? def.id : '';
      });
    } catch {
      // ignore
    } finally {
      setProvidersLoaded(true);
    }
  };

  useEffect(() => {
    void loadProviders();
    const handler = () => void loadProviders();
    window.addEventListener('zidong-ai-providers-updated', handler);
    return () => window.removeEventListener('zidong-ai-providers-updated', handler);
  }, []);

  // Load session content when sessionId changes
  useEffect(() => {
    let cancelled = false;
    setLoadingSession(true);
    setUsage(null);
    aiApi
      .getSession(sessionId)
      .then((res) => {
        if (cancelled) return;
        const s = res.session;
        setTitle(s.title || '新对话');
        setBoundHostIds(s.boundHostIds || []);
        setBoundConnIds(s.boundConnIds || []);
        if (s.providerId) setSelectedProviderId(s.providerId);
        setMessages(Array.isArray(s.messages) ? (s.messages as GlobalMessage[]) : []);
      })
      .catch(() => {
        if (!cancelled) {
          setMessages([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  useEffect(() => {
    if (initialPrompt && initialPromptAppliedRef.current !== `${sessionId}:${initialPrompt}`) {
      initialPromptAppliedRef.current = `${sessionId}:${initialPrompt}`;
      setInput(initialPrompt);
    }
  }, [sessionId, initialPrompt]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const persistSession = async (
    nextMsgs: GlobalMessage[],
    overrides?: { title?: string; boundHostIds?: string[]; boundConnIds?: string[]; providerId?: string },
  ) => {
    const cleanMsgs = nextMsgs.map((m) => ({ ...m, streaming: false }));
    try {
      await aiApi.updateSession(sessionId, {
        title: overrides?.title,
        providerId: overrides?.providerId ?? (selectedProviderId || undefined),
        boundHostIds: overrides?.boundHostIds ?? boundHostIds,
        boundConnIds: overrides?.boundConnIds ?? boundConnIds,
        messages: cleanMsgs,
      });
      onSessionChanged();
    } catch {
      // ignore transient save error
    }
  };

  const toggleHostBinding = (hostId: string) => {
    const next = boundHostIds.includes(hostId)
      ? boundHostIds.filter((id) => id !== hostId)
      : [...boundHostIds, hostId];
    setBoundHostIds(next);
    void persistSession(messagesRef.current, { boundHostIds: next });
  };

  const toggleConnBinding = (connId: string) => {
    const next = boundConnIds.includes(connId)
      ? boundConnIds.filter((id) => id !== connId)
      : [...boundConnIds, connId];
    setBoundConnIds(next);
    void persistSession(messagesRef.current, { boundConnIds: next });
  };

  const loadTimeline = async () => {
    setTimelineLoading(true);
    try {
      const res = await aiApi.listTimeline(sessionId);
      setTimelineSnapshots(res.snapshots || []);
    } catch {
      setTimelineSnapshots([]);
    } finally {
      setTimelineLoading(false);
    }
  };

  const handleOpenTimeline = () => {
    const next = !timelineOpen;
    setTimelineOpen(next);
    if (next) {
      void loadTimeline();
    }
  };

  const handleStop = () => {
    if (activeRunIdRef.current) {
      void aiApi.abortRun(activeRunIdRef.current).catch(() => {});
    }
    abortControllerRef.current?.abort();
  };

  const sendPrompt = async (promptText: string) => {
    const text = promptText.trim();
    if (!text || streaming) return;

    const userMsg: GlobalMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const assistantMsg: GlobalMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      thinking: '',
      notices: [],
      tools: [],
      fileDiffs: [],
      streaming: true,
    };

    const nextTitle =
      messages.length === 0 && (title === '新对话' || !title.trim())
        ? text.replace(/\s+/g, ' ').slice(0, 28)
        : title;
    if (nextTitle !== title) {
      setTitle(nextTitle);
    }

    const historyForAPI = [...messages, userMsg]
      .filter((m) => m.content.trim() !== '')
      .slice(-18)
      .map((m) => ({ role: m.role, content: m.content }));

    const nextInitial = [...messages, userMsg, assistantMsg];
    setMessages(nextInitial);
    messagesRef.current = nextInitial;
    setInput('');
    setStreaming(true);

    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRunIdRef.current = runId;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const patchAssistant = (updater: (msg: GlobalMessage) => GlobalMessage) => {
      setMessages((prev) => {
        const updated = prev.map((m) => (m.id === assistantId ? updater(m) : m));
        messagesRef.current = updated;
        return updated;
      });
    };

    try {
      await streamAIChat(
        {
          runId,
          providerId: selectedProviderId || undefined,
          profile: 'global',
          messages: historyForAPI,
          context: {
            aiSessionId: sessionId,
            boundHostIds,
            boundConnIds,
          },
        },
        (evt) => {
          switch (evt.event) {
            case 'thinking':
              patchAssistant((m) => ({ ...m, thinking: (m.thinking || '') + evt.data.delta }));
              break;
            case 'text':
              patchAssistant((m) => ({ ...m, content: m.content + evt.data.delta }));
              break;
            case 'notice':
              patchAssistant((m) => ({ ...m, notices: [...(m.notices || []), evt.data.message] }));
              break;
            case 'tool_call':
              patchAssistant((m) => ({
                ...m,
                tools: [
                  ...(m.tools || []),
                  {
                    id: evt.data.id,
                    name: evt.data.name,
                    summary: evt.data.summary,
                    autoApproved: evt.data.autoApproved,
                    readOnly: evt.data.readOnly,
                    status: evt.data.autoApproved ? 'running' : 'awaiting_approval',
                  },
                ],
              }));
              break;
            case 'approval_required':
              patchAssistant((m) => ({
                ...m,
                tools: (m.tools || []).map((t) =>
                  t.id === evt.data.toolCallId
                    ? {
                        ...t,
                        status: 'awaiting_approval',
                        approval: {
                          approvalId: evt.data.approvalId,
                          kind: evt.data.kind,
                          command: evt.data.command,
                          filePath: evt.data.filePath,
                          hostLabel: evt.data.hostLabel,
                          diff: evt.data.diff,
                          additions: evt.data.additions,
                          deletions: evt.data.deletions,
                          reason: evt.data.reason,
                        },
                      }
                    : t,
                ),
              }));
              break;
            case 'tool_result':
              patchAssistant((m) => ({
                ...m,
                tools: (m.tools || []).map((t) =>
                  t.id === evt.data.id
                    ? {
                        ...t,
                        status: evt.data.rejected ? 'rejected' : evt.data.error ? 'error' : 'done',
                        output: evt.data.output,
                        error: evt.data.error,
                        truncated: evt.data.truncated,
                      }
                    : t,
                ),
              }));
              break;
            case 'file_diff':
              patchAssistant((m) => ({
                ...m,
                fileDiffs: [
                  ...(m.fileDiffs || []),
                  {
                    id: evt.data.id,
                    snapshotId: evt.data.snapshotId,
                    filePath: evt.data.filePath,
                    hostLabel: evt.data.hostLabel,
                    diff: evt.data.diff,
                    additions: evt.data.additions,
                    deletions: evt.data.deletions,
                    existedBefore: evt.data.existedBefore,
                  },
                ],
              }));
              break;
            case 'usage':
              setUsage(evt.data);
              break;
            case 'error':
              patchAssistant((m) => ({ ...m, error: evt.data.message }));
              break;
            case 'done':
              patchAssistant((m) => ({ ...m, streaming: false }));
              break;
          }
        },
        controller.signal,
      );
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        patchAssistant((m) => ({
          ...m,
          error: err instanceof Error ? err.message : String(err),
          streaming: false,
        }));
      } else {
        patchAssistant((m) => ({ ...m, streaming: false }));
      }
    } finally {
      activeRunIdRef.current = null;
      abortControllerRef.current = null;
      setStreaming(false);
      patchAssistant((m) => ({ ...m, streaming: false }));
      void persistSession(messagesRef.current, { title: nextTitle });
    }
  };

  const handleApproval = async (
    msgId: string,
    toolId: string,
    approvalId: string,
    decision: 'approve' | 'approve_session' | 'reject',
  ) => {
    setApprovalBusy((prev) => ({ ...prev, [approvalId]: true }));
    try {
      await aiApi.replyApproval(approvalId, decision);
      setMessages((prev) => {
        const updated = prev.map((m) => {
          if (m.id !== msgId) return m;
          return {
            ...m,
            tools: (m.tools || []).map((t) =>
              t.id === toolId && t.approval
                ? {
                    ...t,
                    status: (decision === 'reject' ? 'rejected' : 'running') as AgentToolCard['status'],
                    approval: { ...t.approval, resolved: decision },
                  }
                : t,
            ),
          };
        });
        messagesRef.current = updated;
        return updated;
      });
    } catch {
      // ignore
    } finally {
      setApprovalBusy((prev) => ({ ...prev, [approvalId]: false }));
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendPrompt(input);
    }
  };

  const boundHosts = useMemo(
    () => sshHosts.filter((h) => boundHostIds.includes(h.id)),
    [sshHosts, boundHostIds],
  );
  const boundConns = useMemo(
    () => connections.filter((c) => boundConnIds.includes(c.id)),
    [connections, boundConnIds],
  );
  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_PROMPT_TEMPLATES],
    [customTemplates],
  );

  const hasProvider = providers.length > 0;

  return (
    <div className="relative flex h-full flex-col bg-surface-base text-content">
      {/* Top Toolbar: Bound Assets + Model + Snapshot Timeline + Prompts */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel/90 px-4 py-2">
        {/* Left: @ Bound Assets */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setAssetPickerOpen((v) => !v);
                setPromptPickerOpen(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                assetPickerOpen
                  ? 'border-indigo-500 bg-indigo-600 text-white'
                  : 'border-interaction/[0.15] bg-surface-base text-strong hover:border-indigo-500/60'
              }`}
              title="挂载要协同操作的 SSH 主机与数据库连接"
            >
              <AtSign className="h-3.5 w-3.5 text-indigo-400" />
              <span>挂载资产</span>
              {(boundHosts.length + boundConns.length) > 0 && (
                <span className="rounded-full bg-indigo-500/20 px-1.5 py-0.2 text-[10px] text-indigo-300">
                  {boundHosts.length + boundConns.length}
                </span>
              )}
            </button>

            {assetPickerOpen && (
              <div className="absolute left-0 top-full z-40 mt-1.5 w-80 rounded-xl border border-slate-700 bg-slate-900 p-3 text-xs text-slate-200 shadow-2xl">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold text-strong">选择本会话可访问的资产</span>
                  <button
                    type="button"
                    onClick={() => setAssetPickerOpen(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-strong"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
                  <div>
                    <div className="mb-1 text-[11px] font-semibold text-slate-400">
                      已保存 SSH 主机 ({sshHosts.length})
                    </div>
                    {sshHosts.length === 0 ? (
                      <div className="text-[11px] text-slate-500">暂无已保存 SSH 主机</div>
                    ) : (
                      <div className="space-y-1">
                        {sshHosts.map((h) => {
                          const checked = boundHostIds.includes(h.id);
                          return (
                            <button
                              key={h.id}
                              type="button"
                              onClick={() => toggleHostBinding(h.id)}
                              className={`flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${
                                checked
                                  ? 'border-cyan-500/60 bg-cyan-500/15 text-strong'
                                  : 'border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700'
                              }`}
                            >
                              <Server className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">{h.name}</div>
                                <div className="truncate font-mono text-[10px] text-slate-400">
                                  {h.username}@{h.host}:{h.port || 22}
                                </div>
                              </div>
                              {checked && <Check className="h-3.5 w-3.5 shrink-0 text-cyan-400" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-1 text-[11px] font-semibold text-slate-400">
                      已保存数据库连接 ({connections.length})
                    </div>
                    {connections.length === 0 ? (
                      <div className="text-[11px] text-slate-500">暂无已保存数据库连接</div>
                    ) : (
                      <div className="space-y-1">
                        {connections.map((c) => {
                          const checked = boundConnIds.includes(c.id);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => toggleConnBinding(c.id)}
                              className={`flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${
                                checked
                                  ? 'border-amber-500/60 bg-amber-500/15 text-strong'
                                  : 'border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700'
                              }`}
                            >
                              <Database className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">{c.name}</div>
                                <div className="truncate font-mono text-[10px] text-slate-400">
                                  {c.engine} · {c.database || c.host}
                                </div>
                              </div>
                              {checked && <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Active Bound Asset Chips */}
          {boundHosts.map((h) => (
            <span
              key={h.id}
              className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] text-cyan-300"
            >
              <Server className="h-3 w-3" />
              <span className="max-w-[120px] truncate">{h.name}</span>
              <button
                type="button"
                onClick={() => toggleHostBinding(h.id)}
                className="hover:text-strong"
                title="取消挂载"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
          {boundConns.map((c) => (
            <span
              key={c.id}
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300"
            >
              <Database className="h-3 w-3" />
              <span className="max-w-[120px] truncate">{c.name}</span>
              <button
                type="button"
                onClick={() => toggleConnBinding(c.id)}
                className="hover:text-strong"
                title="取消挂载"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>

        {/* Right: Model Switcher + Timeline + Settings */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Bot className="h-3.5 w-3.5 text-indigo-400" />
            {hasProvider ? (
              <select
                value={selectedProviderId}
                onChange={(e) => {
                  setSelectedProviderId(e.target.value);
                  void persistSession(messagesRef.current, { providerId: e.target.value });
                }}
                disabled={streaming}
                className="max-w-[210px] truncate rounded-md border border-interaction/[0.15] bg-surface-base px-2 py-1 text-xs text-strong outline-none focus:border-accent disabled:opacity-60"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.model})
                  </option>
                ))}
              </select>
            ) : (
              <button
                type="button"
                onClick={onOpenAISettings}
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-300 hover:bg-amber-500/20"
              >
                配置内网 vLLM
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleOpenTimeline}
            className={timelineOpen ? 'apple-btn-primary px-2.5 py-1 text-xs' : 'apple-btn-secondary px-2.5 py-1 text-xs'}
            title="查看文件修改时间线与一键回滚"
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">文件快照</span>
          </button>

          <button
            type="button"
            onClick={onOpenAISettings}
            title="AI 模型与安全策略设置"
            className="apple-btn-secondary p-1.5"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Content + Optional Timeline Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5 select-text">
            <div className="mx-auto max-w-4xl space-y-4">
              {loadingSession ? (
                <div className="flex items-center justify-center gap-2 py-20 text-xs text-content-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                  <span>正在加载对话历史...</span>
                </div>
              ) : providersLoaded && !hasProvider ? (
                <div className="mx-auto my-12 max-w-md rounded-xl border border-dashed border-interaction/[0.2] bg-surface-panel/50 p-6 text-center">
                  <Sparkles className="mx-auto mb-3 h-9 w-9 text-indigo-400" />
                  <h3 className="text-sm font-semibold text-strong">配置您的内网 vLLM / 大模型</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-content-muted">
                    配置完成后即可在此跨多台 SSH 服务器、Docker 容器与多种数据库开展一体化智能排障与运维，所有文件修改均支持 Diff 审批与一键回滚。
                  </p>
                  <button
                    type="button"
                    onClick={onOpenAISettings}
                    className="apple-btn-primary mt-4 px-4 py-1.5 text-xs"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>前往配置内网 vLLM</span>
                  </button>
                </div>
              ) : messages.length === 0 ? (
                <div className="py-10 space-y-6">
                  <div className="text-center">
                    <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-400 shadow-sm">
                      <Sparkles className="h-6 w-6" />
                    </div>
                    <h2 className="text-base font-semibold text-strong">全局跨资产 AI Agent 工作区</h2>
                    <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-content-muted">
                      先在顶部点击「@ 挂载资产」选择要排查的 SSH 主机和数据库，然后直接描述您的排障目标。
                      只读排查自动执行，写操作、Docker 启停与远程文件编辑均弹出审批卡片并支持一键回滚。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {BUILTIN_PROMPT_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => void sendPrompt(tpl.prompt)}
                        className="rounded-xl border border-interaction/[0.1] bg-surface-panel/60 p-3.5 text-left transition-all hover:border-indigo-500/50 hover:bg-surface-panel"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-strong">
                          <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                          <span>{tpl.title}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-content-muted">
                          {tpl.prompt}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg) => (
                  <div key={msg.id} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
                    {msg.role === 'user' ? (
                      <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-indigo-600 px-4 py-2.5 text-xs leading-relaxed text-white shadow-sm whitespace-pre-wrap break-words">
                        {msg.content}
                      </div>
                    ) : (
                      <div className="w-full space-y-2.5">
                        {/* Thinking */}
                        {msg.thinking && (
                          <div className="rounded-lg border border-slate-800 bg-slate-950/60 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setExpandedThink((p) => ({ ...p, [msg.id]: !p[msg.id] }))}
                              className="flex w-full items-center gap-1.5 px-3 py-1.5 text-slate-400 hover:text-slate-200"
                            >
                              {expandedThink[msg.id] ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span className="font-medium">深度思考过程</span>
                            </button>
                            {expandedThink[msg.id] && (
                              <div className="max-h-64 overflow-y-auto border-t border-slate-800 px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-400 whitespace-pre-wrap break-words">
                                {msg.thinking}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Notices */}
                        {msg.notices?.map((n, i) => (
                          <div
                            key={i}
                            className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-xs text-amber-300"
                          >
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{n}</span>
                          </div>
                        ))}

                        {/* Tools & Approvals (auto-collapses after final reply) */}
                        {msg.tools && msg.tools.length > 0 && (
                          <AgentToolsGroup
                            msgId={msg.id}
                            tools={msg.tools}
                            streaming={msg.streaming}
                            hasFinalContent={Boolean(msg.content)}
                            approvalBusy={approvalBusy}
                            onApprove={(mId, tId, aId, dec) => void handleApproval(mId, tId, aId, dec)}
                          />
                        )}

                        {/* File Diff Snapshot Cards */}
                        {msg.fileDiffs?.map((fd) => (
                          <FileDiffSnapshotCard
                            key={fd.id}
                            card={fd}
                            onRolledBack={(snapId) => {
                              setMessages((prev) => {
                                const updated = prev.map((m) =>
                                  m.id === msg.id
                                    ? {
                                        ...m,
                                        fileDiffs: (m.fileDiffs || []).map((x) =>
                                          x.snapshotId === snapId ? { ...x, rolledBack: true } : x,
                                        ),
                                      }
                                    : m,
                                );
                                messagesRef.current = updated;
                                void persistSession(updated);
                                return updated;
                              });
                            }}
                          />
                        ))}

                        {/* Main Assistant Markdown Content */}
                        {msg.content && (
                          <div className="rounded-xl rounded-tl-sm border border-interaction/[0.1] bg-surface-panel/80 px-4 py-3 text-[13px] leading-relaxed text-content">
                            <AgentMarkdown content={msg.content} />
                          </div>
                        )}

                        {msg.streaming && !msg.content && !msg.tools?.length && !msg.thinking && (
                          <div className="flex items-center gap-2 text-xs text-content-muted">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                            <span>AI 正在分析并调度工具...</span>
                          </div>
                        )}

                        {msg.error && (
                          <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                            {msg.error}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Input Composer + Prompt Templates Bar */}
          <div className="border-t border-interaction/[0.08] bg-surface-panel/80 px-4 py-3">
            <div className="mx-auto max-w-4xl">
              <div className="relative flex flex-col rounded-xl border border-interaction/[0.15] bg-surface-base focus-within:border-indigo-500">
                <textarea
                  rows={3}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={!hasProvider || streaming}
                  placeholder={
                    !hasProvider
                      ? '请先配置内网 vLLM 或其他 AI 模型...'
                      : '输入跨主机/Docker/数据库排障需求（Enter 发送，Shift+Enter 换行）...'
                  }
                  className="w-full resize-none bg-transparent px-3.5 py-2.5 text-xs text-strong placeholder-content-subtle outline-none disabled:opacity-50"
                />
                <div className="flex items-center justify-between border-t border-interaction/[0.08] px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setPromptPickerOpen((v) => !v);
                          setAssetPickerOpen(false);
                        }}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                      >
                        <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
                        <span>Prompt 模板</span>
                      </button>

                      {promptPickerOpen && (
                        <div className="absolute bottom-full left-0 z-40 mb-2 w-96 rounded-xl border border-slate-700 bg-slate-900 p-3 text-xs text-slate-200 shadow-2xl">
                          <div className="mb-2 flex items-center justify-between">
                            <span className="font-semibold text-strong">运维与科研 Prompt 模板库</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setAddingTpl((v) => !v)}
                                className="inline-flex items-center gap-0.5 rounded bg-indigo-600/20 px-2 py-0.5 text-[10.5px] text-indigo-300 hover:bg-indigo-600/40"
                              >
                                <Plus className="h-3 w-3" />
                                <span>自定义</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setPromptPickerOpen(false)}
                                className="rounded p-0.5 text-slate-400 hover:bg-slate-800"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {addingTpl && (
                            <div className="mb-2.5 space-y-1.5 rounded-lg border border-slate-700 bg-slate-950/70 p-2.5">
                              <input
                                type="text"
                                value={newTplTitle}
                                onChange={(e) => setNewTplTitle(e.target.value)}
                                placeholder="模板名称（如：训练任务显存排查）"
                                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-strong outline-none focus:border-indigo-500"
                              />
                              <textarea
                                rows={2}
                                value={newTplPrompt}
                                onChange={(e) => setNewTplPrompt(e.target.value)}
                                placeholder="输入模板 Prompt 内容..."
                                className="w-full resize-none rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-strong outline-none focus:border-indigo-500"
                              />
                              <div className="flex justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setAddingTpl(false)}
                                  className="rounded px-2 py-0.5 text-[11px] text-slate-400 hover:text-strong"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={!newTplTitle.trim() || !newTplPrompt.trim()}
                                  onClick={() => {
                                    const updated = saveCustomPromptTemplate(newTplTitle, newTplPrompt);
                                    setCustomTemplates(updated);
                                    setNewTplTitle('');
                                    setNewTplPrompt('');
                                    setAddingTpl(false);
                                  }}
                                  className="rounded bg-indigo-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                                >
                                  保存模板
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                            {allTemplates.map((tpl) => (
                              <div
                                key={tpl.id}
                                className="group flex items-start gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 p-2 hover:border-indigo-500/40"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setInput(tpl.prompt);
                                    setPromptPickerOpen(false);
                                  }}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div className="font-medium text-strong">{tpl.title}</div>
                                  <div className="mt-0.5 line-clamp-2 text-[10.5px] text-slate-400">
                                    {tpl.prompt}
                                  </div>
                                </button>
                                {!tpl.builtin && (
                                  <button
                                    type="button"
                                    onClick={() => setCustomTemplates(deleteCustomPromptTemplate(tpl.id))}
                                    title="删除自定义模板"
                                    className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {usage && usage.totalTokens > 0 && (
                      <span className="font-mono text-[10.5px] text-content-subtle">
                        本次消耗 {usage.totalTokens} tokens
                      </span>
                    )}
                  </div>

                  {streaming ? (
                    <button
                      type="button"
                      onClick={handleStop}
                      className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-500"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span>停止生成</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void sendPrompt(input)}
                      disabled={!input.trim() || !hasProvider}
                      className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3.5 py-1 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>发送</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Slide-Over Timeline Snapshot History */}
        {timelineOpen && (
          <div className="flex w-96 shrink-0 flex-col border-l border-interaction/[0.1] bg-slate-900 text-slate-200">
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-3.5 py-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-strong">
                <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
                <span>文件修改快照与回滚</span>
              </div>
              <button
                type="button"
                onClick={() => setTimelineOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-strong"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
              {timelineLoading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                  <span>正在加载快照...</span>
                </div>
              ) : timelineSnapshots.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  本会话尚未发生远程文件修改记录
                </div>
              ) : (
                timelineSnapshots.map((snap) => (
                  <FileDiffSnapshotCard
                    key={snap.id}
                    card={{
                      id: snap.id,
                      snapshotId: snap.id,
                      filePath: snap.filePath,
                      hostLabel: snap.targetLabel,
                      diff: snap.diff,
                      additions: snap.additions,
                      deletions: snap.deletions,
                      existedBefore: snap.existedBefore,
                      rolledBack: snap.rolledBack,
                    }}
                    onRolledBack={() => void loadTimeline()}
                  />
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
