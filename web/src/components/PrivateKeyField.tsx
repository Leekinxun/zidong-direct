import { useRef, useState, type DragEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Lock,
  X,
} from 'lucide-react';
import { isDesktop } from '../preferences';

interface Props {
  label?: string;
  hint?: string;
  value: string;
  keyPath?: string;
  passphrase?: string;
  saved?: boolean;
  required?: boolean;
  onChange: (value: string, keyPath?: string) => void;
  onKeyPathChange?: (keyPath: string) => void;
  onPassphraseChange?: (passphrase: string) => void;
}

function detectKeyType(content: string): string {
  if (!content) return '';
  const trimmed = content.trim();
  if (trimmed.includes('BEGIN OPENSSH PRIVATE KEY')) return 'OpenSSH';
  if (trimmed.includes('BEGIN RSA PRIVATE KEY')) return 'RSA';
  if (trimmed.includes('BEGIN EC PRIVATE KEY')) return 'ECDSA';
  if (trimmed.includes('BEGIN DSA PRIVATE KEY')) return 'DSA';
  if (trimmed.includes('BEGIN PRIVATE KEY')) return 'PKCS#8';
  if (trimmed.includes('PuTTY-User-Key-File')) return 'PPK (PuTTY)';
  if (trimmed.includes('BEGIN ENCRYPTED PRIVATE KEY') || trimmed.includes('Proc-Type: 4,ENCRYPTED')) {
    return '加密私钥 (需口令)';
  }
  return 'PEM 私钥';
}

export function PrivateKeyField({
  label = 'SSH 私钥',
  hint,
  value,
  keyPath,
  passphrase,
  saved = false,
  required = false,
  onChange,
  onKeyPathChange,
  onPassphraseChange,
}: Props) {
  const [showRawText, setShowRawText] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [manualInput, setManualInput] = useState(false);
  const [copied, setCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const keyType = detectKeyType(value);

  const handleSelectFile = async () => {
    if (isDesktop && window.zidongDesktop?.selectPrivateKeyFile) {
      try {
        const res = await window.zidongDesktop.selectPrivateKeyFile();
        if (res && res.content) {
          onChange(res.content, res.path);
          onKeyPathChange?.(res.path);
        }
      } catch (err) {
        console.error('选择私钥失败:', err);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const fakePath = (file as any).path || file.name;
      onChange(text, fakePath);
      onKeyPathChange?.(fakePath);
    } catch (err) {
      console.error('读取私钥文件失败:', err);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const droppedPath = (file as any).path || file.name;
      onChange(text, droppedPath);
      onKeyPathChange?.(droppedPath);
    } catch (err) {
      console.error('读取拖拽私钥失败:', err);
    }
  };

  const handleCopyPath = () => {
    if (!keyPath) return;
    void navigator.clipboard?.writeText(keyPath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleClear = () => {
    onChange('', '');
    onKeyPathChange?.('');
    setManualInput(false);
    setShowRawText(false);
  };

  const isConfigured = Boolean(keyPath || (value && value.trim()) || manualInput);

  return (
    <div className="space-y-2">
      {/* Hidden File Picker Fallback */}
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        accept="*,.pem,.key,id_rsa,id_ed25519,id_ecdsa,id_dsa,.ppk"
        onChange={handleFileInputChange}
      />

      {/* Header with Label and Browse Button */}
      <div className="flex items-center justify-between">
        <label className="text-xs font-medium text-slate-300">
          {label} {hint && <span className="text-content-muted font-normal">{hint}</span>}
          {required && !saved && <span className="text-rose-400 ml-1">*</span>}
        </label>
        <button
          type="button"
          onClick={handleSelectFile}
          className="apple-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 text-xs"
          title="从本机选择私钥文件（默认定位至 ~/.ssh/）"
        >
          <FolderOpen className="h-3.5 w-3.5 text-icon-cyan" />
          <span>浏览本地私钥...</span>
        </button>
      </div>

      {/* Selected Key Location Card or Drag & Drop Area */}
      {isConfigured ? (
        <div className="rounded-lg border border-interaction/[0.12] bg-surface-toolbar/70 p-2.5 text-xs text-slate-200">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <KeyRound className="h-4 w-4 shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-mono text-[12px] font-medium text-strong">
                    {keyPath || (manualInput && !value ? '手动粘贴私钥' : '已载入私钥文本')}
                  </span>
                  {keyType && (
                    <span className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.2 font-mono text-[10px] text-indigo-300">
                      {keyType}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-[10.5px] text-content-muted">
                  {keyPath ? `保存位置: ${keyPath}` : (manualInput && !value ? '请在下方粘贴 PEM / OpenSSH 格式私钥文本' : '已直接提供私钥文本内容')}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {keyPath && (
                <button
                  type="button"
                  onClick={handleCopyPath}
                  title="复制私钥文件路径"
                  className="rounded p-1 text-content-muted hover:bg-interaction/[0.1] hover:text-strong"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={handleSelectFile}
                title="重新选择本地私钥文件"
                className="rounded px-2 py-0.5 text-[11px] text-icon-cyan hover:bg-interaction/[0.1]"
              >
                更换
              </button>
              <button
                type="button"
                onClick={handleClear}
                title="清除私钥"
                className="rounded p-1 text-content-muted hover:bg-rose-500/15 hover:text-rose-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Toggle raw text view */}
          <div className="mt-2 border-t border-interaction/[0.08] pt-1.5 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setShowRawText((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-content-muted hover:text-strong"
            >
              {showRawText ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              <span>{showRawText ? '收起私钥文本' : '查看 / 编辑私钥文本'}</span>
            </button>
            <span className="text-[10px] text-content-muted">
              {value.length} 字符
            </span>
          </div>

          {(showRawText || manualInput) && (
            <textarea
              name="privateKey"
              rows={4}
              value={value}
              onChange={(e) => onChange(e.target.value, keyPath)}
              spellCheck={false}
              className="mt-1.5 w-full rounded border border-interaction/[0.12] bg-surface-base px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500"
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            />
          )}
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          onClick={handleSelectFile}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed p-3 text-center transition-all ${
            isDragOver
              ? 'border-indigo-400 bg-indigo-500/10 text-strong'
              : 'border-interaction/[0.18] bg-surface-toolbar/30 text-content-muted hover:border-accent hover:bg-surface-toolbar/60 hover:text-strong'
          }`}
        >
          <FolderOpen className="mb-1.5 h-6 w-6 text-icon-cyan" />
          <p className="text-[12px] font-medium text-slate-200">
            点击「浏览本地私钥」或拖拽私钥文件到此处
          </p>
          <p className="mt-0.5 text-[10.5px] text-content-muted">
            支持 ~/.ssh/id_rsa, id_ed25519, .pem, .key, OpenSSH 等文件
          </p>
          <div className="mt-1.5 flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setManualInput(true);
                setShowRawText(true);
              }}
              className="text-[11px] text-icon-cyan hover:underline"
            >
              手动粘贴私钥文本
            </button>
            {saved && (
              <span className="rounded bg-interaction/[0.1] px-1.5 py-0.5 text-[10px] text-content-muted">
                留空则保留原保存私钥
              </span>
            )}
          </div>
        </div>
      )}

      {/* Passphrase Input */}
      {onPassphraseChange && (
        <div className="mt-2">
          <label className="mb-1 block text-xs font-medium text-slate-300">
            私钥口令 <span className="font-normal text-content-muted">Passphrase（若私钥无密码则留空）</span>
          </label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-content-muted" />
            <input
              type={showPassphrase ? 'text' : 'password'}
              value={passphrase ?? ''}
              onChange={(e) => onPassphraseChange(e.target.value)}
              placeholder="私钥解密密码（可选）"
              className="w-full rounded border border-slate-700 bg-slate-800 py-1.5 pl-8 pr-8 text-xs text-slate-100 outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => setShowPassphrase((v) => !v)}
              className="absolute right-2 top-1.5 rounded p-0.5 text-content-muted hover:text-strong"
              title={showPassphrase ? '隐藏口令' : '显示口令'}
            >
              {showPassphrase ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
