import React, { useState } from 'react';
import { BookmarkPlus, Check, Download, Trash2, Upload } from 'lucide-react';
import { EFFECT_DEFINITIONS } from '../engine/effectsEngine';
import type { ScenePreset } from '../types/lighting';

interface PresetsPanelProps {
  presets: ScenePreset[];
  activePresetId: string | null;
  onApplyPreset: (preset: ScenePreset) => void;
  onSaveCustomPreset: (name: string, description: string) => void;
  onDeleteCustomPreset: (id: string) => void;
  onImportPreset: (preset: ScenePreset) => void;
  onExportCurrentScene: () => void;
}

const CATEGORIES = ['All', 'Signature', 'Architectural', 'Seasonal', 'Custom'] as const;

export const PresetsPanel: React.FC<PresetsPanelProps> = ({
  presets,
  activePresetId,
  onApplyPreset,
  onSaveCustomPreset,
  onDeleteCustomPreset,
  onImportPreset,
  onExportCurrentScene,
}) => {
  const [filter, setFilter] = useState<(typeof CATEGORIES)[number]>('All');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const filtered = filter === 'All' ? presets : presets.filter((p) => p.category === filter);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onSaveCustomPreset(trimmed, newDesc.trim() || 'Custom layered lighting scene.');
    setNewName('');
    setNewDesc('');
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !Array.isArray(parsed.layers) || parsed.layers.length === 0) {
          throw new Error('Scene JSON must include a non-empty layers array.');
        }
        const validBlendModes = new Set(['normal', 'add', 'screen', 'multiply', 'lighten']);
        const sanitizedLayers = parsed.layers
          .slice(0, 12)
          .map((raw: Record<string, unknown>, idx: number) => {
            const rawType = typeof raw?.type === 'string' ? raw.type : 'twinkle';
            const type = (
              rawType in EFFECT_DEFINITIONS ? rawType : 'twinkle'
            ) as keyof typeof EFFECT_DEFINITIONS;
            const def = EFFECT_DEFINITIONS[type];
            const blend =
              typeof raw?.blendMode === 'string' && validBlendModes.has(raw.blendMode)
                ? raw.blendMode
                : 'normal';
            return {
              id: `imported-${Date.now()}-${idx}`,
              name:
                typeof raw?.name === 'string' && raw.name.trim()
                  ? raw.name.trim().slice(0, 48)
                  : def.label,
              type,
              enabled: raw?.enabled !== false,
              solo: false,
              opacity:
                typeof raw?.opacity === 'number'
                  ? Math.max(0, Math.min(100, Math.round(raw.opacity)))
                  : 100,
              blendMode: blend as ScenePreset['layers'][number]['blendMode'],
              params: (() => {
                const rawParams =
                  raw?.params && typeof raw.params === 'object'
                    ? (raw.params as Record<string, unknown>)
                    : {};
                const sanitizedPucks: Record<string, string> = {};
                if (rawParams.puckColors && typeof rawParams.puckColors === 'object') {
                  for (const [k, v] of Object.entries(
                    rawParams.puckColors as Record<string, unknown>
                  )) {
                    if (
                      /^\d+$/.test(k) &&
                      typeof v === 'string' &&
                      /^#[0-9a-fA-F]{6}$/.test(v.trim())
                    ) {
                      sanitizedPucks[k] = v.trim();
                    }
                  }
                }
                return {
                  ...def.defaultParams,
                  ...rawParams,
                  puckColors: sanitizedPucks,
                };
              })(),
            };
          });

        const imported: ScenePreset = {
          id: `custom-import-${Date.now()}`,
          name:
            typeof parsed.name === 'string' && parsed.name.trim()
              ? parsed.name.trim().slice(0, 60)
              : 'Imported Scene',
          category: 'Custom',
          description:
            typeof parsed.description === 'string'
              ? parsed.description.slice(0, 160)
              : 'Imported layered scene.',
          masterBrightness:
            typeof parsed.masterBrightness === 'number'
              ? Math.max(5, Math.min(100, Math.round(parsed.masterBrightness)))
              : 95,
          layers: sanitizedLayers,
        };
        onImportPreset(imported);
      } catch (err) {
        setImportError(err instanceof Error ? err.message : 'Invalid JSON file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Preset Library (8 cols) */}
      <section className="lg:col-span-8 border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-[#1D222E]">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">Layered Scene Presets</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Click any preset to load its full layer stack into the live preview.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#0A0C10] border border-[#202634] rounded-md">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  filter === cat
                    ? 'bg-[#1D2434] text-amber-400'
                    : 'text-[#64748B] hover:text-[#CBD5E1]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#64748B]">
            No presets in this category yet. Save your current layer stack on the right.
          </div>
        ) : (
          <div className="divide-y divide-[#1A1F2B]">
            {filtered.map((preset) => {
              const isActive = preset.id === activePresetId;
              const paletteColors = preset.layers.flatMap((l) =>
                EFFECT_DEFINITIONS[l.type].colors.map((c) => l.params[c.key])
              );
              const uniqueColors = Array.from(new Set(paletteColors)).slice(0, 6);

              return (
                <div
                  key={preset.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 transition-colors ${
                    isActive ? 'bg-[#171D2B]' : 'hover:bg-[#141925]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <h3 className="text-sm font-semibold text-[#F1F5F9] truncate">
                        {preset.name}
                      </h3>
                      <span className="text-xs text-[#64748B] whitespace-nowrap">
                        {preset.category} · {preset.layers.length}{' '}
                        {preset.layers.length === 1 ? 'layer' : 'layers'}
                      </span>
                    </div>

                    <p className="text-xs text-[#94A3B8] mt-1">{preset.description}</p>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-2 text-[11px] text-[#64748B]">
                      <div className="flex items-center gap-1 mr-1">
                        {uniqueColors.map((hex) => (
                          <span
                            key={hex}
                            className="w-3 h-3 rounded-xs border border-white/15"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                      <span>
                        {preset.layers
                          .map((l) => `${l.name} (${EFFECT_DEFINITIONS[l.type].label})`)
                          .join(' + ')}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {preset.category === 'Custom' && (
                      <button
                        type="button"
                        onClick={() => onDeleteCustomPreset(preset.id)}
                        className="p-2 rounded-md text-[#64748B] hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title="Delete custom preset"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onApplyPreset(preset)}
                      className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        isActive
                          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/40'
                          : 'bg-[#1D2434] hover:bg-[#263044] text-[#F1F5F9] border border-[#2B3447]'
                      }`}
                    >
                      {isActive ? 'Loaded' : 'Load Scene'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Save / Export / Import Sidebar (4 cols) */}
      <aside className="lg:col-span-4 flex flex-col gap-6">
        <form
          onSubmit={handleSave}
          className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Save Current Scene</h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Persists your active layers, blend modes, and slider values on the server so presets are globally available across all browsers and devices.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label htmlFor="preset-name" className="block text-xs font-medium text-[#94A3B8] mb-1.5">
                Scene Name
              </label>
              <input
                id="preset-name"
                type="text"
                required
                placeholder="e.g. Warm Porch Starlight"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-2 text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="preset-desc" className="block text-xs font-medium text-[#94A3B8] mb-1.5">
                Notes (optional)
              </label>
              <input
                id="preset-desc"
                type="text"
                placeholder="e.g. Subtle amber eaves with slow white twinkles"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-2 text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors cursor-pointer"
          >
            {savedNotice ? <Check className="w-4 h-4" /> : <BookmarkPlus className="w-4 h-4" />}
            <span>{savedNotice ? 'Saved to Custom Presets' : 'Save Preset'}</span>
          </button>
        </form>

        <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-3.5">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Backup & Share JSON</h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Export your layered scene definition or import a saved JSON file.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={onExportCurrentScene}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2A3346] transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Scene JSON</span>
            </button>

            <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#171C28] text-[#CBD5E1] border border-[#232936] transition-colors cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Import Scene JSON</span>
              <input
                type="file"
                accept="application/json,.json"
                onChange={handleFileImport}
                className="hidden"
              />
            </label>
          </div>

          {importError && <p className="text-xs text-rose-400">{importError}</p>}
        </div>
      </aside>
    </div>
  );
};
