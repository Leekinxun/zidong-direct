import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Loader2,
  Send,
  Settings,
  Sparkles,
  Square,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';
import {
  aiApi,
  streamAIChat,
  type AIChatContext,
  type AIProfile,
  type AIProviderView,
  type AIUsage,
} from '../api/ai';
import { AgentMarkdown } from './AgentMarkdown';
import { AgentToolsGroup } from './AgentToolsGroup';
import {
  FileDiffSnapshotCard,
  type AgentFileDiffCard,
} from './UnifiedDiffView';

export interface AgentToolCard {
  id: string;
  name: string;
  summary?: string;
  autoApproved?: boolean;
  readOnly?: boolean;
  status: 'running' | 'awaiting_approval' | 'done' | 'error' | 'rejected';
  output?: string;
  error?: string;
  truncated?: boolean;
  approval?: {
    approvalId: string;
    kind?: 'shell' | 'docker' | 'file_edit';
    command: string;
    filePath?: string;
    hostLabel?: string;
    diff?: string;
    additions?: number;
    deletions?: number;
    reason?: string;
    resolved?: 'approve' | 'approve_session' | 'reject';
  };
}

export interface AgentSQLDraft {
  id: string;
  sql: string;
  mode: 'replace' | 'append';
  explanation?: string;
  applied?: boolean;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  notices?: string[];
  tools?: AgentToolCard[];
  sqlDrafts?: AgentSQLDraft[];
  fileDiffs?: AgentFileDiffCard[];
  error?: string;
  streaming?: boolean;
}

interface Props {
  profile: AIProfile;
  visible: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  getContext: () => AIChatContext;
  contextBadge?: string;
  onSendToTerminal?: (command: string) => void;
  onApplySql?: (sql: string, mode: 'replace' | 'append') => void;
  onOpenAISettings?: () => void;
  /** Optional external prompt trigger (e.g. right-click "Ask AI about selection") */
  externalPrompt?: { id: number; text: string } | null;
}

const TERMINAL_QUICK_PROMPTS = [
  '诊断当前终端屏幕上的报错或异常',
  '检查服务器 CPU、内存、磁盘和 GPU 负载',
  '排查运行中的 Docker 容器及异常日志',
  '查看当前监听端口与高频进程',
];

const SQL_QUICK_PROMPTS = [
  '先列出当前数据库的表结构，帮我梳理核心表关系',
  '优化当前编辑器中的 SQL 性能并说明原因',
  '解释当前编辑器中的 SQL 逻辑',
  '帮我检查当前 SQL 是否有语法或索引隐患',
];

export function AgentDrawer({
  profile,
  visible,
  width,
  onWidthChange,
  onClose,
  getContext,
  contextBadge,
  onSendToTerminal,
  onApplySql,
  onOpenAISettings,
  externalPrompt,
}: Props) {
  const [providers, setProviders] = useState<AIProviderView[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [providersLoaded, setProvidersLoaded] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [usage, setUsage] = useState<AIUsage | null>(null);
  const [resizing, setResizing] = useState(false);
  const [expandedThink, setExpandedThink] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [approvalBusy, setApprovalBusy] = useState<Record<string, boolean>>({});

  const activeRunIdRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastExternalIdRef = useRef<number>(0);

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
      // ignore initial load error
    } finally {
      setProvidersLoaded(true);
    }
  };

  useEffect(() => {
    if (visible) {
      void loadProviders();
    }
  }, [visible]);

  // Listen for provider updates from SettingsModal
  useEffect(() => {
    const handler = () => {
      void loadProviders();
    };
    window.addEventListener('zidong-ai-providers-updated', handler);
    return () => window.removeEventListener('zidong-ai-providers-updated', handler);
  }, []);

  // Auto-scroll to bottom when messages update
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // Drag resize
  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: MouseEvent) => {
      const next = Math.max(360, Math.min(780, window.innerWidth - e.clientX));
      onWidthChange(next);
    };
    const onUp = () => setResizing(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizing, onWidthChange]);

  const copyText = (text: string, key: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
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

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      thinking: '',
      notices: [],
      tools: [],
      sqlDrafts: [],
      streaming: true,
    };

    const historyForAPI = [...messages, userMsg]
      .filter((m) => m.content.trim() !== '')
      .slice(-16)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setInput('');
    setStreaming(true);

    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRunIdRef.current = runId;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const patchAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? updater(m) : m)));
    };

    try {
      await streamAIChat(
        {
          runId,
          providerId: selectedProviderId || undefined,
          profile,
          messages: historyForAPI,
          context: getContext(),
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
            case 'sql_draft':
              patchAssistant((m) => ({
                ...m,
                sqlDrafts: [
                  ...(m.sqlDrafts || []),
                  {
                    id: evt.data.id,
                    sql: evt.data.sql,
                    mode: evt.data.mode,
                    explanation: evt.data.explanation,
                  },
                ],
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
    }
  };

  // Trigger external prompt (e.g. "Ask AI about selected terminal text")
  useEffect(() => {
    if (visible && externalPrompt && externalPrompt.id !== lastExternalIdRef.current) {
      lastExternalIdRef.current = externalPrompt.id;
      void sendPrompt(externalPrompt.text);
    }
  }, [visible, externalPrompt]);

  const handleApproval = async (
    msgId: string,
    toolId: string,
    approvalId: string,
    decision: 'approve' | 'approve_session' | 'reject',
  ) => {
    setApprovalBusy((prev) => ({ ...prev, [approvalId]: true }));
    try {
      await aiApi.replyApproval(approvalId, decision);
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId) return m;
          return {
            ...m,
            tools: (m.tools || []).map((t) =>
              t.id === toolId && t.approval
                ? {
                    ...t,
                    status: decision === 'reject' ? 'rejected' : 'running',
                    approval: { ...t.approval, resolved: decision },
                  }
                : t,
            ),
          };
        }),
      );
    } catch {
      // ignore if already expired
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

  if (!visible) return null;

  const isTerminal = profile === 'terminal';
  const quickPrompts = isTerminal ? TERMINAL_QUICK_PROMPTS : SQL_QUICK_PROMPTS;
  const hasProvider = providers.length > 0;

  return (
    <div
      style={{ width }}
      className="relative z-20 flex h-full shrink-0 flex-col border-l border-interaction/[0.12] bg-slate-900 text-slate-200 shadow-xl select-none"
    >
      {/* Left Resize Handle */}
      <div
        onMouseDown={() => setResizing(true)}
        className="absolute top-0 bottom-0 left-0 z-30 w-1.5 cursor-col-resize transition-colors hover:bg-indigo-500/50"
      />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/80 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-strong">
                {isTerminal ? 'AI 运维助手' : 'AI SQL 助手'}
              </span>
              <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                Agent
              </span>
            </div>
            {contextBadge && (
              <div className="truncate text-[10.5px] text-slate-400" title={contextBadge}>
                {contextBadge}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {messages.length > 0 && !streaming && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setUsage(null);
              }}
              title="清空对话"
              className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-strong"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onOpenAISettings && (
            <button
              type="button"
              onClick={onOpenAISettings}
              title="配置 AI 模型与审批策略"
              className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-indigo-300"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="关闭 AI 助手"
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-strong"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Model Selector Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/40 px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Bot className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          {hasProvider ? (
            <select
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(e.target.value)}
              disabled={streaming}
              className="min-w-0 flex-1 truncate rounded border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200 outline-none focus:border-indigo-500 disabled:opacity-60"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.model})
                </option>
              ))}
            </select>
          ) : (
            <span className="truncate text-amber-400">未配置模型，请先添加内网 vLLM</span>
          )}
        </div>
        {usage && usage.totalTokens > 0 && (
          <span className="shrink-0 font-mono text-[10px] text-slate-500" title="本轮累计 Token 消耗">
            {usage.totalTokens} tok
          </span>
        )}
      </div>

      {/* Messages Area */}
      <div ref={scrollRef} className="flex-1 space-y-3.5 overflow-y-auto px-3.5 py-3 select-text">
        {providersLoaded && !hasProvider ? (
          <div className="my-8 flex flex-col items-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 p-5 text-center">
            <Sparkles className="mb-2.5 h-8 w-8 text-indigo-400" />
            <div className="text-xs font-semibold text-strong">尚未配置 AI 模型服务</div>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-400">
              配置内网 vLLM（OpenAI 兼容接口）或其他大模型后，即可自动诊断终端报错、只读排查服务器/Docker，或根据表结构智能生成 SQL。
            </p>
            {onOpenAISettings && (
              <button
                type="button"
                onClick={onOpenAISettings}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>前往配置内网 vLLM</span>
              </button>
            )}
          </div>
        ) : messages.length === 0 ? (
          <div className="space-y-4 py-6">
            <div className="flex flex-col items-center text-center">
              <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
                {isTerminal ? <TerminalSquare className="h-5 w-5" /> : <Database className="h-5 w-5" />}
              </div>
              <div className="text-xs font-semibold text-strong">
                {isTerminal ? 'SSH 终端智能运维 Agent' : 'SQL 查询智能编写 Agent'}
              </div>
              <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-slate-400">
                {isTerminal
                  ? '已自动读取终端可见输出。只读排查命令自动执行，写操作与高危命令会弹出审批卡片由您确认。'
                  : '可自动探查当前库的表结构与 DDL，只读 SQL 采样分析，所有修改均以草稿卡片呈现由您决定是否应用。'}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10.5px] font-medium text-slate-500">快捷指令</div>
              {quickPrompts.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void sendPrompt(q)}
                  className="block w-full rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-left text-xs text-slate-300 transition-colors hover:border-indigo-500/50 hover:bg-slate-800/80 hover:text-strong"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
              {msg.role === 'user' ? (
                <div className="max-w-[90%] rounded-xl rounded-tr-sm bg-indigo-600/90 px-3 py-2 text-xs leading-relaxed text-white shadow-sm whitespace-pre-wrap break-words">
                  {msg.content}
                </div>
              ) : (
                <div className="w-full space-y-2">
                  {/* Collapsible Thinking Block */}
                  {msg.thinking && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedThink((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                        }
                        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-slate-400 hover:text-slate-200"
                      >
                        {expandedThink[msg.id] ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        <span className="font-medium">深度思考过程</span>
                        {msg.streaming && !msg.content && (
                          <Loader2 className="ml-auto h-3 w-3 animate-spin text-indigo-400" />
                        )}
                      </button>
                      {expandedThink[msg.id] && (
                        <div className="border-t border-slate-800/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-slate-400 whitespace-pre-wrap break-words max-h-52 overflow-y-auto">
                          {msg.thinking}
                        </div>
                      )}
                    </div>
                  )}

                  {/* System Notices (e.g. vLLM auto-tool-choice fallback) */}
                  {msg.notices?.map((n, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-950/25 px-2.5 py-1.5 text-[11px] text-amber-300"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{n}</span>
                    </div>
                  ))}

                  {/* Tool Call & Approval Group (auto-collapses after final reply) */}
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

                  {/* File Diff & Rollback Snapshot Cards */}
                  {msg.fileDiffs?.map((fd) => (
                    <FileDiffSnapshotCard
                      key={fd.id}
                      card={fd}
                      onRolledBack={(snapId) => {
                        setMessages((prev) =>
                          prev.map((m) =>
                            m.id === msg.id
                              ? {
                                  ...m,
                                  fileDiffs: (m.fileDiffs || []).map((x) =>
                                    x.snapshotId === snapId ? { ...x, rolledBack: true } : x,
                                  ),
                                }
                              : m,
                          ),
                        );
                      }}
                    />
                  ))}

                  {/* SQL Draft Review Cards */}
                  {msg.sqlDrafts?.map((draft) => (
                    <div
                      key={draft.id}
                      className="rounded-lg border border-indigo-500/40 bg-slate-950/90 overflow-hidden"
                    >
                      <div className="flex items-center justify-between border-b border-slate-800 bg-indigo-950/30 px-2.5 py-1.5 text-[11px]">
                        <div className="flex items-center gap-1.5 font-medium text-indigo-300">
                          <Code2 className="h-3.5 w-3.5" />
                          <span>SQL 建议草稿</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => copyText(draft.sql, draft.id)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-slate-400 hover:bg-slate-800 hover:text-strong"
                        >
                          {copiedKey === draft.id ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedKey === draft.id ? '已复制' : '复制'}</span>
                        </button>
                      </div>
                      {draft.explanation && (
                        <div className="border-b border-slate-800/60 px-2.5 py-1.5 text-[11px] text-slate-300">
                          {draft.explanation}
                        </div>
                      )}
                      <pre className="p-2.5 font-mono text-[11px] leading-relaxed text-sky-200 overflow-x-auto whitespace-pre-wrap">
                        {draft.sql}
                      </pre>
                      {onApplySql && (
                        <div className="flex items-center gap-2 border-t border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
                          <button
                            type="button"
                            onClick={() => onApplySql(draft.sql, 'replace')}
                            className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                          >
                            <Check className="h-3 w-3" />
                            <span>替换编辑器 SQL</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onApplySql(draft.sql, 'append')}
                            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                          >
                            <span>追加到末尾</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}

                  {/* Main Assistant Markdown Content */}
                  {msg.content && (
                    <div className="rounded-xl rounded-tl-sm border border-slate-800/80 bg-slate-800/40 px-3 py-2.5 text-xs leading-relaxed text-slate-100">
                      <AgentMarkdown
                        content={msg.content}
                        isTerminal={isTerminal}
                        onSendToTerminal={onSendToTerminal}
                        onApplySql={onApplySql}
                      />
                    </div>
                  )}

                  {/* Streaming indicator */}
                  {msg.streaming && !msg.content && !msg.tools?.length && !msg.thinking && (
                    <div className="flex items-center gap-1.5 px-1 text-[11px] text-slate-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                      <span>AI 正在分析中...</span>
                    </div>
                  )}

                  {/* Error */}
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

      {/* Input Footer */}
      <div className="border-t border-slate-800 bg-slate-950/80 p-2.5">
        <div className="relative flex flex-col rounded-lg border border-slate-700/80 bg-slate-900 focus-within:border-indigo-500">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!hasProvider || streaming}
            placeholder={
              !hasProvider
                ? '请先点击右上角齿轮配置内网 vLLM 或其他模型...'
                : isTerminal
                ? '输入运维问题或排查需求（Enter 发送，Shift+Enter 换行）...'
                : '描述你想查询或优化的 SQL 需求（Enter 发送，Shift+Enter 换行）...'
            }
            className="w-full resize-none bg-transparent px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none disabled:opacity-50"
          />
          <div className="flex items-center justify-between border-t border-slate-800/80 px-2.5 py-1.5">
            <span className="text-[10.5px] text-slate-500">
              {isTerminal ? '只读排查自动放行 · 写操作需审批' : '自动感知库表结构 · 写 SQL 仅生成草稿'}
            </span>
            {streaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-500"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void sendPrompt(input)}
                disabled={!input.trim() || !hasProvider}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-40"
              >
                <Send className="h-3 w-3" />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
