import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  FileText,
  FolderGit2,
  FolderTree,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';

export interface ContainerGroup {
  prefix: string;
  containers: DockerContainer[];
  runningCount: number;
  stoppedCount: number;
}

/**
 * 根据容器名称前缀自动归类分组
 */
export function groupContainersByPrefix(containers: DockerContainer[]): ContainerGroup[] {
  const twoTokenCandidates: Record<string, number> = {};

  for (const c of containers) {
    const raw = (c.names || c.shortId).replace(/^\//, '').split(',')[0].trim();
    const parts = raw.replace(/[_.]/g, '-').split('-').filter(Boolean);
    if (parts.length >= 3) {
      const p2 = `${parts[0]}-${parts[1]}`;
      twoTokenCandidates[p2] = (twoTokenCandidates[p2] || 0) + 1;
    }
  }

  const groupMap = new Map<string, DockerContainer[]>();

  for (const c of containers) {
    const raw = (c.names || c.shortId).replace(/^\//, '').split(',')[0].trim();
    const parts = raw.replace(/[_.]/g, '-').split('-').filter(Boolean);

    let prefix = '独立容器';
    if (parts.length >= 3 && (twoTokenCandidates[`${parts[0]}-${parts[1]}`] || 0) > 1) {
      prefix = `${parts[0]}-${parts[1]}`;
    } else if (parts.length >= 2) {
      prefix = parts[0];
    } else if (parts.length === 1 && raw) {
      prefix = '独立容器';
    }

    if (!groupMap.has(prefix)) {
      groupMap.set(prefix, []);
    }
    groupMap.get(prefix)!.push(c);
  }

  const groups: ContainerGroup[] = [];
  for (const [prefix, list] of groupMap.entries()) {
    const runningCount = list.filter((c) => c.state === 'running').length;
    const stoppedCount = list.length - runningCount;
    groups.push({
      prefix,
      containers: list,
      runningCount,
      stoppedCount,
    });
  }

  groups.sort((a, b) => {
    if (a.prefix === '独立容器') return 1;
    if (b.prefix === '独立容器') return -1;
    return a.prefix.localeCompare(b.prefix);
  });

  return groups;
}

export interface DockerStatus {
  installed: boolean;
  running: boolean;
  serverVersion?: string;
  operatingSystem?: string;
  architecture?: string;
  ncpu?: number;
  memTotal?: number;
  containers: number;
  containersRunning: number;
  containersPaused: number;
  containersStopped: number;
  images: number;
  error?: string;
}

export interface DockerContainer {
  id: string;
  shortId: string;
  names: string;
  image: string;
  command: string;
  createdAt: string;
  runningFor: string;
  status: string;
  state: string;
  ports: string;
  size: string;
}

export interface DockerImage {
  id: string;
  shortId: string;
  repository: string;
  tag: string;
  createdSince: string;
  createdAt: string;
  size: string;
}

interface Props {
  sessionId: string;
  visible: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  onExecContainer?: (containerNameOrId: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  container?: DockerContainer;
  image?: DockerImage;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function DockerDrawer({
  sessionId,
  visible,
  width,
  onWidthChange,
  onClose,
  onExecContainer,
}: Props) {
  const [activeTab, setActiveTab] = useState<'containers' | 'images'>('containers');
  const [status, setStatus] = useState<DockerStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [containers, setContainers] = useState<DockerContainer[]>([]);
  const [images, setImages] = useState<DockerImage[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [errorNotice, setErrorNotice] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'running' | 'exited'>('all');

  // Prefix Grouping
  const [collapsedPrefixes, setCollapsedPrefixes] = useState<Set<string>>(new Set());
  const [groupByPrefix, setGroupByPrefix] = useState<boolean>(true);

  // Logs Modal
  const [selectedLogContainer, setSelectedLogContainer] = useState<DockerContainer | null>(null);
  const [logsText, setLogsText] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsTail, setLogsTail] = useState(300);
  const [logsSearch, setLogsSearch] = useState('');
  const [logsCopied, setLogsCopied] = useState(false);

  // Resizing state
  const [resizing, setResizing] = useState(false);

  // Context Menu
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Copy feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Close context menu on outside click
  useEffect(() => {
    const handleClick = () => setContextMenu(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, []);

  // Fetch Docker Status
  const fetchStatus = async () => {
    if (!sessionId) return;
    setStatusLoading(true);
    setErrorNotice('');
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/status`);
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `获取 Docker 状态失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as DockerStatus;
      setStatus(data);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : '获取 Docker 状态失败');
    } finally {
      setStatusLoading(false);
    }
  };

  // Fetch Containers
  const fetchContainers = async () => {
    if (!sessionId) return;
    setListLoading(true);
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/containers`);
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `获取容器列表失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as { containers: DockerContainer[] };
      setContainers(data.containers || []);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : '获取容器列表失败');
    } finally {
      setListLoading(false);
    }
  };

  // Fetch Images
  const fetchImages = async () => {
    if (!sessionId) return;
    setListLoading(true);
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/images`);
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `获取镜像列表失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as { images: DockerImage[] };
      setImages(data.images || []);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : '获取镜像列表失败');
    } finally {
      setListLoading(false);
    }
  };

  // Refresh all
  const handleRefresh = async () => {
    setErrorNotice('');
    await fetchStatus();
    if (activeTab === 'containers') {
      await fetchContainers();
    } else {
      await fetchImages();
    }
  };

  // Trigger load on drawer open
  useEffect(() => {
    if (visible && sessionId) {
      fetchStatus();
      if (activeTab === 'containers') {
        fetchContainers();
      } else {
        fetchImages();
      }
    }
  }, [visible, sessionId, activeTab]);

  // Container Action
  const handleContainerAction = async (container: DockerContainer, action: 'start' | 'stop' | 'restart' | 'remove') => {
    if (!sessionId) return;
    const actionLabel = action === 'start' ? '启动' : action === 'stop' ? '停止' : action === 'restart' ? '重启' : '删除';
    if (action === 'remove' && !window.confirm(`确定要强制删除容器 "${container.names || container.shortId}" 吗？此操作无法撤销。`)) {
      return;
    }
    setActionNotice(`正在${actionLabel}容器 ${container.names || container.shortId}...`);
    setErrorNotice('');
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/containers/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          containerId: container.id,
          action,
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `容器操作失败（HTTP ${res.status}）`);
      }
      setActionNotice(`已成功${actionLabel}容器 ${container.names || container.shortId}`);
      setTimeout(() => setActionNotice(''), 3000);
      await fetchStatus();
      await fetchContainers();
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : `${actionLabel}容器失败`);
      setActionNotice('');
    }
  };

  // Image Remove
  const handleImageRemove = async (image: DockerImage) => {
    if (!sessionId) return;
    const name = image.repository === '<none>' ? image.shortId : `${image.repository}:${image.tag}`;
    if (!window.confirm(`确定要删除镜像 "${name}" 吗？`)) {
      return;
    }
    setActionNotice(`正在删除镜像 ${name}...`);
    setErrorNotice('');
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/images/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageId: image.id }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `删除镜像失败（HTTP ${res.status}）`);
      }
      setActionNotice(`已成功删除镜像 ${name}`);
      setTimeout(() => setActionNotice(''), 3000);
      await fetchStatus();
      await fetchImages();
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : '删除镜像失败');
      setActionNotice('');
    }
  };

  // Prune
  const handlePrune = async (type: 'containers' | 'images') => {
    if (!sessionId) return;
    const label = type === 'containers' ? '已停止的所有容器' : '所有未使用的镜像';
    if (!window.confirm(`确认要清理 ${label} 吗？`)) {
      return;
    }
    setActionNotice(`正在清理${label}...`);
    setErrorNotice('');
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/prune`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `清理失败（HTTP ${res.status}）`);
      }
      setActionNotice(`清理已完成！`);
      setTimeout(() => setActionNotice(''), 3000);
      await fetchStatus();
      if (type === 'containers') {
        await fetchContainers();
      } else {
        await fetchImages();
      }
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : '清理失败');
      setActionNotice('');
    }
  };

  // Open Logs
  const handleOpenLogs = async (container: DockerContainer) => {
    setSelectedLogContainer(container);
    setLogsText('');
    setLogsLoading(true);
    try {
      const res = await fetch(
        `/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/containers/logs?id=${encodeURIComponent(
          container.id,
        )}&tail=${logsTail}`,
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `获取日志失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as { logs: string };
      setLogsText(data.logs || '（暂无日志输出）');
    } catch (err) {
      setLogsText(`获取日志失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLogsLoading(false);
    }
  };

  // Copy helper
  const copyToClipboard = (text: string, idKey?: string) => {
    navigator.clipboard.writeText(text);
    if (idKey) {
      setCopiedId(idKey);
      setTimeout(() => setCopiedId(null), 1500);
    }
  };

  // Resize Handler
  useEffect(() => {
    if (!resizing) return;
    const handleMouseMove = (e: MouseEvent) => {
      const newWidth = Math.max(360, Math.min(840, window.innerWidth - e.clientX));
      onWidthChange(newWidth);
    };
    const handleMouseUp = () => setResizing(false);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [resizing, onWidthChange]);

  // Filtered containers
  const filteredContainers = useMemo(() => {
    return containers.filter((c) => {
      if (stateFilter === 'running' && c.state !== 'running') return false;
      if (stateFilter === 'exited' && c.state === 'running') return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        c.names.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        c.shortId.toLowerCase().includes(q) ||
        c.ports.toLowerCase().includes(q) ||
        c.command.toLowerCase().includes(q)
      );
    });
  }, [containers, stateFilter, searchQuery]);

  // Grouped containers
  const containerGroups = useMemo(() => {
    return groupContainersByPrefix(filteredContainers);
  }, [filteredContainers]);

  const togglePrefix = (prefix: string) => {
    setCollapsedPrefixes((prev) => {
      const next = new Set(prev);
      if (next.has(prefix)) {
        next.delete(prefix);
      } else {
        next.add(prefix);
      }
      return next;
    });
  };

  const allPrefixesCollapsed = useMemo(() => {
    if (containerGroups.length === 0) return false;
    return containerGroups.every((g) => collapsedPrefixes.has(g.prefix));
  }, [containerGroups, collapsedPrefixes]);

  const handleToggleAllPrefixes = () => {
    if (allPrefixesCollapsed) {
      setCollapsedPrefixes(new Set());
    } else {
      setCollapsedPrefixes(new Set(containerGroups.map((g) => g.prefix)));
    }
  };

  const handleBatchContainerAction = async (
    groupContainers: DockerContainer[],
    action: 'start' | 'stop' | 'restart',
    prefixName: string
  ) => {
    if (!sessionId) return;
    const targetContainers = groupContainers.filter((c) => {
      if (action === 'start') return c.state !== 'running';
      if (action === 'stop' || action === 'restart') return c.state === 'running';
      return true;
    });

    if (targetContainers.length === 0) {
      setActionNotice(
        action === 'start'
          ? `分组 [${prefixName}] 无已停止容器需要启动`
          : `分组 [${prefixName}] 无运行中的容器`
      );
      setTimeout(() => setActionNotice(''), 2500);
      return;
    }

    const actionLabel = action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启';
    if (
      action === 'stop' &&
      !window.confirm(`确认要批量停止 [${prefixName}] 分组下的 ${targetContainers.length} 个容器吗？`)
    ) {
      return;
    }

    setActionNotice(`正在批量${actionLabel}分组 [${prefixName}] 的 ${targetContainers.length} 个容器...`);
    setErrorNotice('');
    try {
      for (const container of targetContainers) {
        await fetch(
          `/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/containers/action`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              containerId: container.id,
              action,
            }),
          }
        );
      }
      setActionNotice(`已成功批量${actionLabel}分组 [${prefixName}] 的 ${targetContainers.length} 个容器`);
      setTimeout(() => setActionNotice(''), 3000);
      await fetchStatus();
      await fetchContainers();
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : `批量${actionLabel}容器失败`);
      setActionNotice('');
    }
  };

  // Filtered images
  const filteredImages = useMemo(() => {
    return images.filter((img) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        img.repository.toLowerCase().includes(q) ||
        img.tag.toLowerCase().includes(q) ||
        img.shortId.toLowerCase().includes(q)
      );
    });
  }, [images, searchQuery]);

  // Filtered logs text
  const filteredLogs = useMemo(() => {
    if (!logsSearch.trim()) return logsText;
    const q = logsSearch.toLowerCase();
    return logsText
      .split('\n')
      .filter((line) => line.toLowerCase().includes(q))
      .join('\n');
  }, [logsText, logsSearch]);

  const renderContainerCard = (container: DockerContainer) => {
    const isRunning = container.state === 'running';
    const isPaused = container.state === 'paused';
    return (
      <div
        key={container.id}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({
            x: Math.min(e.clientX, window.innerWidth - 220),
            y: Math.min(e.clientY, window.innerHeight - 280),
            container,
          });
        }}
        className="p-3 hover:bg-slate-800/40 transition-colors group"
      >
        {/* Top Row: Name, Status Pill, Actions */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${
                isRunning
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]'
                  : isPaused
                  ? 'bg-amber-400'
                  : 'bg-slate-500'
              }`}
            />
            <span className="font-semibold text-xs text-strong truncate" title={container.names}>
              {container.names || container.shortId}
            </span>
            <button
              type="button"
              onClick={() => copyToClipboard(container.id, container.id)}
              title="复制完整容器 ID"
              className="font-mono text-[10px] text-slate-400 hover:text-indigo-400 transition-colors flex items-center gap-0.5"
            >
              <span>{container.shortId}</span>
              {copiedId === container.id ? (
                <Check className="h-2.5 w-2.5 text-emerald-400" />
              ) : (
                <Copy className="h-2.5 w-2.5 opacity-60" />
              )}
            </button>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-1 shrink-0">
            {isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => handleContainerAction(container, 'stop')}
                  title="停止容器"
                  className="rounded p-1 text-slate-400 hover:bg-amber-500/20 hover:text-amber-300 transition-colors"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={() => handleContainerAction(container, 'restart')}
                  title="重启容器"
                  className="rounded p-1 text-slate-400 hover:bg-sky-500/20 hover:text-sky-300 transition-colors"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => handleContainerAction(container, 'start')}
                title="启动容器"
                className="rounded p-1 text-slate-400 hover:bg-emerald-500/20 hover:text-emerald-300 transition-colors"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
              </button>
            )}

            <button
              type="button"
              onClick={() => handleOpenLogs(container)}
              title="查看日志"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
            >
              <FileText className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => onExecContainer?.(container.names || container.id)}
              title="在终端中进入容器命令行 (docker exec)"
              className="rounded p-1 text-slate-400 hover:bg-indigo-500/20 hover:text-indigo-300 transition-colors"
            >
              <TerminalSquare className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => handleContainerAction(container, 'remove')}
              title="强制删除容器"
              className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Middle Details: Image & Status */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
          <div className="flex items-center gap-1 truncate max-w-[200px]" title={container.image}>
            <Layers className="h-3 w-3 shrink-0 text-slate-500" />
            <span className="truncate text-slate-300">{container.image}</span>
          </div>
          <span className="text-slate-500">·</span>
          <span
            className={`truncate ${
              isRunning ? 'text-emerald-400/90' : 'text-slate-400'
            }`}
          >
            {container.status}
          </span>
        </div>

        {/* Ports */}
        {container.ports && (
          <div className="mt-1 flex items-center gap-1 text-[10px] text-indigo-300/80 font-mono truncate" title={container.ports}>
            <span className="text-slate-500">端口:</span>
            <span className="truncate">{container.ports}</span>
          </div>
        )}
      </div>
    );
  };

  if (!visible) return null;

  return (
    <div
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-l border-slate-700 bg-slate-900 text-slate-200 select-none shadow-xl z-20"
    >
      {/* Resizing Handle */}
      <div
        onMouseDown={() => setResizing(true)}
        className="absolute top-0 bottom-0 left-0 w-1.5 cursor-col-resize hover:bg-indigo-500/50 transition-colors z-30"
      />

      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400">
            <Box className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-xs text-strong">Docker 远程管理</span>
              {status?.running && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400 border border-emerald-500/20">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  {status.serverVersion ? `v${status.serverVersion}` : '已连接'}
                </span>
              )}
              {status && !status.running && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-400 border border-amber-500/20">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  服务异常
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {status?.running
                ? `${status.containersRunning} 运行中 / 共 ${status.containers} 容器 · ${status.images} 镜像`
                : status?.installed
                ? 'Docker 守护进程未启动或权限不足'
                : '未检测到远程 Docker'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title="刷新数据"
            onClick={handleRefresh}
            disabled={statusLoading || listLoading}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-strong transition-colors disabled:opacity-40"
          >
            <RefreshCw className={`h-4 w-4 ${statusLoading || listLoading ? 'animate-spin text-indigo-400' : ''}`} />
          </button>
          <button
            type="button"
            title="关闭面板"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-strong transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Overview Stat Cards */}
      {status?.running && (
        <div className="grid grid-cols-4 gap-1.5 border-b border-slate-800/80 bg-slate-950/40 p-2.5 text-center">
          <div className="rounded border border-slate-800 bg-slate-900/60 p-1.5">
            <div className="text-[10px] text-slate-400">运行中</div>
            <div className="text-sm font-bold text-emerald-400">{status.containersRunning}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/60 p-1.5">
            <div className="text-[10px] text-slate-400">已停止</div>
            <div className="text-sm font-bold text-slate-400">{status.containersStopped}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/60 p-1.5">
            <div className="text-[10px] text-slate-400">本地镜像</div>
            <div className="text-sm font-bold text-sky-400">{status.images}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/60 p-1.5">
            <div className="text-[10px] text-slate-400">系统 / 内存</div>
            <div className="text-[11px] font-medium text-slate-300 truncate" title={`${status.operatingSystem || 'Linux'} (${status.architecture || 'x86_64'}) · 内存 ${formatBytes(status.memTotal)}`}>
              {status.memTotal ? formatBytes(status.memTotal) : (status.architecture || 'Linux')}
            </div>
          </div>
        </div>
      )}

      {/* Notices */}
      {actionNotice && (
        <div className="border-b border-indigo-500/20 bg-indigo-500/10 px-3 py-1.5 text-xs text-indigo-300 flex items-center justify-between">
          <span className="truncate">{actionNotice}</span>
        </div>
      )}
      {errorNotice && (
        <div className="border-b border-rose-500/20 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300 flex items-center justify-between">
          <span className="truncate">{errorNotice}</span>
          <button type="button" onClick={() => setErrorNotice('')} className="text-rose-400 hover:text-strong ml-2">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/30 px-3 pt-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('containers');
              setSearchQuery('');
            }}
            className={`flex items-center gap-1.5 pb-2 text-xs font-medium border-b-2 transition-colors ${
              activeTab === 'containers'
                ? 'border-indigo-500 text-strong'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Box className="h-3.5 w-3.5" />
            <span>容器</span>
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300">
              {containers.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('images');
              setSearchQuery('');
            }}
            className={`flex items-center gap-1.5 pb-2 text-xs font-medium border-b-2 transition-colors ${
              activeTab === 'images'
                ? 'border-indigo-500 text-strong'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>镜像</span>
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300">
              {images.length}
            </span>
          </button>
        </div>

        {/* Quick action: Prune */}
        <div className="pb-1.5">
          {activeTab === 'containers' ? (
            <button
              type="button"
              onClick={() => handlePrune('containers')}
              title="清理所有已退出的停止容器"
              className="rounded border border-slate-700/60 bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300 hover:border-amber-600/50 hover:bg-amber-600/10 hover:text-amber-300 transition-colors"
            >
              清理停止容器
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handlePrune('images')}
              title="清理所有未被容器引用的悬空镜像"
              className="rounded border border-slate-700/60 bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300 hover:border-amber-600/50 hover:bg-amber-600/10 hover:text-amber-300 transition-colors"
            >
              清理无用镜像
            </button>
          )}
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 bg-slate-900/50 p-2">
        <div className="relative min-w-36 flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={activeTab === 'containers' ? '搜索容器名、镜像、端口或 ID...' : '搜索镜像名、标签或 ID...'}
            className="w-full rounded border border-slate-700 bg-slate-950/70 py-1 pl-8 pr-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-indigo-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {activeTab === 'containers' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center rounded border border-slate-700 bg-slate-950/60 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setStateFilter('all')}
                className={`rounded px-2 py-0.5 transition-colors ${
                  stateFilter === 'all' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setStateFilter('running')}
                className={`rounded px-2 py-0.5 transition-colors ${
                  stateFilter === 'running' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                运行中
              </button>
              <button
                type="button"
                onClick={() => setStateFilter('exited')}
                className={`rounded px-2 py-0.5 transition-colors ${
                  stateFilter === 'exited' ? 'bg-slate-700 text-strong' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                已停止
              </button>
            </div>

            <div className="flex items-center gap-1 border-l border-slate-700/60 pl-1.5">
              <button
                type="button"
                onClick={handleToggleAllPrefixes}
                title={allPrefixesCollapsed ? '展开全部前缀分组' : '收起全部前缀分组'}
                disabled={!groupByPrefix || containerGroups.length === 0}
                className="flex items-center gap-1 rounded border border-slate-700/70 bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-600 hover:bg-slate-800 hover:text-strong transition-colors disabled:opacity-40"
              >
                {allPrefixesCollapsed ? (
                  <ChevronsUpDown className="h-3 w-3 text-indigo-400" />
                ) : (
                  <ChevronsDownUp className="h-3 w-3 text-indigo-400" />
                )}
                <span>{allPrefixesCollapsed ? '全部展开' : '全部收起'}</span>
              </button>

              <button
                type="button"
                onClick={() => setGroupByPrefix((v) => !v)}
                title={groupByPrefix ? '当前为按前缀分组模式，点击切换为平铺列表' : '当前为平铺列表模式，点击切换为按前缀分组'}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] transition-colors ${
                  groupByPrefix
                    ? 'border-indigo-500/50 bg-indigo-600/30 text-indigo-300'
                    : 'border-slate-700/70 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                }`}
              >
                <FolderTree className="h-3 w-3" />
                <span>前缀分组</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto">
        {statusLoading || listLoading ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
            <span className="text-xs">正在连接 Docker 守护进程并读取数据...</span>
          </div>
        ) : status && !status.running ? (
          <div className="m-4 rounded-lg border border-amber-600/30 bg-amber-950/20 p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-amber-400 mb-2">
              <AlertTriangle className="h-4 w-4" />
              <span>无法连接远程 Docker 守护进程</span>
            </div>
            <p className="text-slate-300 mb-2 leading-relaxed">
              {status.error || '远程服务器上未运行 Docker 服务，或当前 SSH 登录用户没有 Docker 操作权限。'}
            </p>
            <div className="rounded border border-slate-700/60 bg-slate-950/80 p-2.5 font-mono text-[11px] text-slate-300 space-y-1">
              <div className="text-slate-400"># 检查或启动 Docker 服务：</div>
              <div className="text-emerald-400">sudo systemctl start docker</div>
              <div className="text-slate-400 mt-1"># 为当前用户添加 Docker 权限组（需重新登录终端）：</div>
              <div className="text-emerald-400">sudo usermod -aG docker $USER</div>
            </div>
            <button
              type="button"
              onClick={handleRefresh}
              className="mt-3 flex items-center gap-1.5 rounded bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新检测
            </button>
          </div>
        ) : activeTab === 'containers' ? (
          /* Containers List */
          filteredContainers.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-slate-500 text-xs">
              <Box className="h-8 w-8 stroke-1 text-slate-600" />
              <span>{searchQuery ? '没有找到匹配的容器' : '远程主机暂无任何容器'}</span>
            </div>
          ) : groupByPrefix ? (
            <div className="divide-y divide-slate-800/80">
              {containerGroups.map((group) => {
                const isCollapsed = collapsedPrefixes.has(group.prefix) && !searchQuery.trim();
                return (
                  <div key={group.prefix} className="border-b border-slate-800/80 last:border-b-0">
                    {/* Prefix Group Accordion Header */}
                    <div
                      onClick={() => togglePrefix(group.prefix)}
                      className="flex items-center justify-between bg-slate-950/80 hover:bg-slate-850 px-3 py-2 cursor-pointer transition-colors border-l-2 border-l-indigo-500 select-none group/header"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 text-slate-400 group-hover/header:text-strong transition-colors shrink-0" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-slate-400 group-hover/header:text-strong transition-colors shrink-0" />
                        )}
                        <FolderGit2 className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                        <span className="font-semibold text-xs text-strong truncate font-mono">
                          {group.prefix}
                        </span>
                        <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300 font-mono">
                          {group.containers.length}
                        </span>
                        {group.runningCount > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-0.2 text-[10px] text-emerald-400 border border-emerald-500/20 font-medium">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            {group.runningCount} 运行中
                          </span>
                        )}
                        {group.stoppedCount > 0 && (
                          <span className="rounded-full bg-slate-800/80 px-1.5 py-0.2 text-[10px] text-slate-400">
                            {group.stoppedCount} 已停止
                          </span>
                        )}
                      </div>

                      {/* Group Batch Actions */}
                      <div className="flex items-center gap-1 shrink-0">
                        {group.stoppedCount > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleBatchContainerAction(group.containers, 'start', group.prefix);
                            }}
                            title={`批量启动 [${group.prefix}] 分组下所有已停止容器 (${group.stoppedCount}个)`}
                            className="rounded p-1 text-slate-400 hover:bg-emerald-500/20 hover:text-emerald-300 transition-colors"
                          >
                            <Play className="h-3 w-3 fill-current" />
                          </button>
                        )}
                        {group.runningCount > 0 && (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleBatchContainerAction(group.containers, 'stop', group.prefix);
                              }}
                              title={`批量停止 [${group.prefix}] 分组下所有运行中容器 (${group.runningCount}个)`}
                              className="rounded p-1 text-slate-400 hover:bg-amber-500/20 hover:text-amber-300 transition-colors"
                            >
                              <Square className="h-3 w-3 fill-current" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleBatchContainerAction(group.containers, 'restart', group.prefix);
                              }}
                              title={`批量重启 [${group.prefix}] 分组下所有运行中容器 (${group.runningCount}个)`}
                              className="rounded p-1 text-slate-400 hover:bg-sky-500/20 hover:text-sky-300 transition-colors"
                            >
                              <RotateCw className="h-3 w-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Group Containers (Accordion Content) */}
                    {!isCollapsed && (
                      <div className="divide-y divide-slate-800/60 bg-slate-900/30 pl-2">
                        {group.containers.map((container) => renderContainerCard(container))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            /* Flat view fallback */
            <div className="divide-y divide-slate-800/80">
              {filteredContainers.map((container) => renderContainerCard(container))}
            </div>
          )
        ) : (
          /* Images List */
          filteredImages.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-slate-500 text-xs">
              <Layers className="h-8 w-8 stroke-1 text-slate-600" />
              <span>{searchQuery ? '没有找到匹配的镜像' : '远程主机暂无任何镜像'}</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {filteredImages.map((image) => (
                <div
                  key={image.id}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      x: Math.min(e.clientX, window.innerWidth - 200),
                      y: Math.min(e.clientY, window.innerHeight - 200),
                      image,
                    });
                  }}
                  className="p-3 hover:bg-slate-800/40 transition-colors group"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-xs text-strong truncate" title={image.repository}>
                          {image.repository}
                        </span>
                        <span className="rounded bg-indigo-500/10 px-1.5 py-0.2 text-[10px] font-mono text-indigo-400 border border-indigo-500/20">
                          {image.tag}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-400">
                        <button
                          type="button"
                          onClick={() => copyToClipboard(image.id, image.id)}
                          title="复制镜像 ID"
                          className="font-mono text-[10px] text-slate-500 hover:text-indigo-400 transition-colors flex items-center gap-0.5"
                        >
                          <span>{image.shortId}</span>
                          {copiedId === image.id ? (
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-2.5 w-2.5 opacity-60" />
                          )}
                        </button>
                        <span>大小: {image.size}</span>
                        <span>{image.createdSince}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleImageRemove(image)}
                      title="删除镜像"
                      className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        )}
      </div>

      {/* Floating Context Menu */}
      {contextMenu && (
        <div
          style={{ top: contextMenu.y, left: contextMenu.x }}
          className="fixed z-50 w-52 rounded-lg border border-slate-700 bg-slate-900/95 py-1 text-xs text-slate-200 shadow-2xl backdrop-blur-md"
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.container && (
            <>
              <div className="px-3 py-1 font-semibold text-[11px] text-slate-400 border-b border-slate-800 truncate">
                {contextMenu.container.names || contextMenu.container.shortId}
              </div>
              {contextMenu.container.state === 'running' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (contextMenu.container) handleContainerAction(contextMenu.container, 'stop');
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left text-amber-300"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    <span>停止容器</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (contextMenu.container) handleContainerAction(contextMenu.container, 'restart');
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left text-sky-300"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    <span>重启容器</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (contextMenu.container) handleContainerAction(contextMenu.container, 'start');
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left text-emerald-300"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>启动容器</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.container) handleOpenLogs(contextMenu.container);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left"
              >
                <FileText className="h-3.5 w-3.5 text-slate-400" />
                <span>查看实时日志</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.container) {
                    onExecContainer?.(contextMenu.container.names || contextMenu.container.id);
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left text-indigo-300"
              >
                <TerminalSquare className="h-3.5 w-3.5" />
                <span>进入容器终端</span>
              </button>
              <div className="my-1 border-t border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.container) copyToClipboard(contextMenu.container.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left"
              >
                <Copy className="h-3.5 w-3.5 text-slate-400" />
                <span>复制容器 ID</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.container) {
                    copyToClipboard(`docker exec -it ${contextMenu.container.names || contextMenu.container.shortId} /bin/bash`);
                  }
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left"
              >
                <TerminalSquare className="h-3.5 w-3.5 text-slate-400" />
                <span>复制 exec 命令</span>
              </button>
              <div className="my-1 border-t border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.container) handleContainerAction(contextMenu.container, 'remove');
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-rose-500/20 text-rose-300 text-left"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>强制删除容器</span>
              </button>
            </>
          )}

          {contextMenu.image && (
            <>
              <div className="px-3 py-1 font-semibold text-[11px] text-slate-400 border-b border-slate-800 truncate">
                {contextMenu.image.repository}:{contextMenu.image.tag}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.image) copyToClipboard(`${contextMenu.image.repository}:${contextMenu.image.tag}`);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left"
              >
                <Copy className="h-3.5 w-3.5 text-slate-400" />
                <span>复制镜像全名</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.image) copyToClipboard(contextMenu.image.id);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-slate-800 text-left"
              >
                <Copy className="h-3.5 w-3.5 text-slate-400" />
                <span>复制镜像 ID</span>
              </button>
              <div className="my-1 border-t border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.image) handleImageRemove(contextMenu.image);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-rose-500/20 text-rose-300 text-left"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除镜像</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Logs Viewer Modal */}
      {selectedLogContainer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="flex h-[80vh] w-[90vw] max-w-4xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-4 py-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="h-5 w-5 text-indigo-400 shrink-0" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm text-strong">容器运行日志</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-mono text-slate-300">
                      {selectedLogContainer.names || selectedLogContainer.shortId}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 truncate">
                    镜像: {selectedLogContainer.image} · 状态: {selectedLogContainer.status}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedLogContainer(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-strong transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-slate-900/90 px-4 py-2 text-xs">
              <div className="flex items-center gap-2 flex-1 max-w-md">
                <div className="relative w-full">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={logsSearch}
                    onChange={(e) => setLogsSearch(e.target.value)}
                    placeholder="在日志中搜索关键词..."
                    className="w-full rounded border border-slate-700 bg-slate-950/70 py-1 pl-8 pr-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1.5 text-slate-400">
                  <span>行数:</span>
                  <select
                    value={logsTail}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setLogsTail(val);
                      if (selectedLogContainer) {
                        // reload with new tail
                        fetch(
                          `/api/terminal/sessions/${encodeURIComponent(sessionId)}/docker/containers/logs?id=${encodeURIComponent(
                            selectedLogContainer.id,
                          )}&tail=${val}`,
                        )
                          .then((r) => r.json())
                          .then((d) => setLogsText(d.logs || ''))
                          .catch(() => {});
                      }
                    }}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs text-slate-200 outline-none"
                  >
                    <option value={100}>100 行</option>
                    <option value={300}>300 行</option>
                    <option value={500}>500 行</option>
                    <option value={1000}>1000 行</option>
                    <option value={2000}>2000 行</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => handleOpenLogs(selectedLogContainer)}
                  disabled={logsLoading}
                  className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-300 hover:bg-slate-700 hover:text-strong transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${logsLoading ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    copyToClipboard(logsText);
                    setLogsCopied(true);
                    setTimeout(() => setLogsCopied(false), 2000);
                  }}
                  className="flex items-center gap-1 rounded bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500 transition-colors"
                >
                  {logsCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{logsCopied ? '已复制' : '复制日志'}</span>
                </button>
              </div>
            </div>

            {/* Logs Output Box */}
            <div className="flex-1 overflow-auto bg-slate-950 p-4 font-mono text-xs text-slate-200 whitespace-pre leading-relaxed select-text">
              {logsLoading ? (
                <div className="flex h-full items-center justify-center gap-2 text-slate-400">
                  <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
                  <span>正在获取容器日志...</span>
                </div>
              ) : (
                filteredLogs || '（暂无匹配的日志内容）'
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
