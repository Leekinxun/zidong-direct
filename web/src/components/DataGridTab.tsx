import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  Download,
  Edit3,
  Filter,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { EngineType, FilterCondition, QueryResult, RowMutation } from '../types/db';
import { useDatabaseFontSize, useWheelFontZoom } from '../useWheelFontZoom';
import { ImportExportModal } from './ImportExportModal';

interface Props {
  connectionId: string;
  engine: EngineType;
  database: string;
  schema: string;
  table: string;
  onOpenDesign: () => void;
  onOpenSql: (initialSql: string) => void;
}

interface EditingCell {
  rowKey: string;
  colIndex: number;
  value: string;
  isNull: boolean;
}

interface SelectedCellCoord {
  rowIdx: number;
  colIdx: number;
}

export const DataGridTab: React.FC<Props> = ({
  connectionId,
  engine,
  database,
  schema,
  table,
  onOpenDesign,
  onOpenSql,
}) => {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [sortColumn, setSortColumn] = useState('');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC' | ''>('');
  const [filters, setFilters] = useState<FilterCondition[]>([]);
  const [appliedFilters, setAppliedFilters] = useState<FilterCondition[]>([]);
  const [filterBarOpen, setFilterBarOpen] = useState(false);
  const [showSqlBar, setShowSqlBar] = useState(false);

  const [result, setResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const [pendingUpdates, setPendingUpdates] = useState<Record<number, Record<string, unknown>>>({});
  const [pendingDeletes, setPendingDeletes] = useState<Record<number, boolean>>({});
  const [pendingInserts, setPendingInserts] = useState<Array<Record<string, unknown>>>([]);
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [selectedCell, setSelectedCell] = useState<SelectedCellCoord | null>(null);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set());
  const [rowContextMenu, setRowContextMenu] = useState<{ x: number; y: number; rowIdx: number; colIdx: number } | null>(null);
  const lastClickedRowRef = useRef<number | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const [ioModal, setIoModal] = useState<'export' | 'import' | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [fontSize, adjustFontSize] = useDatabaseFontSize();
  useWheelFontZoom(gridRef, adjustFontSize);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.queryTableData({
        connectionId,
        database,
        schema,
        table,
        page,
        pageSize,
        sortColumn,
        sortDir,
        filters: appliedFilters,
      });
      setResult(res);
      setPendingUpdates({});
      setPendingDeletes({});
      setPendingInserts([]);
      setEditingCell(null);
      setSelectedCell(null);
      setSelectedRows(new Set());
      lastClickedRowRef.current = null;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载表数据失败');
    } finally {
      setLoading(false);
    }
  }, [connectionId, database, schema, table, page, pageSize, sortColumn, sortDir, appliedFilters]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!rowContextMenu) return;
    const close = () => setRowContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [rowContextMenu]);

  const totalLoadedRows = result?.rows.length ?? 0;
  const allRowsSelected = totalLoadedRows > 0 && selectedRows.size === totalLoadedRows;
  const someRowsSelected = selectedRows.size > 0 && selectedRows.size < totalLoadedRows;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someRowsSelected;
    }
  }, [someRowsSelected]);

  const toggleSelectAllRows = () => {
    if (!result || result.rows.length === 0) return;
    if (allRowsSelected) {
      setSelectedRows(new Set());
    } else {
      const all = new Set<number>();
      for (let i = 0; i < result.rows.length; i++) all.add(i);
      setSelectedRows(all);
    }
  };

  const toggleRowSelection = (rowIdx: number, shiftKey = false) => {
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedRowRef.current !== null) {
        const start = Math.min(lastClickedRowRef.current, rowIdx);
        const end = Math.max(lastClickedRowRef.current, rowIdx);
        const shouldSelect = !prev.has(rowIdx);
        for (let i = start; i <= end; i++) {
          if (shouldSelect) next.add(i);
          else next.delete(i);
        }
      } else {
        if (next.has(rowIdx)) next.delete(rowIdx);
        else next.add(rowIdx);
      }
      return next;
    });
    lastClickedRowRef.current = rowIdx;
  };

  const pendingCount = useMemo(() => {
    return Object.keys(pendingUpdates).length + Object.keys(pendingDeletes).length + pendingInserts.length;
  }, [pendingUpdates, pendingDeletes, pendingInserts]);

  const handleSort = (colName: string) => {
    if (sortColumn !== colName) {
      setSortColumn(colName);
      setSortDir('ASC');
    } else if (sortDir === 'ASC') {
      setSortDir('DESC');
    } else {
      setSortColumn('');
      setSortDir('');
    }
    setPage(1);
  };

  const addFilter = () => {
    const firstCol = result?.columns[0]?.name || '';
    setFilterBarOpen(true);
    setFilters((prev) => [...prev, { column: firstCol, operator: '=', value: '' }]);
  };

  const handleApplyFilters = () => {
    setPage(1);
    setAppliedFilters(filters.filter((f) => f.column));
  };

  const handleClearFilters = () => {
    setFilters([]);
    setAppliedFilters([]);
    setPage(1);
  };

  const handleAddDraftRow = () => {
    if (!result) return;
    const blank: Record<string, unknown> = {};
    for (const col of result.columns) {
      blank[col.name] = null;
    }
    setPendingInserts((prev) => [...prev, blank]);
  };

  const handleToggleDeleteSelectedRow = () => {
    const targetIndices =
      selectedRows.size > 0
        ? Array.from(selectedRows)
        : selectedCell
        ? [selectedCell.rowIdx]
        : [];
    if (targetIndices.length === 0) return;
    setPendingDeletes((prev) => {
      const next = { ...prev };
      const allMarked = targetIndices.every((idx) => Boolean(next[idx]));
      for (const idx of targetIndices) {
        if (allMarked) delete next[idx];
        else next[idx] = true;
      }
      return next;
    });
  };

  const handleBatchDeleteNow = async (indices?: number[]) => {
    if (!result) return;
    const targetIndices = (indices && indices.length > 0 ? indices : Array.from(selectedRows)).filter(
      (idx) => idx >= 0 && idx < result.rows.length,
    );
    if (targetIndices.length === 0) return;

    const noPkWarn =
      !result.primaryKeys || result.primaryKeys.length === 0
        ? '\n注意：当前表未检测到主键，将按行内各列值匹配删除。'
        : '';
    if (!window.confirm(`确定要立即删除选中的 ${targetIndices.length} 条记录吗？此操作不可撤销。${noPkWarn}`)) {
      return;
    }

    const mutations: RowMutation[] = targetIndices.map((rowIdx) => ({
      type: 'delete',
      keys: buildRowKeys(result.rows[rowIdx]),
    }));

    setSaving(true);
    setError('');
    setStatusMsg('');
    try {
      const res = await api.mutateTableRows({
        connectionId,
        database,
        schema,
        table,
        mutations,
      });
      setStatusMsg(
        `批量删除成功：共删除 ${res.affectedRows} 行` + (res.warning ? `（${res.warning}）` : ''),
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '批量删除失败');
    } finally {
      setSaving(false);
    }
  };

  const startEditExisting = (rowIdx: number, colIdx: number) => {
    if (!result) return;
    const colName = result.columns[colIdx].name;
    const updated = pendingUpdates[rowIdx]?.[colName];
    const current = updated !== undefined ? updated : result.rows[rowIdx][colIdx];
    setEditingCell({
      rowKey: `row:${rowIdx}`,
      colIndex: colIdx,
      value: current === null || current === undefined ? '' : String(current),
      isNull: current === null || current === undefined,
    });
  };

  const startEditInsert = (insIdx: number, colIdx: number) => {
    if (!result) return;
    const colName = result.columns[colIdx].name;
    const current = pendingInserts[insIdx][colName];
    setEditingCell({
      rowKey: `ins:${insIdx}`,
      colIndex: colIdx,
      value: current === null || current === undefined ? '' : String(current),
      isNull: current === null || current === undefined,
    });
  };

  const commitCellEdit = (forceNull?: boolean) => {
    if (!editingCell || !result) return;
    const colName = result.columns[editingCell.colIndex].name;
    const finalVal: unknown = (forceNull ?? editingCell.isNull) ? null : editingCell.value;

    if (editingCell.rowKey.startsWith('row:')) {
      const rowIdx = Number(editingCell.rowKey.slice(4));
      const origVal = result.rows[rowIdx][editingCell.colIndex];
      const normalizedOrig = origVal === undefined ? null : origVal;

      setPendingUpdates((prev) => {
        const next = { ...prev };
        const rowEdits = { ...(next[rowIdx] || {}) };
        if (String(finalVal) === String(normalizedOrig) && (finalVal === null) === (normalizedOrig === null)) {
          delete rowEdits[colName];
        } else {
          rowEdits[colName] = finalVal;
        }
        if (Object.keys(rowEdits).length === 0) {
          delete next[rowIdx];
        } else {
          next[rowIdx] = rowEdits;
        }
        return next;
      });
    } else if (editingCell.rowKey.startsWith('ins:')) {
      const insIdx = Number(editingCell.rowKey.slice(4));
      setPendingInserts((prev) =>
        prev.map((row, idx) => (idx === insIdx ? { ...row, [colName]: finalVal } : row)),
      );
    }
    setEditingCell(null);
  };

  const buildRowKeys = (row: unknown[]): Record<string, unknown> => {
    if (!result) return {};
    const keys: Record<string, unknown> = {};
    const pkCols = result.primaryKeys || [];
    if (pkCols.length > 0) {
      for (const pk of pkCols) {
        const idx = result.columns.findIndex((c) => c.name === pk);
        if (idx >= 0) {
          keys[pk] = row[idx];
        }
      }
      return keys;
    }
    result.columns.forEach((col, idx) => {
      const val = row[idx];
      if (typeof val === 'string' && val.startsWith('[HEX')) return;
      keys[col.name] = val;
    });
    return keys;
  };

  const handleCommitMutations = async () => {
    if (!result || pendingCount === 0) return;
    const mutations: RowMutation[] = [];

    for (const insRow of pendingInserts) {
      const cleanValues: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(insRow)) {
        if (v !== null && v !== undefined) {
          cleanValues[k] = v;
        }
      }
      if (Object.keys(cleanValues).length > 0) {
        mutations.push({ type: 'insert', values: cleanValues });
      }
    }

    for (const [rowIdxStr, values] of Object.entries(pendingUpdates)) {
      const rowIdx = Number(rowIdxStr);
      if (pendingDeletes[rowIdx]) continue;
      mutations.push({
        type: 'update',
        keys: buildRowKeys(result.rows[rowIdx]),
        values,
      });
    }

    for (const [rowIdxStr, marked] of Object.entries(pendingDeletes)) {
      if (!marked) continue;
      const rowIdx = Number(rowIdxStr);
      mutations.push({
        type: 'delete',
        keys: buildRowKeys(result.rows[rowIdx]),
      });
    }

    if (mutations.length === 0) {
      setPendingInserts([]);
      return;
    }

    setSaving(true);
    setError('');
    setStatusMsg('');
    try {
      const res = await api.mutateTableRows({
        connectionId,
        database,
        schema,
        table,
        mutations,
      });
      setStatusMsg(
        `已应用修改：影响 ${res.affectedRows} 行` + (res.warning ? `（${res.warning}）` : ''),
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '提交修改失败');
    } finally {
      setSaving(false);
    }
  };

  const discardChanges = () => {
    setPendingUpdates({});
    setPendingDeletes({});
    setPendingInserts([]);
    setEditingCell(null);
  };

  const buildSelectSqlText = () => {
    const q = (ident: string) => {
      if (
        engine === 'mysql' ||
        engine === 'mariadb' ||
        engine === 'doris' ||
        engine === 'starrocks' ||
        engine === 'clickhouse' ||
        engine === 'tdengine'
      ) {
        return '`' + ident.replace(/`/g, '``') + '`';
      }
      if (engine === 'sqlserver') return '[' + ident.replace(/]/g, ']]') + ']';
      return '"' + ident.replace(/"/g, '""') + '"';
    };
    const target =
      engine === 'postgres' ||
      engine === 'kingbase' ||
      engine === 'sqlserver' ||
      engine === 'oracle' ||
      engine === 'dameng'
        ? schema
          ? `${q(schema)}.${q(table)}`
          : q(table)
        : q(table);
    if (result?.statement) return result.statement + ';';
    if (engine === 'sqlserver') return `SELECT TOP ${pageSize} * FROM ${target};`;
    if (engine === 'oracle') return `SELECT * FROM ${target} WHERE ROWNUM <= ${pageSize};`;
    return `SELECT * FROM ${target} LIMIT ${pageSize};`;
  };

  const totalCount = result?.totalCount ?? null;
  const totalPages = totalCount !== null ? Math.max(1, Math.ceil(totalCount / pageSize)) : null;
  const startRecord = result && result.rowCount > 0 ? (page - 1) * pageSize + 1 : 0;
  const endRecord = result ? (page - 1) * pageSize + result.rowCount : 0;

  return (
    <div className="flex h-full flex-col bg-slate-950 select-none">
      {/* Top Navicat-Style Table View Sub-Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (!filterBarOpen && filters.length === 0 && result?.columns[0]) {
                setFilters([{ column: result.columns[0].name, operator: '=', value: '' }]);
              }
              setFilterBarOpen((v) => !v);
            }}
            className={filterBarOpen || appliedFilters.length > 0 ? 'apple-btn-primary' : 'apple-btn-secondary'}
          >
            <Filter className="h-3.5 w-3.5" />
            筛选与排序 {appliedFilters.length > 0 ? `(${appliedFilters.length})` : ''}
          </button>

          <button
            type="button"
            onClick={() => setShowSqlBar((v) => !v)}
            className={showSqlBar ? 'apple-btn-primary' : 'apple-btn-secondary'}
          >
            <Code2 className="h-3.5 w-3.5" />
            SQL 预览
          </button>

          {selectedRows.size > 0 && (
            <div className="flex items-center gap-1.5 pl-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleBatchDeleteNow()}
                className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
                title="立即从数据库删除所有勾选的记录"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                删除选中 ({selectedRows.size})
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleToggleDeleteSelectedRow}
                className="apple-btn-secondary"
                title="将勾选行标记为待删除，稍后与其他修改一并应用"
              >
                <Minus className="h-3.5 w-3.5 text-rose-400" />
                标记删除
              </button>
              <button
                type="button"
                onClick={() => setSelectedRows(new Set())}
                className="apple-btn-secondary"
                title="清空当前勾选"
              >
                取消选择
              </button>
            </div>
          )}

          {pendingCount > 0 && (
            <div className="flex items-center gap-1.5 pl-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCommitMutations()}
                className="apple-btn-success"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                应用修改 ({pendingCount})
              </button>
              <button
                type="button"
                onClick={discardChanges}
                className="apple-btn-secondary"
              >
                <X className="h-3.5 w-3.5 text-icon-orange" />
                放弃
              </button>
            </div>
          )}
        </div>

        {/* Right Side View Switchers: Import / Export / Open in Query / Switch to Design View */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setIoModal('import')}
            className="apple-btn-secondary"
          >
            <Upload className="h-3.5 w-3.5 text-icon-purple" />
            导入
          </button>
          <button
            type="button"
            onClick={() => setIoModal('export')}
            className="apple-btn-secondary"
          >
            <Download className="h-3.5 w-3.5 text-icon-green" />
            导出
          </button>
          <button
            type="button"
            onClick={() => onOpenSql(buildSelectSqlText())}
            className="apple-btn-secondary"
            title="在 SQL 查询窗口中打开当前表查询"
          >
            <Terminal className="h-3.5 w-3.5 text-icon-green" />
            新建查询
          </button>
          <button
            type="button"
            onClick={onOpenDesign}
            className="apple-btn-secondary"
            title="切换到表结构设计器"
          >
            <Edit3 className="h-3.5 w-3.5 text-icon-orange" />
            设计表
          </button>
        </div>
      </div>

      {/* Live SQL Preview Bar */}
      {showSqlBar && (
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-sky-300 select-text">
          <span className="truncate">{buildSelectSqlText()}</span>
          <button
            type="button"
            onClick={() => onOpenSql(buildSelectSqlText())}
            className="ml-2 shrink-0 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
          >
            在查询编辑器打开
          </button>
        </div>
      )}

      {/* Navicat Filter Builder Bar */}
      {filterBarOpen && (
        <div className="space-y-1.5 border-b border-slate-800 bg-slate-900/60 px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>字段筛选条件（参数化安全绑定）</span>
            <button
              type="button"
              onClick={addFilter}
              className="flex items-center gap-1 text-sky-400 hover:text-sky-300"
            >
              <Plus className="h-3 w-3" /> 添加条件
            </button>
          </div>
          {filters.map((f, idx) => (
            <div key={idx} className="flex flex-wrap items-center gap-2">
              <select
                value={f.column}
                onChange={(e) =>
                  setFilters((prev) => prev.map((it, i) => (i === idx ? { ...it, column: e.target.value } : it)))
                }
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100"
              >
                {(result?.columns || []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={f.operator}
                onChange={(e) =>
                  setFilters((prev) => prev.map((it, i) => (i === idx ? { ...it, operator: e.target.value } : it)))
                }
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100"
              >
                <option value="=">= (等于)</option>
                <option value="!=">!= (不等于)</option>
                <option value="LIKE">LIKE (包含匹配)</option>
                <option value=">">&gt; (大于)</option>
                <option value=">=">&gt;= (大于等于)</option>
                <option value="<">&lt; (小于)</option>
                <option value="<=">&lt;= (小于等于)</option>
                <option value="IS NULL">IS NULL (为空)</option>
                <option value="IS NOT NULL">IS NOT NULL (非空)</option>
              </select>
              {f.operator !== 'IS NULL' && f.operator !== 'IS NOT NULL' && (
                <input
                  type="text"
                  placeholder="输入筛选值，按回车应用..."
                  value={f.value}
                  onChange={(e) =>
                    setFilters((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleApplyFilters();
                  }}
                  className="w-56 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 outline-none focus:border-indigo-500"
                />
              )}
              <button
                type="button"
                onClick={() => setFilters((prev) => prev.filter((_, i) => i !== idx))}
                className="text-xs text-slate-400 hover:text-rose-400"
              >
                移除
              </button>
            </div>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleApplyFilters}
              className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-on-accent hover:bg-indigo-500"
            >
              应用筛选
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              className="rounded border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              清除条件
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="border-b border-rose-800 bg-rose-950/70 px-3 py-1.5 text-xs text-rose-200">{error}</div>
      )}
      {statusMsg && (
        <div className="flex items-center justify-between border-b border-emerald-800 bg-emerald-950/60 px-3 py-1.5 text-xs text-emerald-200">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="text-emerald-300 hover:text-strong">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Spreadsheet Data Grid */}
      <div ref={gridRef} className="flex-1 overflow-auto select-text">
        {loading && !result ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-400" /> 正在查询表数据...
          </div>
        ) : result ? (
          <table className="w-full border-collapse text-left" style={{ fontSize }}>
            <thead className="sticky top-0 z-10 bg-slate-900">
              <tr>
                <th className="w-10 border-b border-r border-slate-800 px-2 py-2.5 text-center">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    checked={allRowsSelected}
                    disabled={totalLoadedRows === 0}
                    onChange={toggleSelectAllRows}
                    aria-label="全选当前页"
                    title={allRowsSelected ? '取消全选当前页' : '全选当前页（支持按住 Shift 区间多选）'}
                    className="h-3.5 w-3.5 cursor-pointer accent-indigo-500 align-middle"
                  />
                </th>
                <th className="w-12 border-b border-r border-slate-800 px-2 py-2.5 text-center font-mono text-[0.85em] text-slate-500">
                  #
                </th>
                {result.columns.map((col) => {
                  const isPK = (result.primaryKeys || []).includes(col.name);
                  return (
                    <th
                      key={col.name}
                      onClick={() => handleSort(col.name)}
                      className="cursor-pointer select-none whitespace-nowrap border-b border-r border-slate-800 px-3.5 py-2.5 font-medium text-slate-200 hover:bg-slate-800"
                      title="点击按此列排序"
                    >
                      <div className="flex items-center gap-1.5">
                        <span>{col.name}</span>
                        {isPK && (
                          <span className="rounded bg-amber-900/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-300">
                            PK
                          </span>
                        )}
                        {sortColumn === col.name &&
                          (sortDir === 'ASC' ? (
                            <ArrowUp className="h-3.5 w-3.5 text-indigo-400" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5 text-indigo-400" />
                          ))}
                      </div>
                      {col.type && <div className="mt-0.5 text-[0.85em] font-normal text-slate-400">{col.type}</div>}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {/* Pending inserts */}
              {pendingInserts.map((insRow, insIdx) => (
                <tr key={`ins-${insIdx}`} className="bg-emerald-950/35">
                  <td className="border-b border-r border-slate-800 px-2 py-2 text-center text-[10px] font-semibold text-emerald-400">
                    NEW
                  </td>
                  <td className="border-b border-r border-slate-800 px-2 py-2 text-center">
                    <button
                      type="button"
                      onClick={() => setPendingInserts((prev) => prev.filter((_, i) => i !== insIdx))}
                      className="text-rose-400 hover:text-rose-300"
                      title="移除此新增行"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                  {result.columns.map((col, colIdx) => {
                    const isEditing =
                      editingCell?.rowKey === `ins:${insIdx}` && editingCell.colIndex === colIdx;
                    const val = insRow[col.name];
                    return (
                      <td
                        key={col.name}
                        onClick={() => !isEditing && startEditInsert(insIdx, colIdx)}
                        className="min-w-[110px] max-w-xs cursor-pointer border-b border-r border-slate-800 px-3.5 py-2 font-mono"
                      >
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              autoFocus
                              value={editingCell.isNull ? '' : editingCell.value}
                              placeholder={editingCell.isNull ? '(NULL)' : ''}
                              onChange={(e) =>
                                setEditingCell((c) =>
                                  c ? { ...c, value: e.target.value, isNull: false } : c,
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitCellEdit();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                              onBlur={() => commitCellEdit()}
                              className="w-full rounded border border-indigo-500 bg-slate-900 px-2 py-1 text-slate-100 outline-none"
                            />
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                commitCellEdit(true);
                              }}
                              className="rounded bg-slate-700 px-1.5 py-1 text-xs text-slate-200"
                            >
                              NULL
                            </button>
                          </div>
                        ) : val === null || val === undefined ? (
                          <span className="italic text-slate-500">(NULL)</span>
                        ) : (
                          String(val)
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}

              {/* Existing rows */}
              {result.rows.map((row, rowIdx) => {
                const isDeleted = !!pendingDeletes[rowIdx];
                const isRowChecked = selectedRows.has(rowIdx);
                const isRowSelected = selectedCell?.rowIdx === rowIdx;
                return (
                  <tr
                    key={rowIdx}
                    className={
                      isDeleted
                        ? 'bg-rose-950/50 line-through opacity-65'
                        : isRowChecked
                        ? 'bg-indigo-500/15 hover:bg-indigo-500/20'
                        : isRowSelected
                        ? 'bg-indigo-950/40'
                        : rowIdx % 2 === 1
                        ? 'bg-slate-900/25 hover:bg-slate-900/70'
                        : 'hover:bg-slate-900/70'
                    }
                  >
                    <td
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleRowSelection(rowIdx, e.shiftKey);
                      }}
                      className="cursor-pointer border-b border-r border-slate-800/80 px-2 py-2 text-center"
                      title="勾选此行（按住 Shift 点击可区间多选）"
                    >
                      <input
                        type="checkbox"
                        checked={isRowChecked}
                        onChange={() => {}}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleRowSelection(rowIdx, e.shiftKey);
                        }}
                        aria-label={`选择第 ${(page - 1) * pageSize + rowIdx + 1} 行`}
                        className="h-3.5 w-3.5 cursor-pointer accent-indigo-500 align-middle"
                      />
                    </td>
                    <td
                      onClick={(e) => {
                        setSelectedCell({ rowIdx, colIdx: 0 });
                        if (e.shiftKey || e.ctrlKey || e.metaKey) {
                          toggleRowSelection(rowIdx, e.shiftKey);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedCell({ rowIdx, colIdx: 0 });
                        setRowContextMenu({ x: e.clientX, y: e.clientY, rowIdx, colIdx: 0 });
                      }}
                      className="cursor-pointer select-none border-b border-r border-slate-800/80 px-2 py-2 text-center font-mono text-[0.85em] text-slate-500"
                      title="点击选中行（Shift 区间多选 / Ctrl+点击 累加多选 / 右键批量操作）"
                    >
                      {(page - 1) * pageSize + rowIdx + 1}
                    </td>

                    {row.map((cell, colIdx) => {
                      const colName = result.columns[colIdx].name;
                      const editedVal = pendingUpdates[rowIdx]?.[colName];
                      const hasEdit =
                        pendingUpdates[rowIdx] !== undefined &&
                        Object.prototype.hasOwnProperty.call(pendingUpdates[rowIdx], colName);
                      const displayVal = hasEdit ? editedVal : cell;
                      const isEditing =
                        editingCell?.rowKey === `row:${rowIdx}` && editingCell.colIndex === colIdx;
                      const isCellSelected =
                        selectedCell?.rowIdx === rowIdx && selectedCell?.colIdx === colIdx;

                      return (
                        <td
                          key={colName}
                          onClick={() => setSelectedCell({ rowIdx, colIdx })}
                          onDoubleClick={() => !isDeleted && startEditExisting(rowIdx, colIdx)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelectedCell({ rowIdx, colIdx });
                            setRowContextMenu({ x: e.clientX, y: e.clientY, rowIdx, colIdx });
                          }}
                          className={`max-w-xs truncate border-b border-r border-slate-800/80 px-3.5 py-2 font-mono ${
                            hasEdit
                              ? 'bg-amber-950/60 text-amber-200'
                              : isCellSelected
                              ? 'outline outline-1 outline-indigo-500/80 bg-indigo-950/60 text-strong'
                              : 'text-slate-200'
                          }`}
                          title={displayVal === null ? '(NULL) - 双击编辑' : `${String(displayVal)} (双击编辑)`}
                        >
                          {isEditing ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                autoFocus
                                value={editingCell.isNull ? '' : editingCell.value}
                                placeholder={editingCell.isNull ? '(NULL)' : ''}
                                onChange={(e) =>
                                  setEditingCell((c) =>
                                    c ? { ...c, value: e.target.value, isNull: false } : c,
                                  )
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') commitCellEdit();
                                  if (e.key === 'Escape') setEditingCell(null);
                                }}
                                onBlur={() => commitCellEdit()}
                                className="w-full rounded border border-indigo-500 bg-slate-900 px-2 py-1 text-slate-100 outline-none"
                              />
                              <button
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  commitCellEdit(true);
                                }}
                                className="rounded bg-slate-700 px-1.5 py-1 text-xs text-slate-200"
                              >
                                NULL
                              </button>
                            </div>
                          ) : displayVal === null || displayVal === undefined ? (
                            <span className="italic text-slate-500">(NULL)</span>
                          ) : (
                            String(displayVal)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </div>

      {/* Navicat Bottom Record Action & Navigation Bar (+ / - / ✓ / ✕ / ↻ | |<< < Page > >>|) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-3.5 py-2 text-[13px] text-slate-300">
        {/* Left: Navicat Classic Record Buttons */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleAddDraftRow}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-emerald-400 hover:bg-slate-700"
            title="添加记录 (+)"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!selectedCell && selectedRows.size === 0}
            onClick={handleToggleDeleteSelectedRow}
            className="flex h-7 min-w-[28px] items-center justify-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 text-rose-400 hover:bg-slate-700 disabled:opacity-40"
            title={
              selectedRows.size > 0
                ? `标记/取消删除已勾选的 ${selectedRows.size} 行 (-)`
                : '标记/取消删除当前选中行 (-)'
            }
          >
            <Minus className="h-4 w-4" />
            {selectedRows.size > 0 && <span className="text-xs font-mono">({selectedRows.size})</span>}
          </button>
          <button
            type="button"
            disabled={pendingCount === 0 || saving}
            onClick={() => void handleCommitMutations()}
            className={`flex h-7 items-center gap-1 rounded border px-2.5 ${
              pendingCount > 0
                ? 'border-emerald-600 bg-emerald-600 text-on-accent hover:bg-emerald-500'
                : 'border-slate-700 bg-slate-800 text-slate-400 opacity-40'
            }`}
            title="应用修改 (✓)"
          >
            <Check className="h-4 w-4" />
            {pendingCount > 0 && <span>({pendingCount})</span>}
          </button>
          <button
            type="button"
            disabled={pendingCount === 0}
            onClick={discardChanges}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-amber-400 hover:bg-slate-700 disabled:opacity-40"
            title="放弃修改 (✕)"
          >
            <X className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
            title="刷新数据 (↻)"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <div className="mx-1.5 h-4 w-px bg-slate-800" />

          {/* Page Navigation Controls */}
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage(1)}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            title="第一页"
          >
            <ChevronsLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            title="上一页"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <span className="px-2 text-[13px] text-slate-300">
            第 <strong className="font-mono text-strong">{page}</strong>
            {totalPages ? ` / ${totalPages}` : ''} 页
          </span>

          <button
            type="button"
            disabled={
              (totalPages !== null && page >= totalPages) ||
              (result ? result.rowCount < pageSize : false) ||
              loading
            }
            onClick={() => setPage((p) => p + 1)}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            title="下一页"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={totalPages === null || page >= totalPages || loading}
            onClick={() => totalPages && setPage(totalPages)}
            className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            title="最后一页"
          >
            <ChevronsRight className="h-4 w-4" />
          </button>

          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="ml-1 h-7 rounded border border-slate-700 bg-slate-800 px-2 text-[12.5px] text-slate-200"
            title="每页限制记录数"
          >
            <option value={50}>每页 50 条</option>
            <option value={100}>每页 100 条</option>
            <option value={200}>每页 200 条</option>
            <option value={500}>每页 500 条</option>
          </select>
        </div>

        {/* Right: Record Counter & Timing */}
        <div className="text-[13px] text-slate-400">
          {result ? (
            <>
              {selectedRows.size > 0 && (
                <>
                  已选 <span className="font-mono font-semibold text-indigo-400">{selectedRows.size}</span> 行{' · '}
                </>
              )}
              显示第 <span className="font-mono text-slate-200">{startRecord}</span> -{' '}
              <span className="font-mono text-slate-200">{endRecord}</span> 条
              {totalCount !== null ? (
                <>
                  {' '}
                  （共 <span className="font-mono text-slate-200">{totalCount.toLocaleString()}</span> 条记录）
                </>
              ) : null}
              {' · '}耗时 <span className="font-mono text-slate-200">{result.durationMs} ms</span>
            </>
          ) : (
            <span>双击任意单元格可直接编辑</span>
          )}
        </div>
      </div>

      {rowContextMenu && result && (
        <div
          style={{ left: rowContextMenu.x, top: rowContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 min-w-[180px] rounded-lg border border-interaction/[0.14] bg-surface-menu/95 p-1 text-xs text-content shadow-2xl backdrop-blur-xl"
        >
          {(() => {
            const multiTarget =
              selectedRows.size > 0 && selectedRows.has(rowContextMenu.rowIdx)
                ? Array.from(selectedRows)
                : [rowContextMenu.rowIdx];
            const cellVal = result.rows[rowContextMenu.rowIdx]?.[rowContextMenu.colIdx];
            return (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setRowContextMenu(null);
                    void handleBatchDeleteNow(multiTarget);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-rose-400 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>
                    {multiTarget.length > 1 ? `立即删除选中的 ${multiTarget.length} 行` : '立即删除此行'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingDeletes((prev) => {
                      const next = { ...prev };
                      const allMarked = multiTarget.every((idx) => Boolean(next[idx]));
                      for (const idx of multiTarget) {
                        if (allMarked) delete next[idx];
                        else next[idx] = true;
                      }
                      return next;
                    });
                    setRowContextMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-interaction/[0.08] hover:text-strong"
                >
                  <Minus className="h-3.5 w-3.5 text-rose-400" />
                  <span>
                    {multiTarget.length > 1
                      ? `标记/取消删除这 ${multiTarget.length} 行`
                      : pendingDeletes[rowContextMenu.rowIdx]
                      ? '取消标记删除'
                      : '标记删除（待应用）'}
                  </span>
                </button>
                <div className="my-1 border-t border-interaction/[0.08]" />
                <button
                  type="button"
                  onClick={() => {
                    const txt = cellVal === null || cellVal === undefined ? '' : String(cellVal);
                    void navigator.clipboard?.writeText(txt);
                    setRowContextMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-interaction/[0.08] hover:text-strong"
                >
                  <span>复制单元格值</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleSelectAllRows();
                    setRowContextMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-interaction/[0.08] hover:text-strong"
                >
                  <span>{allRowsSelected ? '取消全选当前页' : '全选当前页'}</span>
                </button>
              </>
            );
          })()}
        </div>
      )}

      {ioModal && (
        <ImportExportModal
          mode={ioModal}
          connectionId={connectionId}
          database={database}
          schema={schema}
          table={table}
          filters={appliedFilters}
          sortColumn={sortColumn}
          sortDir={sortDir}
          onClose={() => setIoModal(null)}
          onImported={() => void loadData()}
        />
      )}
    </div>
  );
};
