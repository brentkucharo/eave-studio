import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Moon, Pause, Pin, PinOff, Play, RefreshCw, RotateCcw, Sun, Zap } from 'lucide-react';
import type { PreviewMode, RGB } from '../types/lighting';

interface RooflinePreviewProps {
  colorsRef: React.MutableRefObject<RGB[]>;
  ledCount: number;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onResetEngine: () => void;
  masterBrightness: number;
  onMasterBrightnessChange: (value: number) => void;
  previewMode: PreviewMode;
  onPreviewModeChange: (mode: PreviewMode) => void;
  kitLabel: string;
  activeLayerCount: number;
  isStreaming: boolean;
  isDraftMode: boolean;
  onToggleDraftMode: (draft: boolean) => void;
  onGoLive: () => void;
  onRecallLive: () => void;
  isRecallingLive?: boolean;
  solarBrightnessActive?: boolean;
  solarBrightnessLabel?: string;
  onClickSolarBadge?: () => void;
}

interface LedPoint {
  x: number;
  y: number;
  nx: number; // wall-wash cone normal direction x
  ny: number; // wall-wash cone normal direction y
  index: number;
  coneLength: number;
  coneHalfWidth: number;
}

/**
 * Generates realistic architectural roofline eave coordinates for a modern
 * two-story gabled home with garage eave, central porch, upper main gable, and right wing.
 */
function computeHouseEavePoints(width: number, height: number, ledCount: number): LedPoint[] {
  const padX = width * 0.08;
  const usableW = width - padX * 2;
  const baseLineY = height * 0.54;

  // Roofline segments (normalized x 0..1, y relative to canvas height)
  // Path traces left-to-right across the architectural elevation:
  // 1. Left garage horizontal eave
  // 2. Left garage gable up & down
  // 3. Upper main story gable peak (center-left to center-right)
  // 4. Right porch / wing horizontal eave
  const waypoints: Array<{ x: number; y: number; coneLen: number }> = [
    { x: padX + usableW * 0.0, y: baseLineY + height * 0.04, coneLen: height * 0.25 },
    { x: padX + usableW * 0.14, y: baseLineY - height * 0.10, coneLen: height * 0.28 },
    { x: padX + usableW * 0.28, y: baseLineY + height * 0.04, coneLen: height * 0.25 },
    { x: padX + usableW * 0.36, y: baseLineY + height * 0.04, coneLen: height * 0.24 },
    { x: padX + usableW * 0.56, y: height * 0.21, coneLen: height * 0.34 },
    { x: padX + usableW * 0.76, y: baseLineY + height * 0.04, coneLen: height * 0.25 },
    { x: padX + usableW * 1.0, y: baseLineY + height * 0.04, coneLen: height * 0.25 },
  ];

  // Calculate cumulative arc length to space LED pucks evenly along eaves
  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const dx = waypoints[i + 1].x - waypoints[i].x;
    const dy = waypoints[i + 1].y - waypoints[i].y;
    const len = Math.hypot(dx, dy);
    segLengths.push(len);
    totalLen += len;
  }

  const points: LedPoint[] = [];
  const spacingPx = totalLen / Math.max(1, ledCount - 1);
  // Wider beam angle than narrow spotlight so neighboring wedges overlap and mix color
  const coneHalfWidth = Math.max(17, Math.min(54, spacingPx * 1.7));

  for (let i = 0; i < ledCount; i++) {
    const targetDist = ledCount === 1 ? totalLen / 2 : (i / (ledCount - 1)) * totalLen;
    let accum = 0;
    let segIdx = 0;
    while (segIdx < segLengths.length - 1 && accum + segLengths[segIdx] < targetDist) {
      accum += segLengths[segIdx];
      segIdx++;
    }
    const localT = segLengths[segIdx] > 0 ? (targetDist - accum) / segLengths[segIdx] : 0;
    const p0 = waypoints[segIdx];
    const p1 = waypoints[segIdx + 1];
    const x = p0.x + (p1.x - p0.x) * localT;
    const y = p0.y + (p1.y - p0.y) * localT;
    const coneLength = p0.coneLen + (p1.coneLen - p0.coneLen) * localT;

    points.push({
      x,
      y,
      nx: 0,
      ny: 1,
      index: i,
      coneLength,
      coneHalfWidth,
    });
  }

  return points;
}

function drawFeatheredWedge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  topHalf: number,
  bottomHalf: number,
  length: number,
  r: number,
  g: number,
  b: number,
  topAlpha: number,
  midAlpha: number,
  lowAlpha: number
) {
  // Subtle outer feathered wedge skirt (keeps clean wedge shape with slightly softened side edges)
  const featherGrad = ctx.createLinearGradient(x, y, x, y + length);
  featherGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${topAlpha * 0.28})`);
  featherGrad.addColorStop(0.28, `rgba(${r}, ${g}, ${b}, ${midAlpha * 0.3})`);
  featherGrad.addColorStop(0.7, `rgba(${r}, ${g}, ${b}, ${lowAlpha * 0.3})`);
  featherGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

  ctx.fillStyle = featherGrad;
  ctx.beginPath();
  ctx.moveTo(x - topHalf * 1.45, y);
  ctx.lineTo(x + topHalf * 1.45, y);
  ctx.lineTo(x + bottomHalf * 1.14, y + length);
  ctx.lineTo(x - bottomHalf * 1.14, y + length);
  ctx.closePath();
  ctx.fill();

  // Primary downward light wedge
  const coreGrad = ctx.createLinearGradient(x, y, x, y + length);
  coreGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${topAlpha * 0.82})`);
  coreGrad.addColorStop(0.28, `rgba(${r}, ${g}, ${b}, ${midAlpha * 0.82})`);
  coreGrad.addColorStop(0.7, `rgba(${r}, ${g}, ${b}, ${lowAlpha * 0.82})`);
  coreGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.moveTo(x - topHalf, y);
  ctx.lineTo(x + topHalf, y);
  ctx.lineTo(x + bottomHalf, y + length);
  ctx.lineTo(x - bottomHalf, y + length);
  ctx.closePath();
  ctx.fill();
}

function traceHouseWallPath(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const padX = w * 0.08;
  const usableW = w - padX * 2;
  const baseLineY = h * 0.54;
  const groundY = h * 0.87;

  ctx.beginPath();
  ctx.moveTo(padX, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.14, baseLineY - h * 0.10);
  ctx.lineTo(padX + usableW * 0.28, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.36, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.56, h * 0.21);
  ctx.lineTo(padX + usableW * 0.76, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 1.0, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 1.0, groundY);
  ctx.lineTo(padX, groundY);
  ctx.closePath();
}

const STORAGE_THROW_KEY = 'eave-studio:preview-throw:v1';

function loadSavedThrow(): number {
  try {
    const raw = localStorage.getItem(STORAGE_THROW_KEY);
    if (!raw) return 125;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(60, Math.min(220, Math.round(parsed)));
    }
    return 125;
  } catch {
    return 125;
  }
}

function drawHouseBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  ambient: 'night' | 'dusk'
) {
  const padX = w * 0.08;
  const usableW = w - padX * 2;
  const baseLineY = h * 0.54;
  const groundY = h * 0.87;

  // Sky gradient
  const sky = ctx.createLinearGradient(0, 0, 0, groundY);
  if (ambient === 'night') {
    sky.addColorStop(0, '#05070B');
    sky.addColorStop(0.6, '#0A0F1A');
    sky.addColorStop(1, '#0F1624');
  } else {
    sky.addColorStop(0, '#0D1321');
    sky.addColorStop(0.55, '#192238');
    sky.addColorStop(1, '#2B2D42');
  }
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Subtle static background stars in upper sky
  ctx.fillStyle = ambient === 'night' ? 'rgba(226, 232, 240, 0.28)' : 'rgba(226, 232, 240, 0.14)';
  for (let s = 0; s < 36; s++) {
    const sx = ((s * 197.3) % 1) * w;
    const sy = ((s * 89.7) % 1) * (h * 0.36);
    const sr = s % 5 === 0 ? 1.2 : 0.75;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ground plane / lawn
  const groundGrad = ctx.createLinearGradient(0, groundY, 0, h);
  groundGrad.addColorStop(0, ambient === 'night' ? '#080B10' : '#111622');
  groundGrad.addColorStop(1, '#05070A');
  ctx.fillStyle = groundGrad;
  ctx.fillRect(0, groundY, w, h - groundY);

  // House facade polygon (filled matte architectural siding)
  const wallFill = ambient === 'night' ? '#121620' : '#1D2434';
  const wallShade = ambient === 'night' ? '#0E121B' : '#171D2B';
  const roofFill = ambient === 'night' ? '#090C12' : '#121722';

  // Main upper center gable wall
  ctx.beginPath();
  ctx.moveTo(padX + usableW * 0.34, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.56, h * 0.21);
  ctx.lineTo(padX + usableW * 0.78, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.78, groundY);
  ctx.lineTo(padX + usableW * 0.34, groundY);
  ctx.closePath();
  ctx.fillStyle = wallFill;
  ctx.fill();

  // Left garage wing wall
  ctx.beginPath();
  ctx.moveTo(padX, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.14, baseLineY - h * 0.10);
  ctx.lineTo(padX + usableW * 0.28, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.35, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.35, groundY);
  ctx.lineTo(padX, groundY);
  ctx.closePath();
  ctx.fillStyle = wallShade;
  ctx.fill();

  // Right wing / porch wall
  ctx.beginPath();
  ctx.moveTo(padX + usableW * 0.76, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 1.0, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 1.0, groundY);
  ctx.lineTo(padX + usableW * 0.76, groundY);
  ctx.closePath();
  ctx.fillStyle = wallShade;
  ctx.fill();

  // Subtle horizontal siding lines for architectural depth
  ctx.strokeStyle = ambient === 'night' ? 'rgba(255, 255, 255, 0.025)' : 'rgba(255, 255, 255, 0.04)';
  ctx.lineWidth = 1;
  for (let y = h * 0.25; y < groundY; y += 9) {
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(padX + usableW, y);
    ctx.stroke();
  }

  // Architectural trim & roof overhang fascia
  ctx.strokeStyle = ambient === 'night' ? '#1E2534' : '#2C364B';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(padX - 6, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.14, baseLineY - h * 0.10 - 2);
  ctx.lineTo(padX + usableW * 0.28, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.36, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 0.56, h * 0.21 - 2);
  ctx.lineTo(padX + usableW * 0.76, baseLineY + h * 0.04);
  ctx.lineTo(padX + usableW * 1.0 + 6, baseLineY + h * 0.04);
  ctx.stroke();

  // Roof cap dark silhouette slightly above eaves
  ctx.fillStyle = roofFill;
  ctx.beginPath();
  ctx.moveTo(padX - 8, baseLineY + h * 0.03);
  ctx.lineTo(padX + usableW * 0.14, baseLineY - h * 0.115);
  ctx.lineTo(padX + usableW * 0.29, baseLineY + h * 0.03);
  ctx.lineTo(padX + usableW * 0.36, baseLineY + h * 0.03);
  ctx.lineTo(padX + usableW * 0.56, h * 0.19);
  ctx.lineTo(padX + usableW * 0.76, baseLineY + h * 0.03);
  ctx.lineTo(padX + usableW * 1.0 + 8, baseLineY + h * 0.03);
  ctx.lineTo(padX + usableW * 0.96, h * 0.38);
  ctx.lineTo(padX + usableW * 0.68, h * 0.38);
  ctx.lineTo(padX + usableW * 0.56, h * 0.19);
  ctx.lineTo(padX + usableW * 0.32, h * 0.38);
  ctx.lineTo(padX + usableW * 0.06, h * 0.43);
  ctx.closePath();
  ctx.fill();

  // Architectural details: Garage door, entry door, subtle recessed dark windows
  const garageX = padX + usableW * 0.04;
  const garageW = usableW * 0.21;
  const garageH = (groundY - (baseLineY + h * 0.04)) * 0.72;
  ctx.fillStyle = '#0B0E14';
  ctx.fillRect(garageX, groundY - garageH, garageW, garageH);
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  for (let r = 1; r <= 3; r++) {
    const gy = groundY - garageH + (garageH / 4) * r;
    ctx.beginPath();
    ctx.moveTo(garageX, gy);
    ctx.lineTo(garageX + garageW, gy);
    ctx.stroke();
  }

  // Subtle dimly lit architectural windows
  const drawWindow = (wx: number, wy: number, ww: number, wh: number, warmGlow: number) => {
    ctx.fillStyle = `rgba(245, 190, 110, ${warmGlow})`;
    ctx.fillRect(wx, wy, ww, wh);
    ctx.strokeStyle = '#1E2534';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(wx, wy, ww, wh);
    ctx.beginPath();
    ctx.moveTo(wx + ww / 2, wy);
    ctx.lineTo(wx + ww / 2, wy + wh);
    ctx.moveTo(wx, wy + wh / 2);
    ctx.lineTo(wx + ww, wy + wh / 2);
    ctx.stroke();
  };

  // Upper gable window
  drawWindow(padX + usableW * 0.515, h * 0.37, usableW * 0.09, h * 0.14, 0.12);
  // Lower central front door & flanking windows
  ctx.fillStyle = '#0D1018';
  ctx.fillRect(padX + usableW * 0.535, groundY - h * 0.20, usableW * 0.055, h * 0.20);
  drawWindow(padX + usableW * 0.41, groundY - h * 0.18, usableW * 0.08, h * 0.11, 0.14);
  drawWindow(padX + usableW * 0.635, groundY - h * 0.18, usableW * 0.08, h * 0.11, 0.08);
  // Right wing window
  drawWindow(padX + usableW * 0.835, groundY - h * 0.18, usableW * 0.10, h * 0.11, 0.11);

  // Crisp ground horizon divider
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, groundY);
  ctx.lineTo(w, groundY);
  ctx.stroke();
}

export const RooflinePreview: React.FC<RooflinePreviewProps> = ({
  colorsRef,
  ledCount,
  isPlaying,
  onTogglePlay,
  onResetEngine,
  masterBrightness,
  onMasterBrightnessChange,
  previewMode,
  onPreviewModeChange,
  kitLabel,
  activeLayerCount,
  isStreaming,
  isDraftMode,
  onToggleDraftMode,
  onGoLive,
  onRecallLive,
  isRecallingLive = false,
  solarBrightnessActive = false,
  solarBrightnessLabel,
  onClickSolarBadge,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ledPointsRef = useRef<LedPoint[]>([]);
  const [ambient, setAmbient] = useState<'night' | 'dusk'>('night');
  const [beamThrow, setBeamThrow] = useState<number>(loadSavedThrow);
  const [isPinned, setIsPinned] = useState(true);
  const [isCompact, setIsCompact] = useState(false);
  const [hoveredLed, setHoveredLed] = useState<{
    index: number;
    rgb: RGB;
    hex: string;
  } | null>(null);
  const hoverIndexRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_THROW_KEY, String(beamThrow));
    } catch {
      // ignore storage quota errors
    }
  }, [beamThrow]);

  useEffect(() => {
    let rafId = 0;

    const renderFrame = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(240, Math.floor(rect.width));
      const targetH = Math.max(120, Math.floor(rect.height));

      if (canvas.width !== Math.floor(targetW * dpr) || canvas.height !== Math.floor(targetH * dpr)) {
        canvas.width = Math.floor(targetW * dpr);
        canvas.height = Math.floor(targetH * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      const colors = colorsRef.current;
      const throwScale = beamThrow / 100;

      if (previewMode === 'house') {
        drawHouseBackdrop(ctx, targetW, targetH, ambient);
        const points = computeHouseEavePoints(targetW, targetH, ledCount);
        ledPointsRef.current = points;

        // Average spacing between adjacent pucks to gently balance additive overlap brightness
        const approxSpacing =
          points.length > 1
            ? Math.max(
                4,
                Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y)
              )
            : 20;

        // 1. Additive downward wide-angle wedges clipped cleanly to the house facade
        ctx.save();
        traceHouseWallPath(ctx, targetW, targetH);
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          if (maxC < 2) continue;

          const r = Math.round(c.r);
          const g = Math.round(c.g);
          const b = Math.round(c.b);
          const intensity = maxC / 255;

          const coneLen = pt.coneLength * (0.62 + 0.45 * intensity);
          const coneHalf = pt.coneHalfWidth * throwScale * (0.85 + 0.35 * intensity);
          const overlapFactor = Math.max(1, coneHalf / approxSpacing);
          const alphaNorm = 1 / Math.pow(overlapFactor, 0.35);

          drawFeatheredWedge(
            ctx,
            pt.x,
            pt.y + 1,
            2.2,
            coneHalf,
            coneLen,
            r,
            g,
            b,
            0.62 * intensity * alphaNorm,
            0.27 * intensity * alphaNorm,
            0.08 * intensity * alphaNorm
          );
        }
        ctx.restore();

        // 2. Tight soffit halo bloom right on the eave overhang
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          if (maxC < 2) continue;

          const r = Math.round(c.r);
          const g = Math.round(c.g);
          const b = Math.round(c.b);
          const intensity = maxC / 255;

          const haloRadius = 10 + 12 * intensity;
          const haloGrad = ctx.createRadialGradient(pt.x, pt.y, 0.5, pt.x, pt.y, haloRadius);
          haloGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.85 * intensity})`);
          haloGrad.addColorStop(0.4, `rgba(${r}, ${g}, ${b}, ${0.24 * intensity})`);
          haloGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = haloGrad;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, haloRadius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // 3. Physical LED puck housings & bright lens cores
        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          const intensity = maxC / 255;

          // Puck body
          ctx.fillStyle = '#1B202C';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 2.7, 0, Math.PI * 2);
          ctx.fill();

          // Illuminated emitter core
          if (maxC > 2) {
            const coreR = Math.min(255, Math.round(c.r + (255 - c.r) * intensity * 0.45));
            const coreG = Math.min(255, Math.round(c.g + (255 - c.g) * intensity * 0.45));
            const coreB = Math.min(255, Math.round(c.b + (255 - c.b) * intensity * 0.45));
            ctx.fillStyle = `rgb(${coreR}, ${coreG}, ${coreB})`;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 2.1 + intensity * 0.8, 0, Math.PI * 2);
            ctx.fill();
          }

          if (hoverIndexRef.current === i) {
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 7.5, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      } else if (previewMode === 'strip') {
        // Linear Architectural Eave Strip view
        ctx.fillStyle = ambient === 'night' ? '#080A0F' : '#111622';
        ctx.fillRect(0, 0, targetW, targetH);

        const padX = 36;
        const barY = targetH * 0.24;
        const usableW = targetW - padX * 2;
        const wallH = targetH * 0.66;

        // Backing architectural wall surface
        const wallGrad = ctx.createLinearGradient(0, barY, 0, barY + wallH);
        wallGrad.addColorStop(0, ambient === 'night' ? '#121620' : '#1D2434');
        wallGrad.addColorStop(1, '#090C12');
        ctx.fillStyle = wallGrad;
        ctx.fillRect(padX - 12, barY, usableW + 24, wallH);

        // Eave track rail
        ctx.fillStyle = '#1E2534';
        ctx.fillRect(padX - 12, barY - 6, usableW + 24, 6);

        const points: LedPoint[] = [];
        const step = usableW / Math.max(1, ledCount - 1);
        const coneHalf = Math.max(16, Math.min(60, step * 1.65));

        for (let i = 0; i < ledCount; i++) {
          const x = ledCount === 1 ? targetW / 2 : padX + i * step;
          points.push({ x, y: barY + 2, nx: 0, ny: 1, index: i, coneLength: wallH * 0.94, coneHalfWidth: coneHalf });
        }
        ledPointsRef.current = points;

        ctx.save();
        ctx.beginPath();
        ctx.rect(padX - 12, barY, usableW + 24, wallH);
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          if (maxC < 2) continue;
          const intensity = maxC / 255;
          const r = Math.round(c.r);
          const g = Math.round(c.g);
          const b = Math.round(c.b);

          const bottomHalf = pt.coneHalfWidth * throwScale;
          const overlapFactor = Math.max(1, bottomHalf / Math.max(4, step));
          const alphaNorm = 1 / Math.pow(overlapFactor, 0.35);

          drawFeatheredWedge(
            ctx,
            pt.x,
            pt.y,
            3,
            bottomHalf,
            pt.coneLength,
            r,
            g,
            b,
            0.7 * intensity * alphaNorm,
            0.27 * intensity * alphaNorm,
            0.08 * intensity * alphaNorm
          );
        }
        ctx.restore();

        // Draw pucks and index ticks
        const tickEvery = ledCount <= 36 ? 6 : ledCount <= 72 ? 12 : 18;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          const intensity = maxC / 255;

          ctx.fillStyle = '#1E2430';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3.4, 0, Math.PI * 2);
          ctx.fill();

          if (maxC > 2) {
            ctx.fillStyle = `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 2.7 + intensity * 0.8, 0, Math.PI * 2);
            ctx.fill();
          }

          if (i === 0 || (i + 1) % tickEvery === 0 || i === ledCount - 1) {
            ctx.fillStyle = '#64748B';
            ctx.fillText(String(i + 1), pt.x, barY - 14);
          }

          if (hoverIndexRef.current === i) {
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 8, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      } else if (previewMode === 'ledstrip') {
        // Realistic Addressable RGBIC LED Strip view (diffused strip + SMD 5050 diodes + wall spill)
        ctx.fillStyle = ambient === 'night' ? '#07090E' : '#101521';
        ctx.fillRect(0, 0, targetW, targetH);

        const padX = 36;
        const usableW = Math.max(40, targetW - padX * 2);
        const stripY = targetH * 0.52;
        const stripH = Math.max(16, Math.min(26, targetH * 0.12));
        const halfH = stripH / 2;
        const stripLeft = padX - 10;
        const stripW = usableW + 20;
        const step = usableW / Math.max(1, ledCount - 1);

        const points: LedPoint[] = [];
        for (let i = 0; i < ledCount; i++) {
          const x = ledCount === 1 ? targetW / 2 : padX + i * step;
          points.push({ x, y: stripY, nx: 0, ny: 1, index: i, coneLength: 0, coneHalfWidth: 0 });
        }
        ledPointsRef.current = points;

        // 1. Soft ambient wall glow radiating above & below the LED strip
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const glowRadiusY = Math.max(36, targetH * 0.34) * (0.72 + 0.28 * throwScale);
        const glowRadiusX = Math.max(24, step * 1.9 * throwScale);
        const overlapFactor = Math.max(1, (glowRadiusX * 1.2) / Math.max(4, step));
        const glowNorm = 1 / Math.pow(overlapFactor, 0.52);

        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          if (maxC < 2) continue;
          const intensity = maxC / 255;
          const r = Math.round(c.r);
          const g = Math.round(c.g);
          const b = Math.round(c.b);
          const alpha = Math.min(0.42, 0.36 * intensity * glowNorm);

          ctx.save();
          ctx.translate(pt.x, stripY);
          ctx.scale(glowRadiusX / Math.max(1, glowRadiusY), 1);
          const halo = ctx.createRadialGradient(0, 0, 1, 0, 0, glowRadiusY);
          halo.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${alpha})`);
          halo.addColorStop(0.38, `rgba(${r}, ${g}, ${b}, ${alpha * 0.45})`);
          halo.addColorStop(0.75, `rgba(${r}, ${g}, ${b}, ${alpha * 0.12})`);
          halo.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(0, 0, glowRadiusY, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();

        // 2. Physical flexible PCB / aluminum diffuser channel housing
        const capRadius = halfH;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(stripLeft, stripY - halfH, stripW, stripH, capRadius);
        ctx.fillStyle = '#131722';
        ctx.fill();
        ctx.strokeStyle = '#252C3D';
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Subtle copper cut-line markings along the strip PCB
        const cutEvery = ledCount <= 24 ? 3 : ledCount <= 72 ? 6 : 12;
        ctx.strokeStyle = 'rgba(180, 130, 70, 0.22)';
        ctx.lineWidth = 1;
        for (let i = cutEvery; i < ledCount; i += cutEvery) {
          const cutX = padX + (i - 0.5) * step;
          ctx.beginPath();
          ctx.moveTo(cutX, stripY - halfH + 3);
          ctx.lineTo(cutX, stripY + halfH - 3);
          ctx.stroke();
        }

        // 3. Continuous glowing LED diffuser ribbon inside the channel
        ctx.beginPath();
        ctx.roundRect(
          stripLeft + 2.5,
          stripY - halfH + 2.5,
          Math.max(4, stripW - 5),
          Math.max(4, stripH - 5),
          Math.max(2, capRadius - 2.5)
        );
        ctx.clip();

        const ribbonGrad = ctx.createLinearGradient(padX, 0, padX + usableW, 0);
        if (ledCount === 1) {
          const c = colors[0] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          const col =
            maxC > 2
              ? `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, 0.88)`
              : 'rgba(20, 25, 36, 0.4)';
          ribbonGrad.addColorStop(0, col);
          ribbonGrad.addColorStop(1, col);
        } else {
          for (let i = 0; i < ledCount; i++) {
            const c = colors[i] || { r: 0, g: 0, b: 0 };
            const maxC = Math.max(c.r, c.g, c.b);
            const t = i / (ledCount - 1);
            const alpha = maxC > 2 ? 0.28 + (maxC / 255) * 0.68 : 0.0;
            ribbonGrad.addColorStop(
              t,
              `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha})`
            );
          }
        }
        ctx.fillStyle = ribbonGrad;
        ctx.fillRect(stripLeft, stripY - halfH, stripW, stripH);

        // Subtle glass diffuser sheen along top edge of strip
        const sheenGrad = ctx.createLinearGradient(0, stripY - halfH, 0, stripY + halfH);
        sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
        sheenGrad.addColorStop(0.35, 'rgba(255, 255, 255, 0.02)');
        sheenGrad.addColorStop(1, 'rgba(0, 0, 0, 0.24)');
        ctx.fillStyle = sheenGrad;
        ctx.fillRect(stripLeft, stripY - halfH, stripW, stripH);
        ctx.restore();

        // 4. Individual SMD 5050 LED diode chips & ruler ticks
        const diodeW = Math.max(2.2, Math.min(8.5, step * 0.46));
        const diodeH = Math.max(3.5, Math.min(9.5, stripH * 0.44));
        const tickEvery = ledCount <= 20 ? 2 : ledCount <= 40 ? 5 : ledCount <= 80 ? 10 : 18;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';

        for (let i = 0; i < points.length; i++) {
          const pt = points[i];
          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          const intensity = maxC / 255;

          // Subtle SMD package outline
          ctx.fillStyle = 'rgba(15, 20, 30, 0.55)';
          ctx.fillRect(pt.x - diodeW / 2 - 0.5, stripY - diodeH / 2 - 0.5, diodeW + 1, diodeH + 1);

          // Glowing LED die core
          if (maxC > 2) {
            const coreR = Math.min(255, Math.round(c.r + (255 - c.r) * intensity * 0.55));
            const coreG = Math.min(255, Math.round(c.g + (255 - c.g) * intensity * 0.55));
            const coreB = Math.min(255, Math.round(c.b + (255 - c.b) * intensity * 0.55));
            ctx.fillStyle = `rgb(${coreR}, ${coreG}, ${coreB})`;
            ctx.fillRect(pt.x - diodeW / 2, stripY - diodeH / 2, diodeW, diodeH);
          } else {
            ctx.fillStyle = '#252C3D';
            ctx.fillRect(pt.x - diodeW / 2, stripY - diodeH / 2, diodeW, diodeH);
          }

          if (i === 0 || (i + 1) % tickEvery === 0 || i === ledCount - 1) {
            ctx.fillStyle = '#64748B';
            ctx.fillText(String(i + 1), pt.x, stripY - halfH - 10);
          }

          if (hoverIndexRef.current === i) {
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, stripY, Math.max(8, halfH + 3), 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      } else {
        // Puck Matrix Grid view
        ctx.fillStyle = '#080A0F';
        ctx.fillRect(0, 0, targetW, targetH);

        const cols = ledCount <= 36 ? 9 : ledCount <= 72 ? 12 : 18;
        const rows = Math.ceil(ledCount / cols);
        const padX = 28;
        const padY = 24;
        const cellW = (targetW - padX * 2) / cols;
        const cellH = (targetH - padY * 2) / Math.max(1, rows);
        const radius = Math.max(6, Math.min(cellW, cellH) * 0.30);

        const points: LedPoint[] = [];
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';

        for (let i = 0; i < ledCount; i++) {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const cx = padX + col * cellW + cellW / 2;
          const cy = padY + row * cellH + cellH / 2;
          points.push({ x: cx, y: cy, nx: 0, ny: 1, index: i, coneLength: 0, coneHalfWidth: 0 });

          const c = colors[i] || { r: 0, g: 0, b: 0 };
          const maxC = Math.max(c.r, c.g, c.b);
          const intensity = maxC / 255;

          // Subtle bloom
          if (maxC > 2) {
            const bloom = ctx.createRadialGradient(cx, cy, radius * 0.3, cx, cy, radius * 2.2);
            bloom.addColorStop(0, `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${0.55 * intensity})`);
            bloom.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = bloom;
            ctx.beginPath();
            ctx.arc(cx, cy, radius * 2.2, 0, Math.PI * 2);
            ctx.fill();
          }

          // Cell ring
          ctx.fillStyle = '#141821';
          ctx.strokeStyle = hoverIndexRef.current === i ? '#F59E0B' : '#232936';
          ctx.lineWidth = hoverIndexRef.current === i ? 1.5 : 1;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          if (maxC > 2) {
            ctx.fillStyle = `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
            ctx.beginPath();
            ctx.arc(cx, cy, radius * 0.72, 0, Math.PI * 2);
            ctx.fill();
          }

          if (cellH > 36) {
            ctx.fillStyle = '#64748B';
            ctx.fillText(String(i + 1), cx, cy + radius + 12);
          }
        }
        ledPointsRef.current = points;
      }

      // Live update hovered LED color readout if hovering
      if (hoverIndexRef.current !== null && colors[hoverIndexRef.current]) {
        const idx = hoverIndexRef.current;
        const c = colors[idx];
        const r = Math.round(c.r);
        const g = Math.round(c.g);
        const b = Math.round(c.b);
        const hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
        setHoveredLed((prev) => {
          if (prev && prev.index === idx && prev.hex === hex) return prev;
          return { index: idx, rgb: { r, g, b }, hex };
        });
      }

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [colorsRef, ledCount, previewMode, ambient, beamThrow]);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    let closestIdx: number | null = null;
    let closestDist = 26;
    for (const pt of ledPointsRef.current) {
      const d = Math.hypot(pt.x - mx, pt.y - my);
      if (d < closestDist) {
        closestDist = d;
        closestIdx = pt.index;
      }
    }

    hoverIndexRef.current = closestIdx;
    if (closestIdx === null) {
      setHoveredLed(null);
    }
  };

  const handlePointerLeave = () => {
    hoverIndexRef.current = null;
    setHoveredLed(null);
  };

  const stageHeightClass = isCompact
    ? 'h-[135px] sm:h-[185px] lg:h-[220px]'
    : isPinned
      ? 'h-[168px] sm:h-[240px] lg:h-[300px]'
      : 'h-[260px] sm:h-[330px] lg:h-[370px]';

  return (
    <section
      className={`flex flex-col border border-[#202634] bg-[#0D1017] rounded-lg overflow-hidden transition-shadow ${
        isPinned
          ? 'sticky top-14 z-20 shadow-[0_14px_32px_rgba(0,0,0,0.85)]'
          : ''
      }`}
    >
      {/* Stage Control Bar (single-row scrollable on narrow mobile screens to preserve vertical space) */}
      <div className="flex items-center justify-between gap-2.5 px-3 py-2 sm:px-4 sm:py-2.5 border-b border-[#1D222E] bg-[#11151E] overflow-x-auto">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 sm:px-3 sm:py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232A3C] text-[#F1F5F9] border border-[#2B3345] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            aria-label={isPlaying ? 'Pause simulation' : 'Play simulation'}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 text-amber-400" /> : <Play className="w-3.5 h-3.5 text-amber-400" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={onResetEngine}
            className="inline-flex items-center gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs font-medium rounded-md text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1B2130] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Reseed random twinkle & reset animation time"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reseed</span>
          </button>

          <span className="hidden md:inline text-xs text-[#64748B] truncate">
            {kitLabel} · {activeLayerCount} {activeLayerCount === 1 ? 'layer' : 'layers'}
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3.5 shrink-0">
          {/* Draft Mode vs Live Sync Toggle, Recall Live & Push Live */}
          <div className="flex items-center gap-1 bg-[#0A0C10] border border-[#202634] rounded-md p-0.5">
            <button
              type="button"
              onClick={() => onToggleDraftMode(true)}
              className={`px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                isDraftMode
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
              title="Draft mode: edits update web preview only without changing physical lights"
            >
              Draft
            </button>
            <button
              type="button"
              onClick={() => onToggleDraftMode(false)}
              className={`px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                !isDraftMode
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
              title="Live sync mode: recalls what is currently active on the backend without pushing your draft, then syncs subsequent edits live"
            >
              Live Sync
            </button>
          </div>

          <button
            type="button"
            onClick={onRecallLive}
            disabled={isRecallingLive}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232A3C] text-[#CBD5E1] hover:text-[#F8FAFC] border border-[#2B3345] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            title="Recall what is currently active on the lighting backend and enter Live Sync without pushing your draft"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${isRecallingLive ? 'animate-spin' : ''}`} />
            <span>Recall Live</span>
          </button>

          {isDraftMode && (
            <button
              type="button"
              onClick={onGoLive}
              className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Push your current draft preview to the physical lights"
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>Push Live</span>
            </button>
          )}
          {/* Master Brightness */}
          <div
            className="flex items-center gap-2"
            title={
              solarBrightnessActive
                ? `Solar Adaptive Brightness active (${solarBrightnessLabel || `${masterBrightness}%`}). Click Solar to adjust on the Schedule tab.`
                : 'Master brightness scale for all layers'
            }
          >
            {solarBrightnessActive ? (
              <button
                type="button"
                onClick={onClickSolarBadge}
                className="inline-flex items-center gap-1 text-xs font-medium text-amber-300 hover:text-amber-200 whitespace-nowrap cursor-pointer"
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Solar</span>
              </button>
            ) : (
              <label htmlFor="master-brightness" className="text-xs text-[#94A3B8] whitespace-nowrap">
                Master
              </label>
            )}
            <input
              id="master-brightness"
              type="range"
              min={5}
              max={100}
              step={1}
              value={masterBrightness}
              disabled={solarBrightnessActive}
              onChange={(e) => onMasterBrightnessChange(Number(e.target.value))}
              className={`studio-slider w-16 sm:w-24 ${solarBrightnessActive ? 'opacity-60 cursor-not-allowed' : ''}`}
            />
            <span
              className={`font-mono tabular-nums text-xs w-8 sm:w-9 text-right ${
                solarBrightnessActive ? 'text-amber-300 font-semibold' : 'text-[#CBD5E1]'
              }`}
            >
              {masterBrightness}%
            </span>
          </div>

          {/* Preview Beam Throw / Color Mixing Spread */}
          <div
            className="flex items-center gap-2"
            title="Adjust preview beam throw width to match how much neighboring lights overlap and mix on your wall"
          >
            <label htmlFor="preview-beam-throw" className="text-xs text-[#94A3B8] whitespace-nowrap">
              Throw
            </label>
            <input
              id="preview-beam-throw"
              type="range"
              min={60}
              max={220}
              step={5}
              value={beamThrow}
              onChange={(e) => setBeamThrow(Number(e.target.value))}
              className="studio-slider w-16 lg:w-20"
            />
            <span className="font-mono tabular-nums text-xs text-[#CBD5E1] w-9 text-right">
              {beamThrow}%
            </span>
          </div>

          {/* Ambient backdrop toggle */}
          <button
            type="button"
            onClick={() => setAmbient((a) => (a === 'night' ? 'dusk' : 'night'))}
            className="inline-flex items-center gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs text-[#94A3B8] hover:text-[#F1F5F9] rounded-md hover:bg-[#1B2130] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Toggle night or dusk architectural backdrop"
          >
            {ambient === 'night' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{ambient === 'night' ? 'Night' : 'Dusk'}</span>
          </button>

          {/* View Mode Segmented Control */}
          <div className="flex items-center p-0.5 bg-[#0A0C10] border border-[#202634] rounded-md">
            {(
              [
                { id: 'house', label: 'House' },
                { id: 'strip', label: 'Linear' },
                { id: 'ledstrip', label: 'LED Strip' },
                { id: 'grid', label: 'Grid' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onPreviewModeChange(item.id)}
                className={`px-2 sm:px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  previewMode === item.id
                    ? 'bg-[#1D2434] text-[#F8FAFC]'
                    : 'text-[#64748B] hover:text-[#CBD5E1]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Compact / Tall Preview Size Toggle */}
          <button
            type="button"
            onClick={() => setIsCompact((c) => !c)}
            className="inline-flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs text-[#94A3B8] hover:text-[#F1F5F9] rounded-md hover:bg-[#1B2130] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title={isCompact ? 'Expand preview height' : 'Compact preview height'}
            aria-label={isCompact ? 'Expand preview height' : 'Compact preview height'}
          >
            {isCompact ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
            <span className="hidden lg:inline">{isCompact ? 'Expand' : 'Compact'}</span>
          </button>

          {/* Pin / Unpin Preview Toggle */}
          <button
            type="button"
            onClick={() => setIsPinned((p) => !p)}
            className={`inline-flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isPinned
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-[#0A0C10] text-[#94A3B8] border-[#202634] hover:text-[#F1F5F9]'
            }`}
            title={isPinned ? 'Pinned to top while scrolling (click to unpin)' : 'Pin preview to top while scrolling'}
          >
            {isPinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isPinned ? 'Pinned' : 'Pin'}</span>
          </button>
        </div>
      </div>

      {/* Live Canvas Stage */}
      <div
        ref={containerRef}
        className={`relative w-full ${stageHeightClass} bg-[#06080D] select-none transition-[height] duration-200`}
      >
        <canvas
          ref={canvasRef}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          className="w-full h-full block cursor-crosshair"
        />

        {/* Quiet Corner Probe HUD (only on hover or quiet instruction) */}
        <div className="pointer-events-none absolute bottom-2 sm:bottom-3 left-3 sm:left-4 right-3 sm:right-4 flex items-center justify-between text-xs font-mono tabular-nums">
          {hoveredLed ? (
            <div className="inline-flex items-center gap-2 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded bg-[#0A0C10]/85 border border-[#232936] text-[#E2E8F0]">
              <span
                className="w-2.5 h-2.5 rounded-xs shrink-0 border border-white/20"
                style={{ backgroundColor: hoveredLed.hex }}
              />
              <span>LED #{hoveredLed.index + 1}</span>
              <span className="hidden sm:inline text-[#64748B]">·</span>
              <span className="hidden sm:inline text-[#94A3B8]">
                RGB({hoveredLed.rgb.r}, {hoveredLed.rgb.g}, {hoveredLed.rgb.b})
              </span>
              <span className="text-[#64748B]">·</span>
              <span className="text-amber-300">{hoveredLed.hex}</span>
            </div>
          ) : (
            <span className="hidden sm:inline text-[#64748B] bg-[#0A0C10]/65 px-2 py-0.5 rounded">
              {previewMode === 'ledstrip'
                ? 'Hover any LED on the strip to inspect live RGB output'
                : 'Hover any roofline puck to inspect live RGB output'}
            </span>
          )}

          {isStreaming && (
            <div className="inline-flex items-center gap-2 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded bg-[#0A0C10]/85 border border-emerald-500/30 text-emerald-400 ml-auto">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>LAN Live</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
