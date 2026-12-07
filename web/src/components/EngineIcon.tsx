import React from 'react';
import type { EngineType } from '../types/db';

export interface EngineMeta {
  engine: EngineType;
  label: string;
  shortLabel: string;
  defaultPort: number;
  badgeCls: string;
  cardCls: string;
  category: 'sql' | 'nosql' | 'olap' | 'vector';
}

export const ENGINE_CATALOG: EngineMeta[] = [
  {
    engine: 'redis',
    label: 'Redis',
    shortLabel: 'Redis',
    defaultPort: 6379,
    badgeCls: 'bg-rose-500/20 text-rose-300 border-rose-500/35',
    cardCls: 'border-rose-800/80 bg-rose-950/50 text-rose-300 hover:bg-rose-900/60',
    category: 'nosql',
  },
  {
    engine: 'mysql',
    label: 'MySQL',
    shortLabel: 'MySQL',
    defaultPort: 3306,
    badgeCls: 'bg-accent/20 text-icon-cyan border-accent/35',
    cardCls: 'border-sky-800/80 bg-sky-950/50 text-sky-300 hover:bg-sky-900/60',
    category: 'sql',
  },
  {
    engine: 'mariadb',
    label: 'MariaDB',
    shortLabel: 'Maria',
    defaultPort: 3306,
    badgeCls: 'bg-sky-500/20 text-sky-300 border-sky-500/35',
    cardCls: 'border-sky-800/80 bg-sky-950/50 text-sky-300 hover:bg-sky-900/60',
    category: 'sql',
  },
  {
    engine: 'postgres',
    label: 'PostgreSQL',
    shortLabel: 'PG',
    defaultPort: 5432,
    badgeCls: 'bg-icon-purple/25 text-icon-lavender border-icon-purple/40',
    cardCls: 'border-indigo-800/80 bg-indigo-950/50 text-indigo-300 hover:bg-indigo-900/60',
    category: 'sql',
  },
  {
    engine: 'mongodb',
    label: 'MongoDB',
    shortLabel: 'Mongo',
    defaultPort: 27017,
    badgeCls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35',
    cardCls: 'border-emerald-800/80 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/60',
    category: 'nosql',
  },
  {
    engine: 'kingbase',
    label: 'Kingbase',
    shortLabel: '金仓',
    defaultPort: 54321,
    badgeCls: 'bg-blue-500/20 text-blue-300 border-blue-500/35',
    cardCls: 'border-blue-800/80 bg-blue-950/50 text-blue-300 hover:bg-blue-900/60',
    category: 'sql',
  },
  {
    engine: 'sqlserver',
    label: 'SQLServer',
    shortLabel: 'MSSQL',
    defaultPort: 1433,
    badgeCls: 'bg-icon-orange/20 text-icon-amber border-icon-orange/35',
    cardCls: 'border-amber-800/80 bg-amber-950/50 text-amber-300 hover:bg-amber-900/60',
    category: 'sql',
  },
  {
    engine: 'clickhouse',
    label: 'ClickHouse',
    shortLabel: 'CK',
    defaultPort: 8123,
    badgeCls: 'bg-amber-500/20 text-amber-300 border-amber-500/35',
    cardCls: 'border-amber-800/80 bg-amber-950/50 text-amber-300 hover:bg-amber-900/60',
    category: 'olap',
  },
  {
    engine: 'sqlite',
    label: 'SQLite',
    shortLabel: 'SQLite',
    defaultPort: 0,
    badgeCls: 'bg-icon-green/20 text-icon-mint border-icon-green/35',
    cardCls: 'border-emerald-800/80 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/60',
    category: 'sql',
  },
  {
    engine: 'oracle',
    label: 'Oracle',
    shortLabel: 'Oracle',
    defaultPort: 1521,
    badgeCls: 'bg-danger/20 text-icon-red border-danger/35',
    cardCls: 'border-rose-800/80 bg-rose-950/50 text-rose-300 hover:bg-rose-900/60',
    category: 'sql',
  },
  {
    engine: 'dameng',
    label: '达梦',
    shortLabel: '达梦',
    defaultPort: 5236,
    badgeCls: 'bg-icon-teal/20 text-icon-aqua border-icon-teal/35',
    cardCls: 'border-cyan-800/80 bg-cyan-950/50 text-cyan-300 hover:bg-cyan-900/60',
    category: 'sql',
  },
  {
    engine: 'doris',
    label: 'Doris',
    shortLabel: 'Doris',
    defaultPort: 9030,
    badgeCls: 'bg-teal-500/20 text-teal-300 border-teal-500/35',
    cardCls: 'border-teal-800/80 bg-teal-950/50 text-teal-300 hover:bg-teal-900/60',
    category: 'olap',
  },
  {
    engine: 'starrocks',
    label: 'StarRocks',
    shortLabel: 'SR',
    defaultPort: 9030,
    badgeCls: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/35',
    cardCls: 'border-cyan-800/80 bg-cyan-950/50 text-cyan-300 hover:bg-cyan-900/60',
    category: 'olap',
  },
  {
    engine: 'tdengine',
    label: 'TDengine',
    shortLabel: 'TD',
    defaultPort: 6041,
    badgeCls: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/35',
    cardCls: 'border-indigo-800/80 bg-indigo-950/50 text-indigo-300 hover:bg-indigo-900/60',
    category: 'olap',
  },
  {
    engine: 'milvus',
    label: 'Milvus',
    shortLabel: 'Milvus',
    defaultPort: 19530,
    badgeCls: 'bg-violet-500/20 text-violet-300 border-violet-500/35',
    cardCls: 'border-violet-800/80 bg-violet-950/50 text-violet-300 hover:bg-violet-900/60',
    category: 'vector',
  },
  {
    engine: 'qdrant',
    label: 'Qdrant',
    shortLabel: 'Qdrant',
    defaultPort: 6333,
    badgeCls: 'bg-rose-500/20 text-rose-300 border-rose-500/35',
    cardCls: 'border-rose-800/80 bg-rose-950/50 text-rose-300 hover:bg-rose-900/60',
    category: 'vector',
  },
  {
    engine: 'elasticsearch',
    label: 'Elasticsearch',
    shortLabel: 'ES',
    defaultPort: 9200,
    badgeCls: 'bg-amber-500/20 text-amber-300 border-amber-500/35',
    cardCls: 'border-amber-800/80 bg-amber-950/50 text-amber-300 hover:bg-amber-900/60',
    category: 'vector',
  },
  {
    engine: 'opensearch',
    label: 'OpenSearch',
    shortLabel: 'OS',
    defaultPort: 9200,
    badgeCls: 'bg-sky-500/20 text-sky-300 border-sky-500/35',
    cardCls: 'border-sky-800/80 bg-sky-950/50 text-sky-300 hover:bg-sky-900/60',
    category: 'vector',
  },
  {
    engine: 'weaviate',
    label: 'Weaviate',
    shortLabel: 'Weav',
    defaultPort: 8080,
    badgeCls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35',
    cardCls: 'border-emerald-800/80 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/60',
    category: 'vector',
  },
  {
    engine: 'tencent_vectordb',
    label: 'Tencent VectorDB',
    shortLabel: 'TVDB',
    defaultPort: 80,
    badgeCls: 'bg-blue-500/20 text-blue-300 border-blue-500/35',
    cardCls: 'border-blue-800/80 bg-blue-950/50 text-blue-300 hover:bg-blue-900/60',
    category: 'vector',
  },
];

export const ENGINE_META_MAP: Record<EngineType, EngineMeta> = ENGINE_CATALOG.reduce(
  (acc, item) => {
    acc[item.engine] = item;
    return acc;
  },
  {} as Record<EngineType, EngineMeta>,
);

/** Crisp vector icon for each supported database engine, themed cleanly for light & dark modes. */
export const EngineIcon: React.FC<{ engine: EngineType; className?: string }> = ({
  engine,
  className = 'h-4 w-4 shrink-0',
}) => {
  switch (engine) {
    case 'redis':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 3L3 7.5L12 12L21 7.5L12 3Z" fill="#ef4444" fillOpacity="0.9" />
          <path d="M3 12L12 16.5L21 12" stroke="#ef4444" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M3 16.5L12 21L21 16.5" stroke="#dc2626" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'mysql':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M4 17C5.5 11 9.5 6 15 6C17.5 6 19.5 7.5 20 9.5C18.5 9 17 9.5 16.5 11C18 11.5 19.5 13 20 15.5C17.5 15 15 14 13.5 12C11.5 13.5 9.5 15.5 8 18"
            stroke="#0ea5e9"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="15" cy="8.5" r="1" fill="#0ea5e9" />
        </svg>
      );
    case 'mariadb':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M3 17C6 15 9 10 13 8C16 6.5 19 8 20.5 10.5C18.5 11.5 16.5 12 15 13.5C13 15.5 10.5 17 7 18"
            stroke="#38bdf8"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M14 14L17 17" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'postgres':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M7 9.5C7 6.5 9.2 4.5 12 4.5C14.8 4.5 17 6.5 17 9.5C17 12.5 15.5 14.5 14 15.5V19C14 19.8 13.3 20.5 12.5 20.5C11.7 20.5 11 19.8 11 19V16.5"
            stroke="#6366f1"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M7 9.5C5 10 4 11.5 4.5 13.5C5 15 6.5 15.5 8 14.5" stroke="#6366f1" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M17 9.5C19 10 20 11.5 19.5 13.5C19 15 17.5 15.5 16 14.5" stroke="#6366f1" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="10.5" cy="9.5" r="1" fill="#6366f1" />
        </svg>
      );
    case 'mongodb':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M12 3C12 3 17.5 7.5 17.5 13C17.5 16.8 15 19.2 12 20.5C9 19.2 6.5 16.8 6.5 13C6.5 7.5 12 3 12 3Z"
            fill="#10b981"
            fillOpacity="0.22"
            stroke="#10b981"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path d="M12 7V21" stroke="#10b981" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'kingbase':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M7 5V19" stroke="#3b82f6" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M16.5 5.5L8.5 12L17 18.5" stroke="#3b82f6" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'sqlserver':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <ellipse cx="12" cy="6" rx="7" ry="2.8" stroke="#f59e0b" strokeWidth="1.9" />
          <path d="M5 6V18C5 19.5 8.1 20.8 12 20.8C15.9 20.8 19 19.5 19 18V6" stroke="#f59e0b" strokeWidth="1.9" />
          <path d="M5 12C5 13.5 8.1 14.8 12 14.8C15.9 14.8 19 13.5 19 12" stroke="#f59e0b" strokeWidth="1.8" />
        </svg>
      );
    case 'clickhouse':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="4" width="2.4" height="16" rx="1" fill="#f59e0b" />
          <rect x="7.4" y="4" width="2.4" height="16" rx="1" fill="#eab308" />
          <rect x="11.8" y="4" width="2.4" height="16" rx="1" fill="#f59e0b" />
          <rect x="16.2" y="4" width="2.4" height="16" rx="1" fill="#eab308" />
          <rect x="20.2" y="9" width="2" height="6" rx="1" fill="#ef4444" />
        </svg>
      );
    case 'sqlite':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="3" stroke="#22c55e" strokeWidth="1.9" />
          <path d="M9 16C11 11 14 8 18 7C16 10.5 14 14 11 17" stroke="#22c55e" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'oracle':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="7.5" width="18" height="9" rx="4.5" stroke="#ef4444" strokeWidth="2.4" />
        </svg>
      );
    case 'dameng':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="#06b6d4" strokeWidth="2" />
          <path d="M9 8.5H12.2C14.3 8.5 15.8 9.9 15.8 12C15.8 14.1 14.3 15.5 12.2 15.5H9V8.5Z" fill="#06b6d4" fillOpacity="0.25" stroke="#06b6d4" strokeWidth="1.8" />
        </svg>
      );
    case 'doris':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 3L20 12L12 21L4 12L12 3Z" fill="#14b8a6" fillOpacity="0.22" stroke="#14b8a6" strokeWidth="2" strokeLinejoin="round" />
          <circle cx="12" cy="12" r="2.5" fill="#14b8a6" />
        </svg>
      );
    case 'starrocks':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 2.5L20 7.2V16.8L12 21.5L4 16.8V7.2L12 2.5Z" stroke="#06b6d4" strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M12 7L13.6 10.4L17.2 10.9L14.6 13.4L15.2 17L12 15.2L8.8 17L9.4 13.4L6.8 10.9L10.4 10.4L12 7Z" fill="#06b6d4" />
        </svg>
      );
    case 'tdengine':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 3L20 8V16L12 21L4 16V8L12 3Z" stroke="#6366f1" strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M7.5 13L10.5 10L13 13.5L16.5 9" stroke="#818cf8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'milvus':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M4 17V7L9.5 13L15 7V17" stroke="#8b5cf6" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="19" cy="8" r="2" fill="#a78bfa" />
          <circle cx="19" cy="16" r="2" fill="#8b5cf6" />
        </svg>
      );
    case 'qdrant':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 3L19.8 7.5V16.5L12 21L4.2 16.5V7.5L12 3Z" fill="#f43f5e" fillOpacity="0.18" stroke="#f43f5e" strokeWidth="2" strokeLinejoin="round" />
          <path d="M12 12L17 17" stroke="#f43f5e" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="12" cy="11.5" r="2.8" stroke="#fb7185" strokeWidth="1.9" />
        </svg>
      );
    case 'elasticsearch':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M5 7.5H16.5C18 7.5 19 8.5 19 10" stroke="#f59e0b" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M4 12H18.5" stroke="#06b6d4" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M5 16.5H16.5C18 16.5 19 15.5 19 14" stroke="#10b981" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      );
    case 'opensearch':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" stroke="#0ea5e9" strokeWidth="2.1" />
          <path d="M11 7.5A3.5 3.5 0 0 1 14.5 11" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
          <path d="M16 16L20 20" stroke="#0ea5e9" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
      );
    case 'weaviate':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M3.5 7L7.5 17L12 8.5L16.5 17L20.5 7" stroke="#22c55e" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'tencent_vectordb':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M6 17.5H17.5C19.7 17.5 21 16 21 14C21 12.1 19.6 10.6 17.7 10.5C17.2 7.4 14.6 5.2 11.5 5.2C8.3 5.2 5.7 7.6 5.3 10.7C3.9 11.2 3 12.6 3 14.2C3 16 4.3 17.5 6 17.5Z" fill="#3b82f6" fillOpacity="0.18" stroke="#3b82f6" strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M9.5 12L12 14.8L14.5 12" stroke="#60a5fa" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
};
