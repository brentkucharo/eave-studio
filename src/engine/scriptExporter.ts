import type { DeviceConfig, EffectLayer } from '../types/lighting';

/**
 * Generates a zero-dependency Node.js ESM script (.mjs) that runs the user's
 * current multi-layer lighting scene directly on their home Wi-Fi network
 * against their Govee Permanent Outdoor Lights Elite over UDP port 4003.
 */
export function generateStandaloneNodeScript(
  device: DeviceConfig,
  layers: EffectLayer[],
  masterBrightness: number,
  sceneName: string
): string {
  const safeSceneName = sceneName.replace(/[^\w\s-]/g, '').trim() || 'Custom Scene';
  const serializedConfig = JSON.stringify(
    {
      ip: device.ip,
      port: 4003,
      ledCount: device.ledCount,
      razerOutputCount: device.razerOutputCount,
      gradientMode: device.gradientMode,
      fps: device.fps,
      reverseOrder: device.reverseOrder,
      masterBrightness,
      layers,
    },
    null,
    2
  );

  return `#!/usr/bin/env node
/**
 * Eave Studio — Standalone Govee Razer LAN Runner
 * Scene: ${safeSceneName}
 * Target: ${device.ip}:4003 (${device.ledCount} LEDs -> ${device.razerOutputCount} Razer zones @ ${device.fps} FPS)
 *
 * Requirements:
 *  1. Node.js 18+ (zero external npm packages required)
 *  2. Govee Permanent Outdoor Lights Elite on the same Wi-Fi LAN with "LAN Control" enabled in the Govee Home app
 *
 * Run:
 *  node govee-eave-runner.mjs
 *  (Press Ctrl+C to cleanly exit Razer mode)
 */

import dgram from 'node:dgram';

const CONFIG = ${serializedConfig};

const socket = dgram.createSocket('udp4');

function xorChecksum(bytes, length = bytes.length) {
  let xor = 0;
  for (let i = 0; i < length; i++) xor ^= bytes[i];
  return xor & 0xff;
}

function buildRazerEnable(enabled) {
  const pkt = Uint8Array.from([0xbb, 0x00, 0x01, 0xb1, enabled ? 0x01 : 0x00, 0x00]);
  pkt[5] = xorChecksum(pkt, 5);
  return pkt;
}

function buildRazerFrame(colors, gradient) {
  const count = Math.max(1, Math.min(255, colors.length));
  const dataLen = 2 + count * 3;
  const pkt = new Uint8Array(4 + dataLen + 1);
  pkt[0] = 0xbb;
  pkt[1] = (dataLen >> 8) & 0xff;
  pkt[2] = dataLen & 0xff;
  pkt[3] = 0xb0;
  pkt[4] = gradient ? 0x01 : 0x00;
  pkt[5] = count;
  let off = 6;
  for (let i = 0; i < count; i++) {
    pkt[off++] = Math.max(0, Math.min(255, Math.round(colors[i].r)));
    pkt[off++] = Math.max(0, Math.min(255, Math.round(colors[i].g)));
    pkt[off++] = Math.max(0, Math.min(255, Math.round(colors[i].b)));
  }
  pkt[off] = xorChecksum(pkt, off);
  return pkt;
}

function sendRazerPacket(bytes) {
  const payload = JSON.stringify({
    msg: { cmd: 'razer', data: { pt: Buffer.from(bytes).toString('base64') } },
  });
  const buf = Buffer.from(payload, 'utf8');
  socket.send(buf, CONFIG.port, CONFIG.ip, (err) => {
    if (err) console.error('[UDP Error]', err.message);
  });
}

function hexToRgb(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16) || 0;
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const max = Math.max(r, g, b);
  if (max <= 0) return { r: 255, g: 255, b: 255 };
  if (max < 255) {
    const s = 255 / max;
    return { r: Math.round(r * s), g: Math.round(g * s), b: Math.round(b * s) };
  }
  return { r, g, b };
}

function lerpRgb(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return { r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k };
}

function resample(colors, dstLen, reverse) {
  const src = reverse ? [...colors].reverse() : colors;
  if (src.length === dstLen) return src;
  const out = new Array(dstLen);
  if (dstLen < src.length) {
    const ratio = src.length / dstLen;
    for (let i = 0; i < dstLen; i++) {
      const s = Math.floor(i * ratio);
      const e = Math.max(s + 1, Math.floor((i + 1) * ratio));
      let sr = 0, sg = 0, sb = 0, mr = 0, mg = 0, mb = 0;
      for (let j = s; j < e; j++) {
        sr += src[j].r; sg += src[j].g; sb += src[j].b;
        if (src[j].r > mr) mr = src[j].r;
        if (src[j].g > mg) mg = src[j].g;
        if (src[j].b > mb) mb = src[j].b;
      }
      const c = e - s;
      out[i] = {
        r: Math.round((sr / c) * 0.65 + mr * 0.35),
        g: Math.round((sg / c) * 0.65 + mg * 0.35),
        b: Math.round((sb / c) * 0.65 + mb * 0.35),
      };
    }
  } else {
    for (let i = 0; i < dstLen; i++) {
      const pos = (i / Math.max(1, dstLen - 1)) * (src.length - 1);
      const lo = Math.floor(pos), hi = Math.min(src.length - 1, lo + 1);
      out[i] = lerpRgb(src[lo], src[hi], pos - lo);
    }
  }
  return out;
}

const states = new Map();
function sampleRange(a, b) {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return lo + Math.random() * (hi - lo);
}
function fadeToDur(pct) {
  const u = (Math.max(1, Math.min(100, pct)) - 1) / 99;
  return 18 * Math.pow(0.45 / 18, u);
}
function attackToFrac(pct) {
  return 0.08 + (Math.max(0, Math.min(100, pct)) / 100) * 0.42;
}
function getState(id, n) {
  let st = states.get(id);
  if (!st) {
    st = {
      twinkles: Array.from({ length: n }, () => ({
        active: false,
        phase: 0,
        duration: 1.5,
        attackFraction: 0.25,
        peak: 0.85,
        colorMix: Math.random(),
        cooldown: 0,
      })),
      twinklesSeeded: false,
      sparkles: Array.from({ length: n }, () => ({ intensity: 0, colorMix: Math.random() })),
      fireSeeds: Array.from({ length: n }, () => Math.random() * 100),
      acc: 0,
    };
    states.set(id, st);
  }
  return st;
}

let elapsed = 0;
function renderLayer(layer, dt, n) {
  const p = layer.params;
  const cA = hexToRgb(p.colorA), cB = hexToRgb(p.colorB), cC = hexToRgb(p.colorC);
  const st = getState(layer.id, n);
  const out = new Array(n);

  if (layer.type === 'twinkle') {
    const fadeMin = p.fadeRateMin ?? p.fadeRate ?? 28;
    const fadeMax = p.fadeRateMax ?? p.fadeRate ?? 68;
    const attackMin = p.attackSoftnessMin ?? p.attackSoftness ?? 20;
    const attackMax = p.attackSoftnessMax ?? p.attackSoftness ?? 62;
    const peakMin = p.peakIntensityMin ?? Math.max(10, (p.maxBrightness ?? 100) * 0.55);
    const peakMax = p.peakIntensityMax ?? p.maxBrightness ?? 100;
    const avgDur = fadeToDur((fadeMin + fadeMax) * 0.5);
    const targetRatio = 0.03 + (p.density / 100) * 0.58;
    const variance = p.colorVariance / 100;
    const minGap = Math.max(0, Math.round(p.minSpacing));

    if (!st.twinklesSeeded) {
      st.twinklesSeeded = true;
      const seedProb = Math.min(0.35, targetRatio * 0.85);
      for (let i = 0; i < n; i++) {
        const nd = st.twinkles[i];
        if (Math.random() < seedProb) {
          nd.active = true;
          nd.phase = Math.random() * 0.85;
          nd.duration = fadeToDur(sampleRange(fadeMin, fadeMax));
          nd.attackFraction = attackToFrac(sampleRange(attackMin, attackMax));
          nd.peak = sampleRange(peakMin, peakMax) / 100;
          nd.colorMix = Math.random();
        } else {
          nd.cooldown = Math.random() * 0.6;
        }
      }
    }

    let activeCount = 0;
    for (let i = 0; i < n; i++) {
      const nd = st.twinkles[i];
      if (nd.active) {
        nd.phase += dt / Math.max(0.12, nd.duration);
        if (nd.phase >= 1) { nd.active = false; nd.phase = 0; nd.cooldown = 0.25 + Math.random() * 0.9; }
        else activeCount++;
      } else if (nd.cooldown > 0) nd.cooldown = Math.max(0, nd.cooldown - dt);
    }
    const desired = Math.max(1, Math.round(n * targetRatio));
    const deficit = Math.max(0, desired - activeCount);
    st.acc += ((desired / Math.max(0.25, avgDur)) * 1.15 + deficit * 2.2) * dt;
    let toSpawn = Math.floor(st.acc);
    st.acc -= toSpawn;
    for (let s = 0; s < toSpawn && s < n; s++) {
      for (let a = 0; a < 12; a++) {
        const idx = Math.floor(Math.random() * n);
        const cand = st.twinkles[idx];
        if (cand.active || cand.cooldown > 0) continue;
        let close = false;
        for (let g = 1; g <= minGap; g++) {
          if ((idx - g >= 0 && st.twinkles[idx - g].active) || (idx + g < n && st.twinkles[idx + g].active)) {
            close = true; break;
          }
        }
        if (close) continue;
        cand.active = true; cand.phase = 0;
        cand.duration = fadeToDur(sampleRange(fadeMin, fadeMax));
        cand.attackFraction = attackToFrac(sampleRange(attackMin, attackMax));
        cand.peak = sampleRange(peakMin, peakMax) / 100;
        cand.colorMix = Math.random();
        break;
      }
    }
    for (let i = 0; i < n; i++) {
      const nd = st.twinkles[i];
      if (!nd.active) { out[i] = { r: 0, g: 0, b: 0 }; continue; }
      const env = nd.phase < nd.attackFraction
        ? Math.pow(nd.phase / nd.attackFraction, 2) * (3 - 2 * (nd.phase / nd.attackFraction))
        : Math.pow(1 - (nd.phase - nd.attackFraction) / (1 - nd.attackFraction), 1.85);
      const lum = env * nd.peak * (0.92 + 0.08 * Math.sin(elapsed * 14 + i * 2.7));
      const col = lerpRgb(cA, cB, nd.colorMix * variance);
      out[i] = { r: col.r * lum, g: col.g * lum, b: col.b * lum };
    }
    return out;
  }

  if (layer.type === 'solid') {
    const sp = Math.max(1, Math.round(p.gapSize));
    const off = Math.max(0, Math.round(p.offset));
    for (let i = 0; i < n; i++) {
      const hit = (i + off) % sp === 0;
      const lvl = (hit ? p.maxBrightness : p.minBrightness) / 100;
      const c = hit ? cA : cB;
      out[i] = { r: c.r * lvl, g: c.g * lvl, b: c.b * lvl };
    }
    return out;
  }

  if (layer.type === 'gradient_wave') {
    const speed = (p.speed <= 0 ? 0 : 0.006 + Math.pow(Math.max(1, Math.min(100, p.speed)) / 100, 1.9) * 1.4) * p.direction;
    const cycles = 4.2 - (p.scale / 100) * 3.4;
    for (let i = 0; i < n; i++) {
      const frac = ((((i / Math.max(1, n - 1)) * cycles - elapsed * speed) % 1) + 1) % 1;
      out[i] = frac < 1 / 3 ? lerpRgb(cA, cB, frac * 3)
        : frac < 2 / 3 ? lerpRgb(cB, cC, (frac - 1 / 3) * 3)
        : lerpRgb(cC, cA, (frac - 2 / 3) * 3);
    }
    return out;
  }

  if (layer.type === 'meteor') {
    for (let i = 0; i < n; i++) out[i] = { r: 0, g: 0, b: 0 };
    const speed = (0.02 + Math.pow(Math.max(1, Math.min(100, p.speed)) / 100, 1.85) * 1.05) * n;
    const count = Math.max(1, Math.round(p.count));
    const tail = Math.max(2, p.tailLength);
    const track = n + tail * 1.5;
    for (let m = 0; m < count; m++) {
      const raw = (elapsed * speed + (m / count) * track) % track;
      const head = p.direction >= 0 ? raw : n - raw;
      for (let i = 0; i < n; i++) {
        const d = p.direction >= 0 ? head - i : i - head;
        if (d >= -0.7 && d <= tail) {
          const lum = d < 0 ? Math.max(0, 1 + d / 0.7) : Math.pow(1 - d / tail, 2.2);
          const col = lerpRgb(cA, cB, Math.min(1, Math.max(0, d / tail)));
          out[i].r = Math.min(255, out[i].r + col.r * lum);
          out[i].g = Math.min(255, out[i].g + col.g * lum);
          out[i].b = Math.min(255, out[i].b + col.b * lum);
        }
      }
    }
    return out;
  }

  if (layer.type === 'aurora') {
    const speed = p.speed <= 0 ? 0 : 0.025 + Math.pow(Math.max(1, Math.min(100, p.speed)) / 100, 1.85) * 1.775;
    const freq = 0.04 + (1 - p.scale / 100) * 0.16;
    const depth = 0.25 + (p.density / 100) * 0.75;
    for (let i = 0; i < n; i++) {
      const w1 = Math.sin(i * freq + elapsed * speed);
      const w2 = Math.sin(i * freq * 1.73 - elapsed * speed * 0.67 + 1.4);
      const w3 = Math.cos(i * freq * 0.52 + elapsed * speed * 0.41);
      const col = lerpRgb(lerpRgb(cC, cA, 0.5 + 0.25 * (w1 + w2)), cB, (0.5 + 0.5 * w3) * 0.65);
      const lum = 1 - depth * 0.6 + depth * 0.6 * (0.5 + 0.5 * Math.sin(i * freq * 2.1 - elapsed * speed * 1.2));
      out[i] = { r: col.r * lum, g: col.g * lum, b: col.b * lum };
    }
    return out;
  }

  if (layer.type === 'fire') {
    const speed = 0.2 + Math.pow(Math.max(1, Math.min(100, p.speed)) / 100, 1.8) * 12.3;
    const depth = p.density / 100;
    const floor = p.minBrightness / 100;
    for (let i = 0; i < n; i++) {
      const s = st.fireSeeds[i];
      const f = 0.5 + 0.5 * (Math.sin(elapsed * speed + s) * 0.5 + Math.sin(elapsed * speed * 1.91 + s * 2.3) * 0.35 + Math.cos(elapsed * speed * 3.17 + i * 1.1) * 0.15);
      const lum = floor + (1 - floor) * (1 - depth + depth * f);
      const col = lerpRgb(cA, cB, Math.pow(f, 1.4));
      out[i] = { r: col.r * lum, g: col.g * lum, b: col.b * lum };
    }
    return out;
  }

  if (layer.type === 'chase') {
    const grp = Math.max(1, Math.round(p.groupSize));
    const gap = Math.max(1, Math.round(p.gapSize));
    const period = grp + gap;
    const lps = p.speed <= 0 ? 0 : 0.06 + Math.pow(Math.max(1, Math.min(100, p.speed)) / 100, 1.8) * 18;
    const shift = elapsed * lps * p.direction;
    for (let i = 0; i < n; i++) {
      const pos = (((i - shift) % (period * 2)) + period * 2) % (period * 2);
      const lum = (pos % period) < grp ? 1 : 0;
      const col = pos >= period ? cB : cA;
      out[i] = { r: col.r * lum, g: col.g * lum, b: col.b * lum };
    }
    return out;
  }

  if (layer.type === 'breathe') {
    const speed = 0.04 + Math.pow(Math.max(1, Math.min(100, p.speed)) / 100, 1.85) * 3.46;
    const minL = p.minBrightness / 100, maxL = p.maxBrightness / 100;
    const spread = (p.scale / 100) * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const raw = (Math.sin(elapsed * speed - (i / Math.max(1, n - 1)) * spread) + 1) * 0.5;
      const shaped = raw * raw * (3 - 2 * raw);
      const lum = minL + (maxL - minL) * shaped;
      const col = lerpRgb(cB, cA, shaped);
      out[i] = { r: col.r * lum, g: col.g * lum, b: col.b * lum };
    }
    return out;
  }

  if (layer.type === 'sparkle_storm') {
    const uDecay = (Math.max(1, Math.min(100, p.fadeRate)) - 1) / 99;
    const decay = 1 / Math.max(0.04, 3.5 * Math.pow(0.06 / 3.5, uDecay));
    const prob = (0.004 + Math.pow(Math.max(1, Math.min(100, p.density)) / 100, 2.0) * 3.2) * dt;
    for (let i = 0; i < n; i++) {
      const sp = st.sparkles[i];
      sp.intensity = Math.max(0, sp.intensity - decay * dt);
      if (sp.intensity < 0.08 && Math.random() < prob) { sp.intensity = 0.75 + Math.random() * 0.25; sp.colorMix = Math.random(); }
      const col = lerpRgb(cA, cB, sp.colorMix * (p.colorVariance / 100));
      const lum = sp.intensity * sp.intensity;
      out[i] = { r: col.r * lum, g: col.g * lum, b: col.b * lum };
    }
    return out;
  }

  if (layer.type === 'puck_painter') {
    const lvl = (p.maxBrightness ?? 100) / 100;
    const map = p.puckColors || {};
    for (let i = 0; i < n; i++) {
      const hex = map[String(i)];
      if (hex) {
        const col = hexToRgb(hex);
        out[i] = { r: col.r * lvl, g: col.g * lvl, b: col.b * lvl };
      } else {
        out[i] = { r: 0, g: 0, b: 0 };
      }
    }
    return out;
  }

  // zone_painter fallback
  const zS = Math.min(p.zoneStart, p.zoneEnd) / 100;
  const zE = Math.max(p.zoneStart, p.zoneEnd) / 100;
  const ft = Math.max(0.001, p.feather / 100);
  const lvl = p.maxBrightness / 100;
  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0.5;
    const mask = u >= zS && u <= zE ? Math.min(1, (u - zS) / ft, (zE - u) / ft) : 0;
    out[i] = { r: cA.r * mask * lvl, g: cA.g * mask * lvl, b: cA.b * mask * lvl };
  }
  return out;
}

function blend(base, top, mode, alpha) {
  for (let i = 0; i < base.length; i++) {
    const b = base[i], t = top[i];
    if (mode === 'add') {
      b.r = Math.min(255, b.r + t.r * alpha);
      b.g = Math.min(255, b.g + t.g * alpha);
      b.b = Math.min(255, b.b + t.b * alpha);
    } else if (mode === 'screen') {
      b.r = b.r * (1 - alpha) + (255 - ((255 - b.r) * (255 - t.r)) / 255) * alpha;
      b.g = b.g * (1 - alpha) + (255 - ((255 - b.g) * (255 - t.g)) / 255) * alpha;
      b.b = b.b * (1 - alpha) + (255 - ((255 - b.b) * (255 - t.b)) / 255) * alpha;
    } else if (mode === 'multiply') {
      b.r = b.r * (1 - alpha) + ((b.r * t.r) / 255) * alpha;
      b.g = b.g * (1 - alpha) + ((b.g * t.g) / 255) * alpha;
      b.b = b.b * (1 - alpha) + ((b.b * t.b) / 255) * alpha;
    } else if (mode === 'lighten') {
      b.r = b.r * (1 - alpha) + Math.max(b.r, t.r) * alpha;
      b.g = b.g * (1 - alpha) + Math.max(b.g, t.g) * alpha;
      b.b = b.b * (1 - alpha) + Math.max(b.b, t.b) * alpha;
    } else {
      b.r = b.r * (1 - alpha) + t.r * alpha;
      b.g = b.g * (1 - alpha) + t.g * alpha;
      b.b = b.b * (1 - alpha) + t.b * alpha;
    }
  }
}

console.log(\`[Eave Studio] Enabling Razer mode on \${CONFIG.ip}:\${CONFIG.port}...\`);
sendRazerPacket(buildRazerEnable(true));

const intervalMs = Math.max(25, Math.round(1000 / CONFIG.fps));
let lastTs = Date.now();

const timer = setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastTs) / 1000);
  lastTs = now;
  elapsed += dt;

  const comp = Array.from({ length: CONFIG.ledCount }, () => ({ r: 0, g: 0, b: 0 }));
  const hasSolo = CONFIG.layers.some((l) => l.solo && l.enabled);
  for (const layer of CONFIG.layers) {
    if (!layer.enabled || (hasSolo && !layer.solo) || layer.opacity <= 0) continue;
    blend(comp, renderLayer(layer, dt, CONFIG.ledCount), layer.blendMode, layer.opacity / 100);
  }
  const m = CONFIG.masterBrightness / 100;
  for (const c of comp) { c.r *= m; c.g *= m; c.b *= m; }

  const outColors = resample(comp, CONFIG.razerOutputCount, CONFIG.reverseOrder);
  sendRazerPacket(buildRazerFrame(outColors, CONFIG.gradientMode));
}, intervalMs);

process.on('SIGINT', () => {
  clearInterval(timer);
  console.log('\\n[Eave Studio] Disabling Razer mode and closing UDP socket...');
  sendRazerPacket(buildRazerEnable(false));
  setTimeout(() => { socket.close(); process.exit(0); }, 120);
});
`;
}
