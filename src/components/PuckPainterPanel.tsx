import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, MousePointer2, Paintbrush, Plus, Trash2 } from 'lucide-react';
import { formatHsvCompact, normalizeHexToFullValue } from '../engine/colorHsv';
import type { ColorSwatch } from '../types/lighting';
import { GlobalPaletteBar } from './GlobalPaletteBar';
import { HsvColorPopover } from './HsvColorPicker';

interface PuckPainterPanelProps {
  ledCount: number;
  puckColors: Record<string, string>;
  brushColor: string;
  onChangeBrushColor: (hex: string) => void;
  onChangePuckColors: (next: Record<string, string>) => void;
  palette: ColorSwatch[];
  onAddSwatch: (hex: string, name?: string) => void;
  onRemoveSwatch: (id: string) => void;
  onResetPalette: () => void;
}

type InteractionTool = 'select' | 'paint';

/**
 * Formats a sorted array of 0-based LED indices into compact 1-based human ranges,
 * e.g. [0,1,2,3,7,8] -> "#1–#4, #8–#9"
 */
function formatSelectionSummary(indices: number[]): string {
  if (indices.length === 0) return 'None';
  const sorted = [...indices].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `#${start + 1}` : `#${start + 1}–#${prev + 1}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `#${start + 1}` : `#${start + 1}–#${prev + 1}`);

  if (ranges.length <= 3) return ranges.join(', ');
  return `${ranges.slice(0, 2).join(', ')} +${ranges.length - 2} more`;
}

export const PuckPainterPanel: React.FC<PuckPainterPanelProps> = ({
  ledCount,
  puckColors,
  brushColor,
  onChangeBrushColor,
  onChangePuckColors,
  palette,
  onAddSwatch,
  onRemoveSwatch,
  onResetPalette,
}) => {
  const [tool, setTool] = useState<InteractionTool>('select');
  const [additiveSelect, setAdditiveSelect] = useState(false);
  const [selectedSet, setSelectedSet] = useState<Set<number>>(() => new Set());
  const [activeColor, setActiveColor] = useState<string>(() =>
    normalizeHexToFullValue(brushColor || '#FFE4B5')
  );
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);

  const isDraggingRef = useRef(false);
  const dragModeRef = useRef<'replace' | 'add' | 'remove' | 'paint'>('replace');
  const dragAnchorRef = useRef<number | null>(null);
  const dragBaseSelectionRef = useRef<Set<number>>(new Set());
  const lastClickedRef = useRef<number | null>(null);
  const latestPuckColorsRef = useRef(puckColors);
  const latestActiveColorRef = useRef(activeColor);

  useEffect(() => {
    latestPuckColorsRef.current = puckColors;
  }, [puckColors]);

  useEffect(() => {
    latestActiveColorRef.current = activeColor;
  }, [activeColor]);

  // Keep selected indices valid if the user switches hardware kit to a smaller LED count
  useEffect(() => {
    setSelectedSet((prev) => {
      let changed = false;
      const next = new Set<number>();
      for (const idx of prev) {
        if (idx >= 0 && idx < ledCount) {
          next.add(idx);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [ledCount]);

  // Sync external brushColor changes
  useEffect(() => {
    const norm = normalizeHexToFullValue(brushColor || '#FFE4B5');
    if (norm.toLowerCase() !== activeColor.toLowerCase()) {
      setActiveColor(norm);
    }
  }, [brushColor]);

  // End drag cleanly even if pointer is released outside the grid
  useEffect(() => {
    const handlePointerUp = () => {
      isDraggingRef.current = false;
      dragAnchorRef.current = null;
    };
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, []);

  const applyColorToIndices = useCallback(
    (indices: Iterable<number>, hex: string | null) => {
      const next = { ...latestPuckColorsRef.current };
      let changed = false;
      for (const idx of indices) {
        if (idx < 0 || idx >= ledCount) continue;
        const key = String(idx);
        if (hex === null) {
          if (key in next) {
            delete next[key];
            changed = true;
          }
        } else if (next[key]?.toLowerCase() !== hex.toLowerCase()) {
          next[key] = hex;
          changed = true;
        }
      }
      if (changed) {
        latestPuckColorsRef.current = next;
        onChangePuckColors(next);
      }
    },
    [ledCount, onChangePuckColors]
  );

  const handlePickColor = useCallback(
    (hex: string) => {
      const normalized = normalizeHexToFullValue(hex);
      setActiveColor(normalized);
      onChangeBrushColor(normalized);
      if (selectedSet.size > 0) {
        applyColorToIndices(selectedSet, normalized);
      }
    },
    [selectedSet, applyColorToIndices, onChangeBrushColor]
  );

  const updateDragRange = useCallback(
    (currentIndex: number) => {
      const anchor = dragAnchorRef.current;
      if (anchor === null) return;

      const lo = Math.min(anchor, currentIndex);
      const hi = Math.max(anchor, currentIndex);

      if (dragModeRef.current === 'paint') {
        applyColorToIndices([currentIndex], latestActiveColorRef.current);
        return;
      }

      const next =
        dragModeRef.current === 'replace'
          ? new Set<number>()
          : new Set<number>(dragBaseSelectionRef.current);

      for (let i = lo; i <= hi; i++) {
        if (dragModeRef.current === 'remove') {
          next.delete(i);
        } else {
          next.add(i);
        }
      }
      setSelectedSet(next);
    },
    [applyColorToIndices]
  );

  const handlePuckPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    index: number
  ) => {
    // Only respond to primary mouse button / touch / pen
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();

    isDraggingRef.current = true;
    dragAnchorRef.current = index;

    if (tool === 'paint') {
      dragModeRef.current = 'paint';
      applyColorToIndices([index], latestActiveColorRef.current);
      lastClickedRef.current = index;
      return;
    }

    // Select tool
    if (e.shiftKey && lastClickedRef.current !== null) {
      const lo = Math.min(lastClickedRef.current, index);
      const hi = Math.max(lastClickedRef.current, index);
      const next =
        e.ctrlKey || e.metaKey || additiveSelect
          ? new Set<number>(selectedSet)
          : new Set<number>();
      for (let i = lo; i <= hi; i++) next.add(i);
      setSelectedSet(next);
      dragBaseSelectionRef.current = next;
      dragModeRef.current = 'add';
      return;
    }

    const isMulti = e.ctrlKey || e.metaKey || additiveSelect;
    if (isMulti) {
      const base = new Set<number>(selectedSet);
      dragBaseSelectionRef.current = base;
      if (base.has(index)) {
        dragModeRef.current = 'remove';
        const next = new Set<number>(base);
        next.delete(index);
        setSelectedSet(next);
      } else {
        dragModeRef.current = 'add';
        const next = new Set<number>(base);
        next.add(index);
        setSelectedSet(next);
      }
    } else {
      dragBaseSelectionRef.current = new Set<number>();
      dragModeRef.current = 'replace';
      setSelectedSet(new Set<number>([index]));
    }

    // If clicking a single already-painted puck, reflect its color in the picker for convenience
    const existingHex = puckColors[String(index)];
    if (existingHex) {
      setActiveColor(existingHex);
    }

    lastClickedRef.current = index;
  };

  const handleGridPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const puckEl = el?.closest<HTMLElement>('[data-puck-index]');
    if (!puckEl) return;
    const idx = Number(puckEl.dataset.puckIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= ledCount) return;
    updateDragRange(idx);
  };

  const selectedIndices = useMemo(() => Array.from(selectedSet), [selectedSet]);

  const colorGroups = useMemo(() => {
    const groups = new Map<string, number[]>();
    for (let i = 0; i < ledCount; i++) {
      const hex = puckColors[String(i)];
      if (!hex) continue;
      const norm = hex.toUpperCase();
      const arr = groups.get(norm);
      if (arr) {
        arr.push(i);
      } else {
        groups.set(norm, [i]);
      }
    }
    return Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [puckColors, ledCount]);

  const paintedCount = useMemo(() => {
    let c = 0;
    for (let i = 0; i < ledCount; i++) {
      if (puckColors[String(i)]) c++;
    }
    return c;
  }, [puckColors, ledCount]);

  const handleSelectAll = () => {
    const all = new Set<number>();
    for (let i = 0; i < ledCount; i++) all.add(i);
    setSelectedSet(all);
  };

  const handleClearSelection = () => {
    setSelectedSet(new Set());
  };

  const handleInvertSelection = () => {
    const next = new Set<number>();
    for (let i = 0; i < ledCount; i++) {
      if (!selectedSet.has(i)) next.add(i);
    }
    setSelectedSet(next);
  };

  const handleTurnOffSelected = () => {
    if (selectedSet.size === 0) return;
    applyColorToIndices(selectedSet, null);
  };

  const handleClearAllPucks = () => {
    onChangePuckColors({});
  };

  return (
    <div className="flex flex-col gap-3.5">
      {/* Top Toolbar: Mode Toggle + Selection Summary + Quick Selection Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center p-0.5 bg-[#0A0C10] border border-[#202634] rounded-md">
            <button
              type="button"
              onClick={() => setTool('select')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tool === 'select'
                  ? 'bg-[#1D2434] text-amber-400'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
              title="Click and drag across pucks to select a group, then choose a color"
            >
              <MousePointer2 className="w-3.5 h-3.5" />
              <span>Drag Select</span>
            </button>
            <button
              type="button"
              onClick={() => setTool('paint')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tool === 'paint'
                  ? 'bg-[#1D2434] text-amber-400'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
              title="Click and drag across pucks to paint directly with the active color"
            >
              <Paintbrush className="w-3.5 h-3.5" />
              <span>Brush Paint</span>
            </button>
          </div>

          {tool === 'select' && (
            <button
              type="button"
              onClick={() => setAdditiveSelect((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                additiveSelect
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : 'bg-[#0A0C10] text-[#94A3B8] border-[#202634] hover:text-[#E2E8F0]'
              }`}
              title="Keep existing selection when dragging new groups (or hold Ctrl/Cmd)"
            >
              <Plus className="w-3 h-3" />
              <span>Multi-Group</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleSelectAll}
            className="px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130] rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            All
          </button>
          <button
            type="button"
            onClick={handleClearSelection}
            disabled={selectedSet.size === 0}
            className="px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130] disabled:opacity-40 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            None
          </button>
          <button
            type="button"
            onClick={handleInvertSelection}
            className="px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130] rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            Invert
          </button>
          <span className="text-[#232936]" aria-hidden="true">|</span>
          <button
            type="button"
            onClick={handleClearAllPucks}
            disabled={paintedCount === 0}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[#94A3B8] hover:text-rose-400 hover:bg-[#1B2130] disabled:opacity-40 rounded transition-colors whitespace-nowrap cursor-pointer"
            title="Turn off all pucks on this layer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear All</span>
          </button>
        </div>
      </div>

      {/* Color Bar for Selected Pucks / Active Brush */}
      <div className="flex flex-col gap-3 px-3.5 py-2.5 rounded-md bg-[#0D1017] border border-[#1E2430]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={(e) => {
                const anchorEl = e.currentTarget;
                setPickerAnchor((prev) => (prev ? null : anchorEl));
              }}
              aria-expanded={Boolean(pickerAnchor)}
              className="relative w-8 h-8 rounded cursor-pointer overflow-hidden border border-white/25 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              style={{
                backgroundColor: activeColor,
                boxShadow: `0 0 10px ${activeColor}55`,
              }}
              title={
                selectedSet.size > 0
                  ? `Click to edit HSV color for ${selectedSet.size} selected puck${selectedSet.size === 1 ? '' : 's'}`
                  : 'Click to edit active brush HSV color'
              }
              aria-label="Edit brush HSV color"
            />

            <div className="flex flex-col min-w-0">
              <span className="text-xs font-medium text-[#E2E8F0] truncate">
                {tool === 'paint'
                  ? 'Active Brush Color'
                  : selectedSet.size > 0
                    ? `Color for ${selectedSet.size} Selected`
                    : 'Select Pucks Below'}
              </span>
              <span className="font-mono tabular-nums text-[11px] text-[#94A3B8] truncate">
                {tool === 'paint'
                  ? `H/S ${formatHsvCompact(activeColor)} · Drag across pucks to paint`
                  : selectedSet.size > 0
                    ? `${formatHsvCompact(activeColor)} · ${formatSelectionSummary(selectedIndices)}`
                    : `${paintedCount}/${ledCount} pucks lit`}
              </span>
            </div>
          </div>

          {selectedSet.size > 0 && (
            <button
              type="button"
              onClick={handleTurnOffSelected}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded bg-[#181E2B] hover:bg-[#232B3D] text-[#CBD5E1] border border-[#2B3345] transition-colors whitespace-nowrap cursor-pointer"
              title="Turn off the currently selected pucks"
            >
              <Eraser className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>Turn Off</span>
            </button>
          )}
        </div>

        <HsvColorPopover
          open={Boolean(pickerAnchor)}
          anchorEl={pickerAnchor}
          onClose={() => setPickerAnchor(null)}
          value={activeColor}
          onChange={handlePickColor}
          label={
            tool === 'paint'
              ? 'Brush Color'
              : selectedSet.size > 0
                ? `${selectedSet.size} Selected Pucks`
                : 'Brush Color'
          }
          compact
        />

        <div className="pt-2 border-t border-[#1A202D]">
          <GlobalPaletteBar
            palette={palette}
            activeHex={activeColor}
            targetLabel={
              tool === 'paint'
                ? 'sets brush'
                : selectedSet.size > 0
                  ? `applies to ${selectedSet.size} selected`
                  : 'sets brush'
            }
            onSelectColor={handlePickColor}
            onAddSwatch={onAddSwatch}
            onRemoveSwatch={onRemoveSwatch}
            onResetPalette={onResetPalette}
          />
        </div>
      </div>

      {/* Interactive Click-and-Drag LED Puck Grid */}
      <div>
        <div className="flex items-center justify-between text-[11px] text-[#64748B] mb-2">
          <span>
            {tool === 'select'
              ? 'Click or drag across pucks to select a group (Shift-click for range, Ctrl/Cmd or Multi-Group to combine)'
              : 'Click and drag across any pucks to paint them with the active color'}
          </span>
          <span className="font-mono tabular-nums shrink-0 ml-2">
            {paintedCount}/{ledCount} lit
          </span>
        </div>

        <div
          onPointerMove={handleGridPointerMove}
          className="grid grid-cols-6 sm:grid-cols-9 xl:grid-cols-12 gap-1.5 p-2.5 rounded-md bg-[#090C11] border border-[#1E2430] select-none touch-none max-h-[280px] overflow-y-auto"
          role="listbox"
          aria-label="Individual LED pucks"
          aria-multiselectable="true"
        >
          {Array.from({ length: ledCount }, (_, i) => {
            const hex = puckColors[String(i)];
            const isSelected = selectedSet.has(i);
            return (
              <button
                key={i}
                type="button"
                data-puck-index={i}
                role="option"
                aria-selected={isSelected}
                onPointerDown={(e) => handlePuckPointerDown(e, i)}
                title={hex ? `Puck #${i + 1} · ${hex.toUpperCase()}` : `Puck #${i + 1} · Off`}
                className={`relative flex flex-col items-center justify-center gap-1 h-11 rounded border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  isSelected
                    ? 'bg-[#1D2537] border-amber-400 ring-1 ring-amber-400/70'
                    : hex
                      ? 'bg-[#131823] border-[#293245] hover:border-[#475569]'
                      : 'bg-[#0D1017] border-[#1A202D] hover:border-[#334155]'
                }`}
              >
                {/* LED Puck Light Indicator */}
                <span
                  className="w-4 h-4 rounded-full border shrink-0"
                  style={
                    hex
                      ? {
                          backgroundColor: hex,
                          borderColor: 'rgba(255,255,255,0.45)',
                          boxShadow: `0 0 8px ${hex}99`,
                        }
                      : {
                          backgroundColor: '#151A25',
                          borderColor: '#262E3F',
                        }
                  }
                />
                {/* Puck Number */}
                <span
                  className={`font-mono tabular-nums text-[10px] leading-none ${
                    isSelected
                      ? 'text-amber-300 font-semibold'
                      : hex
                        ? 'text-[#CBD5E1]'
                        : 'text-[#64748B]'
                  }`}
                >
                  {i + 1}
                </span>

                {/* Corner selection dot so selected state never relies on color alone */}
                {isSelected && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-xs bg-amber-400"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Assigned Color Groups (click any group to re-select all pucks with that color) */}
      {colorGroups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <span className="text-[11px] text-[#64748B]">Color groups (click to select):</span>
          {colorGroups.map(([hex, indices]) => (
            <button
              key={hex}
              type="button"
              onClick={() => {
                setTool('select');
                setSelectedSet(new Set(indices));
                setActiveColor(hex);
                onChangeBrushColor(hex);
              }}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-[#0D1017] hover:bg-[#171D2B] border border-[#232936] hover:border-amber-500/40 text-xs font-mono tabular-nums text-[#CBD5E1] transition-colors cursor-pointer"
              title={`Select all ${indices.length} puck${indices.length === 1 ? '' : 's'} using ${hex}`}
            >
              <span
                className="w-2.5 h-2.5 rounded-full border border-white/25 shrink-0"
                style={{ backgroundColor: hex }}
              />
              <span>{hex}</span>
              <span className="text-[#64748B]">·</span>
              <span className="text-[#94A3B8]">{indices.length}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
