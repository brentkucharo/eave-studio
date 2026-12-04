import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import {
  hexToHsv,
  hsvToHex,
  hsvToRgb,
  parseRawHexToRgb,
  rgbToHex,
  sanitizeHexColor,
} from '../engine/colorHsv';
import type { RGB } from '../types/lighting';

type PickerMode = 'hsv' | 'rgb';

interface HsvColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  compact?: boolean;
  label?: string;
  onClose?: () => void;
}

const HUE_SPECTRUM_GRADIENT =
  'linear-gradient(to right, #FF0000 0%, #FFFF00 16.67%, #00FF00 33.33%, #00FFFF 50%, #0000FF 66.67%, #FF00FF 83.33%, #FF0000 100%)';

export const HsvColorPicker: React.FC<HsvColorPickerProps> = ({
  value,
  onChange,
  compact = false,
  label,
  onClose,
}) => {
  const sanitizedProp = sanitizeHexColor(value);
  const initialHsv = hexToHsv(sanitizedProp);
  const initialRgb = parseRawHexToRgb(sanitizedProp);

  const [mode, setMode] = useState<PickerMode>('hsv');
  const [hue, setHue] = useState<number>(initialHsv.h);
  const [sat, setSat] = useState<number>(initialHsv.s);
  const [val, setVal] = useState<number>(initialHsv.v);
  const [hueText, setHueText] = useState<string>(String(initialHsv.h));
  const [satText, setSatText] = useState<string>(String(initialHsv.s));
  const [valText, setValText] = useState<string>(String(initialHsv.v));
  const [rgbDraft, setRgbDraft] = useState<RGB>(initialRgb);
  const [hexDraft, setHexDraft] = useState<string>(sanitizedProp);

  const padRef = useRef<HTMLDivElement | null>(null);
  const isDraggingRef = useRef(false);
  const localHsvRef = useRef({ h: initialHsv.h, s: initialHsv.s, v: initialHsv.v });
  const lastEmittedHexRef = useRef<string>(sanitizedProp);

  useEffect(() => {
    localHsvRef.current = { h: hue, s: sat, v: val };
  }, [hue, sat, val]);

  // Sync external color updates while preserving local Hue/Saturation when S=0% or V=0%
  useEffect(() => {
    const extHex = sanitizeHexColor(value);
    setHexDraft(extHex);

    if (extHex === lastEmittedHexRef.current) {
      return;
    }
    lastEmittedHexRef.current = extHex;

    const currentHex = hsvToHex(localHsvRef.current.h, localHsvRef.current.s, localHsvRef.current.v);
    if (extHex !== currentHex) {
      const next = hexToHsv(extHex);
      if (next.v > 0 && next.s > 0) {
        setHue(next.h);
        setHueText(String(next.h));
      }
      if (next.v > 0) {
        setSat(next.s);
        setSatText(String(next.s));
      }
      setVal(next.v);
      setValText(String(next.v));
    }
    setRgbDraft(parseRawHexToRgb(extHex));
  }, [value]);

  const emitHsv = useCallback(
    (nextH: number, nextS: number, nextV: number, syncTexts = true) => {
      const clampedH = Math.max(0, Math.min(359, Math.round(nextH)));
      const clampedS = Math.max(0, Math.min(100, Math.round(nextS)));
      const clampedV = Math.max(0, Math.min(100, Math.round(nextV)));
      setHue(clampedH);
      setSat(clampedS);
      setVal(clampedV);
      if (syncTexts) {
        setHueText(String(clampedH));
        setSatText(String(clampedS));
        setValText(String(clampedV));
      }
      const nextRgb = hsvToRgb(clampedH, clampedS, clampedV);
      setRgbDraft(nextRgb);
      const nextHex = rgbToHex(nextRgb);
      setHexDraft(nextHex);
      lastEmittedHexRef.current = nextHex;
      onChange(nextHex);
    },
    [onChange]
  );

  const emitRgb = useCallback(
    (nextRgb: RGB) => {
      const clamped: RGB = {
        r: Math.max(0, Math.min(255, Math.round(Number(nextRgb.r) || 0))),
        g: Math.max(0, Math.min(255, Math.round(Number(nextRgb.g) || 0))),
        b: Math.max(0, Math.min(255, Math.round(Number(nextRgb.b) || 0))),
      };
      setRgbDraft(clamped);
      const exactHex = rgbToHex(clamped);
      const parsedHsv = hexToHsv(exactHex);
      if (parsedHsv.v > 0 && parsedHsv.s > 0) {
        setHue(parsedHsv.h);
        setHueText(String(parsedHsv.h));
      }
      if (parsedHsv.v > 0) {
        setSat(parsedHsv.s);
        setSatText(String(parsedHsv.s));
      }
      setVal(parsedHsv.v);
      setValText(String(parsedHsv.v));
      setHexDraft(exactHex);
      lastEmittedHexRef.current = exactHex;
      onChange(exactHex);
    },
    [onChange]
  );

  const handleModeChange = (nextMode: PickerMode) => {
    if (nextMode === 'rgb') {
      setRgbDraft(hsvToRgb(hue, sat, val));
    } else {
      setHueText(String(hue));
      setSatText(String(sat));
      setValText(String(val));
    }
    setMode(nextMode);
  };

  const handleHueTextChange = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, '').slice(0, 3);
    setHueText(digits);
    if (digits === '') return;
    const parsed = Number(digits);
    if (!Number.isNaN(parsed)) {
      const clamped = Math.max(0, Math.min(359, parsed));
      emitHsv(clamped, sat, val, false);
    }
  };

  const commitHueText = () => {
    if (hueText.trim() === '') {
      setHueText(String(hue));
      return;
    }
    const parsed = Number(hueText);
    const clamped = Number.isNaN(parsed) ? hue : Math.max(0, Math.min(359, Math.round(parsed)));
    emitHsv(clamped, sat, val, true);
  };

  const handleSatTextChange = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, '').slice(0, 3);
    setSatText(digits);
    if (digits === '') return;
    const parsed = Number(digits);
    if (!Number.isNaN(parsed)) {
      const clamped = Math.max(0, Math.min(100, parsed));
      emitHsv(hue, clamped, val, false);
    }
  };

  const commitSatText = () => {
    if (satText.trim() === '') {
      setSatText(String(sat));
      return;
    }
    const parsed = Number(satText);
    const clamped = Number.isNaN(parsed) ? sat : Math.max(0, Math.min(100, Math.round(parsed)));
    emitHsv(hue, clamped, val, true);
  };

  const handleValTextChange = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, '').slice(0, 3);
    setValText(digits);
    if (digits === '') return;
    const parsed = Number(digits);
    if (!Number.isNaN(parsed)) {
      const clamped = Math.max(0, Math.min(100, parsed));
      emitHsv(hue, sat, clamped, false);
    }
  };

  const commitValText = () => {
    if (valText.trim() === '') {
      setValText(String(val));
      return;
    }
    const parsed = Number(valText);
    const clamped = Number.isNaN(parsed) ? val : Math.max(0, Math.min(100, Math.round(parsed)));
    emitHsv(hue, sat, clamped, true);
  };

  const handleHsvFieldKeyDown = (
    field: 'h' | 's' | 'v',
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === 'Enter') {
      if (field === 'h') commitHueText();
      else if (field === 's') commitSatText();
      else commitValText();
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const delta = e.key === 'ArrowUp' ? step : -step;
    if (field === 'h') {
      const nextH = (hue + delta + 360) % 360;
      emitHsv(nextH, sat, val, true);
    } else if (field === 's') {
      const nextS = Math.max(0, Math.min(100, sat + delta));
      emitHsv(hue, nextS, val, true);
    } else {
      const nextV = Math.max(0, Math.min(100, val + delta));
      emitHsv(hue, sat, nextV, true);
    }
  };

  const updateFromPadPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = padRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const xFrac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const yFrac = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const nextH = Math.round(xFrac * 359);
      // Top = 100% saturation (pure LED hue), Bottom = 0% saturation (white/gray at current V)
      const nextS = Math.round((1 - yFrac) * 100);
      emitHsv(nextH, nextS, localHsvRef.current.v, true);
    },
    [emitHsv]
  );

  const handlePadPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    isDraggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromPadPointer(e.clientX, e.clientY);
  };

  const handlePadPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    updateFromPadPointer(e.clientX, e.clientY);
  };

  const handlePadPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleHexInputChange = (raw: string) => {
    const cleaned = raw.toUpperCase();
    setHexDraft(cleaned);
    const trimmed = cleaned.trim();
    if (/^#[0-9A-F]{6}$/.test(trimmed)) {
      const exactHex = sanitizeHexColor(trimmed);
      const parsed = hexToHsv(exactHex);
      if (parsed.v > 0 && parsed.s > 0) {
        setHue(parsed.h);
        setHueText(String(parsed.h));
      }
      if (parsed.v > 0) {
        setSat(parsed.s);
        setSatText(String(parsed.s));
      }
      setVal(parsed.v);
      setValText(String(parsed.v));
      setRgbDraft(parseRawHexToRgb(exactHex));
      lastEmittedHexRef.current = exactHex;
      onChange(exactHex);
    }
  };

  const handleHexInputBlur = () => {
    const trimmed = hexDraft.trim();
    if (/^#?[0-9A-Fa-f]{6}$/.test(trimmed)) {
      const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
      const exactHex = sanitizeHexColor(withHash);
      const parsed = hexToHsv(exactHex);
      if (parsed.v > 0 && parsed.s > 0) {
        setHue(parsed.h);
        setHueText(String(parsed.h));
      }
      if (parsed.v > 0) {
        setSat(parsed.s);
        setSatText(String(parsed.s));
      }
      setVal(parsed.v);
      setValText(String(parsed.v));
      setRgbDraft(parseRawHexToRgb(exactHex));
      setHexDraft(exactHex);
      lastEmittedHexRef.current = exactHex;
      onChange(exactHex);
    } else {
      setHexDraft(hsvToHex(hue, sat, val));
    }
  };

  const currentHex = hsvToHex(hue, sat, val);
  const currentRgb = parseRawHexToRgb(currentHex);
  const pureHueHex = hsvToHex(hue, 100, 100);
  const markerLeftPct = (hue / 359) * 100;
  const markerTopPct = 100 - sat;
  const isSuboptimalV = val < 100;

  const rgbChannels: Array<{
    key: keyof RGB;
    label: string;
    value: number;
    gradient: string;
    accent: string;
  }> = [
    {
      key: 'r',
      label: 'Red',
      value: rgbDraft.r,
      gradient: `linear-gradient(to right, rgb(0, ${rgbDraft.g}, ${rgbDraft.b}), rgb(255, ${rgbDraft.g}, ${rgbDraft.b}))`,
      accent: 'text-rose-300',
    },
    {
      key: 'g',
      label: 'Green',
      value: rgbDraft.g,
      gradient: `linear-gradient(to right, rgb(${rgbDraft.r}, 0, ${rgbDraft.b}), rgb(${rgbDraft.r}, 255, ${rgbDraft.b}))`,
      accent: 'text-emerald-300',
    },
    {
      key: 'b',
      label: 'Blue',
      value: rgbDraft.b,
      gradient: `linear-gradient(to right, rgb(${rgbDraft.r}, ${rgbDraft.g}, 0), rgb(${rgbDraft.r}, ${rgbDraft.g}, 255))`,
      accent: 'text-sky-300',
    },
  ];

  return (
    <div className="flex flex-col gap-2.5 p-3 rounded-lg bg-[#0D1017] border border-[#262E3F] shadow-[0_14px_36px_rgba(0,0,0,0.65)]">
      {/* Header Row: Label + HSV/RGB Mode Toggle + Close */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#F1F5F9] truncate">
          {label || 'LED Color'}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          <div
            role="tablist"
            aria-label="Color picker mode"
            className="inline-flex items-center p-0.5 rounded bg-[#07090E] border border-[#202634]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'hsv'}
              onClick={() => handleModeChange('hsv')}
              className={`px-1.5 py-0.5 text-[10px] font-semibold rounded transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'hsv'
                  ? 'bg-[#1D2434] text-amber-300'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              HSV
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'rgb'}
              onClick={() => handleModeChange('rgb')}
              className={`px-1.5 py-0.5 text-[10px] font-semibold rounded transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'rgb'
                  ? 'bg-[#1D2434] text-amber-300'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              RGB
            </button>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close color picker"
              className="p-0.5 rounded text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {mode === 'hsv' ? (
        <>
          {/* 2D Hue × Saturation LED Color Pad */}
          <div
            ref={padRef}
            onPointerDown={handlePadPointerDown}
            onPointerMove={handlePadPointerMove}
            onPointerUp={handlePadPointerUp}
            onPointerCancel={handlePadPointerUp}
            role="application"
            aria-label="Hue and saturation color pad"
            className={`relative w-full ${compact ? 'h-24' : 'h-32'} rounded border border-white/15 cursor-crosshair select-none touch-none overflow-hidden`}
            style={{ backgroundImage: HUE_SPECTRUM_GRADIENT }}
          >
            {/* Saturation fade to white at bottom */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                backgroundImage: 'linear-gradient(to top, #FFFFFF 0%, rgba(255,255,255,0) 100%)',
              }}
            />

            {/* Value darkening overlay when V < 100% */}
            {isSuboptimalV && (
              <div
                className="absolute inset-0 pointer-events-none bg-black"
                style={{ opacity: (100 - val) / 100 }}
              />
            )}

            {/* Active reticle marker */}
            <div
              className="pointer-events-none absolute w-4 h-4 -ml-2 -mt-2 rounded-full border-2 border-white shadow-[0_0_0_1.5px_rgba(10,12,16,0.9),0_2px_6px_rgba(0,0,0,0.65)]"
              style={{
                left: `${markerLeftPct}%`,
                top: `${markerTopPct}%`,
                backgroundColor: currentHex,
              }}
            />
          </div>

          {/* Hue Slider (0° - 359°) */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#94A3B8]">Hue</span>
              <span className="font-mono tabular-nums text-[#E2E8F0]">{hue}°</span>
            </div>
            <div className="relative h-5 flex items-center">
              <div
                className="w-full h-2.5 rounded-full border border-white/10 pointer-events-none"
                style={{ backgroundImage: HUE_SPECTRUM_GRADIENT }}
              />
              <input
                type="range"
                min={0}
                max={359}
                step={1}
                value={hue}
                aria-label="Hue"
                onChange={(e) => emitHsv(Number(e.target.value), sat, val, true)}
                className="hsv-range absolute inset-0 w-full h-full cursor-pointer"
              />
            </div>
          </div>

          {/* Saturation Slider (0% White -> 100% Pure Hue) */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#94A3B8]">Saturation</span>
              <span className="font-mono tabular-nums text-[#E2E8F0]">{sat}%</span>
            </div>
            <div className="relative h-5 flex items-center">
              <div
                className="w-full h-2.5 rounded-full border border-white/10 pointer-events-none"
                style={{
                  backgroundImage: `linear-gradient(to right, #FFFFFF 0%, ${pureHueHex} 100%)`,
                }}
              />
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={sat}
                aria-label="Saturation"
                onChange={(e) => emitHsv(hue, Number(e.target.value), val, true)}
                className="hsv-range absolute inset-0 w-full h-full cursor-pointer"
              />
            </div>
          </div>
        </>
      ) : (
        /* RGB Mode: R / G / B Sliders + Direct 0–255 Inputs */
        <div className="flex flex-col gap-2.5 py-0.5">
          {rgbChannels.map((ch) => (
            <div key={ch.key} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className={`font-medium ${ch.accent}`}>{ch.label}</span>
                <input
                  type="number"
                  min={0}
                  max={255}
                  step={1}
                  value={ch.value}
                  aria-label={`${ch.label} channel (0 to 255)`}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    if (!Number.isNaN(num)) {
                      emitRgb({ ...rgbDraft, [ch.key]: num });
                    }
                  }}
                  className="w-14 bg-[#11151E] border border-[#232936] focus:border-amber-500 rounded px-1.5 py-0.5 font-mono tabular-nums text-[11px] text-[#E2E8F0] text-right focus:outline-none"
                />
              </div>
              <div className="relative h-5 flex items-center">
                <div
                  className="w-full h-2.5 rounded-full border border-white/10 pointer-events-none"
                  style={{ backgroundImage: ch.gradient }}
                />
                <input
                  type="range"
                  min={0}
                  max={255}
                  step={1}
                  value={ch.value}
                  aria-label={`${ch.label} slider`}
                  onChange={(e) => emitRgb({ ...rgbDraft, [ch.key]: Number(e.target.value) })}
                  className="hsv-range absolute inset-0 w-full h-full cursor-pointer"
                />
              </div>
            </div>
          ))}

          {isSuboptimalV && (
            <div className="flex items-center justify-between gap-2 text-[10px] text-yellow-300 font-mono tabular-nums pt-0.5">
              <span>V {val}% (below 100% may look dim)</span>
              <button
                type="button"
                onClick={() => emitHsv(hue, sat, 100, true)}
                className="text-yellow-300 underline underline-offset-2 hover:text-yellow-200 cursor-pointer shrink-0"
              >
                Set 100%
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bottom Controls: Editable H / S / V Inputs (in HSV mode) + Swatch & Hex Input */}
      <div className="flex flex-col gap-2 pt-2 border-t border-[#1A202D]">
        {mode === 'hsv' && (
          <>
            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex items-center justify-between gap-1 bg-[#11151E] border border-[#232936] focus-within:border-amber-500 rounded px-2 py-1">
                <span className="text-[10px] font-semibold text-[#64748B] select-none">H</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={hueText}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => handleHueTextChange(e.target.value)}
                  onBlur={commitHueText}
                  onKeyDown={(e) => handleHsvFieldKeyDown('h', e)}
                  aria-label="Hue degrees (0 to 359)"
                  className="w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] text-[#E2E8F0] text-right focus:outline-none"
                />
                <span className="text-[10px] font-mono text-[#64748B] select-none">°</span>
              </label>

              <label className="flex items-center justify-between gap-1 bg-[#11151E] border border-[#232936] focus-within:border-amber-500 rounded px-2 py-1">
                <span className="text-[10px] font-semibold text-[#64748B] select-none">S</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={satText}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => handleSatTextChange(e.target.value)}
                  onBlur={commitSatText}
                  onKeyDown={(e) => handleHsvFieldKeyDown('s', e)}
                  aria-label="Saturation percent (0 to 100)"
                  className="w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] text-[#E2E8F0] text-right focus:outline-none"
                />
                <span className="text-[10px] font-mono text-[#64748B] select-none">%</span>
              </label>

              <label
                title={
                  isSuboptimalV
                    ? 'Value below 100% may look dimmer or less vibrant on LEDs'
                    : 'Value percent (100% is optimal for LED brightness)'
                }
                className={`flex items-center justify-between gap-1 rounded px-2 py-1 transition-colors ${
                  isSuboptimalV
                    ? 'bg-yellow-500/10 border border-yellow-400 ring-1 ring-yellow-400/50'
                    : 'bg-[#11151E] border border-[#232936] focus-within:border-amber-500'
                }`}
              >
                <span
                  className={`text-[10px] font-semibold select-none ${
                    isSuboptimalV ? 'text-yellow-300' : 'text-[#64748B]'
                  }`}
                >
                  V
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={valText}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => handleValTextChange(e.target.value)}
                  onBlur={commitValText}
                  onKeyDown={(e) => handleHsvFieldKeyDown('v', e)}
                  aria-label="Value percent (0 to 100; 100% is optimal for LEDs)"
                  className={`w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] text-right focus:outline-none ${
                    isSuboptimalV ? 'text-yellow-200' : 'text-[#E2E8F0]'
                  }`}
                />
                <span
                  className={`text-[10px] font-mono select-none ${
                    isSuboptimalV ? 'text-yellow-300/80' : 'text-[#64748B]'
                  }`}
                >
                  %
                </span>
              </label>
            </div>

            {isSuboptimalV && (
              <div className="flex items-center justify-between gap-2 text-[10px] text-yellow-300/90 font-mono tabular-nums">
                <span>V below 100% may look dim on LEDs</span>
                <button
                  type="button"
                  onClick={() => emitHsv(hue, sat, 100, true)}
                  className="text-yellow-300 underline underline-offset-2 hover:text-yellow-200 cursor-pointer shrink-0"
                >
                  Set 100%
                </button>
              </div>
            )}
          </>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-5 h-5 rounded border border-white/25 shrink-0"
              style={{
                backgroundColor: currentHex,
                boxShadow: `0 0 10px ${currentHex}55`,
              }}
            />
            <span className="font-mono tabular-nums text-[11px] text-[#94A3B8] truncate">
              RGB({currentRgb.r}, {currentRgb.g}, {currentRgb.b})
            </span>
          </div>

          <input
            type="text"
            value={hexDraft}
            onChange={(e) => handleHexInputChange(e.target.value)}
            onBlur={handleHexInputBlur}
            maxLength={7}
            aria-label="Hex color code"
            title="Hex color code"
            className="w-[74px] bg-[#11151E] border border-[#232936] focus:border-amber-500 rounded px-1.5 py-0.5 font-mono tabular-nums text-[11px] text-[#E2E8F0] uppercase text-center focus:outline-none shrink-0"
          />
        </div>
      </div>
    </div>
  );
};

interface HsvColorPopoverProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  onClose: () => void;
  value: string;
  onChange: (hex: string) => void;
  label?: string;
  compact?: boolean;
}

export const HsvColorPopover: React.FC<HsvColorPopoverProps> = ({
  open,
  anchorEl,
  onClose,
  value,
  onChange,
  label,
  compact = false,
}) => {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: -9999,
    left: -9999,
    width: 288,
  });

  const updatePosition = useCallback(() => {
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const popW = Math.min(296, window.innerWidth - 16);
    const popH = popoverRef.current?.offsetHeight || (compact ? 270 : 304);
    const margin = 8;

    let left = rect.left;
    if (left + popW > window.innerWidth - margin) {
      left = window.innerWidth - margin - popW;
    }
    left = Math.max(margin, left);

    let top = rect.bottom + margin;
    if (top + popH > window.innerHeight - margin) {
      const aboveTop = rect.top - margin - popH;
      if (aboveTop >= margin) {
        top = aboveTop;
      } else {
        top = Math.max(margin, window.innerHeight - margin - popH);
      }
    }

    setCoords({ top, left, width: popW });
  }, [anchorEl, compact]);

  useLayoutEffect(() => {
    if (!open || !anchorEl || !anchorEl.isConnected) return;
    updatePosition();
    const raf = window.requestAnimationFrame(() => updatePosition());
    return () => window.cancelAnimationFrame(raf);
  }, [open, anchorEl, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    const handleReposition = () => updatePosition();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && popoverRef.current
        ? new ResizeObserver(() => updatePosition())
        : null;
    if (resizeObserver && popoverRef.current) {
      resizeObserver.observe(popoverRef.current);
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      resizeObserver?.disconnect();
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, anchorEl, onClose, updatePosition]);

  if (!open || !anchorEl || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={label ? `${label} color picker` : 'Color picker'}
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${coords.width}px`,
        zIndex: 60,
      }}
    >
      <HsvColorPicker
        value={value}
        onChange={onChange}
        compact={compact}
        label={label}
        onClose={onClose}
      />
    </div>,
    document.body
  );
};


