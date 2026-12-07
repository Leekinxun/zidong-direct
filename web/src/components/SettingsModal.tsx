import { useEffect, useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  Info,
  Lock,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sparkles,
  Sun,
  Type,
  X,
} from 'lucide-react';
import { setTheme, useTheme, type Theme } from '../theme';
import {
  isDesktop,
  readDatabaseFontSize,
  readTerminalFontSize,
  setFontSizeDirect,
  subscribeToFontSize,
} from '../preferences';
import {
  hashPrivacyPassword,
  savePrivacyLockConfig,
  type PrivacyLockConfig,
} from '../privacyLock';
import { AISettingsPanel } from './AISettingsPanel';
import { BrandLogo } from './BrandLogo';

export type SettingsTab = 'appearance' | 'ai' | 'privacy' | 'about';

interface Props {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  privacyConfig: PrivacyLockConfig;
  onUpdatePrivacyConfig: (config: PrivacyLockConfig) => void;
  onLockImmediately: () => void;
}

export function SettingsModal({
  open,
  initialTab,
  onClose,
  privacyConfig,
  onUpdatePrivacyConfig,
  onLockImmediately,
}: Props) {
  const currentTheme = useTheme();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab || 'appearance');

  useEffect(() => {
    if (open && initialTab) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

  // Font sizes state
  const [dbFontSize, setDbFontSize] = useState(() => readDatabaseFontSize());
  const [termFontSize, setTermFontSize] = useState(() => readTerminalFontSize());

  useEffect(() => {
    return subscribeToFontSize(() => {
      setDbFontSize(readDatabaseFontSize());
      setTermFontSize(readTerminalFontSize());
    });
  }, []);

  // Privacy lock form state
  const [isSettingPassword, setIsSettingPassword] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');

  if (!open) return null;

  const handleThemeChange = async (theme: Theme) => {
    try {
      await setTheme(theme);
    } catch (err) {
      console.error('切换主题失败:', err);
    }
  };

  const handleDbFontSize = (size: number) => {
    setFontSizeDirect('databaseFontSize', size);
  };

  const handleTermFontSize = (size: number) => {
    setFontSizeDirect('terminalFontSize', size);
  };

  const handleTogglePrivacyLock = (enabled: boolean) => {
    if (enabled && !privacyConfig.passwordHash) {
      // Must set password first
      setIsSettingPassword(true);
      setPasswordError('');
      setPasswordSuccess('');
      return;
    }
    const next = { ...privacyConfig, enabled };
    savePrivacyLockConfig(next);
    onUpdatePrivacyConfig(next);
  };

  const handleSaveInitialPassword = async () => {
    if (!newPassword || newPassword.length < 4) {
      setPasswordError('锁屏密码至少需要 4 位字符');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的密码不一致');
      return;
    }
    try {
      const hashed = await hashPrivacyPassword(newPassword);
      const next: PrivacyLockConfig = {
        ...privacyConfig,
        enabled: true,
        passwordHash: hashed,
      };
      savePrivacyLockConfig(next);
      onUpdatePrivacyConfig(next);
      setIsSettingPassword(false);
      setNewPassword('');
      setConfirmPassword('');
      setPasswordSuccess('已成功设置锁屏密码并开启隐私保护');
      setTimeout(() => setPasswordSuccess(''), 3000);
    } catch {
      setPasswordError('密码加密保存异常');
    }
  };

  const handleChangePassword = async () => {
    if (!oldPassword) {
      setPasswordError('请输入当前锁屏密码');
      return;
    }
    const oldHashed = await hashPrivacyPassword(oldPassword);
    if (oldHashed !== privacyConfig.passwordHash) {
      setPasswordError('当前密码验证错误');
      return;
    }
    if (!newPassword || newPassword.length < 4) {
      setPasswordError('新密码至少需要 4 位字符');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的新密码不一致');
      return;
    }
    try {
      const newHashed = await hashPrivacyPassword(newPassword);
      const next: PrivacyLockConfig = {
        ...privacyConfig,
        passwordHash: newHashed,
      };
      savePrivacyLockConfig(next);
      onUpdatePrivacyConfig(next);
      setIsChangingPassword(false);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordSuccess('锁屏密码修改成功');
      setTimeout(() => setPasswordSuccess(''), 3000);
    } catch {
      setPasswordError('密码修改异常');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm select-none">
      <div className="flex h-[520px] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-interaction/[0.15] bg-surface-popup shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-interaction/[0.08] px-5 py-3.5 bg-surface-toolbar/40">
          <div className="flex items-center gap-2.5">
            <BrandLogo className="h-5 w-5" />
            <h2 className="text-sm font-semibold text-strong">偏好设置</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
            title="关闭设置"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content Layout */}
        <div className="flex min-h-0 flex-1">
          {/* Navigation Tabs */}
          <nav aria-label="设置导航" className="w-44 shrink-0 border-r border-interaction/[0.08] bg-surface-panel/40 p-3 space-y-1">
            <button
              type="button"
              onClick={() => setActiveTab('appearance')}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === 'appearance'
                  ? 'bg-accent text-on-accent shadow-sm'
                  : 'text-content-row hover:bg-interaction/[0.06] hover:text-strong'
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              <span>外观与字体</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ai')}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === 'ai'
                  ? 'bg-accent text-on-accent shadow-sm'
                  : 'text-content-row hover:bg-interaction/[0.06] hover:text-strong'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI 助手</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('privacy')}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === 'privacy'
                  ? 'bg-accent text-on-accent shadow-sm'
                  : 'text-content-row hover:bg-interaction/[0.06] hover:text-strong'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>隐私与安全</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('about')}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === 'about'
                  ? 'bg-accent text-on-accent shadow-sm'
                  : 'text-content-row hover:bg-interaction/[0.06] hover:text-strong'
              }`}
            >
              <Info className="h-3.5 w-3.5" />
              <span>关于与版权</span>
            </button>
          </nav>

          {/* Tab Panel */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5 text-xs text-slate-300">
            {/* AI 助手配置 */}
            {activeTab === 'ai' && (
              <AISettingsPanel
                onProvidersChanged={() => {
                  window.dispatchEvent(new Event('zidong-ai-providers-updated'));
                }}
              />
            )}

            {/* 1. 外观与字体 */}
            {activeTab === 'appearance' && (
              <div className="space-y-6">
                {/* Theme Section */}
                <div>
                  <h3 className="mb-2 text-xs font-semibold text-strong">主题模式</h3>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleThemeChange('dark')}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                        currentTheme === 'dark'
                          ? 'border-indigo-500 bg-indigo-500/15 text-strong ring-1 ring-indigo-500'
                          : 'border-interaction/[0.12] bg-surface-toolbar/30 text-content-muted hover:border-interaction/[0.3] hover:text-strong'
                      }`}
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#161618] border border-[#3d3d44] text-[#82aaff]">
                        <Moon className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="font-medium text-strong">暗色模式 (Dark)</div>
                        <div className="text-[11px] text-content-muted">极客深沉，夜晚舒适护眼</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleThemeChange('light')}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                        currentTheme === 'light'
                          ? 'border-indigo-500 bg-indigo-500/15 text-strong ring-1 ring-indigo-500'
                          : 'border-interaction/[0.12] bg-surface-toolbar/30 text-content-muted hover:border-interaction/[0.3] hover:text-strong'
                      }`}
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#f8fafc] border border-[#cbd5e1] text-amber-500">
                        <Sun className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="font-medium text-strong">亮色模式 (Light)</div>
                        <div className="text-[11px] text-content-muted">明亮清爽，日光清晰易读</div>
                      </div>
                    </button>
                  </div>
                </div>

                {/* Font Size Section */}
                <div className="space-y-4 border-t border-interaction/[0.08] pt-4">
                  <h3 className="text-xs font-semibold text-strong">编辑器与终端字体大小</h3>

                  {/* Database font size */}
                  <div className="flex items-center justify-between rounded-xl border border-interaction/[0.1] bg-surface-toolbar/30 p-3">
                    <div className="space-y-0.5">
                      <div className="font-medium text-strong flex items-center gap-1.5">
                        <Type className="h-3.5 w-3.5 text-icon-cyan" />
                        数据库工作台与 SQL 编辑器
                      </div>
                      <div className="text-[11px] text-content-muted">调节数据表、SQL 结果表格与编辑器字体</div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDbFontSize(Math.max(10, dbFontSize - 1))}
                        disabled={dbFontSize <= 10}
                        className="rounded border border-interaction/[0.15] bg-surface-toolbar p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong disabled:opacity-40"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="w-12 text-center font-mono text-[13px] font-semibold text-strong">
                        {dbFontSize}px
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDbFontSize(Math.min(32, dbFontSize + 1))}
                        disabled={dbFontSize >= 32}
                        className="rounded border border-interaction/[0.15] bg-surface-toolbar p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDbFontSize(14)}
                        title="重置为默认 14px"
                        className="ml-1 rounded p-1 text-content-muted hover:text-strong"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Terminal font size */}
                  <div className="flex items-center justify-between rounded-xl border border-interaction/[0.1] bg-surface-toolbar/30 p-3">
                    <div className="space-y-0.5">
                      <div className="font-medium text-strong flex items-center gap-1.5">
                        <Type className="h-3.5 w-3.5 text-icon-green" />
                        SSH 与 Windows 本机终端
                      </div>
                      <div className="text-[11px] text-content-muted">调节 SSH 会话及 CMD/PowerShell 字符大小</div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleTermFontSize(Math.max(10, termFontSize - 1))}
                        disabled={termFontSize <= 10}
                        className="rounded border border-interaction/[0.15] bg-surface-toolbar p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong disabled:opacity-40"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="w-12 text-center font-mono text-[13px] font-semibold text-strong">
                        {termFontSize}px
                      </span>
                      <button
                        type="button"
                        onClick={() => handleTermFontSize(Math.min(32, termFontSize + 1))}
                        disabled={termFontSize >= 32}
                        className="rounded border border-interaction/[0.15] bg-surface-toolbar p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTermFontSize(14)}
                        title="重置为默认 14px"
                        className="ml-1 rounded p-1 text-content-muted hover:text-strong"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 2. 隐私与安全 */}
            {activeTab === 'privacy' && (
              <div className="space-y-5">
                <div>
                  <h3 className="mb-1 text-xs font-semibold text-strong">空闲隐私保护 (自动锁屏)</h3>
                  <p className="text-[11.5px] text-content-muted leading-relaxed">
                    开启后，若离开电脑或停止操作达到设定时长（默认 5 分钟），软件将自动进入高安全锁屏状态，必须输入密码方可恢复操作。
                  </p>
                </div>

                {passwordSuccess && (
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 p-2.5 text-emerald-300">
                    <Check className="h-4 w-4 shrink-0" />
                    <span>{passwordSuccess}</span>
                  </div>
                )}

                {/* Main Toggle Card */}
                <div className="rounded-xl border border-interaction/[0.12] bg-surface-toolbar/30 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-strong text-xs flex items-center gap-2">
                        <Lock className="h-4 w-4 text-amber-400" />
                        开启空闲自动锁屏
                      </div>
                      <div className="text-[11px] text-content-muted">
                        状态：{privacyConfig.enabled ? '已开启保护' : '已关闭'}
                        {privacyConfig.passwordHash ? '（已设置密码）' : '（尚未设置密码）'}
                      </div>
                    </div>
                    <label className="relative inline-flex cursor-pointer items-center">
                      <input
                        type="checkbox"
                        checked={privacyConfig.enabled}
                        onChange={(e) => handleTogglePrivacyLock(e.target.checked)}
                        className="peer sr-only"
                      />
                      <div className="peer h-5 w-9 rounded-full bg-slate-700 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-indigo-600 peer-checked:after:translate-x-full peer-focus:outline-none"></div>
                    </label>
                  </div>

                  {privacyConfig.enabled && (
                    <div className="border-t border-interaction/[0.08] pt-3 flex items-center justify-between">
                      <label className="text-xs text-content-muted">
                        闲置超时触发时长：
                      </label>
                      <select
                        value={privacyConfig.timeoutMinutes}
                        onChange={(e) => {
                          const next = { ...privacyConfig, timeoutMinutes: Number(e.target.value) };
                          savePrivacyLockConfig(next);
                          onUpdatePrivacyConfig(next);
                        }}
                        className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 outline-none focus:border-indigo-500"
                      >
                        <option value={1}>1 分钟（测试体验）</option>
                        <option value={3}>3 分钟</option>
                        <option value={5}>5 分钟（推荐默认）</option>
                        <option value={10}>10 分钟</option>
                        <option value={15}>15 分钟</option>
                        <option value={30}>30 分钟</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Password Setting / Changing Card */}
                {isSettingPassword && (
                  <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-4 space-y-3">
                    <div className="font-semibold text-strong text-xs">
                      首次开启：请设置您的专属锁屏密码
                    </div>
                    <div className="space-y-2">
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="输入锁屏密码（至少4位）"
                          className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="确认锁屏密码"
                          className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="inline-flex items-center gap-1 text-[11px] text-content-muted hover:text-strong"
                        >
                          {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          <span>{showPassword ? '隐藏明文' : '显示明文'}</span>
                        </button>
                        {passwordError && (
                          <span className="text-[11px] text-rose-400">{passwordError}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleSaveInitialPassword}
                        className="apple-btn-primary px-3 py-1 text-xs"
                      >
                        保存密码并启用
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsSettingPassword(false);
                          setPasswordError('');
                        }}
                        className="apple-btn-secondary px-3 py-1 text-xs"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {isChangingPassword && (
                  <div className="rounded-xl border border-interaction/[0.15] bg-surface-toolbar/50 p-4 space-y-3">
                    <div className="font-semibold text-strong text-xs">修改锁屏密码</div>
                    <div className="space-y-2">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={oldPassword}
                        onChange={(e) => setOldPassword(e.target.value)}
                        placeholder="输入当前锁屏密码"
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                      />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="输入新密码（至少4位）"
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                      />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="确认新密码"
                        className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                      />
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="inline-flex items-center gap-1 text-[11px] text-content-muted hover:text-strong"
                        >
                          {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          <span>{showPassword ? '隐藏明文' : '显示明文'}</span>
                        </button>
                        {passwordError && (
                          <span className="text-[11px] text-rose-400">{passwordError}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleChangePassword}
                        className="apple-btn-primary px-3 py-1 text-xs"
                      >
                        确认修改
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsChangingPassword(false);
                          setPasswordError('');
                        }}
                        className="apple-btn-secondary px-3 py-1 text-xs"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {/* Quick Actions */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {privacyConfig.passwordHash && !isChangingPassword && !isSettingPassword && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsChangingPassword(true);
                        setPasswordError('');
                      }}
                      className="apple-btn-secondary px-3 py-1.5 text-xs"
                    >
                      修改锁屏密码
                    </button>
                  )}

                  {privacyConfig.enabled && privacyConfig.passwordHash && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onLockImmediately();
                      }}
                      className="rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 px-3 py-1.5 text-xs font-medium hover:bg-amber-500/30"
                    >
                      立即锁定界面 (Lock Now)
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 3. 关于与版权 */}
            {activeTab === 'about' && (
              <div className="space-y-4">
                <div className="flex items-center gap-3 rounded-xl border border-interaction/[0.1] bg-surface-toolbar/30 p-4">
                  <BrandLogo className="h-10 w-10 drop-shadow-md" />
                  <div>
                    <h3 className="text-sm font-semibold text-strong">紫东直连 (Zidong Direct)</h3>
                    <p className="text-[11.5px] text-content-muted">
                      {isDesktop ? 'Windows 7 SP1 & 跨平台安全数据库工作台' : '跨平台 Web 数据库、SSH 运维、AI Agent 与接口调试工作台'}
                    </p>
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-interaction/[0.08] bg-surface-toolbar/20 p-4 leading-relaxed">
                  <div className="grid grid-cols-[6rem_1fr] gap-1 text-[11.5px]">
                    <span className="text-content-muted">运行版本:</span>
                    <span className="font-mono text-strong">
                      {isDesktop ? 'v0.1.5 (Win7 x64 NSIS)' : 'Web / Docker 版'}
                    </span>
                  </div>
                  <div className="grid grid-cols-[6rem_1fr] gap-1 text-[11.5px]">
                    <span className="text-content-muted">发行研发团队:</span>
                    <span className="font-medium text-strong">
                      中国科学院自动化研究所-复杂系统认知与决策重点实验室-听觉模型与认知计算团队
                    </span>
                  </div>
                  <div className="grid grid-cols-[6rem_1fr] gap-1 text-[11.5px]">
                    <span className="text-content-muted">密码安全标准:</span>
                    <span className="text-strong flex items-center gap-1 text-emerald-400">
                      <Shield className="h-3 w-3" />
                      {isDesktop ? 'Windows DPAPI / OS Keyring + AES-256-GCM' : 'AES-256-GCM 服务端主密钥加密 + HttpOnly 会话认证'}
                    </span>
                  </div>
                  <div className="grid grid-cols-[6rem_1fr] gap-1 text-[11.5px]">
                    <span className="text-content-muted">内核运行环境:</span>
                    <span className="text-strong">
                      {isDesktop ? 'Go 1.20 (Win7-compatible build) + Electron 22 (Chromium 108)' : 'Go Backend + React Web UI (Chrome 109 / Firefox 115 兼容)'}
                    </span>
                  </div>
                </div>

                <p className="text-[10.5px] text-content-muted text-center pt-2">
                  Copyright © 2026 中国科学院自动化研究所-复杂系统认知与决策重点实验室-听觉模型与认知计算团队. All rights reserved.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
