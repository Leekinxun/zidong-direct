import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Edit3,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { MongoCollectionInfo } from '../types/db';

interface WorkspaceProps {
  connectionId: string;
  database: string;
  collection: string;
  onCollectionChanged?: () => void;
  onCollectionDropped?: () => void;
}

export const MongoWorkspace: React.FC<WorkspaceProps> = ({
  connectionId,
  database,
  collection,
  onCollectionChanged,
  onCollectionDropped,
}) => {
  const [subTab, setSubTab] = useState<'find' | 'aggregate' | 'indexes'>('find');
  const [info, setInfo] = useState<MongoCollectionInfo | null>(null);
  const [infoLoading, setInfoLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Find state
  const [filterText, setFilterText] = useState('{}');
  const [sortText, setSortText] = useState('');
  const [projText, setProjText] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [docs, setDocs] = useState<Array<Record<string, unknown>>>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [selectedDocIndices, setSelectedDocIndices] = useState<Set<number>>(() => new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);

  // Aggregate state
  const [pipelineText, setPipelineText] = useState('[\n  { "$match": {} },\n  { "$limit": 20 }\n]');
  const [aggDocs, setAggDocs] = useState<Array<Record<string, unknown>>>([]);
  const [aggDuration, setAggDuration] = useState<number | null>(null);
  const [aggLoading, setAggLoading] = useState(false);

  // Insert / Edit Modal
  const [docModal, setDocModal] = useState<{ mode: 'insert' | 'edit'; idFilter?: string } | null>(null);
  const [docJson, setDocJson] = useState('{\n  \n}');
  const [docBusy, setDocBusy] = useState(false);
  const [docError, setDocError] = useState('');

  const loadInfo = useCallback(async () => {
    setInfoLoading(true);
    try {
      const res = await api.mongoCollectionInfo(connectionId, database, collection);
      setInfo(res.collection);
    } catch {
      // non-fatal
    } finally {
      setInfoLoading(false);
    }
  }, [connectionId, database, collection]);

  const runFind = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError('');
      try {
        const res = await api.mongoFindDocuments(connectionId, {
          database,
          collectionName: collection,
          filter: filterText.trim() || '{}',
          sort: sortText.trim() || undefined,
          projection: projText.trim() || undefined,
          page: targetPage,
          pageSize,
        });
        setDocs(res.documents || []);
        setSelectedDocIndices(new Set());
        setTotalCount(res.totalCount);
        setDurationMs(res.durationMs);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '查询 MongoDB 文档失败');
        setDocs([]);
      } finally {
        setLoading(false);
      }
    },
    [connectionId, database, collection, filterText, sortText, projText, page, pageSize],
  );

  useEffect(() => {
    void loadInfo();
    void runFind(1);
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, database, collection]);

  const handleRunAggregate = async () => {
    setAggLoading(true);
    setError('');
    try {
      const res = await api.mongoAggregate(connectionId, {
        database,
        collectionName: collection,
        pipeline: pipelineText,
      });
      setAggDocs(res.documents || []);
      setAggDuration(res.durationMs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '聚合管道执行失败');
      setAggDocs([]);
    } finally {
      setAggLoading(false);
    }
  };

  const handleDeleteDoc = async (doc: Record<string, unknown>) => {
    if (!('_id' in doc)) {
      setError('该文档缺少 _id 字段，无法按主键删除');
      return;
    }
    const idFilter = JSON.stringify({ _id: doc._id });
    if (!window.confirm(`确定删除该文档吗？\n${idFilter}`)) return;
    setError('');
    try {
      await api.mongoDeleteDocuments(connectionId, {
        database,
        collectionName: collection,
        filter: idFilter,
      });
      setNotice('已删除 1 条文档');
      void loadInfo();
      void runFind(page);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除文档失败');
    }
  };

  const handleBatchDeleteDocs = async () => {
    const ids = Array.from(selectedDocIndices)
      .map((i) => docs[i])
      .filter((d): d is Record<string, unknown> => Boolean(d && '_id' in d))
      .map((d) => d._id);
    if (ids.length === 0) return;
    if (!window.confirm(`确定要批量删除选中的 ${ids.length} 条文档吗？此操作不可撤销。`)) return;
    setBatchDeleting(true);
    setError('');
    try {
      const res = await api.mongoDeleteDocuments(connectionId, {
        database,
        collectionName: collection,
        filter: JSON.stringify({ _id: { $in: ids } }),
      });
      setSelectedDocIndices(new Set());
      setNotice(`已批量删除 ${res.deletedCount} 条文档`);
      void loadInfo();
      void runFind(page);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '批量删除文档失败');
    } finally {
      setBatchDeleting(false);
    }
  };

  const handleSubmitDoc = async () => {
    if (!docModal) return;
    setDocError('');
    setDocBusy(true);
    try {
      if (docModal.mode === 'insert') {
        const res = await api.mongoInsertDocuments(connectionId, {
          database,
          collectionName: collection,
          documents: docJson,
        });
        setNotice(`已插入 ${res.insertedCount} 条文档`);
      } else if (docModal.idFilter) {
        await api.mongoReplaceDocument(connectionId, {
          database,
          collectionName: collection,
          filter: docModal.idFilter,
          replacement: docJson,
        });
        setNotice('已更新文档');
      }
      setDocModal(null);
      void loadInfo();
      void runFind(page);
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : '保存文档失败');
    } finally {
      setDocBusy(false);
    }
  };

  const handleDropCollection = async () => {
    if (!window.confirm(`确定要永久删除 MongoDB 集合「${collection}」吗？此操作不可恢复！`)) return;
    try {
      await api.mongoDropCollection(connectionId, database, collection);
      onCollectionChanged?.();
      onCollectionDropped?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除集合失败');
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="flex h-full flex-col bg-surface-base text-content select-text">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <Layers className="h-4 w-4" />
          </div>
          <span className="font-mono text-sm font-semibold text-strong">{collection}</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-300">
            {database}
          </span>
          {info && (
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10.5px] text-emerald-400">
              {info.documentCount.toLocaleString()} 条文档
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setDocError('');
              setDocJson('{\n  "name": "example"\n}');
              setDocModal({ mode: 'insert' });
            }}
            className="apple-btn-primary px-2.5 py-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>插入文档</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void loadInfo();
              void runFind(page);
            }}
            className="apple-btn-secondary px-2.5 py-1 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${infoLoading || loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button type="button" onClick={() => void handleDropCollection()} className="apple-btn-danger px-2.5 py-1 text-xs">
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除集合</span>
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center justify-between border-b border-interaction/[0.08] bg-surface-panel/60 px-4">
        <div className="flex items-center gap-1">
          {[
            { id: 'find', label: '文档浏览 & Filter', icon: Code2 },
            { id: 'aggregate', label: '聚合管道 (Aggregate)', icon: Sparkles },
            { id: 'indexes', label: '索引与字段', icon: Database },
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id as 'find' | 'aggregate' | 'indexes')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-emerald-500 text-strong'
                    : 'border-transparent text-content-muted hover:text-strong'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-emerald-400' : ''}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        {notice && (
          <div className="flex items-center gap-1.5 text-xs text-emerald-400">
            <Check className="h-3.5 w-3.5" />
            <span>{notice}</span>
          </div>
        )}
      </div>

      {error && (
        <div className="mx-4 mt-2.5 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* SUB-TAB 1: FIND */}
      {subTab === 'find' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="grid grid-cols-1 gap-2 border-b border-interaction/[0.08] bg-surface-panel/40 px-4 py-2.5 text-xs sm:grid-cols-12">
            <div className="flex items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 sm:col-span-5">
              <span className="shrink-0 font-mono text-[11px] font-semibold text-emerald-400">filter:</span>
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPage(1);
                    void runFind(1);
                  }
                }}
                placeholder='例如：{"status": "active"}'
                className="w-full bg-transparent font-mono text-xs text-strong outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 sm:col-span-3">
              <span className="shrink-0 font-mono text-[11px] text-content-muted">sort:</span>
              <input
                type="text"
                value={sortText}
                onChange={(e) => setSortText(e.target.value)}
                placeholder='{"_id": -1}'
                className="w-full bg-transparent font-mono text-xs text-strong outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 sm:col-span-2">
              <span className="shrink-0 font-mono text-[11px] text-content-muted">proj:</span>
              <input
                type="text"
                value={projText}
                onChange={(e) => setProjText(e.target.value)}
                placeholder='{"name": 1}'
                className="w-full bg-transparent font-mono text-xs text-strong outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5 sm:col-span-2">
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1.5 text-xs text-strong outline-none"
              >
                {[20, 50, 100].map((n) => (
                  <option key={n} value={n}>
                    {n}/页
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  setPage(1);
                  void runFind(1);
                }}
                className="apple-btn-primary flex-1 py-1.5 text-xs"
              >
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                <span>查询</span>
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-2.5">
            {docs.length > 0 && (
              <div className="flex items-center justify-between rounded-lg border border-interaction/[0.08] bg-surface-panel/60 px-3 py-1.5 text-xs">
                <label className="inline-flex cursor-pointer items-center gap-2 text-content-muted hover:text-strong">
                  <input
                    type="checkbox"
                    checked={
                      docs.some((d) => '_id' in d) &&
                      docs.every((d, i) => !('_id' in d) || selectedDocIndices.has(i))
                    }
                    onChange={(e) => {
                      if (e.target.checked) {
                        const all = new Set<number>();
                        docs.forEach((d, i) => {
                          if ('_id' in d) all.add(i);
                        });
                        setSelectedDocIndices(all);
                      } else {
                        setSelectedDocIndices(new Set());
                      }
                    }}
                    className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
                  />
                  <span>全选当前页 ({docs.length})</span>
                </label>
                {selectedDocIndices.size > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={batchDeleting}
                      onClick={() => void handleBatchDeleteDocs()}
                      className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {batchDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                      删除选中 ({selectedDocIndices.size})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedDocIndices(new Set())}
                      className="text-content-muted hover:text-strong"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            )}
            {loading && docs.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-20 text-xs text-content-muted">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                <span>正在查询 MongoDB 文档...</span>
              </div>
            ) : docs.length === 0 ? (
              <div className="py-20 text-center text-xs text-content-muted">暂无匹配文档</div>
            ) : (
              docs.map((doc, idx) => {
                const formatted = JSON.stringify(doc, null, 2);
                return (
                  <div
                    key={idx}
                    className="overflow-hidden rounded-lg border border-interaction/[0.1] bg-surface-panel/70"
                  >
                    <div className="flex items-center justify-between border-b border-interaction/[0.08] bg-slate-800/50 px-3 py-1.5 text-[11px]">
                      <div className="flex items-center gap-2 font-mono text-content-muted">
                        {'_id' in doc && (
                          <input
                            type="checkbox"
                            checked={selectedDocIndices.has(idx)}
                            onChange={() => {
                              setSelectedDocIndices((prev) => {
                                const next = new Set(prev);
                                if (next.has(idx)) next.delete(idx);
                                else next.add(idx);
                                return next;
                              });
                            }}
                            aria-label={`选择文档 #${(page - 1) * pageSize + idx + 1}`}
                            className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
                          />
                        )}
                        <span>
                          #{(page - 1) * pageSize + idx + 1} · _id:{' '}
                          <strong className="text-strong">{JSON.stringify(doc._id)}</strong>
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(formatted);
                            setCopiedIdx(idx);
                            setTimeout(() => setCopiedIdx(null), 1200);
                          }}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                        >
                          {copiedIdx === idx ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedIdx === idx ? '已复制' : '复制'}</span>
                        </button>
                        {'_id' in doc && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setDocError('');
                                setDocJson(formatted);
                                setDocModal({ mode: 'edit', idFilter: JSON.stringify({ _id: doc._id }) });
                              }}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                            >
                              <Edit3 className="h-3 w-3" />
                              <span>编辑</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteDoc(doc)}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-rose-400 hover:bg-rose-500/15"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>删除</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <pre className="max-h-72 overflow-auto bg-slate-950/90 p-3 font-mono text-[11.5px] leading-relaxed text-slate-200">
                      {formatted}
                    </pre>
                  </div>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between border-t border-interaction/[0.08] bg-surface-panel px-4 py-2 text-xs text-content-muted">
            <div>
              共 <span className="font-mono font-semibold text-strong">{totalCount.toLocaleString()}</span> 条文档 · 本页{' '}
              <span className="font-mono text-strong">{docs.length}</span> 条
              {durationMs !== null && <span className="ml-2 font-mono">耗时 {durationMs} ms</span>}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => {
                  const next = Math.max(1, page - 1);
                  setPage(next);
                  void runFind(next);
                }}
                className="apple-btn-secondary px-2 py-1 text-xs"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <span className="font-mono text-xs text-strong">
                {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => {
                  const next = page + 1;
                  setPage(next);
                  void runFind(next);
                }}
                className="apple-btn-secondary px-2 py-1 text-xs"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: AGGREGATE */}
      {subTab === 'aggregate' && (
        <div className="flex min-h-0 flex-1 flex-col p-4 space-y-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-content-muted">
              <span>聚合管道 JSON 数组（支持标准 Extended JSON 语法）</span>
              <button
                type="button"
                disabled={aggLoading}
                onClick={() => void handleRunAggregate()}
                className="apple-btn-primary px-4 py-1 text-xs"
              >
                {aggLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                <span>执行聚合</span>
              </button>
            </div>
            <textarea
              rows={7}
              value={pipelineText}
              onChange={(e) => setPipelineText(e.target.value)}
              className="w-full rounded-lg border border-interaction/[0.15] bg-surface-panel p-3 font-mono text-xs text-strong outline-none focus:border-emerald-500"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-interaction/[0.1] bg-slate-950 p-3 font-mono text-[11.5px] text-slate-200">
            {aggDocs.length === 0 ? (
              <span className="text-slate-400">点击「执行聚合」查看结果</span>
            ) : (
              <pre>{JSON.stringify(aggDocs, null, 2)}</pre>
            )}
          </div>
          {aggDuration !== null && (
            <div className="text-xs text-content-muted">
              返回 <span className="font-mono text-strong">{aggDocs.length}</span> 条聚合结果 · 耗时 {aggDuration} ms
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: INDEXES & SAMPLE FIELDS */}
      {subTab === 'indexes' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5 text-xs">
          {info ? (
            <>
              <section className="space-y-2">
                <h3 className="font-semibold text-strong">索引列表 ({info.indexes.length})</h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {info.indexes.map((idx) => (
                    <div
                      key={idx.name}
                      className="rounded-lg border border-interaction/[0.1] bg-surface-panel/70 p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-strong">{idx.name}</span>
                        {idx.unique && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                            UNIQUE
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-content-muted">{idx.keys}</div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="font-semibold text-strong">采样字段 ({info.sampleFields.length})</h3>
                <div className="flex flex-wrap gap-1.5">
                  {info.sampleFields.map((f) => (
                    <span
                      key={f}
                      className="rounded-md border border-interaction/[0.12] bg-surface-panel px-2.5 py-1 font-mono text-xs text-strong"
                    >
                      {f}
                    </span>
                  ))}
                </div>
              </section>
            </>
          ) : null}
        </div>
      )}

      {/* Insert / Edit Modal */}
      {docModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setDocModal(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-interaction/[0.15] bg-surface-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-interaction/[0.1] px-4 py-3">
              <h3 className="text-xs font-semibold text-strong">
                {docModal.mode === 'insert' ? `向 ${collection} 插入文档 (JSON / 数组)` : `编辑文档 (${collection})`}
              </h3>
              <button type="button" onClick={() => setDocModal(null)} className="text-content-muted hover:text-strong">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              <textarea
                rows={14}
                value={docJson}
                onChange={(e) => setDocJson(e.target.value)}
                className="w-full rounded-lg border border-interaction/[0.15] bg-surface-base p-3 font-mono text-xs text-strong outline-none focus:border-emerald-500"
              />
              {docError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                  {docError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-interaction/[0.1] px-4 py-2.5">
              <button type="button" onClick={() => setDocModal(null)} className="apple-btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button
                type="button"
                disabled={docBusy}
                onClick={() => void handleSubmitDoc()}
                className="apple-btn-primary px-4 py-1.5 text-xs"
              >
                {docBusy ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const MongoCreateCollectionView: React.FC<{
  connectionId: string;
  database: string;
  onCreated: (collectionName: string) => void;
}> = ({ connectionId, database, onCreated }) => {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.mongoCreateCollection(connectionId, database, name.trim());
      onCreated(name.trim());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建集合失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-surface-base p-6 text-content">
      <div className="mx-auto max-w-md space-y-4 rounded-xl border border-interaction/[0.1] bg-surface-panel p-6 shadow-sm">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-strong">新建 MongoDB 集合</h2>
            <p className="text-[11.5px] text-content-muted">目标数据库：{database}</p>
          </div>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-content-caption">集合名称 (Collection Name)</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：users / audit_logs"
              className="apple-input w-full font-mono text-xs"
            />
          </div>
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
          <div className="flex justify-end pt-1">
            <button type="submit" disabled={busy} className="apple-btn-primary px-4 py-1.5 text-xs">
              {busy ? '创建中...' : '创建集合'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
