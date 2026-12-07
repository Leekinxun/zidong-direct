import { useState } from 'react';
import { Check, FileDiff, Loader2, RotateCcw } from 'lucide-react';
import { aiApi } from '../api/ai';

export interface AgentFileDiffCard {
  id: string;
  snapshotId: string;
  filePath: string;
  hostLabel?: string;
  diff: string;
  additions: number;
  deletions: number;
  existedBefore: boolean;
  rolledBack?: boolean;
}

export function UnifiedDiffLines({ diff }: { diff: string }) {
  const lines = (diff || '').split('\n');
  return (
    <div className="max-h-60 overflow-auto bg-slate-950 font-mono text-[11px] leading-relaxed">
      {lines.map((line, i) => {
        let cls = 'text-slate-300';
        if (line.startsWith('+++') || line.startsWith('---')) {
          cls = 'text-slate-400 font-semibold bg-slate-900/70';
        } else if (line.startsWith('@@')) {
          cls = 'text-sky-400 bg-sky-950/30';
        } else if (line.startsWith('+')) {
          cls = 'text-emerald-300 bg-emerald-950/40';
        } else if (line.startsWith('-')) {
          cls = 'text-rose-300 bg-rose-950/40';
        }
        return (
          <div key={i} className={`px-2.5 whitespace-pre ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}

export function FileDiffSnapshotCard({
  card,
  onRolledBack,
}: {
  card: AgentFileDiffCard;
  onRolledBack?: (snapshotId: string) => void;
}) {
  const [rollingBack, setRollingBack] = useState(false);
  const [rolledBack, setRolledBack] = useState(Boolean(card.rolledBack));
  const [err, setErr] = useState('');

  const handleRollback = async () => {
    if (!card.snapshotId || rollingBack || rolledBack) return;
    if (!window.confirm(`确定将 ${card.filePath} 回滚至本次修改前的状态吗？`)) {
      return;
    }
    setRollingBack(true);
    setErr('');
    try {
      await aiApi.rollbackSnapshot(card.snapshotId);
      setRolledBack(true);
      onRolledBack?.(card.snapshotId);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '回滚失败');
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-emerald-500/35 bg-slate-950/90 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-emerald-950/25 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileDiff className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="truncate font-mono font-medium text-strong" title={card.filePath}>
            {card.filePath}
          </span>
          {card.hostLabel && (
            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
              {card.hostLabel}
            </span>
          )}
          <span className="shrink-0 font-mono text-[10px] text-emerald-400">+{card.additions}</span>
          <span className="shrink-0 font-mono text-[10px] text-rose-400">-{card.deletions}</span>
        </div>

        {card.snapshotId && (
          <button
            type="button"
            disabled={rollingBack || rolledBack}
            onClick={() => void handleRollback()}
            className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
              rolledBack
                ? 'bg-emerald-500/20 text-emerald-300 cursor-default'
                : 'border border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/30 disabled:opacity-50'
            }`}
          >
            {rollingBack ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : rolledBack ? (
              <Check className="h-3 w-3" />
            ) : (
              <RotateCcw className="h-3 w-3" />
            )}
            <span>{rolledBack ? '已回滚原版本' : '一键回滚'}</span>
          </button>
        )}
      </div>

      <UnifiedDiffLines diff={card.diff} />

      {err && (
        <div className="border-t border-rose-500/30 bg-rose-950/30 px-2.5 py-1 text-[10.5px] text-rose-300">
          {err}
        </div>
      )}
    </div>
  );
}
