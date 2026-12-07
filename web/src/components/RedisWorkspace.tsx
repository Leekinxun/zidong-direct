import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { RedisKeyDetail, RedisKeyEntry, RedisServerInfo, RedisZSetMember } from '../types/db';

interface Props {
  connectionId: string;
  database: string;
}

const TYPE_BADGES: Record<string, string> = {
  string: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
  hash: 'bg-violet-500/15 text-violet-400 border-violet-500/30',
  list: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  set: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  zset: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  stream: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
};

function formatTTL(ttl: number): string {
  if (ttl < 0) return '永久';
  if (ttl < 60) return `${ttl}s`;
  if (ttl < 3600) return `${Math.floor(ttl / 60)}m ${ttl % 60}s`;
  const h = Math.floor(ttl / 3600);
  const m = Math.floor((ttl % 3600) / 60);
  return `${h}h ${m}m`;
}

export const RedisWorkspace: React.FC<Props> = ({ connectionId, database }) => {
  const [activeDB, setActiveDB] = useState(database || 'db0');
  const [subTab, setSubTab] = useState<'keys' | 'cli'>('keys');
  const [info, setInfo] = useState<RedisServerInfo | null>(null);
  const [pattern, setPattern] = useState('*');
  const [cursor, setCursor] = useState('0');
  const [keys, setKeys] = useState<RedisKeyEntry[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Selected Key Detail
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [keyDetail, setKeyDetail] = useState<RedisKeyDetail | null>(null);
  const [loadingKey, setLoadingKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [ttlInput, setTtlInput] = useState('-1');
  const [copiedKey, setCopiedKey] = useState(false);

  // Editable value states
  const [editString, setEditString] = useState('');
  const [editHash, setEditHash] = useState<Array<{ k: string; v: string }>>([]);
  const [editList, setEditList] = useState<string[]>([]);
  const [editZSet, setEditZSet] = useState<RedisZSetMember[]>([]);

  // New Key Modal
  const [newKeyOpen, setNewKeyOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyType, setNewKeyType] = useState<'string' | 'hash' | 'list' | 'set' | 'zset'>('string');
  const [newKeyTTL, setNewKeyTTL] = useState('-1');
  const [newKeyVal, setNewKeyVal] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);

  // CLI Console
  const [cliInput, setCliInput] = useState('');
  const [cliBusy, setCliBusy] = useState(false);
  const [cliLogs, setCliLogs] = useState<Array<{ cmd: string; out: string; err?: boolean; ms: number }>>([]);
  const [cliHistory, setCliHistory] = useState<string[]>([]);
  const [cliHistIdx, setCliHistIdx] = useState(-1);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);

  const loadInfo = useCallback(
    async (dbName: string) => {
      try {
        const res = await api.redisInfo(connectionId, dbName);
        setInfo(res.info);
      } catch {
        // non-fatal
      }
    },
    [connectionId],
  );

  const scanKeys = useCallback(
    async (dbName: string, nextCursor = '0', append = false) => {
      setScanning(true);
      setError('');
      try {
        const res = await api.redisScanKeys(connectionId, {
          database: dbName,
          pattern: pattern.trim() || '*',
          cursor: nextCursor,
          count: 100,
        });
        setCursor(res.cursor);
        setKeys((prev) => {
          if (!append) {
            setCheckedKeys(new Set());
            return res.keys || [];
          }
          const seen = new Set(prev.map((k) => k.key));
          const merged = [...prev];
          for (const item of res.keys || []) {
            if (!seen.has(item.key)) {
              seen.add(item.key);
              merged.push(item);
            }
          }
          return merged;
        });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '扫描 Redis Keys 失败');
      } finally {
        setScanning(false);
      }
    },
    [connectionId, pattern],
  );

  const loadKeyDetail = useCallback(
    async (dbName: string, key: string) => {
      setSelectedKey(key);
      setLoadingKey(true);
      setError('');
      setNotice('');
      try {
        const res = await api.redisGetKey(connectionId, dbName, key);
        const d = res.detail;
        setKeyDetail(d);
        setTtlInput(String(d.ttl));
        if (d.type === 'string') {
          setEditString(String(d.value ?? ''));
        } else if (d.type === 'hash' && d.value && typeof d.value === 'object') {
          setEditHash(Object.entries(d.value as Record<string, string>).map(([k, v]) => ({ k, v: String(v) })));
        } else if ((d.type === 'list' || d.type === 'set') && Array.isArray(d.value)) {
          setEditList((d.value as unknown[]).map((x) => String(x)));
        } else if (d.type === 'zset' && Array.isArray(d.value)) {
          setEditZSet(d.value as RedisZSetMember[]);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '读取 Key 详情失败');
        setKeyDetail(null);
      } finally {
        setLoadingKey(false);
      }
    },
    [connectionId],
  );

  useEffect(() => {
    setActiveDB(database || 'db0');
  }, [database]);

  useEffect(() => {
    setSelectedKey(null);
    setKeyDetail(null);
    void loadInfo(activeDB);
    void scanKeys(activeDB, '0', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, activeDB]);

  const handleSaveValue = async () => {
    if (!keyDetail) return;
    setSavingKey(true);
    setError('');
    setNotice('');
    try {
      const ttl = Number(ttlInput);
      const payload: Parameters<typeof api.redisSetKey>[1] = {
        database: activeDB,
        key: keyDetail.key,
        type: keyDetail.type,
        ttl: Number.isFinite(ttl) ? ttl : -1,
      };
      if (keyDetail.type === 'string') {
        payload.stringValue = editString;
      } else if (keyDetail.type === 'hash') {
        const obj: Record<string, string> = {};
        for (const item of editHash) {
          if (item.k.trim()) obj[item.k] = item.v;
        }
        payload.hashValue = obj;
      } else if (keyDetail.type === 'list') {
        payload.listValue = editList;
      } else if (keyDetail.type === 'set') {
        payload.setValue = editList.filter((s) => s !== '');
      } else if (keyDetail.type === 'zset') {
        payload.zsetValue = editZSet.filter((m) => m.member !== '');
      }
      await api.redisSetKey(connectionId, payload);
      setNotice('已保存键值');
      await loadKeyDetail(activeDB, keyDetail.key);
      void scanKeys(activeDB, '0', false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSavingKey(false);
    }
  };

  const handleUpdateTTL = async () => {
    if (!keyDetail) return;
    setSavingKey(true);
    setError('');
    setNotice('');
    try {
      const ttl = Number(ttlInput);
      await api.redisSetTTL(connectionId, activeDB, keyDetail.key, Number.isFinite(ttl) ? ttl : -1);
      setNotice(ttl > 0 ? `已设置 TTL = ${ttl}s` : '已设为永久有效 (PERSIST)');
      await loadKeyDetail(activeDB, keyDetail.key);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新 TTL 失败');
    } finally {
      setSavingKey(false);
    }
  };

  const handleDeleteKey = async (key: string) => {
    if (!window.confirm(`确定要删除 Redis Key「${key}」吗？`)) return;
    setError('');
    try {
      await api.redisDeleteKeys(connectionId, activeDB, [key]);
      if (selectedKey === key) {
        setSelectedKey(null);
        setKeyDetail(null);
      }
      setNotice(`已删除 Key: ${key}`);
      void scanKeys(activeDB, '0', false);
      void loadInfo(activeDB);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除 Key 失败');
    }
  };

  const handleBatchDeleteKeys = async () => {
    const list = Array.from(checkedKeys);
    if (list.length === 0) return;
    if (!window.confirm(`确定要批量删除选中的 ${list.length} 个 Redis Key 吗？此操作不可撤销。`)) return;
    setBatchDeleting(true);
    setError('');
    try {
      const res = await api.redisDeleteKeys(connectionId, activeDB, list);
      if (selectedKey && checkedKeys.has(selectedKey)) {
        setSelectedKey(null);
        setKeyDetail(null);
      }
      setCheckedKeys(new Set());
      setNotice(`已批量删除 ${res.deleted} 个 Key`);
      void scanKeys(activeDB, '0', false);
      void loadInfo(activeDB);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '批量删除 Key 失败');
    } finally {
      setBatchDeleting(false);
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setCreatingKey(true);
    setError('');
    try {
      const ttl = Number(newKeyTTL);
      const payload: Parameters<typeof api.redisSetKey>[1] = {
        database: activeDB,
        key: newKeyName.trim(),
        type: newKeyType,
        ttl: Number.isFinite(ttl) ? ttl : -1,
      };
      if (newKeyType === 'string') {
        payload.stringValue = newKeyVal;
      } else if (newKeyType === 'hash') {
        payload.hashValue = JSON.parse(newKeyVal || '{"field":"value"}') as Record<string, string>;
      } else if (newKeyType === 'list') {
        payload.listValue = (newKeyVal || 'item1').split('\n').filter(Boolean);
      } else if (newKeyType === 'set') {
        payload.setValue = (newKeyVal || 'member1').split('\n').filter(Boolean);
      } else if (newKeyType === 'zset') {
        payload.zsetValue = [{ member: newKeyVal || 'member1', score: '1' }];
      }
      await api.redisSetKey(connectionId, payload);
      const created = newKeyName.trim();
      setNewKeyOpen(false);
      setNewKeyName('');
      setNewKeyVal('');
      setNotice(`已创建 Key: ${created}`);
      await scanKeys(activeDB, '0', false);
      void loadInfo(activeDB);
      void loadKeyDetail(activeDB, created);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : '创建 Key 失败');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRunCLI = async () => {
    const cmd = cliInput.trim();
    if (!cmd || cliBusy) return;
    setCliBusy(true);
    setCliInput('');
    setCliHistory((prev) => [cmd, ...prev.slice(0, 49)]);
    setCliHistIdx(-1);
    try {
      const res = await api.redisExec(connectionId, activeDB, cmd);
      setCliLogs((prev) => [...prev, { cmd, out: res.output, ms: res.durationMs }]);
    } catch (err) {
      setCliLogs((prev) => [
        ...prev,
        { cmd, out: err instanceof ApiError ? err.message : '执行失败', err: true, ms: 0 },
      ]);
    } finally {
      setCliBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-surface-base text-content select-text">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
            <KeyRound className="h-4 w-4" />
          </div>
          <select
            value={activeDB}
            onChange={(e) => setActiveDB(e.target.value)}
            className="rounded-md border border-interaction/[0.14] bg-surface-base px-2.5 py-1 font-mono text-xs font-semibold text-strong outline-none"
          >
            {Array.from({ length: 16 }, (_, i) => `db${i}`).map((d) => (
              <option key={d} value={d}>
                {d}
                {info?.keyspace?.[d] !== undefined ? ` (${info.keyspace[d]})` : ''}
              </option>
            ))}
          </select>

          {info && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-content-muted">
              {info.version && (
                <span className="rounded bg-slate-800/80 px-2 py-0.5 font-mono text-slate-300">
                  v{info.version}
                </span>
              )}
              <span className="rounded bg-slate-800/80 px-2 py-0.5 font-mono text-slate-300">
                Keys: {info.dbSize}
              </span>
              {info.usedMemoryHuman && (
                <span className="rounded bg-slate-800/80 px-2 py-0.5 font-mono text-slate-300">
                  Mem: {info.usedMemoryHuman}
                </span>
              )}
              {info.connectedClients && (
                <span className="hidden rounded bg-slate-800/80 px-2 py-0.5 font-mono text-slate-300 sm:inline">
                  Clients: {info.connectedClients}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="apple-segmented">
            <button
              type="button"
              onClick={() => setSubTab('keys')}
              className={`apple-segmented-item text-xs ${subTab === 'keys' ? 'apple-segmented-item-active' : ''}`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              键值管理
            </button>
            <button
              type="button"
              onClick={() => setSubTab('cli')}
              className={`apple-segmented-item text-xs ${subTab === 'cli' ? 'apple-segmented-item-active' : ''}`}
            >
              <Terminal className="h-3.5 w-3.5" />
              CLI 命令行
            </button>
          </div>
          <button
            type="button"
            onClick={() => setNewKeyOpen(true)}
            className="apple-btn-primary px-2.5 py-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建 Key</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="mx-4 mt-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {subTab === 'keys' ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Key List */}
          <div className="flex w-80 shrink-0 flex-col border-r border-interaction/[0.08] bg-surface-panel/40">
            <div className="flex items-center gap-1.5 border-b border-interaction/[0.08] p-2.5">
              <div className="flex flex-1 items-center gap-1.5 rounded-lg border border-interaction/[0.14] bg-surface-base px-2.5 py-1">
                <Search className="h-3.5 w-3.5 text-content-subtle" />
                <input
                  type="text"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void scanKeys(activeDB, '0', false);
                  }}
                  placeholder="Pattern，如 user:*"
                  className="w-full bg-transparent font-mono text-xs text-strong outline-none"
                />
              </div>
              <button
                type="button"
                disabled={scanning}
                onClick={() => {
                  void loadInfo(activeDB);
                  void scanKeys(activeDB, '0', false);
                }}
                className="apple-btn-secondary p-1.5"
                title="重新扫描"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {keys.length > 0 && (
              <div className="flex items-center justify-between border-b border-interaction/[0.08] bg-surface-panel/70 px-2.5 py-1 text-[11px]">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-content-muted hover:text-strong">
                  <input
                    type="checkbox"
                    checked={keys.length > 0 && keys.every((k) => checkedKeys.has(k.key))}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setCheckedKeys(new Set(keys.map((k) => k.key)));
                      } else {
                        setCheckedKeys(new Set());
                      }
                    }}
                    className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
                  />
                  <span>全选 ({keys.length})</span>
                </label>
                {checkedKeys.size > 0 && (
                  <button
                    type="button"
                    disabled={batchDeleting}
                    onClick={() => void handleBatchDeleteKeys()}
                    className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    {batchDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                    删除 ({checkedKeys.size})
                  </button>
                )}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {keys.length === 0 && !scanning ? (
                <div className="py-12 text-center text-xs text-content-muted">当前库暂无匹配的 Key</div>
              ) : (
                keys.map((item) => {
                  const active = selectedKey === item.key;
                  const badgeCls = TYPE_BADGES[item.type] || 'bg-slate-800 text-slate-300 border-slate-700';
                  return (
                    <div
                      key={item.key}
                      onClick={() => void loadKeyDetail(activeDB, item.key)}
                      className={`group flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                        active ? 'bg-accent text-on-accent' : 'hover:bg-interaction/[0.08] text-content'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checkedKeys.has(item.key)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => {
                          setCheckedKeys((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.key)) next.delete(item.key);
                            else next.add(item.key);
                            return next;
                          });
                        }}
                        aria-label={`选择 Key ${item.key}`}
                        className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-indigo-500"
                      />
                      <span
                        className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9.5px] uppercase ${
                          active ? 'border-white/30 bg-white/20 text-white' : badgeCls
                        }`}
                      >
                        {item.type.slice(0, 4)}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono">{item.key}</span>
                      <span
                        className={`shrink-0 font-mono text-[10px] ${
                          active ? 'text-white/80' : 'text-content-subtle'
                        }`}
                      >
                        {formatTTL(item.ttl)}
                      </span>
                    </div>
                  );
                })
              )}
              {cursor !== '0' && (
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => void scanKeys(activeDB, cursor, true)}
                  className="mt-2 w-full rounded-lg border border-interaction/[0.12] py-1.5 text-xs text-content-muted hover:bg-interaction/[0.08] hover:text-strong"
                >
                  {scanning ? '扫描中...' : '加载更多 Keys (SCAN)'}
                </button>
              )}
            </div>
          </div>

          {/* Right Key Value Editor */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {!selectedKey ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-content-muted">
                <KeyRound className="h-8 w-8 opacity-40" />
                <span>从左侧选择一个 Key 查看或编辑键值</span>
              </div>
            ) : loadingKey ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-content-muted">
                <Loader2 className="h-4 w-4 animate-spin text-rose-400" />
                <span>正在加载键值...</span>
              </div>
            ) : keyDetail ? (
              <>
                {/* Key Meta Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-interaction/[0.08] bg-surface-panel/50 px-4 py-2.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10.5px] uppercase ${
                        TYPE_BADGES[keyDetail.type] || 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {keyDetail.type}
                    </span>
                    <span className="truncate font-mono text-sm font-semibold text-strong">{keyDetail.key}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(keyDetail.key);
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 1200);
                      }}
                      className="rounded p-1 text-content-muted hover:text-strong"
                      title="复制 Key 名"
                    >
                      {copiedKey ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 rounded-md border border-interaction/[0.14] bg-surface-base px-2 py-1">
                      <Clock className="h-3.5 w-3.5 text-content-muted" />
                      <span className="text-[11px] text-content-muted">TTL:</span>
                      <input
                        type="number"
                        value={ttlInput}
                        onChange={(e) => setTtlInput(e.target.value)}
                        className="w-20 bg-transparent font-mono text-xs text-strong outline-none"
                        title="-1 表示永久有效"
                      />
                      <button
                        type="button"
                        disabled={savingKey}
                        onClick={() => void handleUpdateTTL()}
                        className="rounded bg-interaction/[0.1] px-1.5 py-0.5 text-[10.5px] text-strong hover:bg-interaction/[0.18]"
                      >
                        应用
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadKeyDetail(activeDB, keyDetail.key)}
                      className="apple-btn-secondary p-1.5"
                      title="刷新此 Key"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteKey(keyDetail.key)}
                      className="apple-btn-danger px-2.5 py-1 text-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除
                    </button>
                  </div>
                </div>

                {/* Value Body */}
                <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-3">
                  {notice && (
                    <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-950/25 px-3 py-1.5 text-xs text-emerald-400">
                      <Check className="h-3.5 w-3.5" />
                      <span>{notice}</span>
                    </div>
                  )}

                  {keyDetail.type === 'string' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs text-content-muted">
                        <span>长度: {editString.length} 字符</span>
                        <button
                          type="button"
                          onClick={() => {
                            try {
                              setEditString(JSON.stringify(JSON.parse(editString), null, 2));
                            } catch {
                              // not json
                            }
                          }}
                          className="text-accent hover:underline"
                        >
                          格式化 JSON
                        </button>
                      </div>
                      <textarea
                        rows={16}
                        value={editString}
                        onChange={(e) => setEditString(e.target.value)}
                        className="w-full rounded-lg border border-interaction/[0.14] bg-surface-panel p-3 font-mono text-xs leading-relaxed text-strong outline-none focus:border-rose-500"
                      />
                    </div>
                  )}

                  {keyDetail.type === 'hash' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-content-muted">共 {editHash.length} 个字段</span>
                        <button
                          type="button"
                          onClick={() => setEditHash((prev) => [...prev, { k: '', v: '' }])}
                          className="apple-btn-secondary px-2 py-1 text-xs"
                        >
                          <Plus className="h-3 w-3" /> 添加字段
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {editHash.map((row, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <input
                              type="text"
                              value={row.k}
                              onChange={(e) =>
                                setEditHash((prev) => prev.map((x, i) => (i === idx ? { ...x, k: e.target.value } : x)))
                              }
                              placeholder="Field"
                              className="w-1/3 rounded border border-interaction/[0.14] bg-surface-panel px-2.5 py-1.5 font-mono text-xs text-strong outline-none"
                            />
                            <input
                              type="text"
                              value={row.v}
                              onChange={(e) =>
                                setEditHash((prev) => prev.map((x, i) => (i === idx ? { ...x, v: e.target.value } : x)))
                              }
                              placeholder="Value"
                              className="flex-1 rounded border border-interaction/[0.14] bg-surface-panel px-2.5 py-1.5 font-mono text-xs text-strong outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setEditHash((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(keyDetail.type === 'list' || keyDetail.type === 'set') && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-content-muted">共 {editList.length} 项</span>
                        <button
                          type="button"
                          onClick={() => setEditList((prev) => [...prev, ''])}
                          className="apple-btn-secondary px-2 py-1 text-xs"
                        >
                          <Plus className="h-3 w-3" /> 添加项
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {editList.map((val, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <span className="w-8 font-mono text-[11px] text-content-subtle">#{idx}</span>
                            <input
                              type="text"
                              value={val}
                              onChange={(e) =>
                                setEditList((prev) => prev.map((x, i) => (i === idx ? e.target.value : x)))
                              }
                              className="flex-1 rounded border border-interaction/[0.14] bg-surface-panel px-2.5 py-1.5 font-mono text-xs text-strong outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setEditList((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {keyDetail.type === 'zset' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-content-muted">共 {editZSet.length} 个成员</span>
                        <button
                          type="button"
                          onClick={() => setEditZSet((prev) => [...prev, { member: '', score: '0' }])}
                          className="apple-btn-secondary px-2 py-1 text-xs"
                        >
                          <Plus className="h-3 w-3" /> 添加成员
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {editZSet.map((m, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <input
                              type="text"
                              value={m.score}
                              onChange={(e) =>
                                setEditZSet((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, score: e.target.value } : x)),
                                )
                              }
                              placeholder="Score"
                              className="w-28 rounded border border-interaction/[0.14] bg-surface-panel px-2.5 py-1.5 font-mono text-xs text-strong outline-none"
                            />
                            <input
                              type="text"
                              value={m.member}
                              onChange={(e) =>
                                setEditZSet((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, member: e.target.value } : x)),
                                )
                              }
                              placeholder="Member"
                              className="flex-1 rounded border border-interaction/[0.14] bg-surface-panel px-2.5 py-1.5 font-mono text-xs text-strong outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setEditZSet((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {['string', 'hash', 'list', 'set', 'zset'].includes(keyDetail.type) && (
                    <div className="pt-2">
                      <button
                        type="button"
                        disabled={savingKey}
                        onClick={() => void handleSaveValue()}
                        className="apple-btn-primary px-4 py-1.5 text-xs"
                      >
                        {savingKey ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                        <span>保存修改</span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : (
        /* CLI Console Tab */
        <div className="flex min-h-0 flex-1 flex-col p-4">
          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-interaction/[0.12] bg-slate-950 p-3 font-mono text-xs text-slate-200 space-y-3">
            {cliLogs.length === 0 ? (
              <div className="text-slate-400">
                Redis CLI ({activeDB}) — 输入任意 Redis 命令并按回车执行，例如：PING、INFO server、GET mykey、HGETALL user:1
              </div>
            ) : (
              cliLogs.map((log, i) => (
                <div key={i} className="space-y-1">
                  <div className="flex items-center justify-between text-emerald-400">
                    <span>
                      {activeDB}&gt; {log.cmd}
                    </span>
                    <span className="text-[10px] text-slate-500">{log.ms} ms</span>
                  </div>
                  <pre
                    className={`whitespace-pre-wrap break-all pl-3 ${
                      log.err ? 'text-rose-400' : 'text-slate-200'
                    }`}
                  >
                    {log.out}
                  </pre>
                </div>
              ))
            )}
          </div>

          <div className="mt-3 flex items-center gap-2">
            <div className="flex flex-1 items-center gap-2 rounded-lg border border-interaction/[0.15] bg-surface-panel px-3 py-2 font-mono text-xs">
              <span className="font-semibold text-rose-400">{activeDB}&gt;</span>
              <input
                type="text"
                value={cliInput}
                onChange={(e) => setCliInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleRunCLI();
                  } else if (e.key === 'ArrowUp' && cliHistory.length > 0) {
                    e.preventDefault();
                    const next = Math.min(cliHistory.length - 1, cliHistIdx + 1);
                    setCliHistIdx(next);
                    setCliInput(cliHistory[next]);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const next = cliHistIdx - 1;
                    setCliHistIdx(next);
                    setCliInput(next >= 0 ? cliHistory[next] : '');
                  }
                }}
                placeholder='输入 Redis 命令（支持上下方向键翻历史），如 SET demo "hello"'
                className="w-full bg-transparent text-strong outline-none"
              />
            </div>
            <button
              type="button"
              disabled={cliBusy || !cliInput.trim()}
              onClick={() => void handleRunCLI()}
              className="apple-btn-primary px-4 py-2 text-xs"
            >
              {cliBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              <span>执行</span>
            </button>
          </div>
        </div>
      )}

      {/* New Key Modal */}
      {newKeyOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setNewKeyOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-interaction/[0.15] bg-surface-panel p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-strong">新建 Redis Key ({activeDB})</h3>
              <button type="button" onClick={() => setNewKeyOpen(false)} className="text-content-muted hover:text-strong">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateKey} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-content-caption">Key 名称</label>
                <input
                  type="text"
                  required
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="例如：app:config:theme"
                  className="apple-input w-full font-mono text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-content-caption">数据类型</label>
                  <select
                    value={newKeyType}
                    onChange={(e) => setNewKeyType(e.target.value as 'string' | 'hash' | 'list' | 'set' | 'zset')}
                    className="apple-input w-full text-xs"
                  >
                    <option value="string">String</option>
                    <option value="hash">Hash (JSON 对象)</option>
                    <option value="list">List (每行一项)</option>
                    <option value="set">Set (每行一项)</option>
                    <option value="zset">ZSet (首个成员)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-content-caption">TTL（秒，-1 为永久）</label>
                  <input
                    type="number"
                    value={newKeyTTL}
                    onChange={(e) => setNewKeyTTL(e.target.value)}
                    className="apple-input w-full font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-content-caption">初始值</label>
                <textarea
                  rows={5}
                  value={newKeyVal}
                  onChange={(e) => setNewKeyVal(e.target.value)}
                  placeholder={newKeyType === 'hash' ? '{"name": "alice"}' : '输入初始值...'}
                  className="w-full rounded-lg border border-interaction/[0.15] bg-surface-base p-2.5 font-mono text-xs text-strong outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setNewKeyOpen(false)} className="apple-btn-secondary px-3 py-1.5 text-xs">
                  取消
                </button>
                <button type="submit" disabled={creatingKey} className="apple-btn-primary px-4 py-1.5 text-xs">
                  {creatingKey ? '创建中...' : '确定创建'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
