import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Globe,
  Loader2,
  Plus,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  WrapText,
  X,
} from 'lucide-react';
import {
  apiClient,
  formatBytes,
  methodBadgeColor,
  statusBadgeColor,
  type APICollection,
  type APIEnvironment,
  type APIFolder,
  type APIKeyValue,
  type APIRequestDef,
  type APISendResponse,
  type APIUploadFileEntry,
  type HTTPMethod,
} from '../api/apiClient';
import type { ConnectionView, SSHHostView } from '../types/db';
import { generateCurlCommand } from '../utils/curl';

const METHODS: HTTPMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

interface ApiWorkspaceProps {
  request: APIRequestDef;
  collectionId?: string;
  folderId?: string;
  collections: APICollection[];
  environments: APIEnvironment[];
  activeEnvId: string;
  sshHosts: SSHHostView[];
  connections: ConnectionView[];
  onChangeRequest: (next: APIRequestDef, dirty?: boolean) => void;
  onSavedToCollection: (collectionId: string, folderId?: string) => void;
  onRefreshAll: () => Promise<void> | void;
}

type ReqTab = 'params' | 'headers' | 'auth' | 'body' | 'settings';
type RespTab = 'body' | 'headers' | 'cookies';

export const ApiWorkspace: React.FC<ApiWorkspaceProps> = ({
  request,
  collectionId,
  folderId,
  collections,
  environments,
  activeEnvId,
  sshHosts,
  connections,
  onChangeRequest,
  onSavedToCollection,
  onRefreshAll,
}) => {
  const [reqTab, setReqTab] = useState<ReqTab>('params');
  const [respTab, setRespTab] = useState<RespTab>('body');
  const [sending, setSending] = useState(false);
  const [response, setResponse] = useState<APISendResponse | null>(null);
  const [sendError, setSendError] = useState('');
  const [formFiles, setFormFiles] = useState<Array<{ id: string; fieldName: string; file: File | null }>>([]);
  const [respViewMode, setRespViewMode] = useState<'pretty' | 'raw' | 'sse'>('pretty');
  const [respSearch, setRespSearch] = useState('');
  const [respWrap, setRespWrap] = useState(true);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [copiedResp, setCopiedResp] = useState(false);
  const [showAuthSecret, setShowAuthSecret] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveToast, setSaveToast] = useState('');
  const [showSaveAsModal, setShowSaveAsModal] = useState(false);
  const [splitRatio, setSplitRatio] = useState(0.48);

  const abortRef = useRef<AbortController | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const activeEnvVars = useMemo(() => {
    const map: Record<string, string> = {};
    const env = environments.find((e) => e.id === activeEnvId);
    if (env) {
      for (const v of env.variables || []) {
        if (v.enabled && v.key.trim()) {
          map[v.key.trim()] = v.value;
        }
      }
    }
    return map;
  }, [environments, activeEnvId]);

  const sshOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [];
    for (const h of sshHosts) {
      opts.push({
        value: h.id,
        label: `SSH 主机 · ${h.name} (${h.host}:${h.port})`,
      });
    }
    for (const c of connections) {
      if (c.ssh?.enabled && c.ssh.host) {
        opts.push({
          value: `conn:${c.id}`,
          label: `连接隧道 · ${c.name} (${c.ssh.host}:${c.ssh.port || 22})`,
        });
      }
    }
    return opts;
  }, [sshHosts, connections]);

  const updateReq = useCallback(
    (patch: Partial<APIRequestDef>) => {
      onChangeRequest({ ...request, ...patch }, true);
    },
    [request, onChangeRequest],
  );

  // Sync URL query params into Params table when user types/pastes ?k=v in URL bar
  const handleUrlChange = (raw: string) => {
    const qIdx = raw.indexOf('?');
    if (qIdx >= 0 && raw.length > qIdx + 1) {
      const base = raw.slice(0, qIdx);
      const qs = raw.slice(qIdx + 1);
      // Only auto-split when user pasted a full query string (contains `=` and isn't mid-typing a variable)
      if (qs.includes('=')) {
        const parsed: APIKeyValue[] = [];
        for (const pair of qs.split('&')) {
          if (!pair) continue;
          const eq = pair.indexOf('=');
          if (eq >= 0) {
            parsed.push({
              key: safeDecode(pair.slice(0, eq)),
              value: safeDecode(pair.slice(eq + 1)),
              enabled: true,
            });
          } else {
            parsed.push({ key: safeDecode(pair), value: '', enabled: true });
          }
        }
        const disabledOld = (request.params || []).filter((p) => !p.enabled);
        updateReq({ url: base, params: [...parsed, ...disabledOld] });
        return;
      }
    }
    updateReq({ url: raw });
  };

  // Display URL with enabled params appended for clear Postman-like preview
  const displayUrlWithParams = useMemo(() => {
    const enabled = (request.params || []).filter((p) => p.enabled && p.key.trim());
    if (enabled.length === 0) return request.url || '';
    const base = (request.url || '').split('?')[0];
    const qs = enabled.map((p) => `${p.key}=${p.value}`).join('&');
    return `${base}?${qs}`;
  }, [request.url, request.params]);

  const resolvedUrlPreview = useMemo(() => {
    const raw = displayUrlWithParams;
    if (!raw.includes('{{')) return '';
    return raw.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, k) => (k in activeEnvVars ? activeEnvVars[k] : m));
  }, [displayUrlWithParams, activeEnvVars]);

  const jsonValidation = useMemo(() => {
    if (request.body.mode !== 'json' || !request.body.raw?.trim()) return { ok: true, msg: '' };
    // Replace {{var}} with placeholder string before syntax check so env templates don't false-alarm
    const testStr = request.body.raw.replace(/\{\{\s*[^{}\s]+\s*\}\}/g, '0');
    try {
      JSON.parse(testStr);
      return { ok: true, msg: '' };
    } catch (e) {
      return { ok: false, msg: e instanceof Error ? e.message : 'JSON 语法错误' };
    }
  }, [request.body.mode, request.body.raw]);

  const handleSend = useCallback(async () => {
    if (sending) {
      abortRef.current?.abort();
      setSending(false);
      return;
    }
    if (!request.url.trim()) {
      setSendError('请先输入请求 URL');
      return;
    }
    setSendError('');
    setSending(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const files: APIUploadFileEntry[] = formFiles
        .filter((f) => f.file !== null)
        .map((f) => ({ fieldName: f.fieldName || 'file', file: f.file! }));
      const res = await apiClient.send(
        {
          request,
          environmentId: activeEnvId || undefined,
        },
        files,
        controller.signal,
      );
      setResponse(res);
      if (!res.ok && res.error) {
        setSendError(res.error);
      }
      if ((res.contentType || '').toLowerCase().includes('text/event-stream')) {
        setRespViewMode('sse');
      } else {
        setRespViewMode('pretty');
      }
      setRespTab('body');
      void onRefreshAll();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setSendError('请求已取消');
      } else {
        setSendError(err instanceof Error ? err.message : '请求执行失败');
      }
    } finally {
      setSending(false);
      abortRef.current = null;
    }
  }, [sending, request, activeEnvId, formFiles, onRefreshAll]);

  // Ctrl+Enter / Cmd+Enter to send
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleSend();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSend]);

  const handleSave = async () => {
    if (!collectionId) {
      setShowSaveAsModal(true);
      return;
    }
    const targetCol = collections.find((c) => c.id === collectionId);
    if (!targetCol) {
      setShowSaveAsModal(true);
      return;
    }
    setSaving(true);
    try {
      const updated = upsertRequestInCollection(targetCol, request, folderId);
      await apiClient.saveCollection(updated);
      onChangeRequest(request, false);
      await onRefreshAll();
      setSaveToast('已保存');
      setTimeout(() => setSaveToast(''), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleCopyCurl = async () => {
    const cmd = generateCurlCommand(request, activeEnvVars);
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCurl(true);
      setTimeout(() => setCopiedCurl(false), 1600);
    } catch {
      // fallback
    }
  };

  const handleFormatJson = () => {
    if (!request.body.raw) return;
    try {
      const pretty = JSON.stringify(JSON.parse(request.body.raw), null, 2);
      updateReq({ body: { ...request.body, raw: pretty } });
    } catch {
      // ignore invalid json
    }
  };

  const formattedResponseBody = useMemo(() => {
    if (!response || response.isBinary) return '';
    if (respViewMode === 'raw') return response.body;
    const trimmed = (response.body || '').trim();
    if (
      (response.contentType || '').toLowerCase().includes('json') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[')
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return response.body;
      }
    }
    return response.body;
  }, [response, respViewMode]);

  const sseEvents = useMemo(() => {
    if (!response || response.isBinary) return [];
    const blocks = (response.body || '').split(/\r?\n\r?\n/).filter((b) => b.trim());
    return blocks.map((block, idx) => {
      let event = 'message';
      let id = '';
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('id:')) id = line.slice(3).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      const rawData = dataLines.join('\n') || block;
      let prettyData = rawData;
      try {
        prettyData = JSON.stringify(JSON.parse(rawData), null, 2);
      } catch {
        // plain string
      }
      return { index: idx + 1, event, id, data: prettyData };
    });
  }, [response]);

  const displayedResponseText = useMemo(() => {
    const q = respSearch.trim().toLowerCase();
    if (!q) return formattedResponseBody;
    return formattedResponseBody
      .split('\n')
      .filter((line) => line.toLowerCase().includes(q))
      .join('\n');
  }, [formattedResponseBody, respSearch]);

  const handleCopyResponse = async () => {
    if (!response) return;
    try {
      await navigator.clipboard.writeText(response.isBinary ? response.bodyBase64 || '' : formattedResponseBody);
      setCopiedResp(true);
      setTimeout(() => setCopiedResp(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleDownloadResponse = () => {
    if (!response) return;
    let blob: Blob;
    if (response.isBinary && response.bodyBase64) {
      const bin = atob(response.bodyBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      blob = new Blob([bytes], { type: response.contentType || 'application/octet-stream' });
    } else {
      blob = new Blob([response.body], { type: response.contentType || 'text/plain;charset=utf-8' });
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const ext = guessExtension(response.contentType);
    a.download = `${(request.name || 'response').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const startSplitDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (me: MouseEvent) => {
      const ratio = (me.clientY - rect.top) / rect.height;
      setSplitRatio(Math.max(0.22, Math.min(0.78, ratio)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const paramsCount = (request.params || []).filter((p) => p.enabled && p.key.trim()).length;
  const headersCount = (request.headers || []).filter((h) => h.enabled && h.key.trim()).length;
  const isImageResp = Boolean(response?.isBinary && response.contentType?.toLowerCase().startsWith('image/'));
  const isSseResp = Boolean(response && !response.isBinary && response.contentType?.toLowerCase().includes('text/event-stream'));

  return (
    <div ref={containerRef} className="flex flex-col h-full bg-slate-950 text-slate-200 min-h-0">
      {/* Top Request Header & URL Bar */}
      <div className="shrink-0 border-b border-slate-800 bg-slate-900/90 px-3 py-2.5 space-y-2">
        {/* Row 1: Request Name + SSH Jump Host + Save + Copy cURL */}
        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="text"
            value={request.name}
            onChange={(e) => updateReq({ name: e.target.value })}
            placeholder="请求名称"
            className="min-w-[160px] max-w-[280px] bg-transparent border border-transparent hover:border-slate-700 focus:border-indigo-500 focus:bg-slate-950 rounded px-2 py-1 text-xs font-semibold text-strong focus:outline-none"
          />

          {/* SSH Jump Host Selector */}
          <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-md px-2 py-1 text-[11px]">
            <Globe className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span className="text-slate-400 shrink-0">通道:</span>
            <select
              value={request.settings.sshHostId || ''}
              onChange={(e) =>
                updateReq({ settings: { ...request.settings, sshHostId: e.target.value } })
              }
              className="bg-transparent text-slate-200 focus:outline-none max-w-[230px]"
              title="选择直连或通过已保存的 SSH 跳板机发起 HTTP 请求"
            >
              <option value="">本机直连</option>
              {sshOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="ml-auto flex items-center gap-1.5">
            {saveToast && <span className="text-[11px] text-emerald-400">{saveToast}</span>}
            <button
              type="button"
              onClick={handleCopyCurl}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors"
              title="将当前请求复制为 cURL 命令"
            >
              {copiedCurl ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Code2 className="w-3.5 h-3.5" />}
              {copiedCurl ? '已复制 cURL' : '复制 cURL'}
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-slate-800 hover:bg-slate-700 text-strong border border-slate-700 transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              {collectionId ? '保存' : '保存到集合'}
            </button>
            {collectionId && (
              <button
                type="button"
                onClick={() => setShowSaveAsModal(true)}
                className="px-2 py-1 rounded-md text-xs text-slate-400 hover:text-strong hover:bg-slate-800"
                title="另存为到其他集合"
              >
                另存为
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Method + URL Input + Send Button */}
        <div className="flex items-center gap-2">
          <select
            value={request.method}
            onChange={(e) => updateReq({ method: e.target.value as HTTPMethod })}
            className={`h-9 px-2.5 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs font-bold focus:outline-none focus:border-indigo-500 ${methodBadgeColor(request.method)}`}
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <div className="flex-1 min-w-0 relative">
            <input
              type="text"
              value={displayUrlWithParams}
              onChange={(e) => handleUrlChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="输入请求 URL，例如 https://api.example.com/v1/users 或 {{baseUrl}}/health"
              className="w-full h-9 px-3 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-strong placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <button
            type="button"
            onClick={() => void handleSend()}
            className={`h-9 px-4 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors ${
              sending
                ? 'bg-rose-600 hover:bg-rose-500 text-white'
                : 'bg-indigo-600 hover:bg-indigo-500 text-white'
            }`}
            title="发送请求 (Ctrl+Enter)"
          >
            {sending ? (
              <>
                <Square className="w-3.5 h-3.5 fill-current" />
                取消
              </>
            ) : (
              <>
                <Send className="w-3.5 h-3.5" />
                发送
              </>
            )}
          </button>
        </div>

        {resolvedUrlPreview && (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400 font-mono truncate px-1">
            <Sparkles className="w-3 h-3 text-indigo-400 shrink-0" />
            <span className="shrink-0">变量解析预览:</span>
            <span className="text-indigo-300 truncate" title={resolvedUrlPreview}>
              {resolvedUrlPreview}
            </span>
          </div>
        )}
      </div>

      {/* Top Pane: Request Config */}
      <div style={{ flex: `0 0 ${splitRatio * 100}%` }} className="flex flex-col min-h-0 overflow-hidden">
        {/* Request Tabs */}
        <div className="flex items-center gap-1 px-3 border-b border-slate-800 bg-slate-900/50 shrink-0 text-xs">
          {(
            [
              { id: 'params', label: 'Params', count: paramsCount },
              { id: 'headers', label: 'Headers', count: headersCount },
              { id: 'auth', label: 'Auth', dot: request.auth.type !== 'none' },
              { id: 'body', label: 'Body', dot: request.body.mode !== 'none' },
              {
                id: 'settings',
                label: 'Settings',
                dot: request.settings.insecureTls || !request.settings.followRedirects || Boolean(request.settings.sshHostId),
              },
            ] as Array<{ id: ReqTab; label: string; count?: number; dot?: boolean }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setReqTab(t.id)}
              className={`relative px-3 py-2 font-medium transition-colors border-b-2 ${
                reqTab === t.id
                  ? 'border-indigo-500 text-strong'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>{t.label}</span>
              {typeof t.count === 'number' && t.count > 0 && (
                <span className="ml-1 text-[10px] px-1 rounded-full bg-indigo-500/20 text-indigo-300">
                  {t.count}
                </span>
              )}
              {t.dot && <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 align-middle" />}
            </button>
          ))}
        </div>

        {/* Request Tab Body */}
        <div className="flex-1 overflow-y-auto p-3 min-h-0">
          {reqTab === 'params' && (
            <KeyValueEditor
              items={request.params || []}
              keyPlaceholder="参数名 (Query Key)"
              valPlaceholder="参数值 (支持 {{var}})"
              onChange={(params) => updateReq({ params })}
            />
          )}

          {reqTab === 'headers' && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                <span className="text-slate-500">快捷添加:</span>
                {[
                  { key: 'Accept', value: 'application/json' },
                  { key: 'Content-Type', value: 'application/json' },
                  { key: 'Cache-Control', value: 'no-cache' },
                ].map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() =>
                      updateReq({
                        headers: [...(request.headers || []), { ...preset, enabled: true }],
                      })
                    }
                    className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 hover:border-indigo-500/50 hover:text-strong"
                  >
                    + {preset.key}
                  </button>
                ))}
              </div>
              <KeyValueEditor
                items={request.headers || []}
                keyPlaceholder="Header 名称"
                valPlaceholder="Header 值 (支持 {{var}})"
                onChange={(headers) => updateReq({ headers })}
              />
            </div>
          )}

          {reqTab === 'auth' && (
            <div className="max-w-xl space-y-3 text-xs">
              <div className="flex items-center gap-3">
                <label className="w-24 text-slate-400 shrink-0">鉴权类型</label>
                <select
                  value={request.auth.type}
                  onChange={(e) =>
                    updateReq({
                      auth: { ...request.auth, type: e.target.value as APIRequestDef['auth']['type'] },
                    })
                  }
                  className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="none">No Auth（无鉴权）</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="basic">Basic Auth</option>
                  <option value="apikey">API Key</option>
                </select>
              </div>

              {request.auth.type === 'bearer' && (
                <div className="flex items-center gap-3">
                  <label className="w-24 text-slate-400 shrink-0">Token</label>
                  <div className="flex-1 flex items-center gap-1.5">
                    <input
                      type={showAuthSecret ? 'text' : 'password'}
                      value={request.auth.token || ''}
                      onChange={(e) => updateReq({ auth: { ...request.auth, token: e.target.value } })}
                      placeholder="输入 Token 或 {{token}}"
                      className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAuthSecret((v) => !v)}
                      className="p-1.5 rounded bg-slate-900 border border-slate-800 text-slate-400 hover:text-strong"
                    >
                      {showAuthSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              )}

              {request.auth.type === 'basic' && (
                <>
                  <div className="flex items-center gap-3">
                    <label className="w-24 text-slate-400 shrink-0">Username</label>
                    <input
                      type="text"
                      value={request.auth.username || ''}
                      onChange={(e) => updateReq({ auth: { ...request.auth, username: e.target.value } })}
                      placeholder="用户名"
                      className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="w-24 text-slate-400 shrink-0">Password</label>
                    <div className="flex-1 flex items-center gap-1.5">
                      <input
                        type={showAuthSecret ? 'text' : 'password'}
                        value={request.auth.password || ''}
                        onChange={(e) => updateReq({ auth: { ...request.auth, password: e.target.value } })}
                        placeholder="密码"
                        className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAuthSecret((v) => !v)}
                        className="p-1.5 rounded bg-slate-900 border border-slate-800 text-slate-400 hover:text-strong"
                      >
                        {showAuthSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {request.auth.type === 'apikey' && (
                <>
                  <div className="flex items-center gap-3">
                    <label className="w-24 text-slate-400 shrink-0">Key 名称</label>
                    <input
                      type="text"
                      value={request.auth.apiKeyName || ''}
                      onChange={(e) => updateReq({ auth: { ...request.auth, apiKeyName: e.target.value } })}
                      placeholder="如 X-API-Key"
                      className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="w-24 text-slate-400 shrink-0">Value</label>
                    <input
                      type={showAuthSecret ? 'text' : 'password'}
                      value={request.auth.apiKeyValue || ''}
                      onChange={(e) => updateReq({ auth: { ...request.auth, apiKeyValue: e.target.value } })}
                      placeholder="密钥值或 {{apiKey}}"
                      className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="w-24 text-slate-400 shrink-0">添加到</label>
                    <select
                      value={request.auth.apiKeyIn || 'header'}
                      onChange={(e) =>
                        updateReq({ auth: { ...request.auth, apiKeyIn: e.target.value as 'header' | 'query' } })
                      }
                      className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200"
                    >
                      <option value="header">Header（请求头）</option>
                      <option value="query">Query Params（URL 参数）</option>
                    </select>
                  </div>
                </>
              )}
            </div>
          )}

          {reqTab === 'body' && (
            <div className="flex flex-col h-full gap-2">
              <div className="flex items-center gap-3 flex-wrap text-xs shrink-0">
                {(
                  [
                    { id: 'none', label: 'none' },
                    { id: 'json', label: 'JSON' },
                    { id: 'raw', label: 'Raw' },
                    { id: 'urlencoded', label: 'x-www-form-urlencoded' },
                    { id: 'formdata', label: 'form-data' },
                  ] as Array<{ id: APIRequestDef['body']['mode']; label: string }>
                ).map((m) => (
                  <label key={m.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name={`body-mode-${request.id}`}
                      checked={request.body.mode === m.id}
                      onChange={() => updateReq({ body: { ...request.body, mode: m.id } })}
                      className="accent-indigo-500"
                    />
                    <span className={request.body.mode === m.id ? 'text-strong font-medium' : 'text-slate-400'}>
                      {m.label}
                    </span>
                  </label>
                ))}

                {request.body.mode === 'json' && (
                  <div className="ml-auto flex items-center gap-2">
                    {!jsonValidation.ok && (
                      <span className="text-[11px] text-rose-400 truncate max-w-[260px]" title={jsonValidation.msg}>
                        JSON 格式错误
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleFormatJson}
                      className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px] text-indigo-300 hover:bg-slate-800"
                    >
                      格式化 JSON
                    </button>
                  </div>
                )}

                {request.body.mode === 'raw' && (
                  <select
                    value={request.body.rawType || 'text'}
                    onChange={(e) =>
                      updateReq({
                        body: { ...request.body, rawType: e.target.value as APIRequestDef['body']['rawType'] },
                      })
                    }
                    className="ml-auto bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    <option value="text">Text</option>
                    <option value="json">JSON</option>
                    <option value="xml">XML</option>
                    <option value="html">HTML</option>
                    <option value="javascript">JavaScript</option>
                  </select>
                )}
              </div>

              {request.body.mode === 'none' && (
                <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                  此请求不包含 Body
                </div>
              )}

              {(request.body.mode === 'json' || request.body.mode === 'raw') && (
                <textarea
                  value={request.body.raw || ''}
                  onChange={(e) => updateReq({ body: { ...request.body, raw: e.target.value } })}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      const el = e.currentTarget;
                      const start = el.selectionStart;
                      const end = el.selectionEnd;
                      const val = request.body.raw || '';
                      const next = val.slice(0, start) + '  ' + val.slice(end);
                      updateReq({ body: { ...request.body, raw: next } });
                      requestAnimationFrame(() => {
                        el.selectionStart = el.selectionEnd = start + 2;
                      });
                    }
                  }}
                  placeholder={request.body.mode === 'json' ? '{\n  "key": "value"\n}' : '输入原始请求内容...'}
                  className="flex-1 w-full min-h-[120px] bg-slate-900 border border-slate-800 rounded-lg p-3 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-none"
                />
              )}

              {request.body.mode === 'urlencoded' && (
                <KeyValueEditor
                  items={request.body.formItems || []}
                  keyPlaceholder="字段名"
                  valPlaceholder="字段值"
                  onChange={(formItems) => updateReq({ body: { ...request.body, formItems } })}
                />
              )}

              {request.body.mode === 'formdata' && (
                <div className="space-y-3">
                  <KeyValueEditor
                    items={request.body.formItems || []}
                    keyPlaceholder="文本字段名"
                    valPlaceholder="文本字段值"
                    onChange={(formItems) => updateReq({ body: { ...request.body, formItems } })}
                  />
                  <div className="border-t border-slate-800 pt-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-300 inline-flex items-center gap-1.5">
                        <FileUp className="w-3.5 h-3.5 text-indigo-400" />
                        文件附件 (multipart/form-data)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setFormFiles((prev) => [
                            ...prev,
                            { id: `f_${Date.now()}`, fieldName: 'file', file: null },
                          ])
                        }
                        className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        添加文件字段
                      </button>
                    </div>
                    {formFiles.map((entry) => (
                      <div key={entry.id} className="flex items-center gap-2 text-xs">
                        <input
                          type="text"
                          value={entry.fieldName}
                          onChange={(e) =>
                            setFormFiles((prev) =>
                              prev.map((x) => (x.id === entry.id ? { ...x, fieldName: e.target.value } : x)),
                            )
                          }
                          placeholder="字段名 (如 file)"
                          className="w-40 bg-slate-900 border border-slate-800 rounded px-2 py-1 font-mono text-slate-200"
                        />
                        <input
                          type="file"
                          onChange={(e) => {
                            const f = e.target.files?.[0] || null;
                            setFormFiles((prev) =>
                              prev.map((x) => (x.id === entry.id ? { ...x, file: f } : x)),
                            );
                          }}
                          className="flex-1 text-slate-300 file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:text-xs file:bg-slate-800 file:text-slate-200"
                        />
                        <button
                          type="button"
                          onClick={() => setFormFiles((prev) => prev.filter((x) => x.id !== entry.id))}
                          className="text-slate-400 hover:text-rose-400 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {reqTab === 'settings' && (
            <div className="max-w-lg space-y-3 text-xs">
              <div className="flex items-center justify-between gap-4 py-1">
                <div>
                  <div className="font-medium text-strong">请求超时（秒）</div>
                  <div className="text-[11px] text-slate-500">范围 1 ~ 300 秒，默认 30 秒</div>
                </div>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={request.settings.timeoutSec || 30}
                  onChange={(e) =>
                    updateReq({
                      settings: { ...request.settings, timeoutSec: Number(e.target.value) || 30 },
                    })
                  }
                  className="w-24 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1 text-right font-mono text-strong"
                />
              </div>
              <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
                <div>
                  <div className="font-medium text-strong">自动跟随重定向 (301/302/307)</div>
                  <div className="text-[11px] text-slate-500">关闭后可直接查看 3xx Location 响应头</div>
                </div>
                <input
                  type="checkbox"
                  checked={request.settings.followRedirects}
                  onChange={(e) =>
                    updateReq({ settings: { ...request.settings, followRedirects: e.target.checked } })
                  }
                  className="accent-indigo-500 w-4 h-4"
                />
              </label>
              <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
                <div>
                  <div className="font-medium text-strong inline-flex items-center gap-1.5">
                    忽略 HTTPS 自签名证书校验
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                  </div>
                  <div className="text-[11px] text-slate-500">用于测试内网自签名证书服务</div>
                </div>
                <input
                  type="checkbox"
                  checked={request.settings.insecureTls}
                  onChange={(e) =>
                    updateReq({ settings: { ...request.settings, insecureTls: e.target.checked } })
                  }
                  className="accent-indigo-500 w-4 h-4"
                />
              </label>
            </div>
          )}
        </div>
      </div>

      {/* Draggable Split Bar */}
      <div
        onMouseDown={startSplitDrag}
        className="h-1.5 shrink-0 bg-slate-900 border-y border-slate-800 cursor-row-resize hover:bg-indigo-500/30 transition-colors"
        title="上下拖动调整请求/响应区域比例"
      />

      {/* Bottom Pane: Response Viewer */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-slate-950">
        {/* Response Status Bar */}
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-slate-800 bg-slate-900/60 shrink-0 text-xs flex-wrap">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'body', label: 'Body' },
                { id: 'headers', label: `Headers (${response?.headers?.length || 0})` },
                { id: 'cookies', label: `Cookies (${response?.cookies?.length || 0})` },
              ] as Array<{ id: RespTab; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setRespTab(t.id)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  respTab === t.id
                    ? 'bg-slate-800 text-strong'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {response && (
            <div className="ml-auto flex items-center gap-2 flex-wrap">
              {response.statusCode > 0 && (
                <span className={`px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${statusBadgeColor(response.statusCode)}`}>
                  {response.statusText || response.statusCode}
                </span>
              )}
              <span className="text-[11px] text-slate-400 font-mono">{response.durationMs} ms</span>
              <span className="text-[11px] text-slate-400 font-mono">{formatBytes(response.sizeBytes)}</span>
              {response.truncated && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                  已截断 (20MB)
                </span>
              )}
              <button
                type="button"
                onClick={handleCopyResponse}
                className="p-1 rounded text-slate-400 hover:text-strong hover:bg-slate-800"
                title="复制响应体"
              >
                {copiedResp ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={handleDownloadResponse}
                className="p-1 rounded text-slate-400 hover:text-strong hover:bg-slate-800"
                title="下载响应内容"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Response Content */}
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {sending ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              <span>正在发送请求{request.settings.sshHostId ? '（经由 SSH 跳板机）' : ''}...</span>
            </div>
          ) : sendError && (!response || !response.ok) ? (
            <div className="p-4">
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-400">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <div className="font-semibold">请求失败</div>
                  <div className="font-mono break-all">{sendError}</div>
                  {response?.resolvedUrl && (
                    <div className="text-[11px] text-slate-400 break-all">目标地址: {response.resolvedUrl}</div>
                  )}
                </div>
              </div>
            </div>
          ) : !response ? (
            <div className="flex-1 flex flex-col items-center justify-center text-xs text-slate-500 gap-1">
              <Send className="w-6 h-6 text-slate-700 mb-1" />
              <span>输入 URL 并点击「发送」或按 Ctrl+Enter 发起接口测试</span>
              <span className="text-[11px] text-slate-600">支持环境变量 {'{{var}}'} · SSH 跳板机透传 · Postman v2.1 / cURL 导入</span>
            </div>
          ) : respTab === 'body' ? (
            <div className="flex-1 flex flex-col min-h-0">
              {!response.isBinary && (
                <div className="flex items-center gap-2 px-3 py-1.5 border-b border-slate-800/70 text-[11px] shrink-0">
                  <div className="inline-flex rounded bg-slate-900 border border-slate-800 p-0.5">
                    <button
                      type="button"
                      onClick={() => setRespViewMode('pretty')}
                      className={`px-2 py-0.5 rounded ${respViewMode === 'pretty' ? 'bg-slate-800 text-strong' : 'text-slate-400'}`}
                    >
                      Pretty
                    </button>
                    <button
                      type="button"
                      onClick={() => setRespViewMode('raw')}
                      className={`px-2 py-0.5 rounded ${respViewMode === 'raw' ? 'bg-slate-800 text-strong' : 'text-slate-400'}`}
                    >
                      Raw
                    </button>
                    {isSseResp && (
                      <button
                        type="button"
                        onClick={() => setRespViewMode('sse')}
                        className={`px-2 py-0.5 rounded ${respViewMode === 'sse' ? 'bg-slate-800 text-strong' : 'text-slate-400'}`}
                      >
                        SSE ({sseEvents.length})
                      </button>
                    )}
                  </div>

                  <div className="relative flex-1 max-w-xs">
                    <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={respSearch}
                      onChange={(e) => setRespSearch(e.target.value)}
                      placeholder="过滤响应行..."
                      className="w-full bg-slate-900 border border-slate-800 rounded pl-6 pr-5 py-0.5 text-[11px] text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                    {respSearch && (
                      <button
                        type="button"
                        onClick={() => setRespSearch('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setRespWrap((w) => !w)}
                    className={`ml-auto p-1 rounded border ${
                      respWrap
                        ? 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300'
                        : 'bg-slate-900 border-slate-800 text-slate-400'
                    }`}
                    title="自动换行"
                  >
                    <WrapText className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="flex-1 overflow-auto p-3 min-h-0">
                {isImageResp && response.bodyBase64 ? (
                  <div className="flex flex-col items-center justify-center gap-3 p-4">
                    <img
                      src={`data:${response.contentType};base64,${response.bodyBase64}`}
                      alt="Response Preview"
                      className="max-w-full max-h-[360px] rounded border border-slate-800 shadow"
                    />
                    <span className="text-[11px] text-slate-400 font-mono">
                      {response.contentType} · {formatBytes(response.sizeBytes)}
                    </span>
                  </div>
                ) : response.isBinary ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-8 text-xs text-slate-400">
                    <div>二进制响应 ({response.contentType || 'application/octet-stream'})</div>
                    <div className="font-mono">{formatBytes(response.sizeBytes)}</div>
                    <button
                      type="button"
                      onClick={handleDownloadResponse}
                      className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载到本地
                    </button>
                  </div>
                ) : respViewMode === 'sse' ? (
                  <div className="space-y-2">
                    {sseEvents.map((ev) => (
                      <div key={ev.index} className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
                        <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono">
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300">#{ev.index}</span>
                          <span>event: {ev.event}</span>
                          {ev.id && <span>id: {ev.id}</span>}
                        </div>
                        <pre className="font-mono text-xs text-slate-200 whitespace-pre-wrap break-all">{ev.data}</pre>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre
                    className={`font-mono text-xs text-slate-200 leading-relaxed select-text ${
                      respWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                    }`}
                  >
                    {displayedResponseText || <span className="text-slate-500">(空响应体)</span>}
                  </pre>
                )}
              </div>
            </div>
          ) : respTab === 'headers' ? (
            <div className="flex-1 overflow-auto p-3">
              <table className="w-full text-xs border border-slate-800 rounded-lg overflow-hidden">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="text-left py-1.5 px-3 font-medium w-1/3">Header</th>
                    <th className="text-left py-1.5 px-3 font-medium">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {(response.headers || []).map((h, i) => (
                    <tr key={i} className="hover:bg-slate-900/50">
                      <td className="py-1.5 px-3 text-indigo-300 break-all">{h.key}</td>
                      <td className="py-1.5 px-3 text-slate-200 break-all select-text">{h.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="flex-1 overflow-auto p-3">
              {(response.cookies || []).length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">该响应未设置 Cookie</div>
              ) : (
                <table className="w-full text-xs border border-slate-800 rounded-lg overflow-hidden">
                  <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="text-left py-1.5 px-3 font-medium">Name</th>
                      <th className="text-left py-1.5 px-3 font-medium">Value</th>
                      <th className="text-left py-1.5 px-3 font-medium">Domain / Path</th>
                      <th className="text-left py-1.5 px-3 font-medium">Flags</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono">
                    {response.cookies.map((c, i) => (
                      <tr key={i} className="hover:bg-slate-900/50">
                        <td className="py-1.5 px-3 text-indigo-300">{c.name}</td>
                        <td className="py-1.5 px-3 text-slate-200 break-all select-text">{c.value}</td>
                        <td className="py-1.5 px-3 text-slate-400">
                          {c.domain || '-'} {c.path || '/'}
                        </td>
                        <td className="py-1.5 px-3 text-slate-400">
                          {[c.httpOnly && 'HttpOnly', c.secure && 'Secure'].filter(Boolean).join(', ') || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Save To Collection Modal */}
      {showSaveAsModal && (
        <SaveToCollectionModal
          request={request}
          collections={collections}
          defaultCollectionId={collectionId}
          defaultFolderId={folderId}
          onClose={() => setShowSaveAsModal(false)}
          onSaved={async (colId, fldId, updatedReq) => {
            onChangeRequest(updatedReq, false);
            onSavedToCollection(colId, fldId);
            await onRefreshAll();
            setShowSaveAsModal(false);
            setSaveToast('已保存到集合');
            setTimeout(() => setSaveToast(''), 1800);
          }}
        />
      )}
    </div>
  );
};

// --- KeyValueEditor ---

interface KeyValueEditorProps {
  items: APIKeyValue[];
  keyPlaceholder: string;
  valPlaceholder: string;
  onChange: (next: APIKeyValue[]) => void;
}

const KeyValueEditor: React.FC<KeyValueEditorProps> = ({
  items,
  keyPlaceholder,
  valPlaceholder,
  onChange,
}) => {
  const rows: APIKeyValue[] = [...items, { key: '', value: '', description: '', enabled: true }];

  const updateRow = (idx: number, patch: Partial<APIKeyValue>) => {
    const next = [...items];
    if (idx === items.length) {
      next.push({ key: '', value: '', description: '', enabled: true, ...patch });
    } else {
      next[idx] = { ...next[idx], ...patch };
    }
    onChange(next);
  };

  return (
    <div className="border border-slate-800 rounded-lg overflow-hidden">
      <table className="w-full text-xs">
        <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
          <tr>
            <th className="w-8 py-1.5 px-2"></th>
            <th className="text-left py-1.5 px-2 font-medium w-1/3">Key</th>
            <th className="text-left py-1.5 px-2 font-medium">Value</th>
            <th className="text-left py-1.5 px-2 font-medium w-1/4">备注</th>
            <th className="w-8 py-1.5 px-2"></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {rows.map((row, idx) => {
            const isDraft = idx === items.length;
            return (
              <tr key={idx} className={row.enabled ? '' : 'opacity-50'}>
                <td className="px-2 py-1 text-center">
                  {!isDraft && (
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
                      className="accent-indigo-500"
                    />
                  )}
                </td>
                <td className="px-2 py-1">
                  <input
                    type="text"
                    value={row.key}
                    placeholder={keyPlaceholder}
                    onChange={(e) => updateRow(idx, { key: e.target.value })}
                    className="w-full bg-transparent font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none"
                  />
                </td>
                <td className="px-2 py-1">
                  <input
                    type="text"
                    value={row.value}
                    placeholder={valPlaceholder}
                    onChange={(e) => updateRow(idx, { value: e.target.value })}
                    className="w-full bg-transparent font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none"
                  />
                </td>
                <td className="px-2 py-1">
                  <input
                    type="text"
                    value={row.description || ''}
                    placeholder="可选说明"
                    onChange={(e) => updateRow(idx, { description: e.target.value })}
                    className="w-full bg-transparent text-slate-400 placeholder:text-slate-600 focus:outline-none"
                  />
                </td>
                <td className="px-2 py-1 text-center">
                  {!isDraft && (
                    <button
                      type="button"
                      onClick={() => onChange(items.filter((_, i) => i !== idx))}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

// --- SaveToCollectionModal ---

interface SaveToCollectionModalProps {
  request: APIRequestDef;
  collections: APICollection[];
  defaultCollectionId?: string;
  defaultFolderId?: string;
  onClose: () => void;
  onSaved: (collectionId: string, folderId: string | undefined, updatedReq: APIRequestDef) => Promise<void>;
}

const SaveToCollectionModal: React.FC<SaveToCollectionModalProps> = ({
  request,
  collections,
  defaultCollectionId,
  defaultFolderId,
  onClose,
  onSaved,
}) => {
  const [reqName, setReqName] = useState(request.name || request.url || '新建请求');
  const [selectedColId, setSelectedColId] = useState(defaultCollectionId || collections[0]?.id || '__new__');
  const [newColName, setNewColName] = useState('');
  const [selectedFolderId, setSelectedFolderId] = useState(defaultFolderId || '');
  const [saving, setSaving] = useState(false);

  const selectedCol = collections.find((c) => c.id === selectedColId);
  const folderOptions = useMemo(() => {
    const out: Array<{ id: string; label: string }> = [];
    const walk = (folders: APIFolder[] | undefined, prefix: string) => {
      for (const f of folders || []) {
        const label = prefix ? `${prefix} / ${f.name}` : f.name;
        out.push({ id: f.id, label });
        walk(f.folders, label);
      }
    };
    walk(selectedCol?.folders, '');
    return out;
  }, [selectedCol]);

  const handleConfirm = async () => {
    setSaving(true);
    try {
      const updatedReq: APIRequestDef = {
        ...request,
        name: reqName.trim() || '未命名请求',
      };
      if (selectedColId === '__new__' || !selectedCol) {
        const res = await apiClient.saveCollection({
          id: '',
          name: newColName.trim() || '默认集合',
          folders: [],
          requests: [updatedReq],
        });
        await onSaved(res.collection.id, undefined, updatedReq);
      } else {
        const updatedCol = upsertRequestInCollection(selectedCol, updatedReq, selectedFolderId || undefined);
        await apiClient.saveCollection(updatedCol);
        await onSaved(selectedCol.id, selectedFolderId || undefined, updatedReq);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <span className="text-sm font-semibold text-strong">保存请求到集合</span>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-strong">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400">请求名称</label>
            <input
              type="text"
              value={reqName}
              onChange={(e) => setReqName(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-strong focus:outline-none focus:border-indigo-500"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400">目标集合</label>
            <select
              value={selectedColId}
              onChange={(e) => {
                setSelectedColId(e.target.value);
                setSelectedFolderId('');
              }}
              className="w-full bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-slate-200 focus:outline-none focus:border-indigo-500"
            >
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="__new__">+ 新建集合...</option>
            </select>
          </div>
          {selectedColId === '__new__' && (
            <div className="space-y-1">
              <label className="text-slate-400">新集合名称</label>
              <input
                type="text"
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="例如：生产接口集合"
                className="w-full bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-strong focus:outline-none focus:border-indigo-500"
              />
            </div>
          )}
          {selectedColId !== '__new__' && folderOptions.length > 0 && (
            <div className="space-y-1">
              <label className="text-slate-400">目标文件夹（可选）</label>
              <select
                value={selectedFolderId}
                onChange={(e) => setSelectedFolderId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-slate-200"
              >
                <option value="">根目录</option>
                {folderOptions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-800 bg-slate-950/60">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md text-xs text-slate-300 hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={saving}
            className="px-4 py-1.5 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
          >
            {saving ? '保存中...' : '确认保存'}
          </button>
        </div>
      </div>
    </div>
  );
};

// --- Helpers ---

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

function guessExtension(ct: string): string {
  const lower = (ct || '').toLowerCase();
  if (lower.includes('json')) return 'json';
  if (lower.includes('xml')) return 'xml';
  if (lower.includes('html')) return 'html';
  if (lower.includes('png')) return 'png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('pdf')) return 'pdf';
  if (lower.includes('csv')) return 'csv';
  return 'txt';
}

function upsertRequestInCollection(col: APICollection, req: APIRequestDef, folderId?: string): APICollection {
  const copy: APICollection = JSON.parse(JSON.stringify(col));

  // Update in place if req.id already exists anywhere in this collection
  let replaced = false;
  copy.requests = (copy.requests || []).map((r) => {
    if (r.id === req.id) {
      replaced = true;
      return req;
    }
    return r;
  });
  const replaceInFolders = (folders?: APIFolder[]) => {
    for (const f of folders || []) {
      f.requests = (f.requests || []).map((r) => {
        if (r.id === req.id) {
          replaced = true;
          return req;
        }
        return r;
      });
      replaceInFolders(f.folders);
    }
  };
  if (!replaced) replaceInFolders(copy.folders);
  if (replaced) return copy;

  // Otherwise insert into requested folder or root
  if (folderId) {
    const findFolder = (folders?: APIFolder[]): APIFolder | null => {
      for (const f of folders || []) {
        if (f.id === folderId) return f;
        const hit = findFolder(f.folders);
        if (hit) return hit;
      }
      return null;
    };
    const target = findFolder(copy.folders);
    if (target) {
      target.requests = [...(target.requests || []), req];
      return copy;
    }
  }
  copy.requests = [...(copy.requests || []), req];
  return copy;
}
