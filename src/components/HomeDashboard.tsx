import React, { useEffect, useMemo, useRef } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Lock,
  Plus,
  Power,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { isValidPrivateLanIp } from '../engine/goveeProtocol';
import { isStripAffectedBySolarBrightness } from '../engine/solarCalc';
import type {
  LightStrip,
  PreviewMode,
  RGB,
  ScenePreset,
  SolarBrightnessConfig,
} from '../types/lighting';

export interface HomeStripStatus {
  isStreaming: boolean;
  framesSent: number;
  isPoweredOn?: boolean | null;
}

interface HomeDashboardProps {
  strips: LightStrip[];
  stripStatuses: Record<string, HomeStripStatus>;
  powerBusyByStrip: Record<string, 'on' | 'off'>;
  colorsMapRef: React.MutableRefObject<Map<string, RGB[]>>;
  allPresets: ScenePreset[];
  solarBrightnessConfig?: SolarBrightnessConfig;
  solarBrightnessValue: number;
  solarPhaseLabel: string;
  onToggleStripPower: (stripId: string, on: boolean) => void;
  onPowerAllStrips: (on: boolean) => void;
  onSetStripBrightness: (stripId: string, brightness: number) => void;
  onSelectStripPreset: (stripId: string, preset: ScenePreset) => void;
  onEditStrip: (stripId: string) => void;
  onOpenSchedule: () => void;
  onManageStrips: () => void;
  lastError?: string | null;
  onClearError?: () => void;
}

/**
 * Draws a compact, real-time architectural preview of a light strip's active RGB frame
 * matching its configured preview style (house, ledstrip, strip, or grid).
 */
function drawMiniStripCanvas(
  canvas: HTMLCanvasElement,
  colors: RGB[] | undefined,
  ledCount: number,
  mode: PreviewMode,
  isOff: boolean
) {
  const rect = canvas.getBoundingClientRect();
  const targetW = Math.max(160, Math.floor(rect.width));
  const targetH = Math.max(64, Math.floor(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  if (canvas.width !== Math.floor(targetW * dpr) || canvas.height !== Math.floor(targetH * dpr)) {
    canvas.width = Math.floor(targetW * dpr);
    canvas.height = Math.floor(targetH * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  const list = colors && colors.length > 0 ? colors : [];
  const count = Math.max(1, list.length || ledCount);
  const dimFactor = isOff ? 0.24 : 1.0;

  if (mode === 'house') {
    // Deep night architectural backdrop
    const sky = ctx.createLinearGradient(0, 0, 0, targetH);
    sky.addColorStop(0, '#05070D');
    sky.addColorStop(0.68, '#0B101D');
    sky.addColorStop(1, '#111827');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, targetW, targetH);

    const padX = targetW * 0.06;
    const usableW = targetW - padX * 2;
    const baseY = targetH * 0.56;
    const groundY = targetH * 0.90;

    // Simplified roofline waypoints matching RooflinePreview
    const waypoints = [
      { x: padX, y: baseY + targetH * 0.04 },
      { x: padX + usableW * 0.14, y: baseY - targetH * 0.14 },
      { x: padX + usableW * 0.28, y: baseY + targetH * 0.04 },
      { x: padX + usableW * 0.36, y: baseY + targetH * 0.04 },
      { x: padX + usableW * 0.56, y: targetH * 0.18 },
      { x: padX + usableW * 0.76, y: baseY + targetH * 0.04 },
      { x: padX + usableW, y: baseY + targetH * 0.04 },
    ];

    // House facade polygon
    ctx.beginPath();
    ctx.moveTo(waypoints[0].x, waypoints[0].y);
    for (let i = 1; i < waypoints.length; i++) {
      ctx.lineTo(waypoints[i].x, waypoints[i].y);
    }
    ctx.lineTo(waypoints[waypoints.length - 1].x, groundY);
    ctx.lineTo(waypoints[0].x, groundY);
    ctx.closePath();
    ctx.fillStyle = '#121722';
    ctx.fill();

    // Compute evenly spaced puck positions along roofline
    const segLens: number[] = [];
    let totalLen = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      const len = Math.hypot(waypoints[i + 1].x - waypoints[i].x, waypoints[i + 1].y - waypoints[i].y);
      segLens.push(len);
      totalLen += len;
    }

    // Downsample visual pucks cleanly for compact canvas (max 42)
    const sampleCount = Math.min(count, 42);
    const pts: Array<{ x: number; y: number; color: RGB }> = [];
    for (let s = 0; s < sampleCount; s++) {
      const frac = sampleCount === 1 ? 0.5 : s / (sampleCount - 1);
      let targetDist = frac * totalLen;
      let segIdx = 0;
      while (segIdx < segLens.length - 1 && targetDist > segLens[segIdx]) {
        targetDist -= segLens[segIdx];
        segIdx++;
      }
      const segFrac = segLens[segIdx] > 0 ? targetDist / segLens[segIdx] : 0;
      const a = waypoints[segIdx];
      const b = waypoints[segIdx + 1];
      const x = a.x + (b.x - a.x) * segFrac;
      const y = a.y + (b.y - a.y) * segFrac;
      const srcIdx = Math.min(list.length - 1, Math.floor(frac * Math.max(1, list.length - 1)));
      const c = list[srcIdx] || { r: 0, g: 0, b: 0 };
      pts.push({ x, y, color: c });
    }

    // Clipped additive wall-wash glow inside facade
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(waypoints[0].x, waypoints[0].y);
    for (let i = 1; i < waypoints.length; i++) {
      ctx.lineTo(waypoints[i].x, waypoints[i].y);
    }
    ctx.lineTo(waypoints[waypoints.length - 1].x, groundY);
    ctx.lineTo(waypoints[0].x, groundY);
    ctx.closePath();
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';

    const coneLen = targetH * 0.42;
    const coneW = Math.max(10, (usableW / sampleCount) * 1.9);
    for (const pt of pts) {
      const maxC = Math.max(pt.color.r, pt.color.g, pt.color.b);
      if (maxC < 3) continue;
      const intensity = (maxC / 255) * dimFactor;
      const r = Math.round(pt.color.r);
      const g = Math.round(pt.color.g);
      const b = Math.round(pt.color.b);
      const grad = ctx.createRadialGradient(pt.x, pt.y + 2, 1, pt.x, pt.y + coneLen * 0.45, coneLen);
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.52 * intensity).toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${(0.18 * intensity).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(pt.x - 1.5, pt.y);
      ctx.lineTo(pt.x + 1.5, pt.y);
      ctx.lineTo(pt.x + coneW, pt.y + coneLen);
      ctx.lineTo(pt.x - coneW, pt.y + coneLen);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Roofline trim stroke
    ctx.strokeStyle = '#222A3A';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(waypoints[0].x - 3, waypoints[0].y);
    for (let i = 1; i < waypoints.length; i++) {
      ctx.lineTo(waypoints[i].x, waypoints[i].y);
    }
    ctx.stroke();

    // Crisp LED puck emitter cores
    for (const pt of pts) {
      const maxC = Math.max(pt.color.r, pt.color.g, pt.color.b);
      const intensity = (maxC / 255) * dimFactor;
      if (intensity > 0.02) {
        const cr = Math.min(255, Math.round(pt.color.r * dimFactor + 70 * intensity));
        const cg = Math.min(255, Math.round(pt.color.g * dimFactor + 70 * intensity));
        const cb = Math.min(255, Math.round(pt.color.b * dimFactor + 70 * intensity));
        ctx.fillStyle = `rgb(${cr}, ${cg}, ${cb})`;
      } else {
        ctx.fillStyle = '#283042';
      }
      ctx.beginPath();
      ctx.arc(pt.x, pt.y + 1, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Ground horizon line
    ctx.fillStyle = '#07090F';
    ctx.fillRect(0, groundY, targetW, targetH - groundY);
  } else if (mode === 'grid') {
    ctx.fillStyle = '#07090F';
    ctx.fillRect(0, 0, targetW, targetH);

    const sampleCount = Math.min(count, 48);
    const cols = Math.max(6, Math.min(16, Math.ceil(Math.sqrt(sampleCount * (targetW / targetH)))));
    const rows = Math.max(1, Math.ceil(sampleCount / cols));
    const padX = 16;
    const padY = 12;
    const cellW = (targetW - padX * 2) / cols;
    const cellH = (targetH - padY * 2) / rows;
    const radius = Math.max(2.6, Math.min(cellW, cellH) * 0.28);

    for (let i = 0; i < sampleCount; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = padX + col * cellW + cellW / 2;
      const cy = padY + row * cellH + cellH / 2;
      const srcIdx = Math.min(list.length - 1, Math.floor((i / Math.max(1, sampleCount - 1)) * Math.max(1, list.length - 1)));
      const c = list[srcIdx] || { r: 0, g: 0, b: 0 };
      const maxC = Math.max(c.r, c.g, c.b);
      const intensity = (maxC / 255) * dimFactor;

      if (intensity > 0.02) {
        const glow = ctx.createRadialGradient(cx, cy, 0.5, cx, cy, radius * 2.8);
        glow.addColorStop(0, `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${(0.55 * intensity).toFixed(3)})`);
        glow.addColorStop(1, `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 2.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgb(${Math.round(c.r * dimFactor)}, ${Math.round(c.g * dimFactor)}, ${Math.round(c.b * dimFactor)})`;
      } else {
        ctx.fillStyle = '#1E2534';
      }
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (mode === 'strip') {
    // Linear architectural eave wash
    ctx.fillStyle = '#07090F';
    ctx.fillRect(0, 0, targetW, targetH);

    const padX = 16;
    const usableW = targetW - padX * 2;
    const railY = targetH * 0.22;
    const wallH = targetH * 0.70;

    const wallGrad = ctx.createLinearGradient(0, railY, 0, railY + wallH);
    wallGrad.addColorStop(0, '#131824');
    wallGrad.addColorStop(1, '#090C12');
    ctx.fillStyle = wallGrad;
    ctx.fillRect(padX - 4, railY, usableW + 8, wallH);

    const sampleCount = Math.min(count, 40);
    const step = usableW / Math.max(1, sampleCount - 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(padX - 4, railY, usableW + 8, wallH);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < sampleCount; i++) {
      const x = sampleCount === 1 ? targetW / 2 : padX + i * step;
      const srcIdx = Math.min(list.length - 1, Math.floor((i / Math.max(1, sampleCount - 1)) * Math.max(1, list.length - 1)));
      const c = list[srcIdx] || { r: 0, g: 0, b: 0 };
      const maxC = Math.max(c.r, c.g, c.b);
      if (maxC < 3) continue;
      const intensity = (maxC / 255) * dimFactor;
      const r = Math.round(c.r);
      const g = Math.round(c.g);
      const b = Math.round(c.b);
      const spread = Math.max(12, step * 1.9);
      const grad = ctx.createRadialGradient(x, railY + 2, 1, x, railY + wallH * 0.4, wallH * 0.92);
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.52 * intensity).toFixed(3)})`);
      grad.addColorStop(0.6, `rgba(${r}, ${g}, ${b}, ${(0.16 * intensity).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(x - 2, railY);
      ctx.lineTo(x + 2, railY);
      ctx.lineTo(x + spread, railY + wallH);
      ctx.lineTo(x - spread, railY + wallH);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    ctx.fillStyle = '#222A3A';
    ctx.fillRect(padX - 4, railY - 3, usableW + 8, 3);
  } else {
    // Diffused RGBIC LED Strip ribbon with soft wall ambient bloom
    ctx.fillStyle = '#07090F';
    ctx.fillRect(0, 0, targetW, targetH);

    const padX = 18;
    const usableW = Math.max(40, targetW - padX * 2);
    const midY = targetH * 0.5;
    const ribbonH = 12;
    const sampleCount = Math.min(count, 44);
    const step = usableW / Math.max(1, sampleCount - 1);

    // Ambient wall glow behind ribbon
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < sampleCount; i++) {
      const x = sampleCount === 1 ? targetW / 2 : padX + i * step;
      const srcIdx = Math.min(list.length - 1, Math.floor((i / Math.max(1, sampleCount - 1)) * Math.max(1, list.length - 1)));
      const c = list[srcIdx] || { r: 0, g: 0, b: 0 };
      const maxC = Math.max(c.r, c.g, c.b);
      if (maxC < 3) continue;
      const intensity = (maxC / 255) * dimFactor;
      const glowR = Math.max(22, targetH * 0.46);
      const grad = ctx.createRadialGradient(x, midY, 1, x, midY, glowR);
      grad.addColorStop(0, `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${(0.36 * intensity).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, midY, glowR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Aluminum diffuser channel
    ctx.fillStyle = '#151A25';
    ctx.strokeStyle = '#263044';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(padX - 4, midY - ribbonH / 2, usableW + 8, ribbonH, ribbonH / 2);
    ctx.fill();
    ctx.stroke();

    // Continuous glowing color gradient ribbon
    const ribbonGrad = ctx.createLinearGradient(padX, 0, padX + usableW, 0);
    for (let i = 0; i < sampleCount; i++) {
      const stop = sampleCount === 1 ? 0.5 : i / (sampleCount - 1);
      const srcIdx = Math.min(list.length - 1, Math.floor(stop * Math.max(1, list.length - 1)));
      const c = list[srcIdx] || { r: 0, g: 0, b: 0 };
      const r = Math.round(c.r * dimFactor);
      const g = Math.round(c.g * dimFactor);
      const b = Math.round(c.b * dimFactor);
      ribbonGrad.addColorStop(stop, `rgb(${r}, ${g}, ${b})`);
    }
    ctx.fillStyle = ribbonGrad;
    ctx.beginPath();
    ctx.roundRect(padX - 1.5, midY - (ribbonH - 5) / 2, usableW + 3, ribbonH - 5, (ribbonH - 5) / 2);
    ctx.fill();
  }

  ctx.restore();
}

export const HomeDashboard: React.FC<HomeDashboardProps> = ({
  strips,
  stripStatuses,
  powerBusyByStrip,
  colorsMapRef,
  allPresets,
  solarBrightnessConfig,
  solarBrightnessValue,
  solarPhaseLabel,
  onToggleStripPower,
  onPowerAllStrips,
  onSetStripBrightness,
  onSelectStripPreset,
  onEditStrip,
  onOpenSchedule,
  onManageStrips,
  lastError,
  onClearError,
}) => {
  const canvasMapRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const stripsMetaRef = useRef(strips);
  const statusesRef = useRef(stripStatuses);

  const groupedPresets = useMemo(() => {
    const order: ScenePreset['category'][] = [
      'Combo',
      'Custom',
      'Signature',
      'Architectural',
      'Seasonal',
    ];
    const groups = new Map<string, ScenePreset[]>();
    for (const cat of order) groups.set(cat, []);
    for (const preset of allPresets) {
      const bucket = groups.get(preset.category) || [];
      bucket.push(preset);
      groups.set(preset.category, bucket);
    }
    return Array.from(groups.entries()).filter(([, items]) => items.length > 0);
  }, [allPresets]);

  useEffect(() => {
    stripsMetaRef.current = strips;
  }, [strips]);

  useEffect(() => {
    statusesRef.current = stripStatuses;
  }, [stripStatuses]);

  // Single shared 60fps canvas animation loop for all miniaturized strip previews
  useEffect(() => {
    let rafId = 0;

    const renderAll = () => {
      const currentStrips = stripsMetaRef.current;
      const currentStatuses = statusesRef.current;
      for (const strip of currentStrips) {
        const canvas = canvasMapRef.current.get(strip.id);
        if (!canvas) continue;
        const st = currentStatuses[strip.id];
        const isPoweredOn = st?.isStreaming ? true : (st?.isPoweredOn ?? null);
        const mode: PreviewMode = strip.previewSettings?.mode || 'house';
        drawMiniStripCanvas(
          canvas,
          colorsMapRef.current.get(strip.id),
          strip.device.ledCount,
          mode,
          isPoweredOn === false
        );
      }
      rafId = requestAnimationFrame(renderAll);
    };

    rafId = requestAnimationFrame(renderAll);
    return () => cancelAnimationFrame(rafId);
  }, [colorsMapRef]);

  const onCount = strips.filter((s) => {
    const st = stripStatuses[s.id];
    return st?.isStreaming || st?.isPoweredOn === true;
  }).length;

  const anyPowerBusy = Object.keys(powerBusyByStrip).length > 0;
  const gridColsClass =
    strips.length <= 1
      ? 'grid-cols-1 max-w-2xl'
      : strips.length === 2
        ? 'grid-cols-1 md:grid-cols-2'
        : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';

  return (
    <div className="flex flex-col gap-5 pb-6">
      {/* Clean Page Header & Quick Group Actions */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            Your Lights
          </h1>
          <p className="mt-0.5 text-xs sm:text-sm text-[#94A3B8] tabular-nums">
            <span>
              {strips.length} {strips.length === 1 ? 'light strip' : 'light strips'}
            </span>
            <span aria-hidden="true" className="mx-1.5 text-[#475569]">
              ·
            </span>
            <span>{onCount} on</span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {strips.length >= 2 && (
            <>
              <button
                type="button"
                disabled={anyPowerBusy}
                onClick={() => onPowerAllStrips(false)}
                className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-xl bg-[#151A25] hover:bg-[#1C2333] active:scale-[0.98] text-[#CBD5E1] hover:text-[#F8FAFC] border border-[#252D3D] transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Power className="w-4 h-4 text-[#94A3B8]" />
                <span>All Off</span>
              </button>
              <button
                type="button"
                disabled={anyPowerBusy}
                onClick={() => onPowerAllStrips(true)}
                className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-[0.98] text-emerald-300 border border-emerald-500/35 transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Power className="w-4 h-4 text-emerald-400" />
                <span>All On</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onManageStrips}
            className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-xl bg-[#151A25] hover:bg-[#1C2333] active:scale-[0.98] text-[#E2E8F0] border border-[#252D3D] transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4 text-amber-400" />
            <span>{strips.length >= 2 ? 'Manage' : 'Add Light'}</span>
          </button>
        </div>
      </div>

      {lastError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs sm:text-sm text-rose-200"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate">{lastError}</span>
          </span>
          {onClearError && (
            <button
              type="button"
              onClick={onClearError}
              aria-label="Dismiss error"
              className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg text-rose-300 hover:text-rose-100 hover:bg-rose-500/15 transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Responsive Light Strip Cards */}
      <div className={`grid ${gridColsClass} gap-4 sm:gap-5`}>
        {strips.map((strip) => {
          const st = stripStatuses[strip.id];
          const isStreaming = Boolean(st?.isStreaming);
          const isPoweredOn = isStreaming ? true : (st?.isPoweredOn ?? null);
          const busy = powerBusyByStrip[strip.id] || null;
          const hasValidIp = isValidPrivateLanIp(strip.device.ip);

          const activePreset = strip.activePresetId
            ? allPresets.find((p) => p.id === strip.activePresetId) || null
            : null;
          const isCombo = Boolean(
            activePreset &&
              Array.isArray(activePreset.comboPresetIds) &&
              activePreset.comboPresetIds.length >= 2
          );
          const sceneName = activePreset?.name || 'Custom Scene';

          const isSolarControlled = isStripAffectedBySolarBrightness(
            strip.id,
            solarBrightnessConfig
          );
          const effectiveBrightness = isSolarControlled
            ? solarBrightnessValue
            : strip.masterBrightness;
          const brightnessDisabled = isSolarControlled || isCombo;
          const sliderPercent = Math.max(
            0,
            Math.min(100, ((effectiveBrightness - 5) / 95) * 100)
          );

          const statusText =
            busy === 'on'
              ? 'Turning on…'
              : busy === 'off'
                ? 'Turning off…'
                : isPoweredOn === true
                  ? 'On'
                  : isPoweredOn === false
                    ? 'Off'
                    : hasValidIp
                      ? 'Ready'
                      : 'IP not set';

          return (
            <article
              key={strip.id}
              className={`flex flex-col rounded-2xl border bg-[#10141D] overflow-hidden transition-colors ${
                isPoweredOn === true
                  ? 'border-[#2B3549]'
                  : 'border-[#1C2230]'
              }`}
            >
              {/* Miniaturized Live Effect Preview */}
              <div className="relative w-full h-[82px] sm:h-[92px] bg-[#07090F] border-b border-[#1A202D]">
                <canvas
                  ref={(el) => {
                    if (el) {
                      canvasMapRef.current.set(strip.id, el);
                    } else {
                      canvasMapRef.current.delete(strip.id);
                    }
                  }}
                  aria-label={`Live preview of ${strip.name}`}
                  className="w-full h-full block"
                />
              </div>

              {/* Card Controls Body */}
              <div className="p-4 sm:p-5 flex flex-col gap-4">
                {/* Title + Quick Large On/Off Toggle */}
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="font-display text-base sm:text-lg font-semibold text-[#F8FAFC] truncate">
                      {strip.name}
                    </h2>
                    <div className="mt-0.5 text-xs text-[#94A3B8] truncate">
                      <span>{sceneName}</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#475569]">
                        ·
                      </span>
                      <span
                        className={
                          isPoweredOn === true
                            ? 'text-emerald-400 font-medium'
                            : 'text-[#94A3B8]'
                        }
                      >
                        {statusText}
                      </span>
                    </div>
                  </div>

                  {/* Primary Thumb-Friendly Power Button (>= 48px touch target) */}
                  <button
                    type="button"
                    disabled={busy !== null}
                    aria-pressed={isPoweredOn === true}
                    aria-label={
                      isPoweredOn === true
                        ? `Turn ${strip.name} off`
                        : `Turn ${strip.name} on`
                    }
                    onClick={() => onToggleStripPower(strip.id, isPoweredOn !== true)}
                    className={`min-h-[48px] min-w-[92px] px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold rounded-xl border transition-all active:scale-[0.97] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-amber-500 focus-visible:outline-offset-2 ${
                      isPoweredOn === true
                        ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border-emerald-500/50'
                        : 'bg-[#181F2E] hover:bg-[#20293C] text-[#E2E8F0] border-[#2B354A]'
                    }`}
                  >
                    <Power
                      className={`w-4 h-4 ${
                        isPoweredOn === true ? 'text-emerald-400' : 'text-[#94A3B8]'
                      }`}
                    />
                    <span>
                      {busy === 'on'
                        ? 'On…'
                        : busy === 'off'
                          ? 'Off…'
                          : isPoweredOn === true
                            ? 'On'
                            : 'Off'}
                    </span>
                  </button>
                </div>

                {/* Touch-Friendly Brightness Control */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    {isSolarControlled ? (
                      <button
                        type="button"
                        onClick={onOpenSchedule}
                        className="inline-flex items-center gap-1.5 font-medium text-amber-300 hover:text-amber-200 transition-colors cursor-pointer"
                        title={`Solar Adaptive Brightness active (${solarPhaseLabel})`}
                      >
                        <Sun className="w-3.5 h-3.5" />
                        <span>Solar Brightness</span>
                      </button>
                    ) : isCombo ? (
                      <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
                        <Lock className="w-3.5 h-3.5 text-amber-400" />
                        <span>Rotation Brightness</span>
                      </span>
                    ) : (
                      <label
                        htmlFor={`home-brightness-${strip.id}`}
                        className="text-[#94A3B8] font-medium"
                      >
                        Brightness
                      </label>
                    )}

                    <span
                      className={`font-mono tabular-nums text-xs sm:text-sm font-medium ${
                        isSolarControlled ? 'text-amber-300' : 'text-[#E2E8F0]'
                      }`}
                    >
                      {effectiveBrightness}%
                    </span>
                  </div>

                  {/* Custom Filled Track + 44px Touch Hitbox Range Input */}
                  <div className="relative flex items-center h-11">
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute left-0 right-0 h-2.5 rounded-full overflow-hidden bg-[#1D2433] ${
                        brightnessDisabled ? 'opacity-50' : ''
                      }`}
                    >
                      <div
                        className={`h-full rounded-full ${
                          isPoweredOn === false
                            ? 'bg-[#475569]'
                            : 'bg-amber-500'
                        }`}
                        style={{ width: `${sliderPercent}%` }}
                      />
                    </div>
                    <input
                      id={`home-brightness-${strip.id}`}
                      type="range"
                      min={5}
                      max={100}
                      step={1}
                      value={effectiveBrightness}
                      disabled={brightnessDisabled}
                      aria-label={`Brightness for ${strip.name}`}
                      onChange={(e) => {
                        if (!brightnessDisabled) {
                          onSetStripBrightness(strip.id, Number(e.target.value));
                        }
                      }}
                      className={`touch-brightness-slider relative z-10 w-full ${
                        brightnessDisabled ? 'opacity-50 cursor-not-allowed' : ''
                      }`}
                    />
                  </div>
                </div>

                {/* Minimal Preset Selector + Live Edit Row */}
                <div className="flex flex-col gap-2.5">
                  <div className="relative">
                    <Sparkles
                      aria-hidden="true"
                      className="w-4 h-4 text-amber-400/90 pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2"
                    />
                    <select
                      id={`home-preset-${strip.id}`}
                      aria-label={`Select preset for ${strip.name}`}
                      value={activePreset ? activePreset.id : '__custom__'}
                      onChange={(e) => {
                        const chosen = allPresets.find((p) => p.id === e.target.value);
                        if (chosen) {
                          onSelectStripPreset(strip.id, chosen);
                        }
                      }}
                      className="min-h-[44px] w-full appearance-none pl-10 pr-9 py-2 text-sm font-medium rounded-xl bg-[#0D1119] hover:bg-[#131825] text-[#F1F5F9] border border-[#222B3E] hover:border-[#303D57] focus:outline-none focus-visible:outline-2 focus-visible:outline-amber-500 focus-visible:outline-offset-2 transition-colors cursor-pointer truncate"
                    >
                      {!activePreset && (
                        <option value="__custom__" disabled>
                          Custom Scene
                        </option>
                      )}
                      {groupedPresets.map(([category, items]) => (
                        <optgroup key={category} label={category}>
                          {items.map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <ChevronDown
                      aria-hidden="true"
                      className="w-4 h-4 text-[#64748B] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2"
                    />
                  </div>

                  {/* Live Edit Action Button (>= 44px touch target) */}
                  <button
                    type="button"
                    onClick={() => onEditStrip(strip.id)}
                    className="min-h-[46px] w-full px-4 py-2.5 inline-flex items-center justify-between text-sm font-medium rounded-xl bg-[#161C29] hover:bg-[#1E2638] active:scale-[0.99] text-[#F1F5F9] border border-[#242E42] hover:border-[#32405B] transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500 focus-visible:outline-offset-2"
                  >
                    <span className="inline-flex items-center gap-2">
                      <SlidersHorizontal className="w-4 h-4 text-amber-400" />
                      <span>Live Edit</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-[#64748B]" />
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};
