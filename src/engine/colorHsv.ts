import type { EffectLayer, RGB } from '../types/lighting.ts';

export interface HsvColor {
  h: number; // 0..359
  s: number; // 0..100
  v: number; // 0..100
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function rgbToHex(rgb: RGB): string {
  const r = clamp(Math.round(rgb.r), 0, 255).toString(16).padStart(2, '0');
  const g = clamp(Math.round(rgb.g), 0, 255).toString(16).padStart(2, '0');
  const b = clamp(Math.round(rgb.b), 0, 255).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`.toUpperCase();
}

export function parseRawHexToRgb(hex: string): RGB {
  const clean = (hex || '').replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  if (clean.length === 6) {
    const num = parseInt(clean, 16);
    if (!Number.isNaN(num)) {
      return {
        r: (num >> 16) & 255,
        g: (num >> 8) & 255,
        b: num & 255,
      };
    }
  }
  return { r: 255, g: 228, b: 181 };
}

export function rgbToHsv(rgb: RGB): HsvColor {
  const r = clamp(rgb.r, 0, 255) / 255;
  const g = clamp(rgb.g, 0, 255) / 255;
  const b = clamp(rgb.b, 0, 255) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta > 0.00001) {
    if (max === r) {
      h = 60 * (((g - b) / delta) % 6);
    } else if (max === g) {
      h = 60 * ((b - r) / delta + 2);
    } else {
      h = 60 * ((r - g) / delta + 4);
    }
  }
  if (h < 0) h += 360;

  const s = max <= 0.00001 ? 0 : (delta / max) * 100;
  const v = max * 100;

  return {
    h: Math.round(h) % 360,
    s: Math.round(clamp(s, 0, 100)),
    v: Math.round(clamp(v, 0, 100)),
  };
}

export function hsvToRgb(h: number, s: number, v = 100): RGB {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const val = clamp(v, 0, 100) / 100;

  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;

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
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

export function hsvToHex(h: number, s: number, v = 100): string {
  return rgbToHex(hsvToRgb(h, s, v));
}

export function hexToHsv(hex: string): HsvColor {
  return rgbToHsv(parseRawHexToRgb(hex));
}

/**
 * Sanitizes a hex color into canonical uppercase #RRGGBB while preserving its exact RGB / HSV Value.
 */
export function sanitizeHexColor(hex: string, fallback = '#FFE4B5'): string {
  const clean = (hex || '').replace('#', '').trim();
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const expanded = clean
      .split('')
      .map((c) => c + c)
      .join('');
    return `#${expanded}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean}`.toUpperCase();
  }
  return fallback;
}

/**
 * Normalizes any hex color to full LED Value (V = 100%), preserving Hue and Saturation.
 * Pure black (#000000, V=0) normalizes to pure white (#FFFFFF, S=0%, V=100%).
 */
export function normalizeHexToFullValue(hex: string): string {
  const rgb = parseRawHexToRgb(hex);
  const max = Math.max(rgb.r, rgb.g, rgb.b);
  if (max <= 0) return '#FFFFFF';
  if (max === 255) return rgbToHex(rgb);
  const scale = 255 / max;
  return rgbToHex({
    r: rgb.r * scale,
    g: rgb.g * scale,
    b: rgb.b * scale,
  });
}

export function normalizeLayerColors(layer: EffectLayer): EffectLayer {
  if (!layer || !layer.params) return layer;
  const rawPucks = layer.params.puckColors;
  let nextPucks = rawPucks;
  if (rawPucks && typeof rawPucks === 'object') {
    const sanitizedPucks: Record<string, string> = {};
    for (const [key, val] of Object.entries(rawPucks)) {
      if (typeof val === 'string' && val.trim()) {
        sanitizedPucks[key] = sanitizeHexColor(val);
      }
    }
    nextPucks = sanitizedPucks;
  }

  return {
    ...layer,
    params: {
      ...layer.params,
      colorA: sanitizeHexColor(layer.params.colorA),
      colorB: sanitizeHexColor(layer.params.colorB),
      colorC: sanitizeHexColor(layer.params.colorC),
      puckColors: nextPucks,
    },
  };
}

export function formatHsvCompact(hex: string): string {
  const { h, s, v } = hexToHsv(sanitizeHexColor(hex));
  return v < 100 ? `${h}° · ${s}% · ${v}%` : `${h}° · ${s}%`;
}
