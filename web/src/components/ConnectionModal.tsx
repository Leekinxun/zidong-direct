import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, FolderOpen, KeyRound, Loader2, Plus, Server, Shield, TerminalSquare, Upload, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ConnectionInput, ConnectionView, EngineType, SQLiteFileEntry, SSHHostSaveInput } from '../types/db';
import { ENGINE_CATALOG, ENGINE_META_MAP, EngineIcon } from './EngineIcon';
import { PasswordField } from './PasswordField';
import { PrivateKeyField } from './PrivateKeyField';
import { testTerminalConnection, type TerminalSSHSettings } from './TerminalSession';

interface Props {
  editing: ConnectionView | null;
  initialEngine?: EngineType;
  onClose: () => void;
  onSaved: (conn: ConnectionView) => void;
  onOpenSSHTerminal?: (settings: TerminalSSHSettings) => void;
  onSaveSSHHost?: (input: SSHHostSaveInput) => Promise<void>;
}

type ConnectionTab = 'general' | 'ssh';

const DEFAULT_PORTS: Record<EngineType, number> = {
  mysql: 3306,
  mariadb: 3306,
  postgres: 5432,
  kingbase: 54321,
  sqlite: 0,
  sqlserver: 1433,
  oracle: 1521,
  dameng: 5236,
  doris: 9030,
  starrocks: 9030,
  clickhouse: 8123,
  tdengine: 6041,
  milvus: 19530,
  redis: 6379,
  mongodb: 27017,
  qdrant: 6333,
  elasticsearch: 9200,
  opensearch: 9200,
  weaviate: 8080,
  tencent_vectordb: 80,
};

const ENGINE_LABELS: Record<EngineType, string> = {
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  postgres: 'PostgreSQL',
  kingbase: 'Kingbase (人大金仓)',
  sqlite: 'SQLite',
  sqlserver: 'SQL Server',
  oracle: 'Oracle Database',
  dameng: '达梦数据库 (DM8)',
  doris: 'Apache Doris',
  starrocks: 'StarRocks',
  clickhouse: 'ClickHouse (HTTP)',
  tdengine: 'TDengine (REST)',
  milvus: 'Milvus 向量数据库 (REST v2)',
  redis: 'Redis',
  mongodb: 'MongoDB',
  qdrant: 'Qdrant 向量数据库',
  elasticsearch: 'Elasticsearch',
  opensearch: 'OpenSearch',
  weaviate: 'Weaviate 向量数据库',
  tencent_vectordb: 'Tencent VectorDB (腾讯云向量库)',
};

export const ConnectionModal: React.FC<Props> = ({
  editing,
  initialEngine,
  onClose,
  onSaved,
  onOpenSSHTerminal,
  onSaveSSHHost,
}) => {
  const defaultEngine = editing?.engine || initialEngine || 'mysql';
  const [tab, setTab] = useState<ConnectionTab>('general');
  const [engine, setEngine] = useState<EngineType>(defaultEngine);
  const [name, setName] = useState(editing?.name || '');
  const [host, setHost] = useState(editing?.host || '127.0.0.1');
  const [port, setPort] = useState<number>(editing?.port || DEFAULT_PORTS[defaultEngine]);
  const [database, setDatabase] = useState(editing?.database || '');
  const [username, setUsername] = useState(editing?.username || '');
  const [password, setPassword] = useState('');
  const [sslMode, setSslMode] = useState(
    editing?.sslMode || (defaultEngine === 'postgres' ? 'prefer' : 'disable'),
  );
  const [trustServerCert, setTrustServerCert] = useState(editing?.trustServerCert ?? true);
  const [oracleMode, setOracleMode] = useState(editing?.oracleMode || 'service');
  const [sqlitePath, setSqlitePath] = useState(editing?.sqlitePath || '');

  // SSH Tunnel
  const [sshEnabled, setSshEnabled] = useState(editing?.ssh.enabled || false);
  const [sshHost, setSshHost] = useState(editing?.ssh.host || '');
  const [sshPort, setSshPort] = useState<number>(editing?.ssh.port || 22);
  const [sshUsername, setSshUsername] = useState(editing?.ssh.username || 'root');
  const [sshAuthType, setSshAuthType] = useState<'password' | 'privateKey'>(editing?.ssh.authType || 'password');
  const [sshPassword, setSshPassword] = useState('');
  const [sshPrivateKey, setSshPrivateKey] = useState('');
  const [sshKeyPath, setSshKeyPath] = useState('');
  const [sshPassphrase, setSshPassphrase] = useState('');
  const [sshFingerprint, setSshFingerprint] = useState(editing?.ssh.hostKeyFingerprint || '');
  const [sshIgnoreHostKey, setSshIgnoreHostKey] = useState(editing?.ssh.insecureIgnoreHostKey ?? true);

  // SQLite file helper
  const [sqliteFiles, setSqliteFiles] = useState<SQLiteFileEntry[]>([]);
  const [newSqliteName, setNewSqliteName] = useState('');

  const [testingTab, setTestingTab] = useState<ConnectionTab | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingHost, setSavingHost] = useState(false);
  const [testResult, setTestResult] = useState<{ tab: ConnectionTab; ok: boolean; msg: string } | null>(null);
  const [error, setError] = useState('');
  const testSSH = tab === 'ssh' && Boolean(onOpenSSHTerminal);

  const loadSqliteFiles = async () => {
    try {
      const res = await api.listSqliteFiles();
      setSqliteFiles(res.files || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (engine === 'sqlite') {
      void loadSqliteFiles();
    }
  }, [engine]);

  const handleEngineChange = (nextEngine: EngineType) => {
    setEngine(nextEngine);
    if (!editing) {
      setPort(DEFAULT_PORTS[nextEngine]);
      if (nextEngine === 'sqlite') {
        setSshEnabled(false);
      }
      if (nextEngine === 'postgres' && sslMode === 'disable') {
        setSslMode('prefer');
      } else if (nextEngine !== 'postgres' && sslMode === 'prefer') {
        setSslMode('disable');
      }
    }
  };

  const buildSSHSettings = (): TerminalSSHSettings => ({
    host: sshHost.trim(),
    port: Number(sshPort) || 22,
    username: sshUsername.trim(),
    authType: sshAuthType,
    password: sshPassword || undefined,
    privateKey: sshPrivateKey || undefined,
    passphrase: sshPassphrase || undefined,
    hostKeyFingerprint: sshFingerprint.trim(),
    insecureIgnoreHostKey: sshIgnoreHostKey,
  });

  const buildTerminalTarget = (): { connectionId: string } | { ssh: TerminalSSHSettings } => {
    const ssh = buildSSHSettings();
    if (editing?.ssh.enabled) {
      const saved = editing.ssh;
      const useSavedCredential = ssh.authType === 'password'
        ? saved.hasPassword && !ssh.password
        : saved.hasPrivateKey && !ssh.privateKey && !ssh.passphrase;
      if (
        useSavedCredential &&
        ssh.host === saved.host.trim() &&
        ssh.port === (saved.port || 22) &&
        ssh.username === saved.username.trim() &&
        ssh.authType === saved.authType &&
        ssh.hostKeyFingerprint === (saved.hostKeyFingerprint?.trim() ?? '') &&
        ssh.insecureIgnoreHostKey === saved.insecureIgnoreHostKey
      ) {
        return { connectionId: editing.id };
      }
    }
    return {
      ssh: {
        ...ssh,
        password: ssh.authType === 'password' ? ssh.password : undefined,
        privateKey: ssh.authType === 'privateKey' ? ssh.privateKey : undefined,
        passphrase: ssh.authType === 'privateKey' ? ssh.passphrase : undefined,
      },
    };
  };

  const buildInput = (): ConnectionInput => ({
    id: editing?.id,
    name: name.trim() || `${ENGINE_LABELS[engine]} (${engine === 'sqlite' ? sqlitePath : host})`,
    engine,
    host: host.trim(),
    port: Number(port) || DEFAULT_PORTS[engine],
    database: database.trim(),
    username: username.trim(),
    password: password || undefined,
    sslMode,
    trustServerCert,
    oracleMode,
    sqlitePath: sqlitePath.trim(),
    ssh: {
      enabled: engine === 'sqlite' ? false : sshEnabled,
      ...buildSSHSettings(),
    },
  });

  const handleTest = async () => {
    setTestingTab(tab);
    setTestResult(null);
    setError('');
    try {
      const latencyMs = testSSH
        ? await testTerminalConnection(buildTerminalTarget())
        : (await api.testConnection(buildInput())).latencyMs;
      setTestResult({ tab, ok: true, msg: `${testSSH ? '终端连接成功' : '连接成功'}！延迟 ${latencyMs} ms` });
    } catch (err) {
      const msg = err instanceof ApiError || (testSSH && err instanceof Error) ? err.message : '连接失败';
      setTestResult({ tab, ok: false, msg });
    } finally {
      setTestingTab(null);
    }
  };

  const handleSaveHostOnly = async () => {
    if (!onSaveSSHHost || savingHost) return;
    setSavingHost(true);
    setTestResult(null);
    setError('');
    try {
      await onSaveSSHHost({ ...buildTerminalTarget(), name: name.trim() || undefined });
      setTestResult({ tab: 'ssh', ok: true, msg: '已独立保存为 SSH 主机，可在左侧 SSH 终端区一键打开。' });
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : '保存 SSH 主机失败');
    } finally {
      setSavingHost(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = buildInput();
      const res = editing
        ? await api.updateConnection(editing.id, payload)
        : await api.createConnection(payload);
      onSaved(res.connection);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSqlite = async () => {
    if (!newSqliteName.trim()) return;
    try {
      const res = await api.createSqliteFile(newSqliteName.trim());
      setSqlitePath(res.relativePath);
      setNewSqliteName('');
      await loadSqliteFiles();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建 SQLite 文件失败');
    }
  };

  const handleUploadSqlite = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await api.uploadSqliteFile(file);
      setSqlitePath(res.relativePath);
      await loadSqliteFiles();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '上传 SQLite 文件失败');
    }
    e.target.value = '';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">
            {tab === 'ssh'
              ? `SSH 隧道设置${editing ? ` · ${editing.name}` : ''}`
              : editing ? `编辑连接：${editing.name}` : '新建数据库连接'}
          </h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-200">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex border-b border-slate-800 px-5">
          <button
            type="button"
            onClick={() => setTab('general')}
            className={`border-b-2 px-4 py-2 text-xs font-medium ${
              tab === 'general'
                ? 'border-indigo-500 text-indigo-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            常规连接参数
          </button>
          {engine !== 'sqlite' && (
            <button
              type="button"
              onClick={() => setTab('ssh')}
              className={`flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-medium ${
                tab === 'ssh'
                  ? 'border-indigo-500 text-indigo-400'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              SSH 隧道 {sshEnabled ? '(已启用)' : ''}
            </button>
          )}
        </div>

        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5">
          {tab === 'general' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 flex items-center gap-1.5 text-xs text-slate-300">
                    <EngineIcon engine={engine} className="h-3.5 w-3.5" />
                    <span>数据库类型</span>
                  </label>
                  <select
                    value={engine}
                    onChange={(e) => handleEngineChange(e.target.value as EngineType)}
                    className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                  >
                    {ENGINE_CATALOG.map((item) => (
                      <option key={item.engine} value={item.engine}>
                        {ENGINE_LABELS[item.engine]} (默认 {item.defaultPort || '本地文件'})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">连接名称</label>
                  <input
                    type="text"
                    placeholder="例如：生产只读库 / 本地测试"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                    required
                  />
                </div>
              </div>

              {engine === 'sqlite' ? (
                <div className="space-y-3 rounded border border-slate-800 bg-slate-950/60 p-3">
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      SQLite 文件路径（容器 SQLITE_DIR 内相对路径）
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="例如：demo.db 或 uploads/app.sqlite"
                        value={sqlitePath}
                        onChange={(e) => setSqlitePath(e.target.value)}
                        className="flex-1 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        required
                      />
                      {sqlitePath && (
                        <a
                          href={api.downloadSqliteUrl(sqlitePath)}
                          className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                          title="下载此 SQLite 文件"
                        >
                          <Download className="h-3.5 w-3.5" />
                          下载
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-1 items-center gap-1.5">
                      <input
                        type="text"
                        placeholder="新建空白库名，如 mydata.db"
                        value={newSqliteName}
                        onChange={(e) => setNewSqliteName(e.target.value)}
                        className="flex-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-100 outline-none focus:border-indigo-500"
                      />
                      <button
                        type="button"
                        onClick={handleCreateSqlite}
                        className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                      >
                        <Plus className="h-3.5 w-3.5" /> 新建库
                      </button>
                    </div>
                    <label className="flex cursor-pointer items-center gap-1 rounded border border-indigo-700 bg-indigo-950/60 px-2.5 py-1 text-xs text-indigo-300 hover:bg-indigo-900/60">
                      <Upload className="h-3.5 w-3.5" />
                      上传 .db 文件
                      <input type="file" accept=".db,.sqlite,.sqlite3" className="hidden" onChange={handleUploadSqlite} />
                    </label>
                  </div>

                  {sqliteFiles.length > 0 && (
                    <div>
                      <div className="mb-1 flex items-center gap-1 text-xs text-slate-400">
                        <FolderOpen className="h-3.5 w-3.5" /> 容器目录已有文件（点击选用）：
                      </div>
                      <div className="max-h-28 overflow-y-auto rounded border border-slate-800 bg-slate-900 p-1">
                        {sqliteFiles.map((f) => (
                          <button
                            key={f.relativePath}
                            type="button"
                            onClick={() => setSqlitePath(f.relativePath)}
                            className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-slate-800 ${
                              sqlitePath === f.relativePath ? 'bg-indigo-950 text-indigo-300' : 'text-slate-300'
                            }`}
                          >
                            <span>{f.relativePath}</span>
                            <span className="text-slate-500">{(f.size / 1024).toFixed(1)} KB</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="col-span-2">
                      <label className="mb-1 block text-xs text-slate-300">主机地址 / IP</label>
                      <input
                        type="text"
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        required
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">端口</label>
                      <input
                        type="number"
                        value={port}
                        onChange={(e) => setPort(Number(e.target.value))}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">
                        {engine === 'oracle'
                          ? oracleMode === 'sid'
                            ? 'Oracle SID'
                            : 'Oracle Service Name'
                          : engine === 'dameng'
                          ? '默认模式 / Schema（可选）'
                          : engine === 'redis'
                          ? '默认库号（如 0 或 db0）'
                          : engine === 'milvus'
                          ? '默认数据库（默认 default）'
                          : engine === 'mongodb'
                          ? '认证库 / 默认库（如 admin）'
                          : '默认数据库（可选）'}
                      </label>
                      <input
                        type="text"
                        placeholder={
                          engine === 'oracle'
                            ? '例如：ORCLPDB1 / ORCL'
                            : engine === 'dameng'
                            ? '例如：SYSDBA（留空则按用户名默认模式）'
                            : engine === 'redis'
                            ? '例如：0（默认 db0）'
                            : engine === 'milvus'
                            ? 'default（留空默认连接 default 库）'
                            : engine === 'mongodb'
                            ? '留空默认 admin 认证，连接后浏览全库'
                            : engine === 'kingbase'
                            ? '例如：test / kingbase'
                            : '留空则连接后浏览全库'
                        }
                        value={database}
                        onChange={(e) => setDatabase(e.target.value)}
                        required={engine === 'oracle'}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                      />
                    </div>

                    {engine === 'oracle' ? (
                      <div>
                        <label className="mb-1 block text-xs text-slate-300">Oracle 连接模式</label>
                        <select
                          value={oracleMode}
                          onChange={(e) => setOracleMode(e.target.value)}
                          className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        >
                          <option value="service">Service Name</option>
                          <option value="sid">SID</option>
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label className="mb-1 block text-xs text-slate-300">TLS / SSL 模式</label>
                        <select
                          value={sslMode}
                          onChange={(e) => setSslMode(e.target.value)}
                          className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        >
                          <option value="disable">禁用 (disable)</option>
                          <option value="prefer">优先加密，回退明文 (prefer)</option>
                          <option value="require">加密 (require)</option>
                          <option value="verify-full">严格校验证书 (verify-full)</option>
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">
                        {engine === 'milvus' || engine === 'qdrant' || engine === 'weaviate'
                          ? '用户名（可选，API Key 模式留空）'
                          : engine === 'tencent_vectordb'
                          ? 'Account（默认 root）'
                          : engine === 'elasticsearch' || engine === 'opensearch'
                          ? '用户名（用 ApiKey 时填 apikey）'
                          : engine === 'redis'
                          ? 'ACL 用户名（可选，Redis 6+）'
                          : '用户名'}
                      </label>
                      <input
                        type="text"
                        placeholder={
                          engine === 'milvus'
                            ? '例如 root（直接用 Token 时可留空）'
                            : engine === 'qdrant' || engine === 'weaviate'
                            ? '仅使用 API Key 时可留空'
                            : engine === 'tencent_vectordb'
                            ? '默认 root'
                            : engine === 'redis'
                            ? '传统密码模式请留空'
                            : engine === 'tdengine'
                            ? '默认 root'
                            : undefined
                        }
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                      />
                    </div>
                    <PasswordField
                      label={
                        engine === 'milvus' ||
                        engine === 'qdrant' ||
                        engine === 'weaviate' ||
                        engine === 'tencent_vectordb'
                          ? '密码 / API Key（可选）'
                          : '数据库密码'
                      }
                      hint={editing?.hasPassword ? '（留空则保留原密码）' : undefined}
                      saved={editing?.hasPassword}
                      value={password}
                      onChange={setPassword}
                    />
                  </div>

                  {(engine === 'sqlserver' ||
                    engine === 'oracle' ||
                    ((engine === 'milvus' ||
                      engine === 'clickhouse' ||
                      engine === 'tdengine' ||
                      engine === 'redis' ||
                      engine === 'mongodb' ||
                      engine === 'qdrant' ||
                      engine === 'elasticsearch' ||
                      engine === 'opensearch' ||
                      engine === 'weaviate' ||
                      engine === 'tencent_vectordb') &&
                      sslMode !== 'disable')) && (
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={trustServerCert}
                        onChange={(e) => setTrustServerCert(e.target.checked)}
                        className="rounded border-slate-600 bg-slate-800"
                      />
                      信任自签名服务器证书 (TrustServerCertificate)
                    </label>
                  )}

                  {engine === 'milvus' && (
                    <div className="rounded border border-violet-500/30 bg-violet-950/25 px-3 py-2 text-[11.5px] leading-relaxed text-slate-300">
                      通过 Milvus <span className="font-mono text-violet-300">RESTful API v2</span>（默认端口 <span className="font-mono">19530</span>）连接，支持无鉴权单机、账密认证（<span className="font-mono">username:password</span>）、API Token 以及 SSH 跳板机隧道转发。
                    </div>
                  )}
                  {engine === 'clickhouse' && (
                    <div className="rounded border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-[11.5px] leading-relaxed text-slate-300">
                      通过 ClickHouse <span className="font-mono text-amber-300">HTTP 接口</span>（默认端口 <span className="font-mono">8123</span> / HTTPS <span className="font-mono">8443</span>）连接，完整支持 SQL 工作台、数据表浏览、导出与 SSH 隧道。
                    </div>
                  )}
                  {engine === 'tdengine' && (
                    <div className="rounded border border-indigo-500/30 bg-indigo-950/25 px-3 py-2 text-[11.5px] leading-relaxed text-slate-300">
                      通过 TDengine <span className="font-mono text-indigo-300">REST API (/rest/sql)</span>（taosAdapter 默认端口 <span className="font-mono">6041</span>，默认账密 <span className="font-mono">root / taosdata</span>）连接，自动区分超级表与子表。
                    </div>
                  )}
                  {(engine === 'doris' || engine === 'starrocks') && (
                    <div className="rounded border border-teal-500/30 bg-teal-950/25 px-3 py-2 text-[11.5px] leading-relaxed text-slate-300">
                      通过 {ENGINE_META_MAP[engine].label} FE 的 MySQL 协议端口（默认 <span className="font-mono">9030</span>）连接，已自动启用参数插值兼容模式。
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-200">
                <input
                  type="checkbox"
                  checked={sshEnabled}
                  onChange={(e) => setSshEnabled(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-800"
                />
                启用 SSH 隧道转发（通过跳板机连接内网数据库）
              </label>

              {(sshEnabled || onOpenSSHTerminal) && (
                <div className="space-y-3 rounded border border-slate-800 bg-slate-950/60 p-4">
                  <div className="grid grid-cols-3 gap-3">
                    <div className="col-span-2">
                      <label className="mb-1 block text-xs text-slate-300">SSH 主机</label>
                      <input
                        type="text"
                        value={sshHost}
                        onChange={(e) => setSshHost(e.target.value)}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        required={sshEnabled}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">SSH 端口</label>
                      <input
                        type="number"
                        value={sshPort}
                        onChange={(e) => setSshPort(Number(e.target.value))}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        required={sshEnabled}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">SSH 用户名</label>
                      <input
                        type="text"
                        value={sshUsername}
                        onChange={(e) => setSshUsername(e.target.value)}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                        required={sshEnabled}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">认证方式</label>
                      <select
                        value={sshAuthType}
                        onChange={(e) => setSshAuthType(e.target.value as 'password' | 'privateKey')}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500"
                      >
                        <option value="password">密码认证</option>
                        <option value="privateKey">私钥认证 (PEM / OpenSSH)</option>
                      </select>
                    </div>
                  </div>

                  {sshAuthType === 'password' ? (
                    <PasswordField
                      label="SSH 密码"
                      hint={editing?.ssh.hasPassword ? '（留空则保留原密码）' : undefined}
                      saved={editing?.ssh.hasPassword}
                      value={sshPassword}
                      onChange={setSshPassword}
                    />
                  ) : (
                    <PrivateKeyField
                      label="SSH 私钥"
                      hint={editing?.ssh.hasPrivateKey ? '（留空则保留原私钥）' : undefined}
                      saved={editing?.ssh.hasPrivateKey}
                      value={sshPrivateKey}
                      keyPath={sshKeyPath}
                      passphrase={sshPassphrase}
                      onChange={(val, path) => {
                        setSshPrivateKey(val);
                        if (path) setSshKeyPath(path);
                      }}
                      onKeyPathChange={setSshKeyPath}
                      onPassphraseChange={setSshPassphrase}
                    />
                  )}

                  <div className="space-y-2 border-t border-slate-800 pt-2">
                    <div>
                      <label className="mb-1 flex items-center gap-1 text-xs text-slate-300">
                        <Shield className="h-3.5 w-3.5 text-slate-400" />
                        SSH 主机公钥 SHA256 指纹（可选，如 SHA256:...）
                      </label>
                      <input
                        type="text"
                        placeholder="留空则根据下方选项决定是否跳过校验"
                        value={sshFingerprint}
                        onChange={(e) => setSshFingerprint(e.target.value)}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-400">
                      <input
                        type="checkbox"
                        checked={sshIgnoreHostKey}
                        onChange={(e) => setSshIgnoreHostKey(e.target.checked)}
                        className="rounded border-slate-600 bg-slate-800"
                      />
                      未填写指纹时跳过主机公钥校验（仅建议用于受信任内网）
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          {testResult?.tab === tab && (
            <div
              className={`mt-4 flex items-center gap-2 rounded border px-3 py-2 text-xs ${
                testResult.ok
                  ? 'border-emerald-800 bg-emerald-950/70 text-emerald-200'
                  : 'border-rose-800 bg-rose-950/70 text-rose-200'
              }`}
            >
              {testResult.ok && <CheckCircle2 className="h-4 w-4 shrink-0" />}
              <span>{testResult.msg}</span>
            </div>
          )}

          {error && (
            <div className="mt-4 rounded border border-rose-800 bg-rose-950/70 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-interaction/[0.08] pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleTest}
                disabled={testingTab !== null}
                className="apple-btn-secondary px-3.5 py-1.5"
              >
                {testingTab === tab && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {testSSH ? '测试终端连接' : '测试数据库连接'}
              </button>
              {tab === 'ssh' && onOpenSSHTerminal && (
                <button
                  type="button"
                  onClick={() => onOpenSSHTerminal(buildSSHSettings())}
                  className="apple-btn-secondary px-3.5 py-1.5"
                >
                  <TerminalSquare className="h-3.5 w-3.5 text-indigo-300" aria-hidden="true" />
                  打开 SSH 终端
                </button>
              )}
              {tab === 'ssh' && onSaveSSHHost && (
                <button
                  type="button"
                  disabled={savingHost}
                  onClick={() => void handleSaveHostOnly()}
                  className="apple-btn-secondary px-3.5 py-1.5"
                >
                  {savingHost ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Server className="h-3.5 w-3.5 text-icon-cyan" aria-hidden="true" />}
                  {savingHost ? '保存中...' : '保存为 SSH 主机'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="apple-btn-secondary px-4 py-1.5"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="apple-btn-primary px-4 py-1.5"
              >
                {saving ? '保存中...' : '保存连接'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
