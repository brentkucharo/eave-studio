import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, RotateCcw, Sliders } from 'lucide-react';
import { formatHsvCompact, sanitizeHexColor } from '../engine/colorHsv';
import { EFFECT_DEFINITIONS, EFFECT_LIST } from '../engine/effectsEngine';
import type {
  BlendMode,
  ColorSwatch,
  EffectLayer,
  EffectParams,
  EffectType,
} from '../types/lighting';
import { GlobalPaletteBar } from './GlobalPaletteBar';
import { HsvColorPopover } from './HsvColorPicker';
import { PuckPainterPanel } from './PuckPainterPanel';

interface LayerInspectorProps {
  layer: EffectLayer | undefined;
  ledCount: number;
  layers?: EffectLayer[];
  readOnly?: boolean;
  onSelectLayer?: (id: string) => void;
  onUpdateLayer: (id: string, patch: Partial<EffectLayer>) => void;
  onUpdateParam: <K extends keyof EffectParams>(id: string, key: K, value: EffectParams[K]) => void;
  onChangeEffectType: (id: string, nextType: EffectType) => void;
  onResetLayerParams: (id: string) => void;
  palette: ColorSwatch[];
  onAddSwatch: (hex: string, name?: string) => void;
  onRemoveSwatch: (id: string) => void;
  onResetPalette: () => void;
}

const BLEND_MODES: Array<{ id: BlendMode; label: string }> = [
  { id: 'normal', label: 'Normal' },
  { id: 'add', label: 'Add' },
  { id: 'screen', label: 'Screen' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'lighten', label: 'Max' },
];

export const LayerInspector: React.FC<LayerInspectorProps> = ({
  layer,
  ledCount,
  layers,
  readOnly = false,
  onSelectLayer,
  onUpdateLayer,
  onUpdateParam,
  onChangeEffectType,
  onResetLayerParams,
  palette,
  onAddSwatch,
  onRemoveSwatch,
  onResetPalette,
}) => {
  const [targetColorKey, setTargetColorKey] = useState<'colorA' | 'colorB' | 'colorC'>('colorA');
  const [openColorPicker, setOpenColorPicker] = useState<{
    key: 'colorA' | 'colorB' | 'colorC';
    anchorEl: HTMLElement;
  } | null>(null);

  useEffect(() => {
    setTargetColorKey('colorA');
    setOpenColorPicker(null);
  }, [layer?.id, layer?.type]);

  useEffect(() => {
    if (readOnly) {
      setOpenColorPicker(null);
    }
  }, [readOnly]);

  if (!layer) {
    return (
      <section className="flex flex-col items-center justify-center border border-[#202634] bg-[#11151E] rounded-lg p-10 text-center">
        <Sliders className="w-6 h-6 text-[#64748B] mb-2" />
        <p className="text-sm text-[#94A3B8]">Select a layer on the left to adjust its sliders and colors.</p>
      </section>
    );
  }

  const def = EFFECT_DEFINITIONS[layer.type];
  const displayLayers = layers ? [...layers].reverse() : [];
  const resolvedColorSlot =
    def.colors.find((c) => c.key === targetColorKey) || def.colors[0];
  const activeColorKey = resolvedColorSlot?.key ?? 'colorA';

  return (
    <section className="flex flex-col border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
      {/* Mobile-only Quick Layer Switcher so users can switch layers right above the sliders while watching the pinned preview */}
      {displayLayers.length > 1 && onSelectLayer && (
        <div className="lg:hidden flex items-center gap-1.5 px-3.5 py-2.5 bg-[#0D1017] border-b border-[#1D222E] overflow-x-auto">
          <span className="text-[11px] font-medium text-[#64748B] shrink-0 mr-1">
            {readOnly ? 'Viewing Layer:' : 'Editing Layer:'}
          </span>
          {displayLayers.map((item) => {
            const isSelected = item.id === layer.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectLayer(item.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isSelected
                    ? 'bg-amber-500/15 text-amber-300 border border-amber-500/40'
                    : 'bg-[#151A25] text-[#94A3B8] hover:text-[#E2E8F0] border border-[#232936]'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-sm shrink-0"
                  style={{
                    backgroundColor: item.params.colorA,
                    opacity: item.enabled ? 1 : 0.35,
                  }}
                />
                <span>{item.name}</span>
              </button>
            );
          })}
        </div>
      )}

      <fieldset
        disabled={readOnly}
        aria-disabled={readOnly}
        className={readOnly ? 'min-w-0 opacity-60 pointer-events-none select-none' : 'min-w-0'}
      >
      {/* Top Row: Layer Name, Effect Selector, Reset */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[#1D222E]">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-0">
          <input
            type="text"
            value={layer.name}
            onChange={(e) => onUpdateLayer(layer.id, { name: e.target.value })}
            aria-label="Layer name"
            className="bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-1.5 text-sm font-semibold text-[#F8FAFC] focus:outline-none min-w-[160px] max-w-[240px]"
          />

          <select
            value={layer.type}
            onChange={(e) => onChangeEffectType(layer.id, e.target.value as EffectType)}
            aria-label="Effect algorithm"
            className="bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-1.5 text-xs font-medium text-[#CBD5E1] focus:outline-none cursor-pointer"
          >
            {EFFECT_LIST.map((item) => (
              <option key={item.type} value={item.type}>
                {item.label}
              </option>
            ))}
          </select>

          <span className="hidden xl:inline text-xs text-[#64748B] truncate">{def.shortDesc}</span>
        </div>

        <button
          type="button"
          onClick={() => onResetLayerParams(layer.id)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Defaults</span>
        </button>
      </div>

      {/* Main Inspector Body */}
      <div className="p-5 grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left Sub-column: Compositing & Colors (5 cols on xl) */}
        <div className="xl:col-span-5 flex flex-col gap-5 xl:pr-5 xl:border-r xl:border-[#1D222E]">
          {/* Compositing: Opacity + Blend Mode */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="layer-opacity" className="text-xs font-medium text-[#94A3B8]">
                Layer Opacity
              </label>
              <span className="font-mono tabular-nums text-xs text-[#F1F5F9]">
                {layer.opacity}%
              </span>
            </div>
            <input
              id="layer-opacity"
              type="range"
              min={0}
              max={100}
              step={1}
              value={layer.opacity}
              onChange={(e) => onUpdateLayer(layer.id, { opacity: Number(e.target.value) })}
              className="studio-slider w-full"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-[#94A3B8] mb-2">Blend Mode</span>
            <div className="grid grid-cols-5 gap-1 p-1 bg-[#0A0C10] border border-[#202634] rounded-md">
              {BLEND_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => onUpdateLayer(layer.id, { blendMode: mode.id })}
                  className={`py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    layer.blendMode === mode.id
                      ? 'bg-[#1D2434] text-amber-400'
                      : 'text-[#64748B] hover:text-[#CBD5E1]'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          {/* Color Pickers (hidden for Individual Pucks, which has integrated per-puck color controls) */}
          {layer.type !== 'puck_painter' ? (
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#94A3B8]">LED Colors (HSV)</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2">
                {def.colors.map((colorSlot) => {
                  const value = sanitizeHexColor(layer.params[colorSlot.key]);
                  const isTargeted =
                    (def.colors.length > 1 && activeColorKey === colorSlot.key) ||
                    openColorPicker?.key === colorSlot.key;
                  const isPickerOpen = openColorPicker?.key === colorSlot.key;
                  return (
                    <button
                      key={colorSlot.key}
                      type="button"
                      onClick={(e) => {
                        const anchorEl = e.currentTarget;
                        setTargetColorKey(colorSlot.key);
                        setOpenColorPicker((prev) =>
                          prev?.key === colorSlot.key
                            ? null
                            : { key: colorSlot.key, anchorEl }
                        );
                      }}
                      title={`Click to edit ${colorSlot.label} in HSV picker`}
                      aria-expanded={isPickerOpen}
                      className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md bg-[#0D1017] border text-left transition-colors cursor-pointer ${
                        isTargeted
                          ? 'border-amber-500/60 bg-[#121723]'
                          : 'border-[#1E2430] hover:border-[#2C3548]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-6 h-6 rounded border border-white/25 shrink-0"
                          style={{
                            backgroundColor: value,
                            boxShadow: `0 0 8px ${value}44`,
                          }}
                        />
                        <span className="text-xs font-medium text-[#CBD5E1] truncate">
                          {colorSlot.label}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-[#94A3B8] whitespace-nowrap shrink-0">
                        {formatHsvCompact(value)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Popover HSV Color Picker — opens only when user clicks a color slot */}
              <HsvColorPopover
                open={Boolean(openColorPicker)}
                anchorEl={openColorPicker?.anchorEl ?? null}
                onClose={() => setOpenColorPicker(null)}
                value={
                  openColorPicker
                    ? layer.params[openColorPicker.key]
                    : layer.params[activeColorKey]
                }
                label={
                  openColorPicker
                    ? def.colors.find((c) => c.key === openColorPicker.key)?.label
                    : undefined
                }
                onChange={(hex) => {
                  if (openColorPicker) {
                    onUpdateParam(layer.id, openColorPicker.key, hex);
                  }
                }}
              />

              {/* Editable Global Color Palette */}
              <div className="pt-1">
                <GlobalPaletteBar
                  palette={palette}
                  activeHex={sanitizeHexColor(layer.params[activeColorKey])}
                  targetLabel={resolvedColorSlot ? `sets ${resolvedColorSlot.label}` : undefined}
                  onSelectColor={(hex) =>
                    onUpdateParam(layer.id, activeColorKey, sanitizeHexColor(hex))
                  }
                  onAddSwatch={onAddSwatch}
                  onRemoveSwatch={onRemoveSwatch}
                  onResetPalette={onResetPalette}
                />
              </div>
            </div>
          ) : (
            <div className="pt-1">
              <div className="flex items-center justify-between mb-2">
                <label
                  htmlFor={`param-${layer.id}-maxBrightness`}
                  className="text-xs font-medium text-[#94A3B8]"
                >
                  Puck Intensity
                </label>
                <span className="font-mono tabular-nums text-xs text-amber-300">
                  {layer.params.maxBrightness ?? 100}%
                </span>
              </div>
              <input
                id={`param-${layer.id}-maxBrightness`}
                type="range"
                min={5}
                max={100}
                step={1}
                value={layer.params.maxBrightness ?? 100}
                onChange={(e) => onUpdateParam(layer.id, 'maxBrightness', Number(e.target.value))}
                className="studio-slider w-full"
              />
              <p className="text-[11px] text-[#64748B] mt-3 leading-relaxed">
                Unpainted pucks stay off on this layer. Use <span className="text-[#CBD5E1]">Max</span> or{' '}
                <span className="text-[#CBD5E1]">Add</span> blend mode to layer accents over another effect, or{' '}
                <span className="text-[#CBD5E1]">Normal</span> to black out unpainted pucks.
              </p>
            </div>
          )}
        </div>

        {/* Right Sub-column: Effect Parameter Sliders (7 cols on xl) */}
        <div className="xl:col-span-7 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#94A3B8]">
              {def.label} Parameters
            </span>
            {def.hasDirection && (
              <button
                type="button"
                onClick={() =>
                  onUpdateParam(layer.id, 'direction', layer.params.direction >= 0 ? -1 : 1)
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-[#0D1017] border border-[#232936] text-[#CBD5E1] hover:border-amber-500/40 transition-colors cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 text-amber-400" />
                <span>{layer.params.direction >= 0 ? 'Left → Right' : 'Right → Left'}</span>
              </button>
            )}
          </div>

          {layer.type === 'puck_painter' ? (
            <PuckPainterPanel
              ledCount={ledCount}
              puckColors={layer.params.puckColors || {}}
              brushColor={layer.params.colorA}
              onChangeBrushColor={(hex) => onUpdateParam(layer.id, 'colorA', hex)}
              onChangePuckColors={(next) => onUpdateParam(layer.id, 'puckColors', next)}
              palette={palette}
              onAddSwatch={onAddSwatch}
              onRemoveSwatch={onRemoveSwatch}
              onResetPalette={onResetPalette}
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              {def.sliders.map((slider) => {
              if (slider.kind === 'range') {
                const rawMin = Number(layer.params[slider.minKey] ?? slider.min);
                const rawMax = Number(layer.params[slider.maxKey] ?? slider.max);
                const lo = Math.max(slider.min, Math.min(slider.max, Math.min(rawMin, rawMax)));
                const hi = Math.max(slider.min, Math.min(slider.max, Math.max(rawMin, rawMax)));
                const span = Math.max(1, slider.max - slider.min);
                const leftPct = ((lo - slider.min) / span) * 100;
                const widthPct = ((hi - lo) / span) * 100;
                const unit = slider.unit || '';
                const fmtLo = slider.format ? slider.format(lo) : `${lo}${unit}`;
                const fmtHi = slider.format ? slider.format(hi) : `${hi}${unit}`;
                // When both thumbs meet at the far right, elevate min thumb so user can pull it left
                const minOnTop = lo >= slider.max - slider.step * 2;

                return (
                  <div key={`${slider.minKey}-${slider.maxKey}`} className="flex flex-col">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-xs font-medium text-[#CBD5E1]">
                        {slider.label}
                      </span>
                      <span className="font-mono tabular-nums text-xs text-amber-300">
                        {lo === hi ? fmtLo : `${fmtLo} – ${fmtHi}`}
                      </span>
                    </div>

                    <div className="relative h-[22px] flex items-center">
                      {/* Base Track */}
                      <div className="w-full h-1 rounded-xs bg-[#222836]" />
                      {/* Active Amber Range Highlight */}
                      <div
                        className="absolute h-1 rounded-xs bg-amber-500/80 pointer-events-none"
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      />

                      {/* Min Handle */}
                      <input
                        type="range"
                        min={slider.min}
                        max={slider.max}
                        step={slider.step}
                        value={lo}
                        aria-label={`${slider.label} minimum`}
                        onChange={(e) => {
                          const nextMin = Math.min(Number(e.target.value), hi);
                          onUpdateParam(layer.id, slider.minKey, nextMin);
                        }}
                        className={`studio-dual-thumb absolute inset-0 w-full h-full ${
                          minOnTop ? 'z-20' : 'z-10'
                        }`}
                      />

                      {/* Max Handle */}
                      <input
                        type="range"
                        min={slider.min}
                        max={slider.max}
                        step={slider.step}
                        value={hi}
                        aria-label={`${slider.label} maximum`}
                        onChange={(e) => {
                          const nextMax = Math.max(Number(e.target.value), lo);
                          onUpdateParam(layer.id, slider.maxKey, nextMax);
                        }}
                        className={`studio-dual-thumb absolute inset-0 w-full h-full ${
                          minOnTop ? 'z-10' : 'z-20'
                        }`}
                      />
                    </div>

                    <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#64748B] mt-0.5">
                      <span>{slider.minLabel ?? `${slider.min}${unit}`}</span>
                      <span>{slider.maxLabel ?? `${slider.max}${unit}`}</span>
                    </div>
                  </div>
                );
              }

              const rawVal = Math.max(
                slider.min,
                Math.min(slider.max, Number(layer.params[slider.key] ?? slider.min))
              );
              const unit = slider.unit || '';
              const formatted = slider.format ? slider.format(rawVal) : `${rawVal}${unit}`;

              return (
                <div key={slider.key} className="flex flex-col">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor={`param-${layer.id}-${slider.key}`}
                      className="text-xs font-medium text-[#CBD5E1]"
                    >
                      {slider.label}
                    </label>
                    <span className="font-mono tabular-nums text-xs text-amber-300">
                      {formatted}
                    </span>
                  </div>
                  <input
                    id={`param-${layer.id}-${slider.key}`}
                    type="range"
                    min={slider.min}
                    max={slider.max}
                    step={slider.step}
                    value={rawVal}
                    onChange={(e) =>
                      onUpdateParam(layer.id, slider.key, Number(e.target.value))
                    }
                    className="studio-slider w-full"
                  />
                  <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#64748B] mt-0.5">
                    <span>{slider.minLabel ?? `${slider.min}${unit}`}</span>
                    <span>{slider.maxLabel ?? `${slider.max}${unit}`}</span>
                  </div>
                </div>
              );
            })}
          </div>
          )}
        </div>
      </div>
      </fieldset>
    </section>
  );
};
