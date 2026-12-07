import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Edit3,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { EngineType, SearchHit, SearchIndexInfo } from '../types/db';
import { EngineIcon } from './EngineIcon';

interface Props {
  connectionId: string;
  engine: EngineType;
  indexName: string;
  onIndexChanged?: () => void;
  onIndexDropped?: () => void;
}

export const SearchWorkspace: React.FC<Props> = ({
  connectionId,
  engine,
  indexName,
  onIndexChanged,
  onIndexDropped,
}) => {
  const [subTab, setSubTab] = useState<'browse' | 'dsl' | 'mapping'>('browse');
  const [info, setInfo] = useState<SearchIndexInfo | null>(null);
  const [infoLoading, setInfoLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Browse state
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [total, setTotal] = useState(0);
  const [tookMs, setTookMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedHitIds, setSelectedHitIds] = useState<Set<string>>(() => new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);

  // DSL state
  const [dslText, setDslText] = useState(
    JSON.stringify({ size: 20, query: { match_all: {} } }, null, 2),
  );
  const [dslHits, setDslHits] = useState<SearchHit[]>([]);
  const [dslRaw, setDslRaw] = useState<unknown>(null);
  const [dslTotal, setDslTotal] = useState(0);
  const [dslTook, setDslTook] = useState<number | null>(null);
  const [dslLoading, setDslLoading] = useState(false);
  const [showRawResp, setShowRawResp] = useState(false);

  // Doc Modal
  const [docModal, setDocModal] = useState<{ mode: 'insert' | 'edit'; docId: string } | null>(null);
  const [docIdInput, setDocIdInput] = useState('');
  const [docJson, setDocJson] = useState('{\n  "title": "example"\n}');
  const [docBusy, setDocBusy] = useState(false);
  const [docError, setDocError] = useState('');

  const loadInfo = useCallback(async () => {
    setInfoLoading(true);
    try {
      const res = await api.searchIndexInfo(connectionId, indexName);
      setInfo(res.index);
    } catch {
      // non-fatal
    } finally {
      setInfoLoading(false);
    }
  }, [connectionId, indexName]);

  const runBrowse = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError('');
      try {
        const kw = keyword.trim();
        const dsl = kw
          ? JSON.stringify({
              from: (targetPage - 1) * pageSize,
              size: pageSize,
              query: { query_string: { query: kw } },
            })
          : '';
        const res = await api.searchQuery(connectionId, {
          indexName,
          dsl,
          from: (targetPage - 1) * pageSize,
          size: pageSize,
        });
        setHits(res.hits || []);
        setSelectedHitIds(new Set());
        setTotal(res.total);
        setTookMs(res.tookMs);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '查询索引失败');
        setHits([]);
      } finally {
        setLoading(false);
      }
    },
    [connectionId, indexName, keyword, page, pageSize],
  );

  useEffect(() => {
    void loadInfo();
    void runBrowse(1);
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, indexName]);

  const handleRunDSL = async () => {
    setDslLoading(true);
    setError('');
    try {
      const res = await api.searchQuery(connectionId, {
        indexName,
        dsl: dslText,
      });
      setDslHits(res.hits || []);
      setDslTotal(res.total);
      setDslTook(res.tookMs);
      setDslRaw(res.raw);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'DSL 查询失败');
      setDslHits([]);
      setDslRaw(null);
    } finally {
      setDslLoading(false);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    if (!window.confirm(`确定要删除文档 _id = "${docId}" 吗？`)) return;
    try {
      await api.searchDeleteDocument(connectionId, indexName, docId);
      setNotice(`已删除文档 ${docId}`);
      void loadInfo();
      void runBrowse(page);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除文档失败');
    }
  };

  const handleBatchDeleteDocs = async () => {
    const ids = Array.from(selectedHitIds);
    if (ids.length === 0) return;
    if (!window.confirm(`确定要批量删除选中的 ${ids.length} 条文档吗？此操作不可撤销。`)) return;
    setBatchDeleting(true);
    setError('');
    try {
      const results = await Promise.allSettled(
        ids.map((id) => api.searchDeleteDocument(connectionId, indexName, id)),
      );
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      const failCount = results.length - okCount;
      setSelectedHitIds(new Set());
      if (failCount > 0) {
        setError(`已删除 ${okCount} 条文档，另有 ${failCount} 条删除失败`);
      } else {
        setNotice(`已批量删除 ${okCount} 条文档`);
      }
      void loadInfo();
      void runBrowse(page);
    } finally {
      setBatchDeleting(false);
    }
  };

  const handleSaveDoc = async () => {
    if (!docModal) return;
    setDocError('');
    setDocBusy(true);
    try {
      const res = await api.searchIndexDocument(connectionId, {
        indexName,
        docId: docIdInput.trim() || undefined,
        document: docJson,
      });
      setDocModal(null);
      setNotice(`已写入文档 _id = ${res.id}`);
      void loadInfo();
      void runBrowse(page);
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : '写入文档失败');
    } finally {
      setDocBusy(false);
    }
  };

  const handleDropIndex = async () => {
    if (!window.confirm(`确定要永久删除索引「${indexName}」吗？此操作不可恢复！`)) return;
    try {
      await api.searchDropIndex(connectionId, indexName);
      onIndexChanged?.();
      onIndexDropped?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除索引失败');
    }
  };

  const applyKnnTemplate = () => {
    const vecField = info?.fields.find((f) => f.type.includes('vector'));
    const fieldName = vecField?.name || 'embedding';
    const dim = vecField?.dimension || 4;
    const sampleVec = Array.from({ length: Math.min(dim, 8) }, (_, i) => Number(((i + 1) * 0.1).toFixed(2)));
    const tpl =
      engine === 'opensearch'
        ? {
            size: 10,
            query: {
              knn: {
                [fieldName]: {
                  vector: sampleVec,
                  k: 10,
                },
              },
            },
          }
        : {
            size: 10,
            knn: {
              field: fieldName,
              query_vector: sampleVec,
              k: 10,
              num_candidates: 50,
            },
          };
    setDslText(JSON.stringify(tpl, null, 2));
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="flex h-full flex-col bg-surface-base text-content select-text">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15">
            <EngineIcon engine={engine} className="h-4 w-4" />
          </div>
          <span className="font-mono text-sm font-semibold text-strong">{indexName}</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10.5px] text-slate-300">
            {engine === 'opensearch' ? 'OpenSearch' : 'Elasticsearch'}
          </span>
          {info && (
            <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10.5px] text-amber-400">
              {info.docCount.toLocaleString()} 条文档
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setDocError('');
              setDocIdInput('');
              setDocJson('{\n  "title": "example"\n}');
              setDocModal({ mode: 'insert', docId: '' });
            }}
            className="apple-btn-primary px-2.5 py-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>写入文档</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void loadInfo();
              void runBrowse(page);
            }}
            className="apple-btn-secondary px-2.5 py-1 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${infoLoading || loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button type="button" onClick={() => void handleDropIndex()} className="apple-btn-danger px-2.5 py-1 text-xs">
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除索引</span>
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center justify-between border-b border-interaction/[0.08] bg-surface-panel/60 px-4">
        <div className="flex items-center gap-1">
          {[
            { id: 'browse', label: '文档浏览 & 搜索', icon: Search },
            { id: 'dsl', label: 'DSL / kNN 查询', icon: Sparkles },
            { id: 'mapping', label: 'Mapping 与配置', icon: Database },
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id as 'browse' | 'dsl' | 'mapping')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-amber-500 text-strong'
                    : 'border-transparent text-content-muted hover:text-strong'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-amber-400' : ''}`} />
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

      {/* SUB-TAB 1: BROWSE */}
      {subTab === 'browse' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-interaction/[0.08] bg-surface-panel/40 px-4 py-2.5 text-xs">
            <div className="flex min-w-[240px] flex-1 items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5">
              <Search className="h-3.5 w-3.5 text-amber-400" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPage(1);
                    void runBrowse(1);
                  }
                }}
                placeholder='Lucene query_string 检索（留空查全部），如：title:WeKnora AND status:active'
                className="w-full bg-transparent font-mono text-xs text-strong outline-none"
              />
            </div>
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
                void runBrowse(1);
              }}
              className="apple-btn-primary px-3.5 py-1.5 text-xs"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              <span>搜索</span>
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-2.5">
            {hits.length > 0 && (
              <div className="flex items-center justify-between rounded-lg border border-interaction/[0.08] bg-surface-panel/60 px-3 py-1.5 text-xs">
                <label className="inline-flex cursor-pointer items-center gap-2 text-content-muted hover:text-strong">
                  <input
                    type="checkbox"
                    checked={hits.length > 0 && hits.every((h) => selectedHitIds.has(h.id))}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedHitIds(new Set(hits.map((h) => h.id)));
                      } else {
                        setSelectedHitIds(new Set());
                      }
                    }}
                    className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
                  />
                  <span>全选当前页 ({hits.length})</span>
                </label>
                {selectedHitIds.size > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={batchDeleting}
                      onClick={() => void handleBatchDeleteDocs()}
                      className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {batchDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                      删除选中 ({selectedHitIds.size})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedHitIds(new Set())}
                      className="text-content-muted hover:text-strong"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            )}
            {loading && hits.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-20 text-xs text-content-muted">
                <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                <span>正在检索文档...</span>
              </div>
            ) : hits.length === 0 ? (
              <div className="py-20 text-center text-xs text-content-muted">暂无匹配文档</div>
            ) : (
              hits.map((hit) => {
                const formatted = JSON.stringify(hit.source, null, 2);
                return (
                  <div key={hit.id} className="overflow-hidden rounded-lg border border-interaction/[0.1] bg-surface-panel/70">
                    <div className="flex items-center justify-between border-b border-interaction/[0.08] bg-slate-800/50 px-3 py-1.5 text-[11px]">
                      <div className="flex items-center gap-2 font-mono">
                        <input
                          type="checkbox"
                          checked={selectedHitIds.has(hit.id)}
                          onChange={() => {
                            setSelectedHitIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(hit.id)) next.delete(hit.id);
                              else next.add(hit.id);
                              return next;
                            });
                          }}
                          aria-label={`选择文档 ${hit.id}`}
                          className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
                        />
                        <span className="text-content-muted">_id:</span>
                        <strong className="text-strong">{hit.id}</strong>
                        {hit.score !== null && hit.score !== undefined && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                            score: {hit.score.toFixed(4)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(formatted);
                            setCopiedId(hit.id);
                            setTimeout(() => setCopiedId(null), 1200);
                          }}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                        >
                          {copiedId === hit.id ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedId === hit.id ? '已复制' : '复制'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDocError('');
                            setDocIdInput(hit.id);
                            setDocJson(formatted);
                            setDocModal({ mode: 'edit', docId: hit.id });
                          }}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                        >
                          <Edit3 className="h-3 w-3" />
                          <span>编辑</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoc(hit.id)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-rose-400 hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>删除</span>
                        </button>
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
              命中 <span className="font-mono font-semibold text-strong">{total.toLocaleString()}</span> 条
              {tookMs !== null && <span className="ml-2 font-mono">耗时 {tookMs} ms</span>}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => {
                  const next = Math.max(1, page - 1);
                  setPage(next);
                  void runBrowse(next);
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
                  void runBrowse(next);
                }}
                className="apple-btn-secondary px-2 py-1 text-xs"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: DSL / KNN */}
      {subTab === 'dsl' && (
        <div className="flex min-h-0 flex-1 flex-col p-4 space-y-3">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-content-muted">POST /{indexName}/_search</span>
                <button
                  type="button"
                  onClick={() => setDslText(JSON.stringify({ size: 20, query: { match_all: {} } }, null, 2))}
                  className="rounded border border-interaction/[0.14] px-2 py-0.5 text-[11px] text-content-muted hover:text-strong"
                >
                  Match All
                </button>
                <button
                  type="button"
                  onClick={applyKnnTemplate}
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-400 hover:bg-amber-500/20"
                >
                  kNN 向量检索模板
                </button>
              </div>
              <div className="flex items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-content-muted">
                  <input type="checkbox" checked={showRawResp} onChange={(e) => setShowRawResp(e.target.checked)} />
                  原始 JSON 响应
                </label>
                <button
                  type="button"
                  disabled={dslLoading}
                  onClick={() => void handleRunDSL()}
                  className="apple-btn-primary px-4 py-1 text-xs"
                >
                  {dslLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                  <span>执行查询</span>
                </button>
              </div>
            </div>
            <textarea
              rows={9}
              value={dslText}
              onChange={(e) => setDslText(e.target.value)}
              className="w-full rounded-lg border border-interaction/[0.15] bg-surface-panel p-3 font-mono text-xs text-strong outline-none focus:border-amber-500"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-interaction/[0.1] bg-slate-950 p-3 font-mono text-[11.5px] text-slate-200">
            {dslRaw === null ? (
              <span className="text-slate-400">输入 JSON DSL（支持 BM25、bool、aggs、knn 向量检索）后点击「执行查询」</span>
            ) : showRawResp ? (
              <pre>{JSON.stringify(dslRaw, null, 2)}</pre>
            ) : (
              <pre>{JSON.stringify(dslHits, null, 2)}</pre>
            )}
          </div>
          {dslTook !== null && (
            <div className="text-xs text-content-muted">
              总命中 <span className="font-mono text-strong">{dslTotal}</span> 条 · 返回 {dslHits.length} 条 · took {dslTook} ms
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: MAPPING */}
      {subTab === 'mapping' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5 text-xs">
          {info ? (
            <>
              <section className="space-y-2">
                <h3 className="font-semibold text-strong">字段映射 (Mapping Properties · {info.fields.length})</h3>
                <div className="overflow-x-auto rounded-lg border border-interaction/[0.1] bg-surface-panel/60">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-interaction/[0.1] bg-slate-800/60 text-content-caption">
                        <th className="px-3 py-2 font-semibold">字段路径</th>
                        <th className="px-3 py-2 font-semibold">类型</th>
                        <th className="px-3 py-2 font-semibold">向量维度</th>
                        <th className="px-3 py-2 font-semibold">分词器 (Analyzer)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-interaction/[0.06]">
                      {info.fields.map((f) => (
                        <tr key={f.name} className="hover:bg-interaction/[0.04]">
                          <td className="px-3 py-2 font-mono font-medium text-strong">{f.name}</td>
                          <td className="px-3 py-2 font-mono">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] ${
                                f.type.includes('vector')
                                  ? 'bg-violet-500/15 text-violet-300'
                                  : 'bg-slate-800/80 text-slate-300'
                              }`}
                            >
                              {f.type}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-content-muted">{f.dimension || '—'}</td>
                          <td className="px-3 py-2 font-mono text-content-muted">{f.analyzer || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="flex items-center gap-1.5 font-semibold text-strong">
                  <Code2 className="h-3.5 w-3.5 text-amber-400" />
                  <span>原始 Mapping JSON</span>
                </h3>
                <pre className="max-h-80 overflow-auto rounded-lg border border-interaction/[0.1] bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                  {JSON.stringify(info.rawMapping, null, 2)}
                </pre>
              </section>
            </>
          ) : null}
        </div>
      )}

      {/* Insert / Edit Doc Modal */}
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
                {docModal.mode === 'insert' ? `向 ${indexName} 写入文档` : `编辑文档 (${docModal.docId})`}
              </h3>
              <button type="button" onClick={() => setDocModal(null)} className="text-content-muted hover:text-strong">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2.5 overflow-y-auto p-4 text-xs">
              <div>
                <label className="mb-1 block text-content-caption">文档 _id（留空自动生成）</label>
                <input
                  type="text"
                  value={docIdInput}
                  onChange={(e) => setDocIdInput(e.target.value)}
                  placeholder="可选自定义文档 ID"
                  className="apple-input w-full font-mono text-xs"
                />
              </div>
              <textarea
                rows={13}
                value={docJson}
                onChange={(e) => setDocJson(e.target.value)}
                className="w-full rounded-lg border border-interaction/[0.15] bg-surface-base p-3 font-mono text-xs text-strong outline-none focus:border-amber-500"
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
                onClick={() => void handleSaveDoc()}
                className="apple-btn-primary px-4 py-1.5 text-xs"
              >
                {docBusy ? '保存中...' : '保存文档'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const SearchCreateIndexView: React.FC<{
  connectionId: string;
  engine: EngineType;
  onCreated: (indexName: string) => void;
}> = ({ connectionId, engine, onCreated }) => {
  const [name, setName] = useState('');
  const [body, setBody] = useState(
    JSON.stringify(
      {
        settings: { number_of_shards: 1, number_of_replicas: 0 },
        mappings: {
          properties: {
            content: { type: 'text' },
            embedding:
              engine === 'opensearch'
                ? { type: 'knn_vector', dimension: 1024 }
                : { type: 'dense_vector', dims: 1024, index: true, similarity: 'cosine' },
          },
        },
      },
      null,
      2,
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.searchCreateIndex(connectionId, name.trim(), body);
      onCreated(name.trim());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建索引失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-surface-base p-6 text-content">
      <div className="mx-auto max-w-2xl space-y-4 rounded-xl border border-interaction/[0.1] bg-surface-panel p-6 shadow-sm">
        <div className="flex items-center gap-2.5">
          <EngineIcon engine={engine} className="h-6 w-6" />
          <h2 className="text-sm font-semibold text-strong">
            新建 {engine === 'opensearch' ? 'OpenSearch' : 'Elasticsearch'} 索引
          </h2>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-content-caption">索引名称（小写字母/数字/下划线/连字符）</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：weknora_chunks"
              className="apple-input w-full font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-content-caption">Settings & Mappings JSON（可选）</label>
            <textarea
              rows={13}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full rounded-lg border border-interaction/[0.14] bg-surface-base p-3 font-mono text-xs text-strong outline-none focus:border-amber-500"
            />
          </div>
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
          <div className="flex justify-end pt-1">
            <button type="submit" disabled={busy} className="apple-btn-primary px-5 py-1.5 text-xs">
              {busy ? '创建中...' : '创建索引'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
