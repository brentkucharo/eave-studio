import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { ActivityLogEntry, ActivityLogSource } from '../types/lighting';

interface ActivityLogPanelProps {
  onRecallLive: () => void;
  isRecallingLive: boolean;
}

type LogFilter = 'all' | ActivityLogSource | 'error';

const FILTER_OPTIONS: Array<{ id: LogFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'user', label: 'User' },
  { id: 'matter', label: 'Matter' },
  { id: 'schedule', label: 'Schedule' },
  { id: 'combo', label: 'Combo' },
  { id: 'system', label: 'System' },
  { id: 'error', label: 'Errors' },
];

const SOURCE_LABELS: Record<ActivityLogSource, string> = {
  user: 'User',
  matter: 'Matter',
  schedule: 'Schedule',
  combo: 'Combo',
  system: 'System',
};

function getSourceColorClass(entry: ActivityLogEntry): string {
  if (entry.category === 'error') return 'text-rose-400';
  switch (entry.source) {
    case 'matter':
      return 'text-teal-400';
    case 'schedule':
      return 'text-amber-400';
    case 'combo':
      return 'text-violet-400';
    case 'system':
      return 'text-emerald-400';
    default:
      return 'text-sky-400';
  }
}

function formatTimestamp(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export const ActivityLogPanel: React.FC<ActivityLogPanelProps> = ({
  onRecallLive,
  isRecallingLive,
}) => {
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [serverTimezone, setServerTimezone] = useState<string>('');
  const [serverTime, setServerTime] = useState<string>('');
  const [backendStreaming, setBackendStreaming] = useState<boolean>(false);
  const [backendPresetName, setBackendPresetName] = useState<string>('');
  const [backendDeviceIp, setBackendDeviceIp] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [search, setSearch] = useState<string>('');

  const fetchLogs = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/logs');
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Failed to load activity logs');
      }
      setLogs(Array.isArray(data.logs) ? data.logs : []);
      setServerTimezone(String(data.serverTimezone || ''));
      setServerTime(String(data.serverTime || ''));
      setBackendStreaming(Boolean(data.isStreaming));
      setBackendPresetName(String(data.activePresetName || ''));
      setBackendDeviceIp(typeof data.deviceIp === 'string' ? data.deviceIp : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach server log API');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLogs(false);
    const timer = window.setInterval(() => {
      fetchLogs(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [fetchLogs]);

  const handleClearLogs = async () => {
    try {
      const res = await fetch('/api/logs', { method: 'DELETE' });
      if (res.ok) {
        setLogs([]);
      }
    } catch {
      setError('Failed to clear logs on server.');
    }
  };

  const handleExportLogs = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      serverTimezone,
      backendStreaming,
      backendPresetName,
      backendDeviceIp,
      logs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `eave-studio-logs-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (filter === 'error') {
        if (entry.category !== 'error') return false;
      } else if (filter !== 'all' && entry.source !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.action.toLowerCase().includes(q) ||
        entry.details.toLowerCase().includes(q) ||
        entry.source.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q)
      );
    });
  }, [logs, filter, search]);

  const serverClockDisplay = useMemo(() => {
    if (!serverTime) return '—';
    try {
      return new Date(serverTime).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return serverTime;
    }
  }, [serverTime]);

  return (
    <section className="border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
      {/* Header & Live Backend Summary */}
      <div className="px-5 py-4 border-b border-[#1D222E] flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">Activity Log</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Persistent history of every user action, scheduled rule, combo rotation, and server restart.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRecallLive}
              disabled={isRecallingLive}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2A3346] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              title="Recall the active backend scene into preview without overwriting lights"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${isRecallingLive ? 'animate-spin' : ''}`} />
              <span>Recall Active Scene</span>
            </button>

            <button
              type="button"
              onClick={() => fetchLogs(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#171C28] text-[#CBD5E1] border border-[#232936] transition-colors whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleExportLogs}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#171C28] text-[#CBD5E1] border border-[#232936] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>

            <button
              type="button"
              onClick={handleClearLogs}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-rose-500/10 text-[#94A3B8] hover:text-rose-400 border border-[#232936] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* Clean Unboxed Backend State Metadata */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#94A3B8] font-mono tabular-nums">
          <span>
            Backend:{' '}
            <strong className={backendStreaming ? 'text-emerald-400 font-semibold' : 'text-[#CBD5E1] font-semibold'}>
              {backendStreaming ? 'Streaming' : 'Idle'}
            </strong>
          </span>
          <span className="text-[#334155]">·</span>
          <span>
            Active preset:{' '}
            <strong className="text-amber-300 font-semibold">
              {backendPresetName || 'Custom Scene'}
            </strong>
          </span>
          {backendDeviceIp && (
            <>
              <span className="text-[#334155]">·</span>
              <span>Target: {backendDeviceIp}</span>
            </>
          )}
          <span className="text-[#334155]">·</span>
          <span>
            Server clock: {serverClockDisplay}
            {serverTimezone ? ` (${serverTimezone})` : ''}
          </span>
          <span className="text-[#334155]">·</span>
          <span>
            {filteredLogs.length} of {logs.length} events
          </span>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="px-5 py-3 border-b border-[#1D222E] bg-[#0D1017] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#0A0C10] border border-[#202634] rounded-md overflow-x-auto">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFilter(opt.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                filter === opt.id
                  ? 'bg-[#1D2434] text-amber-400'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by action, preset, rule, IP..."
            className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md pl-8 pr-3 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <div className="px-5 py-3 border-b border-rose-500/20 bg-rose-500/5 text-xs text-rose-400">
          {error}
        </div>
      )}

      {/* High-Density Activity Log Table */}
      {loading && logs.length === 0 ? (
        <div className="divide-y divide-[#1A1F2B]">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="px-5 py-3 flex items-center gap-4">
              <div className="h-3.5 w-32 bg-[#1A202E] rounded" />
              <div className="h-3.5 w-16 bg-[#1A202E] rounded" />
              <div className="h-3.5 w-40 bg-[#1A202E] rounded" />
              <div className="h-3.5 flex-1 bg-[#1A202E] rounded" />
            </div>
          ))}
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="px-5 py-12 text-center text-sm text-[#64748B]">
          {logs.length === 0
            ? 'No events recorded yet. Actions from users, schedules, combos, and server restarts will appear here automatically.'
            : 'No log entries match your current filter or search query.'}
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-[#0D1017] border-b border-[#1D222E] text-[11px] font-medium text-[#64748B]">
              <tr>
                <th className="py-2.5 pl-5 pr-4 whitespace-nowrap">Time</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Origin</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Action</th>
                <th className="py-2.5 pl-3 pr-5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A1F2B] text-xs">
              {filteredLogs.map((entry) => (
                <tr key={entry.id} className="hover:bg-[#141925] transition-colors">
                  <td className="py-2.5 pl-5 pr-4 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap align-top">
                    {formatTimestamp(entry.timestamp)}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap align-top">
                    <span className={`font-medium ${getSourceColorClass(entry)}`}>
                      {entry.category === 'error' ? 'Error' : SOURCE_LABELS[entry.source]}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 font-semibold text-[#F1F5F9] whitespace-nowrap align-top">
                    {entry.action}
                  </td>
                  <td className="py-2.5 pl-3 pr-5 text-[#94A3B8] align-top break-words">
                    {entry.details || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
