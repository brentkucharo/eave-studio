import fs from 'node:fs';
import path from 'node:path';
import { Endpoint, Environment, ServerNode, VendorId } from '@matter/main';
import { BridgedDeviceBasicInformationServer } from '@matter/main/behaviors/bridged-device-basic-information';
import {
  ColorControlServer,
  miredsToHsv,
  xyToRgb,
} from '@matter/main/behaviors/color-control';
import { ExtendedColorLightDevice } from '@matter/main/devices/extended-color-light';
import { OnOffPlugInUnitDevice } from '@matter/main/devices/on-off-plug-in-unit';
import { AggregatorEndpoint } from '@matter/main/endpoints/aggregator';
import QRCode from 'qrcode';
import type {
  ActivityLogCategory,
  LightStrip,
  MatterBridgeStatus,
  MatterConfig,
  MatterExposedPreset,
  MatterFabricInfo,
  ScenePreset,
} from '../types/lighting.ts';

export interface MatterBridgeCallbacks {
  getStrips: () => LightStrip[];
  getPresets: () => ScenePreset[];
  getStripPowerState: (stripId: string) => boolean;
  onSetPower: (stripId: string, on: boolean) => Promise<void>;
  onSetBrightness: (stripId: string, brightnessPercent: number) => Promise<void>;
  onSetSolidColor: (stripId: string, hexColor: string) => Promise<void>;
  onTriggerPreset: (stripId: string, presetId: string, on: boolean) => Promise<void>;
  onLog: (category: ActivityLogCategory, action: string, details: string) => void;
}

const BridgeLightDevice = ExtendedColorLightDevice.with(
  BridgedDeviceBasicInformationServer,
  ColorControlServer.with('HueSaturation', 'ColorTemperature', 'Xy')
);

const BridgePresetSwitchDevice = OnOffPlugInUnitDevice.with(
  BridgedDeviceBasicInformationServer
);

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
  const rr = clampByte(r).toString(16).padStart(2, '0');
  const gg = clampByte(g).toString(16).padStart(2, '0');
  const bb = clampByte(b).toString(16).padStart(2, '0');
  return `#${rr}${gg}${bb}`.toUpperCase();
}

function hsvUnitToHex(hDeg: number, sat01: number, val01 = 1): string {
  const h = ((hDeg % 360) + 360) % 360;
  const s = Math.max(0, Math.min(1, sat01));
  const v = Math.max(0, Math.min(1, val01));
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c; g1 = x; b1 = 0;
  } else if (h < 120) {
    r1 = x; g1 = c; b1 = 0;
  } else if (h < 180) {
    r1 = 0; g1 = c; b1 = x;
  } else if (h < 240) {
    r1 = 0; g1 = x; b1 = c;
  } else if (h < 300) {
    r1 = x; g1 = 0; b1 = c;
  } else {
    r1 = c; g1 = 0; b1 = x;
  }
  return rgbToHex((r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255);
}

function matterHueSatToHex(currentHue: number, currentSaturation: number): string {
  const hDeg = (Math.max(0, Math.min(254, currentHue)) / 254) * 360;
  const sat01 = Math.max(0, Math.min(254, currentSaturation)) / 254;
  return hsvUnitToHex(hDeg, sat01, 1);
}

function matterXyToHex(currentX: number, currentY: number): string {
  const x = Math.max(0.0001, Math.min(0.9999, currentX / 65536));
  const y = Math.max(0.0001, Math.min(0.9999, currentY / 65536));
  const [rRaw, gRaw, bRaw] = xyToRgb(x, y);
  const r = Math.max(0, Number.isFinite(rRaw) ? rRaw : 0);
  const g = Math.max(0, Number.isFinite(gRaw) ? gRaw : 0);
  const b = Math.max(0, Number.isFinite(bRaw) ? bRaw : 0);
  const peak = Math.max(r, g, b, 0.0001);
  // Normalize to full chroma intensity; masterBrightness controls overall output level
  const scale = peak > 0 ? 255 / peak : 255;
  return rgbToHex(r * scale, g * scale, b * scale);
}

function matterMiredsToHex(mireds: number): string {
  const clamped = Math.max(153, Math.min(500, Math.round(mireds || 370)));
  const hsv = miredsToHsv(clamped);
  if (!hsv) return '#FFF3D6';
  const [hDeg, sat01] = hsv;
  return hsvUnitToHex(hDeg, sat01, 1);
}

function hexToMatterHueSat(hex: string): { currentHue: number; currentSaturation: number } {
  const clean = (hex || '').replace('#', '').trim();
  const num = parseInt(clean.length === 6 ? clean : 'FFF3D6', 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let hDeg = 0;
  if (d > 0) {
    if (max === r) {
      hDeg = 60 * (((g - b) / d) % 6);
    } else if (max === g) {
      hDeg = 60 * ((b - r) / d + 2);
    } else {
      hDeg = 60 * ((r - g) / d + 4);
    }
    if (hDeg < 0) hDeg += 360;
  }
  const s = max === 0 ? 0 : d / max;

  return {
    currentHue: Math.max(0, Math.min(254, Math.round((hDeg / 360) * 254))),
    currentSaturation: Math.max(0, Math.min(254, Math.round(s * 254))),
  };
}

function brightnessPercentToMatterLevel(percent: number): number {
  const clamped = Math.max(5, Math.min(100, Math.round(percent)));
  return Math.max(1, Math.min(254, Math.round((clamped / 100) * 254)));
}

function matterLevelToBrightnessPercent(level: number | null | undefined): number {
  if (typeof level !== 'number' || !Number.isFinite(level)) return 100;
  const pct = Math.round((Math.max(1, Math.min(254, level)) / 254) * 100);
  return Math.max(5, Math.min(100, pct));
}

function sanitizeMatterId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return cleaned || 'id';
}

function truncateMatterLabel(label: string, maxLen = 32): string {
  const trimmed = (label || 'Eave Light').trim();
  if (trimmed.length <= maxLen) return trimmed;
  return trimmed.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

function makeStripEndpointId(stripId: string): string {
  return `strip_${sanitizeMatterId(stripId)}`;
}

function makePresetEndpointId(stripId: string, presetId: string): string {
  return `preset_${sanitizeMatterId(stripId)}_${sanitizeMatterId(presetId)}`;
}

function buildPresetSwitchLabel(
  presetName: string,
  stripName: string,
  totalStripCount: number
): string {
  if (totalStripCount <= 1) {
    return truncateMatterLabel(presetName, 32);
  }
  const combined = `${presetName} (${stripName})`;
  if (combined.length <= 32) return combined;
  const shortStrip = stripName.slice(0, 10).trim();
  const maxPreset = Math.max(8, 32 - shortStrip.length - 3);
  return truncateMatterLabel(`${presetName.slice(0, maxPreset).trim()} (${shortStrip})`, 32);
}

function extractSolidHex(strip: LightStrip): string | null {
  if (strip.layers.length === 1 && strip.layers[0].type === 'solid') {
    return strip.layers[0].params.colorA || null;
  }
  const enabled = strip.layers.find((l) => l.enabled);
  return enabled?.params?.colorA || strip.layers[0]?.params?.colorA || null;
}

export class MatterBridgeController {
  private readonly storageDir: string;
  private readonly supported: boolean;
  private readonly callbacks: MatterBridgeCallbacks;

  private node: ServerNode | null = null;
  private aggregator: Endpoint<typeof AggregatorEndpoint> | null = null;
  private stripEndpoints = new Map<string, Endpoint<typeof BridgeLightDevice>>();
  private presetEndpoints = new Map<
    string,
    { endpoint: Endpoint<typeof BridgePresetSwitchDevice>; stripId: string; presetId: string }
  >();
  private suppressEndpointIds = new Set<string>();
  private colorTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private levelTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private config: MatterConfig = { enabled: false, port: 5540, exposedPresets: [] };
  private running = false;
  private lastError: string | null = null;
  private pairingWindowOpenUntil = 0;
  private opQueue: Promise<void> = Promise.resolve();

  constructor(dataDir: string, supported: boolean, callbacks: MatterBridgeCallbacks) {
    this.storageDir = path.resolve(dataDir, 'matter');
    this.supported = supported;
    this.callbacks = callbacks;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(fn, fn);
    this.opQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  public isRunning(): boolean {
    return this.running && this.node !== null;
  }

  public async applyConfig(nextConfig: MatterConfig): Promise<MatterBridgeStatus> {
    return this.enqueue(async () => {
      const prevPort = this.config.port;
      this.config = {
        enabled: Boolean(nextConfig.enabled),
        port: Math.max(1024, Math.min(65535, Math.round(Number(nextConfig.port) || 5540))),
        exposedPresets: Array.isArray(nextConfig.exposedPresets)
          ? nextConfig.exposedPresets.map((e) => ({ ...e }))
          : [],
      };

      if (!this.supported) {
        await this.stopInternal();
        this.lastError = null;
        return this.buildStatus();
      }

      if (!this.config.enabled) {
        await this.stopInternal();
        this.lastError = null;
        return this.buildStatus();
      }

      if (this.running && this.node && prevPort !== this.config.port) {
        await this.stopInternal();
      }

      if (!this.running || !this.node) {
        await this.startInternal();
      } else {
        await this.reconcileEndpointsInternal();
      }

      return this.buildStatus();
    });
  }

  public async reconcileTopology(config?: MatterConfig): Promise<void> {
    return this.enqueue(async () => {
      if (config) {
        this.config = {
          enabled: Boolean(config.enabled),
          port: Math.max(1024, Math.min(65535, Math.round(Number(config.port) || 5540))),
          exposedPresets: Array.isArray(config.exposedPresets)
            ? config.exposedPresets.map((e) => ({ ...e }))
            : [],
        };
      }
      if (!this.running || !this.node || !this.aggregator) return;
      await this.reconcileEndpointsInternal();
    });
  }

  public async syncStripState(
    stripId: string,
    state: {
      isPoweredOn: boolean;
      brightness: number;
      activePresetId: string | null;
      solidHex?: string | null;
    }
  ): Promise<void> {
    if (!this.running || !this.node) return;
    const epKey = makeStripEndpointId(stripId);
    const light = this.stripEndpoints.get(stripId);

    if (light) {
      this.suppressEndpointIds.add(epKey);
      try {
        const patch: Record<string, unknown> = {
          onOff: { onOff: Boolean(state.isPoweredOn) },
          levelControl: {
            currentLevel: brightnessPercentToMatterLevel(state.brightness),
          },
        };
        if (state.solidHex && /^#[0-9a-fA-F]{6}$/.test(state.solidHex)) {
          const hs = hexToMatterHueSat(state.solidHex);
          patch.colorControl = {
            currentHue: hs.currentHue,
            currentSaturation: hs.currentSaturation,
          };
        }
        await light.set(patch as never);
      } catch (err) {
        console.warn('[Matter Bridge] Failed to sync strip endpoint state:', err);
      } finally {
        setTimeout(() => {
          this.suppressEndpointIds.delete(epKey);
        }, 80);
      }
    }

    // Sync exposed preset switches targeting this strip
    for (const [presetEpId, entry] of this.presetEndpoints.entries()) {
      if (entry.stripId !== stripId) continue;
      const shouldBeOn = Boolean(state.isPoweredOn && state.activePresetId === entry.presetId);
      const currentVal = Boolean(entry.endpoint.state.onOff.onOff);
      if (currentVal === shouldBeOn) continue;

      this.suppressEndpointIds.add(presetEpId);
      try {
        await entry.endpoint.set({ onOff: { onOff: shouldBeOn } });
      } catch (err) {
        console.warn('[Matter Bridge] Failed to sync preset switch state:', err);
      } finally {
        setTimeout(() => {
          this.suppressEndpointIds.delete(presetEpId);
        }, 80);
      }
    }
  }

  public async openPairingWindow(durationSec = 300): Promise<MatterBridgeStatus> {
    return this.enqueue(async () => {
      if (!this.running || !this.node) {
        throw new Error('Matter bridge is not running. Enable it first.');
      }
      const timeout = Math.max(180, Math.min(900, Math.round(durationSec)));
      if (this.node.state.commissioning.commissioned) {
        await this.node.act(async (agent) => {
          await agent.administratorCommissioning.openBasicCommissioningWindow({
            commissioningTimeout: timeout,
          });
        });
      }
      this.pairingWindowOpenUntil = Date.now() + timeout * 1000;
      this.callbacks.onLog(
        'system',
        'Matter Pairing Window Opened',
        `Opened Matter commissioning window for ${Math.round(timeout / 60)} minutes`
      );
      return this.buildStatus();
    });
  }

  public async factoryReset(): Promise<MatterBridgeStatus> {
    return this.enqueue(async () => {
      await this.stopInternal();
      try {
        fs.rmSync(this.storageDir, { recursive: true, force: true });
      } catch (err) {
        console.warn('[Matter Bridge] Could not clear Matter storage dir:', err);
      }
      this.pairingWindowOpenUntil = 0;
      this.lastError = null;
      this.callbacks.onLog(
        'system',
        'Matter Pairing Reset',
        'Cleared paired Matter fabrics and generated a fresh pairing code'
      );
      if (this.supported && this.config.enabled) {
        await this.startInternal();
      }
      return this.buildStatus();
    });
  }

  public async getStatus(): Promise<MatterBridgeStatus> {
    return this.buildStatus();
  }

  public async stop(): Promise<void> {
    return this.enqueue(async () => {
      await this.stopInternal();
    });
  }

  private async startInternal(): Promise<void> {
    if (!this.supported) return;
    await this.stopInternal();

    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      Environment.default.vars.set('storage.path', this.storageDir);

      const node = await ServerNode.create({
        id: 'eave-studio-bridge',
        network: {
          port: this.config.port,
        },
        productDescription: {
          name: 'Eave Studio Bridge',
          deviceType: AggregatorEndpoint.deviceType,
        },
        basicInformation: {
          vendorName: 'Eave Studio',
          vendorId: VendorId(0xfff1),
          nodeLabel: 'Eave Studio',
          productName: 'Architectural Light Bridge',
          productLabel: 'Architectural Light Bridge',
          productId: 0x8001,
          serialNumber: 'SN-EAVE-BRIDGE-01',
          uniqueId: 'UID-EAVE-BRIDGE-01',
          hardwareVersion: 1,
          softwareVersion: 1,
        },
      });

      const aggregator = new Endpoint(AggregatorEndpoint, { id: 'aggregator' });
      await node.add(aggregator);

      this.node = node;
      this.aggregator = aggregator;

      await this.reconcileEndpointsInternal();

      node.events.commissioning.commissioned.on(() => {
        this.pairingWindowOpenUntil = 0;
        this.callbacks.onLog(
          'system',
          'Matter Bridge Paired',
          'Successfully commissioned Eave Studio Bridge to a Matter controller'
        );
      });

      node.events.commissioning.decommissioned.on(() => {
        this.callbacks.onLog(
          'system',
          'Matter Bridge Unpaired',
          'Matter controller removed Eave Studio Bridge fabric'
        );
      });

      await node.start();
      this.running = true;
      this.lastError = null;

      console.log(
        `[Matter Bridge] Running on UDP port ${this.config.port} (${this.stripEndpoints.size} light strips, ${this.presetEndpoints.size} preset switches)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.running = false;
      console.error('[Matter Bridge] Failed to start:', msg);
      this.callbacks.onLog('error', 'Matter Bridge Error', msg);
      await this.stopInternal();
    }
  }

  private async stopInternal(): Promise<void> {
    for (const timer of this.colorTimers.values()) clearTimeout(timer);
    this.colorTimers.clear();
    for (const timer of this.levelTimers.values()) clearTimeout(timer);
    this.levelTimers.clear();

    this.stripEndpoints.clear();
    this.presetEndpoints.clear();
    this.suppressEndpointIds.clear();
    this.aggregator = null;
    this.running = false;
    this.pairingWindowOpenUntil = 0;

    if (this.node) {
      const nodeToClose = this.node;
      this.node = null;
      try {
        await nodeToClose.close();
      } catch (err) {
        console.warn('[Matter Bridge] Error closing ServerNode:', err);
      }
    }
  }

  private async reconcileEndpointsInternal(): Promise<void> {
    if (!this.aggregator) return;

    const strips = this.callbacks.getStrips();
    const presets = this.callbacks.getPresets();
    const stripById = new Map(strips.map((s) => [s.id, s]));
    const presetById = new Map(presets.map((p) => [p.id, p]));

    // 1. Remove deleted strips
    for (const [stripId, ep] of Array.from(this.stripEndpoints.entries())) {
      if (!stripById.has(stripId)) {
        try {
          await ep.close();
        } catch (err) {
          console.warn(`[Matter Bridge] Failed removing strip endpoint ${stripId}:`, err);
        }
        this.stripEndpoints.delete(stripId);
      }
    }

    // 2. Add or rename configured strips
    for (const strip of strips) {
      const label = truncateMatterLabel(strip.name, 32);
      const existing = this.stripEndpoints.get(strip.id);
      if (existing) {
        if (existing.state.bridgedDeviceBasicInformation.nodeLabel !== label) {
          try {
            await existing.set({
              bridgedDeviceBasicInformation: {
                nodeLabel: label,
                productLabel: label,
              },
            });
          } catch {
            // ignore label update failure
          }
        }
        continue;
      }

      const epId = makeStripEndpointId(strip.id);
      const isOn = this.callbacks.getStripPowerState(strip.id);
      const initialHex = extractSolidHex(strip) || '#FFF3D6';
      const initialHs = hexToMatterHueSat(initialHex);

      const light = new Endpoint(BridgeLightDevice, {
        id: epId,
        bridgedDeviceBasicInformation: {
          nodeLabel: label,
          productName: 'Roofline Light Strip',
          productLabel: label,
          serialNumber: `SN-${sanitizeMatterId(strip.id).slice(0, 26)}`,
          uniqueId: `UID-${sanitizeMatterId(strip.id).slice(0, 25)}`,
          reachable: true,
        },
        onOff: {
          onOff: isOn,
        },
        levelControl: {
          currentLevel: brightnessPercentToMatterLevel(strip.masterBrightness),
          minLevel: 1,
          maxLevel: 254,
        },
        colorControl: {
          colorMode: 0,
          currentHue: initialHs.currentHue,
          currentSaturation: initialHs.currentSaturation,
          currentX: 24939,
          currentY: 24701,
          colorTemperatureMireds: 370,
          colorTempPhysicalMinMireds: 153,
          colorTempPhysicalMaxMireds: 500,
          coupleColorTempToLevelMinMireds: 153,
          startUpColorTemperatureMireds: 370,
          remainingTime: 0,
        },
      });

      await this.aggregator.add(light);
      this.attachStripListeners(strip.id, epId, light);
      this.stripEndpoints.set(strip.id, light);
    }

    // 3. Reconcile user-selected exposed preset switches
    const desiredPresets = new Map<
      string,
      { entry: MatterExposedPreset; strip: LightStrip; preset: ScenePreset }
    >();

    for (const entry of this.config.exposedPresets) {
      const strip = stripById.get(entry.stripId);
      const preset = presetById.get(entry.presetId);
      if (!strip || !preset) continue;
      const epId = makePresetEndpointId(strip.id, preset.id);
      if (!desiredPresets.has(epId)) {
        desiredPresets.set(epId, { entry, strip, preset });
      }
    }

    // Remove unselected or stale preset endpoints
    for (const [epId, info] of Array.from(this.presetEndpoints.entries())) {
      if (!desiredPresets.has(epId)) {
        try {
          await info.endpoint.close();
        } catch (err) {
          console.warn(`[Matter Bridge] Failed removing preset endpoint ${epId}:`, err);
        }
        this.presetEndpoints.delete(epId);
      }
    }

    // Add or update selected preset endpoints
    for (const [epId, { strip, preset }] of desiredPresets.entries()) {
      const label = buildPresetSwitchLabel(preset.name, strip.name, strips.length);
      const existing = this.presetEndpoints.get(epId);
      if (existing) {
        if (existing.endpoint.state.bridgedDeviceBasicInformation.nodeLabel !== label) {
          try {
            await existing.endpoint.set({
              bridgedDeviceBasicInformation: {
                nodeLabel: label,
                productLabel: label,
              },
            });
          } catch {
            // ignore
          }
        }
        continue;
      }

      const isActive =
        this.callbacks.getStripPowerState(strip.id) && strip.activePresetId === preset.id;

      const plug = new Endpoint(BridgePresetSwitchDevice, {
        id: epId,
        bridgedDeviceBasicInformation: {
          nodeLabel: label,
          productName: 'Scene Preset Switch',
          productLabel: label,
          serialNumber: `SN-P-${sanitizeMatterId(epId).slice(0, 24)}`,
          uniqueId: `UID-P-${sanitizeMatterId(epId).slice(0, 23)}`,
          reachable: true,
        },
        onOff: {
          onOff: isActive,
        },
      });

      await this.aggregator.add(plug);
      this.attachPresetListeners(strip.id, preset.id, epId, plug);
      this.presetEndpoints.set(epId, {
        endpoint: plug,
        stripId: strip.id,
        presetId: preset.id,
      });
    }
  }

  private attachStripListeners(
    stripId: string,
    epId: string,
    light: Endpoint<typeof BridgeLightDevice>
  ): void {
    light.events.onOff.onOff$Changed.on((value, _oldValue, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      this.callbacks.onSetPower(stripId, Boolean(value)).catch((err) => {
        console.error(`[Matter Bridge] Power handler error for ${stripId}:`, err);
      });
    });

    light.events.levelControl.currentLevel$Changed.on((value, _oldValue, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      if (typeof value !== 'number') return;

      const existingTimer = this.levelTimers.get(stripId);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        this.levelTimers.delete(stripId);
        const pct = matterLevelToBrightnessPercent(light.state.levelControl.currentLevel);
        this.callbacks.onSetBrightness(stripId, pct).catch((err) => {
          console.error(`[Matter Bridge] Brightness handler error for ${stripId}:`, err);
        });
      }, 45);
      this.levelTimers.set(stripId, timer);
    });

    const scheduleColorApply = (modeHint: 'hs' | 'xy' | 'ct') => {
      const existingTimer = this.colorTimers.get(stripId);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        this.colorTimers.delete(stripId);
        const cc = light.state.colorControl;
        let hex: string;
        // Matter ColorMode: 0 = CurrentHueAndCurrentSaturation, 1 = CurrentXAndCurrentY, 2 = ColorTemperatureMireds
        if (cc.colorMode === 2 || modeHint === 'ct') {
          hex = matterMiredsToHex(cc.colorTemperatureMireds);
        } else if (cc.colorMode === 1 || modeHint === 'xy') {
          hex = matterXyToHex(cc.currentX, cc.currentY);
        } else {
          hex = matterHueSatToHex(cc.currentHue, cc.currentSaturation);
        }
        this.callbacks.onSetSolidColor(stripId, hex).catch((err) => {
          console.error(`[Matter Bridge] Color handler error for ${stripId}:`, err);
        });
      }, 50);
      this.colorTimers.set(stripId, timer);
    };

    light.events.colorControl.currentHue$Changed.on((_v, _o, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      scheduleColorApply('hs');
    });

    light.events.colorControl.currentSaturation$Changed.on((_v, _o, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      scheduleColorApply('hs');
    });

    light.events.colorControl.currentX$Changed.on((_v, _o, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      scheduleColorApply('xy');
    });

    light.events.colorControl.currentY$Changed.on((_v, _o, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      scheduleColorApply('xy');
    });

    light.events.colorControl.colorTemperatureMireds$Changed.on((_v, _o, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      scheduleColorApply('ct');
    });
  }

  private attachPresetListeners(
    stripId: string,
    presetId: string,
    epId: string,
    plug: Endpoint<typeof BridgePresetSwitchDevice>
  ): void {
    plug.events.onOff.onOff$Changed.on((value, _oldValue, context) => {
      if (context?.offline || this.suppressEndpointIds.has(epId)) return;
      this.callbacks.onTriggerPreset(stripId, presetId, Boolean(value)).catch((err) => {
        console.error(`[Matter Bridge] Preset switch handler error for ${presetId}:`, err);
      });
    });
  }

  private async buildStatus(): Promise<MatterBridgeStatus> {
    if (!this.running || !this.node) {
      return {
        enabled: this.config.enabled,
        running: false,
        supported: this.supported,
        port: this.config.port,
        isCommissioned: false,
        fabricCount: 0,
        fabrics: [],
        qrPairingCode: null,
        manualPairingCode: null,
        qrDataUrl: null,
        pairingWindowOpen: false,
        exposedStripCount: this.callbacks.getStrips().length,
        exposedPresetCount: this.config.exposedPresets.length,
        error: this.lastError,
      };
    }

    const comm = this.node.state.commissioning;
    const isCommissioned = Boolean(comm.commissioned);
    const rawFabrics = Object.values(comm.fabrics || {});
    const fabrics: MatterFabricInfo[] = rawFabrics.map((f) => ({
      index: Number(f.fabricIndex || 0),
      label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : 'Matter Controller',
      vendorId: Number(f.rootVendorId || 0),
    }));

    const pairingWindowOpen = !isCommissioned || Date.now() < this.pairingWindowOpenUntil;
    const qrPairingCode = comm.pairingCodes?.qrPairingCode || null;
    const manualPairingCode = comm.pairingCodes?.manualPairingCode || null;

    let qrDataUrl: string | null = null;
    if (qrPairingCode) {
      try {
        qrDataUrl = await QRCode.toDataURL(qrPairingCode, {
          width: 260,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0A0C10',
            light: '#FFFFFF',
          },
        });
      } catch {
        qrDataUrl = null;
      }
    }

    return {
      enabled: this.config.enabled,
      running: true,
      supported: this.supported,
      port: this.config.port,
      isCommissioned,
      fabricCount: fabrics.length,
      fabrics,
      qrPairingCode,
      manualPairingCode,
      qrDataUrl,
      pairingWindowOpen,
      exposedStripCount: this.stripEndpoints.size,
      exposedPresetCount: this.presetEndpoints.size,
      error: this.lastError,
    };
  }
}
