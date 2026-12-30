import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Lightbulb,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Waypoints,
} from 'lucide-react';
import { EFFECT_DEFINITIONS } from '../engine/effectsEngine';
import type {
  LightStrip,
  MatterBridgeStatus,
  MatterConfig,
  MatterExposedPreset,
  ScenePreset,
} from '../types/lighting';

interface MatterSettingsPanelProps {
  strips: LightStrip[];
  selectedStripId: string;
  presets: ScenePreset[];
  matterConfig: MatterConfig;
  isCloudHosted: boolean;
  onUpdateMatterConfig: (
    patch: Partial<MatterConfig>
  ) => Promise<MatterBridgeStatus | null>;
}

function getPresetSwatches(preset: ScenePreset): string[] {
  const colors = preset.layers.flatMap((l) =>
    EFFECT_DEFINITIONS[l.type].colors.map((c) => l.params[c.key])
  );
  return Array.from(new Set(colors)).slice(0, 5);
}

function formatManualCode(code: string | null): string {
  if (!code) return '';
  const digits = code.replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  return code;
}

export const MatterSettingsPanel: React.FC<MatterSettingsPanelProps> = ({
  strips,
  selectedStripId,
  presets,
  matterConfig,
  isCloudHosted,
  onUpdateMatterConfig,
}) => {
  const [status, setStatus] = useState<MatterBridgeStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  const [targetStripId, setTargetStripId] = useState<string>(() =>
    strips.some((s) => s.id === selectedStripId) ? selectedStripId : strips[0]?.id || ''
  );
  const [presetSearch, setPresetSearch] = useState<string>('');
  const [portInput, setPortInput] = useState<string>(String(matterConfig.port || 5540));

  useEffect(() => {
    if (!strips.some((s) => s.id === targetStripId) && strips.length > 0) {
      setTargetStripId(strips[0].id);
    }
  }, [strips, targetStripId]);

  useEffect(() => {
    setPortInput(String(matterConfig.port || 5540));
  }, [matterConfig.port]);

  const fetchStatus = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await fetch('/api/matter/status');
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Failed to load Matter bridge status');
      }
      setStatus(data.status || null);
      setError(data.status?.error || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Matter bridge API');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(false);
  }, [fetchStatus]);

  // Softly refresh status while enabled so pairing completion shows up automatically
  useEffect(() => {
    if (!matterConfig.enabled || isCloudHosted) return;
    const timer = window.setInterval(() => {
      void fetchStatus(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [matterConfig.enabled, isCloudHosted, fetchStatus]);

  const handleToggleEnabled = async () => {
    setBusyAction('toggle');
    setError(null);
    try {
      const nextStatus = await onUpdateMatterConfig({ enabled: !matterConfig.enabled });
      if (nextStatus) {
        setStatus(nextStatus);
        setError(nextStatus.error || null);
      } else {
        await fetchStatus(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle Matter bridge');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyPort = async () => {
    const parsed = Math.round(Number(portInput));
    if (!Number.isFinite(parsed) || parsed < 1024 || parsed > 65535) {
      setError('Matter UDP port must be between 1024 and 65535.');
      return;
    }
    if (parsed === matterConfig.port) return;
    setBusyAction('port');
    setError(null);
    try {
      const nextStatus = await onUpdateMatterConfig({ port: parsed });
      if (nextStatus) {
        setStatus(nextStatus);
        setError(nextStatus.error || null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update Matter port');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePreset = async (presetId: string) => {
    if (!targetStripId) return;
    const exists = matterConfig.exposedPresets.some(
      (e) => e.stripId === targetStripId && e.presetId === presetId
    );
    const nextExposed: MatterExposedPreset[] = exists
      ? matterConfig.exposedPresets.filter(
          (e) => !(e.stripId === targetStripId && e.presetId === presetId)
        )
      : [...matterConfig.exposedPresets, { stripId: targetStripId, presetId }];

    setBusyAction(`preset:${presetId}`);
    setError(null);
    try {
      const nextStatus = await onUpdateMatterConfig({ exposedPresets: nextExposed });
      if (nextStatus) {
        setStatus(nextStatus);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update exposed presets');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearPresetsForStrip = async () => {
    if (!targetStripId) return;
    const nextExposed = matterConfig.exposedPresets.filter((e) => e.stripId !== targetStripId);
    setBusyAction('clear-presets');
    setError(null);
    try {
      const nextStatus = await onUpdateMatterConfig({ exposedPresets: nextExposed });
      if (nextStatus) setStatus(nextStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear exposed presets');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPairingWindow = async () => {
    setBusyAction('pairing-window');
    setError(null);
    try {
      const res = await fetch('/api/matter/pairing-window', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ durationSec: 300 }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not open pairing window');
      }
      setStatus(data.status || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open pairing window');
    } finally {
      setBusyAction(null);
    }
  };

  const handleFactoryReset = async () => {
    setBusyAction('reset');
    setError(null);
    setConfirmReset(false);
    try {
      const res = await fetch('/api/matter/reset', {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not reset Matter pairing');
      }
      setStatus(data.status || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset Matter pairing');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyManualCode = async () => {
    if (!status?.manualPairingCode) return;
    try {
      await navigator.clipboard.writeText(status.manualPairingCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const exposedSetForStrip = useMemo(() => {
    const set = new Set<string>();
    for (const entry of matterConfig.exposedPresets) {
      if (entry.stripId === targetStripId) {
        set.add(entry.presetId);
      }
    }
    return set;
  }, [matterConfig.exposedPresets, targetStripId]);

  const filteredPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    const list = q
      ? presets.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.category.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q)
        )
      : presets;
    // Keep exposed presets cleanly sorted near the top only when not searching? Keep stable order for predictability
    return list;
  }, [presets, presetSearch]);

  const targetStrip = strips.find((s) => s.id === targetStripId) || strips[0];
  const isRunning = Boolean(status?.running);
  const isCommissioned = Boolean(status?.isCommissioned);
  const totalExposedPresets = matterConfig.exposedPresets.length;

  return (
    <div className="flex flex-col gap-5">
      {/* Top Bridge Control Card */}
      <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <Waypoints className="w-5 h-5 text-amber-400 shrink-0" />
              <h2 className="font-display text-base font-semibold text-[#F8FAFC]">
                Matter Smart Home Bridge
              </h2>
            </div>
            <p className="text-xs text-[#94A3B8] mt-1 max-w-2xl">
              Connect Eave Studio locally to Google Home, Apple Home, or Home Assistant over Matter.
              Each light strip exposes On/Off, Brightness, and Solid Color, plus any presets you choose below.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="text-right">
              <div className="text-xs font-medium text-[#E2E8F0]">
                {isCloudHosted
                  ? 'Local Server Required'
                  : isRunning
                    ? isCommissioned
                      ? `Online · Paired (${status?.fabricCount || 1} ${status?.fabricCount === 1 ? 'hub' : 'hubs'})`
                      : 'Online · Ready to pair'
                    : matterConfig.enabled
                      ? 'Starting…'
                      : 'Bridge Off'}
              </div>
              <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
                {strips.length} {strips.length === 1 ? 'light' : 'lights'} · {totalExposedPresets}{' '}
                {totalExposedPresets === 1 ? 'preset' : 'presets'} · UDP {matterConfig.port}
              </div>
            </div>

            <button
              type="button"
              disabled={isCloudHosted || busyAction === 'toggle'}
              onClick={() => void handleToggleEnabled()}
              role="switch"
              aria-checked={matterConfig.enabled}
              aria-label="Enable Matter Bridge"
              className={`min-h-[44px] px-4 rounded-md text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                matterConfig.enabled
                  ? 'bg-amber-500 hover:bg-amber-400 text-[#0A0C10] border-amber-400'
                  : 'bg-[#1A2030] hover:bg-[#222A3D] text-[#F1F5F9] border-[#2C3548]'
              }`}
            >
              {busyAction === 'toggle'
                ? 'Updating…'
                : matterConfig.enabled
                  ? 'Disable Bridge'
                  : 'Enable Bridge'}
            </button>
          </div>
        </div>

        {isCloudHosted && (
          <div className="mt-4 px-3.5 py-2.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
            Matter requires local network mDNS discovery on your home LAN. Run Eave Studio locally or via Docker (<code className="font-mono">network_mode: host</code>) to pair with Google Home.
          </div>
        )}

        {error && (
          <div className="mt-4 px-3.5 py-2.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
            {error}
          </div>
        )}
      </div>

      {/* Main Two-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column (5 cols): Pairing QR / Code + Auto-Exposed Light Strips */}
        <div className="lg:col-span-5 flex flex-col gap-5">
          {/* Pairing Card */}
          <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1D222E]">
              <h3 className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-2">
                <QrCode className="w-4 h-4 text-amber-400" />
                <span>Google Home Pairing</span>
              </h3>
              <button
                type="button"
                onClick={() => void fetchStatus(false)}
                disabled={loading}
                className="p-1.5 rounded-md text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2231] transition-colors cursor-pointer"
                title="Refresh Matter status"
                aria-label="Refresh Matter status"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {!matterConfig.enabled ? (
              <div className="py-6 text-center">
                <p className="text-xs text-[#94A3B8]">
                  Enable the Matter Bridge above to generate a scannable Matter QR code and manual setup key for Google Home.
                </p>
              </div>
            ) : !isRunning ? (
              <div className="py-6 text-center text-xs text-[#94A3B8]">
                {loading ? 'Starting local Matter bridge…' : 'Matter bridge is currently stopped.'}
              </div>
            ) : (
              <div className="pt-4 flex flex-col gap-4">
                {(!isCommissioned || status?.pairingWindowOpen) && status?.qrDataUrl && (
                  <div className="flex flex-col items-center gap-3">
                    <div className="p-3 bg-white rounded-lg shadow-md">
                      <img
                        src={status.qrDataUrl}
                        alt="Matter Pairing QR Code"
                        className="w-48 h-48 block"
                      />
                    </div>

                    {status.manualPairingCode && (
                      <div className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md bg-[#0B0E15] border border-[#222938]">
                        <div className="min-w-0">
                          <div className="text-[11px] text-[#64748B]">Manual Pairing Code</div>
                          <div className="font-mono tabular-nums text-sm font-semibold text-[#F8FAFC] tracking-wider">
                            {formatManualCode(status.manualPairingCode)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyManualCode()}
                          className="min-h-[38px] px-3 inline-flex items-center gap-1.5 rounded-md bg-[#1A2030] hover:bg-[#232B40] text-xs font-medium text-[#E2E8F0] border border-[#2C3548] transition-colors cursor-pointer shrink-0"
                        >
                          {copiedCode ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5 text-[#94A3B8]" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {isCommissioned ? (
                  <div className="flex flex-col gap-3">
                    <div className="px-3.5 py-2.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
                      Paired with {status?.fabricCount || 1} Matter{' '}
                      {status?.fabricCount === 1 ? 'controller' : 'controllers'}.
                      {status?.fabrics && status.fabrics.length > 0 && (
                        <div className="mt-1.5 text-[11px] text-emerald-300/80 space-y-0.5">
                          {status.fabrics.map((f) => (
                            <div key={f.index}>
                              · {f.label} <span className="font-mono opacity-75">(Vendor 0x{f.vendorId.toString(16).toUpperCase()})</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={busyAction === 'pairing-window'}
                      onClick={() => void handleOpenPairingWindow()}
                      className="min-h-[44px] w-full px-3.5 rounded-md bg-[#1A2030] hover:bg-[#232B40] text-xs font-semibold text-[#F1F5F9] border border-[#2C3548] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {busyAction === 'pairing-window'
                        ? 'Opening Window…'
                        : 'Open Pairing Window (Add Another Hub)'}
                    </button>
                  </div>
                ) : (
                  <ol className="text-xs text-[#94A3B8] space-y-1.5 pl-4 list-decimal">
                    <li>
                      Open the <strong className="text-[#E2E8F0]">Google Home</strong> app on your phone.
                    </li>
                    <li>
                      Tap <strong className="text-[#E2E8F0]">Devices → + Add → Matter-enabled device</strong>.
                    </li>
                    <li>Scan the QR code above or enter the manual pairing code.</li>
                  </ol>
                )}

                {/* Port & Reset Footer */}
                <div className="pt-3 border-t border-[#1D222E] flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="matter-port" className="text-xs text-[#94A3B8]">
                      Matter UDP Port
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="matter-port"
                        type="number"
                        min={1024}
                        max={65535}
                        value={portInput}
                        onChange={(e) => setPortInput(e.target.value)}
                        className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md bg-[#0B0E15] border border-[#252D3D] text-[#F1F5F9] focus:outline-none focus:border-amber-500/60"
                      />
                      <button
                        type="button"
                        disabled={busyAction === 'port' || Number(portInput) === matterConfig.port}
                        onClick={() => void handleApplyPort()}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#1B2231] hover:bg-[#242D40] text-[#E2E8F0] border border-[#2B3447] disabled:opacity-40 cursor-pointer"
                      >
                        Apply
                      </button>
                    </div>
                  </div>

                  {!confirmReset ? (
                    <button
                      type="button"
                      onClick={() => setConfirmReset(true)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-md text-xs font-medium text-[#94A3B8] hover:text-rose-300 hover:bg-rose-500/10 border border-[#222938] hover:border-rose-500/30 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset Matter Pairing</span>
                    </button>
                  ) : (
                    <div className="p-3 rounded-md bg-rose-500/10 border border-rose-500/30 flex flex-col gap-2">
                      <p className="text-xs text-rose-200">
                        This unpairs all connected hubs and generates a new QR code. You will need to re-add Eave Studio in Google Home.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction === 'reset'}
                          onClick={() => void handleFactoryReset()}
                          className="flex-1 min-h-[38px] px-3 rounded-md bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                        >
                          {busyAction === 'reset' ? 'Resetting…' : 'Confirm Reset'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmReset(false)}
                          className="flex-1 min-h-[38px] px-3 rounded-md bg-[#1A2030] hover:bg-[#232B40] text-xs font-medium text-[#CBD5E1] border border-[#2C3548] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Auto-Exposed Light Strips */}
          <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1D222E]">
              <h3 className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-2">
                <Lightbulb className="w-4 h-4 text-amber-400" />
                <span>Exposed Light Strips</span>
              </h3>
              <span className="text-xs text-[#64748B] font-mono tabular-nums">
                {strips.length} {strips.length === 1 ? 'device' : 'devices'}
              </span>
            </div>

            <div className="divide-y divide-[#1A202D] mt-1">
              {strips.map((strip) => (
                <div key={strip.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#F1F5F9] truncate">{strip.name}</div>
                    <div className="text-[11px] text-[#64748B] mt-0.5">
                      On/Off · Brightness · Solid Color & White Temp
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-[#64748B] shrink-0">
                    {strip.device.ip || 'No IP'}
                  </span>
                </div>
              ))}
            </div>

            <p className="mt-3 pt-3 border-t border-[#1D222E] text-[11px] text-[#64748B] leading-relaxed">
              Requires a Matter-compatible Google Nest hub/speaker on the same LAN. In Docker, keep{' '}
              <code className="font-mono text-[#94A3B8]">network_mode: host</code> and a mounted{' '}
              <code className="font-mono text-[#94A3B8]">/app/data</code> volume so pairing persists across restarts.
            </p>
          </div>
        </div>

        {/* Right Column (7 cols): Selective Preset Exposure Picker */}
        <div className="lg:col-span-7 border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
          <div className="p-5 border-b border-[#1D222E] flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  <span>Exposed Preset Switches</span>
                </h3>
                <p className="text-xs text-[#94A3B8] mt-1">
                  Pick only the presets you want in Google Home. Each selected preset appears as a dedicated switch you can tap or trigger by voice.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-mono tabular-nums text-amber-300">
                  {exposedSetForStrip.size} selected
                </span>
                {exposedSetForStrip.size > 0 && (
                  <button
                    type="button"
                    disabled={busyAction === 'clear-presets'}
                    onClick={() => void handleClearPresetsForStrip()}
                    className="px-2.5 py-1 text-xs font-medium rounded-md text-[#94A3B8] hover:text-rose-300 hover:bg-rose-500/10 border border-[#232936] transition-colors cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Target strip selector (only shown when user has 2+ light strips) */}
            {strips.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs text-[#64748B]">Target strip:</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {strips.map((strip) => {
                    const countForStrip = matterConfig.exposedPresets.filter(
                      (e) => e.stripId === strip.id
                    ).length;
                    const active = strip.id === targetStripId;
                    return (
                      <button
                        key={strip.id}
                        type="button"
                        onClick={() => setTargetStripId(strip.id)}
                        className={`min-h-[36px] px-3 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          active
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                            : 'bg-[#0D1017] text-[#94A3B8] hover:text-[#E2E8F0] border-[#222938]'
                        }`}
                      >
                        {strip.name}
                        {countForStrip > 0 && (
                          <span className="ml-1.5 font-mono tabular-nums opacity-80">
                            ({countForStrip})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Search bar */}
            <div className="relative">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={presetSearch}
                onChange={(e) => setPresetSearch(e.target.value)}
                placeholder={`Filter presets for ${targetStrip?.name || 'light strip'}…`}
                className="w-full pl-9 pr-3 py-2 text-xs rounded-md bg-[#0B0E15] border border-[#222938] text-[#F1F5F9] placeholder:text-[#64748B] focus:outline-none focus:border-amber-500/50"
              />
            </div>
          </div>

          {/* Preset List */}
          <div className="divide-y divide-[#1A202D] max-h-[560px] overflow-y-auto">
            {filteredPresets.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-[#64748B]">
                No presets match "{presetSearch}".
              </div>
            ) : (
              filteredPresets.map((preset) => {
                const isExposed = exposedSetForStrip.has(preset.id);
                const isBusy = busyAction === `preset:${preset.id}`;
                const swatches = getPresetSwatches(preset);

                return (
                  <div
                    key={preset.id}
                    className={`px-5 py-3.5 flex items-center justify-between gap-4 transition-colors ${
                      isExposed ? 'bg-[#161C29]' : 'hover:bg-[#141925]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5">
                        <span className="text-sm font-medium text-[#F1F5F9] truncate">
                          {preset.name}
                        </span>
                        <span className="text-[11px] text-[#64748B] shrink-0">
                          {preset.category}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-1">
                        {swatches.length > 0 && (
                          <div className="flex items-center gap-1 shrink-0">
                            {swatches.map((hex) => (
                              <span
                                key={hex}
                                className="w-2.5 h-2.5 rounded-xs border border-white/15"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                        )}
                        <p className="text-xs text-[#94A3B8] truncate">{preset.description}</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTogglePreset(preset.id)}
                      role="switch"
                      aria-checked={isExposed}
                      aria-label={`Expose ${preset.name} to Matter`}
                      className={`min-h-[44px] min-w-[96px] px-3.5 inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer shrink-0 disabled:opacity-50 ${
                        isExposed
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/20'
                          : 'bg-[#1A2030] hover:bg-[#232B40] text-[#CBD5E1] border-[#2B3447]'
                      }`}
                    >
                      {isExposed ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Exposed</span>
                        </>
                      ) : (
                        <span>Expose</span>
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
