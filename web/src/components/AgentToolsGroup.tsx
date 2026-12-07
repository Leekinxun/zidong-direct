import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentToolCard } from './AgentDrawer';
import { UnifiedDiffLines } from './UnifiedDiffView';

interface Props {
  msgId: string;
  tools: AgentToolCard[];
  streaming?: boolean;
  hasFinalContent?: boolean;
  approvalBusy: Record<string, boolean>;
  onApprove: (
    msgId: string,
    toolId: string,
    approvalId: string,
    decision: 'approve' | 'approve_session' | 'reject',
  ) => void;
}

export function AgentToolsGroup({
  msgId,
  tools,
  streaming,
  hasFinalContent,
  approvalBusy,
  onApprove,
}: Props) {
  const hasPendingApproval = tools.some((t) => t.status === 'awaiting_approval' && t.approval && !t.approval.resolved);
  const hasRunning = tools.some((t) => t.status === 'running');
  const isFinished = !streaming && !hasPendingApproval && !hasRunning;

  // Expanded by default while running or awaiting approval; auto-collapses once finished!
  const [groupExpanded, setGroupExpanded] = useState<boolean>(() => !isFinished);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (hasPendingApproval || hasRunning) {
      setGroupExpanded(true);
    } else if (isFinished && hasFinalContent) {
      setGroupExpanded(false);
    } else if (isFinished) {
      setGroupExpanded(false);
    }
  }, [isFinished, hasPendingApproval, hasRunning, hasFinalContent]);

  if (!tools || tools.length === 0) return null;

  const doneCount = tools.filter((t) => t.status === 'done').length;
  const errCount = tools.filter((t) => t.status === 'error' || t.status === 'rejected').length;

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800/90 bg-slate-950/60 text-[11px]">
      {/* Group Toggle Header: 工具执行详情 */}
      <button
        type="button"
        onClick={() => setGroupExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-slate-800/50"
      >
        {hasRunning ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
        ) : hasPendingApproval ? (
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        ) : errCount > 0 ? (
          <Wrench className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        ) : (
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        )}

        <span className="font-medium text-slate-200">工具执行详情</span>
        <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 leading-none">
          {tools.length} 项
        </span>

        <span className="ml-auto flex items-center gap-1.5 text-[10.5px] text-slate-400">
          {hasPendingApproval ? (
            <span className="text-amber-300 font-medium">等待审批</span>
          ) : hasRunning ? (
            <span className="text-indigo-300">执行中...</span>
          ) : errCount > 0 ? (
            <span>
              {doneCount} 成功 · <span className="text-rose-400">{errCount} 异常/拒绝</span>
            </span>
          ) : (
            <span className="text-emerald-400/90">全部完成</span>
          )}
          {groupExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
          )}
        </span>
      </button>

      {/* Collapsible Individual Tool Cards */}
      {groupExpanded && (
        <div className="space-y-1.5 border-t border-slate-800/80 p-2">
          {tools.map((tool) => {
            const expanded = Boolean(expandedTools[tool.id]);
            return (
              <div
                key={tool.id}
                className={`overflow-hidden rounded-md border text-[11px] ${
                  tool.status === 'awaiting_approval'
                    ? 'border-amber-500/60 bg-amber-950/20'
                    : tool.status === 'error' || tool.status === 'rejected'
                    ? 'border-rose-500/30 bg-rose-950/15'
                    : 'border-slate-800 bg-slate-900/70'
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedTools((prev) => ({ ...prev, [tool.id]: !prev[tool.id] }))
                  }
                  className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-slate-800/40"
                >
                  {tool.status === 'running' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
                  ) : tool.status === 'awaiting_approval' ? (
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  ) : tool.status === 'done' ? (
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <Wrench className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  )}
                  <span className="shrink-0 font-mono font-medium text-slate-200">{tool.name}</span>
                  {tool.summary && (
                    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-slate-400">
                      {tool.summary}
                    </span>
                  )}
                  {tool.autoApproved && tool.readOnly && (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] text-emerald-400">
                      只读放行
                    </span>
                  )}
                  {expanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                  )}
                </button>

                {/* Interactive Approval Box */}
                {tool.approval && !tool.approval.resolved && (
                  <div className="space-y-2 border-t border-amber-500/30 bg-amber-950/30 p-2.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>
                        {tool.approval.kind === 'file_edit'
                          ? `远程文件修改审批${tool.approval.hostLabel ? ` [${tool.approval.hostLabel}]` : ''}：${tool.approval.filePath || tool.approval.command}`
                          : tool.approval.kind === 'docker'
                          ? `Docker 容器操作审批${tool.approval.hostLabel ? ` [${tool.approval.hostLabel}]` : ''}`
                          : `写操作 / 高危命令审批${tool.approval.hostLabel ? ` [${tool.approval.hostLabel}]` : ''}`}
                      </span>
                    </div>
                    {tool.approval.reason && (
                      <div className="text-[11px] text-slate-300">原因：{tool.approval.reason}</div>
                    )}
                    {tool.approval.kind === 'file_edit' && tool.approval.diff ? (
                      <div className="overflow-hidden rounded border border-amber-500/30">
                        <div className="flex items-center justify-between bg-slate-900 px-2 py-1 text-[10px] text-slate-400">
                          <span className="truncate font-mono">{tool.approval.filePath}</span>
                          <span className="shrink-0 font-mono">
                            <span className="text-emerald-400">+{tool.approval.additions ?? 0}</span>{' '}
                            <span className="text-rose-400">-{tool.approval.deletions ?? 0}</span>
                          </span>
                        </div>
                        <UnifiedDiffLines diff={tool.approval.diff} />
                      </div>
                    ) : (
                      <pre className="overflow-x-auto rounded border border-amber-500/30 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-amber-200 whitespace-pre-wrap break-all">
                        {tool.approval.command}
                      </pre>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={approvalBusy[tool.approval.approvalId]}
                        onClick={() =>
                          onApprove(msgId, tool.id, tool.approval!.approvalId, 'approve')
                        }
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        <span>{tool.approval.kind === 'file_edit' ? '确认写入' : '允许执行'}</span>
                      </button>
                      {tool.approval.kind === 'shell' && (
                        <button
                          type="button"
                          disabled={approvalBusy[tool.approval.approvalId]}
                          onClick={() =>
                            onApprove(msgId, tool.id, tool.approval!.approvalId, 'approve_session')
                          }
                          className="inline-flex items-center gap-1 rounded border border-indigo-500/50 bg-indigo-600/20 px-2.5 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-600/40 disabled:opacity-50"
                        >
                          <ShieldCheck className="h-3 w-3" />
                          <span>本会话免审</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={approvalBusy[tool.approval.approvalId]}
                        onClick={() =>
                          onApprove(msgId, tool.id, tool.approval!.approvalId, 'reject')
                        }
                        className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/30 disabled:opacity-50"
                      >
                        <X className="h-3 w-3" />
                        <span>拒绝</span>
                      </button>
                    </div>
                  </div>
                )}

                {expanded && (tool.output || tool.error) && (
                  <div className="max-h-52 overflow-auto border-t border-slate-800/80 bg-slate-950/90 p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-all">
                    {tool.error && <div className="mb-1 text-rose-400">{tool.error}</div>}
                    {tool.output && <div className="text-slate-300">{tool.output}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
