import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  CalendarClock,
  Check,
  ChevronDown,
  Home,
  LayoutGrid,
  Lock,
  Pause,
  Pencil,
  Play,
  Power,
  Radio,
  RefreshCw,
  Repeat,
  ScrollText,
  Settings,
  SkipForward,
  SlidersHorizontal,
  Sun,
  Terminal,
  Waypoints,
  Wifi,
  Zap,
} from 'lucide-react';
import { ActivityLogPanel } from './components/ActivityLogPanel';
import { HomeDashboard } from './components/HomeDashboard';
import { LanBridgePanel } from './components/LanBridgePanel';
import { LayerInspector } from './components/LayerInspector';
import { LayerStackPanel } from './components/LayerStackPanel';
import { MatterSettingsPanel } from './components/MatterSettingsPanel';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PresetsPanel } from './components/PresetsPanel';
import { ProtocolInspectorPanel } from './components/ProtocolInspectorPanel';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RooflinePreview } from './components/RooflinePreview';
import { SchedulePanel } from './components/SchedulePanel';
import { UpdatesPanel } from './components/UpdatesPanel';
import { normalizeLayerColors, sanitizeHexColor } from './engine/colorHsv';
import {
  createLayer,
  EFFECT_DEFINITIONS,
  LightingEngine,
} from './engine/effectsEngine';
import {
  buildRazerEnablePacket,
  buildRazerFramePacket,
  bytesToHex,
  GOVEE_UDP_PORT,
  isValidPrivateLanIp,
  resampleLedArray,
  wrapRazerCommand,
} from './engine/goveeProtocol';
import {
  BUILTIN_PRESET_IDS,
  BUILTIN_PRESETS,
  DEFAULT_COLOR_PALETTE,
  getBuiltinPresetById,
  HARDWARE_KITS,
  mergePresetsWithBuiltins,
} from './engine/presets';
import {
  calculateSolarBrightness,
  computeFadeInBrightness,
  DEFAULT_SOLAR_BRIGHTNESS,
  getRuleFadeInMinutes,
  isStripAffectedBySolarBrightness,
  normalizeSolarBrightness,
  resolveRuleStartTimeForDate,
} from './engine/solarCalc';
import type {
  AppUpdateStatus,
  ColorSwatch,
  DeviceConfig,
  DiscoveredDevice,
  EffectLayer,
  EffectParams,
  EffectType,
  LightStrip,
  MatterBridgeStatus,
  MatterConfig,
  PacketSnapshot,
  PreviewMode,
  PreviewSkyMode,
  RGB,
  ScenePreset,
  ScheduleConfig,
  ScheduleRule,
  StripPreviewSettings,
  StripRuntimeStatus,
} from './types/lighting';

type ActiveTab =
  | 'home'
  | 'studio'
  | 'presets'
  | 'schedule'
  | 'lan'
  | 'matter'
  | 'updates'
  | 'logs'
  | 'protocol';
type SettingsSubTab = 'lan' | 'matter' | 'updates' | 'logs' | 'protocol';

const STORAGE_DEVICE_KEY = 'eave-studio:device-config:v1';
const STORAGE_STRIPS_KEY = 'eave-studio:light-strips:v2';
const STORAGE_SELECTED_STRIP_KEY = 'eave-studio:selected-strip-id:v2';
const STORAGE_CUSTOM_PRESETS_KEY = 'eave-studio:custom-presets:v1';
const STORAGE_SCHEDULE_KEY = 'eave-studio:schedule-config:v1';
const STORAGE_PALETTE_KEY = 'eave-studio:color-palette:v1';

const DEFAULT_STRIP_ID = 'strip-main';

const DEFAULT_SCHEDULE: ScheduleConfig = {
  enabled: false,
  location: {
    label: 'Los Angeles, CA',
    latitude: 34.0522,
    longitude: -118.2437,
  },
  rules: [
    {
      id: 'rule-sunset-twinkle',
      name: 'Evening Starlight',
      enabled: true,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      triggerType: 'before_sunset',
      offsetMinutes: 15,
      fixedTime: '18:00',
      action: 'start_scene',
      presetId: 'starlight-eave-twinkle',
      targetStripIds: [],
    },
    {
      id: 'rule-night-off',
      name: 'Nighttime Shutoff',
      enabled: true,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      triggerType: 'fixed_time',
      offsetMinutes: 0,
      fixedTime: '23:00',
      action: 'turn_off',
      presetId: 'current',
      targetStripIds: [],
    },
  ],
  solarBrightness: { ...DEFAULT_SOLAR_BRIGHTNESS },
};

const DEFAULT_DEVICE: DeviceConfig = {
  ip: '192.168.1.50',
  port: GOVEE_UDP_PORT,
  kitId: 'h805b-100',
  ledCount: 72,
  razerOutputCount: 72,
  gradientMode: true,
  fps: 20,
  reverseOrder: false,
};

function cloneLayers(layers: EffectLayer[]): EffectLayer[] {
  return layers.map((l) =>
    normalizeLayerColors({
      ...l,
      params: {
        ...l.params,
        puckColors: l.params.puckColors ? { ...l.params.puckColors } : {},
      },
    })
  );
}

function isComboPreset(preset: ScenePreset | null | undefined): boolean {
  return Boolean(
    preset && Array.isArray(preset.comboPresetIds) && preset.comboPresetIds.length >= 2
  );
}

function resolveComboPresets(combo: ScenePreset, all: ScenePreset[]): ScenePreset[] {
  if (!isComboPreset(combo) || !combo.comboPresetIds) return [];
  const byId = new Map(all.map((p) => [p.id, p]));
  const resolved: ScenePreset[] = [];
  for (const id of combo.comboPresetIds) {
    const match = byId.get(id);
    if (match && !isComboPreset(match) && match.layers.length > 0) {
      resolved.push(match);
    }
  }
  return resolved;
}

function sanitizeClientDevice(raw: unknown): DeviceConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_DEVICE };
  const parsed = raw as Partial<DeviceConfig>;
  return {
    ...DEFAULT_DEVICE,
    ...parsed,
    ip: typeof parsed.ip === 'string' ? parsed.ip : DEFAULT_DEVICE.ip,
    port: GOVEE_UDP_PORT,
    kitId: typeof parsed.kitId === 'string' && parsed.kitId ? parsed.kitId : DEFAULT_DEVICE.kitId,
    ledCount: Math.max(1, Math.min(255, Math.round(Number(parsed.ledCount) || 72))),
    razerOutputCount: Math.max(
      1,
      Math.min(255, Math.round(Number(parsed.razerOutputCount) || 72))
    ),
    gradientMode:
      typeof parsed.gradientMode === 'boolean' ? parsed.gradientMode : DEFAULT_DEVICE.gradientMode,
    fps: Math.max(5, Math.min(30, Math.round(Number(parsed.fps) || 20))),
    reverseOrder: Boolean(parsed.reverseOrder),
  };
}

function loadLegacyDevice(): DeviceConfig {
  try {
    const raw = localStorage.getItem(STORAGE_DEVICE_KEY);
    if (!raw) return { ...DEFAULT_DEVICE };
    return sanitizeClientDevice(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DEVICE };
  }
}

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

function loadLegacyPreviewThrow(): number {
  try {
    const raw = localStorage.getItem('eave-studio:preview-throw:v1');
    if (!raw) return DEFAULT_PREVIEW_SETTINGS.beamThrow;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(60, Math.min(220, Math.round(parsed)));
    }
  } catch {
    // ignore
  }
  return DEFAULT_PREVIEW_SETTINGS.beamThrow;
}

function sanitizeClientPreviewSettings(
  raw: unknown,
  fallback: StripPreviewSettings = DEFAULT_PREVIEW_SETTINGS
): StripPreviewSettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const obj = raw as Partial<StripPreviewSettings>;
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

function createInitialStrip(overrides?: Partial<LightStrip>): LightStrip {
  const defaultPreset = BUILTIN_PRESETS[0];
  const fallbackPreview: StripPreviewSettings = {
    ...DEFAULT_PREVIEW_SETTINGS,
    beamThrow: loadLegacyPreviewThrow(),
  };
  return {
    id: overrides?.id || DEFAULT_STRIP_ID,
    name: overrides?.name || 'Main Roofline',
    device: sanitizeClientDevice(overrides?.device || DEFAULT_DEVICE),
    layers:
      Array.isArray(overrides?.layers) && overrides.layers.length > 0
        ? cloneLayers(overrides.layers)
        : cloneLayers(defaultPreset.layers),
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
    previewSettings: sanitizeClientPreviewSettings(overrides?.previewSettings, fallbackPreview),
  };
}

function loadSavedStrips(): LightStrip[] {
  try {
    const raw = localStorage.getItem(STORAGE_STRIPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const result: LightStrip[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < parsed.length && result.length < 16; i++) {
          const item = parsed[i];
          if (!item || typeof item !== 'object') continue;
          const id =
            typeof item.id === 'string' && item.id.trim()
              ? item.id.trim()
              : i === 0
                ? DEFAULT_STRIP_ID
                : `strip-${i + 1}`;
          if (seen.has(id)) continue;
          seen.add(id);
          result.push(
            createInitialStrip({
              ...item,
              id,
              name:
                typeof item.name === 'string' && item.name.trim()
                  ? item.name.trim().slice(0, 48)
                  : i === 0
                    ? 'Main Roofline'
                    : `Light Strip ${i + 1}`,
            })
          );
        }
        if (result.length > 0) return result;
      }
    }
  } catch {
    // fall through to migration
  }
  return [
    createInitialStrip({
      id: DEFAULT_STRIP_ID,
      name: 'Main Roofline',
      device: loadLegacyDevice(),
    }),
  ];
}

function loadInitialSelectedStripId(initialStrips: LightStrip[]): string {
  try {
    const saved = localStorage.getItem(STORAGE_SELECTED_STRIP_KEY);
    if (saved && initialStrips.some((s) => s.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return initialStrips[0]?.id || DEFAULT_STRIP_ID;
}

function loadCustomPresets(): ScenePreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((p: ScenePreset) => ({
      ...p,
      layers: Array.isArray(p.layers) ? cloneLayers(p.layers) : [],
    }));
  } catch {
    return [];
  }
}

function loadSavedPalette(): ColorSwatch[] {
  try {
    const raw = localStorage.getItem(STORAGE_PALETTE_KEY);
    if (!raw) return DEFAULT_COLOR_PALETTE.map((sw) => ({ ...sw }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_COLOR_PALETTE.map((sw) => ({ ...sw }));
    return parsed
      .filter(
        (item): item is ColorSwatch =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.hex === 'string' &&
          /^#[0-9a-fA-F]{6}$/.test(item.hex)
      )
      .map((item) => {
        const hex = sanitizeHexColor(item.hex);
        return {
          id: item.id,
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : hex,
          hex,
        };
      });
  } catch {
    return DEFAULT_COLOR_PALETTE.map((sw) => ({ ...sw }));
  }
}

function loadSavedSchedule(): ScheduleConfig {
  try {
    const raw = localStorage.getItem(STORAGE_SCHEDULE_KEY);
    if (!raw) return DEFAULT_SCHEDULE;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.location &&
      Number.isFinite(Number(parsed.location.latitude)) &&
      Number.isFinite(Number(parsed.location.longitude)) &&
      Array.isArray(parsed.rules)
    ) {
      return {
        enabled: Boolean(parsed.enabled),
        location: {
          label: String(parsed.location.label || 'Custom Coordinates'),
          latitude: Number(parsed.location.latitude),
          longitude: Number(parsed.location.longitude),
        },
        rules: parsed.rules.map((r: ScheduleRule) => ({
          ...r,
          targetStripIds: Array.isArray(r.targetStripIds) ? r.targetStripIds : [],
          fadeInMinutes:
            r.action === 'turn_off'
              ? 0
              : Math.max(0, Math.min(180, Math.round(Number(r.fadeInMinutes) || 0))),
        })),
        solarBrightness: normalizeSolarBrightness(parsed.solarBrightness),
      };
    }
    return DEFAULT_SCHEDULE;
  } catch {
    return DEFAULT_SCHEDULE;
  }
}

function matchHardwareKitBySku(sku?: string): { kitId: string; ledCount: number; razerOutputCount: number } | null {
  if (!sku) return null;
  const upper = sku.toUpperCase();
  const match = HARDWARE_KITS.find((k) => upper.includes(k.model.toUpperCase()));
  if (!match) return null;
  return {
    kitId: match.id,
    ledCount: match.ledCount,
    razerOutputCount: match.defaultRazerZones,
  };
}

export default function App() {
  const [initialStrips] = useState<LightStrip[]>(() => loadSavedStrips());
  const [strips, setStrips] = useState<LightStrip[]>(initialStrips);
  const [selectedStripId, setSelectedStripId] = useState<string>(() =>
    loadInitialSelectedStripId(initialStrips)
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [lastSettingsSubTab, setLastSettingsSubTab] = useState<SettingsSubTab>('lan');
  const [isPlaying, setIsPlaying] = useState(true);

  const [selectedLayerByStrip, setSelectedLayerByStrip] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const s of initialStrips) {
      map[s.id] = s.layers[s.layers.length - 1]?.id || '';
    }
    return map;
  });
  const [stripDraftModes, setStripDraftModes] = useState<Record<string, boolean>>({});
  const [stripStatuses, setStripStatuses] = useState<
    Record<string, { isStreaming: boolean; framesSent: number; isPoweredOn?: boolean | null }>
  >({});
  const [powerBusyByStrip, setPowerBusyByStrip] = useState<Record<string, 'on' | 'off'>>({});
  const activeTabRef = useRef<ActiveTab>('home');
  const stripBrightnessSyncTimersRef = useRef<Map<string, number>>(new Map());
  const [comboLastSwitchAtByStrip, setComboLastSwitchAtByStrip] = useState<Record<string, number>>(
    () => {
      const now = Date.now();
      const map: Record<string, number> = {};
      for (const s of initialStrips) {
        map[s.id] = now;
      }
      return map;
    }
  );

  const [presetSavedFlash, setPresetSavedFlash] = useState<boolean>(false);
  const presetSavedTimerRef = useRef<number | null>(null);
  const [customPresets, setCustomPresets] = useState<ScenePreset[]>(loadCustomPresets);
  const [colorPalette, setColorPalette] = useState<ColorSwatch[]>(loadSavedPalette);
  const [schedule, setSchedule] = useState<ScheduleConfig>(loadSavedSchedule);
  const [matterConfig, setMatterConfig] = useState<MatterConfig>({
    enabled: false,
    port: 5540,
    exposedPresets: [],
  });
  const matterConfigRef = useRef<MatterConfig>(matterConfig);
  matterConfigRef.current = matterConfig;
  const lastMatterVersionRef = useRef<number | null>(null);
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatus | null>(null);
  const [serverBootId, setServerBootId] = useState<string | null>(null);
  const lastUpdateAvailableRef = useRef<boolean>(false);
  const [solarClockMs, setSolarClockMs] = useState<number>(() => Date.now());
  const [serverSyncedAt, setServerSyncedAt] = useState<number | null>(null);
  const [headlessStreaming, setHeadlessStreaming] = useState(false);
  const [lastExecutedNote, setLastExecutedNote] = useState<string | null>(null);
  const [serverHydrated, setServerHydrated] = useState(false);
  const [isRecallingLive, setIsRecallingLive] = useState(false);
  const [recallNonce, setRecallNonce] = useState(0);
  const skipNextLiveSyncRef = useRef(false);
  const triggeredBrowserKeysRef = useRef<Set<string>>(new Set());

  // Hardware & LAN diagnostics state
  const [isScanning, setIsScanning] = useState(false);
  const [isTestingIp, setIsTestingIp] = useState(false);
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredDevice[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const [ipStatusResult, setIpStatusResult] = useState<{
    reachable: boolean;
    message: string;
  } | null>(null);
  const [latestPacket, setLatestPacket] = useState<PacketSnapshot | null>(null);
  const [packetLog, setPacketLog] = useState<PacketSnapshot[]>([]);

  // Local LAN Bridge state (bridges Cloud Run browser -> local home Wi-Fi UDP 4003)
  const BRIDGE_CANDIDATES = ['http://127.0.0.1:4004', 'http://localhost:4004'];
  const [isCloudHosted, setIsCloudHosted] = useState(false);
  const [isInIframe] = useState(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  });
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [bridgeUrl, setBridgeUrl] = useState(BRIDGE_CANDIDATES[0]);
  const [bridgeInterfaces, setBridgeInterfaces] = useState<string[]>([]);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [isCheckingBridge, setIsCheckingBridge] = useState(false);
  const bridgeConnectedRef = useRef(false);
  const bridgeUrlRef = useRef(BRIDGE_CANDIDATES[0]);

  // Derived active strip state
  const selectedStrip = useMemo(
    () => strips.find((s) => s.id === selectedStripId) || strips[0],
    [strips, selectedStripId]
  );

  const device = selectedStrip.device;
  const layers = selectedStrip.layers;
  const masterBrightness = selectedStrip.masterBrightness;
  const activePresetId = selectedStrip.activePresetId;
  const comboStepIndex = selectedStrip.comboStepIndex ?? 0;
  const previewSettings = useMemo(
    () => sanitizeClientPreviewSettings(selectedStrip.previewSettings),
    [selectedStrip.previewSettings]
  );
  const comboLastSwitchAt = comboLastSwitchAtByStrip[selectedStrip.id] ?? Date.now();
  const isDraftMode = stripDraftModes[selectedStrip.id] ?? false;
  const selectedStripStatus = stripStatuses[selectedStrip.id];
  const isStreaming = Boolean(selectedStripStatus?.isStreaming);
  const isPoweredOn: boolean | null = isStreaming
    ? true
    : (selectedStripStatus?.isPoweredOn ?? null);
  const framesSent = selectedStripStatus?.framesSent ?? 0;
  const selectedLayerId =
    selectedLayerByStrip[selectedStrip.id] || layers[layers.length - 1]?.id || '';

  const activeStreamingCount = useMemo(
    () => strips.filter((s) => Boolean(stripStatuses[s.id]?.isStreaming)).length,
    [strips, stripStatuses]
  );

  const allPresets = useMemo(
    () => mergePresetsWithBuiltins(BUILTIN_PRESETS, customPresets),
    [customPresets]
  );

  const overriddenBuiltinIds = useMemo(
    () => new Set(customPresets.filter((p) => BUILTIN_PRESET_IDS.has(p.id)).map((p) => p.id)),
    [customPresets]
  );

  const activePreset = useMemo(
    () => (activePresetId ? allPresets.find((p) => p.id === activePresetId) || null : null),
    [activePresetId, allPresets]
  );

  const isActiveCombo = Boolean(activePreset && isComboPreset(activePreset));

  const activeComboSteps = useMemo(
    () =>
      activePreset && isComboPreset(activePreset)
        ? resolveComboPresets(activePreset, allPresets)
        : [],
    [activePreset, allPresets]
  );

  const activeComboSubPreset = useMemo(
    () =>
      activeComboSteps.length > 0
        ? activeComboSteps[comboStepIndex % activeComboSteps.length]
        : null,
    [activeComboSteps, comboStepIndex]
  );

  const activePresetName = activePreset ? activePreset.name : undefined;

  // Per-strip engine & live color buffer refs (60fps zero-re-render path)
  const enginesMapRef = useRef<Map<string, LightingEngine>>(new Map());
  const colorsMapRef = useRef<Map<string, RGB[]>>(new Map());
  const fullColorsMapRef = useRef<Map<string, RGB[]>>(new Map());
  const effectiveBrightnessMapRef = useRef<Map<string, number>>(new Map());
  const bridgeHwBrightnessRef = useRef<Map<string, { level: number; sentAt: number }>>(new Map());
  const inFlightByStripRef = useRef<Map<string, boolean>>(new Map());
  const colorsRef = useRef<RGB[]>(
    Array.from({ length: DEFAULT_DEVICE.ledCount }, () => ({ r: 0, g: 0, b: 0 }))
  );

  const getEngineForStrip = useCallback((stripId: string): LightingEngine => {
    let eng = enginesMapRef.current.get(stripId);
    if (!eng) {
      eng = new LightingEngine();
      enginesMapRef.current.set(stripId, eng);
    }
    return eng;
  }, []);

  const stripsRef = useRef(strips);
  const selectedStripIdRef = useRef(selectedStrip.id);
  const stripStatusesRef = useRef(stripStatuses);
  const stripDraftModesRef = useRef(stripDraftModes);
  const isPlayingRef = useRef(isPlaying);
  const isCloudHostedRef = useRef(isCloudHosted);
  const solarBrightnessConfigRef = useRef(schedule.solarBrightness);
  const solarBrightnessValueRef = useRef(100);
  const fadeInByStripRef = useRef<
    Map<string, { startMs: number; endMs: number; targetBrightness: number; ruleName: string }>
  >(new Map());
  const hardwareFadeTimersRef = useRef<Map<string, number>>(new Map());

  const clearStripFadeIn = useCallback((stripId: string) => {
    fadeInByStripRef.current.delete(stripId);
    const hwTimer = hardwareFadeTimersRef.current.get(stripId);
    if (hwTimer !== undefined) {
      window.clearInterval(hwTimer);
      hardwareFadeTimersRef.current.delete(stripId);
    }
  }, []);

  useEffect(() => {
    const timersMap = hardwareFadeTimersRef.current;
    return () => {
      for (const timer of timersMap.values()) {
        window.clearInterval(timer);
      }
      timersMap.clear();
    };
  }, []);

  const isAnySolarBrightnessEnabled = Boolean(schedule.solarBrightness?.enabled);
  const isSolarBrightnessActive = isStripAffectedBySolarBrightness(
    selectedStrip.id,
    schedule.solarBrightness
  );

  useEffect(() => {
    if (!isAnySolarBrightnessEnabled) return;
    setSolarClockMs(Date.now());
    const timer = window.setInterval(() => setSolarClockMs(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [isAnySolarBrightnessEnabled]);

  const solarBrightnessState = useMemo(
    () =>
      calculateSolarBrightness(
        new Date(solarClockMs),
        schedule.location,
        schedule.solarBrightness
      ),
    [solarClockMs, schedule.location, schedule.solarBrightness]
  );

  const effectiveBrightness = isSolarBrightnessActive
    ? solarBrightnessState.brightness
    : masterBrightness;

  useEffect(() => {
    stripsRef.current = strips;
    try {
      localStorage.setItem(STORAGE_STRIPS_KEY, JSON.stringify(strips));
    } catch {
      // ignore storage quota errors
    }
  }, [strips]);

  useEffect(() => {
    selectedStripIdRef.current = selectedStrip.id;
    try {
      localStorage.setItem(STORAGE_SELECTED_STRIP_KEY, selectedStrip.id);
    } catch {
      // ignore
    }
    const cached = colorsMapRef.current.get(selectedStrip.id);
    if (cached && cached.length === selectedStrip.device.ledCount) {
      colorsRef.current = cached;
    } else {
      colorsRef.current = Array.from({ length: selectedStrip.device.ledCount }, () => ({
        r: 0,
        g: 0,
        b: 0,
      }));
    }
  }, [selectedStrip.id, selectedStrip.device.ledCount]);

  useEffect(() => {
    stripStatusesRef.current = stripStatuses;
  }, [stripStatuses]);

  useEffect(() => {
    stripDraftModesRef.current = stripDraftModes;
  }, [stripDraftModes]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    isCloudHostedRef.current = isCloudHosted;
  }, [isCloudHosted]);

  useEffect(() => {
    solarBrightnessConfigRef.current = schedule.solarBrightness;
    solarBrightnessValueRef.current = solarBrightnessState.brightness;
  }, [schedule.solarBrightness, solarBrightnessState.brightness]);

  useEffect(() => {
    bridgeConnectedRef.current = bridgeConnected;
  }, [bridgeConnected]);

  useEffect(() => {
    bridgeUrlRef.current = bridgeUrl;
  }, [bridgeUrl]);

  // Scoped strip updaters
  const updateStripById = useCallback(
    (stripId: string, updater: (prev: LightStrip) => LightStrip) => {
      setStrips((prev) => prev.map((s) => (s.id === stripId ? updater(s) : s)));
    },
    []
  );

  const updateSelectedStrip = useCallback(
    (updater: (prev: LightStrip) => LightStrip) => {
      const targetId = selectedStripIdRef.current;
      setStrips((prev) => prev.map((s) => (s.id === targetId ? updater(s) : s)));
    },
    []
  );

  const setLayers = useCallback(
    (updater: EffectLayer[] | ((prev: EffectLayer[]) => EffectLayer[])) => {
      updateSelectedStrip((s) => ({
        ...s,
        layers: typeof updater === 'function' ? updater(s.layers) : updater,
      }));
    },
    [updateSelectedStrip]
  );

  const setDevice = useCallback(
    (patch: Partial<DeviceConfig>) => {
      updateSelectedStrip((s) => ({
        ...s,
        device: { ...s.device, ...patch },
      }));
    },
    [updateSelectedStrip]
  );

  const handleUpdatePreviewSettings = useCallback(
    (patch: Partial<StripPreviewSettings>) => {
      updateSelectedStrip((s) => ({
        ...s,
        previewSettings: sanitizeClientPreviewSettings({
          ...sanitizeClientPreviewSettings(s.previewSettings),
          ...patch,
        }),
      }));
    },
    [updateSelectedStrip]
  );

  const setStripMasterBrightness = useCallback(
    (stripId: string, value: number) => {
      const clamped = Math.max(5, Math.min(100, Math.round(value)));
      clearStripFadeIn(stripId);
      setStrips((prev) =>
        prev.map((s) => (s.id === stripId ? { ...s, masterBrightness: clamped } : s))
      );

      // Sync directly to backend for any strip adjusted from the Home dashboard
      if (stripId !== selectedStripIdRef.current || Boolean(stripDraftModesRef.current[stripId])) {
        const existingTimer = stripBrightnessSyncTimersRef.current.get(stripId);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
        }
        const timerId = window.setTimeout(() => {
          stripBrightnessSyncTimersRef.current.delete(stripId);
          const target = stripsRef.current.find((s) => s.id === stripId);
          if (!target) return;
          fetch('/api/schedule/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              stripId,
              layers: target.layers,
              masterBrightness: clamped,
              activePresetId: target.activePresetId,
              comboStepIndex: target.comboStepIndex ?? 0,
            }),
          })
            .then((r) => r.json())
            .then((data) => {
              if (data?.ok) {
                setServerSyncedAt(data.updatedAt || Date.now());
                setHeadlessStreaming(Boolean(data.headlessStreaming));
              }
            })
            .catch(() => {});
        }, 120);
        stripBrightnessSyncTimersRef.current.set(stripId, timerId);
      }
    },
    [clearStripFadeIn]
  );

  const setMasterBrightness = useCallback(
    (value: number) => {
      clearStripFadeIn(selectedStripIdRef.current);
      updateSelectedStrip((s) => ({
        ...s,
        masterBrightness: value,
      }));
    },
    [updateSelectedStrip, clearStripFadeIn]
  );

  const setActivePresetId = useCallback(
    (value: string | null) => {
      updateSelectedStrip((s) => ({
        ...s,
        activePresetId: value,
      }));
    },
    [updateSelectedStrip]
  );

  const setComboStepIndex = useCallback(
    (value: number) => {
      updateSelectedStrip((s) => ({
        ...s,
        comboStepIndex: value,
      }));
    },
    [updateSelectedStrip]
  );

  const setSelectedLayerId = useCallback((layerId: string) => {
    const sid = selectedStripIdRef.current;
    setSelectedLayerByStrip((prev) => ({ ...prev, [sid]: layerId }));
  }, []);

  const applyServerStripStatuses = useCallback(
    (rawStatuses: Record<string, StripRuntimeStatus> | undefined | null) => {
      if (!rawStatuses || typeof rawStatuses !== 'object') return;
      setStripStatuses((prev) => {
        const next = { ...prev };
        for (const [id, st] of Object.entries(rawStatuses)) {
          if (!st || typeof st !== 'object') continue;
          next[id] = {
            isStreaming: Boolean(st.isStreaming),
            framesSent: typeof st.framesSent === 'number' ? st.framesSent : 0,
            isPoweredOn:
              typeof st.isPoweredOn === 'boolean'
                ? st.isPoweredOn
                : st.isStreaming
                  ? true
                  : (prev[id]?.isPoweredOn ?? null),
          };
        }
        return next;
      });
    },
    []
  );

  const handleSelectStrip = useCallback((stripId: string) => {
    if (stripId === selectedStripIdRef.current) return;
    // Prevent live-sync from firing solely because the selected strip switched
    skipNextLiveSyncRef.current = true;
    setSelectedStripId(stripId);
    setIpStatusResult(null);
    setLastError(null);
  }, []);

  const handleAddStrip = useCallback(
    (initial?: { name?: string; ip?: string; sku?: string }) => {
      const currentCount = stripsRef.current.length;
      if (currentCount >= 16) return;

      const skuKit = matchHardwareKitBySku(initial?.sku);
      const nextNum = currentCount + 1;
      const newId = `strip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const defaultPreset = BUILTIN_PRESETS[0];

      const newStrip = createInitialStrip({
        id: newId,
        name: initial?.name?.trim()
          ? initial.name.trim().slice(0, 48)
          : `Light Strip ${nextNum}`,
        device: {
          ...DEFAULT_DEVICE,
          ip: initial?.ip?.trim() || '',
          ...(skuKit || {}),
        },
        layers: cloneLayers(defaultPreset.layers),
        masterBrightness: defaultPreset.masterBrightness,
        activePresetId: defaultPreset.id,
        comboStepIndex: 0,
        isStreaming: false,
      });

      skipNextLiveSyncRef.current = true;
      setStrips((prev) => [...prev, newStrip]);
      setSelectedStripId(newStrip.id);
      setSelectedLayerByStrip((prev) => ({
        ...prev,
        [newStrip.id]: newStrip.layers[newStrip.layers.length - 1]?.id || '',
      }));
      setStripDraftModes((prev) => ({ ...prev, [newStrip.id]: false }));
      setStripStatuses((prev) => ({
        ...prev,
        [newStrip.id]: { isStreaming: false, framesSent: 0, isPoweredOn: null },
      }));
      setComboLastSwitchAtByStrip((prev) => ({ ...prev, [newStrip.id]: Date.now() }));
      setIpStatusResult(null);
      setLastError(null);
    },
    []
  );

  const handleRenameStrip = useCallback(
    (stripId: string, name: string) => {
      updateStripById(stripId, (s) => ({
        ...s,
        name: name.slice(0, 48),
      }));
    },
    [updateStripById]
  );

  const checkLocalBridge = useCallback(
    async (quiet = false): Promise<boolean> => {
      if (!quiet) {
        setIsCheckingBridge(true);
        setBridgeError(null);
      }

      const timeoutMs = quiet ? 2000 : 12000;
      let lastFailure = '';

      for (const candidate of BRIDGE_CANDIDATES) {
        try {
          const controller = new AbortController();
          const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
          const res = await fetch(`${candidate}/health`, {
            method: 'GET',
            signal: controller.signal,
          });
          window.clearTimeout(timeout);
          if (!res.ok) {
            lastFailure = `HTTP ${res.status} from ${candidate}`;
            continue;
          }
          const data = await res.json();
          if (data?.ok) {
            setBridgeUrl(candidate);
            bridgeUrlRef.current = candidate;
            setBridgeConnected(true);
            setBridgeInterfaces(Array.isArray(data.interfaces) ? data.interfaces : []);
            setBridgeError(null);
            setLastError(null);
            return true;
          }
        } catch (err) {
          lastFailure = err instanceof Error ? err.message : 'Request blocked';
        }
      }

      setBridgeConnected(false);
      setBridgeInterfaces([]);
      if (!quiet) {
        if (isInIframe) {
          setBridgeError(
            'Blocked by embedded preview iframe: Chrome/Edge block cross-origin iframes from connecting to 127.0.0.1:4004. Open Eave Studio in a full browser tab using the button below, then click Check Bridge.'
          );
        } else {
          setBridgeError(
            `Could not reach http://127.0.0.1:4004 or http://localhost:4004 (${lastFailure}). If Chrome asked for Local Network Access, click Allow in your browser address bar site settings, or confirm node govee-lan-bridge.mjs is running.`
          );
        }
      }
      if (!quiet) setIsCheckingBridge(false);
      return false;
    },
    [isInIframe]
  );

  // Detect cloud hosting, hydrate persisted server state & global presets (Docker/local), and auto-check local bridge
  useEffect(() => {
    const initialLocalPresets = loadCustomPresets();

    fetch('/api/govee/health')
      .then((r) => r.json())
      .then((data) => {
        if (typeof data?.bootId === 'string') {
          setServerBootId(data.bootId);
        }
        if (typeof data?.isCloudHosted === 'boolean') {
          setIsCloudHosted(data.isCloudHosted);
        }
        if (typeof data?.headlessStreaming === 'boolean') {
          setHeadlessStreaming(data.headlessStreaming);
        }
        if (!data?.isCloudHosted && data?.stripStatuses) {
          applyServerStripStatuses(data.stripStatuses);
        }
      })
      .catch(() => {});

    fetch('/api/updates/status')
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok) {
          if (typeof data.bootId === 'string') setServerBootId(data.bootId);
          if (data.update) {
            setUpdateStatus(data.update);
            lastUpdateAvailableRef.current = Boolean(data.update.updateAvailable);
          }
        }
      })
      .catch(() => {});

    fetch('/api/schedule/state')
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok) {
          const cloud = Boolean(data.isCloudHosted);
          setIsCloudHosted(cloud);
          setHeadlessStreaming(Boolean(data.headlessStreaming));
          if (!cloud && data.stripStatuses) {
            applyServerStripStatuses(data.stripStatuses);
          }

          // Merge server custom presets with any browser-local custom presets
          const serverPresets: ScenePreset[] = Array.isArray(data.state?.customPresets)
            ? data.state.customPresets
            : [];
          const byId = new Map<string, ScenePreset>();
          for (const p of serverPresets) {
            if (p && typeof p.id === 'string') byId.set(p.id, p);
          }
          for (const p of initialLocalPresets) {
            if (p && typeof p.id === 'string' && !byId.has(p.id)) {
              byId.set(p.id, p);
            }
          }
          setCustomPresets(Array.from(byId.values()));

          if (data.persisted && data.state) {
            if (data.state.schedule) {
              setSchedule({
                ...data.state.schedule,
                rules: Array.isArray(data.state.schedule.rules)
                  ? data.state.schedule.rules.map((r: ScheduleRule) => ({
                      ...r,
                      targetStripIds: Array.isArray(r.targetStripIds) ? r.targetStripIds : [],
                      fadeInMinutes:
                        r.action === 'turn_off'
                          ? 0
                          : Math.max(0, Math.min(180, Math.round(Number(r.fadeInMinutes) || 0))),
                    }))
                  : [],
                solarBrightness: normalizeSolarBrightness(data.state.schedule.solarBrightness),
              });
            }

            if (Array.isArray(data.state.strips) && data.state.strips.length > 0) {
              const hydratedStrips: LightStrip[] = data.state.strips.map(
                (s: LightStrip, idx: number) =>
                  createInitialStrip({
                    ...s,
                    id: s.id || (idx === 0 ? DEFAULT_STRIP_ID : `strip-${idx + 1}`),
                    name: s.name || (idx === 0 ? 'Main Roofline' : `Light Strip ${idx + 1}`),
                  })
              );
              skipNextLiveSyncRef.current = true;
              setStrips(hydratedStrips);
              const nextSelected =
                typeof data.state.selectedStripId === 'string' &&
                hydratedStrips.some((s) => s.id === data.state.selectedStripId)
                  ? data.state.selectedStripId
                  : hydratedStrips[0].id;
              setSelectedStripId(nextSelected);
              setSelectedLayerByStrip((prev) => {
                const next = { ...prev };
                for (const s of hydratedStrips) {
                  if (!next[s.id] || !s.layers.some((l) => l.id === next[s.id])) {
                    next[s.id] = s.layers[s.layers.length - 1]?.id || '';
                  }
                }
                return next;
              });
            } else if (data.state.device) {
              // Legacy server state fallback
              const hydratedStrip = createInitialStrip({
                id: DEFAULT_STRIP_ID,
                name: 'Main Roofline',
                device: data.state.device,
                layers:
                  Array.isArray(data.state.layers) && data.state.layers.length > 0
                    ? data.state.layers
                    : undefined,
                masterBrightness: data.state.masterBrightness,
                activePresetId: data.state.activePresetId,
                comboStepIndex: typeof data.comboStepIndex === 'number' ? data.comboStepIndex : 0,
              });
              skipNextLiveSyncRef.current = true;
              setStrips([hydratedStrip]);
              setSelectedStripId(hydratedStrip.id);
              setSelectedLayerByStrip({
                [hydratedStrip.id]:
                  hydratedStrip.layers[hydratedStrip.layers.length - 1]?.id || '',
              });
            }

            if (data.state.matter && typeof data.state.matter === 'object') {
              setMatterConfig({
                enabled: Boolean(data.state.matter.enabled),
                port:
                  typeof data.state.matter.port === 'number'
                    ? data.state.matter.port
                    : 5540,
                exposedPresets: Array.isArray(data.state.matter.exposedPresets)
                  ? data.state.matter.exposedPresets
                  : [],
              });
            }
            if (Array.isArray(data.state.colorPalette)) {
              setColorPalette(
                data.state.colorPalette.map((sw: ColorSwatch) => ({
                  ...sw,
                  hex: sanitizeHexColor(sw.hex),
                }))
              );
            }
            setServerSyncedAt(data.state.updatedAt || Date.now());
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        setServerHydrated(true);
      });

    checkLocalBridge(true);
  }, [checkLocalBridge, applyServerStripStatuses]);

  // In Docker / Local server mode, poll server health every 1.5s to keep ALL strips' live streaming & power status synced
  useEffect(() => {
    if (isCloudHosted || bridgeConnected) return;
    const timer = window.setInterval(() => {
      fetch('/api/govee/health')
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok && !data.isCloudHosted) {
            if (typeof data.bootId === 'string') {
              setServerBootId(data.bootId);
            }
            setHeadlessStreaming(Boolean(data.headlessStreaming));
            if (data.stripStatuses) {
              applyServerStripStatuses(data.stripStatuses);
            }
            if (
              typeof data.updateAvailable === 'boolean' &&
              data.updateAvailable !== lastUpdateAvailableRef.current
            ) {
              lastUpdateAvailableRef.current = data.updateAvailable;
              fetch('/api/updates/status')
                .then((r) => r.json())
                .then((upd) => {
                  if (upd?.ok && upd.update) {
                    setUpdateStatus(upd.update);
                  }
                })
                .catch(() => {});
            }
            if (typeof data.matterStateVersion === 'number') {
              if (
                lastMatterVersionRef.current !== null &&
                data.matterStateVersion !== lastMatterVersionRef.current
              ) {
                // External Matter controller updated power/brightness/color/preset; sync non-draft strips
                fetch('/api/schedule/state')
                  .then((r) => r.json())
                  .then((stateData) => {
                    if (!stateData?.ok || !Array.isArray(stateData?.state?.strips)) return;
                    const serverById = new Map<string, LightStrip>(
                      stateData.state.strips.map((s: LightStrip) => [s.id, s])
                    );
                    skipNextLiveSyncRef.current = true;
                    setStrips((prev) =>
                      prev.map((localStrip) => {
                        if (stripDraftModesRef.current[localStrip.id]) return localStrip;
                        const srv = serverById.get(localStrip.id);
                        if (!srv) return localStrip;
                        const hydratedLayers =
                          Array.isArray(srv.layers) && srv.layers.length > 0
                            ? cloneLayers(srv.layers)
                            : localStrip.layers;
                        return {
                          ...localStrip,
                          layers: hydratedLayers,
                          masterBrightness:
                            typeof srv.masterBrightness === 'number'
                              ? srv.masterBrightness
                              : localStrip.masterBrightness,
                          activePresetId:
                            typeof srv.activePresetId === 'string' || srv.activePresetId === null
                              ? srv.activePresetId
                              : localStrip.activePresetId,
                          comboStepIndex:
                            typeof srv.comboStepIndex === 'number'
                              ? srv.comboStepIndex
                              : localStrip.comboStepIndex,
                        };
                      })
                    );
                  })
                  .catch(() => {});
              }
              lastMatterVersionRef.current = data.matterStateVersion;
            }
          }
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isCloudHosted, bridgeConnected, applyServerStripStatuses]);

  // Immediately refresh real hardware power state via devStatus when switching to a strip
  useEffect(() => {
    if (!serverHydrated) return;
    if (isCloudHosted && !bridgeConnected) return;
    const ip = selectedStrip.device.ip;
    if (!isValidPrivateLanIp(ip)) return;

    let cancelled = false;
    const endpoint = bridgeConnectedRef.current
      ? `${bridgeUrlRef.current}/dev-status`
      : '/api/govee/dev-status';

    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, stripId: selectedStrip.id }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data?.stripStatuses && !bridgeConnectedRef.current) {
          applyServerStripStatuses(data.stripStatuses);
        } else if (data?.reachable && typeof data?.status?.onOff === 'number') {
          const onVal = data.status.onOff === 1;
          setStripStatuses((prev) => ({
            ...prev,
            [selectedStrip.id]: {
              isStreaming: Boolean(prev[selectedStrip.id]?.isStreaming),
              framesSent: prev[selectedStrip.id]?.framesSent ?? 0,
              isPoweredOn: onVal,
            },
          }));
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [serverHydrated, selectedStrip.id, selectedStrip.device.ip, isCloudHosted, bridgeConnected, applyServerStripStatuses]);

  // While on LAN Output tab and bridge not yet connected in cloud mode, poll softly so it auto-connects when started
  useEffect(() => {
    if (activeTab !== 'lan' || bridgeConnected) return;
    const timer = window.setInterval(() => {
      checkLocalBridge(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeTab, bridgeConnected, checkLocalBridge]);

  const getApiEndpoint = useCallback((route: string) => {
    return bridgeConnectedRef.current
      ? `${bridgeUrlRef.current}/${route}`
      : `/api/govee/${route}`;
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CUSTOM_PRESETS_KEY, JSON.stringify(customPresets));
    } catch {
      // ignore
    }
  }, [customPresets]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SCHEDULE_KEY, JSON.stringify(schedule));
    } catch {
      // ignore
    }
  }, [schedule]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PALETTE_KEY, JSON.stringify(colorPalette));
    } catch {
      // ignore
    }
  }, [colorPalette]);

  // Stable serialized signature for non-live strip metadata (id, name, device, previewSettings) so live layer edits don't trigger metadata sync
  const stripsMetaPayload = useMemo(
    () =>
      strips.map((s) => ({
        id: s.id,
        name: s.name,
        device: s.device,
        previewSettings: sanitizeClientPreviewSettings(s.previewSettings),
      })),
    [strips]
  );
  const stripsMetaKey = useMemo(() => JSON.stringify(stripsMetaPayload), [stripsMetaPayload]);

  // Debounced sync of global metadata (schedule, strips list/devices, selectedStripId, presets, palette) — always safe in Draft Mode
  useEffect(() => {
    if (!serverHydrated) return;
    const timer = window.setTimeout(() => {
      fetch('/api/schedule/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schedule,
          stripsMeta: stripsMetaPayload,
          selectedStripId,
          customPresets,
          colorPalette,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok) {
            setServerSyncedAt(data.updatedAt || Date.now());
            setHeadlessStreaming(Boolean(data.headlessStreaming));
            if (!isCloudHostedRef.current && !bridgeConnectedRef.current && data.stripStatuses) {
              applyServerStripStatuses(data.stripStatuses);
            }
          }
        })
        .catch(() => {});
    }, 400);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverHydrated, schedule, stripsMetaKey, selectedStripId, customPresets, colorPalette]);

  // Debounced sync of selected strip's live scene state ONLY when Live Sync is enabled (!isDraftMode)
  useEffect(() => {
    if (skipNextLiveSyncRef.current) {
      skipNextLiveSyncRef.current = false;
      return;
    }
    if (!serverHydrated || isDraftMode) return;
    const debounceMs = (isStreaming || isPoweredOn === true) && !isCloudHosted && !bridgeConnected ? 150 : 350;
    const stripId = selectedStrip.id;
    const timer = window.setTimeout(() => {
      fetch('/api/schedule/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stripId,
          layers,
          masterBrightness,
          activePresetId,
          comboStepIndex,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok) {
            setServerSyncedAt(data.updatedAt || Date.now());
            setHeadlessStreaming(Boolean(data.headlessStreaming));
          }
        })
        .catch(() => {});
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [
    serverHydrated,
    isDraftMode,
    selectedStrip.id,
    layers,
    masterBrightness,
    activePresetId,
    comboStepIndex,
    isStreaming,
    isPoweredOn,
    isCloudHosted,
    bridgeConnected,
    recallNonce,
  ]);

  // 60fps simulation engine loop — steps selected strip AND all background streaming strips independently
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const allStrips = stripsRef.current;
      const activeId = selectedStripIdRef.current;
      const statuses = stripStatusesRef.current;
      const useBrowserBridge = isCloudHostedRef.current || bridgeConnectedRef.current;
      const solarCfg = solarBrightnessConfigRef.current;
      const solarVal = solarBrightnessValueRef.current;
      const nowEpochMs = Date.now();

      const isHomeView = activeTabRef.current === 'home';

      for (const strip of allStrips) {
        const isSelected = strip.id === activeId;
        const isBgBridgeStreaming = !isSelected && useBrowserBridge && Boolean(statuses[strip.id]?.isStreaming);
        if ((isSelected && isPlayingRef.current) || isHomeView || isBgBridgeStreaming) {
          const eng = getEngineForStrip(strip.id);
          const activeFade = fadeInByStripRef.current.get(strip.id);
          let br: number;
          if (activeFade) {
            if (nowEpochMs >= activeFade.endMs) {
              fadeInByStripRef.current.delete(strip.id);
              br = activeFade.targetBrightness;
            } else {
              br = computeFadeInBrightness(
                nowEpochMs,
                activeFade.startMs,
                activeFade.endMs,
                activeFade.targetBrightness
              );
            }
          } else {
            const stripSolarOn = isStripAffectedBySolarBrightness(strip.id, solarCfg);
            br = stripSolarOn ? solarVal : strip.masterBrightness;
          }
          effectiveBrightnessMapRef.current.set(strip.id, br);
          let frame: RGB[];
          if (useBrowserBridge) {
            const fullFrame = eng.step(dt, strip.device.ledCount, strip.layers, 100);
            fullColorsMapRef.current.set(strip.id, fullFrame);
            const scale = Math.max(0, Math.min(1, br / 100));
            frame =
              scale >= 0.999
                ? fullFrame
                : fullFrame.map((c) => ({
                    r: Math.round(c.r * scale),
                    g: Math.round(c.g * scale),
                    b: Math.round(c.b * scale),
                  }));
          } else {
            frame = eng.step(dt, strip.device.ledCount, strip.layers, br);
          }
          colorsMapRef.current.set(strip.id, frame);
          if (isSelected) {
            colorsRef.current = frame;
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [getEngineForStrip]);

  // Build live packet preview periodically when Protocol tab is active (for selected strip)
  useEffect(() => {
    if (activeTab !== 'protocol') return;

    const refreshSnapshot = () => {
      const current =
        stripsRef.current.find((s) => s.id === selectedStripIdRef.current) ||
        stripsRef.current[0];
      if (!current) return;
      const dev = current.device;
      const resampled = resampleLedArray(
        colorsRef.current,
        dev.razerOutputCount,
        dev.reverseOrder
      );
      const bytes = buildRazerFramePacket(resampled, dev.gradientMode);
      const { pt, json } = wrapRazerCommand(bytes);
      const checksumHex = bytes[bytes.length - 1]
        .toString(16)
        .toUpperCase()
        .padStart(2, '0');

      setLatestPacket({
        timestamp: Date.now(),
        command: 'frame',
        hexPreview: bytesToHex(bytes, 30),
        base64Pt: pt,
        jsonPayload: json,
        byteLength: bytes.length,
        ledCount: resampled.length,
        checksumHex,
      });
    };

    refreshSnapshot();
    const timer = window.setInterval(refreshSnapshot, 220);
    return () => window.clearInterval(timer);
  }, [activeTab]);

  const appendLog = useCallback((entry: PacketSnapshot) => {
    setPacketLog((prev) => [entry, ...prev].slice(0, 40));
  }, []);

  const sendRazerModeForStrip = useCallback(
    async (strip: LightStrip, enabled: boolean) => {
      const dev = strip.device;
      if (!isValidPrivateLanIp(dev.ip)) {
        setLastError('Enter a valid private LAN IP address before sending commands.');
        return;
      }
      setLastError(null);
      const packet = buildRazerEnablePacket(enabled);
      const { pt, json } = wrapRazerCommand(packet);

      try {
        const res = await fetch(getApiEndpoint('razer-mode'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip: dev.ip, enabled, stripId: strip.id }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to send Razer handshake');
        }
        if (data.stripStatuses && !bridgeConnectedRef.current) {
          applyServerStripStatuses(data.stripStatuses);
        }
        appendLog({
          timestamp: Date.now(),
          command: enabled ? 'enable' : 'disable',
          hexPreview: bytesToHex(packet),
          base64Pt: pt,
          jsonPayload: json,
          byteLength: packet.length,
          ledCount: 0,
          checksumHex: packet[packet.length - 1].toString(16).toUpperCase().padStart(2, '0'),
        });
      } catch (err) {
        if (bridgeConnectedRef.current) setBridgeConnected(false);
        setLastError(err instanceof Error ? err.message : 'LAN command failed');
      }
    },
    [appendLog, getApiEndpoint, applyServerStripStatuses]
  );

  const sendRazerMode = useCallback(
    async (enabled: boolean) => {
      const current =
        stripsRef.current.find((s) => s.id === selectedStripIdRef.current) ||
        stripsRef.current[0];
      if (!current) return;
      await sendRazerModeForStrip(current, enabled);
    },
    [sendRazerModeForStrip]
  );

  const sendPowerForStrip = useCallback(
    async (
      strip: LightStrip,
      on: boolean,
      options?: { fadeInMinutes?: number; label?: string }
    ): Promise<boolean> => {
      const dev = strip.device;
      if (!isValidPrivateLanIp(dev.ip)) {
        setLastError('Enter a valid private LAN IP address first.');
        return false;
      }
      setLastError(null);
      try {
        const res = await fetch(getApiEndpoint('power'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ip: dev.ip,
            on,
            stripId: strip.id,
            ...(options?.fadeInMinutes ? { fadeInMinutes: options.fadeInMinutes } : {}),
            ...(options?.label ? { label: options.label } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to toggle device power');
        }
        if (data.stripStatuses && !bridgeConnectedRef.current) {
          applyServerStripStatuses(data.stripStatuses);
          const statusValues = Object.values(
            data.stripStatuses as Record<string, StripRuntimeStatus>
          );
          if (on && statusValues.some((s) => s.isStreaming)) {
            setHeadlessStreaming(true);
          }
        } else {
          setStripStatuses((prev) => ({
            ...prev,
            [strip.id]: {
              isStreaming: on ? Boolean(prev[strip.id]?.isStreaming) : false,
              framesSent: prev[strip.id]?.framesSent ?? 0,
              isPoweredOn: on,
            },
          }));
        }
        appendLog({
          timestamp: Date.now(),
          command: 'power',
          hexPreview: on ? 'TURN ON (1)' : 'TURN OFF (0)',
          base64Pt: on ? 'power:1' : 'power:0',
          jsonPayload: JSON.stringify({ msg: { cmd: 'turn', data: { value: on ? 1 : 0 } } }),
          byteLength: 0,
          ledCount: 0,
          checksumHex: '--',
        });
        return true;
      } catch (err) {
        if (bridgeConnectedRef.current) setBridgeConnected(false);
        setLastError(err instanceof Error ? err.message : 'Power command failed');
        return false;
      }
    },
    [appendLog, getApiEndpoint, applyServerStripStatuses]
  );

  const sendPowerForStripId = useCallback(
    async (stripId: string, on: boolean) => {
      const target = stripsRef.current.find((s) => s.id === stripId);
      if (!target) return;
      setPowerBusyByStrip((prev) => ({ ...prev, [stripId]: on ? 'on' : 'off' }));
      try {
        const isClientBridgeMode = isCloudHostedRef.current || bridgeConnectedRef.current;
        if (!on && isClientBridgeMode) {
          setStripStatuses((prev) => ({
            ...prev,
            [target.id]: {
              isStreaming: false,
              framesSent: prev[target.id]?.framesSent ?? 0,
              isPoweredOn: false,
            },
          }));
          await sendRazerModeForStrip(target, false);
          await new Promise((resolve) => window.setTimeout(resolve, 100));
        }
        const ok = await sendPowerForStrip(target, on);
        if (ok && on && isClientBridgeMode) {
          await new Promise((resolve) => window.setTimeout(resolve, 850));
          await sendRazerModeForStrip(target, true);
          await new Promise((resolve) => window.setTimeout(resolve, 200));
          setStripDraftModes((prev) => ({ ...prev, [target.id]: false }));
          setStripStatuses((prev) => ({
            ...prev,
            [target.id]: {
              isStreaming: true,
              framesSent: prev[target.id]?.framesSent ?? 0,
              isPoweredOn: true,
            },
          }));
        }
      } finally {
        setPowerBusyByStrip((prev) => {
          const next = { ...prev };
          delete next[stripId];
          return next;
        });
      }
    },
    [sendPowerForStrip, sendRazerModeForStrip]
  );

  const sendPowerAllStrips = useCallback(
    async (on: boolean) => {
      const targets = stripsRef.current.filter((s) => isValidPrivateLanIp(s.device.ip));
      if (targets.length === 0) {
        setLastError('Configure a valid LAN IP on at least one light strip first.');
        return;
      }
      await Promise.all(targets.map((s) => sendPowerForStripId(s.id, on)));
    },
    [sendPowerForStripId]
  );

  const sendPower = useCallback(
    async (on: boolean) => {
      const current =
        stripsRef.current.find((s) => s.id === selectedStripIdRef.current) ||
        stripsRef.current[0];
      if (!current) return;
      await sendPowerForStripId(current.id, on);
    },
    [sendPowerForStripId]
  );

  const testDeviceStatus = useCallback(async () => {
    const current =
      stripsRef.current.find((s) => s.id === selectedStripIdRef.current) ||
      stripsRef.current[0];
    if (!current) return;
    const dev = current.device;
    if (!isValidPrivateLanIp(dev.ip)) {
      setIpStatusResult({
        reachable: false,
        message: 'Enter a valid private LAN IPv4 address first.',
      });
      return;
    }
    if (isCloudHosted && !bridgeConnectedRef.current) {
      setIpStatusResult({
        reachable: false,
        message:
          'This web app is hosted in the cloud and cannot reach your home Wi-Fi directly. Start the Local LAN Bridge below first.',
      });
      return;
    }

    setIsTestingIp(true);
    setIpStatusResult(null);
    setLastError(null);
    try {
      const res = await fetch(getApiEndpoint('dev-status'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: dev.ip }),
      });
      const data = await res.json();
      if (data?.reachable) {
        const st = data.status || {};
        const pwr = st.onOff === 1 ? 'On' : st.onOff === 0 ? 'Off' : 'Unknown';
        const br = typeof st.brightness === 'number' ? `${st.brightness}%` : '—';
        setIpStatusResult({
          reachable: true,
          message: `Light replied on ${dev.ip} · Power: ${pwr} · Brightness: ${br}`,
        });
      } else {
        setIpStatusResult({
          reachable: false,
          message:
            data?.error ||
            'No reply on UDP port 4002. Confirm the IP, power, and LAN Control toggle in Govee Home.',
        });
      }
    } catch (err) {
      if (bridgeConnectedRef.current) setBridgeConnected(false);
      setIpStatusResult({
        reachable: false,
        message: err instanceof Error ? err.message : 'Status check failed',
      });
    } finally {
      setIsTestingIp(false);
    }
  }, [getApiEndpoint, isCloudHosted]);

  // Independent multi-strip browser-side UDP streaming loops ONLY when using Cloud Run + Local LAN Bridge.
  // Non-selected streaming strips continue streaming uninterrupted when switching strips!
  const bridgeStreamingKey = useMemo(() => {
    if (!isCloudHosted && !bridgeConnected) return '';
    return strips
      .filter((s) => {
        const live = Boolean(stripStatuses[s.id]?.isStreaming);
        if (!live) return false;
        // Selected strip respects its draft mode toggle; background strips always continue streaming
        const isSelected = s.id === selectedStrip.id;
        const draft = stripDraftModes[s.id] ?? false;
        return !isSelected || !draft;
      })
      .map((s) => `${s.id}:${s.device.fps}`)
      .join('|');
  }, [isCloudHosted, bridgeConnected, strips, stripStatuses, selectedStrip.id, stripDraftModes]);

  useEffect(() => {
    if (!bridgeStreamingKey) return;
    let cancelled = false;
    const timers: number[] = [];

    const activePairs = bridgeStreamingKey.split('|').filter(Boolean);
    for (const pair of activePairs) {
      const [stripId, fpsStr] = pair.split(':');
      const fps = Math.max(5, Math.min(30, Number(fpsStr) || 20));
      const intervalMs = Math.max(33, Math.round(1000 / fps));

      const timer = window.setInterval(async () => {
        if (cancelled || inFlightByStripRef.current.get(stripId)) return;
        const strip = stripsRef.current.find((s) => s.id === stripId);
        if (!strip) return;
        const dev = strip.device;
        if (!isValidPrivateLanIp(dev.ip)) {
          setStripStatuses((prev) => ({
            ...prev,
            [stripId]: { isStreaming: false, framesSent: prev[stripId]?.framesSent ?? 0 },
          }));
          return;
        }

        const effBr = effectiveBrightnessMapRef.current.get(stripId) ?? strip.masterBrightness;
        const hwLevel = effBr < 1 ? 1 : Math.max(1, Math.min(100, Math.round(effBr)));
        const frameScale = effBr < 1 ? Math.max(0, Math.min(1, effBr)) : 1;

        const buf = fullColorsMapRef.current.get(stripId) ?? colorsMapRef.current.get(stripId);
        if (!buf || buf.length === 0) return;

        const resampled = resampleLedArray(buf, dev.razerOutputCount, dev.reverseOrder);
        const compactRgb =
          frameScale >= 0.999
            ? resampled.map((c) => [c.r, c.g, c.b])
            : resampled.map((c) => [
                Math.round(c.r * frameScale),
                Math.round(c.g * frameScale),
                Math.round(c.b * frameScale),
              ]);

        inFlightByStripRef.current.set(stripId, true);
        try {
          const nowMs = Date.now();
          const lastHw = bridgeHwBrightnessRef.current.get(stripId);
          if (!lastHw || (lastHw.level !== hwLevel && nowMs - lastHw.sentAt >= 150)) {
            bridgeHwBrightnessRef.current.set(stripId, { level: hwLevel, sentAt: nowMs });
            fetch(getApiEndpoint('brightness'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ip: dev.ip, level: hwLevel }),
            }).catch(() => {});
          }
          const res = await fetch(getApiEndpoint('frame'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ip: dev.ip,
              colors: compactRgb,
              gradient: dev.gradientMode,
            }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            setLastError(data.error || 'UDP frame transmission failed.');
          } else {
            setStripStatuses((prev) => ({
              ...prev,
              [stripId]: {
                isStreaming: true,
                framesSent: (prev[stripId]?.framesSent ?? 0) + 1,
              },
            }));
          }
        } catch (err) {
          if (bridgeConnectedRef.current) setBridgeConnected(false);
          setLastError(err instanceof Error ? err.message : 'Network error sending frame');
        } finally {
          inFlightByStripRef.current.set(stripId, false);
        }
      }, intervalMs);

      timers.push(timer);
    }

    return () => {
      cancelled = true;
      for (const t of timers) {
        window.clearInterval(t);
      }
    };
  }, [bridgeStreamingKey, getApiEndpoint]);

  const handleToggleStripStream = useCallback(
    async (stripId: string) => {
      const strip = stripsRef.current.find((s) => s.id === stripId);
      if (!strip) return;

      const currentlyStreaming = Boolean(stripStatusesRef.current[strip.id]?.isStreaming);
      const useServerSideStream = !isCloudHosted && !bridgeConnectedRef.current;

      clearStripFadeIn(strip.id);

      if (currentlyStreaming) {
        setStripStatuses((prev) => ({
          ...prev,
          [strip.id]: { isStreaming: false, framesSent: prev[strip.id]?.framesSent ?? 0 },
        }));

        if (useServerSideStream) {
          try {
            const res = await fetch('/api/govee/stream/stop', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ stripId: strip.id }),
            });
            const data = await res.json().catch(() => ({}));
            if (typeof data.headlessStreaming === 'boolean') {
              setHeadlessStreaming(data.headlessStreaming);
            }
            if (data.stripStatuses) {
              applyServerStripStatuses(data.stripStatuses);
            }
            const packet = buildRazerEnablePacket(false);
            const { pt, json } = wrapRazerCommand(packet);
            appendLog({
              timestamp: Date.now(),
              command: 'disable',
              hexPreview: bytesToHex(packet),
              base64Pt: pt,
              jsonPayload: json,
              byteLength: packet.length,
              ledCount: 0,
              checksumHex: packet[packet.length - 1].toString(16).toUpperCase().padStart(2, '0'),
            });
          } catch (err) {
            setLastError(err instanceof Error ? err.message : 'Failed to stop server stream');
          }
        } else {
          await sendRazerModeForStrip(strip, false);
        }
        return;
      }

      // Starting stream for this specific strip (other strips continue uninterrupted!)
      if (isCloudHosted && !bridgeConnectedRef.current) {
        const connected = await checkLocalBridge(true);
        if (!connected) {
          setActiveTab('lan');
          setLastError(
            'Cloud Run cannot reach your home Wi-Fi directly. Download and run govee-lan-bridge.mjs on your computer to stream live from this browser.'
          );
          return;
        }
      }

      if (!isValidPrivateLanIp(strip.device.ip)) {
        handleSelectStrip(strip.id);
        setActiveTab('lan');
        setLastError(
          `Configure a valid private LAN IPv4 address for "${strip.name}" (e.g. 192.168.1.50) to stream.`
        );
        return;
      }

      setLastError(null);
      setStripStatuses((prev) => ({
        ...prev,
        [strip.id]: { isStreaming: false, framesSent: 0 },
      }));

      if (useServerSideStream) {
        try {
          const res = await fetch('/api/govee/stream/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              stripId: strip.id,
              stripName: strip.name,
              device: strip.device,
              layers: strip.layers,
              masterBrightness: strip.masterBrightness,
              activePresetId: strip.activePresetId,
              comboStepIndex: strip.comboStepIndex ?? 0,
              label: 'Live Server Stream',
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || 'Failed to start server-side LAN stream');
          }
          setHeadlessStreaming(Boolean(data.headlessStreaming ?? true));
          if (data.stripStatuses) {
            applyServerStripStatuses(data.stripStatuses);
          } else {
            setStripStatuses((prev) => ({
              ...prev,
              [strip.id]: { isStreaming: true, framesSent: 0 },
            }));
          }
          const packet = buildRazerEnablePacket(true);
          const { pt, json } = wrapRazerCommand(packet);
          appendLog({
            timestamp: Date.now(),
            command: 'enable',
            hexPreview: bytesToHex(packet),
            base64Pt: pt,
            jsonPayload: json,
            byteLength: packet.length,
            ledCount: 0,
            checksumHex: packet[packet.length - 1].toString(16).toUpperCase().padStart(2, '0'),
          });
        } catch (err) {
          setLastError(err instanceof Error ? err.message : 'Failed to start server stream');
        }
      } else {
        await sendRazerModeForStrip(strip, true);
        // Ensure Cloud+Bridge strip starts actively streaming immediately
        setStripDraftModes((prev) => ({ ...prev, [strip.id]: false }));
        setStripStatuses((prev) => ({
          ...prev,
          [strip.id]: { isStreaming: true, framesSent: 0 },
        }));
      }
    },
    [
      isCloudHosted,
      checkLocalBridge,
      handleSelectStrip,
      sendRazerModeForStrip,
      applyServerStripStatuses,
      appendLog,
      clearStripFadeIn,
    ]
  );

  const handleToggleStream = useCallback(() => {
    void handleToggleStripStream(selectedStripIdRef.current);
  }, [handleToggleStripStream]);

  const handleDeleteStrip = useCallback(
    async (stripId: string) => {
      const current = stripsRef.current;
      if (current.length <= 1) return;

      const target = current.find((s) => s.id === stripId);
      if (target && stripStatusesRef.current[stripId]?.isStreaming) {
        await handleToggleStripStream(stripId);
      }

      const remaining = current.filter((s) => s.id !== stripId);
      if (remaining.length === 0) return;

      clearStripFadeIn(stripId);
      enginesMapRef.current.delete(stripId);
      colorsMapRef.current.delete(stripId);
      inFlightByStripRef.current.delete(stripId);

      skipNextLiveSyncRef.current = true;
      setStrips(remaining);
      if (selectedStripIdRef.current === stripId) {
        setSelectedStripId(remaining[0].id);
      }
      setStripStatuses((prev) => {
        const next = { ...prev };
        delete next[stripId];
        return next;
      });
    },
    [handleToggleStripStream, clearStripFadeIn]
  );

  const handleDiscoverDevices = useCallback(async (): Promise<DiscoveredDevice[]> => {
    if (isCloudHosted && !bridgeConnectedRef.current) {
      const connected = await checkLocalBridge(true);
      if (!connected) {
        setLastError(
          'Scan cannot reach your home Wi-Fi from Cloud Run. Start the Local LAN Bridge below (`node govee-lan-bridge.mjs`), then click Scan Local LAN again.'
        );
        return [];
      }
    }

    setIsScanning(true);
    setLastError(null);
    try {
      const res = await fetch(getApiEndpoint('discover'), { method: 'POST' });
      const data = await res.json();
      const found: DiscoveredDevice[] = Array.isArray(data.devices) ? data.devices : [];
      setDiscoveredDevices(found);
      if (found.length === 0) {
        setLastError(
          'No Govee devices replied to local multicast scan (239.255.255.250:4001). Confirm your computer is on the same Wi-Fi VLAN as the lights (not guest Wi-Fi/VPN) and LAN Control is enabled, or type the IP and click Test IP.'
        );
      }
      return found;
    } catch {
      if (bridgeConnectedRef.current) setBridgeConnected(false);
      setLastError('Unable to reach local UDP scanner. Make sure govee-lan-bridge.mjs is running.');
      return [];
    } finally {
      setIsScanning(false);
    }
  }, [getApiEndpoint, isCloudHosted, checkLocalBridge]);

  // Layer mutation handlers (scoped to currently selected light strip; disabled while a rotation preset is active)
  const handleAddLayer = (type: EffectType) => {
    if (isActiveCombo) return;
    const newLayer = createLayer(type);
    setLayers((prev) => [...prev, newLayer]);
    setSelectedLayerId(newLayer.id);
  };

  const handleUpdateLayer = (id: string, patch: Partial<EffectLayer>) => {
    if (isActiveCombo) return;
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const handleUpdateParam = <K extends keyof EffectParams>(
    id: string,
    key: K,
    value: EffectParams[K]
  ) => {
    if (isActiveCombo) return;
    setLayers((prev) =>
      prev.map((l) =>
        l.id === id ? { ...l, params: { ...l.params, [key]: value } } : l
      )
    );
  };

  const handleChangeEffectType = (id: string, nextType: EffectType) => {
    if (isActiveCombo) return;
    const def = EFFECT_DEFINITIONS[nextType];
    setLayers((prev) =>
      prev.map((l) =>
        l.id === id
          ? {
              ...l,
              type: nextType,
              name: def.label,
              params: {
                ...def.defaultParams,
                puckColors: { ...(def.defaultParams.puckColors || {}) },
              },
            }
          : l
      )
    );
  };

  const handleResetLayerParams = (id: string) => {
    if (isActiveCombo) return;
    setLayers((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        const defaults = EFFECT_DEFINITIONS[l.type].defaultParams;
        return {
          ...l,
          params: {
            ...defaults,
            puckColors: { ...(defaults.puckColors || {}) },
          },
        };
      })
    );
  };

  const handleToggleEnabled = (id: string) => {
    if (isActiveCombo) return;
    setLayers((prev) =>
      prev.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l))
    );
  };

  const handleToggleSolo = (id: string) => {
    if (isActiveCombo) return;
    setLayers((prev) =>
      prev.map((l) => (l.id === id ? { ...l, solo: !l.solo } : { ...l, solo: false }))
    );
  };

  const handleMoveLayer = (id: string, direction: 'up' | 'down') => {
    if (isActiveCombo) return;
    setLayers((prev) => {
      const idx = prev.findIndex((l) => l.id === id);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  };

  const handleDuplicateLayer = (id: string) => {
    if (isActiveCombo) return;
    setLayers((prev) => {
      const idx = prev.findIndex((l) => l.id === id);
      if (idx === -1) return prev;
      const orig = prev[idx];
      const dup: EffectLayer = {
        ...orig,
        id: `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${orig.name} Copy`,
        solo: false,
        params: {
          ...orig.params,
          puckColors: orig.params.puckColors ? { ...orig.params.puckColors } : {},
        },
      };
      const next = [...prev];
      next.splice(idx + 1, 0, dup);
      setSelectedLayerId(dup.id);
      return next;
    });
  };

  const handleDeleteLayer = (id: string) => {
    if (isActiveCombo) return;
    setLayers((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((l) => l.id !== id);
      if (selectedLayerId === id && next.length > 0) {
        setSelectedLayerId(next[next.length - 1].id);
      }
      return next;
    });
  };

  // Switch out of an active rotation preset and make the currently playing preset the active editable preset
  const handleEditCurrentComboPreset = useCallback(() => {
    const sid = selectedStripIdRef.current;
    const target = activeComboSubPreset;
    updateStripById(sid, (s) => ({
      ...s,
      activePresetId: target ? target.id : null,
      comboStepIndex: 0,
    }));
    setActiveTab('studio');
  }, [activeComboSubPreset, updateStripById]);

  const handleSaveActivePresetChanges = useCallback(() => {
    if (!activePresetId) return;
    const existing = allPresets.find((p) => p.id === activePresetId);
    const targetPreset =
      existing && isComboPreset(existing) ? activeComboSubPreset : existing;
    if (!targetPreset) return;

    const isBuiltin = BUILTIN_PRESET_IDS.has(targetPreset.id);
    const updated: ScenePreset = {
      ...targetPreset,
      masterBrightness,
      layers: cloneLayers(layers),
    };

    setCustomPresets((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      return exists
        ? prev.map((p) => (p.id === updated.id ? updated : p))
        : [updated, ...prev];
    });

    fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: updated }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok && Array.isArray(data.customPresets)) {
          setCustomPresets(data.customPresets);
        }
      })
      .catch(() => {});

    setLastExecutedNote(
      isBuiltin
        ? `Saved changes to built-in preset "${updated.name}" (persisted across container updates).`
        : `Saved changes to preset "${updated.name}".`
    );

    setPresetSavedFlash(true);
    if (presetSavedTimerRef.current !== null) {
      window.clearTimeout(presetSavedTimerRef.current);
    }
    presetSavedTimerRef.current = window.setTimeout(() => {
      setPresetSavedFlash(false);
      presetSavedTimerRef.current = null;
    }, 2500);
  }, [activePresetId, activeComboSubPreset, allPresets, masterBrightness, layers]);

  useEffect(() => {
    setPresetSavedFlash(false);
    if (presetSavedTimerRef.current !== null) {
      window.clearTimeout(presetSavedTimerRef.current);
      presetSavedTimerRef.current = null;
    }
  }, [activePresetId, selectedStrip.id]);

  useEffect(() => {
    return () => {
      if (presetSavedTimerRef.current !== null) {
        window.clearTimeout(presetSavedTimerRef.current);
      }
    };
  }, []);

  const handleResetBuiltinPreset = useCallback(
    (id: string) => {
      const stock = getBuiltinPresetById(id);
      if (!stock) return;

      setCustomPresets((prev) => prev.filter((p) => p.id !== id));

      if (activePresetId === id) {
        const freshLayers = cloneLayers(stock.layers);
        setLayers(freshLayers);
        setMasterBrightness(stock.masterBrightness);
        setSelectedLayerId(freshLayers[freshLayers.length - 1]?.id || '');
        getEngineForStrip(selectedStripIdRef.current).reset();
      }

      fetch(`/api/presets/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok && Array.isArray(data.customPresets)) {
            setCustomPresets(data.customPresets);
          }
        })
        .catch(() => {});

      setLastExecutedNote(`Reset built-in preset "${stock.name}" back to factory defaults.`);
    },
    [activePresetId, setLayers, setMasterBrightness, setSelectedLayerId, getEngineForStrip]
  );

  const handleRecallLive = useCallback(
    async (enterLiveSync = true) => {
      const targetId = selectedStripIdRef.current;
      setIsRecallingLive(true);
      setLastError(null);
      try {
        const res = await fetch('/api/schedule/state');
        const data = await res.json();
        if (!res.ok || !data?.ok || !data.state) {
          throw new Error(data?.error || 'Could not load active state from lighting backend.');
        }

        skipNextLiveSyncRef.current = true;
        setRecallNonce((n) => n + 1);

        if (Array.isArray(data.state.customPresets)) {
          setCustomPresets(data.state.customPresets);
        }

        const serverStrips: LightStrip[] = Array.isArray(data.state.strips)
          ? data.state.strips
          : [];
        const matched = serverStrips.find((s) => s.id === targetId);
        const stripStatus = data.stripStatuses?.[targetId];

        if (matched) {
          const hydratedLayers = cloneLayers(matched.layers);
          updateStripById(targetId, (prev) => ({
            ...prev,
            name: matched.name || prev.name,
            device: sanitizeClientDevice(matched.device),
            previewSettings: matched.previewSettings
              ? sanitizeClientPreviewSettings(matched.previewSettings)
              : prev.previewSettings,
            layers: hydratedLayers.length > 0 ? hydratedLayers : prev.layers,
            masterBrightness:
              typeof matched.masterBrightness === 'number'
                ? matched.masterBrightness
                : prev.masterBrightness,
            activePresetId:
              typeof matched.activePresetId === 'string' || matched.activePresetId === null
                ? matched.activePresetId
                : prev.activePresetId,
            comboStepIndex:
              typeof stripStatus?.comboStepIndex === 'number'
                ? stripStatus.comboStepIndex
                : matched.comboStepIndex ?? 0,
          }));
          if (hydratedLayers.length > 0) {
            setSelectedLayerByStrip((prev) => ({
              ...prev,
              [targetId]: hydratedLayers[hydratedLayers.length - 1]?.id || '',
            }));
          }
        } else if (Array.isArray(data.state.layers) && data.state.layers.length > 0) {
          const hydratedLayers = cloneLayers(data.state.layers);
          updateStripById(targetId, (prev) => ({
            ...prev,
            layers: hydratedLayers,
            masterBrightness:
              typeof data.state.masterBrightness === 'number'
                ? data.state.masterBrightness
                : prev.masterBrightness,
            activePresetId:
              typeof data.state.activePresetId === 'string' || data.state.activePresetId === null
                ? data.state.activePresetId
                : prev.activePresetId,
            comboStepIndex: typeof data.comboStepIndex === 'number' ? data.comboStepIndex : 0,
          }));
          setSelectedLayerByStrip((prev) => ({
            ...prev,
            [targetId]: hydratedLayers[hydratedLayers.length - 1]?.id || '',
          }));
        }

        setComboLastSwitchAtByStrip((prev) => ({ ...prev, [targetId]: Date.now() }));
        getEngineForStrip(targetId).reset();

        if (!data.isCloudHosted) {
          setHeadlessStreaming(Boolean(data.headlessStreaming));
          if (data.stripStatuses) {
            applyServerStripStatuses(data.stripStatuses);
          }
        }
        setServerSyncedAt(data.state.updatedAt || Date.now());

        if (enterLiveSync) {
          setStripDraftModes((prev) => ({ ...prev, [targetId]: false }));
        }

        const sceneLabel =
          stripStatus?.activePresetName ||
          (typeof data.activePresetName === 'string' && data.activePresetName
            ? data.activePresetName
            : 'Current Scene');
        const liveFlag = Boolean(stripStatus?.isStreaming ?? data.isStreaming);
        const stripName = matched?.name || 'selected strip';
        setLastExecutedNote(
          `Recalled active backend scene "${sceneLabel}" for ${stripName}${liveFlag ? ' (live stream active)' : ' (stream idle)'} without pushing to lights.`
        );
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Failed to recall active backend scene');
      } finally {
        setIsRecallingLive(false);
      }
    },
    [updateStripById, getEngineForStrip, applyServerStripStatuses]
  );

  const handleToggleDraftMode = useCallback(
    (nextDraft: boolean) => {
      const sid = selectedStripIdRef.current;
      if (!nextDraft && !isCloudHosted && !bridgeConnectedRef.current) {
        void handleRecallLive(true);
        return;
      }
      setStripDraftModes((prev) => ({ ...prev, [sid]: nextDraft }));
    },
    [handleRecallLive, isCloudHosted]
  );

  const handleGoLive = useCallback(async () => {
    const current =
      stripsRef.current.find((s) => s.id === selectedStripIdRef.current) ||
      stripsRef.current[0];
    if (!current) return;
    const dev = current.device;
    const useServerSideStream = !isCloudHosted && !bridgeConnectedRef.current;
    const stripLive = Boolean(stripStatusesRef.current[current.id]?.isStreaming);

    if (!isValidPrivateLanIp(dev.ip)) {
      setLastError('Enter a valid private LAN IP address before going live.');
      setActiveTab('lan');
      return;
    }
    setLastError(null);
    clearStripFadeIn(current.id);

    try {
      if (useServerSideStream) {
        if (stripLive) {
          const res = await fetch('/api/schedule/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              stripId: current.id,
              device: dev,
              layers: current.layers,
              masterBrightness: current.masterBrightness,
              activePresetId: current.activePresetId,
              comboStepIndex: current.comboStepIndex ?? 0,
              resetEngine: true,
              reason: 'go_live',
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || 'Failed to push live scene to server stream');
          }
          setServerSyncedAt(data.updatedAt || Date.now());
          if (data.stripStatuses) applyServerStripStatuses(data.stripStatuses);
          setLastExecutedNote(`Pushed draft scene live to ${current.name} (${dev.ip}).`);
        } else {
          const res = await fetch('/api/govee/stream/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              stripId: current.id,
              stripName: current.name,
              device: dev,
              layers: current.layers,
              masterBrightness: current.masterBrightness,
              activePresetId: current.activePresetId,
              comboStepIndex: current.comboStepIndex ?? 0,
              label: 'Push Live',
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || 'Failed to start live LAN stream');
          }
          setHeadlessStreaming(Boolean(data.headlessStreaming ?? true));
          if (data.stripStatuses) {
            applyServerStripStatuses(data.stripStatuses);
          } else {
            setStripStatuses((prev) => ({
              ...prev,
              [current.id]: { isStreaming: true, framesSent: 0 },
            }));
          }
          setLastExecutedNote(`Started live scene stream to ${current.name} (${dev.ip}).`);
        }
        return;
      }

      const effBr = effectiveBrightnessMapRef.current.get(current.id) ?? current.masterBrightness;
      const hwLevel = effBr < 1 ? 1 : Math.max(1, Math.min(100, Math.round(effBr)));
      const frameScale = effBr < 1 ? Math.max(0, Math.min(1, effBr)) : 1;
      const sourceFrame = fullColorsMapRef.current.get(current.id) ?? colorsRef.current;
      const resampled = resampleLedArray(
        sourceFrame,
        dev.razerOutputCount,
        dev.reverseOrder
      );
      const compactRgb =
        frameScale >= 0.999
          ? resampled.map((c) => [c.r, c.g, c.b])
          : resampled.map((c) => [
              Math.round(c.r * frameScale),
              Math.round(c.g * frameScale),
              Math.round(c.b * frameScale),
            ]);

      bridgeHwBrightnessRef.current.set(current.id, { level: hwLevel, sentAt: Date.now() });
      await fetch(getApiEndpoint('brightness'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: dev.ip, level: hwLevel }),
      }).catch(() => {});

      await fetch(getApiEndpoint('razer-mode'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: dev.ip, enabled: true, stripId: current.id }),
      }).catch(() => {});

      const res = await fetch(getApiEndpoint('frame'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: dev.ip,
          colors: compactRgb,
          gradient: dev.gradientMode,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to send live frame');
      }
      setStripStatuses((prev) => ({
        ...prev,
        [current.id]: {
          isStreaming: Boolean(prev[current.id]?.isStreaming),
          framesSent: (prev[current.id]?.framesSent ?? 0) + 1,
        },
      }));
      setLastExecutedNote(`Live frame successfully pushed to ${current.name} (${dev.ip})!`);
    } catch (err) {
      if (bridgeConnectedRef.current) setBridgeConnected(false);
      setLastError(err instanceof Error ? err.message : 'Go live failed');
    }
  }, [getApiEndpoint, isCloudHosted, applyServerStripStatuses, clearStripFadeIn]);

  // Presets & Preset Combo rotation handlers (scoped to selected strip)
  const applyPresetToStrip = useCallback(
    (stripId: string, preset: ScenePreset) => {
      clearStripFadeIn(stripId);
      if (isComboPreset(preset)) {
        const resolved = resolveComboPresets(preset, allPresets);
        const firstStep = resolved[0];
        const sourceLayers = firstStep ? firstStep.layers : preset.layers;
        const freshLayers = cloneLayers(sourceLayers);
        updateStripById(stripId, (s) => ({
          ...s,
          layers: freshLayers.length > 0 ? freshLayers : s.layers,
          masterBrightness: firstStep ? firstStep.masterBrightness : preset.masterBrightness,
          activePresetId: preset.id,
          comboStepIndex: 0,
        }));
        if (freshLayers.length > 0) {
          setSelectedLayerByStrip((prev) => ({
            ...prev,
            [stripId]: freshLayers[freshLayers.length - 1]?.id || '',
          }));
        }
        setComboLastSwitchAtByStrip((prev) => ({ ...prev, [stripId]: Date.now() }));
        getEngineForStrip(stripId).reset();
        return;
      }

      const freshLayers = cloneLayers(preset.layers);
      updateStripById(stripId, (s) => ({
        ...s,
        layers: freshLayers,
        masterBrightness: preset.masterBrightness,
        activePresetId: preset.id,
        comboStepIndex: 0,
      }));
      setSelectedLayerByStrip((prev) => ({
        ...prev,
        [stripId]: freshLayers[freshLayers.length - 1]?.id || '',
      }));
      getEngineForStrip(stripId).reset();
    },
    [allPresets, updateStripById, getEngineForStrip, clearStripFadeIn]
  );

  const handleApplyPreset = useCallback(
    (preset: ScenePreset) => {
      applyPresetToStrip(selectedStripIdRef.current, preset);
    },
    [applyPresetToStrip]
  );

  const handleSelectStripPresetFromHome = useCallback(
    (stripId: string, preset: ScenePreset) => {
      applyPresetToStrip(stripId, preset);

      // Immediately sync non-selected (or draft) strips to backend so Home preset selection takes effect live
      if (stripId !== selectedStripIdRef.current || Boolean(stripDraftModesRef.current[stripId])) {
        const resolved = isComboPreset(preset) ? resolveComboPresets(preset, allPresets) : [];
        const firstStep = resolved[0];
        const nextLayers = cloneLayers(firstStep ? firstStep.layers : preset.layers);
        const nextBrightness = firstStep ? firstStep.masterBrightness : preset.masterBrightness;

        fetch('/api/schedule/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            stripId,
            layers: nextLayers,
            masterBrightness: nextBrightness,
            activePresetId: preset.id,
            comboStepIndex: 0,
            resetEngine: true,
          }),
        })
          .then((r) => r.json())
          .then((data) => {
            if (data?.ok) {
              setServerSyncedAt(data.updatedAt || Date.now());
              setHeadlessStreaming(Boolean(data.headlessStreaming));
            }
          })
          .catch(() => {});
      }
    },
    [applyPresetToStrip, allPresets]
  );

  const handleSelectComboStep = useCallback(
    (stepIndex: number) => {
      if (activeComboSteps.length === 0) return;
      const sid = selectedStripIdRef.current;
      const safeIdx =
        ((stepIndex % activeComboSteps.length) + activeComboSteps.length) %
        activeComboSteps.length;
      const target = activeComboSteps[safeIdx];
      const freshLayers = cloneLayers(target.layers);
      updateStripById(sid, (s) => ({
        ...s,
        layers: freshLayers,
        masterBrightness: target.masterBrightness,
        comboStepIndex: safeIdx,
      }));
      setSelectedLayerByStrip((prev) => ({
        ...prev,
        [sid]: freshLayers[freshLayers.length - 1]?.id || '',
      }));
      setComboLastSwitchAtByStrip((prev) => ({ ...prev, [sid]: Date.now() }));
      getEngineForStrip(sid).reset();
    },
    [activeComboSteps, updateStripById, getEngineForStrip]
  );

  const handleSkipComboNext = useCallback(() => {
    if (!activePreset || !isComboPreset(activePreset) || activeComboSteps.length < 2) return;
    const currentIdx = comboStepIndex % activeComboSteps.length;
    let nextIdx: number;
    if (activePreset.comboShuffle) {
      nextIdx = Math.floor(Math.random() * (activeComboSteps.length - 1));
      if (nextIdx >= currentIdx) nextIdx += 1;
    } else {
      nextIdx = (currentIdx + 1) % activeComboSteps.length;
    }
    handleSelectComboStep(nextIdx);
  }, [activePreset, activeComboSteps, comboStepIndex, handleSelectComboStep]);

  // Automatic timed combo rotation for the selected strip (when playing) AND any background streaming strips in Cloud+Bridge mode
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      const useBrowserBridge = isCloudHostedRef.current || bridgeConnectedRef.current;
      const activeId = selectedStripIdRef.current;
      const statuses = stripStatusesRef.current;

      for (const strip of stripsRef.current) {
        const isSelected = strip.id === activeId;
        const shouldTick =
          (isSelected && isPlayingRef.current) ||
          (!isSelected && useBrowserBridge && Boolean(statuses[strip.id]?.isStreaming));
        if (!shouldTick || !strip.activePresetId) continue;

        const preset = allPresets.find((p) => p.id === strip.activePresetId);
        if (!preset || !isComboPreset(preset)) continue;
        const steps = resolveComboPresets(preset, allPresets);
        if (steps.length < 2) continue;

        const intervalMs =
          Math.max(5, Math.min(86400, Number(preset.comboIntervalSec) || 60)) * 1000;
        const lastSwitch = comboLastSwitchAtByStrip[strip.id] ?? 0;
        if (now - lastSwitch < intervalMs) continue;

        const currentIdx = (strip.comboStepIndex ?? 0) % steps.length;
        let nextIdx: number;
        if (preset.comboShuffle) {
          nextIdx = Math.floor(Math.random() * (steps.length - 1));
          if (nextIdx >= currentIdx) nextIdx += 1;
        } else {
          nextIdx = (currentIdx + 1) % steps.length;
        }
        const target = steps[nextIdx];
        const freshLayers = cloneLayers(target.layers);
        updateStripById(strip.id, (s) => ({
          ...s,
          layers: freshLayers,
          masterBrightness: target.masterBrightness,
          comboStepIndex: nextIdx,
        }));
        if (isSelected) {
          setSelectedLayerByStrip((prev) => ({
            ...prev,
            [strip.id]: freshLayers[freshLayers.length - 1]?.id || '',
          }));
        }
        setComboLastSwitchAtByStrip((prev) => ({ ...prev, [strip.id]: now }));
        getEngineForStrip(strip.id).reset();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [allPresets, comboLastSwitchAtByStrip, updateStripById, getEngineForStrip]);

  // Execute a global schedule rule against ONLY its targeted light strip(s) (or all strips if none specified)
  const executeScheduleRule = useCallback(
    async (rule: ScheduleRule, timing?: { startMs: number; endMs: number }) => {
      const timeLabel = new Date().toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      });
      const allStrips = stripsRef.current;
      const targetIds = Array.isArray(rule.targetStripIds)
        ? rule.targetStripIds.filter((id) => allStrips.some((s) => s.id === id))
        : [];
      const targetStrips =
        targetIds.length > 0
          ? allStrips.filter((s) => targetIds.includes(s.id))
          : allStrips;

      if (targetStrips.length === 0) return;

      const useServerSideStream = !isCloudHosted && !bridgeConnectedRef.current;
      const targetNames = targetStrips.map((s) => s.name).join(', ');
      const fadeMins = getRuleFadeInMinutes(rule);
      const startMs = timing?.startMs ?? Date.now();
      const endMs = timing?.endMs ?? startMs + fadeMins * 60000;

      if (rule.action === 'turn_off') {
        let lanCount = 0;
        for (const strip of targetStrips) {
          clearStripFadeIn(strip.id);
          setStripStatuses((prev) => ({
            ...prev,
            [strip.id]: { isStreaming: false, framesSent: prev[strip.id]?.framesSent ?? 0 },
          }));
          if (useServerSideStream) {
            await fetch('/api/govee/stream/stop', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ stripId: strip.id }),
            })
              .then((r) => r.json())
              .then((d) => {
                if (typeof d?.headlessStreaming === 'boolean') {
                  setHeadlessStreaming(d.headlessStreaming);
                }
                if (d?.stripStatuses) applyServerStripStatuses(d.stripStatuses);
              })
              .catch(() => {});
          }
          const canSend =
            isValidPrivateLanIp(strip.device.ip) && (!isCloudHosted || bridgeConnectedRef.current);
          if (canSend) {
            if (!useServerSideStream) await sendRazerModeForStrip(strip, false);
            await sendPowerForStrip(strip, false);
            lanCount++;
          }
        }
        setLastExecutedNote(
          lanCount > 0
            ? `${timeLabel} · "${rule.name}" stopped stream and turned OFF ${targetNames}.`
            : `${timeLabel} · "${rule.name}" stopped local stream for ${targetNames} (connect LAN Bridge or Docker to power off hardware).`
        );
        return;
      }

      if (rule.action === 'turn_on') {
        let lanCount = 0;
        for (const strip of targetStrips) {
          clearStripFadeIn(strip.id);
          setStripStatuses((prev) => ({
            ...prev,
            [strip.id]: { isStreaming: false, framesSent: prev[strip.id]?.framesSent ?? 0 },
          }));
          if (useServerSideStream) {
            await fetch('/api/govee/stream/stop', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ stripId: strip.id }),
            })
              .then((r) => r.json())
              .then((d) => {
                if (typeof d?.headlessStreaming === 'boolean') {
                  setHeadlessStreaming(d.headlessStreaming);
                }
                if (d?.stripStatuses) applyServerStripStatuses(d.stripStatuses);
              })
              .catch(() => {});
          }
          const canSend =
            isValidPrivateLanIp(strip.device.ip) && (!isCloudHosted || bridgeConnectedRef.current);
          if (canSend) {
            if (useServerSideStream) {
              await sendPowerForStrip(
                strip,
                true,
                fadeMins > 0 ? { fadeInMinutes: fadeMins, label: rule.name } : undefined
              );
            } else {
              await sendRazerModeForStrip(strip, false);
              if (fadeMins > 0) {
                await fetch(getApiEndpoint('brightness'), {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ ip: strip.device.ip, level: 1 }),
                }).catch(() => {});
                await sendPowerForStrip(strip, true);
                let lastLevel = 1;
                const ip = strip.device.ip;
                const hwTimer = window.setInterval(() => {
                  const nowMs = Date.now();
                  if (nowMs >= endMs) {
                    window.clearInterval(hwTimer);
                    hardwareFadeTimersRef.current.delete(strip.id);
                    if (lastLevel !== 100) {
                      fetch(getApiEndpoint('brightness'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ip, level: 100 }),
                      }).catch(() => {});
                    }
                    return;
                  }
                  const level = Math.max(
                    1,
                    Math.min(100, Math.round(computeFadeInBrightness(nowMs, startMs, endMs, 100)))
                  );
                  if (level !== lastLevel) {
                    lastLevel = level;
                    fetch(getApiEndpoint('brightness'), {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ ip, level }),
                    }).catch(() => {});
                  }
                }, 5000);
                hardwareFadeTimersRef.current.set(strip.id, hwTimer);
              } else {
                await sendPowerForStrip(strip, true);
              }
            }
            lanCount++;
          }
        }
        setLastExecutedNote(
          lanCount > 0
            ? fadeMins > 0
              ? `${timeLabel} · "${rule.name}" started ${fadeMins}m fade-in (0% → 100%) on ${targetNames}.`
              : `${timeLabel} · "${rule.name}" turned ON ${targetNames}.`
            : `${timeLabel} · "${rule.name}" triggered Turn On for ${targetNames} (connect LAN Bridge or Docker to control hardware).`
        );
        return;
      }

      // start_scene
      const matchedPreset =
        rule.presetId !== 'current'
          ? allPresets.find((p) => p.id === rule.presetId) || null
          : null;
      const sceneLabel = matchedPreset ? matchedPreset.name : 'Current Strip Layers';

      setIsPlaying(true);
      let streamedCount = 0;

      for (const strip of targetStrips) {
        let targetLayers = strip.layers;
        let targetBrightness = strip.masterBrightness;
        let targetPresetId = strip.activePresetId;

        if (matchedPreset) {
          applyPresetToStrip(strip.id, matchedPreset);
          const resolvedFirst = isComboPreset(matchedPreset)
            ? resolveComboPresets(matchedPreset, allPresets)[0]
            : matchedPreset;
          targetLayers = cloneLayers(resolvedFirst ? resolvedFirst.layers : matchedPreset.layers);
          targetBrightness = resolvedFirst
            ? resolvedFirst.masterBrightness
            : matchedPreset.masterBrightness;
          targetPresetId = matchedPreset.id;
        } else {
          clearStripFadeIn(strip.id);
        }

        if (fadeMins > 0) {
          targetBrightness = 100;
          updateStripById(strip.id, (s) => ({ ...s, masterBrightness: 100 }));
          fadeInByStripRef.current.set(strip.id, {
            startMs,
            endMs,
            targetBrightness: 100,
            ruleName: rule.name,
          });
        }

        const canSend =
          isValidPrivateLanIp(strip.device.ip) && (!isCloudHosted || bridgeConnectedRef.current);
        if (canSend) {
          streamedCount++;
          setStripStatuses((prev) => ({
            ...prev,
            [strip.id]: { isStreaming: true, framesSent: 0 },
          }));
          if (useServerSideStream) {
            await fetch('/api/govee/stream/start', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                stripId: strip.id,
                stripName: strip.name,
                device: strip.device,
                layers: targetLayers,
                masterBrightness: targetBrightness,
                activePresetId: targetPresetId,
                comboStepIndex: 0,
                label: rule.name,
                fadeInMinutes: fadeMins,
              }),
            })
              .then((r) => r.json())
              .then((d) => {
                if (typeof d?.headlessStreaming === 'boolean') {
                  setHeadlessStreaming(d.headlessStreaming);
                }
                if (d?.stripStatuses) applyServerStripStatuses(d.stripStatuses);
              })
              .catch(() => {});
          } else {
            await sendPowerForStrip(strip, true);
            await sendRazerModeForStrip(strip, true);
            setStripDraftModes((prev) => ({ ...prev, [strip.id]: false }));
          }
        }
      }

      setLastExecutedNote(
        streamedCount > 0
          ? fadeMins > 0
            ? `${timeLabel} · "${rule.name}" started ${fadeMins}m fade-in (0% → 100%) of "${sceneLabel}" on ${targetNames}.`
            : `${timeLabel} · "${rule.name}" started "${sceneLabel}" on ${targetNames}.`
          : fadeMins > 0
            ? `${timeLabel} · "${rule.name}" started ${fadeMins}m preview fade-in (0% → 100%) of "${sceneLabel}" for ${targetNames} (connect LAN Bridge or Docker to stream to hardware).`
            : `${timeLabel} · "${rule.name}" loaded "${sceneLabel}" for ${targetNames} in preview (connect LAN Bridge or Docker to stream to hardware).`
      );
    },
    [
      allPresets,
      applyPresetToStrip,
      clearStripFadeIn,
      getApiEndpoint,
      isCloudHosted,
      sendPowerForStrip,
      sendRazerModeForStrip,
      applyServerStripStatuses,
      updateStripById,
    ]
  );

  // Browser-side schedule evaluator (handles Cloud Run + Local Bridge mode; Docker/local executes headlessly in server.ts)
  useEffect(() => {
    if (!schedule.enabled) return;
    if (!isCloudHosted && !bridgeConnected) return;

    const timer = window.setInterval(() => {
      const now = new Date();
      const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;

      if (triggeredBrowserKeysRef.current.size > 200) {
        triggeredBrowserKeysRef.current.clear();
      }

      for (const rule of schedule.rules) {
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

          const resolved = resolveRuleStartTimeForDate(rule, candidateDate, schedule.location);
          if (!resolved) continue;

          const start = resolved.startAt;
          if (
            start.getFullYear() === now.getFullYear() &&
            start.getMonth() === now.getMonth() &&
            start.getDate() === now.getDate() &&
            start.getHours() === now.getHours() &&
            start.getMinutes() === now.getMinutes()
          ) {
            const key = `${rule.id}@${minuteKey}`;
            if (!triggeredBrowserKeysRef.current.has(key)) {
              triggeredBrowserKeysRef.current.add(key);
              void executeScheduleRule(rule, {
                startMs: resolved.startAt.getTime(),
                endMs: resolved.scheduledAt.getTime(),
              });
            }
            break;
          }
        }
      }
    }, 5000);

    return () => window.clearInterval(timer);
  }, [schedule, isCloudHosted, bridgeConnected, executeScheduleRule]);

  const handleSaveCustomPreset = (name: string, description: string) => {
    const created: ScenePreset = {
      id: `custom-${Date.now()}`,
      name,
      category: 'Custom',
      description,
      masterBrightness,
      layers: cloneLayers(layers),
    };
    setCustomPresets((prev) => [created, ...prev]);
    setActivePresetId(created.id);

    fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: created }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok && Array.isArray(data.customPresets)) {
          setCustomPresets(data.customPresets);
        }
      })
      .catch(() => {});
  };

  const handleSaveComboPreset = (combo: ScenePreset, activateImmediately = false) => {
    const resolvedFirst = resolveComboPresets(combo, allPresets)[0];
    const normalized: ScenePreset = {
      ...combo,
      category: 'Combo',
      masterBrightness: resolvedFirst ? resolvedFirst.masterBrightness : combo.masterBrightness,
      layers: resolvedFirst ? cloneLayers(resolvedFirst.layers) : cloneLayers(combo.layers),
    };

    setCustomPresets((prev) => {
      const exists = prev.some((p) => p.id === normalized.id);
      return exists
        ? prev.map((p) => (p.id === normalized.id ? normalized : p))
        : [normalized, ...prev];
    });

    if (activateImmediately || activePresetId === normalized.id) {
      const sid = selectedStripIdRef.current;
      if (resolvedFirst) {
        const freshLayers = cloneLayers(resolvedFirst.layers);
        updateStripById(sid, (s) => ({
          ...s,
          layers: freshLayers,
          masterBrightness: resolvedFirst.masterBrightness,
          activePresetId: normalized.id,
          comboStepIndex: 0,
        }));
        setSelectedLayerByStrip((prev) => ({
          ...prev,
          [sid]: freshLayers[freshLayers.length - 1]?.id || '',
        }));
      } else {
        setActivePresetId(normalized.id);
        setComboStepIndex(0);
      }
      setComboLastSwitchAtByStrip((prev) => ({ ...prev, [sid]: Date.now() }));
      getEngineForStrip(sid).reset();
    }

    fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: normalized }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok && Array.isArray(data.customPresets)) {
          setCustomPresets(data.customPresets);
        }
      })
      .catch(() => {});
  };

  const handleDeleteCustomPreset = (id: string) => {
    setCustomPresets((prev) => prev.filter((p) => p.id !== id));
    setStrips((prev) =>
      prev.map((s) => (s.activePresetId === id ? { ...s, activePresetId: null } : s))
    );

    fetch(`/api/presets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok && Array.isArray(data.customPresets)) {
          setCustomPresets(data.customPresets);
        }
      })
      .catch(() => {});
  };

  const handleImportPreset = (imported: ScenePreset) => {
    setCustomPresets((prev) => [imported, ...prev]);
    handleApplyPreset(imported);

    fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: imported }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok && Array.isArray(data.customPresets)) {
          setCustomPresets(data.customPresets);
        }
      })
      .catch(() => {});
  };

  const handleExportCurrentScene = () => {
    const current = allPresets.find((p) => p.id === activePresetId);
    const activeName = current?.name || 'Eave Studio Scene';
    const payload =
      current && isComboPreset(current)
        ? {
            name: current.name,
            category: 'Combo',
            description: current.description || 'Exported preset combo from Eave Studio',
            masterBrightness: current.masterBrightness,
            comboPresetIds: current.comboPresetIds,
            comboIntervalSec: current.comboIntervalSec,
            comboShuffle: Boolean(current.comboShuffle),
            layers,
          }
        : {
            name: activeName,
            description: 'Exported from Eave Studio',
            masterBrightness,
            layers,
          };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const persistPaletteToServer = useCallback((next: ColorSwatch[]) => {
    fetch('/api/palette', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colorPalette: next }),
    }).catch(() => {});
  }, []);

  const handleAddPaletteSwatch = useCallback(
    (hex: string, name?: string) => {
      const cleaned = hex.trim().toUpperCase();
      if (!/^#[0-9A-F]{6}$/.test(cleaned)) return;
      const normalized = sanitizeHexColor(cleaned);
      const swatch: ColorSwatch = {
        id: `sw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: name?.trim() ? name.trim().slice(0, 32) : normalized,
        hex: normalized,
      };
      setColorPalette((prev) => {
        const next = [...prev, swatch].slice(0, 48);
        persistPaletteToServer(next);
        return next;
      });
    },
    [persistPaletteToServer]
  );

  const handleRemovePaletteSwatch = useCallback(
    (id: string) => {
      setColorPalette((prev) => {
        const next = prev.filter((sw) => sw.id !== id);
        persistPaletteToServer(next);
        return next;
      });
    },
    [persistPaletteToServer]
  );

  const handleResetPalette = useCallback(() => {
    const defaults = DEFAULT_COLOR_PALETTE.map((sw) => ({ ...sw }));
    setColorPalette(defaults);
    persistPaletteToServer(defaults);
  }, [persistPaletteToServer]);

  const selectedLayer = layers.find((l) => l.id === selectedLayerId) || layers[layers.length - 1];
  const currentKit = HARDWARE_KITS.find((k) => k.id === device.kitId);
  const kitLabel =
    device.kitId === 'custom'
      ? `${selectedStrip.name} · Custom (${device.ledCount} ${device.ledCount === 1 ? 'LED' : 'LEDs'}${
          device.razerOutputCount !== device.ledCount
            ? ` · ${device.razerOutputCount} segs`
            : ''
        })`
      : currentKit
        ? `${selectedStrip.name} · ${currentKit.label}`
        : `${selectedStrip.name} · ${device.ledCount} LEDs`;
  const activeSceneName =
    allPresets.find((p) => p.id === activePresetId)?.name || 'Custom Layered Scene';

  const handleUpdateMatterConfig = useCallback(
    async (patch: Partial<MatterConfig>): Promise<MatterBridgeStatus | null> => {
      const next: MatterConfig = {
        ...matterConfigRef.current,
        ...patch,
      };
      setMatterConfig(next);
      const res = await fetch('/api/matter/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not update Matter bridge settings.');
      }
      if (data.config) {
        setMatterConfig(data.config);
      }
      return (data.status as MatterBridgeStatus) || null;
    },
    []
  );

  const handleToggleMatterPresetForSelectedStrip = useCallback(
    (presetId: string) => {
      const stripId = selectedStripIdRef.current;
      const current = matterConfigRef.current.exposedPresets;
      const exists = current.some((e) => e.stripId === stripId && e.presetId === presetId);
      const nextExposed = exists
        ? current.filter((e) => !(e.stripId === stripId && e.presetId === presetId))
        : [...current, { stripId, presetId }];
      void handleUpdateMatterConfig({ exposedPresets: nextExposed }).catch(() => {});
    },
    [handleUpdateMatterConfig]
  );

  const exposedMatterPresetIdsForSelectedStrip = useMemo(() => {
    const set = new Set<string>();
    for (const entry of matterConfig.exposedPresets) {
      if (entry.stripId === selectedStrip.id) {
        set.add(entry.presetId);
      }
    }
    return set;
  }, [matterConfig.exposedPresets, selectedStrip.id]);

  const isLightWorkspace = activeTab === 'studio' || activeTab === 'presets';
  const isSettingsWorkspace =
    activeTab === 'lan' ||
    activeTab === 'matter' ||
    activeTab === 'updates' ||
    activeTab === 'logs' ||
    activeTab === 'protocol';
  const selectedPowerBusy = powerBusyByStrip[selectedStrip.id] || null;

  const openSettingsSubTab = (sub: SettingsSubTab) => {
    setLastSettingsSubTab(sub);
    setActiveTab(sub);
  };

  const handleEditStripFromHome = useCallback(
    (stripId: string) => {
      handleSelectStrip(stripId);
      setActiveTab('studio');
    },
    [handleSelectStrip]
  );

  const primaryTabs = [
    { id: 'home', label: 'Home', Icon: Home },
    { id: 'studio', label: 'Live Edit', Icon: SlidersHorizontal },
    { id: 'presets', label: 'Presets', Icon: LayoutGrid },
    { id: 'schedule', label: 'Schedule', Icon: CalendarClock },
  ] as const;

  const settingsTabs = [
    { id: 'lan', label: 'Manage Light Strips', Icon: Wifi },
    { id: 'matter', label: 'Matter / Google Home', Icon: Waypoints },
    { id: 'updates', label: 'Updates', Icon: ArrowDownToLine },
    { id: 'logs', label: 'Logs', Icon: ScrollText },
    { id: 'protocol', label: 'Protocol', Icon: Terminal },
  ] as const;

  return (
    <div className="min-h-screen bg-[#0A0C10] text-[#E6EAF2] flex flex-col">
      {/* Global Top Menu Bar + Persistent Selected-Light Control Bar */}
      <header className="sticky top-0 z-30 bg-[#0A0C10]/95 backdrop-blur border-b border-[#1D222E]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-12 md:h-14 flex items-center justify-between gap-3 sm:gap-6">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="font-display text-base font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Eave Studio
          </button>

          {/* Zone 2: Top-Level Workspace Navigation (Desktop) */}
          <nav
            aria-label="Primary workspace navigation"
            className="hidden md:flex items-center gap-7"
          >
            {primaryTabs.map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`relative py-4 inline-flex items-center gap-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 ${active ? 'text-amber-400' : 'text-[#64748B]'}`}
                  />
                  <span>{label}</span>
                  {active && (
                    <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-500" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Update Notification, PWA Install & Settings */}
          <div className="flex items-center gap-2 shrink-0">
            {updateStatus?.updateAvailable && !isCloudHosted && (
              <button
                type="button"
                onClick={() => openSettingsSubTab('updates')}
                title={
                  updateStatus.latestMessage
                    ? `Update available (${updateStatus.latestCommitShort}): ${updateStatus.latestMessage}`
                    : 'An Eave Studio update is available'
                }
                className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-0 md:h-8 px-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                <span>Update</span>
              </button>
            )}

            <PWAInstallButton />

            <button
              type="button"
              onClick={() => openSettingsSubTab(lastSettingsSubTab)}
              aria-label="Settings"
              aria-current={isSettingsWorkspace ? 'page' : undefined}
              title="Settings — Light Strips, Matter, Updates, Logs, Protocol"
              className={`inline-flex items-center justify-center min-w-[40px] min-h-[40px] md:min-w-0 md:min-h-0 md:w-8 md:h-8 rounded-md border transition-colors shrink-0 cursor-pointer ${
                isSettingsWorkspace
                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-400'
                  : 'bg-[#151A25] hover:bg-[#1B2231] border-[#252D3D] text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Primary Navigation Bar (44px+ tap targets) */}
        <nav
          aria-label="Primary mobile workspace navigation"
          className="md:hidden grid grid-cols-4 border-t border-[#1A1F2B] bg-[#0B0E14]"
        >
          {primaryTabs.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`relative min-h-[44px] py-2 inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active ? 'text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-amber-400' : 'text-[#64748B]'}`}
                />
                <span>{label}</span>
                {active && (
                  <span className="absolute bottom-0 left-2.5 right-2.5 h-0.5 bg-amber-500 rounded-full" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Persistent Selected-Light Control Bar (Shown on Live Edit, Presets, Schedule & Settings; omitted on Home since each card has direct controls) */}
        {activeTab !== 'home' && (
        <div className="bg-[#0D1017] border-t border-[#1A1F2B]">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 min-h-12 py-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {/* Core Selected-Light Controls: Light Selector, Quick On/Off, Stream, Master Brightness */}
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 min-w-0">
              <div className="relative flex items-center min-w-0">
                <select
                  aria-label="Active light strip"
                  value={selectedStrip.id}
                  onChange={(e) => {
                    if (e.target.value === '__manage_strips__') {
                      openSettingsSubTab('lan');
                      return;
                    }
                    handleSelectStrip(e.target.value);
                  }}
                  className="appearance-none bg-[#151A25] hover:bg-[#1B2231] border border-[#252D3D] focus:border-amber-500 rounded-md pl-2.5 pr-7 py-1 text-xs font-semibold text-[#F8FAFC] focus:outline-none cursor-pointer max-w-[145px] sm:max-w-[200px] truncate"
                >
                  {strips.map((strip) => {
                    const st = stripStatuses[strip.id];
                    const stripLive = Boolean(st?.isStreaming);
                    const stripOff = !stripLive && st?.isPoweredOn === false;
                    return (
                      <option key={strip.id} value={strip.id}>
                        {strip.name}
                        {stripLive ? ' · Live' : stripOff ? ' · Off' : ''}
                      </option>
                    );
                  })}
                  <option value="__manage_strips__">+ Manage Light Strips…</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8] pointer-events-none absolute right-2" />
              </div>

              {/* Single Quick Power Toggle Button (synced to real Govee hardware state) */}
              <button
                type="button"
                disabled={selectedPowerBusy !== null}
                aria-pressed={isPoweredOn === true}
                onClick={() => {
                  void sendPower(isPoweredOn !== true);
                }}
                title={
                  isPoweredOn === true
                    ? `${selectedStrip.name} is ON — click to stop stream and turn OFF`
                    : isPoweredOn === false
                      ? `${selectedStrip.name} is OFF — click to turn ON`
                      : `Turn ${selectedStrip.name} ON (waiting for hardware status reply)`
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                  isPoweredOn === true
                    ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border-emerald-500/40'
                    : 'bg-[#151A25] hover:bg-[#1B2231] text-[#94A3B8] hover:text-[#F8FAFC] border-[#252D3D]'
                }`}
              >
                <Power
                  className={`w-3.5 h-3.5 ${
                    isPoweredOn === true ? 'text-emerald-400' : 'text-[#64748B]'
                  }`}
                />
                <span>
                  {selectedPowerBusy === 'on'
                    ? 'Turning On…'
                    : selectedPowerBusy === 'off'
                      ? 'Turning Off…'
                      : isPoweredOn === true
                        ? 'On'
                        : 'Off'}
                </span>
              </button>

              {/* Quick Stream Toggle */}
              <button
                type="button"
                onClick={handleToggleStream}
                title={
                  activeStreamingCount > 1
                    ? `${activeStreamingCount} light strips currently streaming`
                    : isStreaming
                      ? `Stop streaming effects to ${selectedStrip.name}`
                      : `Stream live effects to ${selectedStrip.name}`
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isStreaming
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-[#0A0C10]'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">
                  {isStreaming ? 'Stop Stream' : 'Stream'}
                </span>
              </button>

              {/* Persistent Master / Solar Brightness Slider */}
              <div
                className="flex items-center gap-2 pl-1"
                title={
                  isSolarBrightnessActive
                    ? `Solar Adaptive Brightness active (${solarBrightnessState.brightness}% · ${solarBrightnessState.phaseLabel}). Click Solar to adjust on the Schedule tab.`
                    : isActiveCombo
                      ? 'Brightness is locked while a rotation preset is active. Click Edit to switch to the current preset.'
                      : `Master brightness for ${selectedStrip.name}`
                }
              >
                {isSolarBrightnessActive ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('schedule')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-amber-300 hover:text-amber-200 whitespace-nowrap cursor-pointer"
                  >
                    <Sun className="w-3.5 h-3.5" />
                    <span>Solar</span>
                  </button>
                ) : (
                  <label
                    htmlFor="master-brightness"
                    className="text-xs text-[#94A3B8] whitespace-nowrap"
                  >
                    Brightness
                  </label>
                )}
                <input
                  id="master-brightness"
                  type="range"
                  min={5}
                  max={100}
                  step={1}
                  value={effectiveBrightness}
                  disabled={isSolarBrightnessActive || isActiveCombo}
                  onChange={(e) => {
                    if (!isActiveCombo) setMasterBrightness(Number(e.target.value));
                  }}
                  className={`studio-slider w-20 sm:w-24 ${
                    isSolarBrightnessActive || isActiveCombo ? 'opacity-60 cursor-not-allowed' : ''
                  }`}
                />
                <span
                  className={`font-mono tabular-nums text-xs w-8 text-right ${
                    isSolarBrightnessActive ? 'text-amber-300 font-semibold' : 'text-[#CBD5E1]'
                  }`}
                >
                  {effectiveBrightness}%
                </span>
              </div>
            </div>

            {/* Right: Live / Optional Draft Mode, Preview Playback, and Active Preset Controls */}
            {isLightWorkspace && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232A3C] text-[#F1F5F9] border border-[#2B3345] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  aria-label={isPlaying ? 'Pause simulation' : 'Play simulation'}
                  title={isPlaying ? 'Pause preview animation' : 'Play preview animation'}
                >
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span className="hidden xl:inline">{isPlaying ? 'Pause' : 'Play'}</span>
                </button>

                <div className="flex items-center gap-0.5 bg-[#0A0C10] border border-[#202634] rounded-md p-0.5">
                  <button
                    type="button"
                    onClick={() => handleToggleDraftMode(false)}
                    className={`px-2 py-0.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      !isDraftMode
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                        : 'text-[#64748B] hover:text-[#CBD5E1] border border-transparent'
                    }`}
                    title="Default Live mode: edits sync directly to your light strip"
                  >
                    Live
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleDraftMode(true)}
                    className={`px-2 py-0.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      isDraftMode
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                        : 'text-[#64748B] hover:text-[#CBD5E1] border border-transparent'
                    }`}
                    title="Optional Draft mode: experiment in the preview without changing physical lights until you click Push Live"
                  >
                    Draft
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleRecallLive(true);
                  }}
                  disabled={isRecallingLive}
                  className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232A3C] text-[#CBD5E1] hover:text-[#F8FAFC] border border-[#2B3345] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  title="Recall active state from the server without pushing local edits"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-emerald-400 ${isRecallingLive ? 'animate-spin' : ''}`}
                  />
                  <span className="hidden xl:inline">Recall</span>
                </button>

                {isDraftMode && (
                  <button
                    type="button"
                    onClick={handleGoLive}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    title="Push your current draft preview to the physical lights"
                  >
                    <Zap className="w-3.5 h-3.5 fill-current" />
                    <span>Push Live</span>
                  </button>
                )}

                {activePresetName && (
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#131823] border border-[#232936] text-xs">
                    {isActiveCombo ? (
                      <>
                        <Repeat className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="font-semibold text-amber-300 truncate max-w-[110px]">
                          {activePresetName}
                        </span>
                        {activeComboSubPreset && (
                          <span className="text-[#94A3B8] truncate max-w-[110px] hidden lg:inline">
                            · {activeComboSubPreset.name}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={handleSkipComboNext}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded bg-[#1D2434] hover:bg-[#252E42] text-amber-400 border border-amber-500/30 transition-colors cursor-pointer"
                          title="Skip to the next preset in this rotation"
                        >
                          <SkipForward className="w-3 h-3" />
                          <span>Next</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleEditCurrentComboPreset}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors cursor-pointer"
                          title={
                            activeComboSubPreset
                              ? `Stop rotation and switch to "${activeComboSubPreset.name}" to edit its effects`
                              : 'Stop rotation to edit effects'
                          }
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="text-[#64748B] hidden sm:inline">Preset:</span>
                        <span className="font-semibold text-amber-300 truncate max-w-[125px]">
                          {activePresetName}
                        </span>
                        <button
                          type="button"
                          onClick={handleSaveActivePresetChanges}
                          className={`inline-flex items-center justify-center gap-1 min-w-[84px] px-2 py-0.5 text-xs font-semibold rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            presetSavedFlash
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : 'bg-[#1D2434] hover:bg-[#252E42] text-amber-400 border-amber-500/30'
                          }`}
                          title="Save current adjustments back to this preset"
                        >
                          {presetSavedFlash ? (
                            <>
                              <Check className="w-3 h-3" />
                              <span>Saved</span>
                            </>
                          ) : (
                            <span>Save Changes</span>
                          )}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        )}
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 flex flex-col gap-5">
        {activeTab === 'home' && (
          <HomeDashboard
            strips={strips}
            stripStatuses={stripStatuses}
            powerBusyByStrip={powerBusyByStrip}
            colorsMapRef={colorsMapRef}
            allPresets={allPresets}
            solarBrightnessConfig={schedule.solarBrightness}
            solarBrightnessValue={solarBrightnessState.brightness}
            solarPhaseLabel={solarBrightnessState.phaseLabel}
            onToggleStripPower={(stripId, on) => {
              void sendPowerForStripId(stripId, on);
            }}
            onPowerAllStrips={(on) => {
              void sendPowerAllStrips(on);
            }}
            onSetStripBrightness={setStripMasterBrightness}
            onSelectStripPreset={handleSelectStripPresetFromHome}
            onEditStrip={handleEditStripFromHome}
            onOpenSchedule={() => setActiveTab('schedule')}
            onManageStrips={() => openSettingsSubTab('lan')}
            lastError={lastError}
            onClearError={() => setLastError(null)}
          />
        )}

        {/* Dominant Focal Anchor: Selected Strip Real-Time Preview (scoped to Lights workspace) */}
        {isLightWorkspace && (
          <RooflinePreview
            colorsRef={colorsRef}
            ledCount={device.ledCount}
            previewSettings={previewSettings}
            onUpdatePreviewSettings={handleUpdatePreviewSettings}
            location={schedule.location}
            kitLabel={kitLabel}
            activeLayerCount={layers.filter((l) => l.enabled).length}
            isStreaming={isStreaming}
          />
        )}

        {/* Workspace Tab Views */}
        {activeTab === 'studio' && (
          <div className="flex flex-col gap-4">
            {isActiveCombo && (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#141923] border border-amber-500/35">
                <div className="flex items-start sm:items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-md bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                    <Lock className="w-4 h-4 text-amber-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#F8FAFC] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>Rotation Active: {activePresetName}</span>
                      {activeComboSubPreset && (
                        <span className="text-xs font-medium text-amber-300">
                          · Now playing {activeComboSubPreset.name}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#94A3B8] mt-0.5">
                      Effects are locked while a rotation preset is running. Switch to the current preset to make changes.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {activeComboSteps.length > 1 && (
                    <button
                      type="button"
                      onClick={handleSkipComboNext}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232A3C] text-[#E2E8F0] border border-[#2B3345] transition-colors cursor-pointer"
                    >
                      <SkipForward className="w-3.5 h-3.5 text-amber-400" />
                      <span>Next</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleEditCurrentComboPreset}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>
                      {activeComboSubPreset
                        ? `Edit ${activeComboSubPreset.name}`
                        : 'Edit Current Preset'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-4 xl:col-span-4">
                <LayerStackPanel
                  layers={layers}
                  selectedLayerId={selectedLayer?.id || ''}
                  readOnly={isActiveCombo}
                  onSelectLayer={setSelectedLayerId}
                  onAddLayer={handleAddLayer}
                  onToggleEnabled={handleToggleEnabled}
                  onToggleSolo={handleToggleSolo}
                  onMoveLayer={handleMoveLayer}
                  onDuplicateLayer={handleDuplicateLayer}
                  onDeleteLayer={handleDeleteLayer}
                />
              </div>

              <div className="lg:col-span-8 xl:col-span-8">
                <LayerInspector
                  layer={selectedLayer}
                  ledCount={device.ledCount}
                  layers={layers}
                  readOnly={isActiveCombo}
                  onSelectLayer={setSelectedLayerId}
                  onUpdateLayer={handleUpdateLayer}
                  onUpdateParam={handleUpdateParam}
                  onChangeEffectType={handleChangeEffectType}
                  onResetLayerParams={handleResetLayerParams}
                  palette={colorPalette}
                  onAddSwatch={handleAddPaletteSwatch}
                  onRemoveSwatch={handleRemovePaletteSwatch}
                  onResetPalette={handleResetPalette}
                />
              </div>
            </div>
          </div>
        )}

        {activeTab === 'presets' && (
          <PresetsPanel
            presets={allPresets}
            activePresetId={activePresetId}
            activeComboStepIndex={comboStepIndex}
            comboLastSwitchAt={comboLastSwitchAt}
            isPlaying={isPlaying}
            overriddenBuiltinIds={overriddenBuiltinIds}
            exposedMatterPresetIds={exposedMatterPresetIdsForSelectedStrip}
            onToggleMatterPreset={handleToggleMatterPresetForSelectedStrip}
            onApplyPreset={handleApplyPreset}
            onSelectComboStep={handleSelectComboStep}
            onSkipComboNext={handleSkipComboNext}
            onSaveCustomPreset={handleSaveCustomPreset}
            onSaveComboPreset={handleSaveComboPreset}
            onDeleteCustomPreset={handleDeleteCustomPreset}
            onResetBuiltinPreset={handleResetBuiltinPreset}
            onImportPreset={handleImportPreset}
            onExportCurrentScene={handleExportCurrentScene}
          />
        )}

        {activeTab === 'schedule' && (
          <SchedulePanel
            schedule={schedule}
            onUpdateSchedule={setSchedule}
            presets={allPresets}
            strips={strips}
            onTestRuleNow={executeScheduleRule}
            lastExecutedNote={lastExecutedNote}
            isCloudHosted={isCloudHosted}
            serverSyncedAt={serverSyncedAt}
            headlessStreaming={headlessStreaming}
          />
        )}

        {isSettingsWorkspace && (
          <section className="flex flex-col gap-5" aria-label="Settings">
            <div className="border-b border-[#1D222E]">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-3">
                <div>
                  <h1 className="font-display text-lg font-semibold text-[#F8FAFC] flex items-center gap-2">
                    <Settings className="w-4 h-4 text-amber-400" />
                    <span>Settings</span>
                  </h1>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    Configure light strips and LAN output, review activity logs, or inspect raw UDP packets.
                  </p>
                </div>
              </div>

              <nav
                aria-label="Settings sections"
                role="tablist"
                className="flex items-center gap-1 sm:gap-2 overflow-x-auto -mb-px"
              >
                {settingsTabs.map(({ id, label, Icon }) => {
                  const active = activeTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => openSettingsSubTab(id)}
                      className={`relative inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active ? 'text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 ${active ? 'text-amber-400' : 'text-[#64748B]'}`}
                      />
                      <span>{label}</span>
                      {active && (
                        <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-500" />
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            {activeTab === 'lan' && (
              <LanBridgePanel
                strips={strips}
                selectedStripId={selectedStrip.id}
                stripStatuses={stripStatuses}
                onSelectStrip={handleSelectStrip}
                onAddStrip={handleAddStrip}
                onRenameStrip={handleRenameStrip}
                onDeleteStrip={(id) => {
                  void handleDeleteStrip(id);
                }}
                onToggleStripStream={(id) => {
                  void handleToggleStripStream(id);
                }}
                device={device}
                onUpdateDevice={setDevice}
                isStreaming={isStreaming}
                onToggleStream={handleToggleStream}
                onSendRazerMode={sendRazerMode}
                onSendPower={sendPower}
                onTestDeviceStatus={testDeviceStatus}
                isTestingIp={isTestingIp}
                ipStatusResult={ipStatusResult}
                onDiscoverDevices={handleDiscoverDevices}
                discoveredDevices={discoveredDevices}
                isScanning={isScanning}
                lastError={lastError}
                framesSent={framesSent}
                layers={layers}
                masterBrightness={masterBrightness}
                activeSceneName={activeSceneName}
                isCloudHosted={isCloudHosted}
                isInIframe={isInIframe}
                bridgeConnected={bridgeConnected}
                bridgeUrl={bridgeUrl}
                bridgeInterfaces={bridgeInterfaces}
                bridgeError={bridgeError}
                isCheckingBridge={isCheckingBridge}
                onCheckLocalBridge={() => checkLocalBridge(false)}
              />
            )}

            {activeTab === 'matter' && (
              <MatterSettingsPanel
                strips={strips}
                selectedStripId={selectedStrip.id}
                presets={allPresets}
                matterConfig={matterConfig}
                isCloudHosted={isCloudHosted}
                onUpdateMatterConfig={handleUpdateMatterConfig}
              />
            )}

            {activeTab === 'updates' && (
              <UpdatesPanel
                updateStatus={updateStatus}
                serverBootId={serverBootId}
                isCloudHosted={isCloudHosted}
                onUpdateStatusChange={setUpdateStatus}
              />
            )}

            {activeTab === 'logs' && (
              <ActivityLogPanel
                onRecallLive={() => {
                  void handleRecallLive(true);
                }}
                isRecallingLive={isRecallingLive}
              />
            )}

            {activeTab === 'protocol' && (
              <ProtocolInspectorPanel
                device={device}
                latestPacket={latestPacket}
                packetLog={packetLog}
              />
            )}
          </section>
        )}
      </main>
      <OfflineIndicator />
    </div>
  );
}
