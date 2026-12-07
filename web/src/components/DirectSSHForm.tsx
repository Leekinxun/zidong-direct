import { useId, useState, type FormEvent, type MouseEvent } from 'react';
import { Loader2 } from 'lucide-react';
import type { SSHHostSaveInput, SSHHostView } from '../types/db';
import { PasswordField } from './PasswordField';
import { PrivateKeyField } from './PrivateKeyField';
import { testTerminalConnection, type TerminalSSHSettings } from './TerminalSession';

interface Props {
  visible: boolean;
  initialSettings?: TerminalSSHSettings;
  onConnect: (settings: TerminalSSHSettings) => void;
  onSaveHost?: (input: SSHHostSaveInput) => Promise<SSHHostView>;
}

const field = 'mt-1 w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-indigo-500';

export function DirectSSHForm({ visible, initialSettings, onConnect, onSaveHost }: Props) {
  const [authType, setAuthType] = useState(initialSettings?.authType ?? 'password');
  const [password, setPassword] = useState(initialSettings?.password ?? '');
  const [privateKey, setPrivateKey] = useState(initialSettings?.privateKey ?? '');
  const [keyPath, setKeyPath] = useState('');
  const [passphrase, setPassphrase] = useState(initialSettings?.passphrase ?? '');
  const [skipVerification, setSkipVerification] = useState(initialSettings?.insecureIgnoreHostKey ?? false);
  const [missingFingerprint, setMissingFingerprint] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<{ ok: boolean; message: string } | null>(null);
  const fingerprintErrorId = useId();

  function readSettings(fields: FormData): TerminalSSHSettings {
    const text = (name: string) => String(fields.get(name) ?? '');
    return {
      host: text('host').trim(),
      port: Number(text('port')),
      username: text('username').trim(),
      authType,
      password: authType === 'password' ? password : undefined,
      privateKey: authType === 'privateKey' ? (privateKey || text('privateKey')) : undefined,
      passphrase: authType === 'privateKey' ? passphrase : undefined,
      hostKeyFingerprint: text('hostKeyFingerprint').trim(),
      insecureIgnoreHostKey: skipVerification,
    };
  }

  async function testConnection(event: MouseEvent<HTMLButtonElement>) {
    const form = event.currentTarget.form;
    if (testing || !form?.reportValidity()) return;
    if (authType === 'privateKey' && !privateKey.trim()) {
      setTestResult({ ok: false, message: '请选择或输入 SSH 私钥' });
      return;
    }
    const fields = new FormData(form);
    const settings = readSettings(fields);
    setTesting(true);
    setTestResult(null);
    setSaveResult(null);
    try {
      const latencyMs = await testTerminalConnection({ ssh: settings });
      setTestResult({ ok: true, message: `SSH 连接测试成功！延迟 ${latencyMs} ms` });
    } catch (error) {
      setTestResult({ ok: false, message: error instanceof Error ? error.message : 'SSH 连接测试失败' });
    } finally {
      setTesting(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || testing) return;
    if (authType === 'privateKey' && !privateKey.trim()) {
      setSaveResult({ ok: false, message: '请选择或输入 SSH 私钥' });
      return;
    }
    onConnect(readSettings(new FormData(event.currentTarget)));
  }

  async function saveHost(event: MouseEvent<HTMLButtonElement>) {
    const form = event.currentTarget.form;
    if (!onSaveHost || saving || testing || !form?.reportValidity()) return;
    if (authType === 'privateKey' && !privateKey.trim()) {
      setSaveResult({ ok: false, message: '请选择或输入 SSH 私钥' });
      return;
    }
    const fields = new FormData(form);
    setSaving(true);
    setSaveResult(null);
    setTestResult(null);
    try {
      const name = String(fields.get('hostName') ?? '').trim();
      const host = await onSaveHost({ name: name || undefined, ssh: readSettings(fields) });
      setSaveResult({ ok: true, message: `已保存 SSH 主机「${host.name}」` });
    } catch (error) {
      setSaveResult({ ok: false, message: error instanceof Error ? error.message : '保存 SSH 主机失败' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      onChange={() => {
        setSaveResult(null);
        setTestResult(null);
      }}
      onInvalid={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.name === 'hostKeyFingerprint') {
          setMissingFingerprint(true);
        }
      }}
      className={visible ? 'min-h-0 flex-1 overflow-y-auto px-4 py-4' : 'hidden'}
      autoComplete="off"
    >
      <div className="mx-auto max-w-2xl space-y-3 text-xs text-slate-300">
        {onSaveHost && (
          <label className="block">
            主机名称（可选）
            <input name="hostName" className={field} placeholder="默认使用用户名和地址" />
          </label>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <label>
            SSH 主机
            <input name="host" defaultValue={initialSettings?.host} required className={field} placeholder="主机名或 IP" />
          </label>
          <label>
            SSH 端口
            <input name="port" type="number" required min={1} max={65535} defaultValue={initialSettings?.port || 22} className={field} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label>
            SSH 用户名
            <input name="username" defaultValue={initialSettings?.username} required className={field} />
          </label>
          <label>
            认证方式
            <select value={authType} onChange={(event) => setAuthType(event.target.value === 'privateKey' ? 'privateKey' : 'password')} className={field}>
              <option value="password">密码认证</option>
              <option value="privateKey">私钥认证</option>
            </select>
          </label>
        </div>
        {authType === 'password' ? (
          <PasswordField label="SSH 密码" required value={password} onChange={setPassword} />
        ) : (
          <PrivateKeyField
            label="SSH 私钥"
            value={privateKey}
            keyPath={keyPath}
            passphrase={passphrase}
            required
            onChange={(val, path) => {
              setPrivateKey(val);
              if (path) setKeyPath(path);
            }}
            onKeyPathChange={setKeyPath}
            onPassphraseChange={setPassphrase}
          />
        )}
        <label className="block">
          SSH 主机公钥指纹
          <input
            name="hostKeyFingerprint"
            defaultValue={initialSettings?.hostKeyFingerprint}
            required={!skipVerification}
            onChange={() => setMissingFingerprint(false)}
            aria-invalid={missingFingerprint || undefined}
            aria-describedby={missingFingerprint ? fingerprintErrorId : undefined}
            spellCheck={false}
            className={field}
            placeholder="SHA256:…"
          />
        </label>
        {missingFingerprint && (
          <p id={fingerprintErrorId} role="alert" className="text-amber-300">
            请填写服务器的 SHA256 指纹。确认主机身份后，也可选择临时跳过验证。
          </p>
        )}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={skipVerification} onChange={(event) => {
            setSkipVerification(event.target.checked);
            setMissingFingerprint(false);
          }} />
          未填写指纹时临时跳过主机验证
        </label>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={testing || saving}
            onClick={(event) => void testConnection(event)}
            className="apple-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
            title="测试 SSH 连接连通性"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin text-icon-cyan" /> : null}
            {testing ? '正在测试连接…' : '测试连接'}
          </button>
          <button
            type="submit"
            disabled={saving || testing}
            className="rounded bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-on-accent hover:bg-indigo-500 disabled:opacity-50"
          >
            连接
          </button>
          {onSaveHost && (
            <button
              type="button"
              disabled={saving || testing}
              onClick={(event) => void saveHost(event)}
              className="rounded bg-slate-700 px-3 py-1.5 text-xs font-medium text-strong hover:bg-slate-600 disabled:opacity-50"
            >
              {saving ? '正在保存…' : '保存 SSH 主机'}
            </button>
          )}
        </div>
        {testResult && (
          <p role={testResult.ok ? 'status' : 'alert'} className={testResult.ok ? 'text-emerald-300' : 'text-rose-400'}>
            {testResult.message}
          </p>
        )}
        {saveResult && (
          <p role={saveResult.ok ? 'status' : 'alert'} className={saveResult.ok ? 'text-emerald-300' : 'text-red-300'}>
            {saveResult.message}
          </p>
        )}
      </div>
    </form>
  );
}
