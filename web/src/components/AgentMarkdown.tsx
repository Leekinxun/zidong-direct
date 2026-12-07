import React, { useState } from 'react';
import { Check, Copy, TerminalSquare } from 'lucide-react';

interface Props {
  content: string;
  isTerminal?: boolean;
  onSendToTerminal?: (command: string) => void;
  onApplySql?: (sql: string, mode: 'replace' | 'append') => void;
}

type Block =
  | { kind: 'code'; lang: string; content: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'hr' }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'list'; ordered: boolean; items: { indent: number; text: string }[] }
  | { kind: 'paragraph'; text: string };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|');
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function parseMarkdownBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (supports unclosed block while streaming)
    const fenceMatch = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing ```
      blocks.push({ kind: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({ kind: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() });
      i++;
      continue;
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ kind: 'blockquote', lines: qLines });
      continue;
    }

    // Unordered or Ordered List
    const ulMatch = /^(\s*)[-*+]\s+(.+)$/.exec(line);
    const olMatch = /^(\s*)\d+[.)]\s+(.+)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: { indent: number; text: string }[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        const m = ordered
          ? /^(\s*)\d+[.)]\s+(.+)$/.exec(cur)
          : /^(\s*)[-*+]\s+(.+)$/.exec(cur);
        if (!m) break;
        items.push({ indent: Math.min(3, Math.floor(m[1].length / 2)), text: m[2] });
        i++;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    // Paragraph (collect until blank line or next block starter)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        /^```/.test(nextTrimmed) ||
        /^(#{1,6})\s+/.test(nextTrimmed) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        /^(\s*)[-*+]\s+/.test(next) ||
        /^(\s*)\d+[.)]\s+/.test(next) ||
        (nextTrimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  // Matches: `code`, **bold**, __bold__, ~~strike~~, *italic*, [label](url)
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\n]+\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  const out: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push(text.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push(
        <code
          key={key++}
          className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[11px] text-indigo-300 border border-slate-700/60"
        >
          {tok.slice(1, -1)}
        </code>,
      );
    } else if ((tok.startsWith('**') && tok.endsWith('**')) || (tok.startsWith('__') && tok.endsWith('__'))) {
      out.push(
        <strong key={key++} className="font-semibold text-strong">
          {renderInline(tok.slice(2, -2))}
        </strong>,
      );
    } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
      out.push(
        <del key={key++} className="text-slate-400 line-through">
          {renderInline(tok.slice(2, -2))}
        </del>,
      );
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      out.push(
        <em key={key++} className="italic text-slate-200">
          {renderInline(tok.slice(1, -1))}
        </em>,
      );
    } else if (tok.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(tok);
      if (linkMatch) {
        out.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-400 underline underline-offset-2 hover:text-indigo-300"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        out.push(tok);
      }
    }
    lastIndex = tokenRe.lastIndex;
  }
  if (lastIndex < text.length) {
    out.push(text.slice(lastIndex));
  }
  return out;
}

function renderLinesWithBreaks(text: string): React.ReactNode {
  const lines = text.split('\n');
  return lines.map((l, idx) => (
    <React.Fragment key={idx}>
      {idx > 0 && <br />}
      {renderInline(l)}
    </React.Fragment>
  ));
}

export function AgentMarkdown({ content, isTerminal, onSendToTerminal, onApplySql }: Props) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const blocks = parseMarkdownBlocks(content);

  const handleCopy = (code: string, idx: number) => {
    void navigator.clipboard?.writeText(code);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  return (
    <div className="space-y-2 break-words text-xs leading-relaxed">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'text-sm font-bold text-strong border-b border-slate-700/60 pb-1 mt-1'
                : block.level === 2
                ? 'text-[13px] font-bold text-strong mt-1'
                : 'text-xs font-semibold text-indigo-300 mt-0.5';
            return (
              <div key={idx} className={cls}>
                {renderInline(block.text)}
              </div>
            );
          }

          case 'hr':
            return <hr key={idx} className="my-2 border-slate-700/60" />;

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-indigo-500/70 bg-slate-800/40 pl-3 pr-2 py-1 text-slate-300 rounded-r"
              >
                {renderLinesWithBreaks(block.lines.join('\n'))}
              </blockquote>
            );

          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag
                key={idx}
                className={`space-y-1 pl-4 ${block.ordered ? 'list-decimal' : 'list-disc'} marker:text-indigo-400`}
              >
                {block.items.map((item, liIdx) => (
                  <li
                    key={liIdx}
                    style={item.indent > 0 ? { marginLeft: `${item.indent * 12}px` } : undefined}
                    className="pl-0.5"
                  >
                    {renderInline(item.text)}
                  </li>
                ))}
              </ListTag>
            );
          }

          case 'table':
            return (
              <div key={idx} className="overflow-x-auto rounded-lg border border-slate-700/70 bg-slate-950/70">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-700/80 bg-slate-800/80 text-slate-200">
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-300">
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="hover:bg-slate-800/30">
                        {block.headers.map((_, ci) => (
                          <td key={ci} className="px-2.5 py-1.5 align-top">
                            {renderInline(row[ci] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'code': {
            const canSendTerm =
              isTerminal &&
              Boolean(onSendToTerminal) &&
              ['sh', 'bash', 'zsh', 'shell', ''].includes(block.lang);
            const canApplySql =
              !isTerminal &&
              Boolean(onApplySql) &&
              ['sql', 'mysql', 'postgresql', 'postgres', 'sqlite', ''].includes(block.lang);
            return (
              <div
                key={idx}
                className="overflow-hidden rounded-lg border border-slate-700/80 bg-slate-950"
              >
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-800/70 px-2.5 py-1 text-[10.5px] text-slate-400">
                  <span className="font-mono">{block.lang || 'code'}</span>
                  <div className="flex items-center gap-1.5">
                    {canSendTerm && (
                      <button
                        type="button"
                        onClick={() => onSendToTerminal?.(block.content)}
                        className="inline-flex items-center gap-1 rounded bg-indigo-600/20 px-1.5 py-0.5 text-indigo-300 hover:bg-indigo-600/40"
                        title="发送命令到当前终端输入行"
                      >
                        <TerminalSquare className="h-3 w-3" />
                        <span>发到终端</span>
                      </button>
                    )}
                    {canApplySql && (
                      <button
                        type="button"
                        onClick={() => onApplySql?.(block.content, 'replace')}
                        className="inline-flex items-center gap-1 rounded bg-indigo-600/20 px-1.5 py-0.5 text-indigo-300 hover:bg-indigo-600/40"
                      >
                        <span>应用到编辑器</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopy(block.content, idx)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-800 hover:text-strong"
                    >
                      {copiedIdx === idx ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedIdx === idx ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                </div>
                <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-slate-200">
                  {block.content}
                </pre>
              </div>
            );
          }

          case 'paragraph':
          default:
            return (
              <p key={idx} className="leading-relaxed">
                {renderLinesWithBreaks(block.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
