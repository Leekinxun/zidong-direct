export type AIProtocol = 'openai' | 'claude' | 'gemini';
export type AIApprovalMode = 'readonly_auto' | 'always_ask';
export type AIProfile = 'terminal' | 'sql' | 'global';

export interface AIProviderView {
  id: string;
  name: string;
  preset: string;
  protocol: AIProtocol;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  maxTokens: number;
  temperature: number;
  isDefault: boolean;
}

export interface AIProviderInput {
  name: string;
  preset: string;
  protocol: AIProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
  maxTokens?: number;
  temperature?: number;
  isDefault?: boolean;
}

export interface AISettings {
  terminalApprovalMode: AIApprovalMode;
}

export interface AIProviderPreset {
  id: string;
  label: string;
  badge?: string;
  description: string;
  protocol: AIProtocol;
  defaultBaseUrl: string;
  modelPlaceholder: string;
  apiKeyPlaceholder: string;
  apiKeyOptional?: boolean;
}

export const AI_PROVIDER_PRESETS: AIProviderPreset[] = [
  {
    id: 'vllm',
    label: '内网 vLLM',
    badge: '默认推荐',
    description: '内网自建 vLLM OpenAI 兼容服务（MiniMax-M2.5 推荐启动参数：--enable-auto-tool-choice --tool-call-parser minimax_m2 --reasoning-parser minimax_m2_append_think）。',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    modelPlaceholder: '可点击「拉取模型」自动获取，如 MiniMax-M2.5 / Qwen2.5-72B',
    apiKeyPlaceholder: '可留空（若 vLLM 启动了 --api-key 再填写）',
    apiKeyOptional: true,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    description: '本地或内网 Ollama 服务（OpenAI 兼容模式）。',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    modelPlaceholder: 'qwen2.5-coder:32b / deepseek-r1:32b',
    apiKeyPlaceholder: '可留空',
    apiKeyOptional: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    description: 'DeepSeek 官方 OpenAI 兼容接口（支持 deepseek-reasoner 思考链）。',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    modelPlaceholder: 'deepseek-chat / deepseek-reasoner',
    apiKeyPlaceholder: 'sk-...',
  },
  {
    id: 'bailian',
    label: '阿里百炼 (Qwen)',
    description: '阿里云百炼 / DashScope OpenAI 兼容接口。',
    protocol: 'openai',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelPlaceholder: 'qwen-plus / qwen3-coder-plus / qwen-max',
    apiKeyPlaceholder: 'sk-...',
  },
  {
    id: 'glm',
    label: '智谱 GLM',
    description: '智谱开放平台 OpenAI 兼容接口。',
    protocol: 'openai',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelPlaceholder: 'glm-4-plus / glm-4-air',
    apiKeyPlaceholder: 'apikey...',
  },
  {
    id: 'kimi',
    label: 'Kimi (Moonshot)',
    description: 'Moonshot / Kimi OpenAI 兼容接口。',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    modelPlaceholder: 'kimi-latest / moonshot-v1-32k',
    apiKeyPlaceholder: 'sk-...',
  },
  {
    id: 'openai',
    label: 'OpenAI 官方',
    description: 'OpenAI Chat Completions 接口。',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    modelPlaceholder: 'gpt-4o / gpt-4.1 / o3-mini',
    apiKeyPlaceholder: 'sk-...',
  },
  {
    id: 'claude',
    label: 'Claude',
    description: 'Anthropic Claude 原生 Messages 协议。',
    protocol: 'claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    modelPlaceholder: 'claude-sonnet-4-5 / claude-3-5-sonnet-latest',
    apiKeyPlaceholder: 'sk-ant-...',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    description: 'Google Gemini 原生协议。',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    modelPlaceholder: 'gemini-2.5-pro / gemini-2.5-flash',
    apiKeyPlaceholder: 'AIza...',
  },
  {
    id: 'custom',
    label: '自定义兼容接口',
    description: '支持任意自定义 Base URL 与协议（OpenAI / Claude / Gemini）。',
    protocol: 'openai',
    defaultBaseUrl: '',
    modelPlaceholder: '输入模型 ID',
    apiKeyPlaceholder: 'sk-... 或留空',
    apiKeyOptional: true,
  },
];

export interface AIChatContext {
  terminalSessionId?: string;
  terminalBuffer?: string;
  hostLabel?: string;
  connectionId?: string;
  database?: string;
  schema?: string;
  engine?: string;
  editorSql?: string;
  aiSessionId?: string;
  boundHostIds?: string[];
  boundConnIds?: string[];
}

export interface AISessionSummary {
  id: string;
  title: string;
  providerId?: string;
  boundHostIds?: string[];
  boundConnIds?: string[];
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AISession extends AISessionSummary {
  messages: any[];
}

export interface AIFileSnapshotView {
  id: string;
  sessionKey?: string;
  targetType: string;
  targetId: string;
  targetLabel?: string;
  filePath: string;
  existedBefore: boolean;
  diff: string;
  additions: number;
  deletions: number;
  createdAt: number;
  rolledBack: boolean;
  rolledBackAt?: number;
}

export interface AIUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type AIStreamEvent =
  | { event: 'run_started'; data: { runId: string; model: string; providerName: string } }
  | { event: 'thinking'; data: { delta: string } }
  | { event: 'text'; data: { delta: string } }
  | { event: 'notice'; data: { message: string } }
  | {
      event: 'tool_call';
      data: {
        id: string;
        name: string;
        arguments: Record<string, unknown>;
        autoApproved?: boolean;
        readOnly?: boolean;
        summary?: string;
      };
    }
  | {
      event: 'approval_required';
      data: {
        approvalId: string;
        toolCallId: string;
        kind: 'shell' | 'docker' | 'file_edit';
        command: string;
        filePath?: string;
        hostLabel?: string;
        diff?: string;
        additions?: number;
        deletions?: number;
        existedBefore?: boolean;
        reason?: string;
        readOnly?: boolean;
      };
    }
  | {
      event: 'tool_result';
      data: {
        id: string;
        name: string;
        output?: string;
        error?: string;
        rejected?: boolean;
        truncated?: boolean;
      };
    }
  | {
      event: 'sql_draft';
      data: {
        id: string;
        sql: string;
        mode: 'replace' | 'append';
        explanation?: string;
      };
    }
  | {
      event: 'file_diff';
      data: {
        id: string;
        snapshotId: string;
        filePath: string;
        hostLabel?: string;
        diff: string;
        additions: number;
        deletions: number;
        existedBefore: boolean;
      };
    }
  | { event: 'usage'; data: AIUsage }
  | { event: 'error'; data: { message: string } }
  | { event: 'done'; data: { aborted?: boolean; error?: boolean } };

async function requestAIJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  let parsed: any = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    throw new Error(parsed?.message || `请求失败（HTTP ${res.status}）`);
  }
  return parsed as T;
}

export const aiApi = {
  listProviders: () =>
    requestAIJSON<{ providers: AIProviderView[]; settings: AISettings }>('/api/ai/providers'),

  createProvider: (input: AIProviderInput) =>
    requestAIJSON<{ provider: AIProviderView }>('/api/ai/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateProvider: (id: string, input: AIProviderInput) =>
    requestAIJSON<{ provider: AIProviderView }>(`/api/ai/providers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  deleteProvider: (id: string) =>
    requestAIJSON<void>(`/api/ai/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testProvider: (payload: Partial<AIProviderInput> & { providerId?: string }) =>
    requestAIJSON<{ ok: boolean; latencyMs: number; reply: string }>('/api/ai/providers/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listModels: (payload: Partial<AIProviderInput> & { providerId?: string }) =>
    requestAIJSON<{ models: string[] }>('/api/ai/providers/models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSettings: (settings: AISettings) =>
    requestAIJSON<{ settings: AISettings }>('/api/ai/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  replyApproval: (approvalId: string, decision: 'approve' | 'approve_session' | 'reject', reason?: string) =>
    requestAIJSON<{ ok: boolean }>(`/api/ai/approvals/${encodeURIComponent(approvalId)}`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason }),
    }),

  abortRun: (runId: string) =>
    requestAIJSON<{ ok: boolean }>(`/api/ai/runs/${encodeURIComponent(runId)}/abort`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  listSessions: () =>
    requestAIJSON<{ sessions: AISessionSummary[] }>('/api/ai/sessions'),

  createSession: (payload: {
    title?: string;
    providerId?: string;
    boundHostIds?: string[];
    boundConnIds?: string[];
  }) =>
    requestAIJSON<{ session: AISession }>('/api/ai/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSession: (id: string) =>
    requestAIJSON<{ session: AISession }>(`/api/ai/sessions/${encodeURIComponent(id)}`),

  updateSession: (
    id: string,
    payload: {
      title?: string;
      providerId?: string;
      boundHostIds?: string[];
      boundConnIds?: string[];
      messages?: any[];
    },
  ) =>
    requestAIJSON<{ session: AISession }>(`/api/ai/sessions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteSession: (id: string) =>
    requestAIJSON<void>(`/api/ai/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listTimeline: (sessionKey?: string) =>
    requestAIJSON<{ snapshots: AIFileSnapshotView[] }>(
      sessionKey ? `/api/ai/timeline?sessionKey=${encodeURIComponent(sessionKey)}` : '/api/ai/timeline',
    ),

  rollbackSnapshot: (snapshotId: string) =>
    requestAIJSON<{ ok: boolean; snapshot: AIFileSnapshotView; message: string }>(
      `/api/ai/timeline/${encodeURIComponent(snapshotId)}/rollback`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
};

export interface AIPromptTemplate {
  id: string;
  title: string;
  category: 'ops' | 'docker' | 'db' | 'custom';
  prompt: string;
  builtin?: boolean;
}

export const BUILTIN_PROMPT_TEMPLATES: AIPromptTemplate[] = [
  {
    id: 'tpl-gpu-vllm',
    title: 'GPU / vLLM 推理服务巡检',
    category: 'ops',
    builtin: true,
    prompt: '请帮我巡检已绑定服务器上的 GPU 显存/利用率（nvidia-smi）、Python/vLLM 进程占用及监听端口情况，并总结是否存在显存 OOM 或异常进程。',
  },
  {
    id: 'tpl-docker-troubleshoot',
    title: 'Docker 异常容器深度排查',
    category: 'docker',
    builtin: true,
    prompt: '请检查已绑定服务器上的所有 Docker 容器状态，重点排查最近退出、重启频繁或状态异常的容器，拉取其最近 100 行日志并给出根因与修复建议。',
  },
  {
    id: 'tpl-disk-audit',
    title: '磁盘空间告警定位',
    category: 'ops',
    builtin: true,
    prompt: '请只读排查已绑定服务器的磁盘占用情况（df -h、主要目录 du 排行、Docker 镜像/日志占用），定位占用空间最大的路径并给出安全清理建议（不要直接执行删除）。',
  },
  {
    id: 'tpl-db-schema-audit',
    title: '数据库表结构与慢查询体检',
    category: 'db',
    builtin: true,
    prompt: '请列出已绑定数据库中的核心表，检查表结构、主键和索引设计，分析是否存在缺少索引或潜在慢查询风险，并给出优化建议。',
  },
  {
    id: 'tpl-cross-asset',
    title: '跨服务器 + 数据库联合排障',
    category: 'ops',
    builtin: true,
    prompt: '请联合检查已绑定的远程服务器运行日志 / Docker 容器状态以及已绑定数据库的表数据/连接情况，帮我定位当前业务异常的完整链路原因。',
  },
];

const CUSTOM_PROMPTS_KEY = 'zidong.ai.customPromptTemplates.v1';

export function readCustomPromptTemplates(): AIPromptTemplate[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PROMPTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.prompt === 'string');
  } catch {
    return [];
  }
}

export function saveCustomPromptTemplate(title: string, prompt: string): AIPromptTemplate[] {
  const list = readCustomPromptTemplates();
  const next: AIPromptTemplate[] = [
    {
      id: `custom-${Date.now()}`,
      title: title.trim(),
      category: 'custom',
      prompt: prompt.trim(),
      builtin: false,
    },
    ...list,
  ];
  try {
    localStorage.setItem(CUSTOM_PROMPTS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function deleteCustomPromptTemplate(id: string): AIPromptTemplate[] {
  const next = readCustomPromptTemplates().filter((t) => t.id !== id);
  try {
    localStorage.setItem(CUSTOM_PROMPTS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export async function streamAIChat(
  params: {
    runId: string;
    providerId?: string;
    profile: AIProfile;
    messages: { role: 'user' | 'assistant'; content: string }[];
    context: AIChatContext;
  },
  onEvent: (evt: AIStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(payload?.message || `AI 请求失败（HTTP ${res.status}）`);
  }
  if (!res.body) {
    throw new Error('后端未返回流式响应');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = '';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (!eventName || dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join('\n'));
      onEvent({ event: eventName, data: parsed } as AIStreamEvent);
    } catch {
      // ignore malformed chunk
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx: number;
    while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const block = buffer.slice(0, sepIdx);
      const matchLen = buffer.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
      buffer = buffer.slice(sepIdx + matchLen);
      dispatchBlock(block);
    }
  }
  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}
