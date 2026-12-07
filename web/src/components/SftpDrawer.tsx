import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  ArrowUp,
  Copy,
  Download,
  File,
  Folder,
  FolderPlus,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { transferManager } from '../transferManager';

export interface SFTPItem {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mode: string;
  modTime: string;
}

interface Props {
  sessionId: string;
  connectionLabel?: string;
  visible: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
}

interface SftpContextMenu {
  x: number;
  y: number;
  item?: SFTPItem;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return dateStr;
  }
}

export function SftpDrawer({ sessionId, connectionLabel, visible, width, onWidthChange, onClose }: Props) {
  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [items, setItems] = useState<SFTPItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [resizing, setResizing] = useState(false);
  const [contextMenu, setContextMenu] = useState<SftpContextMenu | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  const loadDirectory = async (targetPath?: string) => {
    if (!sessionId) return;
    setLoading(true);
    setError('');
    try {
      const url = targetPath
        ? `/api/terminal/sessions/${encodeURIComponent(sessionId)}/sftp/list?path=${encodeURIComponent(targetPath)}`
        : `/api/terminal/sessions/${encodeURIComponent(sessionId)}/sftp/list`;
      const res = await fetch(url);
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || `读取目录失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as { currentPath: string; parentPath: string; files: SFTPItem[] };
      setCurrentPath(data.currentPath);
      setParentPath(data.parentPath);
      setPathInput(data.currentPath);
      setItems(data.files || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载文件列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (visible && sessionId) {
      void loadDirectory();
    }
  }, [visible, sessionId]);

  const handleNavigate = (event: FormEvent) => {
    event.preventDefault();
    if (pathInput.trim()) {
      void loadDirectory(pathInput.trim());
    }
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    if (!files.length || !sessionId) return;
    setUploading(true);
    setUploadStatus(`已添加 ${files.length} 个文件至上传队列，可在右上角查看进度…`);
    setTimeout(() => {
      setUploading(false);
      setUploadStatus('');
    }, 4000);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      transferManager.startUpload({
        file,
        uploadPath: currentPath,
        sessionId,
        connectionName: connectionLabel || 'SSH 远程主机',
        onFinished: () => {
          void loadDirectory(currentPath);
        },
      });
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
  };

  const handleDownload = async (item: SFTPItem) => {
    if (!sessionId) return;
    const downloadName = item.isDir ? `${item.name}.tar.gz` : item.name;
    setUploadStatus(`已开始下载 ${downloadName}，可在右上角查看进度…`);
    setTimeout(() => setUploadStatus(''), 4000);
    transferManager.startDownload({
      itemPath: item.path,
      itemName: item.name,
      isDir: item.isDir,
      totalBytes: item.size,
      sessionId,
      connectionName: connectionLabel || 'SSH 远程主机',
    });
  };

  const handleCreateFolder = async (e: FormEvent) => {
    e.preventDefault();
    const folderName = newFolderName.trim();
    if (!folderName || !sessionId) return;
    try {
      const sep = currentPath.endsWith('/') ? '' : '/';
      const target = `${currentPath}${sep}${folderName}`;
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/sftp/mkdir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: target }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || '创建文件夹失败');
      }
      setCreatingFolder(false);
      setNewFolderName('');
      void loadDirectory(currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建文件夹失败');
    }
  };

  const handleDelete = async (item: SFTPItem) => {
    if (!sessionId) return;
    const typeLabel = item.isDir ? '文件夹' : '文件';
    if (!window.confirm(`确定要删除远程${typeLabel}「${item.name}」吗？`)) return;
    try {
      const res = await fetch(`/api/terminal/sessions/${encodeURIComponent(sessionId)}/sftp/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: item.path }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || '删除失败');
      }
      void loadDirectory(currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (e.dataTransfer?.files?.length) {
      void handleUploadFiles(e.dataTransfer.files);
    }
  };

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    setResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvt: MouseEvent) => {
      const newWidth = Math.max(260, Math.min(720, startWidth - (moveEvt.clientX - startX)));
      onWidthChange(newWidth);
    };

    const onMouseUp = () => {
      setResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  if (!visible) return null;

  return (
    <aside
      style={{ width }}
      className="relative flex h-full flex-col border-l border-interaction/[0.08] bg-surface-panel text-xs text-slate-300 select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onContextMenu={(e) => {
        // Right click on drawer background / empty space
        e.preventDefault();
        setContextMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {/* Left Resizer Drag Handle */}
      <div
        onMouseDown={handleResizeStart}
        title="拖动调整文件栏宽度"
        className={`absolute -left-1.5 top-0 z-30 h-full w-3 cursor-col-resize transition-colors ${
          resizing ? 'bg-indigo-500/60' : 'hover:bg-indigo-500/40'
        }`}
      />

      {/* Hidden File and Folder Upload Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void handleUploadFiles(e.target.files);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '', directory: '' } as any)}
        onChange={(e) => {
          if (e.target.files) void handleUploadFiles(e.target.files);
        }}
      />

      {/* Drawer Header */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-interaction/[0.08] px-3">
        <div className="flex items-center gap-1.5 font-medium text-slate-200">
          <Folder className="h-4 w-4 text-amber-400" />
          <span>远程文件传输 (SFTP)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void loadDirectory(currentPath)}
            disabled={loading}
            title="刷新文件列表"
            className="rounded p-1 text-slate-400 hover:bg-interaction/10 hover:text-strong disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-indigo-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setCreatingFolder(true)}
            title="新建文件夹"
            className="rounded p-1 text-slate-400 hover:bg-interaction/10 hover:text-strong"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="上传文件"
            disabled={uploading}
            className="rounded p-1 text-slate-400 hover:bg-interaction/10 hover:text-strong disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-indigo-400" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭文件传输栏"
            className="rounded p-1 text-slate-400 hover:bg-interaction/10 hover:text-strong"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Path Toolbar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-interaction/[0.06] bg-surface-toolbar/50 px-2 py-1.5">
        <button
          type="button"
          onClick={() => void loadDirectory(parentPath)}
          disabled={!parentPath || parentPath === currentPath || loading}
          title="返回上一级目录"
          className="rounded p-1 text-slate-400 hover:bg-interaction/10 hover:text-strong disabled:opacity-40"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <form onSubmit={handleNavigate} className="flex-1">
          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="/path/to/directory"
            className="w-full rounded border border-interaction/[0.1] bg-surface-base px-2 py-0.5 font-mono text-[11px] text-slate-200 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </form>
      </div>

      {/* New Folder Inline Form */}
      {creatingFolder && (
        <form
          onSubmit={handleCreateFolder}
          className="flex shrink-0 items-center gap-1 border-b border-interaction/[0.08] bg-surface-toolbar/90 px-3 py-1.5"
        >
          <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
          <input
            type="text"
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="新文件夹名称..."
            className="flex-1 rounded border border-interaction/[0.1] bg-surface-base px-2 py-0.5 font-mono text-[11px] text-slate-200 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-indigo-500"
          >
            创建
          </button>
          <button
            type="button"
            onClick={() => {
              setCreatingFolder(false);
              setNewFolderName('');
            }}
            className="rounded p-0.5 text-slate-400 hover:text-strong"
          >
            <X className="h-3 w-3" />
          </button>
        </form>
      )}

      {/* Notifications */}
      {error && (
        <div className="flex shrink-0 items-center justify-between border-b border-red-900/50 bg-red-950/30 px-3 py-1.5 text-[11px] text-red-300">
          <span className="truncate">{error}</span>
          <button type="button" onClick={() => setError('')} className="ml-1 text-red-400 hover:text-strong">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      {uploadStatus && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-indigo-500/30 bg-indigo-950/40 px-3 py-1.5 text-[11px] text-indigo-300">
          {uploading && <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />}
          <span className="truncate">{uploadStatus}</span>
        </div>
      )}

      {/* Drag Over Overlay */}
      {isDragOver && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-indigo-950/80 p-4 text-center backdrop-blur-sm">
          <Upload className="mb-2 h-8 w-8 text-indigo-300 animate-bounce" />
          <p className="font-medium text-strong">释放鼠标以上传文件</p>
          <p className="mt-1 text-[11px] text-indigo-300">将上传至当前目录：{currentPath}</p>
        </div>
      )}

      {/* File List */}
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {loading && items.length === 0 ? (
          <div className="flex h-32 items-center justify-center text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-400" />
            <span>加载中…</span>
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-32 flex-col items-center justify-center text-slate-400">
            <Folder className="mb-1 h-6 w-6 opacity-40" />
            <span>当前目录为空（可右键上传文件或新建目录）</span>
          </div>
        ) : (
          <table className="w-full border-collapse text-left font-mono text-[11px]">
            <thead className="sticky top-0 z-10 border-b border-interaction/[0.08] bg-surface-panel/95 backdrop-blur">
              <tr className="text-slate-400">
                <th className="py-1.5 pl-3 pr-2 font-normal">名称</th>
                <th className="w-16 py-1.5 px-2 text-right font-normal">大小</th>
                <th className="w-14 py-1.5 pl-1 pr-3 text-right font-normal">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-interaction/[0.04]">
              {items.map((item) => (
                <tr
                  key={item.path}
                  onDoubleClick={() => {
                    if (item.isDir) void loadDirectory(item.path);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMenu({ x: e.clientX, y: e.clientY, item });
                  }}
                  className="group hover:bg-interaction/[0.08]"
                >
                  <td
                    className="max-w-[140px] truncate py-1.5 pl-3 pr-2"
                    title={`${item.name} (${formatDate(item.modTime)}) - 右键更多操作`}
                  >
                    <div className="flex items-center gap-1.5">
                      {item.isDir ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <File className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                      <span
                        className={`truncate cursor-pointer ${
                          item.isDir
                            ? 'font-medium text-slate-100 hover:text-indigo-300'
                            : 'text-slate-300'
                        }`}
                      >
                        {item.name}
                      </span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap py-1.5 px-2 text-right text-slate-400">
                    {item.isDir ? '-' : formatBytes(item.size)}
                  </td>
                  <td className="whitespace-nowrap py-1.5 pl-1 pr-3 text-right">
                    <div className="flex items-center justify-end gap-1 opacity-80 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => void handleDownload(item)}
                        title={item.isDir ? '打包下载文件夹 (.tar.gz)' : '下载文件'}
                        className="rounded p-1 text-slate-400 hover:bg-interaction/10 hover:text-indigo-300"
                      >
                        <Download className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        title="删除"
                        className="rounded p-1 text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* SFTP Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 min-w-[150px] rounded-lg border border-interaction/[0.12] bg-surface-menu/95 p-1 text-[12px] shadow-2xl backdrop-blur-2xl"
          style={{
            left: Math.min(window.innerWidth - 170, contextMenu.x),
            top: Math.min(window.innerHeight - 220, contextMenu.y),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.item ? (
            <>
              <div className="border-b border-interaction/[0.08] px-2.5 py-1 font-mono text-[11px] text-content-muted truncate max-w-[220px]">
                {contextMenu.item.name}
              </div>
              {contextMenu.item.isDir ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const p = contextMenu.item!.path;
                      setContextMenu(null);
                      void loadDirectory(p);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
                  >
                    <Folder className="h-3.5 w-3.5 text-amber-400" />
                    进入文件夹
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const it = contextMenu.item!;
                      setContextMenu(null);
                      void handleDownload(it);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
                  >
                    <Download className="h-3.5 w-3.5 text-indigo-400" />
                    下载文件夹 (.tar.gz)
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const it = contextMenu.item!;
                    setContextMenu(null);
                    void handleDownload(it);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
                >
                  <Download className="h-3.5 w-3.5 text-indigo-400" />
                  下载文件
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.item!.path);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制完整路径
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.item!.name);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制名称
              </button>
              <div className="my-1 border-t border-interaction/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  const it = contextMenu.item!;
                  setContextMenu(null);
                  void handleDelete(it);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-rose-400 hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除{contextMenu.item.isDir ? '文件夹' : '文件'}
              </button>
            </>
          ) : (
            <>
              <div className="border-b border-interaction/[0.08] px-2.5 py-1 font-mono text-[11px] text-content-muted truncate max-w-[220px]">
                当前目录操作
              </div>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  setCreatingFolder(true);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
                新建文件夹...
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  fileInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Upload className="h-3.5 w-3.5 text-indigo-400" />
                上传文件...
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  folderInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Folder className="h-3.5 w-3.5 text-amber-400" />
                上传文件夹...
              </button>
              <div className="my-1 border-t border-interaction/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  void loadDirectory(currentPath);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <RefreshCw className="h-3.5 w-3.5 text-content-muted" />
                刷新列表
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(currentPath);
                  setContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-on-accent"
              >
                <Copy className="h-3.5 w-3.5 text-content-muted" />
                复制当前路径
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
