import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  Pencil,
  Plus,
  Search,
  Settings2,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  apiClient,
  createDefaultAPIRequest,
  methodBadgeColor,
  statusBadgeColor,
  type APICollection,
  type APIEnvironment,
  type APIFolder,
  type APIHistoryItem,
  type APIKeyValue,
  type APIRequestDef,
} from '../api/apiClient';
import { parseCurlCommand } from '../utils/curl';

interface ApiSidebarProps {
  collections: APICollection[];
  environments: APIEnvironment[];
  history: APIHistoryItem[];
  activeEnvId: string;
  activeRequestId?: string;
  onChangeActiveEnv: (envId: string) => void;
  onRefreshAll: () => Promise<void> | void;
  onOpenRequest: (req: APIRequestDef, location?: { collectionId?: string; folderId?: string }) => void;
  onNewRequest: () => void;
}

export const ApiSidebar: React.FC<ApiSidebarProps> = ({
  collections,
  environments,
  history,
  activeEnvId,
  activeRequestId,
  onChangeActiveEnv,
  onRefreshAll,
  onOpenRequest,
  onNewRequest,
}) => {
  const [section, setSection] = useState<'collections' | 'history'>('collections');
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showCurlModal, setShowCurlModal] = useState(false);
  const [curlInput, setCurlInput] = useState('');
  const [curlError, setCurlError] = useState('');
  const [showEnvModal, setShowEnvModal] = useState(false);
  const [importError, setImportError] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  };

  const isExpanded = (id: string) => expanded[id] ?? true;

  const q = filter.trim().toLowerCase();

  const filteredHistory = useMemo(() => {
    if (!q) return history;
    return history.filter(
      (h) => h.url.toLowerCase().includes(q) || h.method.toLowerCase().includes(q) || String(h.statusCode).includes(q),
    );
  }, [history, q]);

  const handleCreateCollection = async () => {
    const name = window.prompt('输入新集合名称', '新建集合');
    if (!name || !name.trim()) return;
    setBusy(true);
    try {
      await apiClient.saveCollection({
        id: '',
        name: name.trim(),
        folders: [],
        requests: [],
      });
      await onRefreshAll();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '创建集合失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameCollection = async (col: APICollection) => {
    const name = window.prompt('重命名集合', col.name);
    if (!name || !name.trim() || name.trim() === col.name) return;
    await apiClient.saveCollection({ ...col, name: name.trim() });
    await onRefreshAll();
  };

  const handleDeleteCollection = async (col: APICollection) => {
    if (!window.confirm(`确定删除集合「${col.name}」及其所有请求吗？`)) return;
    await apiClient.deleteCollection(col.id);
    await onRefreshAll();
  };

  const handleAddRequestToCollection = async (col: APICollection, folderId?: string) => {
    const newReq = createDefaultAPIRequest({ name: '新建请求', method: 'GET', url: '' });
    const updated = cloneCol(col);
    if (!folderId) {
      updated.requests = [...(updated.requests || []), newReq];
    } else {
      const target = findFolder(updated.folders || [], folderId);
      if (target) {
        target.requests = [...(target.requests || []), newReq];
      }
    }
    const res = await apiClient.saveCollection(updated);
    await onRefreshAll();
    setExpanded((prev) => ({ ...prev, [col.id]: true, ...(folderId ? { [folderId]: true } : {}) }));
    onOpenRequest(newReq, { collectionId: res.collection.id, folderId });
  };

  const handleAddFolder = async (col: APICollection, parentFolderId?: string) => {
    const name = window.prompt('输入文件夹名称', '新建文件夹');
    if (!name || !name.trim()) return;
    const updated = cloneCol(col);
    const newFolder: APIFolder = {
      id: `fld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim(),
      folders: [],
      requests: [],
    };
    if (!parentFolderId) {
      updated.folders = [...(updated.folders || []), newFolder];
    } else {
      const target = findFolder(updated.folders || [], parentFolderId);
      if (target) {
        target.folders = [...(target.folders || []), newFolder];
      }
    }
    await apiClient.saveCollection(updated);
    await onRefreshAll();
    setExpanded((prev) => ({ ...prev, [col.id]: true, [newFolder.id]: true }));
  };

  const handleRenameFolder = async (col: APICollection, folderId: string, currentName: string) => {
    const name = window.prompt('重命名文件夹', currentName);
    if (!name || !name.trim() || name.trim() === currentName) return;
    const updated = cloneCol(col);
    const target = findFolder(updated.folders || [], folderId);
    if (target) {
      target.name = name.trim();
      await apiClient.saveCollection(updated);
      await onRefreshAll();
    }
  };

  const handleDeleteFolder = async (col: APICollection, folderId: string, name: string) => {
    if (!window.confirm(`确定删除文件夹「${name}」吗？`)) return;
    const updated = cloneCol(col);
    updated.folders = removeFolderRecursive(updated.folders || [], folderId);
    await apiClient.saveCollection(updated);
    await onRefreshAll();
  };

  const handleDuplicateRequest = async (col: APICollection, req: APIRequestDef, folderId?: string) => {
    const dup: APIRequestDef = {
      ...JSON.parse(JSON.stringify(req)),
      id: `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${req.name} (副本)`,
    };
    const updated = cloneCol(col);
    if (!folderId) {
      updated.requests = [...(updated.requests || []), dup];
    } else {
      const target = findFolder(updated.folders || [], folderId);
      if (target) {
        target.requests = [...(target.requests || []), dup];
      }
    }
    await apiClient.saveCollection(updated);
    await onRefreshAll();
    onOpenRequest(dup, { collectionId: col.id, folderId });
  };

  const handleDeleteRequest = async (col: APICollection, reqId: string, reqName: string) => {
    if (!window.confirm(`确定删除请求「${reqName}」吗？`)) return;
    const updated = cloneCol(col);
    updated.requests = (updated.requests || []).filter((r) => r.id !== reqId);
    removeRequestFromFolders(updated.folders || [], reqId);
    await apiClient.saveCollection(updated);
    await onRefreshAll();
  };

  const handleImportPostmanFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError('');
    setBusy(true);
    try {
      const text = await file.text();
      await apiClient.importPostman(text);
      await onRefreshAll();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入 Postman JSON 失败');
    } finally {
      setBusy(false);
    }
  };

  const handleImportCurl = () => {
    setCurlError('');
    try {
      const req = parseCurlCommand(curlInput);
      setShowCurlModal(false);
      setCurlInput('');
      onOpenRequest(req);
    } catch (err) {
      setCurlError(err instanceof Error ? err.message : '解析 cURL 失败');
    }
  };

  const handleClearHistory = async () => {
    if (!window.confirm('确定清空所有接口调用历史记录吗？')) return;
    await apiClient.clearHistory();
    await onRefreshAll();
  };

  const renderRequestRow = (col: APICollection, req: APIRequestDef, depth: number, folderId?: string) => {
    if (q && !req.name.toLowerCase().includes(q) && !req.url.toLowerCase().includes(q) && !req.method.toLowerCase().includes(q)) {
      return null;
    }
    const active = activeRequestId === req.id;
    return (
      <div
        key={req.id}
        onClick={() => onOpenRequest(req, { collectionId: col.id, folderId })}
        style={{ paddingLeft: `${12 + depth * 12}px` }}
        className={`group flex items-center gap-1.5 pr-2 py-1.5 text-xs rounded-md cursor-pointer transition-colors ${
          active
            ? 'bg-indigo-500/15 text-strong font-medium'
            : 'text-slate-300 hover:bg-slate-800/70 hover:text-strong'
        }`}
      >
        <span className={`w-10 shrink-0 font-mono text-[10px] font-bold uppercase ${methodBadgeColor(req.method)}`}>
          {req.method.slice(0, 6)}
        </span>
        <span className="truncate flex-1" title={`${req.method} ${req.url}`}>
          {req.name || req.url || '未命名请求'}
        </span>
        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            title="复制请求"
            onClick={(e) => {
              e.stopPropagation();
              void handleDuplicateRequest(col, req, folderId);
            }}
            className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
          >
            <Copy className="w-3 h-3" />
          </button>
          <button
            type="button"
            title="删除请求"
            onClick={(e) => {
              e.stopPropagation();
              void handleDeleteRequest(col, req.id, req.name);
            }}
            className="p-0.5 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-700/70"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>
    );
  };

  const renderFolderNode = (col: APICollection, folder: APIFolder, depth: number) => {
    const open = q ? true : isExpanded(folder.id);
    const childReqs = (folder.requests || [])
      .map((r) => renderRequestRow(col, r, depth + 1, folder.id))
      .filter(Boolean);
    const childFolders = (folder.folders || [])
      .map((f) => renderFolderNode(col, f, depth + 1))
      .filter(Boolean);
    if (q && !folder.name.toLowerCase().includes(q) && childReqs.length === 0 && childFolders.length === 0) {
      return null;
    }
    return (
      <div key={folder.id}>
        <div
          onClick={() => toggleExpand(folder.id)}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className="group flex items-center gap-1.5 pr-2 py-1 text-xs text-slate-300 hover:bg-slate-800/60 hover:text-strong rounded-md cursor-pointer"
        >
          {open ? <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" /> : <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" />}
          {open ? <FolderOpen className="w-3.5 h-3.5 text-amber-400/90 shrink-0" /> : <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />}
          <span className="truncate flex-1">{folder.name}</span>
          <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              title="新建请求"
              onClick={(e) => {
                e.stopPropagation();
                void handleAddRequestToCollection(col, folder.id);
              }}
              className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
            >
              <Plus className="w-3 h-3" />
            </button>
            <button
              type="button"
              title="新建子文件夹"
              onClick={(e) => {
                e.stopPropagation();
                void handleAddFolder(col, folder.id);
              }}
              className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
            <button
              type="button"
              title="重命名"
              onClick={(e) => {
                e.stopPropagation();
                void handleRenameFolder(col, folder.id, folder.name);
              }}
              className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
            >
              <Pencil className="w-3 h-3" />
            </button>
            <button
              type="button"
              title="删除文件夹"
              onClick={(e) => {
                e.stopPropagation();
                void handleDeleteFolder(col, folder.id, folder.name);
              }}
              className="p-0.5 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-700/70"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>
        {open && (
          <div>
            {childFolders}
            {childReqs}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-slate-900 select-none">
      {/* Header */}
      <div className="px-3 pt-3 pb-2 border-b border-slate-800 space-y-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-xs font-semibold text-strong tracking-wide">接口测试</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onNewRequest}
              title="新建空白请求"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition-colors"
            >
              <Plus className="w-3 h-3" />
              新建
            </button>
            <button
              type="button"
              onClick={() => {
                setCurlError('');
                setShowCurlModal(true);
              }}
              title="导入 cURL 命令"
              className="p-1.5 rounded-md text-slate-400 hover:text-strong hover:bg-slate-800 border border-slate-800 transition-colors"
            >
              <Terminal className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
              title="导入 Postman Collection v2.1 JSON"
              className="p-1.5 rounded-md text-slate-400 hover:text-strong hover:bg-slate-800 border border-slate-800 transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportPostmanFile}
              className="hidden"
            />
          </div>
        </div>

        {/* Environment Switcher */}
        <div className="flex items-center gap-1.5">
          <select
            value={activeEnvId}
            onChange={(e) => onChangeActiveEnv(e.target.value)}
            className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-md px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
            title="当前环境变量集"
          >
            <option value="">无环境变量</option>
            {environments.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name} ({env.variables.filter((v) => v.enabled && v.key).length})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowEnvModal(true)}
            title="管理环境变量"
            className="p-1.5 rounded-md bg-slate-950 border border-slate-800 text-slate-400 hover:text-strong hover:border-slate-700 transition-colors"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Section Tabs */}
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-slate-950 border border-slate-800 text-[11px]">
          <button
            type="button"
            onClick={() => setSection('collections')}
            className={`flex items-center justify-center gap-1 py-1 rounded transition-colors ${
              section === 'collections'
                ? 'bg-slate-800 text-strong font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="w-3 h-3" />
            集合 ({collections.length})
          </button>
          <button
            type="button"
            onClick={() => setSection('history')}
            className={`flex items-center justify-center gap-1 py-1 rounded transition-colors ${
              section === 'history'
                ? 'bg-slate-800 text-strong font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Clock className="w-3 h-3" />
            历史 ({history.length})
          </button>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={section === 'collections' ? '搜索集合或接口...' : '搜索历史记录...'}
            className="w-full bg-slate-950 border border-slate-800 rounded-md pl-7 pr-6 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {importError && (
          <div className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded px-2 py-1 flex items-start justify-between gap-1">
            <span className="break-all">{importError}</span>
            <button type="button" onClick={() => setImportError('')} className="shrink-0 text-rose-400">
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {/* Body List */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
        {section === 'collections' ? (
          <>
            <div className="flex items-center justify-between px-1 pb-1">
              <span className="text-[11px] text-slate-500">所有集合</span>
              <button
                type="button"
                onClick={handleCreateCollection}
                className="inline-flex items-center gap-0.5 text-[11px] text-indigo-400 hover:text-indigo-300"
              >
                <Plus className="w-3 h-3" />
                新建集合
              </button>
            </div>
            {collections.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500 space-y-2">
                <p>暂无接口集合</p>
                <p className="text-[11px]">可新建集合、导入 Postman v2.1 JSON 或粘贴 cURL 开始测试</p>
              </div>
            ) : (
              collections.map((col) => {
                const open = q ? true : isExpanded(col.id);
                const folders = (col.folders || []).map((f) => renderFolderNode(col, f, 1)).filter(Boolean);
                const reqs = (col.requests || []).map((r) => renderRequestRow(col, r, 1)).filter(Boolean);
                if (q && !col.name.toLowerCase().includes(q) && folders.length === 0 && reqs.length === 0) {
                  return null;
                }
                return (
                  <div key={col.id} className="space-y-0.5">
                    <div
                      onClick={() => toggleExpand(col.id)}
                      className="group flex items-center gap-1.5 px-1.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800/70 hover:text-strong rounded-md cursor-pointer"
                    >
                      {open ? <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />}
                      <span className="truncate flex-1">{col.name}</span>
                      <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          title="添加请求"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleAddRequestToCollection(col);
                          }}
                          className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          title="添加文件夹"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleAddFolder(col);
                          }}
                          className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
                        >
                          <FolderPlus className="w-3 h-3" />
                        </button>
                        <a
                          href={apiClient.exportPostmanUrl(col.id)}
                          download={`${col.name}.postman_collection.json`}
                          title="导出为 Postman v2.1 JSON"
                          onClick={(e) => e.stopPropagation()}
                          className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
                        >
                          <Download className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          title="重命名集合"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRenameCollection(col);
                          }}
                          className="p-0.5 rounded text-slate-400 hover:text-strong hover:bg-slate-700/70"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          title="删除集合"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteCollection(col);
                          }}
                          className="p-0.5 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-700/70"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    {open && (
                      <div className="space-y-0.5">
                        {folders}
                        {reqs}
                        {folders.length === 0 && reqs.length === 0 && (
                          <div className="pl-7 py-1 text-[11px] text-slate-500">空集合</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between px-1 pb-1">
              <span className="text-[11px] text-slate-500">最近 100 次调用</span>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearHistory}
                  className="text-[11px] text-slate-400 hover:text-rose-400"
                >
                  清空历史
                </button>
              )}
            </div>
            {filteredHistory.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500">暂无调用记录</div>
            ) : (
              filteredHistory.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    onOpenRequest({
                      ...item.request,
                      id: `req_his_${Date.now().toString(36)}`,
                      name: item.request.name || item.url,
                    })
                  }
                  className="w-full text-left px-2 py-1.5 rounded-md hover:bg-slate-800/70 transition-colors space-y-0.5"
                >
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className={`font-mono text-[10px] font-bold w-10 shrink-0 ${methodBadgeColor(item.method)}`}>
                      {item.method.slice(0, 6)}
                    </span>
                    <span className="truncate flex-1 text-slate-200" title={item.url}>
                      {item.url}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 pl-11 text-[10px] text-slate-500">
                    {item.statusCode > 0 ? (
                      <span className={`px-1 rounded border ${statusBadgeColor(item.statusCode)}`}>
                        {item.statusCode}
                      </span>
                    ) : (
                      <span className="text-rose-400">ERR</span>
                    )}
                    <span>{item.durationMs} ms</span>
                    <span className="ml-auto">{formatShortTime(item.timestamp)}</span>
                  </div>
                </button>
              ))
            )}
          </>
        )}
      </div>

      {/* cURL Import Modal */}
      {showCurlModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
              <div className="flex items-center gap-2 text-sm font-semibold text-strong">
                <Terminal className="w-4 h-4 text-indigo-400" />
                导入 cURL 命令
              </div>
              <button
                type="button"
                onClick={() => setShowCurlModal(false)}
                className="text-slate-400 hover:text-strong"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <textarea
                rows={7}
                value={curlInput}
                onChange={(e) => setCurlInput(e.target.value)}
                placeholder={`粘贴 cURL 命令，例如：\ncurl -X POST 'https://api.example.com/v1/users' \\\n  -H 'Authorization: Bearer token' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"name":"Alice"}'`}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-3 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
              {curlError && <p className="text-xs text-rose-400">{curlError}</p>}
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-800 bg-slate-950/60">
              <button
                type="button"
                onClick={() => setShowCurlModal(false)}
                className="px-3 py-1.5 rounded-md text-xs text-slate-300 hover:bg-slate-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleImportCurl}
                className="px-3 py-1.5 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                解析并打开
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Environment Manager Modal */}
      {showEnvModal && (
        <EnvironmentManagerModal
          environments={environments}
          activeEnvId={activeEnvId}
          onClose={() => setShowEnvModal(false)}
          onSaved={async (selectedId) => {
            await onRefreshAll();
            if (selectedId !== undefined) onChangeActiveEnv(selectedId);
          }}
        />
      )}
    </div>
  );
};

interface EnvironmentManagerModalProps {
  environments: APIEnvironment[];
  activeEnvId: string;
  onClose: () => void;
  onSaved: (selectedId?: string) => Promise<void> | void;
}

const EnvironmentManagerModal: React.FC<EnvironmentManagerModalProps> = ({
  environments,
  activeEnvId,
  onClose,
  onSaved,
}) => {
  const [selectedId, setSelectedId] = useState<string>(activeEnvId || environments[0]?.id || '');
  const current = environments.find((e) => e.id === selectedId);
  const [name, setName] = useState(current?.name || '');
  const [vars, setVars] = useState<APIKeyValue[]>(
    current ? JSON.parse(JSON.stringify(current.variables || [])) : [],
  );
  const [masked, setMasked] = useState<Record<number, boolean>>({});
  const [saving, setSaving] = useState(false);

  const selectEnv = (env: APIEnvironment) => {
    setSelectedId(env.id);
    setName(env.name);
    setVars(JSON.parse(JSON.stringify(env.variables || [])));
    setMasked({});
  };

  const handleCreate = async () => {
    setSaving(true);
    try {
      const res = await apiClient.saveEnvironment({
        id: '',
        name: `环境 ${environments.length + 1}`,
        variables: [{ key: 'baseUrl', value: 'http://127.0.0.1:8080', enabled: true }],
      });
      await onSaved(res.environment.id);
      selectEnv(res.environment);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!selectedId) return;
    setSaving(true);
    try {
      await apiClient.saveEnvironment({
        id: selectedId,
        name: name.trim() || '未命名环境',
        variables: vars.filter((v) => v.key.trim() || v.value.trim()),
      });
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('确定删除该环境变量集吗？')) return;
    setSaving(true);
    try {
      await apiClient.deleteEnvironment(id);
      const next = environments.find((e) => e.id !== id);
      await onSaved(activeEnvId === id ? next?.id || '' : undefined);
      if (next) {
        selectEnv(next);
      } else {
        setSelectedId('');
        setName('');
        setVars([]);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="w-full max-w-3xl h-[520px] bg-slate-900 border border-slate-700 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <div className="text-sm font-semibold text-strong">环境变量管理（请求中用 {'{{变量名}}'} 引用）</div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-strong">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 flex min-h-0">
          {/* Left Environment List */}
          <div className="w-48 border-r border-slate-800 p-2 flex flex-col gap-1 overflow-y-auto bg-slate-950/50">
            <button
              type="button"
              onClick={handleCreate}
              disabled={saving}
              className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white mb-1"
            >
              <Plus className="w-3.5 h-3.5" />
              新建环境
            </button>
            {environments.map((env) => (
              <div
                key={env.id}
                onClick={() => selectEnv(env)}
                className={`group flex items-center justify-between px-2 py-1.5 rounded-md text-xs cursor-pointer ${
                  env.id === selectedId
                    ? 'bg-indigo-500/15 text-strong font-medium'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <span className="truncate">{env.name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDelete(env.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-rose-400 p-0.5"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>

          {/* Right Variable Editor */}
          <div className="flex-1 flex flex-col min-w-0 p-4 gap-3 overflow-y-auto">
            {!selectedId ? (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                点击左侧「新建环境」创建环境变量集
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-slate-400 shrink-0">环境名称</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-xs text-strong focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="border border-slate-800 rounded-lg overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="w-8 py-1.5 px-2"></th>
                        <th className="text-left py-1.5 px-2 font-medium">变量名</th>
                        <th className="text-left py-1.5 px-2 font-medium">变量值（加密存储）</th>
                        <th className="w-16 py-1.5 px-2"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {vars.map((v, idx) => (
                        <tr key={idx}>
                          <td className="px-2 py-1 text-center">
                            <input
                              type="checkbox"
                              checked={v.enabled}
                              onChange={(e) => {
                                const next = [...vars];
                                next[idx] = { ...next[idx], enabled: e.target.checked };
                                setVars(next);
                              }}
                              className="accent-indigo-500"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type="text"
                              value={v.key}
                              placeholder="如 baseUrl / token"
                              onChange={(e) => {
                                const next = [...vars];
                                next[idx] = { ...next[idx], key: e.target.value };
                                setVars(next);
                              }}
                              className="w-full bg-transparent text-slate-200 font-mono focus:outline-none"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type={masked[idx] ? 'password' : 'text'}
                              value={v.value}
                              placeholder="变量值"
                              onChange={(e) => {
                                const next = [...vars];
                                next[idx] = { ...next[idx], value: e.target.value };
                                setVars(next);
                              }}
                              className="w-full bg-transparent text-slate-200 font-mono focus:outline-none"
                            />
                          </td>
                          <td className="px-2 py-1 text-right space-x-1 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setMasked((m) => ({ ...m, [idx]: !m[idx] }))}
                              title={masked[idx] ? '显示明文' : '隐藏敏感值'}
                              className="text-slate-400 hover:text-strong p-0.5"
                            >
                              {masked[idx] ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => setVars(vars.filter((_, i) => i !== idx))}
                              className="text-slate-400 hover:text-rose-400 p-0.5"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <button
                  type="button"
                  onClick={() => setVars([...vars, { key: '', value: '', enabled: true }])}
                  className="self-start inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加变量
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-800 bg-slate-950/60">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md text-xs text-slate-300 hover:bg-slate-800"
          >
            关闭
          </button>
          {selectedId && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-1.5 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
            >
              {saving ? '保存中...' : '保存环境变量'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// --- Helpers ---

function cloneCol(col: APICollection): APICollection {
  return JSON.parse(JSON.stringify(col));
}

function findFolder(folders: APIFolder[], id: string): APIFolder | null {
  for (const f of folders) {
    if (f.id === id) return f;
    if (f.folders?.length) {
      const hit = findFolder(f.folders, id);
      if (hit) return hit;
    }
  }
  return null;
}

function removeFolderRecursive(folders: APIFolder[], id: string): APIFolder[] {
  return folders
    .filter((f) => f.id !== id)
    .map((f) => ({
      ...f,
      folders: f.folders ? removeFolderRecursive(f.folders, id) : [],
    }));
}

function removeRequestFromFolders(folders: APIFolder[], reqId: string) {
  for (const f of folders) {
    if (f.requests) {
      f.requests = f.requests.filter((r) => r.id !== reqId);
    }
    if (f.folders) {
      removeRequestFromFolders(f.folders, reqId);
    }
  }
}

function formatShortTime(ts: string): string {
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}
