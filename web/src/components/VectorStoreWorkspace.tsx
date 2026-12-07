import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Database,
  Dices,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { EngineType, VectorCollectionInfo } from '../types/db';
import { ENGINE_META_MAP, EngineIcon } from './EngineIcon';

interface Props {
  connectionId: string;
  engine: EngineType;
  database: string;
  collection: string;
  onCollectionChanged?: () => void;
  onCollectionDropped?: () => void;
}

function isVectorArray(val: unknown): val is number[] {
  return Array.isArray(val) && val.length > 0 && typeof val[0] === 'number';
}

function formatVectorPreview(vec: number[]): string {
  const head = vec
    .slice(0, 3)
    .map((n) => (Number.isFinite(n) ? Number(n.toFixed(4)) : n))
    .join(', ');
  if (vec.length <= 3) return `[${head}]`;
  return `[${head}, … (${vec.length}d)]`;
}

function generateUnitVector(dim: number): number[] {
  const raw = Array.from({ length: dim }, () => Math.random() * 2 - 1);
  const norm = Math.sqrt(raw.reduce((s, v) => s + v * v, 0)) || 1;
  return raw.map((v) => Number((v / norm).toFixed(5)));
}

function parseVectorInput(text: string): { ok: true; vec: number[] } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: '请输入查询向量 JSON 数组，如 [0.1, -0.2, ...]' };
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return { ok: false, error: '向量必须是非空数字数组' };
    }
    const nums = parsed.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) {
      return { ok: false, error: '向量包含无效数字' };
    }
    return { ok: true, vec: nums };
  } catch {
    const parts = trimmed.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
    if (parts.length > 0 && parts.every((p) => Number.isFinite(Number(p)))) {
      return { ok: true, vec: parts.map((p) => Number(p)) };
    }
    return { ok: false, error: '向量格式无效，请输入 JSON 数字数组' };
  }
}

export const VectorStoreWorkspace: React.FC<Props> = ({
  connectionId,
  engine,
  database,
  collection,
  onCollectionChanged,
  onCollectionDropped,
}) => {
  const [subTab, setSubTab] = useState<'browse' | 'search' | 'schema'>('browse');
  const [info, setInfo] = useState<VectorCollectionInfo | null>(null);
  const [infoLoading, setInfoLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Browse state
  const [filterText, setFilterText] = useState('');
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [nextCursor, setNextCursor] = useState('');
  const [includeVectors, setIncludeVectors] = useState(false);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [browseDuration, setBrowseDuration] = useState<number | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<unknown[]>([]);

  // Search state
  const [vectorField, setVectorField] = useState('');
  const [vectorText, setVectorText] = useState('');
  const [topK, setTopK] = useState(10);
  const [searchFilter, setSearchFilter] = useState('');
  const [searchIncludeVectors, setSearchIncludeVectors] = useState(false);
  const [searchRows, setSearchRows] = useState<Array<Record<string, unknown>>>([]);
  const [searchDuration, setSearchDuration] = useState<number | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  // Modals
  const [inspectCell, setInspectCell] = useState<{ field: string; value: unknown } | null>(null);
  const [copiedInspect, setCopiedInspect] = useState(false);
  const [upsertOpen, setUpsertOpen] = useState(false);
  const [upsertJson, setUpsertJson] = useState('');
  const [upsertBusy, setUpsertBusy] = useState(false);
  const [upsertError, setUpsertError] = useState('');

  const loadInfo = useCallback(async () => {
    setInfoLoading(true);
    try {
      const res = await api.vectorCollectionInfo(connectionId, database, collection);
      setInfo(res.collection);
      if (res.collection.vectorFields.length > 0) {
        setVectorField((prev) =>
          prev && res.collection.vectorFields.includes(prev) ? prev : res.collection.vectorFields[0],
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '读取集合信息失败');
    } finally {
      setInfoLoading(false);
    }
  }, [connectionId, database, collection]);

  const runBrowse = useCallback(
    async (targetOffset = 0, cursorVal = '') => {
      setBrowseLoading(true);
      setError('');
      setSelectedIds([]);
      try {
        const res = await api.vectorBrowsePoints(connectionId, {
          database,
          collectionName: collection,
          filter: filterText.trim() || undefined,
          limit,
          offset: targetOffset,
          cursor: cursorVal || undefined,
          includeVectors,
        });
        setRows(res.rows || []);
        setNextCursor(res.nextCursor || '');
        setBrowseDuration(res.durationMs);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '查询数据失败');
        setRows([]);
      } finally {
        setBrowseLoading(false);
      }
    },
    [connectionId, database, collection, filterText, limit, includeVectors],
  );

  useEffect(() => {
    setOffset(0);
    setNextCursor('');
    void loadInfo();
    void runBrowse(0, '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, database, collection]);

  const handleVectorSearch = async () => {
    setError('');
    const parsed = parseVectorInput(vectorText);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSearchLoading(true);
    try {
      const res = await api.vectorSearchPoints(connectionId, {
        database,
        collectionName: collection,
        vectorField: vectorField || undefined,
        vector: parsed.vec,
        limit: topK,
        filter: searchFilter.trim() || undefined,
        includeVectors: searchIncludeVectors,
      });
      setSearchRows(res.rows || []);
      setSearchDuration(res.durationMs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '向量检索失败');
      setSearchRows([]);
    } finally {
      setSearchLoading(false);
    }
  };

  const handleOpenUpsert = () => {
    setUpsertError('');
    const dim = info?.dimension && info.dimension > 0 ? info.dimension : 4;
    const sampleVec = generateUnitVector(dim);
    if (engine === 'qdrant') {
      setUpsertJson(
        JSON.stringify([{ id: 1, vector: sampleVec, payload: { text: 'hello qdrant' } }], null, 2),
      );
    } else if (engine === 'weaviate') {
      setUpsertJson(
        JSON.stringify([{ properties: { content: 'hello weaviate' }, vector: sampleVec }], null, 2),
      );
    } else {
      setUpsertJson(
        JSON.stringify([{ id: 'doc-1', vector: sampleVec, text: 'hello tencent vectordb' }], null, 2),
      );
    }
    setUpsertOpen(true);
  };

  const handleSubmitUpsert = async () => {
    setUpsertError('');
    let parsed: unknown;
    try {
      parsed = JSON.parse(upsertJson);
    } catch (err) {
      setUpsertError(`JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    setUpsertBusy(true);
    try {
      const res = await api.vectorUpsertPoints(connectionId, {
        database,
        collectionName: collection,
        items: items as Array<Record<string, unknown>>,
      });
      setUpsertOpen(false);
      setNotice(`已写入 ${res.affectedRows} 条记录`);
      void loadInfo();
      void runBrowse(0, '');
    } catch (err) {
      setUpsertError(err instanceof ApiError ? err.message : '写入失败');
    } finally {
      setUpsertBusy(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (selectedIds.length === 0) return;
    if (!window.confirm(`确定删除选中的 ${selectedIds.length} 条记录吗？`)) return;
    setError('');
    try {
      await api.vectorDeletePoints(connectionId, {
        database,
        collectionName: collection,
        ids: selectedIds,
      });
      setNotice(`已删除 ${selectedIds.length} 条记录`);
      setSelectedIds([]);
      void loadInfo();
      void runBrowse(offset, '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败');
    }
  };

  const handleDropCollection = async () => {
    if (!window.confirm(`确定永久删除集合「${collection}」吗？此操作不可恢复！`)) return;
    try {
      await api.vectorDropCollection(connectionId, database, collection);
      onCollectionChanged?.();
      onCollectionDropped?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除集合失败');
    }
  };

  const activeDim = useMemo(() => {
    const fm = info?.fields.find((f) => f.name === vectorField);
    return fm?.dimension || info?.dimension || 0;
  }, [info, vectorField]);

  const parsedDim = useMemo(() => {
    if (!vectorText.trim()) return 0;
    const p = parseVectorInput(vectorText);
    return p.ok ? p.vec.length : -1;
  }, [vectorText]);

  const deriveColumns = (dataRows: Array<Record<string, unknown>>, prioritizeScore = false): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (k: string) => {
      if (!seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    };
    if (prioritizeScore) {
      for (const s of ['score', 'distance', 'certainty']) {
        if (dataRows.some((r) => s in r)) add(s);
      }
    }
    if (dataRows.some((r) => 'id' in r)) add('id');
    for (const r of dataRows) {
      for (const k of Object.keys(r)) add(k);
    }
    return out;
  };

  const browseCols = useMemo(() => deriveColumns(rows, false), [rows]);
  const searchCols = useMemo(() => deriveColumns(searchRows, true), [searchRows]);

  const renderCell = (col: string, val: unknown) => {
    if (val === null || val === undefined) return <span className="italic text-content-subtle">NULL</span>;
    if ((col === 'score' || col === 'distance' || col === 'certainty') && typeof val === 'number') {
      return (
        <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-violet-300">
          {val.toFixed(6)}
        </span>
      );
    }
    if (isVectorArray(val)) {
      return (
        <button
          type="button"
          onClick={() => setInspectCell({ field: col, value: val })}
          className="inline-flex items-center gap-1 rounded border border-violet-500/35 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10.5px] text-violet-300 hover:bg-violet-500/20"
        >
          {formatVectorPreview(val)}
        </button>
      );
    }
    if (typeof val === 'object') {
      return (
        <button
          type="button"
          onClick={() => setInspectCell({ field: col, value: val })}
          className="max-w-[260px] truncate font-mono text-[11px] text-sky-400 hover:underline text-left"
        >
          {JSON.stringify(val)}
        </button>
      );
    }
    const str = String(val);
    if (str.length > 90) {
      return (
        <button
          type="button"
          onClick={() => setInspectCell({ field: col, value: str })}
          className="max-w-[300px] truncate text-left hover:text-accent"
        >
          {str}
        </button>
      );
    }
    return <span className="break-all">{str}</span>;
  };

  const filterPlaceholder =
    engine === 'qdrant'
      ? '可选 Qdrant JSON filter，如：{"must":[{"key":"tag","match":{"value":"doc"}}]}'
      : engine === 'tencent_vectordb'
      ? '可选过滤条件，如：category = "tech"'
      : '可选 GraphQL where（用于检索页），列表页支持分页浏览';

  return (
    <div className="flex h-full flex-col bg-surface-base text-content select-text">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-interaction/[0.08]">
            <EngineIcon engine={engine} className="h-4 w-4" />
          </div>
          <span className="font-mono text-sm font-semibold text-strong">{collection}</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10.5px] text-slate-300">
            {ENGINE_META_MAP[engine]?.label || engine}
          </span>
          {info && (
            <>
              <span className="rounded bg-slate-800/80 px-2 py-0.5 font-mono text-[10.5px] text-slate-300">
                {info.pointCount.toLocaleString()} 条记录
              </span>
              {info.dimension ? (
                <span className="rounded bg-violet-500/15 px-2 py-0.5 font-mono text-[10.5px] text-violet-300">
                  {info.dimension}d {info.metricType ? `· ${info.metricType}` : ''}
                </span>
              ) : null}
              {info.status && (
                <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10.5px] text-emerald-400">
                  {info.status}
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={handleOpenUpsert} className="apple-btn-primary px-2.5 py-1 text-xs">
            <Plus className="h-3.5 w-3.5" />
            <span>写入记录</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void loadInfo();
              void runBrowse(offset, '');
            }}
            className="apple-btn-secondary px-2.5 py-1 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${infoLoading || browseLoading ? 'animate-spin' : ''}`} />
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
            { id: 'browse', label: '数据浏览', icon: Table2 },
            { id: 'search', label: '向量相似度检索', icon: Search },
            { id: 'schema', label: 'Schema 与配置', icon: Database },
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id as 'browse' | 'search' | 'schema')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-violet-500 text-strong'
                    : 'border-transparent text-content-muted hover:text-strong'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-violet-400' : ''}`} />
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
            {engine !== 'weaviate' && (
              <div className="flex min-w-[240px] flex-1 items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5">
                <span className="shrink-0 font-mono text-[11px] font-semibold text-violet-400">filter:</span>
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setOffset(0);
                      void runBrowse(0, '');
                    }
                  }}
                  placeholder={filterPlaceholder}
                  className="w-full bg-transparent font-mono text-xs text-strong outline-none"
                />
              </div>
            )}
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1.5 text-xs text-strong outline-none"
            >
              {[20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  每次 {n} 条
                </option>
              ))}
            </select>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-content-muted">
              <input type="checkbox" checked={includeVectors} onChange={(e) => setIncludeVectors(e.target.checked)} />
              <span>包含向量</span>
            </label>
            <button
              type="button"
              disabled={browseLoading}
              onClick={() => {
                setOffset(0);
                void runBrowse(0, '');
              }}
              className="apple-btn-primary px-3 py-1.5 text-xs"
            >
              {browseLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              <span>查询</span>
            </button>
            {selectedIds.length > 0 && (
              <button type="button" onClick={() => void handleDeleteSelected()} className="apple-btn-danger px-2.5 py-1.5 text-xs">
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除选中 ({selectedIds.length})</span>
              </button>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {browseLoading && rows.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-20 text-xs text-content-muted">
                <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
                <span>正在加载数据...</span>
              </div>
            ) : rows.length === 0 ? (
              <div className="py-20 text-center text-xs text-content-muted">暂无数据</div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface-panel shadow-xs">
                  <tr className="border-b border-interaction/[0.1] text-content-caption">
                    <th className="w-9 px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={rows.length > 0 && selectedIds.length === rows.length}
                        onChange={(e) =>
                          setSelectedIds(e.target.checked ? rows.map((r) => r.id).filter((v) => v !== undefined) : [])
                        }
                      />
                    </th>
                    {browseCols.map((c) => (
                      <th key={c} className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-strong">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-interaction/[0.06]">
                  {rows.map((r, idx) => {
                    const idVal = r.id;
                    const checked = idVal !== undefined && selectedIds.includes(idVal);
                    return (
                      <tr key={idx} className="hover:bg-interaction/[0.04]">
                        <td className="px-3 py-2 text-center">
                          {idVal !== undefined && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedIds((prev) =>
                                  e.target.checked ? [...prev, idVal] : prev.filter((x) => x !== idVal),
                                )
                              }
                            />
                          )}
                        </td>
                        {browseCols.map((c) => (
                          <td key={c} className="max-w-[340px] px-3 py-2 align-top font-mono text-[11.5px]">
                            {renderCell(c, r[c])}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-interaction/[0.08] bg-surface-panel px-4 py-2 text-xs text-content-muted">
            <div>
              本页返回 <span className="font-mono font-semibold text-strong">{rows.length}</span> 条
              {browseDuration !== null && <span className="ml-2 font-mono">耗时 {browseDuration} ms</span>}
            </div>
            <div className="flex items-center gap-2">
              {engine === 'qdrant' ? (
                nextCursor && (
                  <button
                    type="button"
                    disabled={browseLoading}
                    onClick={() => void runBrowse(0, nextCursor)}
                    className="apple-btn-secondary px-2.5 py-1 text-xs"
                  >
                    <span>下一页 (Scroll)</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )
              ) : (
                rows.length >= limit && (
                  <button
                    type="button"
                    disabled={browseLoading}
                    onClick={() => {
                      const nextOff = offset + limit;
                      setOffset(nextOff);
                      void runBrowse(nextOff, '');
                    }}
                    className="apple-btn-secondary px-2.5 py-1 text-xs"
                  >
                    <span>下一页</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: VECTOR SEARCH */}
      {subTab === 'search' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-2.5 border-b border-interaction/[0.08] bg-surface-panel/40 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              {info && info.vectorFields.length > 1 && (
                <div className="flex items-center gap-1.5">
                  <label className="text-content-muted">向量字段:</label>
                  <select
                    value={vectorField}
                    onChange={(e) => setVectorField(e.target.value)}
                    className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1 font-mono text-xs text-strong outline-none"
                  >
                    {info.vectorFields.map((vf) => (
                      <option key={vf} value={vf}>
                        {vf}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <label className="text-content-muted">Top-K:</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={topK}
                  onChange={(e) => setTopK(Math.max(1, Number(e.target.value) || 10))}
                  className="w-20 rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1 font-mono text-xs text-strong outline-none"
                />
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-content-muted">
                <input
                  type="checkbox"
                  checked={searchIncludeVectors}
                  onChange={(e) => setSearchIncludeVectors(e.target.checked)}
                />
                <span>返回向量</span>
              </label>
              {activeDim > 0 && (
                <button
                  type="button"
                  onClick={() => setVectorText(JSON.stringify(generateUnitVector(activeDim)))}
                  className="apple-btn-secondary ml-auto px-2.5 py-1 text-xs"
                >
                  <Dices className="h-3.5 w-3.5 text-violet-400" />
                  <span>生成 {activeDim}d 随机测试向量</span>
                </button>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-content-muted">
                <span>查询向量（JSON 数组或逗号分隔浮点序列）</span>
                {activeDim > 0 && (
                  <span
                    className={`font-mono ${
                      parsedDim === activeDim ? 'text-emerald-400' : parsedDim !== 0 ? 'text-amber-400' : ''
                    }`}
                  >
                    当前维度: {parsedDim < 0 ? '格式错误' : parsedDim} / 目标维度: {activeDim}
                  </span>
                )}
              </div>
              <textarea
                rows={3}
                value={vectorText}
                onChange={(e) => setVectorText(e.target.value)}
                placeholder="例如：[0.012, -0.045, 0.078, ...]"
                className="w-full rounded-lg border border-interaction/[0.14] bg-surface-base p-2.5 font-mono text-xs text-strong outline-none focus:border-violet-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder={filterPlaceholder}
                className="min-w-[220px] flex-1 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 font-mono text-xs text-strong outline-none"
              />
              <button
                type="button"
                disabled={searchLoading}
                onClick={() => void handleVectorSearch()}
                className="apple-btn-primary px-4 py-1.5 text-xs"
              >
                {searchLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>执行 Top-{topK} 检索</span>
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {searchRows.length === 0 ? (
              <div className="py-16 text-center text-xs text-content-muted">输入查询向量后点击「执行检索」查看 Top-K 结果</div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface-panel shadow-xs">
                  <tr className="border-b border-interaction/[0.1] text-content-caption">
                    <th className="w-12 px-3 py-2 font-mono text-[11px]">Rank</th>
                    {searchCols.map((c) => (
                      <th key={c} className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-strong">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-interaction/[0.06]">
                  {searchRows.map((r, idx) => (
                    <tr key={idx} className="hover:bg-interaction/[0.04]">
                      <td className="px-3 py-2 font-mono text-[11px] font-semibold text-violet-400">#{idx + 1}</td>
                      {searchCols.map((c) => (
                        <td key={c} className="max-w-[340px] px-3 py-2 align-top font-mono text-[11.5px]">
                          {renderCell(c, r[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {searchDuration !== null && (
            <div className="border-t border-interaction/[0.08] bg-surface-panel px-4 py-1.5 text-xs text-content-muted">
              命中 <span className="font-mono text-strong">{searchRows.length}</span> 条 · 耗时 {searchDuration} ms
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: SCHEMA */}
      {subTab === 'schema' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5 text-xs">
          {info && (
            <>
              <section className="space-y-2">
                <h3 className="font-semibold text-strong">字段与向量配置 ({info.fields.length})</h3>
                <div className="overflow-x-auto rounded-lg border border-interaction/[0.1] bg-surface-panel/60">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-interaction/[0.1] bg-slate-800/60 text-content-caption">
                        <th className="px-3 py-2 font-semibold">名称</th>
                        <th className="px-3 py-2 font-semibold">类型</th>
                        <th className="px-3 py-2 font-semibold">维度</th>
                        <th className="px-3 py-2 font-semibold">度量 / 索引</th>
                        <th className="px-3 py-2 font-semibold">说明</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-interaction/[0.06]">
                      {info.fields.map((f) => (
                        <tr key={f.name} className="hover:bg-interaction/[0.04]">
                          <td className="px-3 py-2 font-mono font-medium text-strong">{f.name}</td>
                          <td className="px-3 py-2 font-mono">{f.type}</td>
                          <td className="px-3 py-2 font-mono text-content-muted">{f.dimension || '—'}</td>
                          <td className="px-3 py-2 font-mono text-content-muted">
                            {[f.indexType, f.metricType].filter(Boolean).join(' / ') || '—'}
                          </td>
                          <td className="px-3 py-2 text-content-muted">{f.description || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              {info.rawConfig !== undefined && (
                <section className="space-y-2">
                  <h3 className="font-semibold text-strong">原始配置 JSON</h3>
                  <pre className="max-h-80 overflow-auto rounded-lg border border-interaction/[0.1] bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                    {JSON.stringify(info.rawConfig, null, 2)}
                  </pre>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {/* Inspect Vector/Cell Modal */}
      {inspectCell && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setInspectCell(null)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl border border-interaction/[0.15] bg-surface-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-interaction/[0.1] px-4 py-2.5">
              <span className="font-mono text-xs font-semibold text-strong">{inspectCell.field}</span>
              <button type="button" onClick={() => setInspectCell(null)} className="text-content-muted hover:text-strong">
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto bg-slate-950 p-3.5 font-mono text-[11.5px] text-slate-200 whitespace-pre-wrap break-all">
              {typeof inspectCell.value === 'string' ? inspectCell.value : JSON.stringify(inspectCell.value, null, 2)}
            </pre>
            <div className="flex justify-end gap-2 border-t border-interaction/[0.1] px-4 py-2.5">
              {isVectorArray(inspectCell.value) && (
                <button
                  type="button"
                  onClick={() => {
                    setVectorText(JSON.stringify(inspectCell.value));
                    setInspectCell(null);
                    setSubTab('search');
                  }}
                  className="apple-btn-primary px-3 py-1.5 text-xs"
                >
                  <Search className="h-3.5 w-3.5" />
                  <span>用此向量做相似检索</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const s = typeof inspectCell.value === 'string' ? inspectCell.value : JSON.stringify(inspectCell.value);
                  void navigator.clipboard?.writeText(s);
                  setCopiedInspect(true);
                  setTimeout(() => setCopiedInspect(false), 1200);
                }}
                className="apple-btn-secondary px-3 py-1.5 text-xs"
              >
                {copiedInspect ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedInspect ? '已复制' : '复制'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upsert Modal */}
      {upsertOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setUpsertOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-interaction/[0.15] bg-surface-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-interaction/[0.1] px-4 py-3">
              <h3 className="text-xs font-semibold text-strong">向 {collection} 写入 / Upsert 记录 (JSON)</h3>
              <button type="button" onClick={() => setUpsertOpen(false)} className="text-content-muted hover:text-strong">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              <textarea
                rows={13}
                value={upsertJson}
                onChange={(e) => setUpsertJson(e.target.value)}
                className="w-full rounded-lg border border-interaction/[0.15] bg-surface-base p-3 font-mono text-xs text-strong outline-none"
              />
              {upsertError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                  {upsertError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-interaction/[0.1] px-4 py-2.5">
              <button type="button" onClick={() => setUpsertOpen(false)} className="apple-btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button
                type="button"
                disabled={upsertBusy}
                onClick={() => void handleSubmitUpsert()}
                className="apple-btn-primary px-4 py-1.5 text-xs"
              >
                {upsertBusy ? '写入中...' : '确认写入'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const VectorStoreCreateCollectionView: React.FC<{
  connectionId: string;
  engine: EngineType;
  database: string;
  onCreated: (collectionName: string) => void;
}> = ({ connectionId, engine, database, onCreated }) => {
  const [name, setName] = useState('');
  const [dimension, setDimension] = useState(1024);
  const [metricType, setMetricType] = useState('COSINE');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.vectorCreateCollection(connectionId, {
        database,
        collectionName: name.trim(),
        dimension,
        metricType,
      });
      onCreated(name.trim());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建集合失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-surface-base p-6 text-content">
      <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-interaction/[0.1] bg-surface-panel p-6 shadow-sm">
        <div className="flex items-center gap-2.5">
          <EngineIcon engine={engine} className="h-6 w-6" />
          <div>
            <h2 className="text-sm font-semibold text-strong">
              新建 {ENGINE_META_MAP[engine]?.label || engine} 集合
            </h2>
            <p className="text-[11.5px] text-content-muted">数据库：{database || 'default'}</p>
          </div>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-content-caption">
              {engine === 'weaviate' ? 'Class 名称（Weaviate 要求首字母大写）' : '集合名称'}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={engine === 'weaviate' ? '例如：Document' : '例如：kb_chunks'}
              className="apple-input w-full font-mono text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            {engine !== 'weaviate' && (
              <div>
                <label className="mb-1 block text-content-caption">向量维度 (Dimension)</label>
                <input
                  type="number"
                  min={1}
                  max={32768}
                  value={dimension}
                  onChange={(e) => setDimension(Number(e.target.value) || 1024)}
                  className="apple-input w-full font-mono text-xs"
                />
              </div>
            )}
            <div>
              <label className="mb-1 block text-content-caption">距离度量 (Metric)</label>
              <select
                value={metricType}
                onChange={(e) => setMetricType(e.target.value)}
                className="apple-input w-full text-xs"
              >
                <option value="COSINE">COSINE (余弦)</option>
                <option value="IP">IP / Dot (内积)</option>
                <option value="L2">L2 / Euclid (欧氏距离)</option>
              </select>
            </div>
          </div>
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
          <div className="flex justify-end pt-1">
            <button type="submit" disabled={busy} className="apple-btn-primary px-5 py-1.5 text-xs">
              {busy ? '创建中...' : '创建集合'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
