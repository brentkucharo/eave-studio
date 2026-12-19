import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICON_PATH = path.resolve(process.cwd(), 'src-tauri', 'icons', 'app-icon.png');
const SIZE = 1024;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  t = clamp(t, 0, 1);
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function renderEaveStudioIcon(size, options = {}) {
  const { fullBleed = false, contentScale = 1 } = options;
  const buf = Buffer.alloc(size * size * 4);

  // Roofline gable peak + left/right eaves (normalized 0..1)
  const leftEave = { x: 0.14, y: 0.50 };
  const peak = { x: 0.50, y: 0.23 };
  const rightEave = { x: 0.86, y: 0.50 };

  // 9 warm architectural LED pucks spaced evenly along the gable eaves
  const pucks = [];
  const count = 9;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    let x;
    let y;
    if (t <= 0.5) {
      const lt = t / 0.5;
      x = leftEave.x + (peak.x - leftEave.x) * lt;
      y = leftEave.y + (peak.y - leftEave.y) * lt;
    } else {
      const rt = (t - 0.5) / 0.5;
      x = peak.x + (rightEave.x - peak.x) * rt;
      y = peak.y + (rightEave.y - peak.y) * rt;
    }
    pucks.push({ x, y });
  }

  // Rounded-square tile mask (for desktop / non-maskable icons)
  const cornerRadius = 0.215;
  const halfInner = 0.5 - cornerRadius - 0.03;

  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5) / size;
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5) / size;

      let sd = -1;
      let tileAlpha = 1;
      if (!fullBleed) {
        const qx = Math.abs(nx - 0.5) - halfInner;
        const qy = Math.abs(ny - 0.5) - halfInner;
        const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
        const inside = Math.min(Math.max(qx, qy), 0);
        sd = outside + inside - cornerRadius;
        tileAlpha = 1 - smoothstep(-0.004, 0.004, sd);
      }

      const idx = (py * size + px) * 4;
      if (tileAlpha <= 0.001) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      // Artwork-space coordinates (scaled inward for maskable safe-zone margin)
      const ax = (nx - 0.5) / contentScale + 0.5;
      const ay = (ny - 0.5) / contentScale + 0.5;

      // Base obsidian sky gradient (full bleed across entire canvas)
      let r = 10 + (1 - ny) * 9;
      let g = 13 + (1 - ny) * 11;
      let b = 19 + (1 - ny) * 16;

      // Subtle architectural facade below the roofline
      const roofY =
        ax <= peak.x
          ? leftEave.y + ((peak.y - leftEave.y) * clamp((ax - leftEave.x) / (peak.x - leftEave.x), 0, 1))
          : peak.y + ((rightEave.y - peak.y) * clamp((ax - peak.x) / (rightEave.x - peak.x), 0, 1));

      const insideWalls = ax >= 0.19 && ax <= 0.81 && ay >= roofY + 0.01 && ay <= 0.84;
      if (insideWalls) {
        r = 18 + (1 - clamp(ay, 0, 1)) * 6;
        g = 22 + (1 - clamp(ay, 0, 1)) * 8;
        b = 32 + (1 - clamp(ay, 0, 1)) * 10;
      }

      // Additive warm amber downward wedges + emitter halos
      let addR = 0;
      let addG = 0;
      let addB = 0;

      for (let i = 0; i < pucks.length; i++) {
        const p = pucks[i];
        const dx = ax - p.x;
        const dy = ay - p.y;

        // Downward architectural wedge on wall below each puck
        if (dy > 0 && dy < 0.34 && insideWalls) {
          const halfW = 0.01 + dy * 0.42;
          const absDx = Math.abs(dx);
          if (absDx < halfW * 1.18) {
            const vFade = Math.pow(1 - dy / 0.34, 1.55);
            const hFade = 1 - smoothstep(halfW * 0.85, halfW * 1.18, absDx);
            const w = vFade * hFade * 0.46;
            addR += 255 * w;
            addG += 168 * w;
            addB += 32 * w;
          }
        }

        // Emitter halo & bright puck lens
        const d = Math.hypot(dx, dy);
        if (d < 0.085) {
          const halo = Math.pow(1 - d / 0.085, 2.6) * 0.72;
          addR += 255 * halo;
          addG += 182 * halo;
          addB += 48 * halo;
        }
        if (d < 0.022) {
          const core = 1 - smoothstep(0.012, 0.022, d);
          addR += 255 * core;
          addG += 235 * core;
          addB += 175 * core;
        }
      }

      r = clamp(r + addR, 0, 255);
      g = clamp(g + addG, 0, 255);
      b = clamp(b + addB, 0, 255);

      // Crisp architectural roofline fascia stroke
      const dLeft = distToSegment(ax, ay, leftEave.x - 0.02, leftEave.y + 0.015, peak.x, peak.y - 0.012);
      const dRight = distToSegment(ax, ay, peak.x, peak.y - 0.012, rightEave.x + 0.02, rightEave.y + 0.015);
      const dRoof = Math.min(dLeft, dRight);
      if (dRoof < 0.016) {
        const strokeMix = 1 - smoothstep(0.010, 0.016, dRoof);
        r = r * (1 - strokeMix) + 230 * strokeMix;
        g = g * (1 - strokeMix) + 236 * strokeMix;
        b = b * (1 - strokeMix) + 245 * strokeMix;
      }

      // Subtle dark slate inner rim around rounded tile (non-full-bleed only)
      if (!fullBleed && sd > -0.014 && sd < 0.002) {
        const borderMix = 0.45 * (1 - Math.abs(sd + 0.006) / 0.008);
        if (borderMix > 0) {
          r = r * (1 - borderMix) + 64 * borderMix;
          g = g * (1 - borderMix) + 78 * borderMix;
          b = b * (1 - borderMix) + 102 * borderMix;
        }
      }

      buf[idx] = Math.round(clamp(r, 0, 255));
      buf[idx + 1] = Math.round(clamp(g, 0, 255));
      buf[idx + 2] = Math.round(clamp(b, 0, 255));
      buf[idx + 3] = Math.round(tileAlpha * 255);
    }
  }

  return buf;
}

const forceRegenerate = process.argv.includes('--force');

const TARGETS = [
  ...(fs.existsSync(path.resolve(process.cwd(), 'src-tauri'))
    ? [{ filePath: ICON_PATH, size: SIZE, fullBleed: false, contentScale: 1 }]
    : []),
  {
    filePath: path.resolve(process.cwd(), 'public', 'apple-touch-icon.png'),
    size: 180,
    fullBleed: true,
    contentScale: 0.86,
  },
  {
    filePath: path.resolve(process.cwd(), 'public', 'favicon-32x32.png'),
    size: 32,
    fullBleed: false,
    contentScale: 1,
  },
  {
    filePath: path.resolve(process.cwd(), 'public', 'pwa-192x192.png'),
    size: 192,
    fullBleed: false,
    contentScale: 1,
  },
  {
    filePath: path.resolve(process.cwd(), 'public', 'pwa-512x512.png'),
    size: 512,
    fullBleed: false,
    contentScale: 1,
  },
  {
    filePath: path.resolve(process.cwd(), 'public', 'pwa-maskable-512x512.png'),
    size: 512,
    fullBleed: true,
    contentScale: 0.74,
  },
];

for (const target of TARGETS) {
  if (!forceRegenerate && fs.existsSync(target.filePath) && fs.statSync(target.filePath).size > 100) {
    console.log(`[ensure-app-icon] Using existing ${target.filePath}`);
    continue;
  }
  fs.mkdirSync(path.dirname(target.filePath), { recursive: true });
  const rgba = renderEaveStudioIcon(target.size, {
    fullBleed: target.fullBleed,
    contentScale: target.contentScale,
  });
  const png = encodePngRgba(target.size, target.size, rgba);
  fs.writeFileSync(target.filePath, png);
  console.log(
    `[ensure-app-icon] Generated ${target.size}x${target.size} PNG at ${target.filePath} (${png.length} bytes)`
  );
}
