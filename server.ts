import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { normalizeLayerColors, sanitizeHexColor } from './src/engine/colorHsv.ts';
import { createLayer, LightingEngine } from './src/engine/effectsEngine.ts';
import {
  buildBrightnessCommand,
  buildPowerCommand,
  buildRazerEnablePacket,
  buildRazerFramePacket,
  bytesToHex,
  GOVEE_DISCOVERY_LISTEN_PORT,
  GOVEE_DISCOVERY_MULTICAST,
  GOVEE_DISCOVERY_SEND_PORT,
  GOVEE_UDP_PORT,
  isValidPrivateLanIp,
  resampleLedArray,
  wrapRazerCommand,
} from './src/engine/goveeProtocol.ts';
import {
  BUILTIN_PRESET_IDS,
  BUILTIN_PRESETS,
  DEFAULT_COLOR_PALETTE,
  getBuiltinPresetById,
  mergePresetsWithBuiltins,
} from './src/engine/presets.ts';
import {
  calculateSolarBrightness,
  computeFadeInBrightness,
  getRuleFadeInMinutes,
  isStripAffectedBySolarBrightness,
  normalizeSolarBrightness,
  resolveRuleStartTimeForDate,
  type SolarBrightnessState,
} from './src/engine/solarCalc.ts';
import { MatterBridgeController } from './src/server/matterBridge.ts';
import { SelfUpdaterController } from './src/server/selfUpdater.ts';
import type {
  ActivityLogCategory,
  ActivityLogEntry,
  ActivityLogSource,
  ColorSwatch,
  DeviceConfig,
  DiscoveredDevice,
  EffectLayer,
  LightStrip,
  MatterConfig,
  MatterExposedPreset,
  PreviewMode,
  PreviewSkyMode,
  RGB,
  ScheduleConfig,
  ScheduleRule,
  ScenePreset,
  SolarBrightnessConfig,
  StripPreviewSettings,
  StripRuntimeStatus,
} from './src/types/lighting.ts';

function resolveModuleDir(): string {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return path.dirname(process.execPath);
  }
}

const __dirname = resolveModuleDir();

const isProd = process.env.NODE_ENV !== 'development';
const isCloudHosted = Boolean(process.env.K_SERVICE);
const PORT = isProd ? Number(process.env.PORT) || 3000 : 3000;
const app = express();

// Bounded JSON body limit (enough for multiple strips + schedule + custom presets sync)
app.use(express.json({ limit: '512kb' }));

// Persistent data directory (mounted as /app/data in Docker)
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STATE_FILE = path.resolve(DATA_DIR, 'eave-state.json');

const MAX_STRIPS = 16;
const DEFAULT_STRIP_ID = 'strip-main';

interface PersistedServerState {
  schedule: ScheduleConfig | null;
  matter: MatterConfig;
  strips: LightStrip[];
  selectedStripId: string;
  // Legacy single-strip mirrors (kept synced to selected strip for backward compatibility)
  device: DeviceConfig | null;
  layers: EffectLayer[];
  masterBrightness: number;
  activePresetId: string | null;
  customPresets: ScenePreset[];
  colorPalette: ColorSwatch[];
  activityLogs: ActivityLogEntry[];
  isStreaming: boolean;
  updatedAt: number;
}

const DEFAULT_MATTER_CONFIG: MatterConfig = {
  enabled: false,
  port: 5540,
  exposedPresets: [],
};

function sanitizeMatterConfig(raw: unknown, fallback: MatterConfig = DEFAULT_MATTER_CONFIG): MatterConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: Boolean(fallback.enabled),
      port: fallback.port || 5540,
      exposedPresets: Array.isArray(fallback.exposedPresets)
        ? fallback.exposedPresets.map((e) => ({ ...e }))
        : [],
    };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled;
  const rawPort = Number(obj.port);
  const port =
    Number.isFinite(rawPort) && rawPort >= 1024 && rawPort <= 65535
      ? Math.round(rawPort)
      : fallback.port || 5540;

  let exposedPresets: MatterExposedPreset[] = [];
  if (Array.isArray(obj.exposedPresets)) {
    const seen = new Set<string>();
    for (const item of obj.exposedPresets) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const presetId = typeof entry.presetId === 'string' ? entry.presetId.trim().slice(0, 64) : '';
      const stripId = typeof entry.stripId === 'string' ? entry.stripId.trim().slice(0, 64) : '';
      if (!presetId || !stripId) continue;
      const key = `${stripId}::${presetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      exposedPresets.push({ presetId, stripId });
      if (exposedPresets.length >= 64) break;
    }
  } else {
    exposedPresets = fallback.exposedPresets.map((e) => ({ ...e }));
  }

  return { enabled, port, exposedPresets };
}

const MAX_ACTIVITY_LOGS = 500;
const VALID_LOG_SOURCES = new Set<ActivityLogSource>([
  'user',
  'schedule',
  'combo',
  'system',
  'matter',
]);
const VALID_LOG_CATEGORIES = new Set<ActivityLogCategory>([
  'power',
  'stream',
  'scene',
  'preset',
  'schedule',
  'system',
  'error',
]);

function sanitizeActivityLogs(raw: unknown): ActivityLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const result: ActivityLogEntry[] = [];
  for (let i = 0; i < raw.length && result.length < MAX_ACTIVITY_LOGS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const source = VALID_LOG_SOURCES.has(obj.source as ActivityLogSource)
      ? (obj.source as ActivityLogSource)
      : 'system';
    const category = VALID_LOG_CATEGORIES.has(obj.category as ActivityLogCategory)
      ? (obj.category as ActivityLogCategory)
      : 'system';
    const action =
      typeof obj.action === 'string' && obj.action.trim()
        ? obj.action.trim().slice(0, 80)
        : 'Event';
    const details = typeof obj.details === 'string' ? obj.details.slice(0, 320) : '';
    const timestamp =
      typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
        ? obj.timestamp
        : Date.now();
    const id =
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim().slice(0, 64)
        : `log-${timestamp}-${i}`;
    result.push({ id, timestamp, source, category, action, details });
  }
  return result;
}

function sanitizeColorPalette(raw: unknown): ColorSwatch[] | null {
  if (!Array.isArray(raw)) return null;
  const result: ColorSwatch[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length && result.length < 48; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawHex = typeof obj.hex === 'string' ? obj.hex.trim() : '';
    if (!/^#[0-9a-fA-F]{6}$/.test(rawHex)) continue;
    const hex = sanitizeHexColor(rawHex);
    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : `sw-${i}-${hex.slice(1)}`;
    const id = seenIds.has(rawId) ? `${rawId}-${i}` : rawId;
    seenIds.add(id);
    const name =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 32)
        : hex;
    result.push({ id, name, hex });
  }
  return result;
}

const defaultPreset = BUILTIN_PRESETS[0];

const DEFAULT_DEVICE_CONFIG: DeviceConfig = {
  ip: '192.168.1.50',
  port: GOVEE_UDP_PORT,
  kitId: 'h805b-100',
  ledCount: 72,
  razerOutputCount: 72,
  gradientMode: true,
  fps: 20,
  reverseOrder: false,
};

const DEFAULT_PREVIEW_SETTINGS: StripPreviewSettings = {
  mode: 'house',
  beamThrow: 125,
  ambient: 'night',
  skyMode: 'auto',
  isCompact: false,
  isPinned: true,
};

const VALID_PREVIEW_MODES = new Set<PreviewMode>(['house', 'strip', 'ledstrip', 'grid']);
const VALID_PREVIEW_SKY_MODES = new Set<PreviewSkyMode>(['auto', 'day', 'dusk', 'night']);

function sanitizePreviewSettings(
  raw: unknown,
  fallback: StripPreviewSettings = DEFAULT_PREVIEW_SETTINGS
): StripPreviewSettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const obj = raw as Record<string, unknown>;
  const mode =
    typeof obj.mode === 'string' && VALID_PREVIEW_MODES.has(obj.mode as PreviewMode)
      ? (obj.mode as PreviewMode)
      : fallback.mode;
  const beamThrow =
    typeof obj.beamThrow === 'number' && Number.isFinite(obj.beamThrow)
      ? Math.max(60, Math.min(220, Math.round(obj.beamThrow)))
      : fallback.beamThrow;
  const ambient: 'night' | 'dusk' =
    obj.ambient === 'dusk' ? 'dusk' : obj.ambient === 'night' ? 'night' : fallback.ambient;
  const skyMode: PreviewSkyMode =
    typeof obj.skyMode === 'string' && VALID_PREVIEW_SKY_MODES.has(obj.skyMode as PreviewSkyMode)
      ? (obj.skyMode as PreviewSkyMode)
      : fallback.skyMode || 'auto';
  const isCompact = typeof obj.isCompact === 'boolean' ? obj.isCompact : fallback.isCompact;
  const isPinned = typeof obj.isPinned === 'boolean' ? obj.isPinned : fallback.isPinned;
  return { mode, beamThrow, ambient, skyMode, isCompact, isPinned };
}

function createDefaultStrip(overrides?: Partial<LightStrip>): LightStrip {
  return {
    id: overrides?.id || DEFAULT_STRIP_ID,
    name: overrides?.name || 'Main Roofline',
    device: { ...DEFAULT_DEVICE_CONFIG, ...(overrides?.device || {}), port: GOVEE_UDP_PORT },
    layers:
      Array.isArray(overrides?.layers) && overrides.layers.length > 0
        ? overrides.layers.map((l) => normalizeLayerColors(l))
        : defaultPreset.layers.map((l) => normalizeLayerColors(l)),
    masterBrightness:
      typeof overrides?.masterBrightness === 'number'
        ? Math.max(5, Math.min(100, Math.round(overrides.masterBrightness)))
        : defaultPreset.masterBrightness,
    activePresetId:
      typeof overrides?.activePresetId === 'string' || overrides?.activePresetId === null
        ? overrides.activePresetId
        : defaultPreset.id,
    comboStepIndex:
      typeof overrides?.comboStepIndex === 'number' && Number.isFinite(overrides.comboStepIndex)
        ? Math.max(0, Math.floor(overrides.comboStepIndex))
        : 0,
    isStreaming: Boolean(overrides?.isStreaming),
    previewSettings: sanitizePreviewSettings(overrides?.previewSettings),
  };
}

function sanitizeDeviceConfigStrict(rawDevice: unknown, fallback: DeviceConfig): DeviceConfig {
  if (!rawDevice || typeof rawDevice !== 'object') return { ...fallback, port: GOVEE_UDP_PORT };
  const d = rawDevice as Record<string, unknown>;
  return {
    ip: typeof d.ip === 'string' ? d.ip.trim().slice(0, 32) : fallback.ip,
    port: GOVEE_UDP_PORT,
    kitId: typeof d.kitId === 'string' && d.kitId.trim() ? d.kitId.trim().slice(0, 32) : fallback.kitId,
    ledCount: Math.max(1, Math.min(255, Math.round(Number(d.ledCount) || fallback.ledCount || 72))),
    razerOutputCount: Math.max(
      1,
      Math.min(255, Math.round(Number(d.razerOutputCount) || fallback.razerOutputCount || 72))
    ),
    gradientMode: typeof d.gradientMode === 'boolean' ? d.gradientMode : fallback.gradientMode,
    fps: Math.max(5, Math.min(30, Math.round(Number(d.fps) || fallback.fps || 20))),
    reverseOrder: typeof d.reverseOrder === 'boolean' ? d.reverseOrder : fallback.reverseOrder,
  };
}

function sanitizeLightStrip(raw: unknown, fallbackIndex: number): LightStrip | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim().slice(0, 64)
      : fallbackIndex === 0
        ? DEFAULT_STRIP_ID
        : `strip-${fallbackIndex + 1}`;
  const name =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 48)
      : fallbackIndex === 0
        ? 'Main Roofline'
        : `Light Strip ${fallbackIndex + 1}`;
  const device = sanitizeDeviceConfigStrict(obj.device, DEFAULT_DEVICE_CONFIG);
  const layers =
    Array.isArray(obj.layers) && obj.layers.length > 0
      ? (obj.layers as EffectLayer[]).slice(0, 16).map((l) => normalizeLayerColors(l))
      : defaultPreset.layers.map((l) => normalizeLayerColors(l));
  const masterBrightness =
    typeof obj.masterBrightness === 'number' && Number.isFinite(obj.masterBrightness)
      ? Math.max(5, Math.min(100, Math.round(obj.masterBrightness)))
      : defaultPreset.masterBrightness;
  const activePresetId =
    typeof obj.activePresetId === 'string'
      ? obj.activePresetId.slice(0, 64)
      : obj.activePresetId === null
        ? null
        : defaultPreset.id;
  const comboStepIndex =
    typeof obj.comboStepIndex === 'number' && Number.isFinite(obj.comboStepIndex)
      ? Math.max(0, Math.floor(obj.comboStepIndex))
      : 0;
  return {
    id,
    name,
    device,
    layers,
    masterBrightness,
    activePresetId,
    comboStepIndex,
    isStreaming: Boolean(obj.isStreaming),
    previewSettings: sanitizePreviewSettings(obj.previewSettings),
  };
}

const initialDefaultStrip = createDefaultStrip();

let serverState: PersistedServerState = {
  schedule: null,
  matter: { ...DEFAULT_MATTER_CONFIG, exposedPresets: [] },
  strips: [initialDefaultStrip],
  selectedStripId: initialDefaultStrip.id,
  device: initialDefaultStrip.device,
  layers: initialDefaultStrip.layers,
  masterBrightness: initialDefaultStrip.masterBrightness,
  activePresetId: initialDefaultStrip.activePresetId,
  customPresets: [],
  colorPalette: DEFAULT_COLOR_PALETTE.map((sw) => ({ ...sw })),
  activityLogs: [],
  isStreaming: false,
  updatedAt: 0,
};

function getSelectedStrip(): LightStrip {
  const match = serverState.strips.find((s) => s.id === serverState.selectedStripId);
  if (match) return match;
  if (serverState.strips.length === 0) {
    const fallback = createDefaultStrip();
    serverState.strips = [fallback];
    serverState.selectedStripId = fallback.id;
    return fallback;
  }
  serverState.selectedStripId = serverState.strips[0].id;
  return serverState.strips[0];
}

function getStripById(stripId?: string | null): LightStrip {
  if (stripId && typeof stripId === 'string') {
    const found = serverState.strips.find((s) => s.id === stripId);
    if (found) return found;
  }
  return getSelectedStrip();
}

function syncLegacyMirrors(): void {
  const selected = getSelectedStrip();
  serverState.device = selected.device;
  serverState.layers = selected.layers;
  serverState.masterBrightness = selected.masterBrightness;
  serverState.activePresetId = selected.activePresetId;
  serverState.isStreaming = serverState.strips.some((s) => Boolean(s.isStreaming));
}

function loadPersistedState(): void {
  try {
    if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const loadedPalette = sanitizeColorPalette(parsed.colorPalette);

      // Migrate legacy single-strip state if `strips` array is not present
      let loadedStrips: LightStrip[] = [];
      if (Array.isArray(parsed.strips) && parsed.strips.length > 0) {
        const seenIds = new Set<string>();
        for (let i = 0; i < parsed.strips.length && loadedStrips.length < MAX_STRIPS; i++) {
          const sanitized = sanitizeLightStrip(parsed.strips[i], i);
          if (sanitized && !seenIds.has(sanitized.id)) {
            seenIds.add(sanitized.id);
            loadedStrips.push(sanitized);
          }
        }
      }

      if (loadedStrips.length === 0) {
        loadedStrips = [
          createDefaultStrip({
            id: DEFAULT_STRIP_ID,
            name: 'Main Roofline',
            device: sanitizeDeviceConfigStrict(parsed.device, DEFAULT_DEVICE_CONFIG),
            layers:
              Array.isArray(parsed.layers) && parsed.layers.length > 0
                ? parsed.layers.map((l: EffectLayer) => normalizeLayerColors(l))
                : defaultPreset.layers,
            masterBrightness:
              typeof parsed.masterBrightness === 'number'
                ? parsed.masterBrightness
                : defaultPreset.masterBrightness,
            activePresetId:
              typeof parsed.activePresetId === 'string' || parsed.activePresetId === null
                ? parsed.activePresetId
                : defaultPreset.id,
            isStreaming: Boolean(parsed.isStreaming),
          }),
        ];
      }

      const selectedStripId =
        typeof parsed.selectedStripId === 'string' &&
        loadedStrips.some((s) => s.id === parsed.selectedStripId)
          ? parsed.selectedStripId
          : loadedStrips[0].id;

      serverState = {
        schedule: parsed.schedule ?? null,
        matter: sanitizeMatterConfig(parsed.matter, DEFAULT_MATTER_CONFIG),
        strips: loadedStrips,
        selectedStripId,
        device: loadedStrips[0].device,
        layers: loadedStrips[0].layers,
        masterBrightness: loadedStrips[0].masterBrightness,
        activePresetId: loadedStrips[0].activePresetId,
        customPresets: Array.isArray(parsed.customPresets)
          ? parsed.customPresets.map((p: ScenePreset) => ({
              ...p,
              layers: Array.isArray(p.layers)
                ? p.layers.map((l: EffectLayer) => normalizeLayerColors(l))
                : [],
            }))
          : [],
        colorPalette: loadedPalette ?? serverState.colorPalette,
        activityLogs: sanitizeActivityLogs(parsed.activityLogs),
        isStreaming: loadedStrips.some((s) => Boolean(s.isStreaming)),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
      syncLegacyMirrors();
      console.log(
        `[Eave Studio] Loaded persisted state from ${STATE_FILE} (${loadedStrips.length} light ${loadedStrips.length === 1 ? 'strip' : 'strips'})`
      );
    }
  } catch (err) {
    console.warn('[Eave Studio] Could not load persisted state:', err instanceof Error ? err.message : err);
  }
}

function savePersistedState(): void {
  try {
    syncLegacyMirrors();
    if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(serverState, null, 2), 'utf8');
  } catch (err) {
    console.warn('[Eave Studio] Could not persist state:', err instanceof Error ? err.message : err);
  }
}

let lastUdpErrorLogAt = 0;

function recordActivityLog(
  source: ActivityLogSource,
  category: ActivityLogCategory,
  action: string,
  details: string,
  options?: { coalesceMs?: number; persist?: boolean }
): ActivityLogEntry {
  const now = Date.now();
  const coalesceMs = options?.coalesceMs ?? 0;
  const latest = serverState.activityLogs[0];

  if (
    coalesceMs > 0 &&
    latest &&
    latest.source === source &&
    latest.category === category &&
    latest.action === action &&
    now - latest.timestamp <= coalesceMs
  ) {
    latest.timestamp = now;
    latest.details = details.slice(0, 320);
    if (options?.persist !== false) {
      savePersistedState();
    }
    return latest;
  }

  const entry: ActivityLogEntry = {
    id: `log-${now}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now,
    source,
    category,
    action: action.slice(0, 80),
    details: details.slice(0, 320),
  };

  serverState.activityLogs = [entry, ...serverState.activityLogs].slice(0, MAX_ACTIVITY_LOGS);
  if (options?.persist !== false) {
    savePersistedState();
  }
  return entry;
}

loadPersistedState();

// Shared UDPv4 socket for low-overhead frame streaming
const udpClient = dgram.createSocket('udp4');
udpClient.on('error', (err) => {
  console.error('[Govee UDP] Socket error:', err.message);
  const now = Date.now();
  if (now - lastUdpErrorLogAt > 15000) {
    lastUdpErrorLogAt = now;
    recordActivityLog('system', 'error', 'UDP Socket Error', err.message);
  }
});

function sendUdpPayload(ip: string, payloadJson: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const buffer = Buffer.from(payloadJson, 'utf8');
    udpClient.send(buffer, GOVEE_UDP_PORT, ip, (err) => {
      if (err) {
        reject(err);
      } else {
        resolve(buffer.length);
      }
    });
  });
}

function validateTargetIp(ip: unknown): string | null {
  if (typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (!isValidPrivateLanIp(trimmed)) return null;
  return trimmed;
}

// ============================================================================
// Continuous Server-Side Multi-Strip Lighting Stream & Scheduler (24/7 Docker/Local)
// ============================================================================
interface ActiveFadeIn {
  startMs: number;
  endMs: number;
  targetBrightness: number;
  ruleName: string;
}

interface StripRuntime {
  engine: LightingEngine;
  timer: ReturnType<typeof setInterval> | null;
  fps: number;
  framesSent: number;
  isPoweredOn: boolean | null;
  lastPowerCommandAt: number;
  lastHardwareBrightness: number | null;
  lastHardwareBrightnessSentAt: number;
  streamOpSeq: number;
  activeRuleName: string | null;
  comboPresetId: string | null;
  comboStepIndex: number;
  comboLastSwitchAt: number;
  fadeIn: ActiveFadeIn | null;
  hardwareFadeTimer: ReturnType<typeof setInterval> | null;
}

const stripRuntimes = new Map<string, StripRuntime>();
let lastScheduleEvent: { ruleName: string; action: string; triggeredAt: number } | null = null;
const triggeredMinuteKeys = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getOrCreateRuntime(stripId: string): StripRuntime {
  let rt = stripRuntimes.get(stripId);
  if (!rt) {
    rt = {
      engine: new LightingEngine(),
      timer: null,
      fps: 20,
      framesSent: 0,
      isPoweredOn: null,
      lastPowerCommandAt: 0,
      lastHardwareBrightness: null,
      lastHardwareBrightnessSentAt: 0,
      streamOpSeq: 0,
      activeRuleName: null,
      comboPresetId: null,
      comboStepIndex: 0,
      comboLastSwitchAt: 0,
      fadeIn: null,
      hardwareFadeTimer: null,
    };
    stripRuntimes.set(stripId, rt);
  }
  return rt;
}

// Split effective brightness (0..100) into Govee hardware brightness (1..100)
// and Razer RGB frame brightness (0..100) so we update the device's stored
// brightness without double-dimming and preserve full 8-bit RGB resolution.
function getHardwareAndFrameBrightness(effectiveBrightness: number): {
  hwLevel: number;
  frameBrightness: number;
} {
  const clamped = Math.max(0, Math.min(100, effectiveBrightness));
  if (clamped < 1) {
    return {
      hwLevel: 1,
      frameBrightness: Math.max(0, Math.min(100, clamped * 100)),
    };
  }
  return {
    hwLevel: Math.max(1, Math.min(100, Math.round(clamped))),
    frameBrightness: 100,
  };
}

async function syncStripHardwareBrightness(
  strip: LightStrip,
  rt: StripRuntime,
  level: number,
  options?: { force?: boolean; minIntervalMs?: number }
): Promise<boolean> {
  if (isCloudHosted || !isValidPrivateLanIp(strip.device.ip)) return false;
  const clamped = Math.max(1, Math.min(100, Math.round(level)));
  const now = Date.now();
  const minIntervalMs = options?.minIntervalMs ?? 150;
  if (!options?.force) {
    if (rt.lastHardwareBrightness === clamped) return false;
    if (now - rt.lastHardwareBrightnessSentAt < minIntervalMs) return false;
  }
  rt.lastHardwareBrightness = clamped;
  rt.lastHardwareBrightnessSentAt = now;
  try {
    await sendUdpPayload(strip.device.ip, buildBrightnessCommand(clamped));
    return true;
  } catch {
    return false;
  }
}

function isAnyStripStreaming(): boolean {
  for (const rt of stripRuntimes.values()) {
    if (rt.timer !== null) return true;
  }
  return false;
}

function getTotalFramesSent(): number {
  let total = 0;
  for (const rt of stripRuntimes.values()) {
    total += rt.framesSent;
  }
  return total;
}

function isComboPreset(preset: ScenePreset | null | undefined): boolean {
  return Boolean(
    preset && Array.isArray(preset.comboPresetIds) && preset.comboPresetIds.length >= 2
  );
}

function getAllServerPresets(): ScenePreset[] {
  return mergePresetsWithBuiltins(BUILTIN_PRESETS, serverState.customPresets);
}

function resolvePresetName(presetId: string | null | undefined): string {
  if (!presetId) return 'Custom Scene';
  const match = getAllServerPresets().find((p) => p.id === presetId);
  return match ? match.name : presetId;
}

function resolveServerComboPresets(combo: ScenePreset): ScenePreset[] {
  if (!isComboPreset(combo) || !combo.comboPresetIds) return [];
  const all = getAllServerPresets();
  const byId = new Map(all.map((p) => [p.id, p]));
  const resolved: ScenePreset[] = [];
  for (const id of combo.comboPresetIds) {
    const match = byId.get(id);
    if (match && !isComboPreset(match) && Array.isArray(match.layers) && match.layers.length > 0) {
      resolved.push(match);
    }
  }
  return resolved;
}

function buildStripStatuses(): Record<string, StripRuntimeStatus> {
  const statuses: Record<string, StripRuntimeStatus> = {};
  for (const strip of serverState.strips) {
    const rt = stripRuntimes.get(strip.id);
    statuses[strip.id] = {
      id: strip.id,
      name: strip.name,
      ip: strip.device.ip,
      isStreaming: Boolean(rt?.timer),
      isPoweredOn: rt?.timer ? true : (rt?.isPoweredOn ?? null),
      framesSent: rt?.framesSent ?? 0,
      comboStepIndex: rt?.comboStepIndex ?? strip.comboStepIndex ?? 0,
      activePresetId: strip.activePresetId,
      activePresetName: resolvePresetName(strip.activePresetId),
      activeRuleName: rt?.activeRuleName ?? null,
    };
  }
  return statuses;
}

function syncStripComboStep(strip: LightStrip, rt: StripRuntime, now: number, forceInit = false): void {
  const activeId = strip.activePresetId;
  if (!activeId) {
    rt.comboPresetId = null;
    return;
  }

  const activePreset = getAllServerPresets().find((p) => p.id === activeId);
  if (!activePreset || !isComboPreset(activePreset)) {
    rt.comboPresetId = null;
    return;
  }

  const resolved = resolveServerComboPresets(activePreset);
  if (resolved.length < 2) {
    rt.comboPresetId = null;
    return;
  }

  const intervalMs = Math.max(5, Math.min(86400, Number(activePreset.comboIntervalSec) || 60)) * 1000;

  const switchedCombo = rt.comboPresetId !== activePreset.id;
  if (forceInit || switchedCombo) {
    rt.comboPresetId = activePreset.id;
    rt.comboStepIndex = switchedCombo ? 0 : rt.comboStepIndex % resolved.length;
    strip.comboStepIndex = rt.comboStepIndex;
    const target = resolved[rt.comboStepIndex];
    strip.layers = target.layers;
    strip.masterBrightness = target.masterBrightness;
    rt.comboLastSwitchAt = now;
    rt.engine.reset();
    return;
  }

  if (now - rt.comboLastSwitchAt >= intervalMs) {
    let nextIdx: number;
    if (activePreset.comboShuffle && resolved.length > 1) {
      nextIdx = Math.floor(Math.random() * (resolved.length - 1));
      if (nextIdx >= rt.comboStepIndex) nextIdx += 1;
    } else {
      nextIdx = (rt.comboStepIndex + 1) % resolved.length;
    }
    rt.comboStepIndex = nextIdx;
    strip.comboStepIndex = nextIdx;
    rt.comboLastSwitchAt = now;
    const target = resolved[nextIdx];
    strip.layers = target.layers;
    strip.masterBrightness = target.masterBrightness;
    rt.engine.reset();
    console.log(
      `[Combo Rotation][${strip.name}] "${activePreset.name}" -> "${target.name}" (${nextIdx + 1}/${resolved.length})`
    );
    recordActivityLog(
      'combo',
      'scene',
      'Combo Rotated',
      `[${strip.name}] Combo "${activePreset.name}" switched to "${target.name}" (step ${nextIdx + 1}/${resolved.length}, every ${Math.round(intervalMs / 1000)}s)`
    );
  }
}

function stopStripStream(stripId: string, sendDisablePacket = false, persistStop = true): void {
  const rt = stripRuntimes.get(stripId);
  if (rt) {
    rt.streamOpSeq++;
    if (rt.timer) {
      clearInterval(rt.timer);
      rt.timer = null;
    }
    if (rt.hardwareFadeTimer) {
      clearInterval(rt.hardwareFadeTimer);
      rt.hardwareFadeTimer = null;
    }
    rt.fadeIn = null;
    rt.activeRuleName = null;
    rt.comboPresetId = null;
  }

  const strip = serverState.strips.find((s) => s.id === stripId);
  if (strip) {
    if (persistStop && strip.isStreaming) {
      strip.isStreaming = false;
      serverState.updatedAt = Date.now();
      savePersistedState();
    }
    if (sendDisablePacket && isValidPrivateLanIp(strip.device.ip)) {
      const pkt = buildRazerEnablePacket(false);
      const { json } = wrapRazerCommand(pkt);
      sendUdpPayload(strip.device.ip, json).catch(() => {});
    }
  }
}

function stopAllStripStreams(sendDisablePacket = false, persistStop = true): void {
  for (const strip of serverState.strips) {
    stopStripStream(strip.id, sendDisablePacket, false);
    if (persistStop) {
      strip.isStreaming = false;
    }
  }
  for (const [id, rt] of stripRuntimes.entries()) {
    if (rt.timer) {
      clearInterval(rt.timer);
      rt.timer = null;
    }
    if (rt.hardwareFadeTimer) {
      clearInterval(rt.hardwareFadeTimer);
      rt.hardwareFadeTimer = null;
    }
    rt.fadeIn = null;
    if (!serverState.strips.some((s) => s.id === id)) {
      stripRuntimes.delete(id);
    }
  }
  if (persistStop) {
    serverState.updatedAt = Date.now();
    savePersistedState();
  }
}

let cachedSolarBrightness: { computedAt: number; state: SolarBrightnessState } | null = null;
let lastLoggedSolarPhase: string | null = null;

function invalidateSolarBrightnessCache(): void {
  cachedSolarBrightness = null;
}

function getEffectiveStripBrightness(
  strip: LightStrip,
  rt: StripRuntime,
  nowMs: number,
  logTransitions = false
): number {
  if (rt.fadeIn) {
    if (nowMs >= rt.fadeIn.endMs) {
      const target = rt.fadeIn.targetBrightness;
      const ruleName = rt.fadeIn.ruleName;
      rt.fadeIn = null;
      strip.masterBrightness = target;
      savePersistedState();
      if (logTransitions) {
        recordActivityLog(
          'schedule',
          'scene',
          'Fade-In Completed',
          `[${strip.name}] "${ruleName}" reached ${target}% brightness`
        );
      }
      return target;
    }
    return computeFadeInBrightness(
      nowMs,
      rt.fadeIn.startMs,
      rt.fadeIn.endMs,
      rt.fadeIn.targetBrightness
    );
  }

  const sb = serverState.schedule?.solarBrightness;
  if (!sb?.enabled || !serverState.schedule?.location) {
    lastLoggedSolarPhase = null;
    return strip.masterBrightness;
  }

  if (!isStripAffectedBySolarBrightness(strip.id, sb)) {
    return strip.masterBrightness;
  }

  if (!cachedSolarBrightness || nowMs - cachedSolarBrightness.computedAt >= 5000) {
    cachedSolarBrightness = {
      computedAt: nowMs,
      state: calculateSolarBrightness(new Date(nowMs), serverState.schedule.location, sb),
    };
  }

  const state = cachedSolarBrightness.state;
  if (logTransitions && state.phase !== lastLoggedSolarPhase) {
    if (lastLoggedSolarPhase !== null) {
      recordActivityLog(
        'schedule',
        'scene',
        'Solar Brightness Phase',
        `${state.phaseLabel} (${state.brightness}% brightness)`
      );
    }
    lastLoggedSolarPhase = state.phase;
  }
  return state.brightness;
}

function attachStripInterval(stripId: string): void {
  const strip = serverState.strips.find((s) => s.id === stripId);
  if (!strip) return;
  const rt = getOrCreateRuntime(stripId);

  if (rt.timer) {
    clearInterval(rt.timer);
    rt.timer = null;
  }

  const fps = Math.max(5, Math.min(30, Number(strip.device.fps) || 20));
  rt.fps = fps;
  rt.isPoweredOn = true;
  rt.lastPowerCommandAt = Date.now();
  const intervalMs = Math.max(33, Math.round(1000 / fps));
  let lastTs = Date.now();

  rt.timer = setInterval(() => {
    const currentStrip = serverState.strips.find((s) => s.id === stripId);
    if (!currentStrip) {
      stopStripStream(stripId, false, false);
      stripRuntimes.delete(stripId);
      return;
    }

    const now = Date.now();
    syncStripComboStep(currentStrip, rt, now, false);

    const currentDev = currentStrip.device;
    const currentLayers = currentStrip.layers;
    if (!isValidPrivateLanIp(currentDev.ip) || currentLayers.length === 0) {
      return;
    }

    const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;

    const effectiveBrightness = getEffectiveStripBrightness(currentStrip, rt, now, true);
    const { hwLevel, frameBrightness } = getHardwareAndFrameBrightness(effectiveBrightness);
    if (rt.lastHardwareBrightness !== hwLevel && now - rt.lastHardwareBrightnessSentAt >= 150) {
      void syncStripHardwareBrightness(currentStrip, rt, hwLevel, { minIntervalMs: 150 });
    }
    const frame = rt.engine.step(
      dt,
      currentDev.ledCount,
      currentLayers,
      frameBrightness
    );
    const resampled = resampleLedArray(
      frame,
      currentDev.razerOutputCount,
      currentDev.reverseOrder
    );
    const pkt = buildRazerFramePacket(resampled, currentDev.gradientMode);
    sendUdpPayload(currentDev.ip, wrapRazerCommand(pkt).json)
      .then(() => {
        rt.framesSent++;
      })
      .catch(() => {});
  }, intervalMs);
}

async function startHardwareBrightnessFadeIn(
  strip: LightStrip,
  rt: StripRuntime,
  startMs: number,
  endMs: number,
  ruleName: string
): Promise<void> {
  if (!isValidPrivateLanIp(strip.device.ip)) return;

  stopStripStream(strip.id, true, true);
  rt.isPoweredOn = true;
  rt.lastPowerCommandAt = Date.now();
  await syncStripHardwareBrightness(strip, rt, 1, { force: true });
  await sendUdpPayload(strip.device.ip, buildPowerCommand(true)).catch(() => {});

  let lastSentLevel = 1;
  rt.hardwareFadeTimer = setInterval(() => {
    const currentStrip = serverState.strips.find((s) => s.id === strip.id);
    if (!currentStrip || !isValidPrivateLanIp(currentStrip.device.ip)) {
      if (rt.hardwareFadeTimer) {
        clearInterval(rt.hardwareFadeTimer);
        rt.hardwareFadeTimer = null;
      }
      return;
    }

    const now = Date.now();
    if (now >= endMs) {
      if (rt.hardwareFadeTimer) {
        clearInterval(rt.hardwareFadeTimer);
        rt.hardwareFadeTimer = null;
      }
      if (lastSentLevel !== 100) {
        void syncStripHardwareBrightness(currentStrip, rt, 100, { force: true });
      }
      recordActivityLog(
        'schedule',
        'power',
        'Fade-In Completed',
        `[${currentStrip.name}] "${ruleName}" reached 100% hardware brightness`
      );
      return;
    }

    const level = Math.max(
      1,
      Math.min(100, Math.round(computeFadeInBrightness(now, startMs, endMs, 100)))
    );
    if (level !== lastSentLevel) {
      lastSentLevel = level;
      void syncStripHardwareBrightness(currentStrip, rt, level, { force: true });
    }
  }, 5000);
}

async function startStripSceneStream(
  stripId: string,
  ruleName: string,
  resetEngine = true,
  fadeIn?: ActiveFadeIn | null,
  options?: { skipPowerCommand?: boolean; wakeDelayMs?: number }
): Promise<boolean> {
  const strip = serverState.strips.find((s) => s.id === stripId);
  if (!strip) return false;
  const rt = getOrCreateRuntime(strip.id);
  const wasAlreadyPoweredOn = rt.isPoweredOn === true;

  // Ensure combo preset initializes its active step layers before starting
  syncStripComboStep(strip, rt, Date.now(), resetEngine);

  if (!isValidPrivateLanIp(strip.device.ip) || strip.layers.length === 0) return false;

  stopStripStream(strip.id, false, false);
  const opSeq = ++rt.streamOpSeq;

  if (resetEngine) {
    rt.engine.reset();
  }
  syncStripComboStep(strip, rt, Date.now(), false);

  rt.fadeIn = fadeIn ?? null;
  rt.activeRuleName = ruleName;
  rt.isPoweredOn = true;
  rt.lastPowerCommandAt = Date.now();
  strip.isStreaming = true;
  serverState.updatedAt = Date.now();
  savePersistedState();

  // 1. Power on (unless caller already just sent the turn-on UDP packet)
  if (!options?.skipPowerCommand) {
    await sendUdpPayload(strip.device.ip, buildPowerCommand(true)).catch(() => {});
  }

  // 2. Give Govee Wi-Fi controller time to finish power-on wake-up before accepting brightness & Razer mode
  const wakeDelayMs =
    typeof options?.wakeDelayMs === 'number'
      ? Math.max(0, options.wakeDelayMs)
      : wasAlreadyPoweredOn
        ? 0
        : 850;
  if (wakeDelayMs > 0) {
    await sleep(wakeDelayMs);
    if (rt.streamOpSeq !== opSeq) return false;
  }

  // 3. Push stored hardware brightness before entering Razer mode so lights left dimmed in the Govee app recover immediately
  const initialEffectiveBrightness = getEffectiveStripBrightness(strip, rt, Date.now(), false);
  const { hwLevel: initialHwLevel, frameBrightness: initialFrameBrightness } =
    getHardwareAndFrameBrightness(initialEffectiveBrightness);
  await syncStripHardwareBrightness(strip, rt, initialHwLevel, { force: true });
  await sleep(60);
  if (rt.streamOpSeq !== opSeq) return false;

  // 4. Enable Razer DreamView mode and let firmware settle before the first RGB frame
  const enablePkt = buildRazerEnablePacket(true);
  await sendUdpPayload(strip.device.ip, wrapRazerCommand(enablePkt).json).catch(() => {});
  await sleep(200);
  if (rt.streamOpSeq !== opSeq) return false;

  // Immediately push an initial 0% black frame when fading in so lights don't flash before the first interval tick
  if (rt.fadeIn) {
    const firstFrame = rt.engine.step(
      0.016,
      strip.device.ledCount,
      strip.layers,
      initialFrameBrightness
    );
    const resampled = resampleLedArray(
      firstFrame,
      strip.device.razerOutputCount,
      strip.device.reverseOrder
    );
    const pkt = buildRazerFramePacket(resampled, strip.device.gradientMode);
    await sendUdpPayload(strip.device.ip, wrapRazerCommand(pkt).json).catch(() => {});
  }

  attachStripInterval(strip.id);
  notifyMatterStripState(strip.id);

  console.log(
    `[Server Stream][${strip.name}] Streaming "${ruleName}"${rt.fadeIn ? ' (fade-in active)' : ''} -> ${strip.device.ip}:4003 (${rt.fps} FPS, ${strip.device.ledCount} LEDs)`
  );
  return true;
}

// ============================================================================
// Built-In Local Matter Bridge (Google Home / Apple Home / Home Assistant)
// ============================================================================
let matterStateVersion = 0;

function getStripEffectivePowerState(stripId: string): boolean {
  const rt = stripRuntimes.get(stripId);
  if (rt?.timer) return true;
  if (typeof rt?.isPoweredOn === 'boolean') return rt.isPoweredOn;
  const strip = serverState.strips.find((s) => s.id === stripId);
  return Boolean(strip?.isStreaming);
}

function getStripSolidHexHint(strip: LightStrip): string | null {
  if (strip.layers.length === 1 && strip.layers[0].type === 'solid') {
    return strip.layers[0].params.colorA || null;
  }
  return null;
}

const matterBridge = new MatterBridgeController(DATA_DIR, !isCloudHosted, {
  getStrips: () => serverState.strips,
  getPresets: () => getAllServerPresets(),
  getStripPowerState: (stripId) => getStripEffectivePowerState(stripId),

  onSetPower: async (stripId, on) => {
    const strip = serverState.strips.find((s) => s.id === stripId);
    if (!strip) return;
    const rt = getOrCreateRuntime(strip.id);

    if (on) {
      if (rt.hardwareFadeTimer) {
        clearInterval(rt.hardwareFadeTimer);
        rt.hardwareFadeTimer = null;
      }
      const started = await startStripSceneStream(
        strip.id,
        resolvePresetName(strip.activePresetId),
        false
      );
      if (!started && isValidPrivateLanIp(strip.device.ip)) {
        rt.isPoweredOn = true;
        rt.lastPowerCommandAt = Date.now();
        await sendUdpPayload(strip.device.ip, buildPowerCommand(true)).catch(() => {});
        await sleep(250);
        const { hwLevel } = getHardwareAndFrameBrightness(
          getEffectiveStripBrightness(strip, rt, Date.now(), false)
        );
        await syncStripHardwareBrightness(strip, rt, hwLevel, { force: true });
      }
    } else {
      const wasStreaming = Boolean(rt.timer);
      stopStripStream(strip.id, false, true);
      if (wasStreaming && isValidPrivateLanIp(strip.device.ip)) {
        await sendUdpPayload(strip.device.ip, wrapRazerCommand(buildRazerEnablePacket(false)).json).catch(() => {});
        await sleep(100);
      }
      rt.isPoweredOn = false;
      rt.lastPowerCommandAt = Date.now();
      if (isValidPrivateLanIp(strip.device.ip)) {
        await sendUdpPayload(strip.device.ip, buildPowerCommand(false)).catch(() => {});
      }
    }

    matterStateVersion++;
    recordActivityLog(
      'matter',
      'power',
      on ? 'Matter Turned Light On' : 'Matter Turned Light Off',
      `[${strip.name}] Power ${on ? 'ON' : 'OFF'} via Matter controller`
    );
    notifyMatterStripState(strip.id);
  },

  onSetBrightness: async (stripId, brightnessPercent) => {
    const strip = serverState.strips.find((s) => s.id === stripId);
    if (!strip) return;
    const clamped = Math.max(5, Math.min(100, Math.round(brightnessPercent)));
    const rt = getOrCreateRuntime(strip.id);
    rt.fadeIn = null;
    strip.masterBrightness = clamped;
    serverState.updatedAt = Date.now();
    matterStateVersion++;
    savePersistedState();

    if (rt.timer !== null || rt.isPoweredOn === true) {
      const { hwLevel } = getHardwareAndFrameBrightness(
        getEffectiveStripBrightness(strip, rt, Date.now(), false)
      );
      await syncStripHardwareBrightness(strip, rt, hwLevel, {
        force: !rt.timer,
        minIntervalMs: 100,
      });
    }

    recordActivityLog(
      'matter',
      'scene',
      'Matter Set Brightness',
      `[${strip.name}] Brightness set to ${clamped}% via Matter`,
      { coalesceMs: 2500 }
    );
  },

  onSetSolidColor: async (stripId, hexColor) => {
    const strip = serverState.strips.find((s) => s.id === stripId);
    if (!strip) return;
    const hex = sanitizeHexColor(hexColor);
    const rt = getOrCreateRuntime(strip.id);

    const solidLayer = createLayer('solid', 'Matter Color');
    solidLayer.params.colorA = hex;
    solidLayer.params.colorB = hex;
    solidLayer.params.colorC = hex;

    strip.layers = [normalizeLayerColors(solidLayer)];
    strip.activePresetId = null;
    strip.comboStepIndex = 0;
    rt.comboPresetId = null;
    rt.comboStepIndex = 0;
    rt.fadeIn = null;
    serverState.updatedAt = Date.now();
    matterStateVersion++;
    savePersistedState();

    if (!rt.timer) {
      await startStripSceneStream(strip.id, `Matter Color (${hex})`, true);
    } else {
      rt.engine.reset();
    }

    recordActivityLog(
      'matter',
      'scene',
      'Matter Set Solid Color',
      `[${strip.name}] Solid color ${hex} (${strip.masterBrightness}%) via Matter`,
      { coalesceMs: 2000 }
    );
    notifyMatterStripState(strip.id);
  },

  onTriggerPreset: async (stripId, presetId, on) => {
    const strip = serverState.strips.find((s) => s.id === stripId);
    if (!strip) return;
    const rt = getOrCreateRuntime(strip.id);
    const preset = getAllServerPresets().find((p) => p.id === presetId);

    if (!on) {
      if (strip.activePresetId === presetId && getStripEffectivePowerState(strip.id)) {
        const wasStreaming = Boolean(rt.timer);
        stopStripStream(strip.id, false, true);
        if (wasStreaming && isValidPrivateLanIp(strip.device.ip)) {
          await sendUdpPayload(strip.device.ip, wrapRazerCommand(buildRazerEnablePacket(false)).json).catch(() => {});
          await sleep(100);
        }
        rt.isPoweredOn = false;
        rt.lastPowerCommandAt = Date.now();
        if (isValidPrivateLanIp(strip.device.ip)) {
          await sendUdpPayload(strip.device.ip, buildPowerCommand(false)).catch(() => {});
        }
        matterStateVersion++;
        recordActivityLog(
          'matter',
          'power',
          'Matter Preset Switch Off',
          `[${strip.name}] Turned OFF "${preset?.name || presetId}" via Matter`
        );
      }
      notifyMatterStripState(strip.id);
      return;
    }

    if (!preset) return;

    strip.activePresetId = preset.id;
    rt.fadeIn = null;
    if (isComboPreset(preset)) {
      rt.comboPresetId = null;
      rt.comboStepIndex = 0;
      strip.comboStepIndex = 0;
      const resolved = resolveServerComboPresets(preset);
      if (resolved.length > 0) {
        strip.layers = resolved[0].layers.map((l) => normalizeLayerColors(l));
        strip.masterBrightness = resolved[0].masterBrightness;
      } else if (preset.layers.length > 0) {
        strip.layers = preset.layers.map((l) => normalizeLayerColors(l));
        strip.masterBrightness = preset.masterBrightness;
      }
    } else {
      strip.layers = preset.layers.map((l) => normalizeLayerColors(l));
      strip.masterBrightness = preset.masterBrightness;
    }

    serverState.updatedAt = Date.now();
    matterStateVersion++;
    savePersistedState();

    if (!rt.timer) {
      await startStripSceneStream(strip.id, preset.name, true);
    } else {
      rt.engine.reset();
      syncStripComboStep(strip, rt, Date.now(), true);
    }

    recordActivityLog(
      'matter',
      'preset',
      'Matter Activated Preset',
      `[${strip.name}] Loaded "${preset.name}" (${strip.masterBrightness}%) via Matter`
    );
    notifyMatterStripState(strip.id);
  },

  onLog: (category, action, details) => {
    recordActivityLog('matter', category, action, details);
  },
});

function notifyMatterStripState(stripId: string): void {
  if (!matterBridge.isRunning()) return;
  const strip = serverState.strips.find((s) => s.id === stripId);
  if (!strip) return;
  matterBridge
    .syncStripState(strip.id, {
      isPoweredOn: getStripEffectivePowerState(strip.id),
      brightness: strip.masterBrightness,
      activePresetId: strip.activePresetId,
      solidHex: getStripSolidHexHint(strip),
    })
    .catch(() => {});
}

// ============================================================================
// Built-In GitHub Self-Updater (Check & One-Click Reload in Docker/Local)
// ============================================================================
const SERVER_BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const selfUpdater = new SelfUpdaterController({
  appDir: __dirname,
  dataDir: DATA_DIR,
  supported: !isCloudHosted,
  onLog: (category, action, details) => {
    recordActivityLog('system', category, action, details);
  },
});

if (!isCloudHosted) {
  selfUpdater.startPeriodicChecks(15 * 60 * 1000);
}

// Log server startup & auto-resume all strips that were streaming when stopped
{
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const activeStreamingCount = serverState.strips.filter((s) => s.isStreaming).length;
  recordActivityLog(
    'system',
    'system',
    'Server Started',
    `Timezone: ${tz} · ${serverState.strips.length} light ${serverState.strips.length === 1 ? 'strip' : 'strips'} configured · Saved streaming: ${activeStreamingCount}`
  );
}

if (!isCloudHosted) {
  const stripsToResume = serverState.strips.filter(
    (s) => s.isStreaming && isValidPrivateLanIp(s.device.ip) && s.layers.length > 0
  );
  if (stripsToResume.length > 0) {
    setTimeout(() => {
      for (const strip of stripsToResume) {
        const activeName = resolvePresetName(strip.activePresetId);
        recordActivityLog(
          'system',
          'stream',
          'Auto-Resumed Stream',
          `[${strip.name}] Resumed "${activeName}" (${strip.masterBrightness}% brightness) to ${strip.device.ip} after server restart`
        );
        startStripSceneStream(strip.id, 'Resumed Server Stream', true).catch(() => {});
      }
    }, 800);
  }

  if (serverState.matter.enabled) {
    setTimeout(() => {
      matterBridge.applyConfig(serverState.matter).catch((err) => {
        console.error('[Matter Bridge] Startup error:', err);
      });
    }, 1000);
  }
}

function resolveTargetStripsForRule(rule: ScheduleRule): LightStrip[] {
  const ids = Array.isArray(rule.targetStripIds)
    ? rule.targetStripIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
    : [];
  if (ids.length === 0) {
    return serverState.strips;
  }
  const idSet = new Set(ids);
  const matched = serverState.strips.filter((s) => idSet.has(s.id));
  return matched;
}

async function executeScheduledRuleHeadless(
  rule: ScheduleRule,
  timing?: { startMs: number; endMs: number }
): Promise<void> {
  const targetStrips = resolveTargetStripsForRule(rule).filter((s) =>
    isValidPrivateLanIp(s.device.ip)
  );
  if (targetStrips.length === 0) return;

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fadeMins = getRuleFadeInMinutes(rule);
  const startMs = timing?.startMs ?? Date.now();
  const endMs = timing?.endMs ?? startMs + fadeMins * 60000;

  lastScheduleEvent = {
    ruleName: rule.name,
    action: rule.action,
    triggeredAt: Date.now(),
  };

  const targetNames = targetStrips.map((s) => `${s.name} (${s.device.ip})`).join(', ');

  if (rule.action === 'turn_off') {
    for (const strip of targetStrips) {
      stopStripStream(strip.id, true, true);
      const rt = getOrCreateRuntime(strip.id);
      rt.isPoweredOn = false;
      rt.lastPowerCommandAt = Date.now();
      await sendUdpPayload(strip.device.ip, buildPowerCommand(false)).catch(() => {});
      notifyMatterStripState(strip.id);
    }
    console.log(`[Scheduler] Executed "${rule.name}" -> Turned OFF ${targetNames}`);
    recordActivityLog(
      'schedule',
      'power',
      'Scheduled Turn Off',
      `Rule "${rule.name}" stopped stream and turned OFF ${targetNames} (${tz})`
    );
    return;
  }

  if (rule.action === 'turn_on') {
    if (fadeMins > 0) {
      const fadeConfig: ActiveFadeIn = {
        startMs,
        endMs,
        targetBrightness: 100,
        ruleName: rule.name,
      };
      for (const strip of targetStrips) {
        const rt = getOrCreateRuntime(strip.id);
        if (strip.layers.length > 0) {
          await startStripSceneStream(strip.id, rule.name, false, fadeConfig);
        } else {
          await startHardwareBrightnessFadeIn(strip, rt, startMs, endMs, rule.name);
        }
      }
      console.log(
        `[Scheduler] Executed "${rule.name}" -> Starting ${fadeMins}m fade-in stream (0% -> 100%) on ${targetNames}`
      );
      recordActivityLog(
        'schedule',
        'power',
        'Scheduled Fade-In Started',
        `Rule "${rule.name}" started ${fadeMins}m fade-in stream (0% → 100%) on ${targetNames} (${tz})`
      );
      return;
    }

    for (const strip of targetStrips) {
      const rt = getOrCreateRuntime(strip.id);
      if (strip.layers.length > 0) {
        await startStripSceneStream(strip.id, rule.name, false);
      } else {
        rt.isPoweredOn = true;
        rt.lastPowerCommandAt = Date.now();
        await sendUdpPayload(strip.device.ip, buildPowerCommand(true)).catch(() => {});
      }
    }
    console.log(`[Scheduler] Executed "${rule.name}" -> Turned ON & started stream on ${targetNames}`);
    recordActivityLog(
      'schedule',
      'power',
      'Scheduled Turn On',
      `Rule "${rule.name}" turned ON and started stream on ${targetNames} (${tz})`
    );
    return;
  }

  if (rule.action === 'start_scene') {
    const allPresets = getAllServerPresets();
    const preset =
      rule.presetId !== 'current'
        ? allPresets.find((p) => p.id === rule.presetId)
        : null;

    const fadeConfig: ActiveFadeIn | null =
      fadeMins > 0
        ? {
            startMs,
            endMs,
            targetBrightness: 100,
            ruleName: rule.name,
          }
        : null;

    for (const strip of targetStrips) {
      const rt = getOrCreateRuntime(strip.id);
      if (preset) {
        strip.activePresetId = preset.id;
        if (isComboPreset(preset)) {
          rt.comboPresetId = null;
          rt.comboStepIndex = 0;
          strip.comboStepIndex = 0;
          const resolved = resolveServerComboPresets(preset);
          if (resolved.length > 0) {
            strip.layers = resolved[0].layers;
            strip.masterBrightness = resolved[0].masterBrightness;
          } else if (preset.layers.length > 0) {
            strip.layers = preset.layers;
            strip.masterBrightness = preset.masterBrightness;
          }
        } else {
          strip.layers = preset.layers;
          strip.masterBrightness = preset.masterBrightness;
        }
      }
      if (fadeConfig) {
        strip.masterBrightness = 100;
      }
      await startStripSceneStream(strip.id, rule.name, true, fadeConfig);
    }

    const presetName = preset ? preset.name : 'Current Strip Scene';
    recordActivityLog(
      'schedule',
      'schedule',
      fadeConfig ? 'Scheduled Fade-In Started' : 'Scheduled Scene Started',
      fadeConfig
        ? `Rule "${rule.name}" loaded "${presetName}" and started ${fadeMins}m fade-in (0% → 100%) to ${targetNames} (${tz})`
        : `Rule "${rule.name}" loaded "${presetName}" and started streaming to ${targetNames} (${tz})`
    );
  }
}

// Evaluate schedule every 10 seconds when running locally or in Docker
if (!isCloudHosted) {
  setInterval(() => {
    const sched = serverState.schedule;
    if (!sched || !sched.enabled || !Array.isArray(sched.rules)) return;

    const now = new Date();
    const currentMinuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;

    // Keep deduplication set small
    if (triggeredMinuteKeys.size > 200) {
      triggeredMinuteKeys.clear();
    }

    for (const rule of sched.rules) {
      if (!rule.enabled) continue;
      if (!Array.isArray(rule.daysOfWeek) || rule.daysOfWeek.length === 0) continue;

      // Check both today and tomorrow (in case a fade-in for an early-morning rule starts before midnight)
      for (let dayOffset = 0; dayOffset <= 1; dayOffset++) {
        const candidateDate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + dayOffset,
          12,
          0,
          0,
          0
        );
        if (!rule.daysOfWeek.includes(candidateDate.getDay())) continue;

        const resolved = resolveRuleStartTimeForDate(rule, candidateDate, sched.location);
        if (!resolved) continue;

        const start = resolved.startAt;
        if (
          start.getFullYear() === now.getFullYear() &&
          start.getMonth() === now.getMonth() &&
          start.getDate() === now.getDate() &&
          start.getHours() === now.getHours() &&
          start.getMinutes() === now.getMinutes()
        ) {
          const key = `${rule.id}@${currentMinuteKey}`;
          if (!triggeredMinuteKeys.has(key)) {
            triggeredMinuteKeys.add(key);
            executeScheduledRuleHeadless(rule, {
              startMs: resolved.startAt.getTime(),
              endMs: resolved.scheduledAt.getTime(),
            }).catch((err) => {
              console.error('[Scheduler] Execution error:', err);
            });
          }
          break;
        }
      }
    }
  }, 10000);

  // Periodically poll real Govee hardware power state via LAN devStatus (4003 -> 4002)
  let isPollingStripPower = false;
  const pollAllStripsPowerStatus = () => {
    if (isPollingStripPower) return;
    const uniqueIps = Array.from(
      new Set(
        serverState.strips
          .map((s) => s.device.ip)
          .filter((ip) => isValidPrivateLanIp(ip))
      )
    );
    if (uniqueIps.length === 0) return;

    isPollingStripPower = true;
    const pendingIps = new Set(uniqueIps);
    const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let closed = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      isPollingStripPower = false;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      try {
        listener.close();
      } catch {
        // ignore
      }
    };

    listener.on('error', () => {
      cleanup();
    });

    listener.on('message', (msg, rinfo) => {
      if (!pendingIps.has(rinfo.address)) return;
      try {
        const parsed = JSON.parse(msg.toString('utf8'));
        if (parsed?.msg?.cmd === 'devStatus' && parsed?.msg?.data) {
          const onOff = parsed.msg.data.onOff;
          const reportedBrightness = parsed.msg.data.brightness;
          const now = Date.now();
          for (const s of serverState.strips) {
            if (s.device.ip !== rinfo.address) continue;
            const rt = getOrCreateRuntime(s.id);
            if (typeof onOff === 'number' && now - rt.lastPowerCommandAt > 2500) {
              const nextPower = onOff === 1;
              if (rt.isPoweredOn !== nextPower) {
                rt.isPoweredOn = nextPower;
                notifyMatterStripState(s.id);
              }
            }
            if (
              typeof reportedBrightness === 'number' &&
              Number.isFinite(reportedBrightness) &&
              now - rt.lastHardwareBrightnessSentAt > 3000
            ) {
              rt.lastHardwareBrightness = Math.max(1, Math.min(100, Math.round(reportedBrightness)));
            }
          }
          pendingIps.delete(rinfo.address);
          if (pendingIps.size === 0) {
            cleanup();
          }
        }
      } catch {
        // ignore malformed replies
      }
    });

    try {
      listener.bind(GOVEE_DISCOVERY_LISTEN_PORT, '0.0.0.0', () => {
        const payload = JSON.stringify({ msg: { cmd: 'devStatus', data: {} } });
        for (const ip of uniqueIps) {
          sendUdpPayload(ip, payload).catch(() => {});
        }
        timeoutHandle = setTimeout(cleanup, 1200);
      });
    } catch {
      cleanup();
    }
  };

  setTimeout(pollAllStripsPowerStatus, 1500);
  setInterval(pollAllStripsPowerStatus, 10000);
}

function sanitizeScheduleConfig(raw: unknown): ScheduleConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const loc = obj.location as Record<string, unknown> | undefined;
  const lat = Number(loc?.latitude);
  const lng = Number(loc?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const validTriggers = new Set([
    'before_sunset',
    'after_sunset',
    'before_sunrise',
    'after_sunrise',
    'fixed_time',
  ]);
  const validActions = new Set(['start_scene', 'turn_on', 'turn_off']);

  const rawRules = Array.isArray(obj.rules) ? obj.rules.slice(0, 32) : [];
  const rules: ScheduleRule[] = rawRules
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r, idx) => {
      const triggerType =
        typeof r.triggerType === 'string' && validTriggers.has(r.triggerType)
          ? (r.triggerType as ScheduleRule['triggerType'])
          : 'before_sunset';
      const action =
        typeof r.action === 'string' && validActions.has(r.action)
          ? (r.action as ScheduleRule['action'])
          : 'start_scene';
      const rawDays = Array.isArray(r.daysOfWeek) ? r.daysOfWeek : [0, 1, 2, 3, 4, 5, 6];
      const daysOfWeek = Array.from(
        new Set(
          rawDays
            .map((d) => Number(d))
            .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        )
      );
      const fixedTime =
        typeof r.fixedTime === 'string' && /^\d{1,2}:\d{2}$/.test(r.fixedTime.trim())
          ? r.fixedTime.trim()
          : '22:30';
      const targetStripIds = Array.isArray(r.targetStripIds)
        ? Array.from(
            new Set(
              r.targetStripIds
                .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                .map((id) => id.trim().slice(0, 64))
            )
          ).slice(0, MAX_STRIPS)
        : [];

      const fadeInMinutes =
        action === 'turn_off'
          ? 0
          : Math.max(0, Math.min(180, Math.round(Number(r.fadeInMinutes) || 0)));

      return {
        id: typeof r.id === 'string' && r.id.trim() ? r.id.slice(0, 64) : `rule-${idx}`,
        name:
          typeof r.name === 'string' && r.name.trim()
            ? r.name.trim().slice(0, 60)
            : `Rule ${idx + 1}`,
        enabled: Boolean(r.enabled),
        daysOfWeek,
        triggerType,
        offsetMinutes: Math.max(0, Math.min(240, Math.round(Number(r.offsetMinutes) || 0))),
        fixedTime,
        action,
        presetId: typeof r.presetId === 'string' ? r.presetId.slice(0, 64) : 'current',
        targetStripIds,
        fadeInMinutes,
      };
    });

  return {
    enabled: Boolean(obj.enabled),
    location: {
      label:
        typeof loc?.label === 'string' && loc.label.trim()
          ? loc.label.trim().slice(0, 64)
          : 'Custom Location',
      latitude: Math.max(-89.9, Math.min(89.9, lat)),
      longitude: Math.max(-180, Math.min(180, lng)),
    },
    rules,
    solarBrightness: normalizeSolarBrightness(
      obj.solarBrightness as Partial<SolarBrightnessConfig> | null | undefined
    ),
  };
}

function sanitizeCustomPreset(raw: unknown): ScenePreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as ScenePreset;
  if (typeof p.id !== 'string' || !p.id.trim() || typeof p.name !== 'string') return null;

  const trimmedId = p.id.trim().slice(0, 64);
  const builtinMatch = getBuiltinPresetById(trimmedId);

  const rawComboIds = Array.isArray(p.comboPresetIds)
    ? p.comboPresetIds
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim().slice(0, 64))
        .slice(0, 32)
    : [];

  const isCombo = !builtinMatch && rawComboIds.length >= 2;
  const validLayers = Array.isArray(p.layers)
    ? p.layers.slice(0, 16).map((l: EffectLayer) => normalizeLayerColors(l))
    : [];

  if (!isCombo && validLayers.length === 0) {
    return null;
  }

  const base: ScenePreset = {
    id: trimmedId,
    name: p.name.trim().slice(0, 60) || (builtinMatch ? builtinMatch.name : isCombo ? 'Preset Combo' : 'Custom Preset'),
    category: builtinMatch ? builtinMatch.category : isCombo ? 'Combo' : 'Custom',
    description:
      typeof p.description === 'string'
        ? p.description.slice(0, 160)
        : builtinMatch?.description || '',
    masterBrightness:
      typeof p.masterBrightness === 'number'
        ? Math.max(5, Math.min(100, Math.round(p.masterBrightness)))
        : 95,
    layers: validLayers,
  };

  if (isCombo) {
    base.comboPresetIds = rawComboIds;
    base.comboIntervalSec = Math.max(
      5,
      Math.min(86400, Math.round(Number(p.comboIntervalSec) || 60))
    );
    base.comboShuffle = Boolean(p.comboShuffle);
  }

  return base;
}

function mergeCustomPresets(existing: ScenePreset[], incoming: unknown): ScenePreset[] {
  if (!Array.isArray(incoming)) return existing;
  const byId = new Map<string, ScenePreset>();
  for (const p of existing) {
    if (p && typeof p.id === 'string') byId.set(p.id, p);
  }
  for (const raw of incoming.slice(0, 64)) {
    const sanitized = sanitizeCustomPreset(raw);
    if (sanitized) {
      byId.set(sanitized.id, sanitized);
    }
  }
  return Array.from(byId.values()).slice(0, 64);
}

// ============================================================================
// Schedule, Multi-Strip, Global Presets & Persistence API Routes
// ============================================================================
app.get('/api/schedule/state', (_req, res) => {
  const selected = getSelectedStrip();
  const selectedRt = stripRuntimes.get(selected.id);
  const anyStreaming = isAnyStripStreaming();
  res.json({
    ok: true,
    isCloudHosted,
    serverTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    serverTime: new Date().toISOString(),
    headlessStreaming: anyStreaming,
    isStreaming: Boolean(selectedRt?.timer),
    framesSent: selectedRt?.framesSent ?? 0,
    totalFramesSent: getTotalFramesSent(),
    headlessActiveRuleName: selectedRt?.activeRuleName ?? null,
    comboStepIndex: selectedRt?.comboStepIndex ?? selected.comboStepIndex ?? 0,
    activePresetName: resolvePresetName(selected.activePresetId),
    stripStatuses: buildStripStatuses(),
    lastScheduleEvent,
    persisted: serverState.updatedAt > 0,
    state: serverState,
  });
});

app.get('/api/logs', (_req, res) => {
  const selected = getSelectedStrip();
  const anyStreaming = isAnyStripStreaming();
  const activeCount = serverState.strips.filter((s) => Boolean(stripRuntimes.get(s.id)?.timer)).length;
  res.json({
    ok: true,
    serverTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    serverTime: new Date().toISOString(),
    isStreaming: anyStreaming,
    activeStreamingCount: activeCount,
    stripCount: serverState.strips.length,
    activePresetId: selected.activePresetId,
    activePresetName: resolvePresetName(selected.activePresetId),
    deviceIp: selected.device.ip || null,
    logs: serverState.activityLogs,
  });
});

app.post('/api/logs', (req, res) => {
  const rawSource = req.body?.source;
  const rawCategory = req.body?.category;
  const action =
    typeof req.body?.action === 'string' && req.body.action.trim()
      ? req.body.action.trim()
      : '';
  if (!action) {
    res.status(400).json({ error: 'Log action is required.' });
    return;
  }
  const source: ActivityLogSource = VALID_LOG_SOURCES.has(rawSource) ? rawSource : 'user';
  const category: ActivityLogCategory = VALID_LOG_CATEGORIES.has(rawCategory)
    ? rawCategory
    : 'system';
  const details = typeof req.body?.details === 'string' ? req.body.details : '';
  const entry = recordActivityLog(source, category, action, details);
  res.json({ ok: true, entry });
});

app.delete('/api/logs', (_req, res) => {
  serverState.activityLogs = [];
  savePersistedState();
  res.json({ ok: true, logs: [] });
});

app.post('/api/schedule/sync', (req, res) => {
  const prevScheduleEnabled = serverState.schedule?.enabled ?? null;
  const prevScheduleCount = serverState.schedule?.rules?.length ?? 0;
  const prevSolarEnabled = Boolean(serverState.schedule?.solarBrightness?.enabled);

  const schedule = req.body?.schedule
    ? sanitizeScheduleConfig(req.body.schedule)
    : serverState.schedule;
  if (req.body?.schedule && !schedule) {
    res.status(400).json({ error: 'Invalid schedule configuration or coordinates.' });
    return;
  }
  if (req.body?.schedule) {
    invalidateSolarBrightnessCache();
  }

  // Merge multi-strip metadata (additions, renames, deletions, device configs) without clobbering existing live scenes
  if (Array.isArray(req.body?.stripsMeta) && req.body.stripsMeta.length > 0) {
    const existingById = new Map(serverState.strips.map((s) => [s.id, s]));
    const nextStrips: LightStrip[] = [];
    const seenIds = new Set<string>();

    for (let i = 0; i < req.body.stripsMeta.length && nextStrips.length < MAX_STRIPS; i++) {
      const rawItem = req.body.stripsMeta[i];
      if (!rawItem || typeof rawItem !== 'object') continue;
      const obj = rawItem as Record<string, unknown>;
      const id =
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim().slice(0, 64)
          : `strip-${i + 1}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const existing = existingById.get(id);
      if (existing) {
        const nextName =
          typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim().slice(0, 48)
            : existing.name;
        const nextDevice = sanitizeDeviceConfigStrict(obj.device, existing.device);
        const fpsChanged = nextDevice.fps !== existing.device.fps;
        existing.name = nextName;
        existing.device = nextDevice;
        if (obj.previewSettings) {
          existing.previewSettings = sanitizePreviewSettings(
            obj.previewSettings,
            existing.previewSettings || DEFAULT_PREVIEW_SETTINGS
          );
        }
        nextStrips.push(existing);

        const rt = stripRuntimes.get(existing.id);
        if (rt?.timer && fpsChanged) {
          attachStripInterval(existing.id);
        }
      } else {
        const created = sanitizeLightStrip(rawItem, i);
        if (created) {
          created.isStreaming = false;
          nextStrips.push(created);
        }
      }
    }

    if (nextStrips.length > 0) {
      // Stop and clean up any removed strips
      const nextIdSet = new Set(nextStrips.map((s) => s.id));
      for (const oldStrip of serverState.strips) {
        if (!nextIdSet.has(oldStrip.id)) {
          stopStripStream(oldStrip.id, true, false);
          stripRuntimes.delete(oldStrip.id);
        }
      }
      serverState.strips = nextStrips;
      // Prune Matter exposed presets pointing to deleted strips
      serverState.matter.exposedPresets = serverState.matter.exposedPresets.filter((entry) =>
        nextIdSet.has(entry.stripId)
      );
      if (matterBridge.isRunning()) {
        matterBridge.reconcileTopology(serverState.matter).catch(() => {});
      }
    }
  }

  if (
    typeof req.body?.selectedStripId === 'string' &&
    serverState.strips.some((s) => s.id === req.body.selectedStripId)
  ) {
    serverState.selectedStripId = req.body.selectedStripId;
  }

  const targetStrip = getStripById(
    typeof req.body?.stripId === 'string' ? req.body.stripId : serverState.selectedStripId
  );
  const targetRt = getOrCreateRuntime(targetStrip.id);

  // Legacy single-strip device update or targeted strip device update
  if (req.body?.device) {
    const nextDev = sanitizeDeviceConfigStrict(req.body.device, targetStrip.device);
    const fpsChanged = nextDev.fps !== targetStrip.device.fps;
    targetStrip.device = nextDev;
    if (targetRt.timer && fpsChanged) {
      attachStripInterval(targetStrip.id);
    }
  }

  const incomingLayersProvided = Array.isArray(req.body?.layers) && req.body.layers.length > 0;
  if (incomingLayersProvided) {
    targetStrip.layers = req.body.layers
      .slice(0, 16)
      .map((l: EffectLayer) => normalizeLayerColors(l));
  }

  const prevActivePresetId = targetStrip.activePresetId;
  if (typeof req.body?.activePresetId === 'string' || req.body?.activePresetId === null) {
    targetStrip.activePresetId =
      typeof req.body.activePresetId === 'string'
        ? req.body.activePresetId.slice(0, 64)
        : null;
  }

  if (typeof req.body?.masterBrightness === 'number' && Number.isFinite(req.body.masterBrightness)) {
    targetStrip.masterBrightness = Math.max(5, Math.min(100, Math.round(req.body.masterBrightness)));
  }

  // Cancel any active scheduled fade-in if user manually pushes live scene/brightness edits
  if (
    incomingLayersProvided ||
    typeof req.body?.masterBrightness === 'number' ||
    targetStrip.activePresetId !== prevActivePresetId
  ) {
    targetRt.fadeIn = null;
  }

  const nextCustomPresets = Array.isArray(req.body?.customPresets)
    ? mergeCustomPresets(serverState.customPresets, req.body.customPresets)
    : serverState.customPresets;

  const incomingPalette = sanitizeColorPalette(req.body?.colorPalette);

  serverState = {
    ...serverState,
    schedule,
    customPresets: nextCustomPresets,
    colorPalette: incomingPalette ?? serverState.colorPalette,
    updatedAt: Date.now(),
  };

  // Keep per-strip combo timer aligned when browser switches combo or advances step
  if (typeof req.body?.comboStepIndex === 'number' && Number.isFinite(req.body.comboStepIndex)) {
    const incomingStep = Math.max(0, Math.floor(req.body.comboStepIndex));
    if (
      targetStrip.activePresetId !== prevActivePresetId ||
      incomingStep !== targetRt.comboStepIndex
    ) {
      targetRt.comboPresetId = targetStrip.activePresetId;
      targetRt.comboStepIndex = incomingStep;
      targetStrip.comboStepIndex = incomingStep;
      targetRt.comboLastSwitchAt = Date.now();
    }
  } else if (targetStrip.activePresetId !== prevActivePresetId) {
    targetRt.comboPresetId = null;
    targetRt.comboStepIndex = 0;
    targetStrip.comboStepIndex = 0;
  }

  if (req.body?.resetEngine === true) {
    targetRt.engine.reset();
  }

  // Push updated brightness directly to Govee hardware register whenever the strip is active/on
  const brightnessUpdated =
    typeof req.body?.masterBrightness === 'number' && Number.isFinite(req.body.masterBrightness);
  if (
    !isCloudHosted &&
    (brightnessUpdated || targetStrip.activePresetId !== prevActivePresetId || req.body?.reason === 'go_live') &&
    (targetRt.timer !== null || targetRt.isPoweredOn === true)
  ) {
    const effectiveNow = getEffectiveStripBrightness(targetStrip, targetRt, Date.now(), false);
    const { hwLevel } = getHardwareAndFrameBrightness(effectiveNow);
    void syncStripHardwareBrightness(targetStrip, targetRt, hwLevel, {
      force: brightnessUpdated && !targetRt.timer,
      minIntervalMs: targetRt.timer ? 120 : 0,
    });
  }

  // Record meaningful activity logs without spamming on every slider pixel
  const syncReason = typeof req.body?.reason === 'string' ? req.body.reason : '';
  const targetIp = targetStrip.device.ip || 'unconfigured';
  const activeName = resolvePresetName(targetStrip.activePresetId);

  if (syncReason === 'go_live') {
    recordActivityLog(
      'user',
      'scene',
      'Pushed Draft Scene Live',
      `[${targetStrip.name}] Applied "${activeName}" (${targetStrip.layers.length} layers, ${targetStrip.masterBrightness}% brightness) to live stream (${targetIp})`,
      { persist: false }
    );
  } else if (incomingLayersProvided || targetStrip.activePresetId !== prevActivePresetId) {
    if (targetStrip.activePresetId !== prevActivePresetId) {
      recordActivityLog(
        'user',
        'scene',
        'Switched Live Preset',
        `[${targetStrip.name}] Loaded "${activeName}" (${targetStrip.masterBrightness}% brightness) while ${targetRt.timer ? `streaming to ${targetIp}` : 'idle'}`,
        { persist: false }
      );
    } else if (targetRt.timer) {
      recordActivityLog(
        'user',
        'scene',
        'Updated Live Scene',
        `[${targetStrip.name}] Live Sync edited "${activeName}" (${targetStrip.layers.length} layers, ${targetStrip.masterBrightness}% brightness) on ${targetIp}`,
        { coalesceMs: 3000, persist: false }
      );
    }
  }

  if (
    req.body?.schedule &&
    schedule &&
    (prevScheduleEnabled !== schedule.enabled || prevScheduleCount !== schedule.rules.length)
  ) {
    recordActivityLog(
      'user',
      'schedule',
      'Updated Schedule',
      `Scheduler ${schedule.enabled ? 'enabled' : 'disabled'} (${schedule.rules.length} ${schedule.rules.length === 1 ? 'rule' : 'rules'})`,
      { coalesceMs: 2000, persist: false }
    );
  }

  if (
    req.body?.schedule &&
    schedule?.solarBrightness &&
    Boolean(schedule.solarBrightness.enabled) !== prevSolarEnabled
  ) {
    const sb = schedule.solarBrightness;
    recordActivityLog(
      'user',
      'schedule',
      'Updated Solar Brightness',
      sb.enabled
        ? `Solar adaptive brightness enabled (${sb.minBrightness}% night → ${sb.maxBrightness}% day, ${sb.twilightMinutes}m twilight)`
        : 'Solar adaptive brightness disabled (manual brightness restored)',
      { coalesceMs: 1500, persist: false }
    );
  }

  savePersistedState();
  notifyMatterStripState(targetStrip.id);
  const anyStreaming = isAnyStripStreaming();
  res.json({
    ok: true,
    updatedAt: serverState.updatedAt,
    headlessStreaming: anyStreaming,
    isStreaming: Boolean(targetRt.timer),
    framesSent: targetRt.framesSent,
    stripStatuses: buildStripStatuses(),
    customPresets: serverState.customPresets,
    colorPalette: serverState.colorPalette,
  });
});

app.post('/api/schedule/stop-headless', (req, res) => {
  const stripId = typeof req.body?.stripId === 'string' ? req.body.stripId : null;
  if (stripId) {
    const strip = getStripById(stripId);
    stopStripStream(strip.id, true, true);
    recordActivityLog(
      'user',
      'stream',
      'Stopped Background Stream',
      `[${strip.name}] Stopped headless stream to ${strip.device.ip}`
    );
  } else {
    stopAllStripStreams(true, true);
    recordActivityLog('user', 'stream', 'Stopped Background Streams', 'Stopped all headless streams');
  }
  const anyStreaming = isAnyStripStreaming();
  res.json({
    ok: true,
    headlessStreaming: anyStreaming,
    isStreaming: anyStreaming,
    stripStatuses: buildStripStatuses(),
  });
});

// Dedicated global color palette endpoint (persisted on server for all browsers)
app.put('/api/palette', (req, res) => {
  const sanitized = sanitizeColorPalette(req.body?.colorPalette);
  if (!sanitized) {
    res.status(400).json({ error: 'Valid colorPalette array is required.' });
    return;
  }
  serverState.colorPalette = sanitized;
  serverState.updatedAt = Date.now();
  savePersistedState();
  res.json({
    ok: true,
    colorPalette: serverState.colorPalette,
  });
});

// Dedicated global presets endpoints (saved on server & available to all browsers on load)
app.get('/api/presets', (_req, res) => {
  res.json({
    ok: true,
    customPresets: serverState.customPresets,
  });
});

app.post('/api/presets', (req, res) => {
  const sanitized = sanitizeCustomPreset(req.body?.preset);
  if (!sanitized) {
    res
      .status(400)
      .json({ error: 'Valid preset with layers array or at least 2 combo preset IDs is required.' });
    return;
  }
  const isBuiltinOverride = BUILTIN_PRESET_IDS.has(sanitized.id);
  serverState.customPresets = mergeCustomPresets(serverState.customPresets, [sanitized]);
  serverState.updatedAt = Date.now();
  recordActivityLog(
    'user',
    'preset',
    isBuiltinOverride ? 'Saved Built-In Preset Override' : 'Saved Preset',
    `"${sanitized.name}" (${sanitized.category}, ${sanitized.masterBrightness}% brightness)`,
    { persist: false }
  );
  savePersistedState();
  if (matterBridge.isRunning()) {
    matterBridge.reconcileTopology(serverState.matter).catch(() => {});
  }
  res.json({
    ok: true,
    customPresets: serverState.customPresets,
  });
});

app.delete('/api/presets/:id', (req, res) => {
  const targetId = String(req.params.id || '').trim();
  const existing = serverState.customPresets.find((p) => p.id === targetId);
  const builtin = getBuiltinPresetById(targetId);
  serverState.customPresets = serverState.customPresets.filter((p) => p.id !== targetId);
  if (!builtin) {
    serverState.matter.exposedPresets = serverState.matter.exposedPresets.filter(
      (entry) => entry.presetId !== targetId
    );
  }
  serverState.updatedAt = Date.now();
  if (builtin) {
    recordActivityLog(
      'user',
      'preset',
      'Reset Built-In Preset',
      `Restored "${builtin.name}" to factory defaults`,
      { persist: false }
    );
  } else if (existing) {
    recordActivityLog(
      'user',
      'preset',
      'Deleted Preset',
      `Removed "${existing.name}" (${existing.category})`,
      { persist: false }
    );
  }
  savePersistedState();
  if (matterBridge.isRunning()) {
    matterBridge.reconcileTopology(serverState.matter).catch(() => {});
  }
  res.json({
    ok: true,
    customPresets: serverState.customPresets,
  });
});

// ============================================================================
// Built-In Matter Bridge API Routes
// ============================================================================
app.get('/api/matter/status', async (_req, res) => {
  try {
    const status = await matterBridge.getStatus();
    res.json({
      ok: true,
      config: serverState.matter,
      status,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to inspect Matter bridge status',
    });
  }
});

app.post('/api/matter/config', async (req, res) => {
  try {
    const prevEnabled = serverState.matter.enabled;
    const prevExposedCount = serverState.matter.exposedPresets.length;

    const nextConfig = sanitizeMatterConfig(
      {
        enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : serverState.matter.enabled,
        port: req.body?.port !== undefined ? req.body.port : serverState.matter.port,
        exposedPresets:
          req.body?.exposedPresets !== undefined
            ? req.body.exposedPresets
            : serverState.matter.exposedPresets,
      },
      serverState.matter
    );

    // Filter exposed presets to existing strip IDs & preset IDs
    const validStripIds = new Set(serverState.strips.map((s) => s.id));
    const validPresetIds = new Set(getAllServerPresets().map((p) => p.id));
    nextConfig.exposedPresets = nextConfig.exposedPresets.filter(
      (entry) => validStripIds.has(entry.stripId) && validPresetIds.has(entry.presetId)
    );

    serverState.matter = nextConfig;
    serverState.updatedAt = Date.now();
    savePersistedState();

    const status = await matterBridge.applyConfig(serverState.matter);

    if (prevEnabled !== nextConfig.enabled) {
      recordActivityLog(
        'user',
        'system',
        nextConfig.enabled ? 'Enabled Matter Bridge' : 'Disabled Matter Bridge',
        nextConfig.enabled
          ? `Started Matter bridge on port ${nextConfig.port} (${status.exposedStripCount} strips, ${status.exposedPresetCount} presets)`
          : 'Stopped local Matter bridge'
      );
    } else if (prevExposedCount !== nextConfig.exposedPresets.length) {
      recordActivityLog(
        'user',
        'system',
        'Updated Matter Presets',
        `Exposing ${nextConfig.exposedPresets.length} ${nextConfig.exposedPresets.length === 1 ? 'preset' : 'presets'} to Matter`
      );
    }

    res.json({
      ok: true,
      config: serverState.matter,
      status,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update Matter configuration',
    });
  }
});

app.post('/api/matter/pairing-window', async (req, res) => {
  try {
    const durationSec = Number(req.body?.durationSec) || 300;
    const status = await matterBridge.openPairingWindow(durationSec);
    res.json({
      ok: true,
      config: serverState.matter,
      status,
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not open Matter pairing window',
    });
  }
});

app.post('/api/matter/reset', async (_req, res) => {
  try {
    const status = await matterBridge.factoryReset();
    res.json({
      ok: true,
      config: serverState.matter,
      status,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Could not reset Matter pairing state',
    });
  }
});

// ============================================================================
// In-App Self-Updater API Routes
// ============================================================================
app.get('/api/updates/status', (_req, res) => {
  res.json({
    ok: true,
    bootId: SERVER_BOOT_ID,
    update: selfUpdater.getStatus(),
  });
});

app.post('/api/updates/check', async (_req, res) => {
  try {
    const update = await selfUpdater.checkForUpdates();
    res.json({
      ok: true,
      bootId: SERVER_BOOT_ID,
      update,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Update check failed',
    });
  }
});

app.post('/api/updates/apply', (_req, res) => {
  const current = selfUpdater.getStatus();
  if (!current.supported) {
    res.status(400).json({
      ok: false,
      error: 'In-app updates are only available on local or Docker installations.',
    });
    return;
  }
  if (!current.configured) {
    res.status(400).json({
      ok: false,
      error: 'Update repository is not configured on this server.',
    });
    return;
  }
  if (
    current.stage === 'downloading' ||
    current.stage === 'installing' ||
    current.stage === 'building' ||
    current.stage === 'restarting'
  ) {
    res.status(202).json({
      ok: true,
      bootId: SERVER_BOOT_ID,
      update: current,
    });
    return;
  }

  void selfUpdater.applyUpdate(async () => {
    stopAllStripStreams(false, false);
    selfUpdater.stop();
    await matterBridge.stop();
  });

  res.status(202).json({
    ok: true,
    bootId: SERVER_BOOT_ID,
    update: selfUpdater.getStatus(),
  });
});

// ============================================================================
// Govee LAN UDP Control & Server-Side Continuous Streaming Routes
// ============================================================================

// Health check
app.get('/api/govee/health', (_req, res) => {
  const selected = getSelectedStrip();
  const selectedRt = stripRuntimes.get(selected.id);
  const anyStreaming = isAnyStripStreaming();
  res.json({
    ok: true,
    bootId: SERVER_BOOT_ID,
    udpPort: GOVEE_UDP_PORT,
    isCloudHosted,
    headlessStreaming: anyStreaming,
    isStreaming: Boolean(selectedRt?.timer),
    framesSent: selectedRt?.framesSent ?? 0,
    totalFramesSent: getTotalFramesSent(),
    headlessActiveRuleName: selectedRt?.activeRuleName ?? null,
    matterStateVersion,
    updateAvailable: selfUpdater.isUpdateAvailable(),
    stripStatuses: buildStripStatuses(),
  });
});

// Start continuous server-side Razer UDP streaming for a specific strip (other strips keep streaming!)
app.post('/api/govee/stream/start', async (req, res) => {
  const requestedId =
    typeof req.body?.stripId === 'string' && req.body.stripId.trim()
      ? req.body.stripId.trim().slice(0, 64)
      : serverState.selectedStripId;

  let strip = serverState.strips.find((s) => s.id === requestedId);
  if (!strip && typeof req.body?.stripId === 'string' && serverState.strips.length < MAX_STRIPS) {
    strip = createDefaultStrip({
      id: requestedId,
      name:
        typeof req.body?.stripName === 'string' && req.body.stripName.trim()
          ? req.body.stripName.trim().slice(0, 48)
          : `Light Strip ${serverState.strips.length + 1}`,
    });
    serverState.strips.push(strip);
  }
  if (!strip) {
    strip = getSelectedStrip();
  }

  const rt = getOrCreateRuntime(strip.id);

  if (typeof req.body?.stripName === 'string' && req.body.stripName.trim()) {
    strip.name = req.body.stripName.trim().slice(0, 48);
  }
  if (req.body?.device) {
    strip.device = sanitizeDeviceConfigStrict(req.body.device, strip.device);
  }
  if (Array.isArray(req.body?.layers) && req.body.layers.length > 0) {
    strip.layers = req.body.layers
      .slice(0, 16)
      .map((l: EffectLayer) => normalizeLayerColors(l));
  }
  if (typeof req.body?.masterBrightness === 'number' && Number.isFinite(req.body.masterBrightness)) {
    strip.masterBrightness = Math.max(5, Math.min(100, Math.round(req.body.masterBrightness)));
  }
  if (typeof req.body?.activePresetId === 'string' || req.body?.activePresetId === null) {
    strip.activePresetId =
      typeof req.body.activePresetId === 'string'
        ? req.body.activePresetId.slice(0, 64)
        : null;
  }
  if (typeof req.body?.comboStepIndex === 'number' && Number.isFinite(req.body.comboStepIndex)) {
    rt.comboPresetId = strip.activePresetId;
    rt.comboStepIndex = Math.max(0, Math.floor(req.body.comboStepIndex));
    strip.comboStepIndex = rt.comboStepIndex;
    rt.comboLastSwitchAt = Date.now();
  }

  const ip = validateTargetIp(strip.device.ip);
  if (!ip) {
    res.status(400).json({
      error: 'Enter a valid private LAN IPv4 address (192.168.x.x, 10.x.x.x, or 172.16-31.x.x).',
    });
    return;
  }

  const label =
    typeof req.body?.label === 'string' && req.body.label.trim()
      ? req.body.label.trim().slice(0, 60)
      : 'Live Studio Stream';

  const fadeInMinutes = Math.max(
    0,
    Math.min(180, Math.round(Number(req.body?.fadeInMinutes) || 0))
  );
  const fadeInConfig: ActiveFadeIn | null =
    fadeInMinutes > 0
      ? {
          startMs: Date.now(),
          endMs: Date.now() + fadeInMinutes * 60000,
          targetBrightness: 100,
          ruleName: label,
        }
      : null;
  if (fadeInConfig) {
    strip.masterBrightness = 100;
  }

  rt.framesSent = 0;
  const started = await startStripSceneStream(strip.id, label, true, fadeInConfig);
  if (!started) {
    res.status(400).json({ error: 'Unable to start server stream. Check IP and active layers.' });
    return;
  }

  recordActivityLog(
    'user',
    'stream',
    fadeInConfig ? 'Started Fade-In Stream' : 'Started LAN Stream',
    fadeInConfig
      ? `[${strip.name}] ${label} · Preset: "${resolvePresetName(strip.activePresetId)}" (${fadeInMinutes}m fade-in 0% → 100%) -> ${ip}`
      : `[${strip.name}] ${label} · Preset: "${resolvePresetName(strip.activePresetId)}" (${strip.masterBrightness}%) -> ${ip}`
  );

  res.json({
    ok: true,
    stripId: strip.id,
    ip,
    isStreaming: true,
    headlessStreaming: isAnyStripStreaming(),
    framesSent: rt.framesSent,
    stripStatuses: buildStripStatuses(),
  });
});

// Stop continuous server-side Razer UDP streaming for one strip (or all if all === true)
app.post('/api/govee/stream/stop', (req, res) => {
  if (req.body?.all === true) {
    stopAllStripStreams(true, true);
    recordActivityLog('user', 'stream', 'Stopped All LAN Streams', 'Stopped all continuous streams');
    res.json({
      ok: true,
      isStreaming: false,
      headlessStreaming: false,
      framesSent: 0,
      stripStatuses: buildStripStatuses(),
    });
    return;
  }

  const strip = getStripById(
    typeof req.body?.stripId === 'string' ? req.body.stripId : serverState.selectedStripId
  );
  const rt = stripRuntimes.get(strip.id);
  stopStripStream(strip.id, true, true);
  recordActivityLog(
    'user',
    'stream',
    'Stopped LAN Stream',
    `[${strip.name}] Stopped continuous stream to ${strip.device.ip}`
  );
  res.json({
    ok: true,
    stripId: strip.id,
    isStreaming: false,
    headlessStreaming: isAnyStripStreaming(),
    framesSent: rt?.framesSent ?? 0,
    stripStatuses: buildStripStatuses(),
  });
});

// Discover Govee devices on the local LAN via UDP multicast (239.255.255.250:4001 -> listen 4002)
app.post('/api/govee/discover', async (_req, res) => {
  const discovered = new Map<string, DiscoveredDevice>();
  const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  const finish = () => {
    try {
      listener.close();
    } catch {
      // ignore already closed
    }
    res.json({
      devices: Array.from(discovered.values()),
      scannedAt: Date.now(),
      isCloudHosted,
    });
  };

  let settled = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const safeFinish = () => {
    if (settled) return;
    settled = true;
    if (timeoutHandle) clearTimeout(timeoutHandle);
    finish();
  };

  timeoutHandle = setTimeout(safeFinish, 2200);

  listener.on('message', (msg, rinfo) => {
    try {
      const parsed = JSON.parse(msg.toString('utf8'));
      const data = parsed?.msg?.data;
      if (data && typeof data.ip === 'string' && isValidPrivateLanIp(data.ip)) {
        discovered.set(data.ip, {
          ip: data.ip,
          device: String(data.device || ''),
          sku: String(data.sku || 'Govee Device'),
          bleVersionHard: data.bleVersionHard ? String(data.bleVersionHard) : undefined,
          wifiVersionSoft: data.wifiVersionSoft ? String(data.wifiVersionSoft) : undefined,
        });
      } else if (rinfo.address && isValidPrivateLanIp(rinfo.address)) {
        discovered.set(rinfo.address, {
          ip: rinfo.address,
          device: 'unknown',
          sku: 'Govee LAN Device',
        });
      }
    } catch {
      // Ignore malformed UDP responses on the network
    }
  });

  listener.on('error', () => {
    safeFinish();
  });

  try {
    listener.bind(GOVEE_DISCOVERY_LISTEN_PORT, '0.0.0.0', () => {
      try {
        listener.addMembership(GOVEE_DISCOVERY_MULTICAST);
      } catch {
        // Ignore if environment restricts multicast group join
      }
      const scanMsg = Buffer.from(
        JSON.stringify({ msg: { cmd: 'scan', data: { account_topic: 'reserve' } } }),
        'utf8'
      );
      udpClient.send(scanMsg, GOVEE_DISCOVERY_SEND_PORT, GOVEE_DISCOVERY_MULTICAST, () => {
        setTimeout(() => {
          udpClient.send(scanMsg, GOVEE_DISCOVERY_SEND_PORT, GOVEE_DISCOVERY_MULTICAST, () => {});
        }, 350);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        timeoutHandle = setTimeout(safeFinish, 1700);
      });
    });
  } catch {
    safeFinish();
  }
});

// Query device live status via Govee LAN devStatus command (4003 -> reply on 4002)
app.post('/api/govee/dev-status', async (req, res) => {
  const ip = validateTargetIp(req.body?.ip);
  if (!ip) {
    res.status(400).json({
      reachable: false,
      error: 'Enter a valid private LAN IPv4 address (192.168.x.x, 10.x.x.x, or 172.16-31.x.x).',
    });
    return;
  }

  const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const done = (payload: Record<string, unknown>) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    try {
      listener.close();
    } catch {
      // ignore
    }
    res.json(payload);
  };

  timer = setTimeout(() => {
    done({
      reachable: false,
      isCloudHosted,
      error: isCloudHosted
        ? 'Cloud server cannot reach your private home LAN IP. Connect the Local LAN Bridge to communicate with your lights.'
        : 'Timed out waiting for Govee UDP reply on port 4002. Verify IP, power, and LAN Control.',
    });
  }, 1500);

  listener.on('message', (msg, rinfo) => {
    if (rinfo.address !== ip) return;
    try {
      const parsed = JSON.parse(msg.toString('utf8'));
      if (parsed?.msg?.cmd === 'devStatus' && parsed?.msg?.data) {
        const onOff = parsed.msg.data.onOff;
        const reportedBrightness = parsed.msg.data.brightness;
        const matching =
          typeof req.body?.stripId === 'string'
            ? serverState.strips.filter((s) => s.id === req.body.stripId)
            : serverState.strips.filter((s) => s.device.ip === ip);
        const now = Date.now();
        for (const s of matching) {
          const rt = getOrCreateRuntime(s.id);
          if (typeof onOff === 'number') {
            rt.isPoweredOn = onOff === 1;
          }
          if (
            typeof reportedBrightness === 'number' &&
            Number.isFinite(reportedBrightness) &&
            now - rt.lastHardwareBrightnessSentAt > 3000
          ) {
            rt.lastHardwareBrightness = Math.max(1, Math.min(100, Math.round(reportedBrightness)));
          }
        }
        done({
          reachable: true,
          ip,
          status: parsed.msg.data,
          stripStatuses: buildStripStatuses(),
        });
      }
    } catch {
      // ignore
    }
  });

  listener.on('error', (err) => {
    done({ reachable: false, error: err.message });
  });

  try {
    listener.bind(GOVEE_DISCOVERY_LISTEN_PORT, '0.0.0.0', () => {
      const payload = JSON.stringify({ msg: { cmd: 'devStatus', data: {} } });
      sendUdpPayload(ip, payload).catch((err) => {
        done({ reachable: false, error: err instanceof Error ? err.message : 'UDP send failed' });
      });
    });
  } catch (err) {
    done({ reachable: false, error: err instanceof Error ? err.message : 'Listener bind failed' });
  }
});

// Enable or disable Razer streaming mode (0xB1)
app.post('/api/govee/razer-mode', async (req, res) => {
  const ip = validateTargetIp(req.body?.ip);
  if (!ip) {
    res.status(400).json({
      error: 'Enter a valid private LAN IPv4 address (192.168.x.x, 10.x.x.x, or 172.16-31.x.x).',
    });
    return;
  }

  // Stop only the matching strip's headless stream (never unrelated strips)
  const matchingStrips =
    typeof req.body?.stripId === 'string'
      ? serverState.strips.filter((s) => s.id === req.body.stripId)
      : serverState.strips.filter((s) => s.device.ip === ip);
  for (const s of matchingStrips) {
    stopStripStream(s.id, false, true);
  }

  const enabled = Boolean(req.body?.enabled);
  const packet = buildRazerEnablePacket(enabled);
  const { pt, json } = wrapRazerCommand(packet);

  try {
    const bytesSent = await sendUdpPayload(ip, json);
    recordActivityLog(
      'user',
      'stream',
      enabled ? 'Enabled Razer Mode' : 'Disabled Razer Mode',
      `Sent Razer handshake (${enabled ? 'ON' : 'OFF'}) to ${ip}`
    );
    res.json({
      ok: true,
      ip,
      enabled,
      bytesSent,
      pt,
      hex: bytesToHex(packet),
      stripStatuses: buildStripStatuses(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'UDP transmission failed';
    recordActivityLog('system', 'error', 'Razer Command Failed', `${ip}: ${message}`);
    res.status(502).json({
      error: message,
    });
  }
});

// Standard Govee LAN power toggle
app.post('/api/govee/power', async (req, res) => {
  const ip = validateTargetIp(req.body?.ip);
  if (!ip) {
    res.status(400).json({
      error: 'Enter a valid private LAN IPv4 address (192.168.x.x, 10.x.x.x, or 172.16-31.x.x).',
    });
    return;
  }

  const on = Boolean(req.body?.on);
  const fadeInMinutes = on
    ? Math.max(0, Math.min(180, Math.round(Number(req.body?.fadeInMinutes) || 0)))
    : 0;
  const matchingStrips =
    typeof req.body?.stripId === 'string'
      ? serverState.strips.filter((s) => s.id === req.body.stripId)
      : serverState.strips.filter((s) => s.device.ip === ip);

  if (on && fadeInMinutes > 0 && matchingStrips.length > 0) {
    const startMs = Date.now();
    const endMs = startMs + fadeInMinutes * 60000;
    const label =
      typeof req.body?.label === 'string' && req.body.label.trim()
        ? req.body.label.trim().slice(0, 60)
        : 'Fade-In Turn On';
    try {
      const fadeConfig: ActiveFadeIn = {
        startMs,
        endMs,
        targetBrightness: 100,
        ruleName: label,
      };
      for (const s of matchingStrips) {
        if (!isCloudHosted && s.layers.length > 0) {
          await startStripSceneStream(s.id, label, false, fadeConfig);
        } else {
          await startHardwareBrightnessFadeIn(s, getOrCreateRuntime(s.id), startMs, endMs, label);
        }
      }
      recordActivityLog(
        'user',
        'power',
        'Started Fade-In Stream',
        `Started ${fadeInMinutes}m fade-in (0% → 100%) on ${ip}`
      );
      res.json({ ok: true, ip, on, fadeInMinutes, stripStatuses: buildStripStatuses() });
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'UDP transmission failed';
      recordActivityLog('system', 'error', 'Power Command Failed', `${ip}: ${message}`);
      res.status(502).json({ error: message });
      return;
    }
  }

  let wasStreaming = false;
  if (!on) {
    for (const s of matchingStrips) {
      if (stripRuntimes.get(s.id)?.timer) wasStreaming = true;
      stopStripStream(s.id, false, true);
    }
    if (wasStreaming) {
      // Exit Razer mode and pause briefly before power off so the strip stays off cleanly
      await sendUdpPayload(ip, wrapRazerCommand(buildRazerEnablePacket(false)).json).catch(() => {});
      await sleep(100);
    }
  } else {
    for (const s of matchingStrips) {
      const rt = stripRuntimes.get(s.id);
      if (rt?.hardwareFadeTimer) {
        clearInterval(rt.hardwareFadeTimer);
        rt.hardwareFadeTimer = null;
      }
    }
  }
  const json = buildPowerCommand(on);

  try {
    const bytesSent = await sendUdpPayload(ip, json);
    const now = Date.now();
    let startedStream = false;
    for (const s of matchingStrips) {
      const rt = getOrCreateRuntime(s.id);
      rt.isPoweredOn = on;
      rt.lastPowerCommandAt = now;
      if (on && !isCloudHosted && s.layers.length > 0 && !rt.timer) {
        // Power ON packet was just sent; wait for Govee controller wake-up before syncing brightness & enabling Razer mode
        const started = await startStripSceneStream(
          s.id,
          resolvePresetName(s.activePresetId),
          false,
          null,
          { skipPowerCommand: true, wakeDelayMs: 850 }
        );
        if (started) startedStream = true;
      } else if (on && !isCloudHosted && !rt.timer) {
        await sleep(250);
        const { hwLevel } = getHardwareAndFrameBrightness(
          getEffectiveStripBrightness(s, rt, Date.now(), false)
        );
        await syncStripHardwareBrightness(s, rt, hwLevel, { force: true });
      }
      notifyMatterStripState(s.id);
    }
    recordActivityLog(
      'user',
      'power',
      on ? 'Turned Lights On' : 'Turned Lights Off',
      `Sent Power ${on ? 'ON' : 'OFF'} to ${ip}${
        on && startedStream
          ? ' (started stream)'
          : !on && wasStreaming
            ? ' (stopped active stream)'
            : ''
      }`
    );
    res.json({ ok: true, ip, on, bytesSent, stripStatuses: buildStripStatuses() });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'UDP transmission failed';
    recordActivityLog('system', 'error', 'Power Command Failed', `${ip}: ${message}`);
    res.status(502).json({
      error: message,
    });
  }
});

// Standard Govee LAN brightness command
app.post('/api/govee/brightness', async (req, res) => {
  const ip = validateTargetIp(req.body?.ip);
  if (!ip) {
    res.status(400).json({
      error: 'Enter a valid private LAN IPv4 address (192.168.x.x, 10.x.x.x, or 172.16-31.x.x).',
    });
    return;
  }

  const rawLevel = Number(req.body?.level);
  if (!Number.isFinite(rawLevel)) {
    res.status(400).json({ error: 'Brightness level must be a finite number (1-100).' });
    return;
  }

  const level = Math.max(1, Math.min(100, Math.round(rawLevel)));
  const json = buildBrightnessCommand(level);
  try {
    const bytesSent = await sendUdpPayload(ip, json);
    const now = Date.now();
    for (const s of serverState.strips) {
      if (s.device.ip === ip) {
        const rt = getOrCreateRuntime(s.id);
        rt.lastHardwareBrightness = level;
        rt.lastHardwareBrightnessSentAt = now;
      }
    }
    recordActivityLog(
      'user',
      'scene',
      'Set Hardware Brightness',
      `Set hardware brightness to ${level}% on ${ip}`,
      { coalesceMs: 3000 }
    );
    res.json({ ok: true, ip, level, bytesSent });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'UDP transmission failed';
    recordActivityLog('system', 'error', 'Brightness Command Failed', `${ip}: ${message}`);
    res.status(502).json({
      error: message,
    });
  }
});

// Stream an RGB frame via Razer 0xB0 packet
app.post('/api/govee/frame', async (req, res) => {
  const ip = validateTargetIp(req.body?.ip);
  if (!ip) {
    res.status(400).json({
      error: 'Enter a valid private LAN IPv4 address (192.168.x.x, 10.x.x.x, or 172.16-31.x.x).',
    });
    return;
  }

  const rawColors = req.body?.colors;
  if (!Array.isArray(rawColors) || rawColors.length === 0 || rawColors.length > 200) {
    res.status(400).json({ error: 'Colors array must contain between 1 and 200 LED triplets.' });
    return;
  }

  const sanitizedColors: RGB[] = new Array(rawColors.length);
  for (let i = 0; i < rawColors.length; i++) {
    const item = rawColors[i];
    if (Array.isArray(item) && item.length === 3) {
      sanitizedColors[i] = {
        r: Math.max(0, Math.min(255, Math.round(Number(item[0]) || 0))),
        g: Math.max(0, Math.min(255, Math.round(Number(item[1]) || 0))),
        b: Math.max(0, Math.min(255, Math.round(Number(item[2]) || 0))),
      };
    } else if (item && typeof item === 'object') {
      sanitizedColors[i] = {
        r: Math.max(0, Math.min(255, Math.round(Number(item.r) || 0))),
        g: Math.max(0, Math.min(255, Math.round(Number(item.g) || 0))),
        b: Math.max(0, Math.min(255, Math.round(Number(item.b) || 0))),
      };
    } else {
      sanitizedColors[i] = { r: 0, g: 0, b: 0 };
    }
  }

  const gradient = Boolean(req.body?.gradient);
  const packet = buildRazerFramePacket(sanitizedColors, gradient);
  const { pt, json } = wrapRazerCommand(packet);

  try {
    const bytesSent = await sendUdpPayload(ip, json);
    res.json({
      ok: true,
      bytesSent,
      ledCount: sanitizedColors.length,
      pt,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'UDP frame send failed',
    });
  }
});

function resolveStaticDistDir(): string {
  const candidates = [
    process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : null,
    path.resolve(__dirname, 'dist'),
    path.resolve(path.dirname(process.execPath), 'dist'),
    path.resolve(path.dirname(process.execPath), 'resources', 'dist'),
    path.resolve(path.dirname(process.execPath), '..', 'Resources', 'dist'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0] || path.resolve(__dirname, 'dist');
}

async function startServer() {
  const distDir = resolveStaticDistDir();
  const bindHost = process.env.HOST || '0.0.0.0';
  const server = http.createServer(app);

  if (!isProd) {
    const vitePkg = 'vite';
    const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkg);
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server },
        ...(hmrDisabled ? { watch: null } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    console.log(`[Eave Studio] Serving static UI from ${distDir}`);
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (base === 'sw.js' || base === 'registerSW.js' || base === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found' });
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    console.warn(`[Eave Studio] Static dist directory not found at ${distDir}`);
  }

  server.listen(PORT, bindHost, () => {
    console.log(`Eave Studio server listening on http://${bindHost}:${PORT}`);
  });
  server.on('error', (err) => {
    console.error('[Eave Studio] HTTP server error:', err);
    process.exit(1);
  });
  let shuttingDown = false;
  const handleShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Eave Studio] Received ${signal}, shutting down cleanly...`);
    try {
      stopAllStripStreams(false, false);
      await matterBridge.stop();
    } catch {
      // ignore
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2500);
  };

  process.once('SIGINT', () => {
    void handleShutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void handleShutdown('SIGTERM');
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
