import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Edit2,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  AI_PROVIDER_PRESETS,
  aiApi,
  type AIApprovalMode,
  type AIProtocol,
  type AIProviderView,
  type AISettings,
} from '../api/ai';

interface Props {
  onProvidersChanged?: () => void;
}

export function AISettingsPanel({ onProvidersChanged }: Props) {
  const [providers, setProviders] = useState<AIProviderView[]>([]);
  const [settings, setSettings] = useState<AISettings>({ terminalApprovalMode: 'readonly_auto' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Form state (null = list view; 'new' or provider.id = form view)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [preset, setPreset] = useState('vllm');
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<AIProtocol>('openai');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8000/v1');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [isDefault, setIsDefault] = useState(true);

  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await aiApi.listProviders();
      setProviders(res.providers || []);
      if (res.settings) {
        setSettings(res.settings);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 AI 配置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const applyPreset = (presetId: string) => {
    const found = AI_PROVIDER_PRESETS.find((p) => p.id === presetId) || AI_PROVIDER_PRESETS[0];
    setPreset(found.id);
    setProtocol(found.protocol);
    setBaseUrl(found.defaultBaseUrl);
    if (!name.trim() || AI_PROVIDER_PRESETS.some((p) => p.label === name.trim())) {
      setName(found.label);
    }
    setFetchedModels([]);
    setTestResult(null);
  };

  const openCreateForm = () => {
    setEditingId('new');
    setPreset('vllm');
    setName('内网 vLLM');
    setProtocol('openai');
    setBaseUrl('http://127.0.0.1:8000/v1');
    setModel('');
    setApiKey('');
    setShowKey(false);
    setHasSavedKey(false);
    setClearApiKey(false);
    setIsDefault(providers.length === 0);
    setFetchedModels([]);
    setTestResult(null);
    setError('');
  };

  const openEditForm = (p: AIProviderView) => {
    setEditingId(p.id);
    setPreset(p.preset || 'custom');
    setName(p.name);
    setProtocol(p.protocol);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setApiKey('');
    setShowKey(false);
    setHasSavedKey(p.hasApiKey);
    setClearApiKey(false);
    setIsDefault(p.isDefault);
    setFetchedModels([]);
    setTestResult(null);
    setError('');
  };

  const handleFetchModels = async () => {
    if (!baseUrl.trim()) {
      setTestResult({ ok: false, message: '请先填写 API 地址（例如 http://192.168.x.x:8000/v1）' });
      return;
    }
    setFetchingModels(true);
    setTestResult(null);
    try {
      const res = await aiApi.listModels({
        providerId: editingId && editingId !== 'new' ? editingId : undefined,
        protocol,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
      });
      const list = res.models || [];
      setFetchedModels(list);
      if (list.length > 0) {
        if (!model.trim()) {
          setModel(list[0]);
        }
        setTestResult({ ok: true, message: `成功从服务拉取到 ${list.length} 个可用模型` });
      } else {
        setTestResult({ ok: false, message: '服务返回空模型列表，请手动填写模型 ID' });
      }
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : '拉取模型列表失败' });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    if (!baseUrl.trim() || !model.trim()) {
      setTestResult({ ok: false, message: '请填写 API 地址和模型 ID 后再测试' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await aiApi.testProvider({
        providerId: editingId && editingId !== 'new' ? editingId : undefined,
        protocol,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult({
        ok: true,
        message: `连接成功！延迟 ${res.latencyMs} ms${res.reply ? ` · 返回: ${res.reply}` : ''}`,
      });
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : '连接测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveProvider = async (e: FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !model.trim()) {
      setError('请填写 API 地址和模型名称');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: name.trim() || model.trim(),
        preset,
        protocol,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
        clearApiKey,
        isDefault,
      };
      if (editingId === 'new') {
        await aiApi.createProvider(payload);
        setNotice('已保存 AI 模型配置');
      } else if (editingId) {
        await aiApi.updateProvider(editingId, payload);
        setNotice('已更新 AI 模型配置');
      }
      setEditingId(null);
      await loadAll();
      onProvidersChanged?.();
      setTimeout(() => setNotice(''), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p: AIProviderView) => {
    if (!window.confirm(`确定删除 AI 模型配置「${p.name}」吗？`)) return;
    try {
      await aiApi.deleteProvider(p.id);
      await loadAll();
      onProvidersChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleSetDefault = async (p: AIProviderView) => {
    if (p.isDefault) return;
    try {
      await aiApi.updateProvider(p.id, {
        name: p.name,
        preset: p.preset,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        model: p.model,
        isDefault: true,
      });
      await loadAll();
      onProvidersChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '设置默认模型失败');
    }
  };

  const handleApprovalModeChange = async (mode: AIApprovalMode) => {
    try {
      const res = await aiApi.updateSettings({ terminalApprovalMode: mode });
      setSettings(res.settings);
      setNotice('已更新终端命令审批策略');
      setTimeout(() => setNotice(''), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新审批策略失败');
    }
  };

  const activePresetMeta = AI_PROVIDER_PRESETS.find((p) => p.id === preset) || AI_PROVIDER_PRESETS[0];

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-xs text-content-muted gap-2">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
        <span>正在加载 AI 模型配置...</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
          {error}
        </div>
      )}

      {/* Provider Editor Form */}
      {editingId ? (
        <form onSubmit={handleSaveProvider} className="space-y-3.5 rounded-xl border border-interaction/[0.1] bg-surface-base/40 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-strong flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              {editingId === 'new' ? '添加 AI 模型供应商' : '编辑 AI 模型供应商'}
            </h3>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              className="text-xs text-content-muted hover:text-strong"
            >
              返回列表
            </button>
          </div>

          {/* Preset Quick Picker */}
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-content-muted">快速选择服务模板</label>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
              {AI_PROVIDER_PRESETS.map((item) => {
                const selected = preset === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => applyPreset(item.id)}
                    className={`relative rounded-md border px-2 py-1.5 text-center text-[11px] font-medium transition-colors ${
                      selected
                        ? 'border-accent bg-accent/15 text-strong shadow-xs'
                        : 'border-interaction/[0.08] bg-surface-panel text-content-muted hover:border-interaction/[0.2] hover:text-strong'
                    }`}
                  >
                    <span className="block truncate">{item.label}</span>
                    {item.badge && (
                      <span className="mt-0.5 inline-block rounded bg-indigo-500/20 px-1 text-[9px] text-indigo-300">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-content-muted">{activePresetMeta.description}</p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-content-secondary">显示名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：内网 vLLM - Qwen2.5-72B"
                className="w-full rounded-md border border-interaction/[0.15] bg-surface-base px-2.5 py-1.5 text-xs text-strong outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-content-secondary">接口协议</label>
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as AIProtocol)}
                className="w-full rounded-md border border-interaction/[0.15] bg-surface-base px-2.5 py-1.5 text-xs text-strong outline-none focus:border-accent"
              >
                <option value="openai">OpenAI 兼容协议（vLLM / Ollama / DeepSeek / 通义等）</option>
                <option value="claude">Anthropic Claude 原生协议</option>
                <option value="gemini">Google Gemini 原生协议</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-content-secondary">
              API 地址 (Base URL) <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://192.168.x.x:8000/v1"
              className="w-full rounded-md border border-interaction/[0.15] bg-surface-base px-2.5 py-1.5 font-mono text-xs text-strong outline-none focus:border-accent"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs text-content-secondary">
                API Key {activePresetMeta.apiKeyOptional ? '（选填，内网无鉴权可留空）' : ''}
              </label>
              {hasSavedKey && !clearApiKey && (
                <button
                  type="button"
                  onClick={() => {
                    setClearApiKey(true);
                    setApiKey('');
                  }}
                  className="text-[11px] text-rose-400 hover:underline"
                >
                  清除已保存 Key
                </button>
              )}
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (e.target.value) setClearApiKey(false);
                }}
                placeholder={
                  hasSavedKey && !clearApiKey
                    ? '••••••••（已通过本机密钥加密保存，留空保持不变）'
                    : activePresetMeta.apiKeyPlaceholder
                }
                className="w-full rounded-md border border-interaction/[0.15] bg-surface-base py-1.5 pl-2.5 pr-9 font-mono text-xs text-strong outline-none focus:border-accent"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-content-muted hover:text-strong"
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs text-content-secondary">
                模型 ID (Model) <span className="text-rose-400">*</span>
              </label>
              <button
                type="button"
                onClick={() => void handleFetchModels()}
                disabled={fetchingModels || !baseUrl.trim()}
                className="inline-flex items-center gap-1 rounded bg-interaction/[0.08] px-2 py-0.5 text-[11px] font-medium text-indigo-400 hover:bg-interaction/[0.15] disabled:opacity-40"
              >
                {fetchingModels ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                <span>拉取模型列表</span>
              </button>
            </div>
            <input
              type="text"
              required
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={activePresetMeta.modelPlaceholder}
              className="w-full rounded-md border border-interaction/[0.15] bg-surface-base px-2.5 py-1.5 font-mono text-xs text-strong outline-none focus:border-accent"
            />
            {fetchedModels.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {fetchedModels.slice(0, 12).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModel(m)}
                    className={`rounded border px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                      model === m
                        ? 'border-indigo-500 bg-indigo-500/20 text-indigo-300'
                        : 'border-interaction/[0.1] bg-surface-panel text-content-muted hover:text-strong'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-content-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="rounded border-interaction/[0.2]"
            />
            <span>设为默认 AI 模型</span>
          </label>

          {testResult && (
            <div
              className={`rounded-md border px-2.5 py-2 text-xs ${
                testResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
              }`}
            >
              {testResult.message}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-interaction/[0.08] pt-3">
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={testing || saving}
              className="apple-btn-secondary px-3 py-1.5 text-xs"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
              <span>测试连接</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="apple-btn-secondary px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="apple-btn-primary px-3.5 py-1.5 text-xs"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>保存配置</span>
              </button>
            </div>
          </div>
        </form>
      ) : (
        /* Saved Providers List */
        <section>
          <div className="mb-2.5 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold text-strong">已配置的 AI 模型</h3>
              <p className="text-[11px] text-content-muted">
                首选支持内网 vLLM（OpenAI 兼容接口），API Key 采用本机加密存储
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateForm}
              className="apple-btn-primary px-2.5 py-1 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>添加模型</span>
            </button>
          </div>

          {providers.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-interaction/[0.15] bg-surface-base/30 px-4 py-8 text-center">
              <Sparkles className="h-7 w-7 text-indigo-400/80 mb-2" />
              <div className="text-xs font-medium text-strong">尚未配置 AI 模型服务</div>
              <p className="mt-1 max-w-sm text-[11px] text-content-muted">
                配置内网 vLLM 地址后，即可在 SSH 终端和 SQL 编辑器中使用 AI 运维排查与 SQL 智能编写功能。
              </p>
              <button
                type="button"
                onClick={openCreateForm}
                className="apple-btn-primary mt-3 px-3.5 py-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>配置内网 vLLM / 模型</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {providers.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-interaction/[0.1] bg-surface-base/40 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-semibold text-strong">{p.name}</span>
                      {p.isDefault && (
                        <span className="rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-medium text-indigo-400">
                          默认
                        </span>
                      )}
                      <span className="rounded bg-interaction/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-content-muted">
                        {p.protocol}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-content-muted">
                      {p.model} · {p.baseUrl}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!p.isDefault && (
                      <button
                        type="button"
                        onClick={() => void handleSetDefault(p)}
                        title="设为默认"
                        className="rounded p-1.5 text-content-muted hover:bg-interaction/[0.1] hover:text-amber-400"
                      >
                        <Star className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditForm(p)}
                      title="编辑"
                      className="rounded p-1.5 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p)}
                      title="删除"
                      className="rounded p-1.5 text-content-muted hover:bg-rose-500/15 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Terminal Shell Approval Policy */}
      <section className="border-t border-interaction/[0.08] pt-4">
        <h3 className="mb-2 text-xs font-semibold text-strong">SSH 终端命令安全审批策略</h3>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => void handleApprovalModeChange('readonly_auto')}
            className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${
              settings.terminalApprovalMode === 'readonly_auto'
                ? 'border-accent bg-accent/10'
                : 'border-interaction/[0.1] bg-surface-base/30 hover:border-interaction/[0.2]'
            }`}
          >
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div>
              <div className="text-xs font-semibold text-strong">只读自动 · 写/高危审批（推荐）</div>
              <div className="mt-0.5 text-[11px] text-content-muted leading-relaxed">
                `ls`、`df`、`nvidia-smi`、`docker ps`、`cat` 等只读排查命令自动执行；修改、删除、重启等命令弹窗确认。
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => void handleApprovalModeChange('always_ask')}
            className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${
              settings.terminalApprovalMode === 'always_ask'
                ? 'border-accent bg-accent/10'
                : 'border-interaction/[0.1] bg-surface-base/30 hover:border-interaction/[0.2]'
            }`}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <div className="text-xs font-semibold text-strong">全部命令人工审批</div>
              <div className="mt-0.5 text-[11px] text-content-muted leading-relaxed">
                最高严格级别：AI 发起的每一条 SSH Shell 命令都必须先经您手动点击「允许执行」。
              </div>
            </div>
          </button>
        </div>
      </section>
    </div>
  );
}
