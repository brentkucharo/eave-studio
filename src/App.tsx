import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Radio, Repeat, SkipForward } from 'lucide-react';
import { ActivityLogPanel } from './components/ActivityLogPanel';
import { LanBridgePanel } from './components/LanBridgePanel';
import { LayerInspector } from './components/LayerInspector';
import { LayerStackPanel } from './components/LayerStackPanel';
import { PresetsPanel } from './components/PresetsPanel';
import { ProtocolInspectorPanel } from './components/ProtocolInspectorPanel';
import { RooflinePreview } from './components/RooflinePreview';
import { SchedulePanel } from './components/SchedulePanel';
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
  DEFAULT_SOLAR_BRIGHTNESS,
  normalizeSolarBrightness,
  resolveRuleTimeForDate,
} from './engine/solarCalc';
import type {
  ColorSwatch,
  DeviceConfig,
  DiscoveredDevice,
  EffectLayer,
  EffectParams,
  EffectType,
  PacketSnapshot,
  PreviewMode,
  RGB,
  ScenePreset,
  ScheduleConfig,
  ScheduleRule,
} from './types/lighting';

type ActiveTab = 'studio' | 'presets' | 'schedule' | 'lan' | 'logs' | 'protocol';

const STORAGE_DEVICE_KEY = 'eave-studio:device-config:v1';
const STORAGE_CUSTOM_PRESETS_KEY = 'eave-studio:custom-presets:v1';
const STORAGE_SCHEDULE_KEY = 'eave-studio:schedule-config:v1';
const STORAGE_PALETTE_KEY = 'eave-studio:color-palette:v1';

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

function loadSavedDevice(): DeviceConfig {
  try {
    const raw = localStorage.getItem(STORAGE_DEVICE_KEY);
    if (!raw) return DEFAULT_DEVICE;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_DEVICE,
      ...parsed,
      port: GOVEE_UDP_PORT,
      ledCount: Math.max(1, Math.min(255, Number(parsed.ledCount) || 72)),
      razerOutputCount: Math.max(1, Math.min(255, Number(parsed.razerOutputCount) || 72)),
      fps: Math.max(5, Math.min(30, Number(parsed.fps) || 20)),
    };
  } catch {
    return DEFAULT_DEVICE;
  }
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
        rules: parsed.rules,
        solarBrightness: normalizeSolarBrightness(parsed.solarBrightness),
      };
    }
    return DEFAULT_SCHEDULE;
  } catch {
    return DEFAULT_SCHEDULE;
  }
}

export default function App() {
  const defaultPreset = BUILTIN_PRESETS[0];

  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('house');
  const [isPlaying, setIsPlaying] = useState(true);
  const [masterBrightness, setMasterBrightness] = useState<number>(defaultPreset.masterBrightness);

  // Effect layers (default: Starlight Eave Twinkle — Warm Base + Random Twinkle on top)
  const [layers, setLayers] = useState<EffectLayer[]>(() => cloneLayers(defaultPreset.layers));
  const [selectedLayerId, setSelectedLayerId] = useState<string>(
    defaultPreset.layers[defaultPreset.layers.length - 1].id
  );
  const [activePresetId, setActivePresetId] = useState<string | null>(defaultPreset.id);
  const [presetSavedFlash, setPresetSavedFlash] = useState<boolean>(false);
  const presetSavedTimerRef = useRef<number | null>(null);
  const [comboStepIndex, setComboStepIndex] = useState<number>(0);
  const [comboLastSwitchAt, setComboLastSwitchAt] = useState<number>(() => Date.now());
  const [isDraftMode, setIsDraftMode] = useState<boolean>(true);
  const [customPresets, setCustomPresets] = useState<ScenePreset[]>(loadCustomPresets);
  const [colorPalette, setColorPalette] = useState<ColorSwatch[]>(loadSavedPalette);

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

  const activeComboSteps = useMemo(
    () => (activePreset && isComboPreset(activePreset) ? resolveComboPresets(activePreset, allPresets) : []),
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
  const [schedule, setSchedule] = useState<ScheduleConfig>(loadSavedSchedule);
  const [solarClockMs, setSolarClockMs] = useState<number>(() => Date.now());
  const [serverSyncedAt, setServerSyncedAt] = useState<number | null>(null);
  const [headlessStreaming, setHeadlessStreaming] = useState(false);
  const [lastExecutedNote, setLastExecutedNote] = useState<string | null>(null);
  const [serverHydrated, setServerHydrated] = useState(false);
  const [isRecallingLive, setIsRecallingLive] = useState(false);
  const [recallNonce, setRecallNonce] = useState(0);
  const skipNextLiveSyncRef = useRef(false);
  const triggeredBrowserKeysRef = useRef<Set<string>>(new Set());

  // Hardware & LAN output state
  const [device, setDevice] = useState<DeviceConfig>(loadSavedDevice);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isTestingIp, setIsTestingIp] = useState(false);
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredDevice[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const [ipStatusResult, setIpStatusResult] = useState<{
    reachable: boolean;
    message: string;
  } | null>(null);
  const [framesSent, setFramesSent] = useState(0);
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

  // Engine & live color buffer refs (60fps zero-re-render path)
  const engineRef = useRef<LightingEngine>(new LightingEngine());
  const colorsRef = useRef<RGB[]>(
    Array.from({ length: DEFAULT_DEVICE.ledCount }, () => ({ r: 0, g: 0, b: 0 }))
  );
  const layersRef = useRef(layers);
  const brightnessRef = useRef(masterBrightness);
  const deviceRef = useRef(device);
  const isPlayingRef = useRef(isPlaying);
  const inFlightFrameRef = useRef(false);

  useEffect(() => {
    bridgeConnectedRef.current = bridgeConnected;
  }, [bridgeConnected]);

  useEffect(() => {
    bridgeUrlRef.current = bridgeUrl;
  }, [bridgeUrl]);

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
        if (typeof data?.isCloudHosted === 'boolean') {
          setIsCloudHosted(data.isCloudHosted);
        }
        if (typeof data?.headlessStreaming === 'boolean') {
          setHeadlessStreaming(data.headlessStreaming);
        }
        if (!data?.isCloudHosted && typeof data?.isStreaming === 'boolean') {
          setIsStreaming(data.isStreaming);
          if (typeof data?.framesSent === 'number') {
            setFramesSent(data.framesSent);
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
          if (!cloud) {
            setIsStreaming(Boolean(data.isStreaming));
            if (typeof data.framesSent === 'number') {
              setFramesSent(data.framesSent);
            }
          }

          // Merge server custom presets with any browser-local custom presets so presets are globally available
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
          const mergedPresets = Array.from(byId.values());
          setCustomPresets(mergedPresets);

          if (data.persisted && data.state) {
            if (data.state.schedule) {
              setSchedule({
                ...data.state.schedule,
                solarBrightness: normalizeSolarBrightness(data.state.schedule.solarBrightness),
              });
            }
            if (data.state.device) {
              setDevice((prev) => ({ ...prev, ...data.state.device }));
            }
            if (Array.isArray(data.state.layers) && data.state.layers.length > 0) {
              const hydratedLayers = cloneLayers(data.state.layers);
              setLayers(hydratedLayers);
              setSelectedLayerId(
                hydratedLayers[hydratedLayers.length - 1]?.id || ''
              );
            }
            if (typeof data.state.masterBrightness === 'number') {
              setMasterBrightness(data.state.masterBrightness);
            }
            if (
              typeof data.state.activePresetId === 'string' ||
              data.state.activePresetId === null
            ) {
              setActivePresetId(data.state.activePresetId);
            }
            if (typeof data.comboStepIndex === 'number') {
              setComboStepIndex(data.comboStepIndex);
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
  }, [checkLocalBridge]);

  // In Docker / Local server mode, poll server health every 1.5s to keep live streaming status & frame counter synced
  useEffect(() => {
    if (isCloudHosted || bridgeConnected) return;
    const timer = window.setInterval(() => {
      fetch('/api/govee/health')
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok && !data.isCloudHosted) {
            setHeadlessStreaming(Boolean(data.headlessStreaming));
            setIsStreaming(Boolean(data.isStreaming));
            if (typeof data.framesSent === 'number') {
              setFramesSent(data.framesSent);
            }
          }
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isCloudHosted, bridgeConnected]);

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

  const isSolarBrightnessActive = Boolean(schedule.solarBrightness?.enabled);

  useEffect(() => {
    if (!isSolarBrightnessActive) return;
    setSolarClockMs(Date.now());
    const timer = window.setInterval(() => setSolarClockMs(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [isSolarBrightnessActive]);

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
    layersRef.current = layers;
  }, [layers]);

  useEffect(() => {
    brightnessRef.current = effectiveBrightness;
  }, [effectiveBrightness]);

  useEffect(() => {
    deviceRef.current = device;
    try {
      localStorage.setItem(STORAGE_DEVICE_KEY, JSON.stringify(device));
    } catch {
      // ignore storage quota errors
    }
  }, [device]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CUSTOM_PRESETS_KEY, JSON.stringify(customPresets));
    } catch {
      // ignore storage quota errors
    }
  }, [customPresets]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SCHEDULE_KEY, JSON.stringify(schedule));
    } catch {
      // ignore storage quota errors
    }
  }, [schedule]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PALETTE_KEY, JSON.stringify(colorPalette));
    } catch {
      // ignore storage quota errors
    }
  }, [colorPalette]);

  // Debounced sync of non-live metadata (schedule, device, presets, global palette) to server — always safe in Draft Mode
  useEffect(() => {
    if (!serverHydrated) return;
    const timer = window.setTimeout(() => {
      fetch('/api/schedule/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schedule,
          device,
          customPresets,
          colorPalette,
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
    }, 400);
    return () => window.clearTimeout(timer);
  }, [serverHydrated, schedule, device, customPresets, colorPalette]);

  // Debounced sync of live scene state (layers, brightness, active preset/combo) ONLY when Live Sync is enabled (!isDraftMode)
  useEffect(() => {
    if (skipNextLiveSyncRef.current) {
      skipNextLiveSyncRef.current = false;
      return;
    }
    if (!serverHydrated || isDraftMode) return;
    const debounceMs = isStreaming && !isCloudHosted && !bridgeConnected ? 150 : 350;
    const timer = window.setTimeout(() => {
      fetch('/api/schedule/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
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
    layers,
    masterBrightness,
    activePresetId,
    comboStepIndex,
    isStreaming,
    isCloudHosted,
    bridgeConnected,
    recallNonce,
  ]);

  // 60fps simulation engine loop
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      if (isPlayingRef.current) {
        colorsRef.current = engineRef.current.step(
          dt,
          deviceRef.current.ledCount,
          layersRef.current,
          brightnessRef.current
        );
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Build live packet preview periodically when Protocol tab is active
  useEffect(() => {
    if (activeTab !== 'protocol') return;

    const refreshSnapshot = () => {
      const dev = deviceRef.current;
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

  const sendRazerMode = useCallback(
    async (enabled: boolean) => {
      const dev = deviceRef.current;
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
          body: JSON.stringify({ ip: dev.ip, enabled }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to send Razer handshake');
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
    [appendLog, getApiEndpoint]
  );

  const sendPower = useCallback(
    async (on: boolean) => {
      const dev = deviceRef.current;
      if (!isValidPrivateLanIp(dev.ip)) {
        setLastError('Enter a valid private LAN IP address first.');
        return;
      }
      setLastError(null);
      try {
        const res = await fetch(getApiEndpoint('power'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip: dev.ip, on }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to toggle device power');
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
      } catch (err) {
        if (bridgeConnectedRef.current) setBridgeConnected(false);
        setLastError(err instanceof Error ? err.message : 'Power command failed');
      }
    },
    [appendLog, getApiEndpoint]
  );

  const testDeviceStatus = useCallback(async () => {
    const dev = deviceRef.current;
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

  // Browser-side UDP streaming loop ONLY when using Cloud Run + Local LAN Bridge.
  // In Docker / Local server mode (!isCloudHosted && !bridgeConnected), the Node server streams continuously in the background!
  useEffect(() => {
    if (!isStreaming || isDraftMode) return;
    if (!isCloudHosted && !bridgeConnected) return;

    let cancelled = false;
    const intervalMs = Math.max(33, Math.round(1000 / device.fps));

    const timer = window.setInterval(async () => {
      if (cancelled || inFlightFrameRef.current) return;
      const dev = deviceRef.current;
      if (!isValidPrivateLanIp(dev.ip)) {
        setIsStreaming(false);
        return;
      }

      const resampled = resampleLedArray(
        colorsRef.current,
        dev.razerOutputCount,
        dev.reverseOrder
      );
      const compactRgb = resampled.map((c) => [c.r, c.g, c.b]);

      inFlightFrameRef.current = true;
      try {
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
          setFramesSent((n) => n + 1);
        }
      } catch (err) {
        if (bridgeConnectedRef.current) setBridgeConnected(false);
        setLastError(err instanceof Error ? err.message : 'Network error sending frame');
      } finally {
        inFlightFrameRef.current = false;
      }
    }, intervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isStreaming, isDraftMode, isCloudHosted, bridgeConnected, device.fps, getApiEndpoint]);

  const handleToggleStream = useCallback(async () => {
    const useServerSideStream = !isCloudHosted && !bridgeConnectedRef.current;

    if (isStreaming) {
      setIsStreaming(false);
      if (useServerSideStream) {
        setHeadlessStreaming(false);
        try {
          await fetch('/api/govee/stream/stop', { method: 'POST' });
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
        await sendRazerMode(false);
      }
      return;
    }

    // Starting stream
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

    if (!isValidPrivateLanIp(deviceRef.current.ip)) {
      setActiveTab('lan');
      setLastError('Configure a valid private LAN IPv4 address (e.g. 192.168.1.50) to stream.');
      return;
    }

    setLastError(null);
    setFramesSent(0);

    if (!isCloudHosted && !bridgeConnectedRef.current) {
      // Start continuous 24/7 server-side streaming in Docker / Local mode
      try {
        const res = await fetch('/api/govee/stream/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            device: deviceRef.current,
            layers: layersRef.current,
            masterBrightness,
            activePresetId,
            label: 'Live Server Stream',
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to start server-side LAN stream');
        }
        setIsStreaming(true);
        setHeadlessStreaming(true);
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
      await sendRazerMode(true);
      setIsStreaming(true);
    }
  }, [
    isStreaming,
    sendRazerMode,
    isCloudHosted,
    checkLocalBridge,
    activePresetId,
    masterBrightness,
    appendLog,
  ]);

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

  // Layer mutation handlers
  const handleAddLayer = (type: EffectType) => {
    const newLayer = createLayer(type);
    setLayers((prev) => [...prev, newLayer]);
    setSelectedLayerId(newLayer.id);
  };

  const handleUpdateLayer = (id: string, patch: Partial<EffectLayer>) => {
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const handleUpdateParam = <K extends keyof EffectParams>(
    id: string,
    key: K,
    value: EffectParams[K]
  ) => {
    setLayers((prev) =>
      prev.map((l) =>
        l.id === id ? { ...l, params: { ...l.params, [key]: value } } : l
      )
    );
  };

  const handleChangeEffectType = (id: string, nextType: EffectType) => {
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
    setLayers((prev) =>
      prev.map((l) => (l.id === id ? { ...l, enabled: !l.enabled } : l))
    );
  };

  const handleToggleSolo = (id: string) => {
    setLayers((prev) =>
      prev.map((l) => (l.id === id ? { ...l, solo: !l.solo } : { ...l, solo: false }))
    );
  };

  const handleMoveLayer = (id: string, direction: 'up' | 'down') => {
    // Remember: in render order, index 0 is Base and last index is Top.
    // Moving "up" visually means moving toward the end of the array!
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
    setLayers((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((l) => l.id !== id);
      if (selectedLayerId === id && next.length > 0) {
        setSelectedLayerId(next[next.length - 1].id);
      }
      return next;
    });
  };

  const handleSaveActivePresetChanges = useCallback(() => {
    if (!activePresetId) return;
    const existing = allPresets.find((p) => p.id === activePresetId);
    // If a combo preset is active, save edits to the currently playing sub-preset (never clobber comboPresetIds)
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
  }, [activePresetId]);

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
        engineRef.current.reset();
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
    [activePresetId]
  );

  const handleRecallLive = useCallback(async (enterLiveSync = true) => {
    setIsRecallingLive(true);
    setLastError(null);
    try {
      const res = await fetch('/api/schedule/state');
      const data = await res.json();
      if (!res.ok || !data?.ok || !data.state) {
        throw new Error(data?.error || 'Could not load active state from lighting backend.');
      }

      // Suppress the live-sync effect on this hydration commit so recalling NEVER pushes over active lights
      skipNextLiveSyncRef.current = true;
      setRecallNonce((n) => n + 1);

      if (Array.isArray(data.state.customPresets)) {
        setCustomPresets(data.state.customPresets);
      }
      if (Array.isArray(data.state.layers) && data.state.layers.length > 0) {
        const hydratedLayers = cloneLayers(data.state.layers);
        setLayers(hydratedLayers);
        setSelectedLayerId(hydratedLayers[hydratedLayers.length - 1]?.id || '');
      }
      if (typeof data.state.masterBrightness === 'number') {
        setMasterBrightness(data.state.masterBrightness);
      }
      if (
        typeof data.state.activePresetId === 'string' ||
        data.state.activePresetId === null
      ) {
        setActivePresetId(data.state.activePresetId);
      }
      if (typeof data.comboStepIndex === 'number') {
        setComboStepIndex(data.comboStepIndex);
      }
      setComboLastSwitchAt(Date.now());
      engineRef.current.reset();

      if (!data.isCloudHosted) {
        setIsStreaming(Boolean(data.isStreaming));
        setHeadlessStreaming(Boolean(data.headlessStreaming));
        if (typeof data.framesSent === 'number') {
          setFramesSent(data.framesSent);
        }
      }
      setServerSyncedAt(data.state.updatedAt || Date.now());

      if (enterLiveSync) {
        setIsDraftMode(false);
      }

      const sceneLabel =
        typeof data.activePresetName === 'string' && data.activePresetName
          ? data.activePresetName
          : 'Current Scene';
      setLastExecutedNote(
        `Recalled active backend scene "${sceneLabel}"${data.isStreaming ? ' (live stream active)' : ' (stream idle)'} without pushing to lights.`
      );
    } catch (err) {
      setLastError(err instanceof Error ? err.message : 'Failed to recall active backend scene');
    } finally {
      setIsRecallingLive(false);
    }
  }, []);

  const handleToggleDraftMode = useCallback(
    (nextDraft: boolean) => {
      if (!nextDraft && !isCloudHosted && !bridgeConnectedRef.current) {
        // Entering Live Sync recalls what is currently active on the backend rather than overwriting lights with a draft
        void handleRecallLive(true);
        return;
      }
      setIsDraftMode(nextDraft);
    },
    [handleRecallLive, isCloudHosted]
  );

  const handleGoLive = useCallback(async () => {
    const dev = deviceRef.current;
    const useServerSideStream = !isCloudHosted && !bridgeConnectedRef.current;

    if (!isValidPrivateLanIp(dev.ip)) {
      setLastError('Enter a valid private LAN IP address before going live.');
      setActiveTab('lan');
      return;
    }
    setLastError(null);

    try {
      if (useServerSideStream) {
        if (isStreaming) {
          const res = await fetch('/api/schedule/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              device: dev,
              layers: layersRef.current,
              masterBrightness: brightnessRef.current,
              activePresetId,
              comboStepIndex,
              resetEngine: true,
              reason: 'go_live',
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || 'Failed to push live scene to server stream');
          }
          setServerSyncedAt(data.updatedAt || Date.now());
          setLastExecutedNote(`Pushed draft scene live to ${dev.ip}.`);
        } else {
          const res = await fetch('/api/govee/stream/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              device: dev,
              layers: layersRef.current,
              masterBrightness: brightnessRef.current,
              activePresetId,
              comboStepIndex,
              label: 'Push Live',
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || 'Failed to start live LAN stream');
          }
          setIsStreaming(true);
          setHeadlessStreaming(true);
          setLastExecutedNote(`Started live scene stream to ${dev.ip}.`);
        }
        return;
      }

      const resampled = resampleLedArray(
        colorsRef.current,
        dev.razerOutputCount,
        dev.reverseOrder
      );
      const compactRgb = resampled.map((c) => [c.r, c.g, c.b]);

      await fetch(getApiEndpoint('razer-mode'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: dev.ip, enabled: true }),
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
      setFramesSent((n) => n + 1);
      setLastExecutedNote(`Live frame successfully pushed to ${dev.ip}!`);
    } catch (err) {
      if (bridgeConnectedRef.current) setBridgeConnected(false);
      setLastError(err instanceof Error ? err.message : 'Go live failed');
    }
  }, [getApiEndpoint, isCloudHosted, isStreaming, activePresetId, comboStepIndex]);

  // Presets & Preset Combo rotation handlers
  const handleApplyPreset = useCallback(
    (preset: ScenePreset) => {
      if (isComboPreset(preset)) {
        const resolved = resolveComboPresets(preset, allPresets);
        const firstStep = resolved[0];
        const sourceLayers = firstStep ? firstStep.layers : preset.layers;
        const freshLayers = cloneLayers(sourceLayers);
        if (freshLayers.length > 0) {
          setLayers(freshLayers);
          setSelectedLayerId(freshLayers[freshLayers.length - 1]?.id || '');
        }
        setMasterBrightness(firstStep ? firstStep.masterBrightness : preset.masterBrightness);
        setActivePresetId(preset.id);
        setComboStepIndex(0);
        setComboLastSwitchAt(Date.now());
        engineRef.current.reset();
        return;
      }

      const freshLayers = cloneLayers(preset.layers);
      setLayers(freshLayers);
      setMasterBrightness(preset.masterBrightness);
      setSelectedLayerId(freshLayers[freshLayers.length - 1]?.id || '');
      setActivePresetId(preset.id);
      setComboStepIndex(0);
      engineRef.current.reset();
    },
    [allPresets]
  );

  const handleSelectComboStep = useCallback(
    (stepIndex: number) => {
      if (activeComboSteps.length === 0) return;
      const safeIdx = ((stepIndex % activeComboSteps.length) + activeComboSteps.length) % activeComboSteps.length;
      const target = activeComboSteps[safeIdx];
      const freshLayers = cloneLayers(target.layers);
      setLayers(freshLayers);
      setMasterBrightness(target.masterBrightness);
      setSelectedLayerId(freshLayers[freshLayers.length - 1]?.id || '');
      setComboStepIndex(safeIdx);
      setComboLastSwitchAt(Date.now());
      engineRef.current.reset();
    },
    [activeComboSteps]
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

  // Automatic timed rotation when a Preset Combo is active and playing
  useEffect(() => {
    if (!isPlaying || !activePreset || !isComboPreset(activePreset) || activeComboSteps.length < 2) {
      return;
    }
    const intervalMs =
      Math.max(5, Math.min(86400, Number(activePreset.comboIntervalSec) || 60)) * 1000;
    const elapsed = Date.now() - comboLastSwitchAt;
    const delayMs = Math.max(250, intervalMs - elapsed);

    const timer = window.setTimeout(() => {
      handleSkipComboNext();
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [isPlaying, activePreset, activeComboSteps.length, comboLastSwitchAt, handleSkipComboNext]);

  const executeScheduleRule = useCallback(
    async (rule: ScheduleRule) => {
      const timeLabel = new Date().toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      });
      const dev = deviceRef.current;
      const useServerSideStream = !isCloudHosted && !bridgeConnectedRef.current;
      const canSendLan =
        isValidPrivateLanIp(dev.ip) && (!isCloudHosted || bridgeConnectedRef.current);

      if (rule.action === 'turn_off') {
        setIsStreaming(false);
        if (useServerSideStream) {
          setHeadlessStreaming(false);
          await fetch('/api/govee/stream/stop', { method: 'POST' }).catch(() => {});
        }
        if (canSendLan) {
          if (!useServerSideStream) await sendRazerMode(false);
          await sendPower(false);
          setLastExecutedNote(
            `${timeLabel} · "${rule.name}" stopped stream and turned OFF ${dev.ip}.`
          );
        } else {
          setLastExecutedNote(
            `${timeLabel} · "${rule.name}" stopped local stream (connect LAN Bridge or Docker to power off hardware).`
          );
        }
        return;
      }

      if (rule.action === 'turn_on') {
        setIsStreaming(false);
        if (useServerSideStream) {
          setHeadlessStreaming(false);
          await fetch('/api/govee/stream/stop', { method: 'POST' }).catch(() => {});
        }
        if (canSendLan) {
          if (!useServerSideStream) await sendRazerMode(false);
          await sendPower(true);
          setLastExecutedNote(`${timeLabel} · "${rule.name}" turned ON ${dev.ip}.`);
        } else {
          setLastExecutedNote(
            `${timeLabel} · "${rule.name}" triggered Turn On (connect LAN Bridge or Docker to control hardware).`
          );
        }
        return;
      }

      // start_scene
      let sceneLabel = 'Current Studio Layers';
      let targetLayers = layersRef.current;
      let targetBrightness = brightnessRef.current;
      let targetPresetId = activePresetId;

      if (rule.presetId !== 'current') {
        const match = allPresets.find((p) => p.id === rule.presetId);
        if (match) {
          handleApplyPreset(match);
          sceneLabel = match.name;
          const resolvedFirst = isComboPreset(match)
            ? resolveComboPresets(match, allPresets)[0]
            : match;
          targetLayers = cloneLayers(resolvedFirst ? resolvedFirst.layers : match.layers);
          targetBrightness = resolvedFirst ? resolvedFirst.masterBrightness : match.masterBrightness;
          targetPresetId = match.id;
        }
      }
      setIsPlaying(true);

      if (canSendLan) {
        setFramesSent(0);
        if (useServerSideStream) {
          await fetch('/api/govee/stream/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              device: dev,
              layers: targetLayers,
              masterBrightness: targetBrightness,
              activePresetId: targetPresetId,
              label: rule.name,
            }),
          }).catch(() => {});
          setIsStreaming(true);
          setHeadlessStreaming(true);
        } else {
          await sendPower(true);
          await sendRazerMode(true);
          setIsStreaming(true);
        }
        setLastExecutedNote(
          `${timeLabel} · "${rule.name}" started "${sceneLabel}" and began streaming to ${dev.ip}.`
        );
      } else {
        setLastExecutedNote(
          `${timeLabel} · "${rule.name}" loaded "${sceneLabel}" in preview (connect LAN Bridge or Docker to stream to hardware).`
        );
      }
    },
    [allPresets, activePresetId, handleApplyPreset, isCloudHosted, sendPower, sendRazerMode]
  );

  // Browser-side schedule evaluator (handles Cloud Run + Local Bridge mode; Docker/local executes headlessly in server.ts)
  useEffect(() => {
    if (!schedule.enabled) return;
    if (!isCloudHosted && !bridgeConnected) return;

    const timer = window.setInterval(() => {
      const now = new Date();
      const dow = now.getDay();
      const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;

      if (triggeredBrowserKeysRef.current.size > 200) {
        triggeredBrowserKeysRef.current.clear();
      }

      for (const rule of schedule.rules) {
        if (!rule.enabled) continue;
        if (!rule.daysOfWeek.includes(dow)) continue;
        const resolved = resolveRuleTimeForDate(rule, now, schedule.location);
        if (!resolved) continue;

        if (
          resolved.getHours() === now.getHours() &&
          resolved.getMinutes() === now.getMinutes()
        ) {
          const key = `${rule.id}@${minuteKey}`;
          if (!triggeredBrowserKeysRef.current.has(key)) {
            triggeredBrowserKeysRef.current.add(key);
            executeScheduleRule(rule);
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

    // Immediately persist on the server so it is globally available on any page load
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
      if (resolvedFirst) {
        const freshLayers = cloneLayers(resolvedFirst.layers);
        setLayers(freshLayers);
        setMasterBrightness(resolvedFirst.masterBrightness);
        setSelectedLayerId(freshLayers[freshLayers.length - 1]?.id || '');
      }
      setActivePresetId(normalized.id);
      setComboStepIndex(0);
      setComboLastSwitchAt(Date.now());
      engineRef.current.reset();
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
    if (activePresetId === id) setActivePresetId(null);

    // Immediately remove from server persistence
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

    // Immediately persist imported JSON preset on the server so it is globally available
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
      ? `Custom Light (${device.ledCount} ${device.ledCount === 1 ? 'LED' : 'LEDs'}${
          device.razerOutputCount !== device.ledCount
            ? ` · ${device.razerOutputCount} segs`
            : ''
        })`
      : currentKit
        ? currentKit.label
        : `${device.ledCount} LEDs`;
  const activeSceneName =
    allPresets.find((p) => p.id === activePresetId)?.name || 'Custom Layered Scene';

  return (
    <div className="min-h-screen bg-[#0A0C10] text-[#E6EAF2] flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#0A0C10]/95 backdrop-blur border-b border-[#1D222E]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element brand wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('studio')}
            className="font-display text-base font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Eave Studio
          </button>

          {/* Zone 2: Clean single-line navigation links */}
          <nav
            aria-label="Primary workspace navigation"
            className="flex items-center gap-6 overflow-x-auto"
          >
            {(
              [
                { id: 'studio', label: 'Studio' },
                { id: 'presets', label: 'Presets' },
                { id: 'schedule', label: 'Schedule' },
                { id: 'lan', label: 'LAN Output' },
                { id: 'logs', label: 'Logs' },
                { id: 'protocol', label: 'Protocol' },
              ] as const
            ).map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-500" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Active Preset Save & Primary Action */}
          <div className="flex items-center gap-3 shrink-0">
            {activePresetName && (
              <div className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-[#151A25] border border-[#232936] text-xs">
                {activePreset && isComboPreset(activePreset) ? (
                  <>
                    <Repeat className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="font-semibold text-amber-300 truncate max-w-[120px]">
                      {activePresetName}
                    </span>
                    {activeComboSubPreset && (
                      <span className="text-[#94A3B8] truncate max-w-[120px] hidden md:inline">
                        · {activeComboSubPreset.name}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleSkipComboNext}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded bg-[#1D2434] hover:bg-[#252E42] text-amber-400 border border-amber-500/30 transition-colors cursor-pointer"
                      title="Skip to the next preset in this combo"
                    >
                      <SkipForward className="w-3 h-3" />
                      <span>Next</span>
                    </button>
                  </>
                ) : (
                  <>
                    <span className="text-[#64748B]">Preset:</span>
                    <span className="font-semibold text-amber-300 truncate max-w-[140px]">
                      {activePresetName}
                    </span>
                    <button
                      type="button"
                      onClick={handleSaveActivePresetChanges}
                      className={`inline-flex items-center justify-center gap-1 min-w-[92px] px-2 py-0.5 text-xs font-semibold rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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

            <button
              type="button"
              onClick={handleToggleStream}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isStreaming
                  ? 'bg-rose-600 hover:bg-rose-500 text-white'
                  : 'bg-amber-500 hover:bg-amber-400 text-[#0A0C10]'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              <span>{isStreaming ? 'Stop Stream' : 'Stream to LAN'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 flex flex-col gap-5">
        {/* Dominant Focal Anchor: Real-Time Architectural Roofline Preview */}
        <RooflinePreview
          colorsRef={colorsRef}
          ledCount={device.ledCount}
          isPlaying={isPlaying}
          onTogglePlay={() => setIsPlaying((p) => !p)}
          onResetEngine={() => engineRef.current.reset()}
          masterBrightness={effectiveBrightness}
          onMasterBrightnessChange={setMasterBrightness}
          solarBrightnessActive={isSolarBrightnessActive}
          solarBrightnessLabel={`${solarBrightnessState.brightness}% · ${solarBrightnessState.phaseLabel}`}
          onClickSolarBadge={() => setActiveTab('schedule')}
          previewMode={previewMode}
          onPreviewModeChange={setPreviewMode}
          kitLabel={kitLabel}
          activeLayerCount={layers.filter((l) => l.enabled).length}
          isStreaming={isStreaming}
          isDraftMode={isDraftMode}
          onToggleDraftMode={handleToggleDraftMode}
          onGoLive={handleGoLive}
          onRecallLive={() => {
            void handleRecallLive(true);
          }}
          isRecallingLive={isRecallingLive}
        />

        {/* Workspace Tab Views */}
        {activeTab === 'studio' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-4 xl:col-span-4">
              <LayerStackPanel
                layers={layers}
                selectedLayerId={selectedLayer?.id || ''}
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
        )}

        {activeTab === 'presets' && (
          <PresetsPanel
            presets={allPresets}
            activePresetId={activePresetId}
            activeComboStepIndex={comboStepIndex}
            comboLastSwitchAt={comboLastSwitchAt}
            isPlaying={isPlaying}
            overriddenBuiltinIds={overriddenBuiltinIds}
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
            onTestRuleNow={executeScheduleRule}
            lastExecutedNote={lastExecutedNote}
            isCloudHosted={isCloudHosted}
            serverSyncedAt={serverSyncedAt}
            headlessStreaming={headlessStreaming}
          />
        )}

        {activeTab === 'lan' && (
          <LanBridgePanel
            device={device}
            onUpdateDevice={(patch) => setDevice((prev) => ({ ...prev, ...patch }))}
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
      </main>
    </div>
  );
}
