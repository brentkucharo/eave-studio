import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  RefreshCw,
} from 'lucide-react';
import type { AppUpdateStatus } from '../types/lighting';

interface UpdatesPanelProps {
  updateStatus: AppUpdateStatus | null;
  serverBootId: string | null;
  isCloudHosted: boolean;
  onUpdateStatusChange: (status: AppUpdateStatus) => void;
}

function formatDateTime(value: string | number | null): string {
  if (!value) return 'Never';
  try {
    return new Date(value).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return String(value);
  }
}

function isSafeHttpsGitHubUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'github.com';
  } catch {
    return false;
  }
}

const PROGRESS_STEPS: Array<{ id: AppUpdateStatus['stage']; label: string }> = [
  { id: 'downloading', label: 'Download latest code' },
  { id: 'installing', label: 'Update packages (if needed)' },
  { id: 'building', label: 'Build web interface' },
  { id: 'restarting', label: 'Restart & reload app' },
];

export const UpdatesPanel: React.FC<UpdatesPanelProps> = ({
  updateStatus,
  serverBootId,
  isCloudHosted,
  onUpdateStatusChange,
}) => {
  const [checking, setChecking] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const preUpdateBootIdRef = useRef<string | null>(serverBootId);
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!reconnecting && serverBootId) {
      preUpdateBootIdRef.current = serverBootId;
    }
  }, [serverBootId, reconnecting]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const handleCheckNow = useCallback(async () => {
    setChecking(true);
    setLocalError(null);
    try {
      const res = await fetch('/api/updates/check', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not check for updates');
      }
      if (data.update) {
        onUpdateStatusChange(data.update);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Update check failed');
    } finally {
      setChecking(false);
    }
  }, [onUpdateStatusChange]);

  const startUpdateProgressPolling = useCallback(() => {
    stopPolling();
    pollTimerRef.current = window.setInterval(async () => {
      try {
        const res = await fetch('/api/updates/status', { cache: 'no-store' });
        if (!res.ok) {
          setReconnecting(true);
          return;
        }
        const data = await res.json();
        const incomingBootId = typeof data?.bootId === 'string' ? data.bootId : null;
        if (
          incomingBootId &&
          preUpdateBootIdRef.current &&
          incomingBootId !== preUpdateBootIdRef.current
        ) {
          stopPolling();
          window.location.reload();
          return;
        }
        if (data?.update) {
          onUpdateStatusChange(data.update);
          if (data.update.stage === 'restarting') {
            setReconnecting(true);
          } else if (data.update.stage === 'error' || data.update.stage === 'idle') {
            setReconnecting(false);
            stopPolling();
          }
        }
      } catch {
        // Server is restarting right now — keep polling until the new bootId responds
        setReconnecting(true);
      }
    }, 1200);
  }, [onUpdateStatusChange, stopPolling]);

  const handleApplyUpdate = useCallback(async () => {
    setLocalError(null);
    setReconnecting(false);
    try {
      const res = await fetch('/api/updates/apply', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not start update');
      }
      if (typeof data.bootId === 'string') {
        preUpdateBootIdRef.current = data.bootId;
      }
      if (data.update) {
        onUpdateStatusChange(data.update);
      }
      startUpdateProgressPolling();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to start update');
    }
  }, [onUpdateStatusChange, startUpdateProgressPolling]);

  const stage = updateStatus?.stage || 'idle';
  const isUpdating =
    reconnecting ||
    stage === 'downloading' ||
    stage === 'installing' ||
    stage === 'building' ||
    stage === 'restarting';

  const activeStepIndex = reconnecting
    ? 3
    : PROGRESS_STEPS.findIndex((s) => s.id === stage);

  const errorMessage = localError || updateStatus?.error || null;
  const safeCommitUrl =
    updateStatus?.commitUrl && isSafeHttpsGitHubUrl(updateStatus.commitUrl)
      ? updateStatus.commitUrl
      : null;

  return (
    <div className="flex flex-col gap-5 max-w-3xl">
      {/* Main Update Status Card */}
      <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <ArrowDownToLine className="w-5 h-5 text-amber-400 shrink-0" />
              <h2 className="font-display text-base font-semibold text-[#F8FAFC]">
                Software Updates
              </h2>
            </div>
            <p className="text-xs text-[#94A3B8] mt-1">
              Check GitHub for new commits and apply updates directly in Eave Studio without waiting for a full Docker image rebuild.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isCloudHosted || checking || isUpdating}
              onClick={() => void handleCheckNow()}
              className="min-h-[44px] px-3.5 inline-flex items-center gap-1.5 rounded-md bg-[#1A2030] hover:bg-[#232B40] text-xs font-medium text-[#E2E8F0] border border-[#2C3548] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              <span>{checking ? 'Checking…' : 'Check Now'}</span>
            </button>

            {updateStatus?.updateAvailable && !isCloudHosted && (
              <button
                type="button"
                disabled={isUpdating}
                onClick={() => void handleApplyUpdate()}
                className="min-h-[44px] px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <ArrowDownToLine className="w-4 h-4" />
                <span>{isUpdating ? 'Updating…' : 'Update & Reload'}</span>
              </button>
            )}
          </div>
        </div>

        {isCloudHosted && (
          <div className="mt-4 px-3.5 py-2.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
            In-app updates apply when running Eave Studio locally or inside Docker on your home server.
          </div>
        )}

        {!isCloudHosted && updateStatus && !updateStatus.configured && (
          <div className="mt-4 px-3.5 py-2.5 rounded-md bg-[#0D111A] border border-[#232B3D] text-xs text-[#CBD5E1] leading-relaxed">
            No GitHub repository is linked to this instance yet. Pull the latest GitHub Container Registry image once (it bakes the repo info automatically), or set{' '}
            <code className="font-mono text-amber-300">EAVE_UPDATE_REPO=owner/repo</code> in{' '}
            <code className="font-mono text-[#E2E8F0]">docker-compose.yml</code>.
          </div>
        )}

        {errorMessage && (
          <div className="mt-4 px-3.5 py-2.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
            {errorMessage}
          </div>
        )}

        {/* Live Update Progress */}
        {isUpdating && (
          <div className="mt-4 p-4 rounded-md bg-[#0B0E15] border border-amber-500/35 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-amber-300">
                {reconnecting
                  ? 'Waiting for updated server to come back online…'
                  : updateStatus?.stageMessage || 'Applying update…'}
              </span>
              <RefreshCw className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PROGRESS_STEPS.map((step, idx) => {
                const isDone = activeStepIndex > idx;
                const isCurrent = activeStepIndex === idx;
                return (
                  <div
                    key={step.id}
                    className={`px-3 py-2 rounded border text-xs flex items-center gap-2 ${
                      isCurrent
                        ? 'bg-amber-500/10 border-amber-500/40 text-amber-200 font-medium'
                        : isDone
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-[#10141E] border-[#1E2534] text-[#64748B]'
                    }`}
                  >
                    <span className="font-mono tabular-nums text-[11px]">{idx + 1}.</span>
                    <span>{step.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Update Available / Up-to-Date Summary */}
        {!isCloudHosted && updateStatus?.configured && !isUpdating && (
          <div className="mt-4 pt-4 border-t border-[#1D222E] grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-md bg-[#0B0E15] border border-[#1E2534]">
              <div className="text-[11px] text-[#64748B]">Installed Version</div>
              <div className="mt-1 flex items-center gap-2">
                <span className="font-mono tabular-nums text-sm font-semibold text-[#F8FAFC]">
                  {updateStatus.currentCommitShort || 'Unknown'}
                </span>
                <span className="text-[11px] text-[#94A3B8]">
                  {updateStatus.isLiveOverride ? '· Live in-app update' : '· Docker image build'}
                </span>
              </div>
              <div className="mt-1.5 text-[11px] text-[#64748B] flex items-center gap-1.5 truncate">
                <GitBranch className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {updateStatus.repo} ({updateStatus.branch})
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-md bg-[#0B0E15] border border-[#1E2534]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#64748B]">Latest on GitHub</span>
                <span className="text-[11px] text-[#64748B] font-mono tabular-nums">
                  Checked {formatDateTime(updateStatus.lastCheckedAt)}
                </span>
              </div>

              {updateStatus.latestCommitShort ? (
                <>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="font-mono tabular-nums text-sm font-semibold text-[#F8FAFC]">
                      {updateStatus.latestCommitShort}
                    </span>
                    {updateStatus.updateAvailable ? (
                      <span className="text-xs font-medium text-amber-300">Update available</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Up to date</span>
                      </span>
                    )}
                  </div>
                  {updateStatus.latestMessage && (
                    <p className="mt-1 text-xs text-[#CBD5E1] line-clamp-2">
                      {updateStatus.latestMessage}
                    </p>
                  )}
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                    <span>
                      {updateStatus.latestDate ? formatDateTime(updateStatus.latestDate) : ''}
                    </span>
                    {safeCommitUrl && (
                      <a
                        href={safeCommitUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300"
                      >
                        <span>View commit</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-1.5 text-xs text-[#94A3B8]">
                  Click Check Now to query GitHub for the latest commit.
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* How In-App Updates Work Note */}
      <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5">
        <h3 className="text-sm font-semibold text-[#F8FAFC]">How Updates Persist in Docker</h3>
        <p className="text-xs text-[#94A3B8] mt-1.5 leading-relaxed">
          In-app updates download the latest code into your mounted{' '}
          <code className="font-mono text-[#CBD5E1]">/app/data/live-app</code> folder and reload the Node server directly in seconds, preserving all scenes, schedules, and Matter pairings. Pushing to GitHub still builds fresh Docker images so new installs always start up-to-date, and pulling a newer Docker image later automatically supersedes older in-app overrides.
        </p>
      </div>
    </div>
  );
};
