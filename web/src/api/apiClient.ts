import { ApiError } from './client';

export type HTTPMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface APIKeyValue {
  key: string;
  value: string;
  description?: string;
  enabled: boolean;
}

export interface APIAuthConfig {
  type: 'none' | 'bearer' | 'basic' | 'apikey';
  token?: string;
  username?: string;
  password?: string;
  apiKeyName?: string;
  apiKeyValue?: string;
  apiKeyIn?: 'header' | 'query';
}

export interface APIBodyConfig {
  mode: 'none' | 'json' | 'raw' | 'urlencoded' | 'formdata';
  raw?: string;
  rawType?: 'text' | 'json' | 'xml' | 'html' | 'javascript';
  formItems?: APIKeyValue[];
}

export interface APIRequestSettings {
  timeoutSec?: number;
  insecureTls: boolean;
  followRedirects: boolean;
  sshHostId?: string;
}

export interface APIRequestDef {
  id: string;
  name: string;
  method: HTTPMethod | string;
  url: string;
  params?: APIKeyValue[];
  headers?: APIKeyValue[];
  auth: APIAuthConfig;
  body: APIBodyConfig;
  settings: APIRequestSettings;
  updatedAt?: string;
}

export interface APIFolder {
  id: string;
  name: string;
  folders?: APIFolder[];
  requests?: APIRequestDef[];
}

export interface APICollection {
  id: string;
  name: string;
  description?: string;
  folders?: APIFolder[];
  requests?: APIRequestDef[];
  createdAt?: string;
  updatedAt?: string;
}

export interface APIEnvironment {
  id: string;
  name: string;
  variables: APIKeyValue[];
  updatedAt?: string;
}

export interface APIHistoryItem {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  statusCode: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  error?: string;
  request: APIRequestDef;
}

export interface APISendHeader {
  key: string;
  value: string;
}

export interface APISendCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  httpOnly?: boolean;
  secure?: boolean;
}

export interface APISendResponse {
  ok: boolean;
  statusCode: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  contentType: string;
  resolvedUrl: string;
  headers: APISendHeader[];
  cookies: APISendCookie[];
  body: string;
  bodyBase64?: string;
  isBinary: boolean;
  truncated: boolean;
  error?: string;
}

export interface APIUploadFileEntry {
  fieldName: string;
  file: File;
}

export function createDefaultAPIRequest(overrides?: Partial<APIRequestDef>): APIRequestDef {
  return {
    id: `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: '新建请求',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    auth: { type: 'none' },
    body: { mode: 'none', raw: '', rawType: 'json', formItems: [] },
    settings: { timeoutSec: 30, insecureTls: false, followRedirects: true, sshHostId: '' },
    ...overrides,
  };
}

export function methodBadgeColor(method: string): string {
  switch ((method || 'GET').toUpperCase()) {
    case 'GET':
      return 'text-emerald-400';
    case 'POST':
      return 'text-amber-400';
    case 'PUT':
      return 'text-sky-400';
    case 'PATCH':
      return 'text-violet-400';
    case 'DELETE':
      return 'text-rose-400';
    case 'HEAD':
      return 'text-indigo-400';
    case 'OPTIONS':
      return 'text-slate-400';
    default:
      return 'text-slate-300';
  }
}

export function statusBadgeColor(code: number): string {
  if (code >= 200 && code < 300) return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  if (code >= 300 && code < 400) return 'bg-sky-500/15 text-sky-400 border-sky-500/30';
  if (code >= 400 && code < 500) return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
  if (code >= 500) return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
  return 'bg-slate-700/60 text-slate-300 border-slate-600/50';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function reqJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!res.ok) throw new ApiError(res.status, 'http_error', text);
    }
  }
  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof parsed.error === 'string' ? parsed.error : 'http_error',
      typeof parsed.message === 'string' ? parsed.message : `HTTP ${res.status}`,
    );
  }
  return parsed as T;
}

export const apiClient = {
  send: (
    payload: {
      request: APIRequestDef;
      environmentId?: string;
      variables?: Record<string, string>;
      skipHistory?: boolean;
    },
    files?: APIUploadFileEntry[],
    signal?: AbortSignal,
  ): Promise<APISendResponse> => {
    if (files && files.length > 0 && payload.request.body.mode === 'formdata') {
      const fd = new FormData();
      fd.append('meta', JSON.stringify(payload));
      for (const entry of files) {
        fd.append(entry.fieldName || 'file', entry.file, entry.file.name);
      }
      return reqJSON<APISendResponse>('/api/client/send', {
        method: 'POST',
        body: fd,
        signal,
      });
    }
    return reqJSON<APISendResponse>('/api/client/send', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  listCollections: () => reqJSON<{ collections: APICollection[] }>('/api/client/collections'),
  saveCollection: (col: APICollection) =>
    col.id
      ? reqJSON<{ collection: APICollection }>(`/api/client/collections/${encodeURIComponent(col.id)}`, {
          method: 'PUT',
          body: JSON.stringify(col),
        })
      : reqJSON<{ collection: APICollection }>('/api/client/collections', {
          method: 'POST',
          body: JSON.stringify(col),
        }),
  deleteCollection: (id: string) =>
    reqJSON<{ ok: boolean }>(`/api/client/collections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  importPostman: (postmanJsonText: string) =>
    reqJSON<{ collection: APICollection }>('/api/client/collections/import', {
      method: 'POST',
      body: postmanJsonText,
    }),
  exportPostmanUrl: (id: string) => `/api/client/collections/${encodeURIComponent(id)}/export`,

  listEnvironments: () => reqJSON<{ environments: APIEnvironment[] }>('/api/client/environments'),
  saveEnvironment: (env: APIEnvironment) =>
    env.id
      ? reqJSON<{ environment: APIEnvironment }>(`/api/client/environments/${encodeURIComponent(env.id)}`, {
          method: 'PUT',
          body: JSON.stringify(env),
        })
      : reqJSON<{ environment: APIEnvironment }>('/api/client/environments', {
          method: 'POST',
          body: JSON.stringify(env),
        }),
  deleteEnvironment: (id: string) =>
    reqJSON<{ ok: boolean }>(`/api/client/environments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listHistory: () => reqJSON<{ history: APIHistoryItem[] }>('/api/client/history'),
  clearHistory: () => reqJSON<{ ok: boolean }>('/api/client/history', { method: 'DELETE' }),
};
