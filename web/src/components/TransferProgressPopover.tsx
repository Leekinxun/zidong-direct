import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Check,
  File,
  FolderArchive,
  Loader2,
  Pause,
  Play,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import { transferManager, useTransferTasks, type TransferStatus } from '../transferManager';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 B/s';
  const k = 1024;
  const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const i = Math.floor(Math.log(bytesPerSec) / Math.log(k));
  return `${parseFloat((bytesPerSec / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function EmptyCloudSunIcon() {
  return (
    <svg className="h-16 w-16 drop-shadow-sm select-none" viewBox="0 0 64 64" fill="none">
      {/* Sun behind */}
      <circle cx="41" cy="25" r="9" fill="#f59e0b" />
      <g stroke="#f59e0b" strokeWidth="2" strokeLinecap="round">
        <line x1="41" y1="10" x2="41" y2="13" />
        <line x1="41" y1="37" x2="41" y2="40" />
        <line x1="56" y1="25" x2="53" y2="25" />
        <line x1="51.6" y1="14.4" x2="49.5" y2="16.5" />
        <line x1="51.6" y1="35.6" x2="49.5" y2="33.5" />
      </g>
      {/* Front Cloud */}
      <path
        d="M20 46h24a10 10 0 0 0 1.5-19.9 13 13 0 0 0-24.5-3.3A10 10 0 0 0 20 46z"
        fill="#f1f5f9"
        stroke="#cbd5e1"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function TransferProgressPopover() {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TransferStatus>('transferring');
  const [popoverPos, setPopoverPos] = useState<{ top: number; right: number }>({ top: 46, right: 12 });
  const tasks = useTransferTasks();
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const updatePopoverPosition = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPopoverPos({
      top: Math.round(rect.bottom + 8),
      right: Math.max(12, Math.round(window.innerWidth - rect.right)),
    });
  };

  // Close when clicked outside or pressing Escape; keep aligned on resize
  useEffect(() => {
    if (!open) return;
    updatePopoverPosition();
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePopoverPosition);
    return () => {
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePopoverPosition);
    };
  }, [open]);

  // Counts by status
  const counts = useMemo(() => {
    const res = {
      transferring: 0,
      queued: 0,
      paused: 0,
      failed: 0,
      completed: 0,
    };
    for (const t of tasks) {
      if (res[t.status] !== undefined) {
        res[t.status]++;
      }
    }
    return res;
  }, [tasks]);

  const activeCount = counts.transferring + counts.queued;
  const totalProgress = transferManager.getTotalProgress();

  // Filtered tasks for current tab
  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => t.status === activeTab);
  }, [tasks, activeTab]);

  return (
    <div className="relative inline-flex items-center">
      {/* Top Bar Trigger Button */}
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          updatePopoverPosition();
          setOpen((v) => !v);
        }}
        title="查看文件传输进度与队列"
        aria-expanded={open}
        aria-label="文件传输进度与队列"
        className={`relative flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
          open
            ? 'border-indigo-500 bg-indigo-500/20 text-indigo-400 shadow-sm'
            : activeCount > 0
            ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25 hover:text-indigo-300'
            : 'border-transparent text-content-muted hover:border-interaction/[0.15] hover:bg-interaction/[0.08] hover:text-strong'
        }`}
      >
        {/* Circular Progress Ring Icon */}
        <div className="relative flex h-5 w-5 items-center justify-center">
          <svg className="h-5 w-5 -rotate-90" viewBox="0 0 24 24">
            <circle
              cx="12"
              cy="12"
              r="9"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="4 2"
              className={activeCount > 0 ? 'text-indigo-500 animate-spin' : 'opacity-40'}
            />
            {activeCount > 0 && totalProgress > 0 && (
              <circle
                cx="12"
                cy="12"
                r="9"
                fill="none"
                stroke="#6366f1"
                strokeWidth="2.5"
                strokeDasharray="56.5"
                strokeDashoffset={56.5 - (56.5 * totalProgress) / 100}
                strokeLinecap="round"
                className="transition-all duration-300"
              />
            )}
          </svg>
          {/* Inner Download Arrow Icon */}
          <div className="absolute inset-0 flex items-center justify-center">
            <ArrowDown className={`h-2.5 w-2.5 ${activeCount > 0 ? 'text-indigo-400 animate-pulse' : 'text-current'}`} strokeWidth={2.5} />
          </div>
        </div>

        {/* Badge Indicator for Active Transfers */}
        {activeCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 text-[9px] font-bold text-white shadow-sm ring-1 ring-slate-900">
            {activeCount}
          </span>
        )}
      </button>

      {/* Popover Card (rendered via Portal to escape header backdrop-blur stacking context) */}
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ top: popoverPos.top, right: popoverPos.right }}
            className="fixed z-[9999] flex h-[460px] w-[95vw] max-w-[620px] flex-col rounded-xl border border-slate-700/90 bg-slate-900/95 text-slate-200 shadow-2xl backdrop-blur-xl overflow-hidden"
          >
          {/* Popover Header with Tab Pills */}
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-4 py-2.5">
            {/* Pill Tabs Group */}
            <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950/90 p-1 text-xs">
              {(
                [
                  { key: 'transferring', label: '进行中' },
                  { key: 'queued', label: '队列中' },
                  { key: 'paused', label: '已暂停' },
                  { key: 'failed', label: '失败' },
                  { key: 'completed', label: '已完成' },
                ] as const
              ).map((tab) => {
                const count = counts[tab.key];
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key)}
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-xs transition-colors ${
                      isActive
                        ? 'bg-slate-800 font-semibold text-strong shadow-xs'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {count > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                          isActive ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-strong transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Table Header */}
          <div className="flex items-center border-b border-slate-800/80 bg-slate-950/40 px-4 py-2 text-xs font-medium text-slate-400 select-none">
            <div className="w-[38%] min-w-0 pr-2">名称</div>
            <div className="w-[22%] min-w-0 pr-2">连接</div>
            <div className="w-[22%] min-w-0 pr-2">状态</div>
            <div className="w-[18%] min-w-0 text-right">信息</div>
          </div>

          {/* Main Task List Area */}
          <div className="flex-1 overflow-y-auto">
            {filteredTasks.length === 0 ? (
              /* Empty State matching HexHub illustration */
              <div className="flex h-full flex-col items-center justify-center gap-3 py-16 text-slate-400">
                <EmptyCloudSunIcon />
                <span className="text-xs text-slate-400 tracking-wide font-normal">暂无数据</span>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/60">
                {filteredTasks.map((task) => {
                  const isUploading = task.type === 'upload';
                  return (
                    <div
                      key={task.id}
                      className="flex items-center px-4 py-3 hover:bg-slate-800/40 transition-colors text-xs text-slate-200 group"
                    >
                      {/* Name Column (38%) */}
                      <div className="w-[38%] min-w-0 pr-2 flex items-center gap-2">
                        <div className="relative shrink-0">
                          {task.isDir ? (
                            <FolderArchive className="h-5 w-5 text-amber-400" />
                          ) : (
                            <File className="h-5 w-5 text-indigo-400" />
                          )}
                          <span
                            className={`absolute -bottom-1 -right-1 flex h-3 w-3 items-center justify-center rounded-full text-[8px] font-bold ${
                              isUploading ? 'bg-emerald-600 text-white' : 'bg-sky-600 text-white'
                            }`}
                          >
                            {isUploading ? (
                              <ArrowUp className="h-2 w-2 stroke-[3]" />
                            ) : (
                              <ArrowDown className="h-2 w-2 stroke-[3]" />
                            )}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-strong" title={task.name}>
                            {task.name}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {formatBytes(task.totalBytes)} · {isUploading ? '上传' : '下载'}
                          </div>
                        </div>
                      </div>

                      {/* Connection Column (22%) */}
                      <div className="w-[22%] min-w-0 pr-2">
                        <div className="truncate text-slate-300 font-mono text-[11px]" title={task.connectionName}>
                          {task.connectionName}
                        </div>
                      </div>

                      {/* Status Column (22%) */}
                      <div className="w-[22%] min-w-0 pr-2">
                        {task.status === 'transferring' ? (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-emerald-400 font-medium">{task.progressPercent}%</span>
                              <span className="text-slate-400 text-[10px]">{formatSpeed(task.speedBytesPerSec)}</span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                              <div
                                style={{ width: `${task.progressPercent}%` }}
                                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                              />
                            </div>
                          </div>
                        ) : task.status === 'queued' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <Loader2 className="h-3 w-3 animate-spin text-slate-500" />
                            <span>排队等待中</span>
                          </span>
                        ) : task.status === 'paused' ? (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-400 border border-amber-500/20">
                            已暂停 ({task.progressPercent}%)
                          </span>
                        ) : task.status === 'completed' ? (
                          <span className="inline-flex items-center gap-1 rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-400 border border-sky-500/20">
                            <Check className="h-2.5 w-2.5" />
                            已完成
                          </span>
                        ) : (
                          <div className="truncate text-[11px] text-rose-400" title={task.error || '传输失败'}>
                            {task.error || '传输失败'}
                          </div>
                        )}
                      </div>

                      {/* Info & Action Column (18%) */}
                      <div className="w-[18%] min-w-0 flex items-center justify-end gap-1.5">
                        {task.status === 'transferring' && (
                          <button
                            type="button"
                            onClick={() => transferManager.pauseTask(task.id)}
                            title="暂停传输"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-400 transition-colors"
                          >
                            <Pause className="h-3.5 w-3.5" />
                          </button>
                        )}

                        {(task.status === 'paused' || task.status === 'failed') && (
                          <button
                            type="button"
                            onClick={() => transferManager.resumeTask(task.id)}
                            title="继续传输"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-400 transition-colors"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                          </button>
                        )}

                        {task.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => transferManager.resumeTask(task.id)}
                            title="重试"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-400 transition-colors"
                          >
                            <RotateCw className="h-3.5 w-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => transferManager.cancelTask(task.id)}
                          title={task.status === 'completed' ? '清除记录' : '取消任务'}
                          className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-400 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Popover Footer with Quick Controls */}
          <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/80 px-4 py-2 text-xs text-slate-400 select-none">
            <div className="text-[11px]">
              共 {tasks.length} 项任务
              {activeCount > 0 && ` · 进行中 ${counts.transferring} · 排队 ${counts.queued}`}
            </div>

            <div className="flex items-center gap-2">
              {counts.transferring > 0 && (
                <button
                  type="button"
                  onClick={() => transferManager.pauseAll()}
                  className="rounded px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-strong transition-colors"
                >
                  全部暂停
                </button>
              )}
              {counts.paused > 0 && (
                <button
                  type="button"
                  onClick={() => transferManager.resumeAll()}
                  className="rounded px-2 py-0.5 text-[11px] text-indigo-400 hover:bg-slate-800 hover:text-indigo-300 transition-colors"
                >
                  全部恢复
                </button>
              )}
              {counts.completed > 0 && (
                <button
                  type="button"
                  onClick={() => transferManager.clearTasks('completed')}
                  className="rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
                >
                  清空已完成
                </button>
              )}
              {counts.failed > 0 && (
                <button
                  type="button"
                  onClick={() => transferManager.clearTasks('failed')}
                  className="rounded px-2 py-0.5 text-[11px] text-rose-400 hover:bg-slate-800 hover:text-rose-300 transition-colors"
                >
                  清空失败
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
