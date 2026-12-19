import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Pin, PinOff, Play, Settings, Square } from 'lucide-react';
import {
  computeSolarSkyFromAnchors,
  formatClockTime,
  getSolarSkyAnchors,
  type SolarSkyAnchors,
  type SolarSkyState,
} from '../engine/solarCalc';
import type { PreviewSkyMode, RGB, SolarLocation, StripPreviewSettings } from '../types/lighting';

interface RooflinePreviewProps {
  colorsRef: React.MutableRefObject<RGB[]>;
  ledCount: number;
  previewSettings: StripPreviewSettings;
  onUpdatePreviewSettings: (patch: Partial<StripPreviewSettings>) => void;
  location: SolarLocation;
  kitLabel?: string;
  activeLayerCount?: number;
  isStreaming?: boolean;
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

type RgbTuple = [number, number, number];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = clamp01(t);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function lerpRgb3(night: RgbTuple, twilight: RgbTuple, day: RgbTuple, daylight: number): RgbTuple {
  const d = clamp01(daylight);
  return d <= 0.5 ? lerpRgb(night, twilight, d * 2) : lerpRgb(twilight, day, (d - 0.5) * 2);
}

function rgbCss(c: RgbTuple, alpha = 1): string {
  return alpha >= 1
    ? `rgb(${c[0]}, ${c[1]}, ${c[2]})`
    : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha.toFixed(3)})`;
}

function resolveManualSkyState(skyMode: Exclude<PreviewSkyMode, 'auto'>): SolarSkyState {
  if (skyMode === 'day') {
    return {
      daylight: 1,
      twilightGlow: 0,
      twilightSide: 'left',
      celestialBody: 'sun',
      celestialProgress: 0.5,
      phase: 'day',
      sunriseMs: null,
      sunsetMs: null,
    };
  }
  if (skyMode === 'dusk') {
    return {
      daylight: 0.44,
      twilightGlow: 0.94,
      twilightSide: 'right',
      celestialBody: 'sun',
      celestialProgress: 0.91,
      phase: 'sunset',
      sunriseMs: null,
      sunsetMs: null,
    };
  }
  return {
    daylight: 0,
    twilightGlow: 0,
    twilightSide: 'right',
    celestialBody: 'moon',
    celestialProgress: 0.5,
    phase: 'night',
    sunriseMs: null,
    sunsetMs: null,
  };
}

function drawSkyAndCelestialBody(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  skyBottomY: number,
  skyState: SolarSkyState,
  nowPerfMs: number,
  showCelestialBody: boolean
) {
  const { daylight, twilightGlow, twilightSide, celestialBody, celestialProgress } = skyState;

  // Sky vertical gradient smoothly transitioning Night -> Sunrise/Sunset -> Day
  const topColor = lerpRgb3([4, 6, 12], [20, 29, 56], [28, 86, 152], daylight);
  const midColor = lerpRgb3(
    [10, 15, 27],
    twilightSide === 'left' ? [68, 56, 88] : [64, 48, 84],
    [70, 134, 196],
    daylight
  );
  const horizonColor = lerpRgb3(
    [16, 24, 40],
    twilightSide === 'left' ? [214, 134, 82] : [206, 102, 66],
    [138, 188, 226],
    daylight
  );

  const sky = ctx.createLinearGradient(0, 0, 0, skyBottomY);
  sky.addColorStop(0, rgbCss(topColor));
  sky.addColorStop(0.56, rgbCss(midColor));
  sky.addColorStop(1, rgbCss(horizonColor));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, skyBottomY);

  // Directional sunrise (left) / sunset (right) atmospheric horizon bloom
  if (twilightGlow > 0.02) {
    const glowX = twilightSide === 'left' ? w * 0.14 : w * 0.86;
    const glowY = skyBottomY * 0.84;
    const glowR = Math.max(w * 0.52, skyBottomY * 1.1);
    const bloom = ctx.createRadialGradient(glowX, glowY, 2, glowX, glowY, glowR);
    const coreRgb: RgbTuple = twilightSide === 'left' ? [255, 182, 112] : [255, 128, 76];
    const outerRgb: RgbTuple = twilightSide === 'left' ? [232, 132, 108] : [188, 78, 116];
    bloom.addColorStop(0, rgbCss(coreRgb, 0.42 * twilightGlow));
    bloom.addColorStop(0.42, rgbCss(outerRgb, 0.2 * twilightGlow));
    bloom.addColorStop(1, rgbCss(outerRgb, 0));
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, w, skyBottomY);
  }

  // Twinkling night stars (fade out naturally through dawn, fade in through dusk)
  const starVisibility = clamp01(1 - daylight * 2.1);
  if (starVisibility > 0.01) {
    const tSec = nowPerfMs * 0.001;
    for (let s = 0; s < 42; s++) {
      const sx = ((s * 197.3) % 1) * w;
      const sy = ((s * 89.7) % 1) * (skyBottomY * 0.56);
      const sr = s % 6 === 0 ? 1.35 : s % 3 === 0 ? 0.95 : 0.65;
      const twinkle = 0.65 + 0.35 * Math.sin(tSec * (0.9 + (s % 5) * 0.32) + s * 2.1);
      const alpha = starVisibility * (0.18 + (s % 4) * 0.08) * twinkle;
      ctx.fillStyle = `rgba(226, 236, 250, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Animated Sun or Moon moving smoothly left -> right across the sky
  if (showCelestialBody) {
    const p = clamp01(celestialProgress);
    const arcLeftX = w * 0.06;
    const arcRightX = w * 0.94;
    const cx = arcLeftX + (arcRightX - arcLeftX) * p;
    const horizonY = h * 0.46;
    const peakY = Math.max(18, h * 0.11);
    const arcLift = Math.sin(Math.PI * p);
    const cy = horizonY - (horizonY - peakY) * Math.pow(arcLift, 0.78);
    const edgeFade = Math.min(1, p / 0.035, (1 - p) / 0.035);
    const bodyRadius = Math.max(7.5, Math.min(15, h * 0.048));

    if (edgeFade > 0.01) {
      ctx.save();
      ctx.globalAlpha = edgeFade;

      if (celestialBody === 'sun') {
        // Warm horizon reddening when sun is low near sunrise/sunset
        const lowFactor = 1 - Math.pow(arcLift, 0.65);
        const haloRadius = bodyRadius * (4.4 + lowFactor * 1.4);
        const outerHalo = ctx.createRadialGradient(cx, cy, bodyRadius * 0.4, cx, cy, haloRadius);
        const haloCore = lerpRgb([255, 245, 200], [255, 168, 92], lowFactor);
        const haloMid = lerpRgb([255, 224, 148], [244, 114, 68], lowFactor);
        outerHalo.addColorStop(0, rgbCss(haloCore, 0.58));
        outerHalo.addColorStop(0.35, rgbCss(haloMid, 0.24));
        outerHalo.addColorStop(1, rgbCss(haloMid, 0));
        ctx.fillStyle = outerHalo;
        ctx.beginPath();
        ctx.arc(cx, cy, haloRadius, 0, Math.PI * 2);
        ctx.fill();

        // Crisp luminous sun disc
        const discGrad = ctx.createRadialGradient(
          cx - bodyRadius * 0.2,
          cy - bodyRadius * 0.2,
          bodyRadius * 0.1,
          cx,
          cy,
          bodyRadius
        );
        const discInner = lerpRgb([255, 253, 236], [255, 224, 168], lowFactor);
        const discOuter = lerpRgb([253, 224, 128], [250, 142, 72], lowFactor);
        discGrad.addColorStop(0, rgbCss(discInner));
        discGrad.addColorStop(0.78, rgbCss(discOuter));
        discGrad.addColorStop(1, rgbCss(discOuter, 0.92));
        ctx.fillStyle = discGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, bodyRadius, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Soft lunar atmospheric glow
        const haloRadius = bodyRadius * 3.8;
        const lunarHalo = ctx.createRadialGradient(cx, cy, bodyRadius * 0.5, cx, cy, haloRadius);
        lunarHalo.addColorStop(0, 'rgba(204, 220, 246, 0.30)');
        lunarHalo.addColorStop(0.42, 'rgba(148, 178, 224, 0.11)');
        lunarHalo.addColorStop(1, 'rgba(148, 178, 224, 0)');
        ctx.fillStyle = lunarHalo;
        ctx.beginPath();
        ctx.arc(cx, cy, haloRadius, 0, Math.PI * 2);
        ctx.fill();

        // Clean silver moon disc with subtle surface maria shading
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, bodyRadius * 0.92, 0, Math.PI * 2);
        ctx.clip();

        const moonGrad = ctx.createRadialGradient(
          cx - bodyRadius * 0.28,
          cy - bodyRadius * 0.28,
          bodyRadius * 0.12,
          cx,
          cy,
          bodyRadius
        );
        moonGrad.addColorStop(0, '#F4F7FC');
        moonGrad.addColorStop(0.7, '#D4DFEE');
        moonGrad.addColorStop(1, '#AAB9D0');
        ctx.fillStyle = moonGrad;
        ctx.fillRect(cx - bodyRadius, cy - bodyRadius, bodyRadius * 2, bodyRadius * 2);

        // Delicate architectural craters
        ctx.fillStyle = 'rgba(110, 128, 158, 0.22)';
        ctx.beginPath();
        ctx.arc(cx - bodyRadius * 0.24, cy - bodyRadius * 0.1, bodyRadius * 0.25, 0, Math.PI * 2);
        ctx.arc(cx + bodyRadius * 0.26, cy + bodyRadius * 0.18, bodyRadius * 0.2, 0, Math.PI * 2);
        ctx.arc(cx + bodyRadius * 0.08, cy - bodyRadius * 0.34, bodyRadius * 0.14, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();
    }
  }
}

function drawHouseBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  skyState: SolarSkyState,
  nowPerfMs: number
) {
  const padX = w * 0.08;
  const usableW = w - padX * 2;
  const baseLineY = h * 0.54;
  const groundY = h * 0.87;
  const { daylight, twilightGlow } = skyState;

  // Sky, stars, horizon sunrise/sunset bloom, and moving sun/moon behind the house
  drawSkyAndCelestialBody(ctx, w, h, groundY, skyState, nowPerfMs, true);

  // Ground plane / lawn smoothly transitioning from dark night to twilight to daylight
  const groundTop = lerpRgb3([8, 11, 16], [19, 25, 34], [38, 56, 44], daylight);
  const groundBot = lerpRgb3([5, 7, 10], [11, 14, 20], [26, 40, 31], daylight);
  const groundGrad = ctx.createLinearGradient(0, groundY, 0, h);
  groundGrad.addColorStop(0, rgbCss(groundTop));
  groundGrad.addColorStop(1, rgbCss(groundBot));
  ctx.fillStyle = groundGrad;
  ctx.fillRect(0, groundY, w, h - groundY);

  // House facade polygons (smoothly lit architectural siding)
  const wallFill = rgbCss(lerpRgb3([18, 22, 32], [38, 41, 58], [76, 89, 109], daylight));
  const wallShade = rgbCss(lerpRgb3([14, 18, 27], [30, 33, 48], [62, 74, 92], daylight));
  const roofFill = rgbCss(lerpRgb3([9, 12, 18], [20, 23, 35], [36, 44, 57], daylight));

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

  // Subtle warm sunrise/sunset rim bounce across siding during twilight
  if (twilightGlow > 0.05) {
    ctx.save();
    traceHouseWallPath(ctx, w, h);
    ctx.clip();
    const tint =
      skyState.twilightSide === 'left'
        ? `rgba(246, 168, 102, ${(0.08 * twilightGlow).toFixed(3)})`
        : `rgba(232, 118, 86, ${(0.09 * twilightGlow).toFixed(3)})`;
    ctx.fillStyle = tint;
    ctx.fillRect(padX, h * 0.18, usableW, groundY - h * 0.18);
    ctx.restore();
  }

  // Subtle horizontal siding lines for architectural depth
  ctx.strokeStyle = `rgba(255, 255, 255, ${lerpNum(0.025, 0.065, daylight).toFixed(3)})`;
  ctx.lineWidth = 1;
  for (let y = h * 0.25; y < groundY; y += 9) {
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(padX + usableW, y);
    ctx.stroke();
  }

  // Architectural trim & roof overhang fascia
  ctx.strokeStyle = rgbCss(lerpRgb3([30, 37, 52], [56, 62, 82], [116, 130, 152], daylight));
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

  // Roof cap silhouette slightly above eaves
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

  // Architectural details: Garage door, entry door, windows
  const garageX = padX + usableW * 0.04;
  const garageW = usableW * 0.21;
  const garageH = (groundY - (baseLineY + h * 0.04)) * 0.72;
  ctx.fillStyle = rgbCss(lerpRgb3([11, 14, 20], [24, 28, 40], [52, 62, 78], daylight));
  ctx.fillRect(garageX, groundY - garageH, garageW, garageH);
  ctx.strokeStyle = `rgba(255,255,255,${lerpNum(0.05, 0.12, daylight).toFixed(3)})`;
  ctx.lineWidth = 1;
  for (let r = 1; r <= 3; r++) {
    const gy = groundY - garageH + (garageH / 4) * r;
    ctx.beginPath();
    ctx.moveTo(garageX, gy);
    ctx.lineTo(garageX + garageW, gy);
    ctx.stroke();
  }

  // Windows: warm interior glow at night/dusk, subtle sky reflection during daytime
  const windowFrame = rgbCss(lerpRgb3([30, 37, 52], [48, 56, 74], [96, 110, 130], daylight));
  const drawWindow = (wx: number, wy: number, ww: number, wh: number, warmGlow: number) => {
    const nightWeight = clamp01(1 - daylight * 1.35);
    const dayWeight = clamp01((daylight - 0.25) / 0.75);
    ctx.fillStyle = rgbCss(lerpRgb([10, 14, 22], [116, 152, 186], dayWeight * 0.6));
    ctx.fillRect(wx, wy, ww, wh);
    if (nightWeight > 0.02) {
      ctx.fillStyle = `rgba(245, 190, 110, ${(warmGlow * nightWeight).toFixed(3)})`;
      ctx.fillRect(wx, wy, ww, wh);
    }
    ctx.strokeStyle = windowFrame;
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
  drawWindow(padX + usableW * 0.515, h * 0.37, usableW * 0.09, h * 0.14, 0.16);
  // Lower central front door & flanking windows
  ctx.fillStyle = rgbCss(lerpRgb3([13, 16, 24], [26, 29, 40], [46, 52, 66], daylight));
  ctx.fillRect(padX + usableW * 0.535, groundY - h * 0.20, usableW * 0.055, h * 0.20);
  drawWindow(padX + usableW * 0.41, groundY - h * 0.18, usableW * 0.08, h * 0.11, 0.18);
  drawWindow(padX + usableW * 0.635, groundY - h * 0.18, usableW * 0.08, h * 0.11, 0.12);
  // Right wing window
  drawWindow(padX + usableW * 0.835, groundY - h * 0.18, usableW * 0.10, h * 0.11, 0.15);

  // Crisp ground horizon divider
  ctx.strokeStyle = `rgba(255,255,255,${lerpNum(0.06, 0.14, daylight).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, groundY);
  ctx.lineTo(w, groundY);
  ctx.stroke();
}

export const RooflinePreview: React.FC<RooflinePreviewProps> = ({
  colorsRef,
  ledCount,
  previewSettings,
  onUpdatePreviewSettings,
  location,
  kitLabel,
}) => {
  const { mode: previewMode, beamThrow, isCompact, isPinned } = previewSettings;
  const skyMode: PreviewSkyMode = previewSettings.skyMode || 'auto';
  const [showSettings, setShowSettings] = useState(false);
  const [isSimulatingCycle, setIsSimulatingCycle] = useState(false);
  const [simHudLabel, setSimHudLabel] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ledPointsRef = useRef<LedPoint[]>([]);
  const solarAnchorsRef = useRef<SolarSkyAnchors | null>(null);
  const simStartPerfRef = useRef<number>(0);
  const simBaseMsRef = useRef<number>(0);
  const lastSimHudUpdateRef = useRef<number>(0);
  const [hoveredLed, setHoveredLed] = useState<{
    index: number;
    rgb: RGB;
    hex: string;
  } | null>(null);
  const hoverIndexRef = useRef<number | null>(null);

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
      const nowPerfMs = performance.now();

      // Resolve current solar sky state (live location sunrise/sunset, 24h demo cycle, or manual override)
      let skyState: SolarSkyState;
      if (skyMode === 'auto' || isSimulatingCycle) {
        const realNow = new Date();
        const realDateKey = `${realNow.getFullYear()}-${realNow.getMonth() + 1}-${realNow.getDate()}`;
        let anchors = solarAnchorsRef.current;
        if (
          !anchors ||
          anchors.dateKey !== realDateKey ||
          anchors.latitude !== location.latitude ||
          anchors.longitude !== location.longitude
        ) {
          anchors = getSolarSkyAnchors(realNow, location);
          solarAnchorsRef.current = anchors;
        }

        let effectiveMs = realNow.getTime();
        if (isSimulatingCycle) {
          const cycleDurationMs = 18000; // Full 24h sunrise-to-sunrise cycle in 18 seconds
          const elapsed = (nowPerfMs - simStartPerfRef.current) % cycleDurationMs;
          const dayStartMs = new Date(
            realNow.getFullYear(),
            realNow.getMonth(),
            realNow.getDate(),
            0,
            0,
            0,
            0
          ).getTime();
          const offsetFromMidnight =
            ((simBaseMsRef.current - dayStartMs) + (elapsed / cycleDurationMs) * 86400000) % 86400000;
          effectiveMs = dayStartMs + (offsetFromMidnight < 0 ? offsetFromMidnight + 86400000 : offsetFromMidnight);
        }

        skyState = computeSolarSkyFromAnchors(effectiveMs, anchors);

        if (isSimulatingCycle && nowPerfMs - lastSimHudUpdateRef.current > 120) {
          lastSimHudUpdateRef.current = nowPerfMs;
          const phaseText =
            skyState.phase === 'sunrise'
              ? 'Sunrise'
              : skyState.phase === 'sunset'
                ? 'Sunset'
                : skyState.phase === 'day'
                  ? 'Day'
                  : 'Night';
          setSimHudLabel(`${formatClockTime(new Date(effectiveMs))} · ${phaseText}`);
        }
      } else {
        skyState = resolveManualSkyState(skyMode);
      }

      // Gently temper wall-wash contrast in full daylight while keeping LEDs vivid & readable
      const wallWashDayScale = lerpNum(1.0, 0.62, skyState.daylight);

      if (previewMode === 'house') {
        drawHouseBackdrop(ctx, targetW, targetH, skyState, nowPerfMs);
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
          const alphaNorm = (1 / Math.pow(overlapFactor, 0.35)) * wallWashDayScale;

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
        // Linear Architectural Eave Strip view with matching solar sky & wall lighting
        const padX = 36;
        const barY = targetH * 0.26;
        const usableW = targetW - padX * 2;
        const wallH = targetH * 0.64;

        drawSkyAndCelestialBody(ctx, targetW, targetH, targetH, skyState, nowPerfMs, false);

        // Backing architectural wall surface
        const wallTop = lerpRgb3([18, 22, 32], [38, 41, 58], [76, 89, 109], skyState.daylight);
        const wallBot = lerpRgb3([9, 12, 18], [22, 25, 36], [48, 58, 72], skyState.daylight);
        const wallGrad = ctx.createLinearGradient(0, barY, 0, barY + wallH);
        wallGrad.addColorStop(0, rgbCss(wallTop));
        wallGrad.addColorStop(1, rgbCss(wallBot));
        ctx.fillStyle = wallGrad;
        ctx.fillRect(padX - 12, barY, usableW + 24, wallH);

        // Eave track rail
        ctx.fillStyle = rgbCss(lerpRgb3([30, 37, 52], [52, 58, 78], [108, 122, 144], skyState.daylight));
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
        ctx.fillStyle = rgbCss(lerpRgb3([7, 9, 14], [17, 21, 34], [28, 38, 54], skyState.daylight));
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
  }, [colorsRef, ledCount, previewMode, skyMode, beamThrow, location.latitude, location.longitude, isSimulatingCycle]);

  const toggleCycleSimulation = () => {
    setIsSimulatingCycle((prev) => {
      if (prev) {
        setSimHudLabel(null);
        return false;
      }
      const now = new Date();
      const anchors = getSolarSkyAnchors(now, location);
      solarAnchorsRef.current = anchors;
      // Start just before today's sunrise so the user immediately sees sunrise -> day -> sunset -> night
      simBaseMsRef.current =
        anchors.todaySunriseMs !== null
          ? anchors.todaySunriseMs - 45 * 60 * 1000
          : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 6, 0, 0, 0).getTime();
      simStartPerfRef.current = performance.now();
      lastSimHudUpdateRef.current = 0;
      if (skyMode !== 'auto') {
        onUpdatePreviewSettings({ skyMode: 'auto' });
      }
      return true;
    });
  };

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
          ? 'sticky top-[148px] md:top-[108px] z-20 shadow-[0_14px_32px_rgba(0,0,0,0.85)]'
          : ''
      }`}
    >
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

        {/* Corner Preview Controls: Settings + Pin */}
        <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowSettings((prev) => !prev)}
            aria-expanded={showSettings}
            aria-label="Preview settings"
            title={showSettings ? 'Hide preview settings' : 'Preview settings'}
            className={`inline-flex items-center justify-center w-8 h-8 rounded-md border backdrop-blur-sm transition-colors cursor-pointer ${
              showSettings
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                : 'bg-[#0A0C10]/75 text-[#CBD5E1] border-[#252D3D]/90 hover:text-[#F8FAFC] hover:bg-[#141A26]/90'
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onUpdatePreviewSettings({ isPinned: !isPinned })}
            aria-pressed={isPinned}
            aria-label={isPinned ? 'Unpin preview' : 'Pin preview'}
            title={isPinned ? 'Unpin preview' : 'Pin preview to top while scrolling'}
            className={`inline-flex items-center justify-center w-8 h-8 rounded-md border backdrop-blur-sm transition-colors cursor-pointer ${
              isPinned
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                : 'bg-[#0A0C10]/75 text-[#CBD5E1] border-[#252D3D]/90 hover:text-[#F8FAFC] hover:bg-[#141A26]/90'
            }`}
          >
            {isPinned ? <Pin className="w-4 h-4" /> : <PinOff className="w-4 h-4" />}
          </button>
        </div>

        {/* Optional 24h Solar Cycle Simulation Clock (only visible while testing 24h cycle) */}
        {isSimulatingCycle && simHudLabel && (
          <div className="pointer-events-none absolute top-2.5 left-3 z-10 inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#0A0C10]/80 backdrop-blur-sm border border-amber-500/35 text-xs font-mono tabular-nums text-amber-200">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
            <span>{simHudLabel}</span>
          </div>
        )}

        {/* Transient LED Hover Probe (only visible while actively hovering a puck/LED) */}
        {hoveredLed && (
          <div className="pointer-events-none absolute bottom-2.5 left-3 z-10 inline-flex items-center gap-2 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded bg-[#0A0C10]/85 border border-[#232936] text-xs font-mono tabular-nums text-[#E2E8F0]">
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
        )}
      </div>

      {/* Collapsible Preview Controls Drawer */}
      {showSettings && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 sm:px-4 border-t border-[#1D222E] bg-[#11151E]">
          {kitLabel && (
            <span className="text-xs text-[#94A3B8] truncate">
              {kitLabel}
            </span>
          )}

          <div className="flex flex-wrap items-center gap-2 sm:gap-3 ml-auto">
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
                  onClick={() => onUpdatePreviewSettings({ mode: item.id })}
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

            {/* Sky Mode Selector (Auto live sunrise/sunset + manual overrides) */}
            <div className="flex items-center gap-1">
              <div
                className="flex items-center p-0.5 bg-[#0A0C10] border border-[#202634] rounded-md"
                title={`Sky lighting · Auto follows sunrise/sunset for ${location.label}`}
              >
                {(
                  [
                    { id: 'auto', label: 'Auto' },
                    { id: 'day', label: 'Day' },
                    { id: 'dusk', label: 'Dusk' },
                    { id: 'night', label: 'Night' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (isSimulatingCycle && item.id !== 'auto') {
                        setIsSimulatingCycle(false);
                        setSimHudLabel(null);
                      }
                      onUpdatePreviewSettings({
                        skyMode: item.id,
                        ambient: item.id === 'dusk' ? 'dusk' : 'night',
                      });
                    }}
                    className={`px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      skyMode === item.id
                        ? 'bg-[#1D2434] text-[#F8FAFC]'
                        : 'text-[#64748B] hover:text-[#CBD5E1]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={toggleCycleSimulation}
                title={
                  isSimulatingCycle
                    ? 'Stop 24-hour sky preview and return to live time'
                    : `Preview 24-hour sunrise/sunset cycle for ${location.label}`
                }
                aria-label={isSimulatingCycle ? 'Stop 24-hour sky preview' : 'Preview 24-hour sky cycle'}
                className={`inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isSimulatingCycle
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    : 'bg-[#0A0C10] text-[#94A3B8] border-[#202634] hover:text-[#F1F5F9] hover:border-[#2E3648]'
                }`}
              >
                {isSimulatingCycle ? (
                  <Square className="w-3 h-3 fill-current" />
                ) : (
                  <Play className="w-3 h-3 fill-current" />
                )}
                <span>24h</span>
              </button>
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
                onChange={(e) => onUpdatePreviewSettings({ beamThrow: Number(e.target.value) })}
                className="studio-slider w-20 sm:w-24"
              />
              <span className="font-mono tabular-nums text-xs text-[#CBD5E1] w-9 text-right">
                {beamThrow}%
              </span>
            </div>

            {/* Compact / Tall Preview Size Toggle */}
            <button
              type="button"
              onClick={() => onUpdatePreviewSettings({ isCompact: !isCompact })}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[#94A3B8] hover:text-[#F1F5F9] rounded-md bg-[#0A0C10] border border-[#202634] hover:border-[#2E3648] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title={isCompact ? 'Expand preview height' : 'Compact preview height'}
              aria-label={isCompact ? 'Expand preview height' : 'Compact preview height'}
            >
              {isCompact ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
              <span>{isCompact ? 'Expand' : 'Compact'}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
