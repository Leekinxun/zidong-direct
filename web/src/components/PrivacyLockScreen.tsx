import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, LogOut, ShieldAlert, Unlock } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { hashPrivacyPassword, type PrivacyLockConfig } from '../privacyLock';

interface Props {
  config: PrivacyLockConfig;
  onUnlock: () => void;
  onLogout?: () => void;
}

export function PrivacyLockScreen({ config, onUnlock, onLogout }: Props) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('请输入解锁密码');
      return;
    }
    setVerifying(true);
    setError('');
    try {
      const hashed = await hashPrivacyPassword(password);
      if (hashed === config.passwordHash) {
        onUnlock();
      } else {
        setError('解锁密码错误，请重新输入');
        setPassword('');
        inputRef.current?.focus();
      }
    } catch {
      setError('密码校验异常');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-surface-base/95 p-4 backdrop-blur-2xl select-none">
      <div className="w-full max-w-sm rounded-2xl border border-interaction/[0.15] bg-surface-popup p-6 text-center shadow-2xl">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 shadow-inner">
          <Lock className="h-7 w-7" />
        </div>

        <div className="mb-2 flex items-center justify-center gap-2">
          <BrandLogo className="h-5 w-5" />
          <h2 className="text-base font-semibold text-strong">紫东直连 · 隐私保护</h2>
        </div>

        <p className="mb-5 text-xs text-content-muted leading-relaxed">
          应用已闲置超过 {config.timeoutMinutes} 分钟并自动锁定。<br />
          请输入锁屏密码恢复界面与工作会话。
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="relative">
            <input
              ref={inputRef}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError('');
              }}
              placeholder="请输入解锁密码"
              className="w-full rounded-lg border border-slate-700 bg-slate-800/90 px-3.5 py-2.5 pr-10 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-3 top-3 text-content-muted hover:text-strong"
              title={showPassword ? '隐藏密码' : '显示密码'}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>

          {error && (
            <div className="flex items-center gap-1.5 rounded-md bg-rose-500/15 border border-rose-500/25 px-2.5 py-1.5 text-left text-xs text-rose-300 animate-shake">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={verifying}
            className="apple-btn-primary w-full py-2.5 text-xs font-medium justify-center text-on-accent"
          >
            <Unlock className="h-4 w-4" />
            {verifying ? '正在验证…' : '解锁并恢复界面'}
          </button>
        </form>

        {onLogout && (
          <div className="mt-4 border-t border-interaction/[0.08] pt-3">
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 text-xs text-content-muted hover:text-rose-400 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>退出当前登录账户</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
