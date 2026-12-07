import type {
  AutocompleteTable,
  ConnectionInput,
  ConnectionView,
  DatabaseDetails,
  DatabaseObject,
  DDLPreviewResponse,
  EngineCapabilities,
  FilterCondition,
  MilvusCollectionDetail,
  MilvusEntityResult,
  MongoCollectionInfo,
  MongoQueryResult,
  QueryResult,
  RedisKeyDetail,
  RedisScanResult,
  RedisServerInfo,
  RedisZSetMember,
  RowMutation,
  SearchIndexInfo,
  SearchQueryResponse,
  SSHHostSaveInput,
  SSHHostView,
  SQLiteFileEntry,
  TableSchema,
  VectorCollectionInfo,
  VectorQueryResult,
} from '../types/db';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!res.ok) {
        throw new ApiError(res.status, 'http_error', text);
      }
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

export const api = {
  authStatus: () =>
    requestJSON<{ authEnabled: boolean; authenticated: boolean; username: string }>('/api/auth/status'),
  login: (username: string, password: string) =>
    requestJSON<{ ok: boolean; username: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => requestJSON<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  capabilities: () =>
    requestJSON<{
      engines: EngineCapabilities[];
      sqliteDir: string;
      allowArbitrarySqlitePaths: boolean;
      maxQueryRows: number;
    }>('/api/capabilities'),

  listConnections: () => requestJSON<{ connections: ConnectionView[] }>('/api/connections'),
  createConnection: (input: ConnectionInput) =>
    requestJSON<{ connection: ConnectionView }>('/api/connections', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateConnection: (id: string, input: ConnectionInput) =>
    requestJSON<{ connection: ConnectionView }>(`/api/connections/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  deleteConnection: (id: string) =>
    requestJSON<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  disconnectConnection: (id: string) =>
    requestJSON<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}/disconnect`, { method: 'POST' }),
  testConnection: (input: ConnectionInput) =>
    requestJSON<{ ok: boolean; latencyMs: number }>('/api/connections/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listSSHHosts: () => requestJSON<{ hosts: SSHHostView[] }>('/api/ssh/hosts'),
  createSSHHost: (input: SSHHostSaveInput) =>
    requestJSON<{ host: SSHHostView }>('/api/ssh/hosts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateSSHHost: (id: string, input: SSHHostSaveInput) =>
    requestJSON<{ host: SSHHostView }>(`/api/ssh/hosts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  getSSHHost: (id: string) =>
    requestJSON<{ host: SSHHostView; ssh: any }>(`/api/ssh/hosts/${encodeURIComponent(id)}`),
  deleteSSHHost: (id: string) =>
    requestJSON<void>(`/api/ssh/hosts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listSqliteFiles: () => requestJSON<{ files: SQLiteFileEntry[]; sqliteDir: string }>('/api/sqlite/files'),
  createSqliteFile: (name: string) =>
    requestJSON<{ relativePath: string }>('/api/sqlite/create', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  uploadSqliteFile: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/sqlite/upload', {
      method: 'POST',
      body: fd,
      credentials: 'same-origin',
    });
    const data = await res.json();
    if (!res.ok) {
      throw new ApiError(res.status, data.error || 'upload_error', data.message || '上传失败');
    }
    return data as { relativePath: string; name: string };
  },
  downloadSqliteUrl: (path: string) => `/api/sqlite/download?path=${encodeURIComponent(path)}`,

  listDatabases: (connId: string) =>
    requestJSON<{ databases: string[] }>(`/api/connections/${encodeURIComponent(connId)}/databases`),
  describeDatabase: (connId: string, database: string) =>
    requestJSON<{ database: DatabaseDetails }>(
      `/api/connections/${encodeURIComponent(connId)}/database/describe?${new URLSearchParams({ database })}`,
    ),
  updateDatabaseComment: (connId: string, database: string, comment: string) =>
    requestJSON<{ database: DatabaseDetails }>(
      `/api/connections/${encodeURIComponent(connId)}/database/comment`,
      {
        method: 'POST',
        body: JSON.stringify({ database, comment }),
      },
    ),
  listSchemas: (connId: string, database: string) =>
    requestJSON<{ schemas: string[] }>(
      `/api/connections/${encodeURIComponent(connId)}/schemas?database=${encodeURIComponent(database)}`,
    ),
  listObjects: (connId: string, database: string, schema: string) =>
    requestJSON<{ objects: DatabaseObject[] }>(
      `/api/connections/${encodeURIComponent(connId)}/objects?database=${encodeURIComponent(database)}&schema=${encodeURIComponent(schema)}`,
    ),
  describeTable: (connId: string, database: string, schema: string, table: string) =>
    requestJSON<{ schema: TableSchema }>(
      `/api/connections/${encodeURIComponent(connId)}/table/describe?database=${encodeURIComponent(database)}&schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(table)}`,
    ),
  updateTableComment: (
    connId: string,
    payload: { database: string; schema: string; table: string; type?: string; comment: string },
  ) =>
    requestJSON<{ comment: string }>(
      `/api/connections/${encodeURIComponent(connId)}/table/comment`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  autocomplete: (connId: string, database: string, schema: string) =>
    requestJSON<{ tables: AutocompleteTable[] }>(
      `/api/connections/${encodeURIComponent(connId)}/autocomplete?database=${encodeURIComponent(database)}&schema=${encodeURIComponent(schema)}`,
    ),

  queryTableData: (payload: {
    connectionId: string;
    database: string;
    schema: string;
    table: string;
    page: number;
    pageSize: number;
    sortColumn?: string;
    sortDir?: 'ASC' | 'DESC' | '';
    filters?: FilterCondition[];
  }) =>
    requestJSON<QueryResult>('/api/table/data', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  mutateTableRows: (payload: {
    connectionId: string;
    database: string;
    schema: string;
    table: string;
    mutations: RowMutation[];
  }) =>
    requestJSON<{ affectedRows: number; statements: string[]; warning?: string }>('/api/table/mutate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  executeSQL: (payload: {
    connectionId: string;
    database: string;
    schema: string;
    sql: string;
    maxRows?: number;
  }) =>
    requestJSON<{ results: QueryResult[] }>('/api/query/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  previewDDL: (payload: {
    mode: 'create' | 'alter';
    connectionId: string;
    database: string;
    schema: string;
    tableName: string;
    newTableName?: string;
    original?: TableSchema;
    target: TableSchema;
  }) =>
    requestJSON<DDLPreviewResponse>('/api/table/ddl/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  executeDDL: (payload: { connectionId: string; database: string; statements: string[] }) =>
    requestJSON<{ ok: boolean; executed: number }>('/api/table/ddl/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  tableAction: (payload: {
    connectionId: string;
    database: string;
    schema: string;
    table: string;
    action: 'drop_table' | 'drop_view' | 'truncate_table' | 'empty_table';
  }) =>
    requestJSON<{ ok: boolean; statement: string }>('/api/table/action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  exportData: async (payload: {
    connectionId: string;
    database: string;
    schema: string;
    table?: string;
    sql?: string;
    format: ExportFormat;
    withBom?: boolean;
    delimiter?: string;
    widths?: string;
    filters?: FilterCondition[];
    sortColumn?: string;
    sortDir?: string;
    maxRows?: number;
  }) => {
    const res = await fetch('/api/export', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text();
      let message = '';
      if (text) {
        try {
          message = (JSON.parse(text) as { message?: string }).message ?? '';
        } catch {
          message = text;
        }
      }
      throw new ApiError(res.status, 'export_error', message || `导出失败 (${res.status})`);
    }
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : `export.${payload.format}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  previewImportData: (params: ImportSourceParams) =>
    submitImport<ImportPreview>(params, { preview: 'true' }),
  importData: (params: ImportSourceParams & {
    emptyAsNull: boolean;
    continueOnError: boolean;
    mode?: ImportWriteMode;
    mappings?: { source: number; target: string }[];
    confirmed?: boolean;
    sourceDigest?: string;
  }) => submitImport<ImportResult>(params, {
    emptyAsNull: String(params.emptyAsNull),
    continueOnError: String(params.continueOnError),
    mode: params.mode ?? '',
    mappings: params.mappings ? JSON.stringify(params.mappings) : '',
    confirmed: String(Boolean(params.confirmed)),
    sourceDigest: params.sourceDigest ?? '',
  }),

  resetSystem: (payload: { clearConnections: boolean; clearSqliteFiles: boolean; confirmed: boolean }) =>
    requestJSON<{ clearedConnections: number; clearedSshHosts?: number; clearedSqliteFiles: number }>('/api/system/reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Milvus RESTful API v2 operations
  milvusCollectionInfo: (connId: string, database: string, collection: string) =>
    requestJSON<{ collection: MilvusCollectionDetail }>(
      `/api/milvus/${encodeURIComponent(connId)}/collection/info?${new URLSearchParams({ database, collection })}`,
    ),
  milvusLoadCollection: (connId: string, database: string, collectionName: string) =>
    requestJSON<{ ok: boolean }>(`/api/milvus/${encodeURIComponent(connId)}/collection/load`, {
      method: 'POST',
      body: JSON.stringify({ database, collectionName }),
    }),
  milvusReleaseCollection: (connId: string, database: string, collectionName: string) =>
    requestJSON<{ ok: boolean }>(`/api/milvus/${encodeURIComponent(connId)}/collection/release`, {
      method: 'POST',
      body: JSON.stringify({ database, collectionName }),
    }),
  milvusCreateCollection: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      dimension: number;
      metricType?: string;
      primaryFieldName?: string;
      vectorFieldName?: string;
      idType?: string;
      autoID?: boolean;
      customPayload?: Record<string, unknown>;
    },
  ) =>
    requestJSON<{ ok: boolean }>(`/api/milvus/${encodeURIComponent(connId)}/collection/create`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  milvusDropCollection: (connId: string, database: string, collectionName: string) =>
    requestJSON<{ ok: boolean }>(`/api/milvus/${encodeURIComponent(connId)}/collection/drop`, {
      method: 'POST',
      body: JSON.stringify({ database, collectionName }),
    }),
  milvusQueryEntities: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      filter: string;
      outputFields?: string[];
      partitionNames?: string[];
      limit: number;
      offset: number;
    },
  ) =>
    requestJSON<MilvusEntityResult>(`/api/milvus/${encodeURIComponent(connId)}/entities/query`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  milvusSearchEntities: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      annsField?: string;
      vector: number[];
      limit: number;
      offset?: number;
      filter?: string;
      outputFields?: string[];
      partitionNames?: string[];
      searchParams?: Record<string, unknown>;
    },
  ) =>
    requestJSON<MilvusEntityResult>(`/api/milvus/${encodeURIComponent(connId)}/entities/search`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  milvusInsertEntities: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      partitionName?: string;
      upsert?: boolean;
      data: Array<Record<string, unknown>>;
    },
  ) =>
    requestJSON<{ ok: boolean; affectedRows: number }>(`/api/milvus/${encodeURIComponent(connId)}/entities/insert`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  milvusDeleteEntities: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      partitionName?: string;
      filter: string;
    },
  ) =>
    requestJSON<{ ok: boolean }>(`/api/milvus/${encodeURIComponent(connId)}/entities/delete`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Redis operations
  redisInfo: (connId: string, database: string) =>
    requestJSON<{ info: RedisServerInfo }>(
      `/api/redis/${encodeURIComponent(connId)}/info?${new URLSearchParams({ database })}`,
    ),
  redisScanKeys: (
    connId: string,
    payload: { database: string; pattern: string; cursor: string; count?: number },
  ) =>
    requestJSON<RedisScanResult>(`/api/redis/${encodeURIComponent(connId)}/keys/scan`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  redisGetKey: (connId: string, database: string, key: string) =>
    requestJSON<{ detail: RedisKeyDetail }>(
      `/api/redis/${encodeURIComponent(connId)}/key?${new URLSearchParams({ database, key })}`,
    ),
  redisSetKey: (
    connId: string,
    payload: {
      database: string;
      key: string;
      type: string;
      ttl: number;
      stringValue?: string;
      hashValue?: Record<string, string>;
      listValue?: string[];
      setValue?: string[];
      zsetValue?: RedisZSetMember[];
    },
  ) =>
    requestJSON<{ ok: boolean }>(`/api/redis/${encodeURIComponent(connId)}/key/set`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  redisDeleteKeys: (connId: string, database: string, keys: string[]) =>
    requestJSON<{ ok: boolean; deleted: number }>(`/api/redis/${encodeURIComponent(connId)}/key/delete`, {
      method: 'POST',
      body: JSON.stringify({ database, keys }),
    }),
  redisSetTTL: (connId: string, database: string, key: string, ttl: number) =>
    requestJSON<{ ok: boolean }>(`/api/redis/${encodeURIComponent(connId)}/key/ttl`, {
      method: 'POST',
      body: JSON.stringify({ database, key, ttl }),
    }),
  redisExec: (connId: string, database: string, command: string) =>
    requestJSON<{ output: string; durationMs: number }>(`/api/redis/${encodeURIComponent(connId)}/exec`, {
      method: 'POST',
      body: JSON.stringify({ database, command }),
    }),

  // MongoDB operations
  mongoCollectionInfo: (connId: string, database: string, collection: string) =>
    requestJSON<{ collection: MongoCollectionInfo }>(
      `/api/mongo/${encodeURIComponent(connId)}/collection/info?${new URLSearchParams({ database, collection })}`,
    ),
  mongoCreateCollection: (connId: string, database: string, collectionName: string) =>
    requestJSON<{ ok: boolean }>(`/api/mongo/${encodeURIComponent(connId)}/collection/create`, {
      method: 'POST',
      body: JSON.stringify({ database, collectionName }),
    }),
  mongoDropCollection: (connId: string, database: string, collectionName: string) =>
    requestJSON<{ ok: boolean }>(`/api/mongo/${encodeURIComponent(connId)}/collection/drop`, {
      method: 'POST',
      body: JSON.stringify({ database, collectionName }),
    }),
  mongoFindDocuments: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      filter: string;
      sort?: string;
      projection?: string;
      page: number;
      pageSize: number;
    },
  ) =>
    requestJSON<MongoQueryResult>(`/api/mongo/${encodeURIComponent(connId)}/documents/find`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mongoAggregate: (
    connId: string,
    payload: { database: string; collectionName: string; pipeline: string },
  ) =>
    requestJSON<MongoQueryResult>(`/api/mongo/${encodeURIComponent(connId)}/documents/aggregate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mongoInsertDocuments: (
    connId: string,
    payload: { database: string; collectionName: string; documents: string },
  ) =>
    requestJSON<{ ok: boolean; insertedCount: number }>(
      `/api/mongo/${encodeURIComponent(connId)}/documents/insert`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  mongoReplaceDocument: (
    connId: string,
    payload: { database: string; collectionName: string; filter: string; replacement: string },
  ) =>
    requestJSON<{ ok: boolean; modifiedCount: number }>(
      `/api/mongo/${encodeURIComponent(connId)}/documents/replace`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  mongoDeleteDocuments: (
    connId: string,
    payload: { database: string; collectionName: string; filter: string; deleteMany?: boolean },
  ) =>
    requestJSON<{ ok: boolean; deletedCount: number }>(
      `/api/mongo/${encodeURIComponent(connId)}/documents/delete`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // Elasticsearch / OpenSearch operations
  searchIndexInfo: (connId: string, index: string) =>
    requestJSON<{ index: SearchIndexInfo }>(
      `/api/search/${encodeURIComponent(connId)}/index/info?${new URLSearchParams({ index })}`,
    ),
  searchCreateIndex: (connId: string, indexName: string, body?: string) =>
    requestJSON<{ ok: boolean }>(`/api/search/${encodeURIComponent(connId)}/index/create`, {
      method: 'POST',
      body: JSON.stringify({ indexName, body }),
    }),
  searchDropIndex: (connId: string, indexName: string) =>
    requestJSON<{ ok: boolean }>(`/api/search/${encodeURIComponent(connId)}/index/drop`, {
      method: 'POST',
      body: JSON.stringify({ indexName }),
    }),
  searchQuery: (
    connId: string,
    payload: { indexName: string; dsl?: string; from?: number; size?: number },
  ) =>
    requestJSON<SearchQueryResponse>(`/api/search/${encodeURIComponent(connId)}/query`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  searchIndexDocument: (
    connId: string,
    payload: { indexName: string; docId?: string; document: string },
  ) =>
    requestJSON<{ ok: boolean; id: string }>(`/api/search/${encodeURIComponent(connId)}/document/index`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  searchDeleteDocument: (connId: string, indexName: string, docId: string) =>
    requestJSON<{ ok: boolean }>(`/api/search/${encodeURIComponent(connId)}/document/delete`, {
      method: 'POST',
      body: JSON.stringify({ indexName, docId }),
    }),

  // Unified Vector Store operations (Qdrant / Weaviate / Tencent VectorDB)
  vectorCollectionInfo: (connId: string, database: string, collection: string) =>
    requestJSON<{ collection: VectorCollectionInfo }>(
      `/api/vector/${encodeURIComponent(connId)}/collection/info?${new URLSearchParams({ database, collection })}`,
    ),
  vectorCreateCollection: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      dimension: number;
      metricType?: string;
      customPayload?: Record<string, unknown>;
    },
  ) =>
    requestJSON<{ ok: boolean }>(`/api/vector/${encodeURIComponent(connId)}/collection/create`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  vectorDropCollection: (connId: string, database: string, collectionName: string) =>
    requestJSON<{ ok: boolean }>(`/api/vector/${encodeURIComponent(connId)}/collection/drop`, {
      method: 'POST',
      body: JSON.stringify({ database, collectionName }),
    }),
  vectorBrowsePoints: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      filter?: string;
      limit: number;
      offset: number;
      cursor?: string;
      includeVectors: boolean;
    },
  ) =>
    requestJSON<VectorQueryResult>(`/api/vector/${encodeURIComponent(connId)}/points/browse`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  vectorSearchPoints: (
    connId: string,
    payload: {
      database: string;
      collectionName: string;
      vectorField?: string;
      vector: number[];
      limit: number;
      filter?: string;
      includeVectors: boolean;
    },
  ) =>
    requestJSON<VectorQueryResult>(`/api/vector/${encodeURIComponent(connId)}/points/search`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  vectorUpsertPoints: (
    connId: string,
    payload: { database: string; collectionName: string; items: Array<Record<string, unknown>> },
  ) =>
    requestJSON<{ ok: boolean; affectedRows: number }>(
      `/api/vector/${encodeURIComponent(connId)}/points/upsert`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  vectorDeletePoints: (
    connId: string,
    payload: { database: string; collectionName: string; ids?: unknown[]; filter?: string },
  ) =>
    requestJSON<{ ok: boolean }>(`/api/vector/${encodeURIComponent(connId)}/points/delete`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export type ExportFormat =
  | 'csv'
  | 'txt'
  | 'tsv'
  | 'json'
  | 'jsonl'
  | 'xml'
  | 'html'
  | 'sql'
  | 'xlsx'
  | 'xls'
  | 'ods'
  | 'dbf'
  | 'parquet';


export type ImportFormat =
  | 'csv'
  | 'txt'
  | 'tsv'
  | 'json'
  | 'jsonl'
  | 'xml'
  | 'html'
  | 'xlsx'
  | 'ods'
  | 'dbf'
  | 'xls'
  | 'parquet'
  | 'sqlite'
  | 'mdb'
  | 'accdb'
  | 'odbc'
  | 'sql';
export type ImportWriteMode = 'append' | 'update' | 'upsert' | 'skip' | 'delete' | 'replace';

export interface ImportSourceParams {
  connectionId: string;
  database: string;
  schema: string;
  table?: string;
  format: ImportFormat;
  file?: File;
  sourceUrl?: string;
  sourceDsn?: string;
  sourceUser?: string;
  sourcePassword?: string;
  sourceTable?: string;
  encoding?: string;
  delimiter?: string;
  widths?: string;
  sheet?: string;
  xmlRow?: string;
  skipRows?: number;
  noHeader?: boolean;
}

export interface ImportPreview {
  columns: string[];
  rows: unknown[][];
  targetColumns: { name: string; primaryKey: boolean; generated?: boolean }[];
  sheets?: string[];
  sheet?: string;
  sourceDigest?: string;
}

export interface ImportResult {
  insertedRows: number;
  updatedRows?: number;
  deletedRows?: number;
  skippedRows?: number;
  failedRows?: number;
  errors?: string[];
  statements?: number;
}

async function submitImport<T>(params: ImportSourceParams, options: Record<string, string>): Promise<T> {
  const fd = new FormData();
  const { file, ...source } = params;
  for (const [key, value] of Object.entries({ ...source, ...options })) {
    if (value !== undefined && value !== '') fd.append(key, String(value));
  }
  if (file) fd.append('file', file);
  const res = await fetch('/api/import', {
    method: 'POST',
    body: fd,
    credentials: 'same-origin',
  });
  const data = await res.json();
  if (!res.ok) {
    throw new ApiError(res.status, data.error || 'import_error', data.message || '导入失败');
  }
  return data as T;
}
