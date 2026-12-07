import { useEffect, useState, type FormEvent } from 'react';
import { Check, Loader2, Server, Shield, X } from 'lucide-react';
import { api } from '../api/client';
import type { SSHHostView } from '../types/db';
import { PasswordField } from './PasswordField';
import { PrivateKeyField } from './PrivateKeyField';
import { testTerminalConnection, type TerminalSSHSettings } from './TerminalSession';

interface Props {
  host: SSHHostView | null;
  open: boolean;
  onClose: () => void;
  onSaved: (host: SSHHostView) => void;
}

const inputClass =
  'w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-indigo-500';

export function SSHHostModal({ host, open, onClose, onSaved }: Props) {
  const isEditing = Boolean(host);
  const [name, setName] = useState('');
  const [serverHost, setServerHost] = useState('');
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState('root');
  const [authType, setAuthType] = useState<'password' | 'privateKey'>('password');
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [keyPath, setKeyPath] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [skipVerification, setSkipVerification] = useState(false);
  const [hostKeyFingerprint, setHostKeyFingerprint] = useState('');

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Reset or fill form when host changes or modal opens
  useEffect(() => {
    if (host) {
      setName(host.name || '');
      setServerHost(host.host || '');
      setPort(host.port || 22);
      setUsername(host.username || 'root');
      setAuthType((host.authType as 'password' | 'privateKey') || 'password');
      setPassword('');
      setPrivateKey('');
      setKeyPath('');
      setPassphrase('');
      setSkipVerification(host.insecureIgnoreHostKey ?? false);
      setHostKeyFingerprint(host.hostKeyFingerprint || '');
    } else {
      setName('');
      setServerHost('');
      setPort(22);
      setUsername('root');
      setAuthType('password');
      setPassword('');
      setPrivateKey('');
      setKeyPath('');
      setPassphrase('');
      setSkipVerification(false);
      setHostKeyFingerprint('');
    }
    setError('');
    setTestResult(null);
  }, [host, open]);

  if (!open) return null;

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError('');
    try {
      // If editing and no new credentials were typed, we can test via saved host ID
      if (isEditing && host && !password && !privateKey && authType === host.authType && serverHost === host.host && port === host.port && username === host.username) {
        const latencyMs = await testTerminalConnection({ sshHostId: host.id });
        setTestResult({ ok: true, message: `SSH 连接测试成功！延迟 ${latencyMs} ms` });
        return;
      }

      const settings: TerminalSSHSettings = {
        host: serverHost.trim(),
        port,
        username: username.trim(),
        authType,
        password: authType === 'password' ? password : undefined,
        privateKey: authType === 'privateKey' ? privateKey : undefined,
        passphrase: authType === 'privateKey' ? passphrase : undefined,
        hostKeyFingerprint: hostKeyFingerprint.trim(),
        insecureIgnoreHostKey: skipVerification,
      };

      const latencyMs = await testTerminalConnection({ ssh: settings });
      setTestResult({ ok: true, message: `SSH 连接测试成功！延迟 ${latencyMs} ms` });
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : '连接测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (!serverHost.trim()) {
      setError('请输入 SSH 主机地址');
      return;
    }
    if (!username.trim()) {
      setError('请输入 SSH 登录用户名');
      return;
    }
    if (!isEditing && authType === 'password' && !password) {
      setError('请输入 SSH 密码');
      return;
    }
    if (!isEditing && authType === 'privateKey' && !privateKey.trim()) {
      setError('请选择或输入 SSH 私钥');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const sshPayload: any = {
        host: serverHost.trim(),
        port,
        username: username.trim(),
        authType,
        insecureIgnoreHostKey: skipVerification,
        hostKeyFingerprint: hostKeyFingerprint.trim(),
      };

      if (authType === 'password') {
        if (password) sshPayload.password = password;
      } else {
        if (privateKey) sshPayload.privateKey = privateKey;
        if (passphrase) sshPayload.passphrase = passphrase;
      }

      const displayName = name.trim() || `${username.trim()}@${serverHost.trim()}:${port}`;

      if (isEditing && host) {
        const res = await api.updateSSHHost(host.id, {
          name: displayName,
          ssh: sshPayload,
        });
        onSaved(res.host);
      } else {
        const res = await api.createSSHHost({
          name: displayName,
          ssh: sshPayload,
        });
        onSaved(res.host);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存 SSH 主机失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 select-none">
      <div className="flex w-full max-w-lg flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-semibold text-sm text-strong">
                {isEditing ? `编辑 SSH 主机 (${host?.name})` : '新建 SSH 主机'}
              </h3>
              <p className="text-[11px] text-slate-400">
                {isEditing ? '修改已保存的远程主机连接配置与认证信息' : '添加并加密保存 SSH 远程主机配置'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-strong transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex flex-col p-4 space-y-3.5 max-h-[75vh] overflow-y-auto">
          {/* Host Name */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              显示名称 <span className="text-slate-500 font-normal">（选填，用于侧边栏与标签页标识）</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：生产服务器 Ubuntu / 实验集群"
              className={inputClass}
            />
          </div>

          {/* Host Address & Port */}
          <div className="grid grid-cols-4 gap-2">
            <div className="col-span-3">
              <label className="block text-xs font-medium text-slate-300 mb-1">
                主机地址 <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                required
                value={serverHost}
                onChange={(e) => setServerHost(e.target.value)}
                placeholder="例如：192.168.1.100 或 server.example.com"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                端口 <span className="text-rose-400">*</span>
              </label>
              <input
                type="number"
                required
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className={inputClass}
              />
            </div>
          </div>

          {/* Username */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              登录用户名 <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如：root 或 ubuntu"
              className={inputClass}
            />
          </div>

          {/* Auth Type Tabs */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">认证方式</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAuthType('password')}
                className={`rounded border py-1.5 text-xs font-medium transition-colors ${
                  authType === 'password'
                    ? 'border-indigo-500 bg-indigo-600/15 text-strong shadow-xs'
                    : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                密码认证
              </button>
              <button
                type="button"
                onClick={() => setAuthType('privateKey')}
                className={`rounded border py-1.5 text-xs font-medium transition-colors ${
                  authType === 'privateKey'
                    ? 'border-indigo-500 bg-indigo-600/15 text-strong shadow-xs'
                    : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                私钥认证
              </button>
            </div>
          </div>

          {/* Password Field */}
          {authType === 'password' && (
            <PasswordField
              label="SSH 密码"
              hint={isEditing && host?.hasPassword ? '（已保存密码，留空保持不变）' : ''}
              saved={isEditing && host?.hasPassword && !password}
              required={!isEditing || (!host?.hasPassword && !password)}
              value={password}
              onChange={setPassword}
            />
          )}

          {/* Private Key Field */}
          {authType === 'privateKey' && (
            <PrivateKeyField
              label="SSH 私钥"
              hint={isEditing && host?.hasPrivateKey ? '（已保存私钥，留空保持不变）' : ''}
              saved={isEditing && host?.hasPrivateKey && !privateKey}
              required={!isEditing || (!host?.hasPrivateKey && !privateKey)}
              value={privateKey}
              keyPath={keyPath}
              passphrase={passphrase}
              onChange={(val, path) => {
                setPrivateKey(val);
                if (path) setKeyPath(path);
              }}
              onKeyPathChange={setKeyPath}
              onPassphraseChange={setPassphrase}
            />
          )}

          {/* Verification */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2.5 space-y-2 text-xs">
            <label className="flex items-center gap-2 cursor-pointer text-slate-300">
              <input
                type="checkbox"
                checked={skipVerification}
                onChange={(e) => setSkipVerification(e.target.checked)}
                className="rounded border-slate-700 bg-slate-800 text-indigo-600 focus:ring-0"
              />
              <span>跳过主机密钥指纹验证（允许未知主机证书）</span>
            </label>
            {!skipVerification && (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  主机 SHA256 指纹 <span className="text-slate-500">（选填）</span>
                </label>
                <input
                  type="text"
                  value={hostKeyFingerprint}
                  onChange={(e) => setHostKeyFingerprint(e.target.value)}
                  placeholder="SHA256:..."
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-mono text-slate-200 placeholder-slate-600 outline-none focus:border-indigo-500"
                />
              </div>
            )}
          </div>

          {/* Test & Error Feedback */}
          {testResult && (
            <div
              className={`rounded border p-2.5 text-xs flex items-center justify-between ${
                testResult.ok
                  ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-300'
                  : 'border-rose-500/30 bg-rose-950/20 text-rose-300'
              }`}
            >
              <div className="flex items-center gap-1.5 truncate">
                {testResult.ok ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <X className="h-3.5 w-3.5 text-rose-400" />}
                <span className="truncate">{testResult.message}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded border border-rose-500/30 bg-rose-950/20 p-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-between pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing || saving || !serverHost.trim()}
              className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 hover:text-strong transition-colors disabled:opacity-40"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" /> : <Shield className="h-3.5 w-3.5" />}
              <span>测试连接</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded px-3 py-1.5 text-xs font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving || !serverHost.trim()}
                className="flex items-center gap-1.5 rounded bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors disabled:opacity-40"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{isEditing ? '保存修改' : '创建主机'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
