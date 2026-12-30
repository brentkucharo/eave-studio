export interface RGB {
  r: number; // 0-255
  g: number; // 0-255
  b: number; // 0-255
}

export interface ColorSwatch {
  id: string;
  name: string;
  hex: string; // "#RRGGBB"
}

export type BlendMode = 'normal' | 'add' | 'screen' | 'multiply' | 'lighten';

export type EffectType =
  | 'twinkle'
  | 'solid'
  | 'gradient_wave'
  | 'meteor'
  | 'aurora'
  | 'fire'
  | 'chase'
  | 'breathe'
  | 'sparkle_storm'
  | 'zone_painter'
  | 'puck_painter';

export interface EffectParams {
  // Primary / secondary / tertiary colors (hex strings like "#FFE4B5")
  colorA: string;
  colorB: string;
  colorC: string;
  // Numeric parameters (0-100 or domain-specific ranges)
  speed: number;
  density: number;
  fadeRate: number;
  fadeRateMin: number;
  fadeRateMax: number;
  attackSoftness: number;
  attackSoftnessMin: number;
  attackSoftnessMax: number;
  peakIntensityMin: number;
  peakIntensityMax: number;
  colorVariance: number;
  minSpacing: number;
  scale: number;
  direction: number; // 1 or -1
  groupSize: number;
  gapSize: number;
  softness: number;
  tailLength: number;
  count: number;
  minBrightness: number;
  maxBrightness: number;
  zoneStart: number; // 0-100%
  zoneEnd: number; // 0-100%
  feather: number; // 0-30%
  offset: number;
  // Per-puck color overrides for Individual Pucks effect (0-based LED index string -> hex color)
  puckColors?: Record<string, string>;
}

export interface EffectLayer {
  id: string;
  name: string;
  type: EffectType;
  enabled: boolean;
  solo: boolean;
  opacity: number; // 0-100
  blendMode: BlendMode;
  params: EffectParams;
}

export interface ScenePreset {
  id: string;
  name: string;
  category: 'Signature' | 'Architectural' | 'Seasonal' | 'Custom' | 'Combo';
  description: string;
  layers: EffectLayer[];
  masterBrightness: number;
  // Optional Preset Combo rotation fields (rotates through referenced presets at comboIntervalSec)
  comboPresetIds?: string[];
  comboIntervalSec?: number;
  comboShuffle?: boolean;
}

export interface HardwareKit {
  id: string;
  model: string;
  label: string;
  lengthFt: number;
  ledCount: number;
  defaultRazerZones: number;
}

export interface DeviceConfig {
  ip: string;
  port: number;
  kitId: string;
  ledCount: number;
  razerOutputCount: number; // Native ledCount or downsampled Razer segment count (e.g. 10, 15, 20, 36, 72)
  gradientMode: boolean; // 0x01 smooth gradient interpolation vs 0x00 discrete
  fps: number; // 5 - 30 FPS
  reverseOrder: boolean;
}

export type PreviewMode = 'house' | 'strip' | 'ledstrip' | 'grid';
export type PreviewSkyMode = 'auto' | 'day' | 'dusk' | 'night';

export interface StripPreviewSettings {
  mode: PreviewMode;
  beamThrow: number; // 60..220
  ambient: 'night' | 'dusk';
  skyMode?: PreviewSkyMode;
  isCompact: boolean;
  isPinned: boolean;
}

export interface LightStrip {
  id: string;
  name: string;
  device: DeviceConfig;
  layers: EffectLayer[];
  masterBrightness: number;
  activePresetId: string | null;
  comboStepIndex?: number;
  isStreaming?: boolean;
  previewSettings?: StripPreviewSettings;
}

export interface StripRuntimeStatus {
  id: string;
  name: string;
  ip: string;
  isStreaming: boolean;
  isPoweredOn?: boolean | null;
  framesSent: number;
  comboStepIndex: number;
  activePresetId: string | null;
  activePresetName: string;
  activeRuleName: string | null;
}

export interface DiscoveredDevice {
  ip: string;
  device: string;
  sku: string;
  bleVersionHard?: string;
  wifiVersionSoft?: string;
}

export interface PacketSnapshot {
  timestamp: number;
  command: 'enable' | 'disable' | 'frame' | 'power' | 'brightness';
  hexPreview: string;
  base64Pt: string;
  jsonPayload: string;
  byteLength: number;
  ledCount: number;
  checksumHex: string;
}

export interface SingleSliderControlSpec {
  kind?: 'single';
  key: keyof EffectParams;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  minLabel?: string;
  maxLabel?: string;
  format?: (val: number) => string;
}

export interface RangeSliderControlSpec {
  kind: 'range';
  minKey: keyof EffectParams;
  maxKey: keyof EffectParams;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  minLabel?: string;
  maxLabel?: string;
  format?: (val: number) => string;
}

export type SliderControlSpec = SingleSliderControlSpec | RangeSliderControlSpec;

export interface EffectDefinition {
  type: EffectType;
  label: string;
  shortDesc: string;
  colors: Array<{ key: 'colorA' | 'colorB' | 'colorC'; label: string }>;
  sliders: SliderControlSpec[];
  hasDirection?: boolean;
  defaultParams: EffectParams;
}

export interface SolarLocation {
  label: string;
  latitude: number;
  longitude: number;
}

export type ScheduleTriggerType =
  | 'before_sunset'
  | 'after_sunset'
  | 'before_sunrise'
  | 'after_sunrise'
  | 'fixed_time';

export type ScheduleActionType = 'start_scene' | 'turn_on' | 'turn_off';

export interface ScheduleRule {
  id: string;
  name: string;
  enabled: boolean;
  daysOfWeek: number[]; // 0 = Sun .. 6 = Sat
  triggerType: ScheduleTriggerType;
  offsetMinutes: number; // 0..240 minutes for sunrise/sunset triggers
  fixedTime: string; // "HH:MM" 24-hour local time
  action: ScheduleActionType;
  presetId: string; // 'current' or preset ID
  targetStripIds?: string[]; // empty or undefined = all configured light strips
  fadeInMinutes?: number; // 0 = instant; 1..180 = start at 0% N min before scheduled time, reaching 100% at scheduled time
}

export interface SolarBrightnessConfig {
  enabled: boolean;
  minBrightness: number; // 5..100 (when fully dark)
  maxBrightness: number; // 5..100 (from sunrise to sunset)
  twilightMinutes: number; // 15..180 (gradual transition before sunrise & after sunset)
  targetStripIds?: string[]; // empty or undefined = all configured light strips
}

export interface ScheduleConfig {
  enabled: boolean;
  location: SolarLocation;
  rules: ScheduleRule[];
  solarBrightness?: SolarBrightnessConfig;
}

export type ActivityLogSource = 'user' | 'schedule' | 'combo' | 'system' | 'matter';

export type ActivityLogCategory =
  | 'power'
  | 'stream'
  | 'scene'
  | 'preset'
  | 'schedule'
  | 'system'
  | 'error';

export interface ActivityLogEntry {
  id: string;
  timestamp: number;
  source: ActivityLogSource;
  category: ActivityLogCategory;
  action: string;
  details: string;
}

export interface MatterExposedPreset {
  presetId: string;
  stripId: string;
}

export interface MatterConfig {
  enabled: boolean;
  port: number;
  exposedPresets: MatterExposedPreset[];
}

export interface MatterFabricInfo {
  index: number;
  label: string;
  vendorId: number;
}

export interface MatterBridgeStatus {
  enabled: boolean;
  running: boolean;
  supported: boolean;
  port: number;
  isCommissioned: boolean;
  fabricCount: number;
  fabrics: MatterFabricInfo[];
  qrPairingCode: string | null;
  manualPairingCode: string | null;
  qrDataUrl: string | null;
  pairingWindowOpen: boolean;
  exposedStripCount: number;
  exposedPresetCount: number;
  error: string | null;
}

export type AppUpdateStage =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'installing'
  | 'building'
  | 'restarting'
  | 'error';

export interface AppUpdateStatus {
  supported: boolean;
  configured: boolean;
  repo: string | null;
  branch: string;
  currentCommit: string | null;
  currentCommitShort: string | null;
  latestCommit: string | null;
  latestCommitShort: string | null;
  latestMessage: string | null;
  latestDate: string | null;
  latestAuthor: string | null;
  commitUrl: string | null;
  updateAvailable: boolean;
  stage: AppUpdateStage;
  stageMessage: string | null;
  lastCheckedAt: number | null;
  error: string | null;
  isLiveOverride: boolean;
}




