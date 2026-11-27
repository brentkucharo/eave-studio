import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Power,
  Radio,
  RefreshCw,
  Terminal,
  Wifi,
} from 'lucide-react';
import { generateLocalBridgeScript } from '../engine/bridgeGenerator';
import { isValidPrivateLanIp } from '../engine/goveeProtocol';
import { HARDWARE_KITS } from '../engine/presets';
import { generateStandaloneNodeScript } from '../engine/scriptExporter';
import type { DeviceConfig, DiscoveredDevice, EffectLayer } from '../types/lighting';

interface LanBridgePanelProps {
  device: DeviceConfig;
  onUpdateDevice: (patch: Partial<DeviceConfig>) => void;
  isStreaming: boolean;
  onToggleStream: () => void;
  onSendRazerMode: (enabled: boolean) => Promise<void>;
  onSendPower: (on: boolean) => Promise<void>;
  onTestDeviceStatus: () => Promise<void>;
  isTestingIp: boolean;
  ipStatusResult: { reachable: boolean; message: string } | null;
  onDiscoverDevices: () => Promise<DiscoveredDevice[]>;
  discoveredDevices: DiscoveredDevice[];
  isScanning: boolean;
  lastError: string | null;
  framesSent: number;
  layers: EffectLayer[];
  masterBrightness: number;
  activeSceneName: string;
  isCloudHosted: boolean;
  isInIframe: boolean;
  bridgeConnected: boolean;
  bridgeUrl: string;
  bridgeInterfaces: string[];
  bridgeError: string | null;
  isCheckingBridge: boolean;
  onCheckLocalBridge: () => Promise<boolean>;
}

const ZONE_PRESETS = [
  { value: 0, label: 'Native Kit LEDs' },
  { value: 3, label: '3 Segments (50 ft H805A)' },
  { value: 6, label: '6 Segments (100 ft H805B)' },
  { value: 9, label: '9 Segments (150 ft H805C)' },
  { value: 10, label: '10 Razer Zones' },
  { value: 15, label: '15 Razer Zones' },
  { value: 20, label: '20 Razer Zones' },
  { value: 36, label: '36 LEDs' },
  { value: 72, label: '72 LEDs' },
  { value: 108, label: '108 LEDs' },
];

export const LanBridgePanel: React.FC<LanBridgePanelProps> = ({
  device,
  onUpdateDevice,
  isStreaming,
  onToggleStream,
  onSendRazerMode,
  onSendPower,
  onTestDeviceStatus,
  isTestingIp,
  ipStatusResult,
  onDiscoverDevices,
  discoveredDevices,
  isScanning,
  lastError,
  framesSent,
  layers,
  masterBrightness,
  activeSceneName,
  isCloudHosted,
  isInIframe,
  bridgeConnected,
  bridgeUrl,
  bridgeInterfaces,
  bridgeError,
  isCheckingBridge,
  onCheckLocalBridge,
}) => {
  const [copiedBridge, setCopiedBridge] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const ipValid = isValidPrivateLanIp(device.ip);
  const needsBridge = isCloudHosted && !bridgeConnected;

  const handleKitSelect = (kitId: string) => {
    const kit = HARDWARE_KITS.find((k) => k.id === kitId);
    if (!kit) return;
    onUpdateDevice({
      kitId: kit.id,
      ledCount: kit.ledCount,
      razerOutputCount: kit.defaultRazerZones,
    });
  };

  const runDirectCommand = async (key: string, fn: () => Promise<void>) => {
    setActionBusy(key);
    try {
      await fn();
    } finally {
      setActionBusy(null);
    }
  };

  const downloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadBridge = () => {
    downloadFile('govee-lan-bridge.mjs', generateLocalBridgeScript());
  };

  const handleCopyBridge = async () => {
    const code = generateLocalBridgeScript();
    try {
      await navigator.clipboard.writeText(code);
      setCopiedBridge(true);
      setTimeout(() => setCopiedBridge(false), 2200);
    } catch {
      handleDownloadBridge();
    }
  };

  const handleCopyRunner = async () => {
    const code = generateStandaloneNodeScript(device, layers, masterBrightness, activeSceneName);
    try {
      await navigator.clipboard.writeText(code);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2200);
    } catch {
      downloadFile('govee-eave-runner.mjs', code);
    }
  };

  const handleDownloadRunner = () => {
    const code = generateStandaloneNodeScript(device, layers, masterBrightness, activeSceneName);
    downloadFile('govee-eave-runner.mjs', code);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Cloud vs Local LAN Bridge Status Banner */}
      <section className="border border-[#202634] bg-[#11151E] rounded-lg p-5">
        {bridgeConnected ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Local LAN Bridge Connected ({bridgeUrl.replace(/^https?:\/\//, '')})
                </h2>
                <p className="text-xs text-[#94A3B8] mt-0.5">
                  Scan, Test IP, Power, and live Razer UDP streaming are routing directly through your home computer
                  {bridgeInterfaces.length > 0 ? ` (${bridgeInterfaces.join(', ')})` : ''}.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isCheckingBridge}
              onClick={() => onCheckLocalBridge()}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#CBD5E1] border border-[#2B3447] cursor-pointer whitespace-nowrap"
            >
              Recheck Bridge
            </button>
          </div>
        ) : needsBridge ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
              <div className="lg:col-span-7 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">
                    {isInIframe
                      ? 'Open in a Full Browser Tab to Connect to Your Local Bridge'
                      : 'Run the Local LAN Bridge to Control Your Home Wi-Fi Lights'}
                  </h2>
                  {isInIframe ? (
                    <p className="text-xs text-[#94A3B8] leading-relaxed">
                      You are currently viewing Eave Studio inside an <strong className="text-[#E2E8F0]">embedded preview iframe</strong>. Chrome and Edge block embedded iframes from connecting to <span className="font-mono text-[#CBD5E1]">127.0.0.1:4004</span> even when <span className="font-mono text-[#CBD5E1]">node govee-lan-bridge.mjs</span> is running. Open this app in its own browser tab, then click <strong className="text-[#E2E8F0]">Allow</strong> if Chrome prompts for Local Network Access.
                    </p>
                  ) : (
                    <p className="text-xs text-[#94A3B8] leading-relaxed">
                      This web app is hosted on Cloud Run, which cannot reach private <span className="font-mono text-[#CBD5E1]">192.168.x.x</span> IP addresses directly. Run <span className="font-mono text-[#CBD5E1]">node govee-lan-bridge.mjs</span> on your home computer and click <strong className="text-[#E2E8F0]">Check Bridge</strong> (allow Local Network Access if Chrome prompts).
                    </p>
                  )}
                </div>
              </div>

              <div className="lg:col-span-5 space-y-3">
                <div className="bg-[#0A0C10] border border-[#1E2430] rounded-md px-3.5 py-2.5 font-mono text-xs text-amber-300">
                  node govee-lan-bridge.mjs
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {isInIframe && (
                    <a
                      href={typeof window !== 'undefined' ? window.location.href : '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open in Full Tab</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={handleDownloadBridge}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      isInIframe
                        ? 'bg-[#1B2130] hover:bg-[#232B3E] text-[#E2E8F0] border border-[#2B3447]'
                        : 'bg-amber-500 hover:bg-amber-400 text-[#0A0C10]'
                    }`}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Bridge (.mjs)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyBridge}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#E2E8F0] border border-[#2B3447] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {copiedBridge ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedBridge ? 'Copied' : 'Copy Code'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isCheckingBridge}
                    onClick={() => onCheckLocalBridge()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#1A202E] text-[#CBD5E1] border border-[#232936] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isCheckingBridge ? 'animate-spin text-amber-400' : ''}`} />
                    <span>{isCheckingBridge ? 'Checking…' : 'Check Bridge'}</span>
                  </button>
                </div>
              </div>
            </div>

            {bridgeError && (
              <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-md px-3.5 py-2.5 leading-relaxed">
                {bridgeError}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Wifi className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Local Server Direct UDP Mode (24/7 Background Stream)
                </h2>
                <p className="text-xs text-[#94A3B8] mt-0.5">
                  Razer LAN UDP packets stream continuously from the Node/Docker server on port 4003—animations keep running even after you close this browser tab.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onCheckLocalBridge()}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#CBD5E1] border border-[#2B3447] cursor-pointer whitespace-nowrap"
            >
              Check Local Bridge
            </button>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Device & LAN UDP Configuration (7 cols) */}
        <section className="lg:col-span-7 border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
          <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-[#1D222E]">
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                Govee Razer LAN Connection
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Streams Base64-encoded <span className="font-mono text-[#94A3B8]">0xB0</span> RGB frames over UDP port 4003.
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              {isStreaming ? `Live · ${framesSent} frames` : 'Standby'}
            </span>
          </div>

          <div className="p-5 space-y-6">
            {/* Device IP, Test IP & Scan */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-5">
                <label htmlFor="govee-ip" className="block text-xs font-medium text-[#94A3B8] mb-1.5">
                  Device Local IPv4 Address
                </label>
                <input
                  id="govee-ip"
                  type="text"
                  value={device.ip}
                  onChange={(e) => onUpdateDevice({ ip: e.target.value })}
                  placeholder="192.168.1.50"
                  className={`w-full bg-[#0A0C10] border rounded-md px-3 py-2 font-mono text-sm text-[#F8FAFC] focus:outline-none ${
                    ipValid
                      ? 'border-[#232936] focus:border-amber-500'
                      : 'border-rose-500/60 focus:border-rose-400'
                  }`}
                />
              </div>

              <div className="sm:col-span-3">
                <button
                  type="button"
                  disabled={!ipValid || isTestingIp}
                  onClick={() => onTestDeviceStatus()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2B3447] disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Activity className={`w-3.5 h-3.5 ${isTestingIp ? 'animate-pulse text-amber-400' : 'text-amber-400'}`} />
                  <span>{isTestingIp ? 'Testing…' : 'Test IP'}</span>
                </button>
              </div>

              <div className="sm:col-span-4">
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={() => onDiscoverDevices()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2B3447] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin text-amber-400' : ''}`} />
                  <span>{isScanning ? 'Scanning…' : 'Scan Local LAN'}</span>
                </button>
              </div>
            </div>

            {!ipValid && (
              <p className="text-xs text-rose-400">
                Enter a valid private LAN address (192.168.x.x, 10.x.x.x, or 172.16–31.x.x).
              </p>
            )}

            {ipStatusResult && (
              <div
                className={`text-xs rounded-md px-3 py-2 border ${
                  ipStatusResult.reachable
                    ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                    : 'text-amber-300 bg-amber-500/10 border-amber-500/25'
                }`}
              >
                {ipStatusResult.message}
              </div>
            )}

            {lastError && (
              <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-md px-3 py-2">
                {lastError}
              </p>
            )}

            {/* Discovered Devices List */}
            {discoveredDevices.length > 0 && (
              <div className="border border-[#1E2430] bg-[#0D1017] rounded-md divide-y divide-[#1A1F2B]">
                {discoveredDevices.map((d) => (
                  <div key={d.ip} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2.5">
                      <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="font-mono text-[#F1F5F9]">{d.ip}</span>
                      <span className="text-[#64748B]">·</span>
                      <span className="text-[#94A3B8]">{d.sku}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onUpdateDevice({ ip: d.ip })}
                      className="px-2.5 py-1 text-xs font-medium rounded bg-[#1D2434] hover:bg-[#263044] text-amber-300 cursor-pointer"
                    >
                      Use IP
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Hardware Kit Selection */}
            <div className="pt-2 border-t border-[#1D222E] space-y-3">
              <span className="block text-xs font-medium text-[#94A3B8]">
                Govee Permanent Outdoor Lights Elite Kit
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {HARDWARE_KITS.map((kit) => (
                  <button
                    key={kit.id}
                    type="button"
                    onClick={() => handleKitSelect(kit.id)}
                    className={`flex flex-col items-start p-3 rounded-md border text-left transition-colors cursor-pointer ${
                      device.kitId === kit.id
                        ? 'bg-[#1A2130] border-amber-500/60 text-[#F8FAFC]'
                        : 'bg-[#0D1017] border-[#1E2430] text-[#94A3B8] hover:border-[#2E374B]'
                    }`}
                  >
                    <span className="font-mono text-xs text-amber-400">{kit.model}</span>
                    <span className="text-xs font-medium text-[#E2E8F0] mt-0.5">
                      {kit.lengthFt} ft · {kit.ledCount} LEDs
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Protocol Streaming Parameters */}
            <div className="pt-2 border-t border-[#1D222E] grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label htmlFor="razer-zones" className="block text-xs font-medium text-[#94A3B8] mb-1.5">
                  Razer Packet Zone Mapping
                </label>
                <select
                  id="razer-zones"
                  value={
                    device.razerOutputCount === device.ledCount
                      ? 0
                      : device.razerOutputCount
                  }
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateDevice({
                      razerOutputCount: val === 0 ? device.ledCount : val,
                    });
                  }}
                  className="w-full bg-[#0A0C10] border border-[#232936] rounded-md px-3 py-2 text-xs text-[#E2E8F0] focus:border-amber-500 focus:outline-none cursor-pointer"
                >
                  {ZONE_PRESETS.map((z) => (
                    <option key={z.value} value={z.value}>
                      {z.value === 0 ? `Native (${device.ledCount} LEDs)` : z.label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-[#64748B] mt-1">
                  If only part of your roofline lights up in Razer mode, try 10, 15, 20, or your kit&apos;s segment count (3 / 6 / 9).
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="stream-fps" className="text-xs font-medium text-[#94A3B8]">
                    UDP Stream Rate
                  </label>
                  <span className="font-mono tabular-nums text-xs text-amber-300">
                    {device.fps} FPS
                  </span>
                </div>
                <input
                  id="stream-fps"
                  type="range"
                  min={5}
                  max={30}
                  step={1}
                  value={device.fps}
                  onChange={(e) => onUpdateDevice({ fps: Number(e.target.value) })}
                  className="studio-slider w-full"
                />
                <p className="text-[11px] text-[#64748B] mt-1">
                  15–20 FPS gives silky smooth twinkles without saturating Wi-Fi UDP buffers.
                </p>
              </div>
            </div>

            {/* Protocol Flags */}
            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="inline-flex items-center gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={device.gradientMode}
                  onChange={(e) => onUpdateDevice({ gradientMode: e.target.checked })}
                  className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
                />
                <span>Smooth Gradient Flag (<span className="font-mono text-[#94A3B8]">0x01</span>)</span>
              </label>

              <label className="inline-flex items-center gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={device.reverseOrder}
                  onChange={(e) => onUpdateDevice({ reverseOrder: e.target.checked })}
                  className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
                />
                <span>Reverse Roofline Direction</span>
              </label>
            </div>

            {/* Direct Hardware Controls */}
            <div className="pt-4 border-t border-[#1D222E] flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={!ipValid}
                onClick={onToggleStream}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap disabled:opacity-40 cursor-pointer ${
                  isStreaming
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-[#0A0C10]'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>{isStreaming ? 'Stop LAN Stream' : 'Start LAN Stream'}</span>
              </button>

              <button
                type="button"
                disabled={!ipValid || actionBusy !== null}
                onClick={() => runDirectCommand('razer-on', () => onSendRazerMode(true))}
                className="px-3 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#E2E8F0] border border-[#2B3447] disabled:opacity-40 cursor-pointer"
              >
                Enable Razer (0xB1)
              </button>

              <button
                type="button"
                disabled={!ipValid || actionBusy !== null}
                onClick={() => runDirectCommand('razer-off', () => onSendRazerMode(false))}
                className="px-3 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#CBD5E1] border border-[#2B3447] disabled:opacity-40 cursor-pointer"
              >
                Exit Razer
              </button>

              <button
                type="button"
                disabled={!ipValid || actionBusy !== null}
                onClick={() => runDirectCommand('pwr-on', () => onSendPower(true))}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#1A202E] text-[#CBD5E1] border border-[#232936] disabled:opacity-40 cursor-pointer"
              >
                <Power className="w-3.5 h-3.5 text-emerald-400" />
                <span>Power On</span>
              </button>

              <button
                type="button"
                disabled={!ipValid || actionBusy !== null}
                onClick={() => runDirectCommand('pwr-off', () => onSendPower(false))}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#1A202E] text-[#94A3B8] border border-[#232936] disabled:opacity-40 cursor-pointer"
              >
                <Power className="w-3.5 h-3.5 text-rose-400" />
                <span>Power Off</span>
              </button>
            </div>
          </div>
        </section>

        {/* Standalone Headless Runner Export & Troubleshooting (5 cols) */}
        <aside className="lg:col-span-5 flex flex-col gap-5">
          <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-4">
            <div className="flex items-start gap-3">
              <Terminal className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC]">
                  Headless Scene Runner (No Browser Needed)
                </h3>
                <p className="text-xs text-[#94A3B8] mt-1 leading-relaxed">
                  Once you dial in your twinkle ranges and layers, export a standalone zero-dependency Node.js script to run this exact scene 24/7 on a Mac, PC, or Raspberry Pi without keeping a browser tab open.
                </p>
              </div>
            </div>

            <div className="bg-[#0A0C10] border border-[#1E2430] rounded-md p-3 font-mono text-xs text-amber-300">
              node govee-eave-runner.mjs
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleDownloadRunner}
                className="flex-1 inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2B3447] transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Scene .mjs</span>
              </button>

              <button
                type="button"
                onClick={handleCopyRunner}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#1A202E] text-[#CBD5E1] border border-[#232936] transition-colors cursor-pointer"
              >
                {copiedScript ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedScript ? 'Copied' : 'Copy Code'}</span>
              </button>
            </div>
          </div>

          {/* Troubleshooting Checklist */}
          <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Govee LAN Troubleshooting</h3>
            <ol className="space-y-2 text-xs text-[#94A3B8] list-decimal list-inside leading-relaxed">
              <li>
                Run <span className="font-mono text-[#CBD5E1]">node govee-lan-bridge.mjs</span> on a computer connected to the <strong className="text-[#CBD5E1]">same Wi-Fi network / subnet</strong> as your Govee lights (disable VPNs if scan finds nothing).
              </li>
              <li>
                Click <strong className="text-[#CBD5E1]">Test IP</strong> to verify your light responds on UDP port <span className="font-mono text-[#CBD5E1]">4002</span> before enabling Razer mode.
              </li>
              <li>
                On Windows/macOS, allow Node.js through the local firewall when prompted so UDP port <span className="font-mono text-[#CBD5E1]">4002</span> replies aren&apos;t blocked.
              </li>
            </ol>
          </div>
        </aside>
      </div>
    </div>
  );
};
