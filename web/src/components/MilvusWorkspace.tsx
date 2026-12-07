import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Dices,
  Download,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { MilvusCollectionDetail, MilvusFieldInfo } from '../types/db';

interface WorkspaceProps {
  connectionId: string;
  database: string;
  collection: string;
  initialSubTab?: 'browse' | 'search' | 'schema';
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
  if (!trimmed) {
    return { ok: false, error: '请输入查询向量 JSON 数组，例如 [0.1, 0.2, ...]' };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return { ok: false, error: '向量必须是非空数字数组，例如 [0.1, -0.2, 0.3]' };
    }
    const nums: number[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const n = Number(parsed[i]);
      if (!Number.isFinite(n)) {
        return { ok: false, error: `第 ${i + 1} 个元素不是有效数字` };
      }
      nums.push(n);
    }
    return { ok: true, vec: nums };
  } catch {
    // Also allow comma-separated numbers without brackets
    const parts = trimmed.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
    if (parts.length > 0 && parts.every((p) => Number.isFinite(Number(p)))) {
      return { ok: true, vec: parts.map((p) => Number(p)) };
    }
    return { ok: false, error: '向量格式无效，请输入标准 JSON 数字数组，如 [0.12, -0.34, ...]' };
  }
}

function buildInsertTemplate(detail: MilvusCollectionDetail): string {
  const sample: Record<string, unknown> = {};
  for (const f of detail.fields) {
    if (f.primaryKey && f.autoId) continue;
    const t = f.type.toLowerCase();
    if (f.isVector) {
      const dim = f.dimension && f.dimension > 0 ? Math.min(f.dimension, 16) : 4;
      sample[f.name] = generateUnitVector(f.dimension && f.dimension > 0 ? f.dimension : dim);
    } else if (t.includes('int')) {
      sample[f.name] = 1;
    } else if (t === 'float' || t === 'double') {
      sample[f.name] = 0.0;
    } else if (t === 'bool') {
      sample[f.name] = true;
    } else if (t === 'json') {
      sample[f.name] = {};
    } else if (t === 'array') {
      sample[f.name] = [];
    } else {
      sample[f.name] = '';
    }
  }
  return JSON.stringify([sample], null, 2);
}

export const MilvusWorkspace: React.FC<WorkspaceProps> = ({
  connectionId,
  database,
  collection,
  initialSubTab = 'browse',
  onCollectionChanged,
  onCollectionDropped,
}) => {
  const [subTab, setSubTab] = useState<'browse' | 'search' | 'schema'>(initialSubTab);
  const [detail, setDetail] = useState<MilvusCollectionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState('');

  // Browse state
  const [filterExpr, setFilterExpr] = useState('');
  const [partition, setPartition] = useState('');
  const [limit, setLimit] = useState(50);
  const [page, setPage] = useState(1);
  const [includeVectors, setIncludeVectors] = useState(false);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [browseDuration, setBrowseDuration] = useState<number | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState('');
  const [selectedPks, setSelectedPks] = useState<Array<string | number>>([]);

  // Vector Search state
  const [annsField, setAnnsField] = useState('');
  const [vectorText, setVectorText] = useState('');
  const [topK, setTopK] = useState(10);
  const [searchFilter, setSearchFilter] = useState('');
  const [searchPartition, setSearchPartition] = useState('');
  const [searchIncludeVectors, setSearchIncludeVectors] = useState(false);
  const [searchParamsText, setSearchParamsText] = useState('');
  const [searchRows, setSearchRows] = useState<Array<Record<string, unknown>>>([]);
  const [searchDuration, setSearchDuration] = useState<number | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');

  // Modals
  const [inspectCell, setInspectCell] = useState<{ field: string; value: unknown } | null>(null);
  const [copiedInspect, setCopiedInspect] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [insertJson, setInsertJson] = useState('');
  const [insertUpsert, setInsertUpsert] = useState(false);
  const [insertBusy, setInsertBusy] = useState(false);
  const [insertError, setInsertError] = useState('');
  const [showRawSchema, setShowRawSchema] = useState(false);

  const loadDetail = useCallback(async () => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const res = await api.milvusCollectionInfo(connectionId, database, collection);
      setDetail(res.collection);
      if (res.collection.vectorFields.length > 0) {
        setAnnsField((prev) =>
          prev && res.collection.vectorFields.includes(prev) ? prev : res.collection.vectorFields[0],
        );
      }
      return res.collection;
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '读取 Milvus 集合元信息失败');
      return null;
    } finally {
      setDetailLoading(false);
    }
  }, [connectionId, database, collection]);

  const computeOutputFields = (colDetail: MilvusCollectionDetail | null, withVec: boolean): string[] | undefined => {
    if (!colDetail || withVec) return ['*'];
    const scalars = colDetail.fields.filter((f) => !f.isVector).map((f) => f.name);
    if (colDetail.enableDynamicField) {
      return scalars.length > 0 ? [...scalars] : ['*'];
    }
    return scalars.length > 0 ? scalars : ['*'];
  };

  const runBrowseQuery = useCallback(
    async (colDetail: MilvusCollectionDetail | null, targetPage = page) => {
      setBrowseLoading(true);
      setBrowseError('');
      setSelectedPks([]);
      try {
        const res = await api.milvusQueryEntities(connectionId, {
          database,
          collectionName: collection,
          filter: filterExpr.trim(),
          outputFields: computeOutputFields(colDetail, includeVectors),
          partitionNames: partition ? [partition] : undefined,
          limit,
          offset: (targetPage - 1) * limit,
        });
        setRows(res.rows || []);
        setBrowseDuration(res.durationMs);
      } catch (err) {
        setBrowseError(err instanceof ApiError ? err.message : '查询实体失败');
        setRows([]);
      } finally {
        setBrowseLoading(false);
      }
    },
    [connectionId, database, collection, filterExpr, includeVectors, partition, limit, page],
  );

  useEffect(() => {
    let active = true;
    void loadDetail().then((d) => {
      if (!active || !d) return;
      if (d.loadState === 'Loaded' || d.loadState === '') {
        void runBrowseQuery(d, 1);
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, database, collection]);

  const handleLoadOrRelease = async (mode: 'load' | 'release') => {
    setActionBusy(true);
    setNotice('');
    setDetailError('');
    try {
      if (mode === 'load') {
        await api.milvusLoadCollection(connectionId, database, collection);
        setNotice('集合已加载到内存 (Loaded)');
      } else {
        await api.milvusReleaseCollection(connectionId, database, collection);
        setNotice('集合已从内存释放 (Released)');
      }
      const d = await loadDetail();
      onCollectionChanged?.();
      if (mode === 'load' && d) {
        void runBrowseQuery(d, 1);
      }
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDropCollection = async () => {
    if (!window.confirm(`确定要永久删除 Milvus 集合「${collection}」吗？此操作不可恢复！`)) {
      return;
    }
    setActionBusy(true);
    setDetailError('');
    try {
      await api.milvusDropCollection(connectionId, database, collection);
      onCollectionChanged?.();
      onCollectionDropped?.();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '删除集合失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!detail?.primaryField || selectedPks.length === 0) return;
    const pkField = detail.fields.find((f) => f.name === detail.primaryField);
    const isStringPK = pkField?.type.toLowerCase().includes('char') || pkField?.type.toLowerCase().includes('string');
    const exprList = selectedPks
      .map((pk) => (isStringPK ? `"${String(pk).replace(/"/g, '\\"')}"` : String(pk)))
      .join(', ');
    const expr = `${detail.primaryField} in [${exprList}]`;
    if (!window.confirm(`确定删除选中的 ${selectedPks.length} 条实体吗？\nFilter: ${expr}`)) {
      return;
    }
    setBrowseLoading(true);
    setBrowseError('');
    try {
      await api.milvusDeleteEntities(connectionId, {
        database,
        collectionName: collection,
        partitionName: partition || undefined,
        filter: expr,
      });
      setNotice(`已删除 ${selectedPks.length} 条实体`);
      setSelectedPks([]);
      const d = await loadDetail();
      await runBrowseQuery(d ?? detail, page);
      onCollectionChanged?.();
    } catch (err) {
      setBrowseError(err instanceof ApiError ? err.message : '删除实体失败');
    } finally {
      setBrowseLoading(false);
    }
  };

  const handleVectorSearch = async () => {
    setSearchError('');
    const parsed = parseVectorInput(vectorText);
    if (!parsed.ok) {
      setSearchError(parsed.error);
      return;
    }
    let extraParams: Record<string, unknown> | undefined;
    if (searchParamsText.trim()) {
      try {
        extraParams = JSON.parse(searchParamsText.trim()) as Record<string, unknown>;
      } catch {
        setSearchError('searchParams 必须是合法 JSON 对象，例如 {"params": {"ef": 64}}');
        return;
      }
    }

    setSearchLoading(true);
    try {
      const res = await api.milvusSearchEntities(connectionId, {
        database,
        collectionName: collection,
        annsField: annsField || undefined,
        vector: parsed.vec,
        limit: topK,
        filter: searchFilter.trim() || undefined,
        outputFields: computeOutputFields(detail, searchIncludeVectors),
        partitionNames: searchPartition ? [searchPartition] : undefined,
        searchParams: extraParams,
      });
      setSearchRows(res.rows || []);
      setSearchDuration(res.durationMs);
    } catch (err) {
      setSearchError(err instanceof ApiError ? err.message : '向量检索失败');
      setSearchRows([]);
    } finally {
      setSearchLoading(false);
    }
  };

  const handleOpenInsert = () => {
    setInsertError('');
    if (detail) {
      setInsertJson(buildInsertTemplate(detail));
    } else {
      setInsertJson('[\n  {}\n]');
    }
    setInsertOpen(true);
  };

  const handleSubmitInsert = async () => {
    setInsertError('');
    let parsed: unknown;
    try {
      parsed = JSON.parse(insertJson);
    } catch (err) {
      setInsertError(`JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const dataArr = Array.isArray(parsed) ? parsed : [parsed];
    if (dataArr.length === 0 || !dataArr.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
      setInsertError('请输入 JSON 对象或 JSON 对象数组');
      return;
    }

    setInsertBusy(true);
    try {
      const res = await api.milvusInsertEntities(connectionId, {
        database,
        collectionName: collection,
        partitionName: partition || undefined,
        upsert: insertUpsert,
        data: dataArr as Array<Record<string, unknown>>,
      });
      setInsertOpen(false);
      setNotice(`已${insertUpsert ? '更新/插入' : '插入'} ${res.affectedRows} 条实体`);
      const d = await loadDetail();
      await runBrowseQuery(d ?? detail, 1);
      setPage(1);
      onCollectionChanged?.();
    } catch (err) {
      setInsertError(err instanceof ApiError ? err.message : '写入实体失败');
    } finally {
      setInsertBusy(false);
    }
  };

  const activeVectorFieldMeta: MilvusFieldInfo | undefined = useMemo(
    () => detail?.fields.find((f) => f.name === annsField) || detail?.fields.find((f) => f.isVector),
    [detail, annsField],
  );

  const parsedVectorDim = useMemo(() => {
    if (!vectorText.trim()) return 0;
    const p = parseVectorInput(vectorText);
    return p.ok ? p.vec.length : -1;
  }, [vectorText]);

  const deriveColumns = (dataRows: Array<Record<string, unknown>>, prioritizeDistance = false): string[] => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const add = (k: string) => {
      if (!seen.has(k)) {
        seen.add(k);
        ordered.push(k);
      }
    };
    if (prioritizeDistance) {
      add('distance');
    }
    if (detail?.primaryField) {
      add(detail.primaryField);
    }
    if (detail) {
      for (const f of detail.fields) {
        if (!f.isVector || (prioritizeDistance ? searchIncludeVectors : includeVectors)) {
          add(f.name);
        }
      }
    }
    for (const r of dataRows) {
      for (const k of Object.keys(r)) {
        add(k);
      }
    }
    return ordered;
  };

  const browseColumns = useMemo(
    () => deriveColumns(rows, false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, detail, includeVectors],
  );
  const searchColumns = useMemo(
    () => deriveColumns(searchRows, true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchRows, detail, searchIncludeVectors],
  );

  const renderCell = (colName: string, val: unknown) => {
    if (val === null || val === undefined) {
      return <span className="italic text-content-subtle">NULL</span>;
    }
    if (colName === 'distance' && typeof val === 'number') {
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
          onClick={() => setInspectCell({ field: colName, value: val })}
          className="inline-flex items-center gap-1 rounded border border-violet-500/35 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10.5px] text-violet-300 hover:bg-violet-500/20"
          title="点击查看完整向量或用此向量检索"
        >
          <span>{formatVectorPreview(val)}</span>
        </button>
      );
    }
    if (typeof val === 'object') {
      const s = JSON.stringify(val);
      return (
        <button
          type="button"
          onClick={() => setInspectCell({ field: colName, value: val })}
          className="max-w-[260px] truncate font-mono text-[11px] text-sky-400 hover:underline text-left"
          title="点击查看完整 JSON"
        >
          {s}
        </button>
      );
    }
    const str = String(val);
    if (str.length > 90) {
      return (
        <button
          type="button"
          onClick={() => setInspectCell({ field: colName, value: str })}
          className="max-w-[300px] truncate text-left hover:text-accent"
          title="点击查看完整内容"
        >
          {str}
        </button>
      );
    }
    return <span className="break-all">{str}</span>;
  };

  const isLoaded = detail?.loadState === 'Loaded';

  return (
    <div className="flex h-full flex-col bg-surface-base text-content select-text">
      {/* Top Collection Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-violet-500/15 text-violet-400">
            <Layers className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-semibold text-strong">{collection}</span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-300">
                {database || 'default'}
              </span>
              {detail && (
                <>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                      isLoaded
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                        : 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${isLoaded ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                    {isLoaded ? '已加载 (Loaded)' : detail.loadState || '未加载'}
                  </span>
                  <span className="rounded bg-slate-800/80 px-2 py-0.5 font-mono text-[10.5px] text-slate-300">
                    {detail.rowCount.toLocaleString()} 条实体
                  </span>
                  {detail.enableDynamicField && (
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-400">
                      动态字段
                    </span>
                  )}
                </>
              )}
            </div>
            {detail?.description && (
              <div className="mt-0.5 truncate text-[11px] text-content-muted">{detail.description}</div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {detail && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleLoadOrRelease(isLoaded ? 'release' : 'load')}
              className="apple-btn-secondary px-2.5 py-1 text-xs"
              title={isLoaded ? '从内存中释放该集合' : '加载集合到内存以启用查询与向量检索'}
            >
              {actionBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : isLoaded ? (
                <Download className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Upload className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span>{isLoaded ? '释放 (Release)' : '加载 (Load)'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={detailLoading}
            onClick={() => void loadDetail()}
            className="apple-btn-secondary px-2.5 py-1 text-xs"
            title="刷新集合状态与结构"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${detailLoading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handleDropCollection()}
            className="apple-btn-danger px-2.5 py-1 text-xs"
            title="永久删除此集合"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除集合</span>
          </button>
        </div>
      </div>

      {/* Sub-tab Bar */}
      <div className="flex items-center justify-between border-b border-interaction/[0.08] bg-surface-panel/60 px-4">
        <div className="flex items-center gap-1">
          {[
            { id: 'browse', label: '数据浏览 & Filter', icon: Table2 },
            { id: 'search', label: '向量相似度检索', icon: Search },
            { id: 'schema', label: 'Schema 与索引', icon: Database },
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

      {detailError && (
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{detailError}</span>
        </div>
      )}

      {/* Not-loaded hint banner */}
      {detail && !isLoaded && subTab !== 'schema' && (
        <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>该集合当前未加载到内存（{detail.loadState || 'NotLoaded'}），Milvus 需要先 Load 后才能查询或检索向量。</span>
          </div>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handleLoadOrRelease('load')}
            className="rounded-md bg-amber-600 px-3 py-1 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-50"
          >
            立即加载 (Load)
          </button>
        </div>
      )}

      {/* SUB-TAB 1: BROWSE & FILTER */}
      {subTab === 'browse' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Filter Toolbar */}
          <div className="flex flex-wrap items-center gap-2 border-b border-interaction/[0.08] bg-surface-panel/40 px-4 py-2.5 text-xs">
            <div className="flex min-w-[260px] flex-1 items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 focus-within:border-violet-500">
              <span className="shrink-0 font-mono text-[11px] font-semibold text-violet-400">filter:</span>
              <input
                type="text"
                value={filterExpr}
                onChange={(e) => setFilterExpr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPage(1);
                    void runBrowseQuery(detail, 1);
                  }
                }}
                placeholder='留空查全量，例如：id > 0 或 category == "doc"'
                className="w-full bg-transparent font-mono text-xs text-strong outline-none placeholder:text-content-subtle"
              />
            </div>

            {detail && detail.partitions.length > 1 && (
              <select
                value={partition}
                onChange={(e) => setPartition(e.target.value)}
                className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 text-xs text-strong outline-none"
                title="按 Partition 过滤"
              >
                <option value="">全部分区</option>
                {detail.partitions.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}

            <select
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
                setPage(1);
              }}
              className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1.5 text-xs text-strong outline-none"
            >
              {[20, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  每页 {n} 条
                </option>
              ))}
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-content-muted">
              <input
                type="checkbox"
                checked={includeVectors}
                onChange={(e) => setIncludeVectors(e.target.checked)}
                className="rounded"
              />
              <span>包含向量</span>
            </label>

            <button
              type="button"
              disabled={browseLoading}
              onClick={() => {
                setPage(1);
                void runBrowseQuery(detail, 1);
              }}
              className="apple-btn-primary px-3 py-1.5 text-xs"
            >
              {browseLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              <span>查询</span>
            </button>

            <button
              type="button"
              onClick={handleOpenInsert}
              className="apple-btn-secondary px-2.5 py-1.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5 text-emerald-400" />
              <span>插入实体</span>
            </button>

            {selectedPks.length > 0 && (
              <button
                type="button"
                onClick={() => void handleDeleteSelected()}
                className="apple-btn-danger px-2.5 py-1.5 text-xs"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除选中 ({selectedPks.length})</span>
              </button>
            )}
          </div>

          {browseError && (
            <div className="mx-4 mt-2.5 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {browseError}
            </div>
          )}

          {/* Data Grid */}
          <div className="min-h-0 flex-1 overflow-auto">
            {browseLoading && rows.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-20 text-xs text-content-muted">
                <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
                <span>正在查询 Milvus 实体...</span>
              </div>
            ) : rows.length === 0 ? (
              <div className="py-20 text-center text-xs text-content-muted">
                暂无匹配数据（可调整上方 filter 表达式后点击「查询」）
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface-panel shadow-xs">
                  <tr className="border-b border-interaction/[0.1] text-content-caption">
                    {detail?.primaryField && (
                      <th className="w-9 px-3 py-2 text-center">
                        <input
                          type="checkbox"
                          checked={rows.length > 0 && selectedPks.length === rows.length}
                          onChange={(e) => {
                            if (e.target.checked && detail.primaryField) {
                              const pks = rows
                                .map((r) => r[detail.primaryField!])
                                .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number');
                              setSelectedPks(pks);
                            } else {
                              setSelectedPks([]);
                            }
                          }}
                        />
                      </th>
                    )}
                    <th className="w-10 px-2 py-2 font-mono text-[11px] text-content-subtle">#</th>
                    {browseColumns.map((col) => {
                      const fMeta = detail?.fields.find((f) => f.name === col);
                      return (
                        <th key={col} className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-strong">
                          <span>{col}</span>
                          {fMeta && (
                            <span className="ml-1.5 text-[10px] font-normal text-content-muted">
                              {fMeta.dimension ? `${fMeta.type}(${fMeta.dimension})` : fMeta.type}
                            </span>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-interaction/[0.06]">
                  {rows.map((row, idx) => {
                    const pkVal = detail?.primaryField ? row[detail.primaryField] : undefined;
                    const pkChecked =
                      (typeof pkVal === 'string' || typeof pkVal === 'number') && selectedPks.includes(pkVal);
                    return (
                      <tr key={idx} className="hover:bg-interaction/[0.04]">
                        {detail?.primaryField && (
                          <td className="px-3 py-2 text-center">
                            {(typeof pkVal === 'string' || typeof pkVal === 'number') && (
                              <input
                                type="checkbox"
                                checked={pkChecked}
                                onChange={(e) => {
                                  setSelectedPks((prev) =>
                                    e.target.checked ? [...prev, pkVal] : prev.filter((x) => x !== pkVal),
                                  );
                                }}
                              />
                            )}
                          </td>
                        )}
                        <td className="px-2 py-2 font-mono text-[11px] text-content-subtle">
                          {(page - 1) * limit + idx + 1}
                        </td>
                        {browseColumns.map((col) => (
                          <td key={col} className="max-w-[340px] px-3 py-2 align-top font-mono text-[11.5px]">
                            {renderCell(col, row[col])}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination Footer */}
          <div className="flex items-center justify-between border-t border-interaction/[0.08] bg-surface-panel px-4 py-2 text-xs text-content-muted">
            <div>
              本页返回 <span className="font-mono font-semibold text-strong">{rows.length}</span> 条
              {browseDuration !== null && (
                <span className="ml-2 font-mono text-[11px]">耗时 {browseDuration} ms</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || browseLoading}
                onClick={() => {
                  const next = Math.max(1, page - 1);
                  setPage(next);
                  void runBrowseQuery(detail, next);
                }}
                className="apple-btn-secondary px-2 py-1 text-xs"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                上一页
              </button>
              <span className="font-mono text-xs text-strong">第 {page} 页</span>
              <button
                type="button"
                disabled={rows.length < limit || browseLoading}
                onClick={() => {
                  const next = page + 1;
                  setPage(next);
                  void runBrowseQuery(detail, next);
                }}
                className="apple-btn-secondary px-2 py-1 text-xs"
              >
                下一页
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: VECTOR SIMILARITY SEARCH */}
      {subTab === 'search' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-2.5 border-b border-interaction/[0.08] bg-surface-panel/40 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <label className="text-content-muted">向量字段:</label>
                <select
                  value={annsField}
                  onChange={(e) => setAnnsField(e.target.value)}
                  className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1 font-mono text-xs text-strong outline-none"
                >
                  {(detail?.vectorFields || []).map((vf) => {
                    const fm = detail?.fields.find((f) => f.name === vf);
                    return (
                      <option key={vf} value={vf}>
                        {vf} {fm?.dimension ? `(${fm.dimension}d)` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <label className="text-content-muted">Top-K:</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={topK}
                  onChange={(e) => setTopK(Math.max(1, Number(e.target.value) || 10))}
                  className="w-20 rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1 font-mono text-xs text-strong outline-none"
                />
              </div>

              {detail && detail.partitions.length > 1 && (
                <select
                  value={searchPartition}
                  onChange={(e) => setSearchPartition(e.target.value)}
                  className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2 py-1 text-xs text-strong outline-none"
                >
                  <option value="">全部分区</option>
                  {detail.partitions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              )}

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-content-muted">
                <input
                  type="checkbox"
                  checked={searchIncludeVectors}
                  onChange={(e) => setSearchIncludeVectors(e.target.checked)}
                />
                <span>返回向量列</span>
              </label>

              {activeVectorFieldMeta?.dimension ? (
                <button
                  type="button"
                  onClick={() => setVectorText(JSON.stringify(generateUnitVector(activeVectorFieldMeta.dimension!)))}
                  className="apple-btn-secondary ml-auto px-2.5 py-1 text-xs"
                  title="生成与该字段维度一致的随机归一化向量，便于快速验证检索"
                >
                  <Dices className="h-3.5 w-3.5 text-violet-400" />
                  <span>生成 {activeVectorFieldMeta.dimension}d 随机测试向量</span>
                </button>
              ) : null}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-content-muted">
                <span>查询向量（JSON 数组或逗号分隔浮点序列）</span>
                {activeVectorFieldMeta?.dimension ? (
                  <span
                    className={`font-mono ${
                      parsedVectorDim === activeVectorFieldMeta.dimension
                        ? 'text-emerald-400'
                        : parsedVectorDim !== 0
                        ? 'text-amber-400'
                        : ''
                    }`}
                  >
                    当前维度: {parsedVectorDim < 0 ? '格式错误' : parsedVectorDim} / 目标维度:{' '}
                    {activeVectorFieldMeta.dimension}
                  </span>
                ) : null}
              </div>
              <textarea
                rows={3}
                value={vectorText}
                onChange={(e) => setVectorText(e.target.value)}
                placeholder="例如：[0.0123, -0.0456, 0.0789, ...]"
                className="w-full resize-y rounded-lg border border-interaction/[0.14] bg-surface-base p-2.5 font-mono text-xs text-strong outline-none focus:border-violet-500"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder='可选标量过滤 filter，如：category == "tech" and year >= 2024'
                className="rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 font-mono text-xs text-strong outline-none focus:border-violet-500"
              />
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={searchParamsText}
                  onChange={(e) => setSearchParamsText(e.target.value)}
                  placeholder='可选 searchParams JSON，如：{"params":{"ef":64}}'
                  className="min-w-0 flex-1 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1.5 font-mono text-xs text-strong outline-none focus:border-violet-500"
                />
                <button
                  type="button"
                  disabled={searchLoading}
                  onClick={() => void handleVectorSearch()}
                  className="apple-btn-primary shrink-0 px-4 py-1.5 text-xs"
                >
                  {searchLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>执行 Top-{topK} 检索</span>
                </button>
              </div>
            </div>

            {searchError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                {searchError}
              </div>
            )}
          </div>

          {/* Search Results */}
          <div className="min-h-0 flex-1 overflow-auto">
            {searchRows.length === 0 ? (
              <div className="py-16 text-center text-xs text-content-muted">
                粘贴查询向量（或点击右上角「生成随机测试向量」）后点击「执行检索」查看 Top-K 结果
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface-panel shadow-xs">
                  <tr className="border-b border-interaction/[0.1] text-content-caption">
                    <th className="w-12 px-3 py-2 font-mono text-[11px]">Rank</th>
                    {searchColumns.map((col) => (
                      <th key={col} className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-strong">
                        {col === 'distance' ? 'distance (相似度/距离)' : col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-interaction/[0.06]">
                  {searchRows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-interaction/[0.04]">
                      <td className="px-3 py-2 font-mono text-[11px] font-semibold text-violet-400">#{idx + 1}</td>
                      {searchColumns.map((col) => (
                        <td key={col} className="max-w-[340px] px-3 py-2 align-top font-mono text-[11.5px]">
                          {renderCell(col, row[col])}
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
              命中 <span className="font-mono font-semibold text-strong">{searchRows.length}</span> 条相似记录 · 耗时{' '}
              <span className="font-mono">{searchDuration} ms</span>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: SCHEMA & INDEXES */}
      {subTab === 'schema' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5">
          {detailLoading && !detail ? (
            <div className="flex items-center justify-center gap-2 py-20 text-xs text-content-muted">
              <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
              <span>正在加载 Schema 与索引信息...</span>
            </div>
          ) : detail ? (
            <>
              {/* Fields Table */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-strong">字段定义 (Fields · {detail.fields.length})</h3>
                  <span className="text-[11px] text-content-muted">
                    Shards: {detail.shardsNum || 1} · AutoID: {detail.autoId ? '开启' : '关闭'} · 动态字段:{' '}
                    {detail.enableDynamicField ? '开启' : '关闭'}
                  </span>
                </div>
                <div className="overflow-x-auto rounded-lg border border-interaction/[0.1] bg-surface-panel/60">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-interaction/[0.1] bg-slate-800/60 text-content-caption">
                        <th className="px-3 py-2 font-semibold">字段名</th>
                        <th className="px-3 py-2 font-semibold">数据类型</th>
                        <th className="px-3 py-2 font-semibold">维度 / 长度</th>
                        <th className="px-3 py-2 font-semibold">属性</th>
                        <th className="px-3 py-2 font-semibold">说明</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-interaction/[0.06]">
                      {detail.fields.map((f) => (
                        <tr key={f.name} className="hover:bg-interaction/[0.04]">
                          <td className="px-3 py-2 font-mono font-medium text-strong">{f.name}</td>
                          <td className="px-3 py-2 font-mono">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] ${
                                f.isVector
                                  ? 'bg-violet-500/15 text-violet-300'
                                  : 'bg-slate-800/80 text-slate-300'
                              }`}
                            >
                              {f.type}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-content-muted">
                            {f.dimension
                              ? `dim = ${f.dimension}`
                              : f.maxLength
                              ? `max_length = ${f.maxLength}`
                              : f.maxCapacity
                              ? `max_capacity = ${f.maxCapacity}`
                              : '—'}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {f.primaryKey && (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
                                  PK
                                </span>
                              )}
                              {f.autoId && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-400">
                                  AutoID
                                </span>
                              )}
                              {f.partitionKey && (
                                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-400">
                                  PartitionKey
                                </span>
                              )}
                              {f.nullable && (
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                  Nullable
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-content-muted">{f.description || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Indexes */}
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-strong">索引信息 (Indexes · {detail.indexes.length})</h3>
                {detail.indexes.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-interaction/[0.15] p-4 text-xs text-content-muted">
                    暂未检测到索引元数据
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {detail.indexes.map((idx, i) => (
                      <div
                        key={`${idx.indexName}-${i}`}
                        className="rounded-lg border border-interaction/[0.1] bg-surface-panel/70 p-3 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-strong">{idx.indexName}</span>
                          {idx.indexState && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-400">
                              {idx.indexState}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-content-muted">
                          <span>字段: <strong className="text-strong">{idx.fieldName || '—'}</strong></span>
                          {idx.indexType && <span>类型: <strong className="text-violet-300">{idx.indexType}</strong></span>}
                          {idx.metricType && <span>度量: <strong className="text-sky-400">{idx.metricType}</strong></span>}
                        </div>
                        {(idx.totalRows || idx.indexedRows) ? (
                          <div className="text-[11px] text-content-muted">
                            已索引: {idx.indexedRows ?? 0} / {idx.totalRows ?? 0} 行
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Partitions */}
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-strong">分区列表 (Partitions · {detail.partitions.length})</h3>
                <div className="flex flex-wrap gap-1.5">
                  {detail.partitions.map((p) => (
                    <span
                      key={p}
                      className="rounded-md border border-interaction/[0.12] bg-surface-panel px-2.5 py-1 font-mono text-xs text-strong"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </section>

              {/* Raw Schema JSON */}
              <section className="space-y-2">
                <button
                  type="button"
                  onClick={() => setShowRawSchema((v) => !v)}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  {showRawSchema ? '隐藏原始元信息 JSON' : '查看原始元信息 JSON'}
                </button>
                {showRawSchema && (
                  <pre className="max-h-72 overflow-auto rounded-lg border border-interaction/[0.1] bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                    {JSON.stringify(detail, null, 2)}
                  </pre>
                )}
              </section>
            </>
          ) : null}
        </div>
      )}

      {/* Inspect Cell / Vector Modal */}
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
              <div className="flex items-center gap-2 text-xs font-semibold text-strong">
                <span className="font-mono">{inspectCell.field}</span>
                {isVectorArray(inspectCell.value) && (
                  <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10.5px] text-violet-300">
                    {inspectCell.value.length} 维向量
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setInspectCell(null)}
                className="rounded p-1 text-content-muted hover:text-strong"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto bg-slate-950 p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-200 whitespace-pre-wrap break-all">
              {typeof inspectCell.value === 'string'
                ? inspectCell.value
                : JSON.stringify(inspectCell.value, null, 2)}
            </pre>
            <div className="flex items-center justify-end gap-2 border-t border-interaction/[0.1] px-4 py-2.5">
              {isVectorArray(inspectCell.value) && (
                <button
                  type="button"
                  onClick={() => {
                    if (detail?.vectorFields.includes(inspectCell.field)) {
                      setAnnsField(inspectCell.field);
                    }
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
                  const text =
                    typeof inspectCell.value === 'string'
                      ? inspectCell.value
                      : JSON.stringify(inspectCell.value);
                  void navigator.clipboard?.writeText(text);
                  setCopiedInspect(true);
                  setTimeout(() => setCopiedInspect(false), 1500);
                }}
                className="apple-btn-secondary px-3 py-1.5 text-xs"
              >
                {copiedInspect ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedInspect ? '已复制' : '复制内容'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Insert / Upsert Entity Modal */}
      {insertOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setInsertOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-interaction/[0.15] bg-surface-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-interaction/[0.1] px-4 py-3">
              <h3 className="text-xs font-semibold text-strong">向 {collection} 插入 / 更新实体 (JSON)</h3>
              <button
                type="button"
                onClick={() => setInsertOpen(false)}
                className="rounded p-1 text-content-muted hover:text-strong"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2.5 overflow-y-auto p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-content-muted">支持单条 JSON 对象或 JSON 对象数组（已按当前 Schema 生成模板）</span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-content-muted">
                  <input
                    type="checkbox"
                    checked={insertUpsert}
                    onChange={(e) => setInsertUpsert(e.target.checked)}
                  />
                  <span>使用 Upsert 模式</span>
                </label>
              </div>
              <textarea
                rows={12}
                value={insertJson}
                onChange={(e) => setInsertJson(e.target.value)}
                className="w-full rounded-lg border border-interaction/[0.15] bg-surface-base p-3 font-mono text-xs text-strong outline-none focus:border-violet-500"
              />
              {insertError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                  {insertError}
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-interaction/[0.1] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setInsertOpen(false)}
                className="apple-btn-secondary px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={insertBusy}
                onClick={() => void handleSubmitInsert()}
                className="apple-btn-primary px-4 py-1.5 text-xs"
              >
                {insertBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span>{insertUpsert ? '确认 Upsert' : '确认插入'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface CreateCollectionProps {
  connectionId: string;
  database: string;
  onCreated: (collectionName: string) => void;
}

export const MilvusCreateCollectionView: React.FC<CreateCollectionProps> = ({
  connectionId,
  database,
  onCreated,
}) => {
  const [mode, setMode] = useState<'quick' | 'json'>('quick');
  const [collectionName, setCollectionName] = useState('');
  const [dimension, setDimension] = useState(1024);
  const [metricType, setMetricType] = useState('COSINE');
  const [primaryFieldName, setPrimaryFieldName] = useState('id');
  const [vectorFieldName, setVectorFieldName] = useState('vector');
  const [idType, setIdType] = useState('Int64');
  const [autoID, setAutoID] = useState(true);
  const [customJson, setCustomJson] = useState(
    JSON.stringify(
      {
        collectionName: 'my_rag_collection',
        schema: {
          autoId: true,
          enableDynamicField: true,
          fields: [
            { fieldName: 'id', dataType: 'Int64', isPrimary: true },
            { fieldName: 'text', dataType: 'VarChar', elementTypeParams: { max_length: '2048' } },
            { fieldName: 'vector', dataType: 'FloatVector', elementTypeParams: { dim: '1024' } },
          ],
        },
        indexParams: [
          { fieldName: 'vector', indexName: 'idx_vector', metricType: 'COSINE', indexType: 'AUTOINDEX' },
        ],
      },
      null,
      2,
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'json') {
        const parsed = JSON.parse(customJson) as Record<string, unknown>;
        const name = String(parsed.collectionName || collectionName || '').trim();
        if (!name) {
          setError('JSON 中缺少 collectionName 字段');
          setBusy(false);
          return;
        }
        await api.milvusCreateCollection(connectionId, {
          database,
          collectionName: name,
          dimension,
          customPayload: parsed,
        });
        onCreated(name);
      } else {
        if (!collectionName.trim()) {
          setError('请输入集合名称');
          setBusy(false);
          return;
        }
        await api.milvusCreateCollection(connectionId, {
          database,
          collectionName: collectionName.trim(),
          dimension,
          metricType,
          primaryFieldName: primaryFieldName.trim() || 'id',
          vectorFieldName: vectorFieldName.trim() || 'vector',
          idType,
          autoID,
        });
        onCreated(collectionName.trim());
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : '创建集合失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-surface-base p-6 text-content">
      <div className="mx-auto max-w-2xl space-y-5 rounded-xl border border-interaction/[0.1] bg-surface-panel p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-400">
              <Layers className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-strong">新建 Milvus 集合 (Collection)</h2>
              <p className="text-[11.5px] text-content-muted">目标数据库：{database || 'default'}</p>
            </div>
          </div>

          <div className="apple-segmented">
            <button
              type="button"
              onClick={() => setMode('quick')}
              className={`apple-segmented-item text-xs ${mode === 'quick' ? 'apple-segmented-item-active' : ''}`}
            >
              快速建表
            </button>
            <button
              type="button"
              onClick={() => setMode('json')}
              className={`apple-segmented-item text-xs ${mode === 'json' ? 'apple-segmented-item-active' : ''}`}
            >
              自定义 JSON
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          {mode === 'quick' ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-content-caption">集合名称 (Collection Name)</label>
                  <input
                    type="text"
                    required
                    value={collectionName}
                    onChange={(e) => setCollectionName(e.target.value)}
                    placeholder="例如：kb_documents"
                    className="apple-input w-full font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-content-caption">向量维度 (Dimension)</label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={32768}
                    value={dimension}
                    onChange={(e) => setDimension(Number(e.target.value) || 1024)}
                    className="apple-input w-full font-mono text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-content-caption">距离度量 (Metric Type)</label>
                  <select
                    value={metricType}
                    onChange={(e) => setMetricType(e.target.value)}
                    className="apple-input w-full text-xs"
                  >
                    <option value="COSINE">COSINE (余弦相似度)</option>
                    <option value="IP">IP (内积)</option>
                    <option value="L2">L2 (欧氏距离)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-content-caption">主键字段名</label>
                  <input
                    type="text"
                    value={primaryFieldName}
                    onChange={(e) => setPrimaryFieldName(e.target.value)}
                    className="apple-input w-full font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-content-caption">向量字段名</label>
                  <input
                    type="text"
                    value={vectorFieldName}
                    onChange={(e) => setVectorFieldName(e.target.value)}
                    className="apple-input w-full font-mono text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 items-center">
                <div>
                  <label className="mb-1 block text-content-caption">主键类型</label>
                  <select
                    value={idType}
                    onChange={(e) => setIdType(e.target.value)}
                    className="apple-input w-full text-xs"
                  >
                    <option value="Int64">Int64</option>
                    <option value="VarChar">VarChar</option>
                  </select>
                </div>
                <label className="mt-4 inline-flex cursor-pointer items-center gap-2 text-xs text-content">
                  <input type="checkbox" checked={autoID} onChange={(e) => setAutoID(e.target.checked)} />
                  <span>主键自动生成 (AutoID)</span>
                </label>
              </div>

              <p className="rounded-lg border border-interaction/[0.08] bg-surface-base/70 p-2.5 text-[11.5px] leading-relaxed text-content-muted">
                快速建表会自动开启 <span className="font-mono text-strong">enableDynamicField</span> 并为向量字段创建默认{' '}
                <span className="font-mono text-strong">AUTOINDEX</span>，建完即可直接插入任意额外标量字段并进行向量检索。
              </p>
            </>
          ) : (
            <div>
              <label className="mb-1 block text-content-caption">
                Milvus RESTful API v2 <span className="font-mono">/v2/vectordb/collections/create</span> 请求体 JSON
              </label>
              <textarea
                rows={15}
                value={customJson}
                onChange={(e) => setCustomJson(e.target.value)}
                className="w-full rounded-lg border border-interaction/[0.14] bg-surface-base p-3 font-mono text-xs text-strong outline-none focus:border-violet-500"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button type="submit" disabled={busy} className="apple-btn-primary px-5 py-1.5 text-xs">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>创建集合</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
