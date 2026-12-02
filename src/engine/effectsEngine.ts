import type {
  BlendMode,
  EffectDefinition,
  EffectLayer,
  EffectParams,
  EffectType,
  RGB,
} from '../types/lighting.ts';

export function hexToRgb(hex: string): RGB {
  const clean = (hex || '').replace('#', '').trim();
  let r = 255;
  let g = 228;
  let b = 181;

  if (clean.length === 3) {
    const pr = parseInt(clean[0] + clean[0], 16);
    const pg = parseInt(clean[1] + clean[1], 16);
    const pb = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(pr) && !Number.isNaN(pg) && !Number.isNaN(pb)) {
      r = pr;
      g = pg;
      b = pb;
    }
  } else {
    const num = parseInt(clean, 16);
    if (!Number.isNaN(num)) {
      r = (num >> 16) & 255;
      g = (num >> 8) & 255;
      b = num & 255;
    }
  }

  // Always enforce HSV V = 100% (max channel = 255) so colors translate at full LED headroom
  const max = Math.max(r, g, b);
  if (max <= 0) return { r: 255, g: 255, b: 255 };
  if (max < 255) {
    const scale = 255 / max;
    return {
      r: Math.round(r * scale),
      g: Math.round(g * scale),
      b: Math.round(b * scale),
    };
  }
  return { r, g, b };
}

export function lerpRgb(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

export function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hue < 60) {
    r1 = c; g1 = x; b1 = 0;
  } else if (hue < 120) {
    r1 = x; g1 = c; b1 = 0;
  } else if (hue < 180) {
    r1 = 0; g1 = c; b1 = x;
  } else if (hue < 240) {
    r1 = 0; g1 = x; b1 = c;
  } else if (hue < 300) {
    r1 = x; g1 = 0; b1 = c;
  } else {
    r1 = c; g1 = 0; b1 = x;
  }

  return {
    r: (r1 + m) * 255,
    g: (g1 + m) * 255,
    b: (b1 + m) * 255,
  };
}

export function createBaseParams(overrides: Partial<EffectParams> = {}): EffectParams {
  return {
    colorA: '#FFF3D6',
    colorB: '#FFB347',
    colorC: '#7DD6FF',
    speed: 45,
    density: 38,
    fadeRate: 52,
    fadeRateMin: 28,
    fadeRateMax: 68,
    attackSoftness: 35,
    attackSoftnessMin: 20,
    attackSoftnessMax: 62,
    peakIntensityMin: 55,
    peakIntensityMax: 100,
    colorVariance: 40,
    minSpacing: 2,
    scale: 50,
    direction: 1,
    groupSize: 3,
    gapSize: 3,
    softness: 45,
    tailLength: 14,
    count: 3,
    minBrightness: 18,
    maxBrightness: 100,
    zoneStart: 0,
    zoneEnd: 100,
    feather: 8,
    offset: 0,
    puckColors: {},
    ...overrides,
  };
}

export function formatDurationSec(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 0.5) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function fadeRateToDuration(fadeRatePct: number): number {
  // Exponential curve: 1 = 18.0s (ultra-slow dreamy fade), 100 = 0.45s (crisp fast twinkle)
  const u = (Math.max(1, Math.min(100, fadeRatePct)) - 1) / 99;
  return 18 * Math.pow(0.45 / 18, u);
}

export function gradientWaveCyclesPerSec(speedPct: number): number {
  if (speedPct <= 0) return 0;
  const clamped = Math.max(1, Math.min(100, speedPct));
  return 0.006 + Math.pow(clamped / 100, 1.9) * 1.4;
}

export function meteorCrossingsPerSec(speedPct: number): number {
  const clamped = Math.max(1, Math.min(100, speedPct));
  return 0.02 + Math.pow(clamped / 100, 1.85) * 1.05;
}

export function auroraRadPerSec(speedPct: number): number {
  if (speedPct <= 0) return 0;
  const clamped = Math.max(1, Math.min(100, speedPct));
  return 0.025 + Math.pow(clamped / 100, 1.85) * 1.775;
}

export function fireRadPerSec(speedPct: number): number {
  const clamped = Math.max(1, Math.min(100, speedPct));
  return 0.2 + Math.pow(clamped / 100, 1.8) * 12.3;
}

export function chaseLedsPerSec(speedPct: number): number {
  if (speedPct <= 0) return 0;
  const clamped = Math.max(1, Math.min(100, speedPct));
  return 0.06 + Math.pow(clamped / 100, 1.8) * 18;
}

export function breatheRadPerSec(speedPct: number): number {
  const clamped = Math.max(1, Math.min(100, speedPct));
  return 0.04 + Math.pow(clamped / 100, 1.85) * 3.46;
}

export function sparkleSpawnRatePerLed(densityPct: number): number {
  const clamped = Math.max(1, Math.min(100, densityPct));
  return 0.004 + Math.pow(clamped / 100, 2.0) * 3.2;
}

export function sparkleDecayDuration(fadeRatePct: number): number {
  // Exponential curve: 1 = 3.5s lingering glint, 100 = 60ms instant diamond flash
  const u = (Math.max(1, Math.min(100, fadeRatePct)) - 1) / 99;
  return 3.5 * Math.pow(0.06 / 3.5, u);
}

export const EFFECT_DEFINITIONS: Record<EffectType, EffectDefinition> = {
  twinkle: {
    type: 'twinkle',
    label: 'Random Twinkle',
    shortDesc: 'Independent organic starlight twinkles across random individual pucks.',
    colors: [
      { key: 'colorA', label: 'Primary Star' },
      { key: 'colorB', label: 'Secondary Tint' },
    ],
    sliders: [
      {
        key: 'density',
        label: 'Twinkle Density',
        min: 2,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'Sparse',
        maxLabel: 'Dense',
      },
      {
        kind: 'range',
        minKey: 'fadeRateMin',
        maxKey: 'fadeRateMax',
        label: 'Fade Speed',
        min: 1,
        max: 100,
        step: 1,
        minLabel: '← Slower (18s)',
        maxLabel: 'Faster (450ms) →',
        format: (v) => formatDurationSec(fadeRateToDuration(v)),
      },
      {
        kind: 'range',
        minKey: 'attackSoftnessMin',
        maxKey: 'attackSoftnessMax',
        label: 'Rise Smoothness',
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: '← Snappier',
        maxLabel: 'Gentler →',
      },
      {
        kind: 'range',
        minKey: 'peakIntensityMin',
        maxKey: 'peakIntensityMax',
        label: 'Peak Intensity',
        min: 10,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'Dim (10%)',
        maxLabel: 'Full (100%)',
      },
      {
        key: 'colorVariance',
        label: 'Color Mix',
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'Primary',
        maxLabel: 'Full Blend',
      },
      {
        key: 'minSpacing',
        label: 'Anti-Clump Gap',
        min: 0,
        max: 8,
        step: 1,
        unit: ' LEDs',
        minLabel: 'None',
        maxLabel: '8 LEDs',
      },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFF8E7',
      colorB: '#FFBF69',
      density: 42,
      fadeRate: 48,
      fadeRateMin: 28,
      fadeRateMax: 68,
      attackSoftness: 38,
      attackSoftnessMin: 20,
      attackSoftnessMax: 62,
      peakIntensityMin: 55,
      peakIntensityMax: 100,
      colorVariance: 45,
      minSpacing: 2,
      maxBrightness: 100,
    }),
  },
  solid: {
    type: 'solid',
    label: 'Architectural Wash',
    shortDesc: 'Uniform warm glow or evenly spaced accent downlighting along eaves.',
    colors: [
      { key: 'colorA', label: 'Accent Color' },
      { key: 'colorB', label: 'Fill Color' },
    ],
    sliders: [
      {
        key: 'gapSize',
        label: 'Puck Spacing',
        min: 1,
        max: 10,
        step: 1,
        minLabel: 'Every LED',
        maxLabel: 'Every 10th',
        format: (v) => (v === 1 ? 'Every LED' : `Every ${v}th`),
      },
      { key: 'offset', label: 'Start Offset', min: 0, max: 9, step: 1, unit: ' px' },
      { key: 'minBrightness', label: 'Fill Level', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'maxBrightness', label: 'Accent Level', min: 5, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFB347',
      colorB: '#FF902B',
      gapSize: 1,
      offset: 0,
      minBrightness: 0,
      maxBrightness: 38,
    }),
  },
  gradient_wave: {
    type: 'gradient_wave',
    label: 'Gradient Wave',
    shortDesc: 'Smooth multi-color architectural wash flowing along the roofline.',
    colors: [
      { key: 'colorA', label: 'Color 1' },
      { key: 'colorB', label: 'Color 2' },
      { key: 'colorC', label: 'Color 3' },
    ],
    hasDirection: true,
    sliders: [
      {
        key: 'speed',
        label: 'Flow Speed',
        min: 0,
        max: 100,
        step: 1,
        minLabel: '← Slower (Paused)',
        maxLabel: 'Faster (0.7s) →',
        format: (v) => {
          const cps = gradientWaveCyclesPerSec(v);
          return cps <= 0 ? 'Paused' : `${formatDurationSec(1 / cps)}/cycle`;
        },
      },
      {
        key: 'scale',
        label: 'Wave Width',
        min: 10,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'Tight',
        maxLabel: 'Wide',
      },
      {
        key: 'softness',
        label: 'Blend Smoothness',
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'Linear',
        maxLabel: 'Silky',
      },
    ],
    defaultParams: createBaseParams({
      colorA: '#386BFF',
      colorB: '#3BC4FF',
      colorC: '#5C7AFF',
      speed: 28,
      scale: 60,
      softness: 80,
      direction: 1,
    }),
  },
  meteor: {
    type: 'meteor',
    label: 'Shooting Star',
    shortDesc: 'Bright comets with shimmering decaying tails gliding across the eaves.',
    colors: [
      { key: 'colorA', label: 'Comet Core' },
      { key: 'colorB', label: 'Tail Glow' },
    ],
    hasDirection: true,
    sliders: [
      {
        key: 'speed',
        label: 'Velocity',
        min: 1,
        max: 100,
        step: 1,
        minLabel: '← Slower (50s)',
        maxLabel: 'Faster (0.9s) →',
        format: (v) => `${formatDurationSec(1 / meteorCrossingsPerSec(v))} across`,
      },
      { key: 'count', label: 'Active Comets', min: 1, max: 6, step: 1 },
      { key: 'tailLength', label: 'Tail Length', min: 4, max: 32, step: 1, unit: ' LEDs' },
      { key: 'colorVariance', label: 'Tail Shimmer', min: 0, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFFFFF',
      colorB: '#3BC4FF',
      speed: 55,
      count: 2,
      tailLength: 14,
      colorVariance: 55,
      direction: 1,
    }),
  },
  aurora: {
    type: 'aurora',
    label: 'Aurora Borealis',
    shortDesc: 'Organic northern lights curtains drifting with layered harmonic noise.',
    colors: [
      { key: 'colorA', label: 'Primary Curtain' },
      { key: 'colorB', label: 'Secondary Ribbon' },
      { key: 'colorC', label: 'Deep Sky Base' },
    ],
    sliders: [
      {
        key: 'speed',
        label: 'Drift Speed',
        min: 0,
        max: 100,
        step: 1,
        minLabel: '← Slower (Paused)',
        maxLabel: 'Faster (3.5s) →',
        format: (v) => {
          const rad = auroraRadPerSec(v);
          return rad <= 0 ? 'Paused' : `${formatDurationSec((Math.PI * 2) / rad)}/cycle`;
        },
      },
      {
        key: 'scale',
        label: 'Ribbon Scale',
        min: 15,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'Fine',
        maxLabel: 'Broad',
      },
      { key: 'density', label: 'Shimmer Depth', min: 10, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#17FF92',
      colorB: '#696CFF',
      colorC: '#0FFFCC',
      speed: 25,
      scale: 52,
      density: 65,
    }),
  },
  fire: {
    type: 'fire',
    label: 'Hearth Ember',
    shortDesc: 'Organic candlelit warmth and subtle flickering embers on every puck.',
    colors: [
      { key: 'colorA', label: 'Ember Core' },
      { key: 'colorB', label: 'Warm Flame' },
    ],
    sliders: [
      {
        key: 'speed',
        label: 'Flicker Rate',
        min: 1,
        max: 100,
        step: 1,
        minLabel: '← Slower (31s)',
        maxLabel: 'Faster (0.5s) →',
        format: (v) => `${formatDurationSec((Math.PI * 2) / fireRadPerSec(v))}/cycle`,
      },
      { key: 'density', label: 'Flicker Depth', min: 10, max: 100, step: 1, unit: '%' },
      { key: 'minBrightness', label: 'Base Heat', min: 5, max: 80, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FF6B1A',
      colorB: '#FFD166',
      speed: 45,
      density: 60,
      minBrightness: 25,
    }),
  },
  chase: {
    type: 'chase',
    label: 'Marquee Chase',
    shortDesc: 'Rhythmic traveling light groups with adjustable spacing and edge softness.',
    colors: [
      { key: 'colorA', label: 'Active Block' },
      { key: 'colorB', label: 'Alternate Block' },
    ],
    hasDirection: true,
    sliders: [
      {
        key: 'speed',
        label: 'Chase Speed',
        min: 0,
        max: 100,
        step: 1,
        minLabel: '← Slower (Paused)',
        maxLabel: 'Faster (18 LEDs/s) →',
        format: (v) => {
          const lps = chaseLedsPerSec(v);
          if (lps <= 0) return 'Paused';
          return lps < 1 ? `${formatDurationSec(1 / lps)}/LED` : `${lps.toFixed(1)} LEDs/s`;
        },
      },
      { key: 'groupSize', label: 'Lit Group', min: 1, max: 12, step: 1, unit: ' LEDs' },
      { key: 'gapSize', label: 'Gap Width', min: 1, max: 12, step: 1, unit: ' LEDs' },
      { key: 'softness', label: 'Edge Softness', min: 0, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FF2B2B',
      colorB: '#17FF92',
      speed: 35,
      groupSize: 3,
      gapSize: 3,
      softness: 30,
      direction: 1,
    }),
  },
  breathe: {
    type: 'breathe',
    label: 'Breathing Glow',
    shortDesc: 'Slow sinusoidal architectural pulse, synchronized or phased across the roof.',
    colors: [
      { key: 'colorA', label: 'Peak Color' },
      { key: 'colorB', label: 'Trough Color' },
    ],
    sliders: [
      {
        key: 'speed',
        label: 'Cycle Speed',
        min: 1,
        max: 100,
        step: 1,
        minLabel: '← Slower (2m 35s)',
        maxLabel: 'Faster (1.8s) →',
        format: (v) => `${formatDurationSec((Math.PI * 2) / breatheRadPerSec(v))}/cycle`,
      },
      { key: 'minBrightness', label: 'Low Floor', min: 0, max: 80, step: 1, unit: '%' },
      { key: 'maxBrightness', label: 'High Ceiling', min: 20, max: 100, step: 1, unit: '%' },
      {
        key: 'scale',
        label: 'Phase Spread',
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: 'In Sync',
        maxLabel: 'Ripple',
      },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFA60D',
      colorB: '#FF5D26',
      speed: 24,
      minBrightness: 15,
      maxBrightness: 95,
      scale: 25,
    }),
  },
  sparkle_storm: {
    type: 'sparkle_storm',
    label: 'Sparkle Glint',
    shortDesc: 'Crisp high-contrast diamond flashes with rapid crystalline decay.',
    colors: [
      { key: 'colorA', label: 'Glint Flash' },
      { key: 'colorB', label: 'Accent Flash' },
    ],
    sliders: [
      {
        key: 'density',
        label: 'Flash Rate',
        min: 1,
        max: 100,
        step: 1,
        unit: '%',
        minLabel: '← Slower (Rare)',
        maxLabel: 'Faster (Storm) →',
      },
      {
        key: 'fadeRate',
        label: 'Decay Speed',
        min: 1,
        max: 100,
        step: 1,
        minLabel: '← Slower (3.5s)',
        maxLabel: 'Faster (60ms) →',
        format: (v) => formatDurationSec(sparkleDecayDuration(v)),
      },
      { key: 'colorVariance', label: 'Color Spread', min: 0, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFFFFF',
      colorB: '#94C7FF',
      density: 32,
      fadeRate: 78,
      colorVariance: 35,
    }),
  },
  zone_painter: {
    type: 'zone_painter',
    label: 'Zone Spotlight',
    shortDesc: 'Highlight a targeted roofline segment such as peaks, porch, or garage eaves.',
    colors: [
      { key: 'colorA', label: 'Zone Color' },
    ],
    sliders: [
      { key: 'zoneStart', label: 'Start Position', min: 0, max: 98, step: 1, unit: '%' },
      { key: 'zoneEnd', label: 'End Position', min: 2, max: 100, step: 1, unit: '%' },
      { key: 'feather', label: 'Edge Feather', min: 0, max: 25, step: 1, unit: '%' },
      { key: 'maxBrightness', label: 'Intensity', min: 5, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFE4B5',
      zoneStart: 30,
      zoneEnd: 70,
      feather: 8,
      maxBrightness: 90,
    }),
  },
  puck_painter: {
    type: 'puck_painter',
    label: 'Individual Pucks',
    shortDesc: 'Select individual LED pucks or drag-select groups and assign custom colors to each one.',
    colors: [
      { key: 'colorA', label: 'Brush Color' },
    ],
    sliders: [
      { key: 'maxBrightness', label: 'Intensity', min: 5, max: 100, step: 1, unit: '%' },
    ],
    defaultParams: createBaseParams({
      colorA: '#FFE4B5',
      maxBrightness: 100,
      puckColors: {},
    }),
  },
};

export const EFFECT_LIST: EffectDefinition[] = [
  EFFECT_DEFINITIONS.twinkle,
  EFFECT_DEFINITIONS.solid,
  EFFECT_DEFINITIONS.gradient_wave,
  EFFECT_DEFINITIONS.meteor,
  EFFECT_DEFINITIONS.aurora,
  EFFECT_DEFINITIONS.fire,
  EFFECT_DEFINITIONS.chase,
  EFFECT_DEFINITIONS.breathe,
  EFFECT_DEFINITIONS.sparkle_storm,
  EFFECT_DEFINITIONS.zone_painter,
  EFFECT_DEFINITIONS.puck_painter,
];

interface TwinkleNode {
  active: boolean;
  phase: number; // 0..1 normalized lifecycle
  duration: number; // seconds (derived from this instance's sampled fade speed)
  attackFraction: number; // 0.08..0.50 (derived from this instance's sampled rise smoothness)
  peak: number; // 0.10..1.00 (derived from this instance's sampled peak intensity)
  colorMix: number; // 0..1 between colorA & colorB
  cooldown: number; // seconds before eligible again
}

interface SparkleNode {
  intensity: number;
  colorMix: number;
}

interface LayerRuntimeState {
  twinkles: TwinkleNode[];
  twinklesSeeded: boolean;
  sparkles: SparkleNode[];
  fireSeeds: number[];
  spawnAccumulator: number;
}

function sampleRange(a: number, b: number): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return lo + Math.random() * (hi - lo);
}

function attackSoftnessToFraction(softnessPct: number): number {
  return 0.08 + (Math.max(0, Math.min(100, softnessPct)) / 100) * 0.42;
}

/**
 * Stateful multi-layer outdoor lighting engine.
 * Maintains independent per-LED particle envelopes (for natural Random Twinkle & Sparkle Glint)
 * and composites layers bottom-to-top using blend modes and opacity.
 */
export class LightingEngine {
  private states = new Map<string, LayerRuntimeState>();
  private elapsedTime = 0;

  public reset(): void {
    this.states.clear();
    this.elapsedTime = 0;
  }

  private getLayerState(layerId: string, ledCount: number): LayerRuntimeState {
    let st = this.states.get(layerId);
    if (!st || st.twinkles.length !== ledCount) {
      const twinkles: TwinkleNode[] = Array.from({ length: ledCount }, () => ({
        active: false,
        phase: 0,
        duration: 1.5,
        attackFraction: 0.25,
        peak: 0.85,
        colorMix: Math.random(),
        cooldown: 0,
      }));
      const sparkles: SparkleNode[] = Array.from({ length: ledCount }, () => ({
        intensity: 0,
        colorMix: Math.random(),
      }));
      const fireSeeds: number[] = Array.from({ length: ledCount }, () => Math.random() * 100);
      st = { twinkles, twinklesSeeded: false, sparkles, fireSeeds, spawnAccumulator: 0 };
      this.states.set(layerId, st);
    }
    return st;
  }

  public step(
    dtSeconds: number,
    ledCount: number,
    layers: EffectLayer[],
    masterBrightness: number
  ): RGB[] {
    const dt = Math.min(0.1, Math.max(0.001, dtSeconds));
    this.elapsedTime += dt;

    // Clean up stale states for deleted layers
    const activeIds = new Set(layers.map((l) => l.id));
    for (const id of this.states.keys()) {
      if (!activeIds.has(id)) {
        this.states.delete(id);
      }
    }

    const composite: RGB[] = Array.from({ length: ledCount }, () => ({ r: 0, g: 0, b: 0 }));
    const hasSolo = layers.some((l) => l.solo && l.enabled);

    for (const layer of layers) {
      if (!layer.enabled) continue;
      if (hasSolo && !layer.solo) continue;
      if (layer.opacity <= 0) continue;

      const layerColors = this.renderLayer(layer, dt, ledCount);
      const alpha = layer.opacity / 100;
      this.blendInto(composite, layerColors, layer.blendMode, alpha);
    }

    const masterScale = Math.max(0, Math.min(1, masterBrightness / 100));
    for (let i = 0; i < ledCount; i++) {
      composite[i].r = Math.max(0, Math.min(255, composite[i].r * masterScale));
      composite[i].g = Math.max(0, Math.min(255, composite[i].g * masterScale));
      composite[i].b = Math.max(0, Math.min(255, composite[i].b * masterScale));
    }

    return composite;
  }

  private renderLayer(layer: EffectLayer, dt: number, ledCount: number): RGB[] {
    const p = layer.params;
    const cA = hexToRgb(p.colorA);
    const cB = hexToRgb(p.colorB);
    const cC = hexToRgb(p.colorC);
    const t = this.elapsedTime;
    const state = this.getLayerState(layer.id, ledCount);
    const out: RGB[] = new Array(ledCount);

    switch (layer.type) {
      case 'twinkle': {
        // Organic independent per-LED twinkle lifecycle with per-instance random ranges
        const fadeMin = p.fadeRateMin ?? p.fadeRate ?? 28;
        const fadeMax = p.fadeRateMax ?? p.fadeRate ?? 68;
        const attackMin = p.attackSoftnessMin ?? p.attackSoftness ?? 20;
        const attackMax = p.attackSoftnessMax ?? p.attackSoftness ?? 62;
        const peakMin = p.peakIntensityMin ?? Math.max(10, (p.maxBrightness ?? 100) * 0.55);
        const peakMax = p.peakIntensityMax ?? p.maxBrightness ?? 100;

        const avgFade = (fadeMin + fadeMax) * 0.5;
        const avgDuration = fadeRateToDuration(avgFade);
        const targetActiveRatio = 0.03 + (p.density / 100) * 0.58;
        const variance = p.colorVariance / 100;
        const minGap = Math.max(0, Math.round(p.minSpacing));

        // Seed initial mid-cycle twinkles on first render using the active min-max ranges
        if (!state.twinklesSeeded) {
          state.twinklesSeeded = true;
          const seedProb = Math.min(0.35, targetActiveRatio * 0.85);
          for (let i = 0; i < ledCount; i++) {
            const node = state.twinkles[i];
            if (Math.random() < seedProb) {
              node.active = true;
              node.phase = Math.random() * 0.85;
              node.duration = fadeRateToDuration(sampleRange(fadeMin, fadeMax));
              node.attackFraction = attackSoftnessToFraction(sampleRange(attackMin, attackMax));
              node.peak = sampleRange(peakMin, peakMax) / 100;
              node.colorMix = Math.random();
              node.cooldown = 0;
            } else {
              node.cooldown = Math.random() * 0.6;
            }
          }
        }

        let activeCount = 0;
        for (let i = 0; i < ledCount; i++) {
          const node = state.twinkles[i];
          if (node.active) {
            node.phase += dt / Math.max(0.12, node.duration);
            if (node.phase >= 1) {
              node.active = false;
              node.phase = 0;
              node.cooldown = 0.25 + Math.random() * 0.9;
            } else {
              activeCount++;
            }
          } else if (node.cooldown > 0) {
            node.cooldown = Math.max(0, node.cooldown - dt);
          }
        }

        // Spawn new random twinkles smoothly toward target density
        const desiredActive = Math.max(1, Math.round(ledCount * targetActiveRatio));
        const deficit = Math.max(0, desiredActive - activeCount);
        const spawnsPerSec = (desiredActive / Math.max(0.25, avgDuration)) * 1.15 + deficit * 2.2;
        state.spawnAccumulator += spawnsPerSec * dt;

        let toSpawn = Math.floor(state.spawnAccumulator);
        state.spawnAccumulator -= toSpawn;
        if (toSpawn === 0 && deficit > 0 && Math.random() < state.spawnAccumulator) {
          toSpawn = 1;
          state.spawnAccumulator = 0;
        }

        for (let s = 0; s < toSpawn && s < ledCount; s++) {
          // Pick a random inactive LED respecting minSpacing
          for (let attempt = 0; attempt < 12; attempt++) {
            const idx = Math.floor(Math.random() * ledCount);
            const candidate = state.twinkles[idx];
            if (candidate.active || candidate.cooldown > 0) continue;

            let tooClose = false;
            if (minGap > 0) {
              for (let g = 1; g <= minGap; g++) {
                if (
                  (idx - g >= 0 && state.twinkles[idx - g].active) ||
                  (idx + g < ledCount && state.twinkles[idx + g].active)
                ) {
                  tooClose = true;
                  break;
                }
              }
            }
            if (tooClose) continue;

            candidate.active = true;
            candidate.phase = 0;
            candidate.duration = fadeRateToDuration(sampleRange(fadeMin, fadeMax));
            candidate.attackFraction = attackSoftnessToFraction(sampleRange(attackMin, attackMax));
            candidate.peak = sampleRange(peakMin, peakMax) / 100;
            candidate.colorMix = Math.random();
            break;
          }
        }

        for (let i = 0; i < ledCount; i++) {
          const node = state.twinkles[i];
          if (!node.active) {
            out[i] = { r: 0, g: 0, b: 0 };
            continue;
          }
          // Smooth asymmetrical attack-decay curve using this instance's sampled attackFraction
          let env: number;
          if (node.phase < node.attackFraction) {
            const u = node.phase / node.attackFraction;
            env = u * u * (3 - 2 * u);
          } else {
            const u = (node.phase - node.attackFraction) / (1 - node.attackFraction);
            env = Math.pow(1 - u, 1.85);
          }

          // Subtle high-frequency atmospheric star scintillation near peak
          const shimmer = 0.92 + 0.08 * Math.sin(t * 14 + i * 2.7);
          const lum = env * node.peak * shimmer;
          const col = lerpRgb(cA, cB, node.colorMix * variance);
          out[i] = {
            r: col.r * lum,
            g: col.g * lum,
            b: col.b * lum,
          };
        }
        return out;
      }

      case 'solid': {
        const spacing = Math.max(1, Math.round(p.gapSize));
        const offset = Math.max(0, Math.round(p.offset));
        const fillLvl = p.minBrightness / 100;
        const accentLvl = p.maxBrightness / 100;
        for (let i = 0; i < ledCount; i++) {
          const isAccent = (i + offset) % spacing === 0;
          if (isAccent) {
            out[i] = {
              r: cA.r * accentLvl,
              g: cA.g * accentLvl,
              b: cA.b * accentLvl,
            };
          } else {
            out[i] = {
              r: cB.r * fillLvl,
              g: cB.g * fillLvl,
              b: cB.b * fillLvl,
            };
          }
        }
        return out;
      }

      case 'gradient_wave': {
        const speed = gradientWaveCyclesPerSec(p.speed) * p.direction;
        const cycles = 4.2 - (p.scale / 100) * 3.4; // wider scale = fewer cycles
        const softness = p.softness / 100;
        for (let i = 0; i < ledCount; i++) {
          const pos = (i / Math.max(1, ledCount - 1)) * cycles - t * speed;
          const frac = ((pos % 1) + 1) % 1;
          let col: RGB;
          if (frac < 1 / 3) {
            const k = frac * 3;
            const shaped = softness > 0.1 ? 0.5 - 0.5 * Math.cos(k * Math.PI) : k;
            col = lerpRgb(cA, cB, shaped * softness + k * (1 - softness));
          } else if (frac < 2 / 3) {
            const k = (frac - 1 / 3) * 3;
            const shaped = softness > 0.1 ? 0.5 - 0.5 * Math.cos(k * Math.PI) : k;
            col = lerpRgb(cB, cC, shaped * softness + k * (1 - softness));
          } else {
            const k = (frac - 2 / 3) * 3;
            const shaped = softness > 0.1 ? 0.5 - 0.5 * Math.cos(k * Math.PI) : k;
            col = lerpRgb(cC, cA, shaped * softness + k * (1 - softness));
          }
          out[i] = col;
        }
        return out;
      }

      case 'meteor': {
        const speed = meteorCrossingsPerSec(p.speed) * ledCount;
        const count = Math.max(1, Math.round(p.count));
        const tailLen = Math.max(2, p.tailLength);
        const shimmerAmt = p.colorVariance / 100;
        const trackLen = ledCount + tailLen * 1.5;

        for (let i = 0; i < ledCount; i++) {
          out[i] = { r: 0, g: 0, b: 0 };
        }

        for (let m = 0; m < count; m++) {
          const phaseOffset = (m / count) * trackLen;
          const rawHead = (t * speed + phaseOffset) % trackLen;
          const head = p.direction >= 0 ? rawHead : ledCount - rawHead;

          for (let i = 0; i < ledCount; i++) {
            const dist = p.direction >= 0 ? head - i : i - head;
            if (dist >= -0.7 && dist <= tailLen) {
              let intensity: number;
              if (dist < 0) {
                intensity = Math.max(0, 1 + dist / 0.7);
              } else {
                const norm = dist / tailLen;
                const baseDecay = Math.pow(1 - norm, 2.2);
                const sparkle =
                  1 -
                  shimmerAmt *
                    0.45 *
                    (0.5 + 0.5 * Math.sin(t * 28 + i * 7.3 + m * 13.1));
                intensity = baseDecay * sparkle;
              }
              const col = lerpRgb(cA, cB, Math.min(1, Math.max(0, dist / tailLen)));
              out[i].r = Math.min(255, out[i].r + col.r * intensity);
              out[i].g = Math.min(255, out[i].g + col.g * intensity);
              out[i].b = Math.min(255, out[i].b + col.b * intensity);
            }
          }
        }
        return out;
      }

      case 'aurora': {
        const speed = auroraRadPerSec(p.speed);
        const freq = 0.04 + (1 - p.scale / 100) * 0.16;
        const depth = 0.25 + (p.density / 100) * 0.75;
        for (let i = 0; i < ledCount; i++) {
          const w1 = Math.sin(i * freq + t * speed);
          const w2 = Math.sin(i * freq * 1.73 - t * speed * 0.67 + 1.4);
          const w3 = Math.cos(i * freq * 0.52 + t * speed * 0.41);
          const mixA = 0.5 + 0.5 * ((w1 + w2) * 0.5);
          const mixB = 0.5 + 0.5 * w3;
          const base = lerpRgb(cC, cA, mixA);
          const finalCol = lerpRgb(base, cB, mixB * 0.65);
          const curtainLum = 1 - depth * 0.6 + depth * 0.6 * (0.5 + 0.5 * Math.sin(i * freq * 2.1 - t * speed * 1.2));
          out[i] = {
            r: finalCol.r * curtainLum,
            g: finalCol.g * curtainLum,
            b: finalCol.b * curtainLum,
          };
        }
        return out;
      }

      case 'fire': {
        const speed = fireRadPerSec(p.speed);
        const depth = p.density / 100;
        const floor = p.minBrightness / 100;
        for (let i = 0; i < ledCount; i++) {
          const seed = state.fireSeeds[i];
          const n1 = Math.sin(t * speed + seed);
          const n2 = Math.sin(t * speed * 1.91 + seed * 2.3);
          const n3 = Math.cos(t * speed * 3.17 + i * 1.1);
          const flicker = 0.5 + 0.5 * (n1 * 0.5 + n2 * 0.35 + n3 * 0.15);
          const lum = floor + (1 - floor) * (1 - depth + depth * flicker);
          const col = lerpRgb(cA, cB, Math.pow(flicker, 1.4));
          out[i] = {
            r: col.r * lum,
            g: col.g * lum,
            b: col.b * lum,
          };
        }
        return out;
      }

      case 'chase': {
        const group = Math.max(1, Math.round(p.groupSize));
        const gap = Math.max(1, Math.round(p.gapSize));
        const period = group + gap;
        const speed = chaseLedsPerSec(p.speed) * p.direction;
        const soft = (p.softness / 100) * 0.45;
        const shift = t * speed;

        for (let i = 0; i < ledCount; i++) {
          const pos = (((i - shift) % (period * 2)) + period * 2) % (period * 2);
          const isSecond = pos >= period;
          const local = pos % period;
          let lum = 0;
          if (local < group) {
            if (soft > 0.02) {
              const distEdge = Math.min(local + 0.5, group - local - 0.5);
              const featherPx = Math.max(0.5, group * soft);
              lum = Math.min(1, Math.max(0, distEdge / featherPx));
            } else {
              lum = 1;
            }
          }
          const col = isSecond ? cB : cA;
          out[i] = {
            r: col.r * lum,
            g: col.g * lum,
            b: col.b * lum,
          };
        }
        return out;
      }

      case 'breathe': {
        const speed = breatheRadPerSec(p.speed);
        const minL = p.minBrightness / 100;
        const maxL = p.maxBrightness / 100;
        const spread = (p.scale / 100) * Math.PI * 2;
        for (let i = 0; i < ledCount; i++) {
          const phase = (i / Math.max(1, ledCount - 1)) * spread;
          // Natural breathing curve: exp(sin) shaped to 0..1
          const raw = (Math.sin(t * speed - phase) + 1) * 0.5;
          const shaped = raw * raw * (3 - 2 * raw);
          const lum = minL + (maxL - minL) * shaped;
          const col = lerpRgb(cB, cA, shaped);
          out[i] = {
            r: col.r * lum,
            g: col.g * lum,
            b: col.b * lum,
          };
        }
        return out;
      }

      case 'sparkle_storm': {
        const decayPerSec = 1 / Math.max(0.04, sparkleDecayDuration(p.fadeRate));
        const spawnProb = sparkleSpawnRatePerLed(p.density) * dt;
        const variance = p.colorVariance / 100;

        for (let i = 0; i < ledCount; i++) {
          const sp = state.sparkles[i];
          sp.intensity = Math.max(0, sp.intensity - decayPerSec * dt);
          if (sp.intensity < 0.08 && Math.random() < spawnProb) {
            sp.intensity = 0.75 + Math.random() * 0.25;
            sp.colorMix = Math.random();
          }
          const col = lerpRgb(cA, cB, sp.colorMix * variance);
          const shaped = sp.intensity * sp.intensity;
          out[i] = {
            r: col.r * shaped,
            g: col.g * shaped,
            b: col.b * shaped,
          };
        }
        return out;
      }

      case 'zone_painter': {
        const start = Math.min(p.zoneStart, p.zoneEnd) / 100;
        const end = Math.max(p.zoneStart, p.zoneEnd) / 100;
        const feather = Math.max(0.001, p.feather / 100);
        const level = p.maxBrightness / 100;
        for (let i = 0; i < ledCount; i++) {
          const u = ledCount > 1 ? i / (ledCount - 1) : 0.5;
          let mask = 0;
          if (u >= start && u <= end) {
            const leftFade = Math.min(1, (u - start) / feather);
            const rightFade = Math.min(1, (end - u) / feather);
            mask = Math.min(leftFade, rightFade);
          }
          out[i] = {
            r: cA.r * mask * level,
            g: cA.g * mask * level,
            b: cA.b * mask * level,
          };
        }
        return out;
      }

      case 'puck_painter': {
        const level = (p.maxBrightness ?? 100) / 100;
        const map = p.puckColors || {};
        for (let i = 0; i < ledCount; i++) {
          const hex = map[String(i)];
          if (hex) {
            const col = hexToRgb(hex);
            out[i] = {
              r: col.r * level,
              g: col.g * level,
              b: col.b * level,
            };
          } else {
            out[i] = { r: 0, g: 0, b: 0 };
          }
        }
        return out;
      }
    }
  }

  private blendInto(base: RGB[], top: RGB[], mode: BlendMode, alpha: number): void {
    const a = Math.max(0, Math.min(1, alpha));
    for (let i = 0; i < base.length; i++) {
      const b = base[i];
      const t = top[i];

      let r = b.r;
      let g = b.g;
      let bl = b.b;

      switch (mode) {
        case 'normal': {
          r = b.r * (1 - a) + t.r * a;
          g = b.g * (1 - a) + t.g * a;
          bl = b.b * (1 - a) + t.b * a;
          break;
        }
        case 'add': {
          r = Math.min(255, b.r + t.r * a);
          g = Math.min(255, b.g + t.g * a);
          bl = Math.min(255, b.b + t.b * a);
          break;
        }
        case 'screen': {
          const sr = 255 - ((255 - b.r) * (255 - t.r)) / 255;
          const sg = 255 - ((255 - b.g) * (255 - t.g)) / 255;
          const sb = 255 - ((255 - b.b) * (255 - t.b)) / 255;
          r = b.r * (1 - a) + sr * a;
          g = b.g * (1 - a) + sg * a;
          bl = b.b * (1 - a) + sb * a;
          break;
        }
        case 'multiply': {
          const mr = (b.r * t.r) / 255;
          const mg = (b.g * t.g) / 255;
          const mb = (b.b * t.b) / 255;
          r = b.r * (1 - a) + mr * a;
          g = b.g * (1 - a) + mg * a;
          bl = b.b * (1 - a) + mb * a;
          break;
        }
        case 'lighten': {
          const lr = Math.max(b.r, t.r);
          const lg = Math.max(b.g, t.g);
          const lb = Math.max(b.b, t.b);
          r = b.r * (1 - a) + lr * a;
          g = b.g * (1 - a) + lg * a;
          bl = b.b * (1 - a) + lb * a;
          break;
        }
      }

      base[i].r = r;
      base[i].g = g;
      base[i].b = bl;
    }
  }
}

export function createLayer(type: EffectType, customName?: string): EffectLayer {
  const def = EFFECT_DEFINITIONS[type];
  return {
    id: `layer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: customName || def.label,
    type,
    enabled: true,
    solo: false,
    opacity: 100,
    blendMode:
      type === 'twinkle' || type === 'meteor' || type === 'sparkle_storm'
        ? 'add'
        : type === 'puck_painter'
          ? 'lighten'
          : 'normal',
    params: {
      ...def.defaultParams,
      puckColors: { ...(def.defaultParams.puckColors || {}) },
    },
  };
}
