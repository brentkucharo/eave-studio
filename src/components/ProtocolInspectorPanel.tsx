import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  buildRazerEnablePacket,
  bytesToHex,
  wrapRazerCommand,
} from '../engine/goveeProtocol';
import type { DeviceConfig, PacketSnapshot } from '../types/lighting';

interface ProtocolInspectorPanelProps {
  device: DeviceConfig;
  latestPacket: PacketSnapshot | null;
  packetLog: PacketSnapshot[];
}

export const ProtocolInspectorPanel: React.FC<ProtocolInspectorPanelProps> = ({
  device,
  latestPacket,
  packetLog,
}) => {
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const enableBytes = buildRazerEnablePacket(true);
  const enableWrapped = wrapRazerCommand(enableBytes);
  const disableBytes = buildRazerEnablePacket(false);
  const disableWrapped = wrapRazerCommand(disableBytes);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Live Frame Packet Breakdown (7 cols) */}
      <section className="lg:col-span-7 border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-[#1D222E]">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">Live Razer Frame Inspector</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Real-time binary packet synthesis targeting {device.ip}:4003 ({device.razerOutputCount} zones).
            </p>
          </div>
          {latestPacket && (
            <span className="font-mono tabular-nums text-xs text-amber-300">
              {latestPacket.byteLength} bytes · XOR 0x{latestPacket.checksumHex}
            </span>
          )}
        </div>

        <div className="p-5 space-y-5">
          {/* Binary Byte Map */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            <div className="p-3 rounded-md bg-[#0D1017] border border-[#1E2430]">
              <div className="text-[#64748B] text-[11px]">Magic Header</div>
              <div className="font-mono text-[#F8FAFC] mt-1">0xBB</div>
            </div>
            <div className="p-3 rounded-md bg-[#0D1017] border border-[#1E2430]">
              <div className="text-[#64748B] text-[11px]">Payload Length</div>
              <div className="font-mono tabular-nums text-[#F8FAFC] mt-1">
                {2 + device.razerOutputCount * 3} B
              </div>
            </div>
            <div className="p-3 rounded-md bg-[#0D1017] border border-[#1E2430]">
              <div className="text-[#64748B] text-[11px]">Command</div>
              <div className="font-mono text-amber-400 mt-1">0xB0 (RGB)</div>
            </div>
            <div className="p-3 rounded-md bg-[#0D1017] border border-[#1E2430]">
              <div className="text-[#64748B] text-[11px]">Gradient / Count</div>
              <div className="font-mono tabular-nums text-[#F8FAFC] mt-1">
                0x{device.gradientMode ? '01' : '00'} / {device.razerOutputCount}
              </div>
            </div>
            <div className="p-3 rounded-md bg-[#0D1017] border border-[#1E2430]">
              <div className="text-[#64748B] text-[11px]">XOR Checksum</div>
              <div className="font-mono text-emerald-400 mt-1">
                0x{latestPacket?.checksumHex || '00'}
              </div>
            </div>
          </div>

          {/* Hex Preview */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-[#94A3B8]">Raw Binary Frame (Hex)</span>
              {latestPacket && (
                <button
                  type="button"
                  onClick={() => copyText('hex', latestPacket.hexPreview)}
                  className="inline-flex items-center gap-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                >
                  {copiedField === 'hex' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedField === 'hex' ? 'Copied' : 'Copy'}</span>
                </button>
              )}
            </div>
            <div className="p-3 rounded-md bg-[#0A0C10] border border-[#1E2430] font-mono text-xs text-[#CBD5E1] break-all leading-relaxed">
              {latestPacket ? latestPacket.hexPreview : 'Waiting for frame…'}
            </div>
          </div>

          {/* Base64 JSON Payload */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-[#94A3B8]">
                UDP JSON Datagram (<span className="font-mono">cmd: &quot;razer&quot;</span>)
              </span>
              {latestPacket && (
                <button
                  type="button"
                  onClick={() => copyText('json', latestPacket.jsonPayload)}
                  className="inline-flex items-center gap-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                >
                  {copiedField === 'json' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedField === 'json' ? 'Copied' : 'Copy JSON'}</span>
                </button>
              )}
            </div>
            <div className="p-3 rounded-md bg-[#0A0C10] border border-[#1E2430] font-mono text-xs text-amber-200/90 break-all max-h-36 overflow-y-auto leading-relaxed">
              {latestPacket ? latestPacket.jsonPayload : 'Waiting for frame…'}
            </div>
          </div>
        </div>
      </section>

      {/* Handshake Reference & Recent Transmission Log (5 cols) */}
      <aside className="lg:col-span-5 flex flex-col gap-6">
        <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-3.5">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Razer Handshake Packets (0xB1)</h3>

          <div className="space-y-2.5 text-xs">
            <div className="p-3 rounded-md bg-[#0A0C10] border border-[#1E2430]">
              <div className="flex items-center justify-between mb-1">
                <span className="font-medium text-emerald-400">Enable Razer Mode</span>
                <button
                  type="button"
                  onClick={() => copyText('enable', enableWrapped.json)}
                  className="text-[#64748B] hover:text-[#E2E8F0] cursor-pointer"
                >
                  {copiedField === 'enable' ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <div className="font-mono text-[#94A3B8]">{bytesToHex(enableBytes)}</div>
              <div className="font-mono text-[#E2E8F0] mt-1 break-all">{enableWrapped.json}</div>
            </div>

            <div className="p-3 rounded-md bg-[#0A0C10] border border-[#1E2430]">
              <div className="flex items-center justify-between mb-1">
                <span className="font-medium text-[#94A3B8]">Disable Razer Mode</span>
                <button
                  type="button"
                  onClick={() => copyText('disable', disableWrapped.json)}
                  className="text-[#64748B] hover:text-[#E2E8F0] cursor-pointer"
                >
                  {copiedField === 'disable' ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <div className="font-mono text-[#94A3B8]">{bytesToHex(disableBytes)}</div>
              <div className="font-mono text-[#E2E8F0] mt-1 break-all">{disableWrapped.json}</div>
            </div>
          </div>
        </div>

        <div className="border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1D222E] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Recent Command Log</h3>
            <span className="text-xs font-mono tabular-nums text-[#64748B]">
              {packetLog.length} entries
            </span>
          </div>
          {packetLog.length === 0 ? (
            <div className="p-5 text-xs text-[#64748B]">
              No outbound LAN commands sent yet. Use Settings → Manage Light Strips or click Stream to LAN to transmit packets.
            </div>
          ) : (
            <div className="divide-y divide-[#1A1F2B] max-h-56 overflow-y-auto font-mono text-[11px]">
              {packetLog.map((entry, idx) => (
                <div key={`${entry.timestamp}-${idx}`} className="px-4 py-2 flex items-center justify-between gap-2">
                  <span className="text-amber-300 uppercase">{entry.command}</span>
                  <span className="text-[#94A3B8] truncate">{entry.base64Pt}</span>
                  <span className="text-[#64748B] tabular-nums shrink-0">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
