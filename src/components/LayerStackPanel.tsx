import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Plus,
  Trash2,
} from 'lucide-react';
import { EFFECT_DEFINITIONS, EFFECT_LIST } from '../engine/effectsEngine';
import type { BlendMode, EffectLayer, EffectType } from '../types/lighting';

interface LayerStackPanelProps {
  layers: EffectLayer[];
  selectedLayerId: string;
  readOnly?: boolean;
  onSelectLayer: (id: string) => void;
  onAddLayer: (type: EffectType) => void;
  onToggleEnabled: (id: string) => void;
  onToggleSolo: (id: string) => void;
  onMoveLayer: (id: string, direction: 'up' | 'down') => void;
  onDuplicateLayer: (id: string) => void;
  onDeleteLayer: (id: string) => void;
}

const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  add: 'Add',
  screen: 'Screen',
  multiply: 'Multiply',
  lighten: 'Max',
};

export const LayerStackPanel: React.FC<LayerStackPanelProps> = ({
  layers,
  selectedLayerId,
  readOnly = false,
  onSelectLayer,
  onAddLayer,
  onToggleEnabled,
  onToggleSolo,
  onMoveLayer,
  onDuplicateLayer,
  onDeleteLayer,
}) => {
  const [addMenuOpen, setAddMenuOpen] = useState(false);

  useEffect(() => {
    if (readOnly) setAddMenuOpen(false);
  }, [readOnly]);

  // Display top-most composited layer at the top of the UI list (reverse of render order)
  const displayLayers = [...layers].reverse();

  return (
    <aside className="flex flex-col border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#1D222E]">
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="w-4 h-4 text-[#94A3B8] shrink-0" />
          <h2 className="text-sm font-semibold text-[#F1F5F9] truncate">Effect Layers</h2>
          <span className="text-xs font-mono tabular-nums text-[#64748B]">({layers.length})</span>
        </div>

        <button
          type="button"
          disabled={readOnly}
          onClick={() => setAddMenuOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Layer</span>
        </button>
      </div>

      {/* Add Layer Picker Drawer */}
      {addMenuOpen && !readOnly && (
        <div className="border-b border-[#202634] bg-[#0D1017] p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-[#94A3B8]">Choose effect to stack on top</span>
            <button
              type="button"
              onClick={() => setAddMenuOpen(false)}
              className="text-xs text-[#64748B] hover:text-[#CBD5E1] cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {EFFECT_LIST.map((def) => (
              <button
                key={def.type}
                type="button"
                onClick={() => {
                  onAddLayer(def.type);
                  setAddMenuOpen(false);
                }}
                className="flex flex-col items-start text-left px-2.5 py-2 rounded-md bg-[#141925] hover:bg-[#1D2434] border border-[#202634] hover:border-amber-500/40 transition-colors cursor-pointer"
              >
                <span className="text-xs font-medium text-[#E2E8F0]">{def.label}</span>
                <span className="text-[11px] text-[#64748B] line-clamp-1 mt-0.5">
                  {def.type === 'twinkle' ? 'Individual random sparkle' : def.shortDesc}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Compositing Order Hint */}
      <div className="px-4 py-1.5 border-b border-[#1A1F2B] bg-[#0E121A] flex items-center justify-between text-[11px] text-[#64748B]">
        <span>Top layers blend over base layers</span>
        <span className="font-mono">Order: Top → Base</span>
      </div>

      {/* Layer Rows */}
      <div className="divide-y divide-[#1A1F2B] max-h-[420px] overflow-y-auto">
        {displayLayers.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm text-[#94A3B8] mb-3">No active effect layers.</p>
            <button
              type="button"
              disabled={readOnly}
              onClick={() => onAddLayer('twinkle')}
              className="px-3.5 py-2 text-xs font-medium rounded-md bg-amber-500 text-[#0A0C10] hover:bg-amber-400 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              Add Random Twinkle
            </button>
          </div>
        ) : (
          displayLayers.map((layer, dispIdx) => {
            const isSelected = layer.id === selectedLayerId;
            const effectDef = EFFECT_DEFINITIONS[layer.type];
            const canMoveUp = dispIdx > 0;
            const canMoveDown = dispIdx < displayLayers.length - 1;

            return (
              <div
                key={layer.id}
                onClick={() => onSelectLayer(layer.id)}
                className={`group px-3.5 py-3 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[#191F2D]'
                    : 'bg-transparent hover:bg-[#151A25]'
                } ${!layer.enabled ? 'opacity-55' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  {/* Color Swatch + Name + Quiet Metadata */}
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <div className="flex flex-col gap-0.5 pt-0.5 shrink-0">
                      <span
                        className="w-3 h-3 rounded-xs border border-white/15"
                        style={{ backgroundColor: layer.params.colorA }}
                      />
                      {effectDef.colors.length > 1 && (
                        <span
                          className="w-3 h-1.5 rounded-xs border border-white/10"
                          style={{ backgroundColor: layer.params.colorB }}
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-sm font-medium truncate ${
                            isSelected ? 'text-[#F8FAFC]' : 'text-[#CBD5E1]'
                          }`}
                        >
                          {layer.name}
                        </span>
                        {isSelected && (
                          <span className="text-[11px] font-medium text-amber-400 shrink-0">
                            {readOnly ? 'Viewing' : 'Editing'}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs text-[#64748B] mt-0.5 truncate">
                        <span>{effectDef.label}</span>
                        <span aria-hidden="true">·</span>
                        <span>{BLEND_LABELS[layer.blendMode]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{layer.opacity}%</span>
                      </div>
                    </div>
                  </div>

                  {/* Layer Quick Controls */}
                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => onToggleSolo(layer.id)}
                      title="Solo this layer"
                      className={`w-6 h-6 text-[11px] font-mono font-semibold rounded flex items-center justify-center transition-colors disabled:opacity-35 disabled:pointer-events-none cursor-pointer ${
                        layer.solo
                          ? 'bg-amber-500 text-[#0A0C10]'
                          : 'text-[#64748B] hover:text-[#E2E8F0] hover:bg-[#232A3C]'
                      }`}
                    >
                      S
                    </button>

                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => onToggleEnabled(layer.id)}
                      title={layer.enabled ? 'Hide layer' : 'Show layer'}
                      className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#232A3C] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      {layer.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                {/* Secondary Row: Reorder / Duplicate / Delete (shown cleanly on selected or hover) */}
                <div
                  className={`flex items-center justify-between mt-2.5 pt-2 border-t border-[#222836]/70 ${
                    readOnly
                      ? 'opacity-40'
                      : isSelected
                        ? 'opacity-100'
                        : 'opacity-70 group-hover:opacity-100'
                  }`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={readOnly || !canMoveUp}
                      onClick={() => onMoveLayer(layer.id, 'up')}
                      title="Move layer higher in stack"
                      className="p-1 rounded text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#232A3C] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={readOnly || !canMoveDown}
                      onClick={() => onMoveLayer(layer.id, 'down')}
                      title="Move layer lower in stack"
                      className="p-1 rounded text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#232A3C] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => onDuplicateLayer(layer.id)}
                      title="Duplicate layer"
                      className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] rounded text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#232A3C] disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Duplicate</span>
                    </button>
                    <button
                      type="button"
                      disabled={readOnly || layers.length <= 1}
                      onClick={() => onDeleteLayer(layer.id)}
                      title="Delete layer"
                      className="p-1 rounded text-[#94A3B8] hover:text-rose-400 hover:bg-rose-500/10 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
