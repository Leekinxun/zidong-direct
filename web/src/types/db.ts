export type EngineType =
  | 'mysql'
  | 'mariadb'
  | 'postgres'
  | 'kingbase'
  | 'sqlite'
  | 'sqlserver'
  | 'oracle'
  | 'dameng'
  | 'doris'
  | 'starrocks'
  | 'clickhouse'
  | 'tdengine'
  | 'milvus'
  | 'redis'
  | 'mongodb'
  | 'qdrant'
  | 'elasticsearch'
  | 'opensearch'
  | 'weaviate'
  | 'tencent_vectordb';

export interface SSHView {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'privateKey';
  hostKeyFingerprint?: string;
  insecureIgnoreHostKey: boolean;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
}

export interface SSHInput {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'privateKey';
  password?: string;
  privateKey?: string;
  passphrase?: string;
  hostKeyFingerprint?: string;
  insecureIgnoreHostKey: boolean;
  clearPassword?: boolean;
  clearPrivateKey?: boolean;
  clearPassphrase?: boolean;
}

export interface SSHHostView extends Omit<SSHView, 'enabled'> {
  id: string;
  name: string;
}

export type SSHHostSaveInput = { name?: string } & (
  | { ssh: Omit<SSHInput, 'enabled'> }
  | { connectionId: string }
);

export interface ConnectionView {
  id: string;
  name: string;
  engine: EngineType;
  host: string;
  port: number;
  database: string;
  username: string;
  hasPassword: boolean;
  sslMode?: string;
  trustServerCert?: boolean;
  oracleMode?: 'service' | 'sid' | string;
  sqlitePath?: string;
  ssh: SSHView;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionInput {
  id?: string;
  name: string;
  engine: EngineType;
  host: string;
  port: number;
  database: string;
  username: string;
  password?: string;
  clearPassword?: boolean;
  sslMode?: string;
  trustServerCert?: boolean;
  oracleMode?: string;
  sqlitePath?: string;
  ssh: SSHInput;
  color?: string;
}

export interface EngineCapabilities {
  engine: EngineType;
  defaultPort: number;
  supportsSchemas: boolean;
  supportsSSH: boolean;
  supportsAlterColumn: boolean;
  supportsForeignKeys: boolean;
  dataTypes: string[];
}

export interface DatabaseObject {
  name: string;
  type: 'TABLE' | 'VIEW' | 'MATERIALIZED VIEW' | 'COLLECTION' | string;
  schema?: string;
  rowEstimate?: number | null;
  engine?: string;
  comment?: string;
}

export interface DatabaseDetails {
  name: string;
  comment?: string;
  commentSupported: boolean;
}

export interface ColumnDef {
  name: string;
  originalName?: string;
  type: string;
  nullable: boolean;
  defaultValue?: string | null;
  generatedExpr?: string;
  generatedKind?: 'STORED' | 'VIRTUAL' | '';
  primaryKey: boolean;
  autoIncrement: boolean;
  comment?: string;
  ordinal: number;
}

export interface IndexDef {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface ForeignKeyDef {
  name: string;
  columns: string[];
  refSchema?: string;
  refTable: string;
  refColumns: string[];
  onDelete?: string;
  onUpdate?: string;
}

export interface TableSchema {
  database: string;
  schema: string;
  table: string;
  comment?: string;
  columns: ColumnDef[];
  indexes: IndexDef[];
  foreignKeys: ForeignKeyDef[];
  ddl?: string;
}

export interface ColumnMeta {
  name: string;
  type: string;
  nullable: boolean;
}

export interface FilterCondition {
  column: string;
  operator: string;
  value: string;
}

export interface QueryResult {
  columns: ColumnMeta[];
  rows: Array<Array<unknown>>;
  rowCount: number;
  totalCount?: number | null;
  durationMs: number;
  truncated: boolean;
  affectedRows?: number | null;
  statement?: string;
  primaryKeys?: string[];
  warning?: string;
  error?: string;
}

export interface RowMutation {
  type: 'insert' | 'update' | 'delete';
  keys?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

export interface DDLPreviewResponse {
  statements: string[];
  sql: string;
  warnings?: string[];
}

export interface AutocompleteTable {
  schema?: string;
  name: string;
  type: string;
  columns: string[];
}

export interface SQLiteFileEntry {
  name: string;
  relativePath: string;
  size: number;
  modifiedAt: string;
}

export interface MilvusFieldInfo {
  id: number;
  name: string;
  type: string;
  primaryKey: boolean;
  autoId: boolean;
  nullable?: boolean;
  partitionKey?: boolean;
  description?: string;
  dimension?: number;
  maxLength?: number;
  elementType?: string;
  maxCapacity?: number;
  isVector: boolean;
  params?: Record<string, string>;
}

export interface MilvusIndexInfo {
  indexName: string;
  fieldName: string;
  indexType?: string;
  metricType?: string;
  indexState?: string;
  totalRows?: number;
  indexedRows?: number;
  pendingRows?: number;
}

export interface MilvusCollectionDetail {
  database: string;
  collectionName: string;
  description?: string;
  autoId: boolean;
  enableDynamicField: boolean;
  shardsNum: number;
  loadState: string;
  loadProgress: number;
  rowCount: number;
  primaryField?: string;
  vectorFields: string[];
  fields: MilvusFieldInfo[];
  indexes: MilvusIndexInfo[];
  partitions: string[];
  aliases?: string[];
}

export interface MilvusEntityResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  durationMs: number;
}

export interface RedisServerInfo {
  version: string;
  mode: string;
  usedMemoryHuman: string;
  connectedClients: string;
  uptimeDays: string;
  dbSize: number;
  keyspace: Record<string, number>;
}

export interface RedisKeyEntry {
  key: string;
  type: string;
  ttl: number;
}

export interface RedisScanResult {
  cursor: string;
  keys: RedisKeyEntry[];
  dbSize: number;
}

export interface RedisZSetMember {
  member: string;
  score: string;
}

export interface RedisKeyDetail {
  key: string;
  type: string;
  ttl: number;
  length: number;
  value: unknown;
}

export interface MongoIndexInfo {
  name: string;
  keys: string;
  unique: boolean;
}

export interface MongoCollectionInfo {
  database: string;
  collectionName: string;
  documentCount: number;
  indexes: MongoIndexInfo[];
  sampleFields: string[];
}

export interface MongoQueryResult {
  documents: Array<Record<string, unknown>>;
  totalCount: number;
  rowCount: number;
  durationMs: number;
}

export interface SearchFieldMapping {
  name: string;
  type: string;
  dimension?: number;
  analyzer?: string;
}

export interface SearchIndexInfo {
  indexName: string;
  engine: EngineType;
  docCount: number;
  fields: SearchFieldMapping[];
  rawMapping: unknown;
  rawSettings?: unknown;
}

export interface SearchHit {
  id: string;
  index: string;
  score?: number | null;
  source: Record<string, unknown>;
}

export interface SearchQueryResponse {
  hits: SearchHit[];
  total: number;
  tookMs: number;
  raw?: unknown;
}

export interface VectorFieldMeta {
  name: string;
  type: string;
  dimension?: number;
  metricType?: string;
  indexType?: string;
  description?: string;
  isVector: boolean;
}

export interface VectorCollectionInfo {
  engine: EngineType;
  database: string;
  collectionName: string;
  status?: string;
  pointCount: number;
  dimension?: number;
  metricType?: string;
  vectorFields: string[];
  fields: VectorFieldMeta[];
  rawConfig?: unknown;
}

export interface VectorQueryResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  nextCursor?: string;
  durationMs: number;
}

export type WorkbenchTab =
  | {
      id: string;
      kind: 'data';
      title: string;
      connectionId: string;
      engine: EngineType;
      database: string;
      schema: string;
      table: string;
      initialMilvusTab?: 'browse' | 'search' | 'schema';
    }
  | {
      id: string;
      kind: 'query';
      title: string;
      connectionId: string;
      engine: EngineType;
      database: string;
      schema: string;
      initialSql?: string;
    }
  | {
      id: string;
      kind: 'design';
      title: string;
      connectionId: string;
      engine: EngineType;
      database: string;
      schema: string;
      table: string;
      mode: 'create' | 'alter';
    };
