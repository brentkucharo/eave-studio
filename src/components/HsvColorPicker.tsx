import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import {
  hexToHsv,
  hsvToHex,
  normalizeHexToFullValue,
} from '../engine/colorHsv';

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
  const normalizedProp = normalizeHexToFullValue(value);
  const initial = hexToHsv(normalizedProp);

  const [hue, setHue] = useState<number>(initial.h);
  const [sat, setSat] = useState<number>(initial.s);
  const [hexDraft, setHexDraft] = useState<string>(normalizedProp);

  const padRef = useRef<HTMLDivElement | null>(null);
  const isDraggingRef = useRef(false);
  const localHsvRef = useRef({ h: initial.h, s: initial.s });

  useEffect(() => {
    localHsvRef.current = { h: hue, s: sat };
  }, [hue, sat]);

  // Sync external color updates while preserving local Hue if saturation drops to 0% (pure white)
  useEffect(() => {
    const extNorm = normalizeHexToFullValue(value);
    const currentHex = hsvToHex(localHsvRef.current.h, localHsvRef.current.s, 100);
    setHexDraft(extNorm);
    if (extNorm !== currentHex) {
      const next = hexToHsv(extNorm);
      if (next.s > 0) {
        setHue(next.h);
      }
      setSat(next.s);
    }
  }, [value]);

  const emitHsv = useCallback(
    (nextH: number, nextS: number) => {
      const clampedH = Math.max(0, Math.min(359, Math.round(nextH)));
      const clampedS = Math.max(0, Math.min(100, Math.round(nextS)));
      setHue(clampedH);
      setSat(clampedS);
      const nextHex = hsvToHex(clampedH, clampedS, 100);
      setHexDraft(nextHex);
      onChange(nextHex);
    },
    [onChange]
  );

  const updateFromPadPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = padRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const xFrac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const yFrac = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const nextH = Math.round(xFrac * 359);
      // Top = 100% saturation (pure LED hue), Bottom = 0% saturation (pure white)
      const nextS = Math.round((1 - yFrac) * 100);
      emitHsv(nextH, nextS);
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
      const fullV = normalizeHexToFullValue(trimmed);
      const parsed = hexToHsv(fullV);
      if (parsed.s > 0) setHue(parsed.h);
      setSat(parsed.s);
      onChange(fullV);
    }
  };

  const handleHexInputBlur = () => {
    const trimmed = hexDraft.trim();
    if (/^#?[0-9A-Fa-f]{6}$/.test(trimmed)) {
      const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
      const fullV = normalizeHexToFullValue(withHash);
      const parsed = hexToHsv(fullV);
      if (parsed.s > 0) setHue(parsed.h);
      setSat(parsed.s);
      setHexDraft(fullV);
      onChange(fullV);
    } else {
      setHexDraft(hsvToHex(hue, sat, 100));
    }
  };

  const currentHex = hsvToHex(hue, sat, 100);
  const pureHueHex = hsvToHex(hue, 100, 100);
  const markerLeftPct = (hue / 359) * 100;
  const markerTopPct = 100 - sat;

  return (
    <div className="flex flex-col gap-2.5 p-3 rounded-lg bg-[#0D1017] border border-[#262E3F] shadow-[0_14px_36px_rgba(0,0,0,0.65)]">
      {(label || onClose) && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#F1F5F9] truncate">
            {label || 'LED Color (HSV)'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <span className="font-mono tabular-nums text-[10px] text-[#64748B] whitespace-nowrap">
              V 100%
            </span>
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
      )}

      {/* 2D Hue × Saturation LED Color Pad (V locked at 100%) */}
      <div
        ref={padRef}
        onPointerDown={handlePadPointerDown}
        onPointerMove={handlePadPointerMove}
        onPointerUp={handlePadPointerUp}
        onPointerCancel={handlePadPointerUp}
        role="application"
        aria-label="Hue and saturation color pad (100% brightness)"
        className={`relative w-full ${compact ? 'h-24' : 'h-32'} rounded border border-white/15 cursor-crosshair select-none touch-none overflow-hidden`}
        style={{ backgroundImage: HUE_SPECTRUM_GRADIENT }}
      >
        {/* Saturation fade to pure white (#FFFFFF) at bottom */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundImage: 'linear-gradient(to top, #FFFFFF 0%, rgba(255,255,255,0) 100%)',
          }}
        />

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
            onChange={(e) => emitHsv(Number(e.target.value), sat)}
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
            onChange={(e) => emitHsv(hue, Number(e.target.value))}
            className="hsv-range absolute inset-0 w-full h-full cursor-pointer"
          />
        </div>
      </div>

      {/* Readout Footer: Live Swatch + HSV Values + V=100% + Hex Input */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-5 h-5 rounded border border-white/25 shrink-0"
            style={{
              backgroundColor: currentHex,
              boxShadow: `0 0 10px ${currentHex}55`,
            }}
          />
          <span className="font-mono tabular-nums text-[11px] text-[#94A3B8] truncate">
            H {hue}° · S {sat}% · <span className="text-amber-300">V 100%</span>
          </span>
        </div>

        <input
          type="text"
          value={hexDraft}
          onChange={(e) => handleHexInputChange(e.target.value)}
          onBlur={handleHexInputBlur}
          maxLength={7}
          aria-label="Hex color code (normalized to 100% value)"
          title="Hex code (automatically normalized to V=100% for full LED brightness)"
          className="w-[74px] bg-[#11151E] border border-[#232936] focus:border-amber-500 rounded px-1.5 py-0.5 font-mono tabular-nums text-[11px] text-[#E2E8F0] uppercase text-center focus:outline-none shrink-0"
        />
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
    const popW = Math.min(292, window.innerWidth - 16);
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

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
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
      aria-label={label ? `${label} color picker` : 'HSV color picker'}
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

