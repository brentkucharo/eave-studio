import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { LightingEngine } from './src/engine/effectsEngine.ts';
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
import { BUILTIN_PRESETS, DEFAULT_COLOR_PALETTE } from './src/engine/presets.ts';
import { resolveRuleTimeForDate } from './src/engine/solarCalc.ts';
import type {
  ColorSwatch,
  DeviceConfig,
  DiscoveredDevice,
  EffectLayer,
  RGB,
  ScheduleConfig,
  ScheduleRule,
  ScenePreset,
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

// Bounded JSON body limit (enough for schedule + custom presets sync)
app.use(express.json({ limit: '256kb' }));

// Persistent data directory (mounted as /app/data in Docker)
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STATE_FILE = path.resolve(DATA_DIR, 'eave-state.json');

interface PersistedServerState {
  schedule: ScheduleConfig | null;
  device: DeviceConfig | null;
  layers: EffectLayer[];
  masterBrightness: number;
  activePresetId: string | null;
  customPresets: ScenePreset[];
  colorPalette: ColorSwatch[];
  isStreaming: boolean;
  updatedAt: number;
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
    const hex = rawHex.toUpperCase();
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

let serverState: PersistedServerState = {
  schedule: null,
  device: {
    ip: '192.168.1.50',
    port: GOVEE_UDP_PORT,
    kitId: 'h805b-100',
    ledCount: 72,
    razerOutputCount: 72,
    gradientMode: true,
    fps: 20,
    reverseOrder: false,
  },
  layers: defaultPreset.layers,
  masterBrightness: defaultPreset.masterBrightness,
  activePresetId: defaultPreset.id,
  customPresets: [],
  colorPalette: DEFAULT_COLOR_PALETTE.map((sw) => ({ ...sw })),
  isStreaming: false,
  updatedAt: 0,
};

function loadPersistedState(): void {
  try {
    if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const loadedPalette = sanitizeColorPalette(parsed.colorPalette);
      serverState = {
        schedule: parsed.schedule ?? null,
        device: parsed.device ?? serverState.device,
        layers:
          Array.isArray(parsed.layers) && parsed.layers.length > 0
            ? parsed.layers
            : serverState.layers,
        masterBrightness:
          typeof parsed.masterBrightness === 'number'
            ? parsed.masterBrightness
            : serverState.masterBrightness,
        activePresetId:
          typeof parsed.activePresetId === 'string' || parsed.activePresetId === null
            ? parsed.activePresetId
            : serverState.activePresetId,
        customPresets: Array.isArray(parsed.customPresets) ? parsed.customPresets : [],
        colorPalette: loadedPalette ?? serverState.colorPalette,
        isStreaming: Boolean(parsed.isStreaming),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
      console.log('[Eave Studio] Loaded persisted state from', STATE_FILE);
    }
  } catch (err) {
    console.warn('[Eave Studio] Could not load persisted state:', err instanceof Error ? err.message : err);
  }
}

function savePersistedState(): void {
  try {
    if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(serverState, null, 2), 'utf8');
  } catch (err) {
    console.warn('[Eave Studio] Could not persist state:', err instanceof Error ? err.message : err);
  }
}

loadPersistedState();

// Shared UDPv4 socket for low-overhead frame streaming
const udpClient = dgram.createSocket('udp4');
udpClient.on('error', (err) => {
  console.error('[Govee UDP] Socket error:', err.message);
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
// Continuous Server-Side Lighting Stream & Scheduler (runs 24/7 in Docker/Local)
// ============================================================================
const headlessEngine = new LightingEngine();
let headlessTimer: ReturnType<typeof setInterval> | null = null;
let headlessFps = 20;
let headlessFramesSent = 0;
let headlessActiveRuleName: string | null = null;
let headlessComboPresetId: string | null = null;
let headlessComboStepIndex = 0;
let headlessComboLastSwitchAt = 0;
let lastScheduleEvent: { ruleName: string; action: string; triggeredAt: number } | null = null;
const triggeredMinuteKeys = new Set<string>();

function isComboPreset(preset: ScenePreset | null | undefined): boolean {
  return Boolean(
    preset && Array.isArray(preset.comboPresetIds) && preset.comboPresetIds.length >= 2
  );
}

function getAllServerPresets(): ScenePreset[] {
  return [...BUILTIN_PRESETS, ...serverState.customPresets];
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

function syncHeadlessComboStep(now: number, forceInit = false): void {
  const activeId = serverState.activePresetId;
  if (!activeId) {
    headlessComboPresetId = null;
    return;
  }

  const activePreset = getAllServerPresets().find((p) => p.id === activeId);
  if (!activePreset || !isComboPreset(activePreset)) {
    headlessComboPresetId = null;
    return;
  }

  const resolved = resolveServerComboPresets(activePreset);
  if (resolved.length < 2) {
    headlessComboPresetId = null;
    return;
  }

  const intervalMs = Math.max(5, Math.min(86400, Number(activePreset.comboIntervalSec) || 60)) * 1000;

  const switchedCombo = headlessComboPresetId !== activePreset.id;
  if (forceInit || switchedCombo) {
    headlessComboPresetId = activePreset.id;
    headlessComboStepIndex = switchedCombo ? 0 : headlessComboStepIndex % resolved.length;
    const target = resolved[headlessComboStepIndex];
    serverState.layers = target.layers;
    serverState.masterBrightness = target.masterBrightness;
    headlessComboLastSwitchAt = now;
    headlessEngine.reset();
    return;
  }

  if (now - headlessComboLastSwitchAt >= intervalMs) {
    let nextIdx: number;
    if (activePreset.comboShuffle && resolved.length > 1) {
      nextIdx = Math.floor(Math.random() * (resolved.length - 1));
      if (nextIdx >= headlessComboStepIndex) nextIdx += 1;
    } else {
      nextIdx = (headlessComboStepIndex + 1) % resolved.length;
    }
    headlessComboStepIndex = nextIdx;
    headlessComboLastSwitchAt = now;
    const target = resolved[nextIdx];
    serverState.layers = target.layers;
    serverState.masterBrightness = target.masterBrightness;
    headlessEngine.reset();
    console.log(
      `[Combo Rotation] "${activePreset.name}" -> "${target.name}" (${nextIdx + 1}/${resolved.length})`
    );
  }
}

function stopHeadlessStream(sendDisablePacket = false, persistStop = true): void {
  if (headlessTimer) {
    clearInterval(headlessTimer);
    headlessTimer = null;
  }
  headlessActiveRuleName = null;
  headlessComboPresetId = null;
  if (persistStop && serverState.isStreaming) {
    serverState.isStreaming = false;
    serverState.updatedAt = Date.now();
    savePersistedState();
  }
  if (sendDisablePacket && serverState.device && isValidPrivateLanIp(serverState.device.ip)) {
    const pkt = buildRazerEnablePacket(false);
    const { json } = wrapRazerCommand(pkt);
    sendUdpPayload(serverState.device.ip, json).catch(() => {});
  }
}

function attachHeadlessInterval(): void {
  if (headlessTimer) {
    clearInterval(headlessTimer);
    headlessTimer = null;
  }
  const dev = serverState.device;
  const fps = Math.max(5, Math.min(30, Number(dev?.fps) || 20));
  headlessFps = fps;
  const intervalMs = Math.max(33, Math.round(1000 / fps));
  let lastTs = Date.now();

  headlessTimer = setInterval(() => {
    const now = Date.now();
    syncHeadlessComboStep(now, false);

    const currentDev = serverState.device;
    const currentLayers = serverState.layers;
    if (!currentDev || !isValidPrivateLanIp(currentDev.ip) || currentLayers.length === 0) {
      return;
    }

    const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;

    const frame = headlessEngine.step(
      dt,
      currentDev.ledCount,
      currentLayers,
      serverState.masterBrightness
    );
    const resampled = resampleLedArray(
      frame,
      currentDev.razerOutputCount,
      currentDev.reverseOrder
    );
    const pkt = buildRazerFramePacket(resampled, currentDev.gradientMode);
    sendUdpPayload(currentDev.ip, wrapRazerCommand(pkt).json)
      .then(() => {
        headlessFramesSent++;
      })
      .catch(() => {});
  }, intervalMs);
}

async function startHeadlessSceneStream(
  ruleName: string,
  resetEngine = true
): Promise<boolean> {
  const device = serverState.device;
  // Ensure combo preset initializes its active step layers before starting
  syncHeadlessComboStep(Date.now(), resetEngine);

  const layers = serverState.layers;
  if (!device || !isValidPrivateLanIp(device.ip) || layers.length === 0) return false;

  stopHeadlessStream(false, false);
  if (resetEngine) {
    headlessEngine.reset();
  }
  // Re-bind combo tracking after stopHeadlessStream cleared headlessComboPresetId
  syncHeadlessComboStep(Date.now(), false);

  headlessActiveRuleName = ruleName;
  serverState.isStreaming = true;
  serverState.updatedAt = Date.now();
  savePersistedState();

  // Power on and enable Razer mode
  await sendUdpPayload(device.ip, buildPowerCommand(true)).catch(() => {});
  const enablePkt = buildRazerEnablePacket(true);
  await sendUdpPayload(device.ip, wrapRazerCommand(enablePkt).json).catch(() => {});

  attachHeadlessInterval();

  console.log(
    `[Server Stream] Streaming "${ruleName}" -> ${device.ip}:4003 (${headlessFps} FPS, ${device.ledCount} LEDs)`
  );
  return true;
}

// Auto-resume server stream on container boot if it was active when stopped
if (
  !isCloudHosted &&
  serverState.isStreaming &&
  serverState.device &&
  isValidPrivateLanIp(serverState.device.ip) &&
  serverState.layers.length > 0
) {
  setTimeout(() => {
    startHeadlessSceneStream('Resumed Server Stream', true).catch(() => {});
  }, 800);
}

async function executeScheduledRuleHeadless(rule: ScheduleRule): Promise<void> {
  const device = serverState.device;
  if (!device || !isValidPrivateLanIp(device.ip)) return;

  lastScheduleEvent = {
    ruleName: rule.name,
    action: rule.action,
    triggeredAt: Date.now(),
  };

  if (rule.action === 'turn_off') {
    stopHeadlessStream(true, true);
    await sendUdpPayload(device.ip, buildPowerCommand(false)).catch(() => {});
    console.log(`[Scheduler] Executed "${rule.name}" -> Turned OFF ${device.ip}`);
    return;
  }

  if (rule.action === 'turn_on') {
    stopHeadlessStream(true, true);
    await sendUdpPayload(device.ip, buildPowerCommand(true)).catch(() => {});
    console.log(`[Scheduler] Executed "${rule.name}" -> Turned ON ${device.ip}`);
    return;
  }

  if (rule.action === 'start_scene') {
    const allPresets = getAllServerPresets();
    const preset =
      rule.presetId !== 'current'
        ? allPresets.find((p) => p.id === rule.presetId)
        : null;
    if (preset) {
      serverState.activePresetId = preset.id;
      if (isComboPreset(preset)) {
        headlessComboPresetId = null;
        headlessComboStepIndex = 0;
        const resolved = resolveServerComboPresets(preset);
        if (resolved.length > 0) {
          serverState.layers = resolved[0].layers;
          serverState.masterBrightness = resolved[0].masterBrightness;
        } else if (preset.layers.length > 0) {
          serverState.layers = preset.layers;
          serverState.masterBrightness = preset.masterBrightness;
        }
      } else {
        serverState.layers = preset.layers;
        serverState.masterBrightness = preset.masterBrightness;
      }
    }
    await startHeadlessSceneStream(rule.name, true);
  }
}

// Evaluate schedule every 10 seconds when running locally or in Docker
if (!isCloudHosted) {
  setInterval(() => {
    const sched = serverState.schedule;
    if (!sched || !sched.enabled || !Array.isArray(sched.rules)) return;

    const now = new Date();
    const dow = now.getDay();
    const currentMinuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;

    // Keep deduplication set small
    if (triggeredMinuteKeys.size > 200) {
      triggeredMinuteKeys.clear();
    }

    for (const rule of sched.rules) {
      if (!rule.enabled) continue;
      if (!Array.isArray(rule.daysOfWeek) || !rule.daysOfWeek.includes(dow)) continue;

      const resolved = resolveRuleTimeForDate(rule, now, sched.location);
      if (!resolved) continue;

      if (
        resolved.getHours() === now.getHours() &&
        resolved.getMinutes() === now.getMinutes()
      ) {
        const key = `${rule.id}@${currentMinuteKey}`;
        if (!triggeredMinuteKeys.has(key)) {
          triggeredMinuteKeys.add(key);
          executeScheduledRuleHeadless(rule).catch((err) => {
            console.error('[Scheduler] Execution error:', err);
          });
        }
      }
    }
  }, 10000);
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
  };
}

function sanitizeDeviceConfig(rawDevice: unknown, fallback: DeviceConfig | null): DeviceConfig | null {
  if (!rawDevice || typeof rawDevice !== 'object') return fallback;
  const d = rawDevice as Record<string, unknown>;
  return {
    ip: typeof d.ip === 'string' ? d.ip.trim().slice(0, 32) : fallback?.ip || '192.168.1.50',
    port: GOVEE_UDP_PORT,
    kitId: typeof d.kitId === 'string' ? d.kitId.slice(0, 32) : fallback?.kitId || 'h805b-100',
    ledCount: Math.max(12, Math.min(200, Math.round(Number(d.ledCount) || 72))),
    razerOutputCount: Math.max(
      1,
      Math.min(200, Math.round(Number(d.razerOutputCount) || 72))
    ),
    gradientMode: Boolean(d.gradientMode),
    fps: Math.max(5, Math.min(30, Math.round(Number(d.fps) || 20))),
    reverseOrder: Boolean(d.reverseOrder),
  };
}

function sanitizeCustomPreset(raw: unknown): ScenePreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as ScenePreset;
  if (typeof p.id !== 'string' || !p.id.trim() || typeof p.name !== 'string') return null;

  const rawComboIds = Array.isArray(p.comboPresetIds)
    ? p.comboPresetIds
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim().slice(0, 64))
        .slice(0, 32)
    : [];

  const isCombo = rawComboIds.length >= 2;
  const validLayers = Array.isArray(p.layers) ? p.layers.slice(0, 16) : [];

  if (!isCombo && validLayers.length === 0) {
    return null;
  }

  const base: ScenePreset = {
    id: p.id.trim().slice(0, 64),
    name: p.name.trim().slice(0, 60) || (isCombo ? 'Preset Combo' : 'Custom Preset'),
    category: isCombo ? 'Combo' : 'Custom',
    description: typeof p.description === 'string' ? p.description.slice(0, 160) : '',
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
// Schedule, Global Presets & Persistence API Routes
// ============================================================================
app.get('/api/schedule/state', (_req, res) => {
  res.json({
    ok: true,
    isCloudHosted,
    serverTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    serverTime: new Date().toISOString(),
    headlessStreaming: Boolean(headlessTimer),
    isStreaming: Boolean(headlessTimer),
    framesSent: headlessFramesSent,
    headlessActiveRuleName,
    lastScheduleEvent,
    persisted: serverState.updatedAt > 0,
    state: serverState,
  });
});

app.post('/api/schedule/sync', (req, res) => {
  const schedule = req.body?.schedule
    ? sanitizeScheduleConfig(req.body.schedule)
    : serverState.schedule;
  if (req.body?.schedule && !schedule) {
    res.status(400).json({ error: 'Invalid schedule configuration or coordinates.' });
    return;
  }

  const device = sanitizeDeviceConfig(req.body?.device, serverState.device);
  const nextLayers =
    Array.isArray(req.body?.layers) && req.body.layers.length > 0
      ? req.body.layers.slice(0, 16)
      : serverState.layers;

  const nextCustomPresets = Array.isArray(req.body?.customPresets)
    ? mergeCustomPresets(serverState.customPresets, req.body.customPresets)
    : serverState.customPresets;

  const incomingPalette = sanitizeColorPalette(req.body?.colorPalette);

  const prevActivePresetId = serverState.activePresetId;
  const nextActivePresetId =
    typeof req.body?.activePresetId === 'string' || req.body?.activePresetId === null
      ? req.body.activePresetId
      : serverState.activePresetId;

  serverState = {
    ...serverState,
    schedule,
    device,
    layers: nextLayers,
    masterBrightness:
      typeof req.body?.masterBrightness === 'number'
        ? Math.max(5, Math.min(100, Math.round(req.body.masterBrightness)))
        : serverState.masterBrightness,
    activePresetId: nextActivePresetId,
    customPresets: nextCustomPresets,
    colorPalette: incomingPalette ?? serverState.colorPalette,
    updatedAt: Date.now(),
  };

  // Keep headless combo timer aligned when browser switches combo or advances step
  if (typeof req.body?.comboStepIndex === 'number' && Number.isFinite(req.body.comboStepIndex)) {
    const incomingStep = Math.max(0, Math.floor(req.body.comboStepIndex));
    if (
      nextActivePresetId !== prevActivePresetId ||
      incomingStep !== headlessComboStepIndex
    ) {
      headlessComboPresetId = nextActivePresetId;
      headlessComboStepIndex = incomingStep;
      headlessComboLastSwitchAt = Date.now();
    }
  } else if (nextActivePresetId !== prevActivePresetId) {
    headlessComboPresetId = null;
    headlessComboStepIndex = 0;
  }

  if (req.body?.resetEngine === true) {
    headlessEngine.reset();
  }

  // If server stream is currently active and FPS changed, update interval timing smoothly
  if (headlessTimer && device && device.fps !== headlessFps) {
    attachHeadlessInterval();
  }

  savePersistedState();
  res.json({
    ok: true,
    updatedAt: serverState.updatedAt,
    headlessStreaming: Boolean(headlessTimer),
    isStreaming: Boolean(headlessTimer),
    framesSent: headlessFramesSent,
    customPresets: serverState.customPresets,
    colorPalette: serverState.colorPalette,
  });
});

app.post('/api/schedule/stop-headless', (_req, res) => {
  stopHeadlessStream(true, true);
  res.json({ ok: true, headlessStreaming: false, isStreaming: false });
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
  serverState.customPresets = mergeCustomPresets(serverState.customPresets, [sanitized]);
  serverState.updatedAt = Date.now();
  savePersistedState();
  res.json({
    ok: true,
    customPresets: serverState.customPresets,
  });
});

app.delete('/api/presets/:id', (req, res) => {
  const targetId = String(req.params.id || '').trim();
  serverState.customPresets = serverState.customPresets.filter((p) => p.id !== targetId);
  serverState.updatedAt = Date.now();
  savePersistedState();
  res.json({
    ok: true,
    customPresets: serverState.customPresets,
  });
});

// ============================================================================
// Govee LAN UDP Control & Server-Side Continuous Streaming Routes
// ============================================================================

// Health check
app.get('/api/govee/health', (_req, res) => {
  res.json({
    ok: true,
    udpPort: GOVEE_UDP_PORT,
    isCloudHosted,
    headlessStreaming: Boolean(headlessTimer),
    isStreaming: Boolean(headlessTimer),
    framesSent: headlessFramesSent,
    headlessActiveRuleName,
  });
});

// Start continuous server-side Razer UDP streaming (continues running when browser tab is closed)
app.post('/api/govee/stream/start', async (req, res) => {
  if (req.body?.device) {
    serverState.device = sanitizeDeviceConfig(req.body.device, serverState.device);
  }
  if (Array.isArray(req.body?.layers) && req.body.layers.length > 0) {
    serverState.layers = req.body.layers.slice(0, 16);
  }
  if (typeof req.body?.masterBrightness === 'number') {
    serverState.masterBrightness = Math.max(
      5,
      Math.min(100, Math.round(req.body.masterBrightness))
    );
  }
  if (typeof req.body?.activePresetId === 'string' || req.body?.activePresetId === null) {
    serverState.activePresetId = req.body.activePresetId;
  }
  if (typeof req.body?.comboStepIndex === 'number' && Number.isFinite(req.body.comboStepIndex)) {
    headlessComboPresetId = serverState.activePresetId;
    headlessComboStepIndex = Math.max(0, Math.floor(req.body.comboStepIndex));
    headlessComboLastSwitchAt = Date.now();
  }

  const ip = validateTargetIp(serverState.device?.ip);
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

  headlessFramesSent = 0;
  const started = await startHeadlessSceneStream(label, true);
  if (!started) {
    res.status(400).json({ error: 'Unable to start server stream. Check IP and active layers.' });
    return;
  }

  res.json({
    ok: true,
    ip,
    isStreaming: true,
    headlessStreaming: true,
    framesSent: headlessFramesSent,
  });
});

// Stop continuous server-side Razer UDP streaming
app.post('/api/govee/stream/stop', (_req, res) => {
  stopHeadlessStream(true, true);
  res.json({
    ok: true,
    isStreaming: false,
    headlessStreaming: false,
    framesSent: headlessFramesSent,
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
        done({ reachable: true, ip, status: parsed.msg.data });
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

  // Stop any headless scheduled stream if user takes manual control
  stopHeadlessStream(false);

  const enabled = Boolean(req.body?.enabled);
  const packet = buildRazerEnablePacket(enabled);
  const { pt, json } = wrapRazerCommand(packet);

  try {
    const bytesSent = await sendUdpPayload(ip, json);
    res.json({
      ok: true,
      ip,
      enabled,
      bytesSent,
      pt,
      hex: bytesToHex(packet),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'UDP transmission failed',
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
  if (!on) stopHeadlessStream(false);
  const json = buildPowerCommand(on);

  try {
    const bytesSent = await sendUdpPayload(ip, json);
    res.json({ ok: true, ip, on, bytesSent });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'UDP transmission failed',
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

  const json = buildBrightnessCommand(rawLevel);
  try {
    const bytesSent = await sendUdpPayload(ip, json);
    res.json({ ok: true, ip, level: Math.max(1, Math.min(100, Math.round(rawLevel))), bytesSent });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'UDP transmission failed',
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

  if (!isProd) {
    const vitePkg = 'vite';
    const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkg);
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    console.log(`[Eave Studio] Serving static UI from ${distDir}`);
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    console.warn(`[Eave Studio] Static dist directory not found at ${distDir}`);
  }

  const server = app.listen(PORT, bindHost, () => {
    console.log(`Eave Studio server listening on http://${bindHost}:${PORT}`);
  });
  server.on('error', (err) => {
    console.error('[Eave Studio] HTTP server error:', err);
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
