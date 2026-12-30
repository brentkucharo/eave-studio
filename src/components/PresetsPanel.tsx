import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Check,
  Download,
  Layers,
  Pencil,
  Repeat,
  RotateCcw,
  Shuffle,
  SkipForward,
  Trash2,
  Upload,
  Waypoints,
  X,
} from 'lucide-react';
import { EFFECT_DEFINITIONS } from '../engine/effectsEngine';
import type { ScenePreset } from '../types/lighting';

interface PresetsPanelProps {
  presets: ScenePreset[];
  activePresetId: string | null;
  activeComboStepIndex: number;
  comboLastSwitchAt: number;
  isPlaying: boolean;
  overriddenBuiltinIds?: Set<string>;
  exposedMatterPresetIds?: Set<string>;
  onToggleMatterPreset?: (presetId: string) => void;
  onApplyPreset: (preset: ScenePreset) => void;
  onSelectComboStep: (stepIndex: number) => void;
  onSkipComboNext: () => void;
  onSaveCustomPreset: (name: string, description: string) => void;
  onSaveComboPreset: (combo: ScenePreset, activateImmediately?: boolean) => void;
  onDeleteCustomPreset: (id: string) => void;
  onResetBuiltinPreset?: (id: string) => void;
  onImportPreset: (preset: ScenePreset) => void;
  onExportCurrentScene: () => void;
}

const CATEGORIES = ['All', 'Combo', 'Signature', 'Architectural', 'Seasonal', 'Custom'] as const;

const INTERVAL_QUICK_PICKS: Array<{ label: string; seconds: number }> = [
  { label: '15s', seconds: 15 },
  { label: '30s', seconds: 30 },
  { label: '1m', seconds: 60 },
  { label: '5m', seconds: 300 },
  { label: '15m', seconds: 900 },
];

function isComboPreset(preset: ScenePreset): boolean {
  return Array.isArray(preset.comboPresetIds) && preset.comboPresetIds.length >= 2;
}

function formatInterval(totalSeconds: number): string {
  const sec = Math.max(5, Math.round(totalSeconds));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (rem === 0) return `${mins}m`;
  return `${mins}m ${rem}s`;
}

function getPresetSwatches(preset: ScenePreset): string[] {
  const colors = preset.layers.flatMap((l) =>
    EFFECT_DEFINITIONS[l.type].colors.map((c) => l.params[c.key])
  );
  return Array.from(new Set(colors)).slice(0, 6);
}

export const PresetsPanel: React.FC<PresetsPanelProps> = ({
  presets,
  activePresetId,
  activeComboStepIndex,
  comboLastSwitchAt,
  isPlaying,
  overriddenBuiltinIds,
  exposedMatterPresetIds,
  onToggleMatterPreset,
  onApplyPreset,
  onSelectComboStep,
  onSkipComboNext,
  onSaveCustomPreset,
  onSaveComboPreset,
  onDeleteCustomPreset,
  onResetBuiltinPreset,
  onImportPreset,
  onExportCurrentScene,
}) => {
  const [filter, setFilter] = useState<(typeof CATEGORIES)[number]>('All');
  const [sidebarMode, setSidebarMode] = useState<'scene' | 'combo'>('scene');

  // Save current scene form state
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  // Create / Edit Preset Combo form state
  const [editingComboId, setEditingComboId] = useState<string | null>(null);
  const [comboName, setComboName] = useState('');
  const [comboDesc, setComboDesc] = useState('');
  const [comboPresetIds, setComboPresetIds] = useState<string[]>([]);
  const [intervalValue, setIntervalValue] = useState<number>(60);
  const [intervalUnit, setIntervalUnit] = useState<'sec' | 'min'>('sec');
  const [comboShuffle, setComboShuffle] = useState<boolean>(false);
  const [comboSavedNotice, setComboSavedNotice] = useState<string | null>(null);

  const [importError, setImportError] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState<number>(() => Date.now());

  const presetById = useMemo(
    () => new Map(presets.map((p) => [p.id, p])),
    [presets]
  );

  // Non-combo presets available to include in a combo
  const selectablePresets = useMemo(
    () => presets.filter((p) => !isComboPreset(p)),
    [presets]
  );

  const activePreset = activePresetId ? presetById.get(activePresetId) || null : null;
  const isActiveCombo = Boolean(activePreset && isComboPreset(activePreset));

  // Tick countdown once per second only when an active combo is playing
  useEffect(() => {
    if (!isActiveCombo || !isPlaying) return;
    setNowTs(Date.now());
    const timer = window.setInterval(() => {
      setNowTs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isActiveCombo, isPlaying, comboLastSwitchAt]);

  const filtered =
    filter === 'All'
      ? presets
      : presets.filter((p) => (filter === 'Combo' ? isComboPreset(p) : p.category === filter));

  const computedIntervalSec = Math.max(
    5,
    Math.min(86400, Math.round((Number(intervalValue) || 0) * (intervalUnit === 'min' ? 60 : 1)))
  );

  const handleSaveScene = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onSaveCustomPreset(trimmed, newDesc.trim() || 'Custom layered lighting scene.');
    setNewName('');
    setNewDesc('');
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const resetComboForm = () => {
    setEditingComboId(null);
    setComboName('');
    setComboDesc('');
    setComboPresetIds([]);
    setIntervalValue(60);
    setIntervalUnit('sec');
    setComboShuffle(false);
  };

  const handleStartEditCombo = (preset: ScenePreset) => {
    if (!isComboPreset(preset)) return;
    const sec = Math.max(5, Math.round(preset.comboIntervalSec || 60));
    setEditingComboId(preset.id);
    setComboName(preset.name);
    setComboDesc(preset.description || '');
    setComboPresetIds([...(preset.comboPresetIds || [])]);
    if (sec >= 60 && sec % 60 === 0) {
      setIntervalUnit('min');
      setIntervalValue(sec / 60);
    } else {
      setIntervalUnit('sec');
      setIntervalValue(sec);
    }
    setComboShuffle(Boolean(preset.comboShuffle));
    setSidebarMode('combo');
  };

  const handleTogglePresetInCombo = (id: string) => {
    setComboPresetIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleMoveComboItem = (index: number, direction: 'up' | 'down') => {
    setComboPresetIds((prev) => {
      const target = direction === 'up' ? index - 1 : index + 1;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const handleRemoveComboItem = (index: number) => {
    setComboPresetIds((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleApplyQuickInterval = (seconds: number) => {
    if (seconds >= 60 && seconds % 60 === 0) {
      setIntervalUnit('min');
      setIntervalValue(seconds / 60);
    } else {
      setIntervalUnit('sec');
      setIntervalValue(seconds);
    }
  };

  const handleSubmitCombo = (activateImmediately: boolean) => {
    const trimmed = comboName.trim();
    if (!trimmed || comboPresetIds.length < 2) return;

    const firstValid = comboPresetIds
      .map((id) => presetById.get(id))
      .find((p): p is ScenePreset => Boolean(p && p.layers.length > 0));

    const combo: ScenePreset = {
      id: editingComboId || `combo-${Date.now()}`,
      name: trimmed.slice(0, 60),
      category: 'Combo',
      description:
        comboDesc.trim().slice(0, 160) ||
        `Rotates ${comboPresetIds.length} presets every ${formatInterval(computedIntervalSec)}.`,
      masterBrightness: firstValid ? firstValid.masterBrightness : 95,
      layers: firstValid ? firstValid.layers : [],
      comboPresetIds: [...comboPresetIds],
      comboIntervalSec: computedIntervalSec,
      comboShuffle,
    };

    onSaveComboPreset(combo, activateImmediately);
    setComboSavedNotice(
      editingComboId
        ? 'Combo updated'
        : activateImmediately
          ? 'Combo saved & rotating'
          : 'Combo saved'
    );
    resetComboForm();
    setTimeout(() => setComboSavedNotice(null), 2200);
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object') {
          throw new Error('Invalid scene JSON file.');
        }

        const importedComboIds: string[] = Array.isArray(parsed.comboPresetIds)
          ? parsed.comboPresetIds
              .filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id: string) => id.trim().slice(0, 64))
              .slice(0, 32)
          : [];

        if (importedComboIds.length >= 2) {
          const firstValid = importedComboIds
            .map((id) => presetById.get(id))
            .find((p): p is ScenePreset => Boolean(p && p.layers.length > 0));
          const intervalSec = Math.max(
            5,
            Math.min(86400, Math.round(Number(parsed.comboIntervalSec) || 60))
          );
          const importedCombo: ScenePreset = {
            id: `combo-import-${Date.now()}`,
            name:
              typeof parsed.name === 'string' && parsed.name.trim()
                ? parsed.name.trim().slice(0, 60)
                : 'Imported Combo',
            category: 'Combo',
            description:
              typeof parsed.description === 'string'
                ? parsed.description.slice(0, 160)
                : `Rotates ${importedComboIds.length} presets every ${formatInterval(intervalSec)}.`,
            masterBrightness:
              typeof parsed.masterBrightness === 'number'
                ? Math.max(5, Math.min(100, Math.round(parsed.masterBrightness)))
                : firstValid?.masterBrightness || 95,
            layers: firstValid ? firstValid.layers : [],
            comboPresetIds: importedComboIds,
            comboIntervalSec: intervalSec,
            comboShuffle: Boolean(parsed.comboShuffle),
          };
          onImportPreset(importedCombo);
          return;
        }

        if (!Array.isArray(parsed.layers) || parsed.layers.length === 0) {
          throw new Error('Scene JSON must include a non-empty layers array or comboPresetIds.');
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
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Preset Library (8 cols) */}
      <section className="lg:col-span-8 border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-[#1D222E]">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">Layered Scene Presets</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Load any scene or start a preset combo to automatically rotate between referenced presets.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#0A0C10] border border-[#202634] rounded-md overflow-x-auto">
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
          <div className="p-10 text-center text-sm text-[#64748B] space-y-3">
            <p>
              {filter === 'Combo'
                ? 'No preset combos created yet. Select multiple presets in the Combo Builder to create a rotating sequence.'
                : 'No presets in this category yet. Save your current layer stack on the right.'}
            </p>
            {filter === 'Combo' && (
              <button
                type="button"
                onClick={() => setSidebarMode('combo')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors cursor-pointer"
              >
                <Repeat className="w-3.5 h-3.5" />
                <span>Open Combo Builder</span>
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#1A1F2B]">
            {filtered.map((preset) => {
              const isActive = preset.id === activePresetId;
              const combo = isComboPreset(preset);

              if (combo) {
                const referencedIds = preset.comboPresetIds || [];
                const resolvedSteps = referencedIds
                  .map((id) => presetById.get(id))
                  .filter((p): p is ScenePreset => Boolean(p && !isComboPreset(p)));
                const comboColors = Array.from(
                  new Set(resolvedSteps.flatMap((p) => getPresetSwatches(p)))
                ).slice(0, 8);
                const intervalSec = Math.max(5, Math.round(preset.comboIntervalSec || 60));
                const activeResolvedIdx =
                  resolvedSteps.length > 0 ? activeComboStepIndex % resolvedSteps.length : 0;
                const remainingSec =
                  isActive && isPlaying
                    ? Math.max(
                        0,
                        Math.ceil((comboLastSwitchAt + intervalSec * 1000 - nowTs) / 1000)
                      )
                    : intervalSec;

                return (
                  <div
                    key={preset.id}
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 transition-colors ${
                      isActive ? 'bg-[#171D2B]' : 'hover:bg-[#141925]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Repeat className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <h3 className="text-sm font-semibold text-[#F1F5F9] truncate">
                            {preset.name}
                          </h3>
                        </div>
                        <span className="text-xs text-[#64748B] font-mono tabular-nums whitespace-nowrap">
                          Combo · {resolvedSteps.length} presets · every {formatInterval(intervalSec)}
                          {preset.comboShuffle ? ' · Shuffle' : ''}
                        </span>
                        {isActive && resolvedSteps.length >= 2 && (
                          <span className="text-xs text-amber-400 font-mono tabular-nums whitespace-nowrap">
                            {isPlaying ? `Next in ${formatInterval(remainingSec)}` : 'Paused'}
                          </span>
                        )}
                      </div>

                      {preset.description && (
                        <p className="text-xs text-[#94A3B8] mt-1">{preset.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 mt-2.5 text-[11px] text-[#64748B]">
                        {comboColors.length > 0 && (
                          <div className="flex items-center gap-1 mr-1.5">
                            {comboColors.map((hex) => (
                              <span
                                key={hex}
                                className="w-3 h-3 rounded-xs border border-white/15"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                        )}

                        {referencedIds.map((refId, idx) => {
                          const refPreset = presetById.get(refId);
                          const resolvedIdx = resolvedSteps.findIndex((p) => p.id === refId);
                          const isCurrentStep =
                            isActive &&
                            resolvedIdx !== -1 &&
                            resolvedSteps[activeResolvedIdx]?.id === refId &&
                            idx ===
                              referencedIds.findIndex(
                                (id, i) => id === refId && i >= activeResolvedIdx
                              );

                          return (
                            <React.Fragment key={`${refId}-${idx}`}>
                              {idx > 0 && <span className="text-[#475569]">→</span>}
                              {refPreset ? (
                                isActive && resolvedIdx !== -1 ? (
                                  <button
                                    type="button"
                                    onClick={() => onSelectComboStep(resolvedIdx)}
                                    className={`transition-colors cursor-pointer ${
                                      isCurrentStep
                                        ? 'text-amber-300 font-semibold underline decoration-amber-500/60 underline-offset-2'
                                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                                    }`}
                                    title={`Jump to "${refPreset.name}"`}
                                  >
                                    {refPreset.name}
                                  </button>
                                ) : (
                                  <span className="text-[#94A3B8]">{refPreset.name}</span>
                                )
                              ) : (
                                <span className="text-rose-400/80 italic">Missing preset</span>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {onToggleMatterPreset && (
                        <button
                          type="button"
                          onClick={() => onToggleMatterPreset(preset.id)}
                          className={`inline-flex items-center gap-1 px-2 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                            exposedMatterPresetIds?.has(preset.id)
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                              : 'text-[#64748B] hover:text-[#CBD5E1] hover:bg-[#1B2231] border-transparent'
                          }`}
                          title={
                            exposedMatterPresetIds?.has(preset.id)
                              ? 'Exposed to Matter / Google Home (click to remove)'
                              : 'Expose this preset to Matter / Google Home'
                          }
                          aria-label={
                            exposedMatterPresetIds?.has(preset.id)
                              ? `Remove ${preset.name} from Matter`
                              : `Expose ${preset.name} to Matter`
                          }
                        >
                          <Waypoints className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Matter</span>
                        </button>
                      )}

                      {isActive && resolvedSteps.length >= 2 && (
                        <button
                          type="button"
                          onClick={onSkipComboNext}
                          className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-md bg-[#0D1017] hover:bg-[#1B2231] text-[#CBD5E1] border border-[#232936] transition-colors cursor-pointer"
                          title="Advance to next preset in combo now"
                        >
                          <SkipForward className="w-3.5 h-3.5" />
                          <span>Next</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleStartEditCombo(preset)}
                        className="p-2 rounded-md text-[#64748B] hover:text-amber-400 hover:bg-amber-500/10 transition-colors cursor-pointer"
                        title="Edit combo presets & interval"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (editingComboId === preset.id) resetComboForm();
                          onDeleteCustomPreset(preset.id);
                        }}
                        className="p-2 rounded-md text-[#64748B] hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title="Delete preset combo"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onApplyPreset(preset)}
                        disabled={resolvedSteps.length < 2}
                        className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          isActive
                            ? 'bg-amber-500/15 text-amber-300 border border-amber-500/40'
                            : 'bg-[#1D2434] hover:bg-[#263044] text-[#F1F5F9] border border-[#2B3447]'
                        }`}
                      >
                        {isActive ? 'Rotating' : 'Load Combo'}
                      </button>
                    </div>
                  </div>
                );
              }

              const uniqueColors = getPresetSwatches(preset);
              const isOverriddenBuiltin = Boolean(overriddenBuiltinIds?.has(preset.id));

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
                        {isOverriddenBuiltin && (
                          <span className="text-amber-400"> · Modified</span>
                        )}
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
                    {onToggleMatterPreset && (
                      <button
                        type="button"
                        onClick={() => onToggleMatterPreset(preset.id)}
                        className={`inline-flex items-center gap-1 px-2 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          exposedMatterPresetIds?.has(preset.id)
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : 'text-[#64748B] hover:text-[#CBD5E1] hover:bg-[#1B2231] border-transparent'
                        }`}
                        title={
                          exposedMatterPresetIds?.has(preset.id)
                            ? 'Exposed to Matter / Google Home (click to remove)'
                            : 'Expose this preset to Matter / Google Home'
                        }
                        aria-label={
                          exposedMatterPresetIds?.has(preset.id)
                            ? `Remove ${preset.name} from Matter`
                            : `Expose ${preset.name} to Matter`
                        }
                      >
                        <Waypoints className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Matter</span>
                      </button>
                    )}

                    {isOverriddenBuiltin && onResetBuiltinPreset && (
                      <button
                        type="button"
                        onClick={() => onResetBuiltinPreset(preset.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-md text-[#94A3B8] hover:text-amber-300 hover:bg-amber-500/10 border border-transparent hover:border-amber-500/30 transition-colors whitespace-nowrap cursor-pointer"
                        title="Reset built-in preset back to factory defaults"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset</span>
                      </button>
                    )}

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

      {/* Save Scene / Create Combo + Backup Sidebar (4 cols) */}
      <aside className="lg:col-span-4 flex flex-col gap-6">
        <div className="border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
          {/* Sidebar Mode Switcher */}
          <div className="grid grid-cols-2 p-1.5 bg-[#0D1017] border-b border-[#1D222E] gap-1">
            <button
              type="button"
              onClick={() => setSidebarMode('scene')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded transition-colors cursor-pointer ${
                sidebarMode === 'scene'
                  ? 'bg-[#1D2434] text-amber-400'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Save Scene</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarMode('combo')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded transition-colors cursor-pointer ${
                sidebarMode === 'combo'
                  ? 'bg-[#1D2434] text-amber-400'
                  : 'text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>{editingComboId ? 'Edit Combo' : 'Create Combo'}</span>
            </button>
          </div>

          {sidebarMode === 'scene' ? (
            <form onSubmit={handleSaveScene} className="p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC]">Save Current Scene</h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Persists your active layers, blend modes, and slider values on the server across all devices.
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="preset-name"
                    className="block text-xs font-medium text-[#94A3B8] mb-1.5"
                  >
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
                  <label
                    htmlFor="preset-desc"
                    className="block text-xs font-medium text-[#94A3B8] mb-1.5"
                  >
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
          ) : (
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#F8FAFC]">
                    {editingComboId ? 'Edit Preset Combo' : 'Create Preset Combo'}
                  </h3>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Pick multiple presets and a rotation interval. Selecting this combo automatically cycles through them.
                  </p>
                </div>
                {editingComboId && (
                  <button
                    type="button"
                    onClick={resetComboForm}
                    className="p-1 text-[#64748B] hover:text-[#CBD5E1] cursor-pointer"
                    title="Cancel editing"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="combo-name"
                    className="block text-xs font-medium text-[#94A3B8] mb-1.5"
                  >
                    Combo Name
                  </label>
                  <input
                    id="combo-name"
                    type="text"
                    placeholder="e.g. Holiday Rotation"
                    value={comboName}
                    onChange={(e) => setComboName(e.target.value)}
                    className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-2 text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="combo-desc"
                    className="block text-xs font-medium text-[#94A3B8] mb-1.5"
                  >
                    Notes (optional)
                  </label>
                  <input
                    id="combo-desc"
                    type="text"
                    placeholder="e.g. Cycles festive scenes every 2 minutes"
                    value={comboDesc}
                    onChange={(e) => setComboDesc(e.target.value)}
                    className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-2 text-sm text-[#F8FAFC] placeholder:text-[#475569] focus:outline-none"
                  />
                </div>

                {/* Interval + Order Controls */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="combo-interval"
                      className="text-xs font-medium text-[#94A3B8]"
                    >
                      Switch Interval
                    </label>
                    <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                      Every {formatInterval(computedIntervalSec)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      id="combo-interval"
                      type="number"
                      min={intervalUnit === 'sec' ? 5 : 1}
                      max={intervalUnit === 'sec' ? 3600 : 1440}
                      value={intervalValue}
                      onChange={(e) =>
                        setIntervalValue(Math.max(1, Number(e.target.value) || 1))
                      }
                      className="w-24 bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-3 py-1.5 text-sm font-mono tabular-nums text-[#F8FAFC] focus:outline-none"
                    />
                    <div className="grid grid-cols-2 p-0.5 bg-[#0A0C10] border border-[#232936] rounded-md flex-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (intervalUnit === 'min') {
                            setIntervalValue(Math.max(5, Math.round(intervalValue * 60)));
                            setIntervalUnit('sec');
                          }
                        }}
                        className={`py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                          intervalUnit === 'sec'
                            ? 'bg-[#1D2434] text-amber-400'
                            : 'text-[#64748B] hover:text-[#CBD5E1]'
                        }`}
                      >
                        Seconds
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (intervalUnit === 'sec') {
                            setIntervalValue(Math.max(1, Math.round(intervalValue / 60)));
                            setIntervalUnit('min');
                          }
                        }}
                        className={`py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                          intervalUnit === 'min'
                            ? 'bg-[#1D2434] text-amber-400'
                            : 'text-[#64748B] hover:text-[#CBD5E1]'
                        }`}
                      >
                        Minutes
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <div className="flex items-center gap-1">
                      {INTERVAL_QUICK_PICKS.map((pick) => {
                        const active = computedIntervalSec === pick.seconds;
                        return (
                          <button
                            key={pick.label}
                            type="button"
                            onClick={() => handleApplyQuickInterval(pick.seconds)}
                            className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors cursor-pointer ${
                              active
                                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                : 'bg-[#0A0C10] border-[#202634] text-[#94A3B8] hover:text-[#F8FAFC]'
                            }`}
                          >
                            {pick.label}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => setComboShuffle((s) => !s)}
                      className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        comboShuffle
                          ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                          : 'bg-[#0A0C10] border-[#202634] text-[#94A3B8] hover:text-[#F8FAFC]'
                      }`}
                      title="Toggle between sequential order and random shuffle"
                    >
                      <Shuffle className="w-3 h-3" />
                      <span>{comboShuffle ? 'Shuffle' : 'In Order'}</span>
                    </button>
                  </div>
                </div>

                {/* Ordered Rotation Sequence */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#94A3B8]">
                      Rotation Sequence
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                      {comboPresetIds.length} selected (min 2)
                    </span>
                  </div>

                  {comboPresetIds.length === 0 ? (
                    <div className="px-3 py-2.5 rounded-md bg-[#0A0C10] border border-dashed border-[#232936] text-xs text-[#64748B]">
                      Check at least 2 presets below to build your rotation.
                    </div>
                  ) : (
                    <div className="rounded-md bg-[#0A0C10] border border-[#202634] divide-y divide-[#171C27] max-h-40 overflow-y-auto">
                      {comboPresetIds.map((id, idx) => {
                        const match = presetById.get(id);
                        return (
                          <div
                            key={`${id}-${idx}`}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono tabular-nums text-[11px] text-[#64748B] w-4">
                                {idx + 1}.
                              </span>
                              <span className="text-[#E2E8F0] truncate">
                                {match ? match.name : 'Missing preset'}
                              </span>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMoveComboItem(idx, 'up')}
                                className="p-1 text-[#64748B] hover:text-[#F8FAFC] disabled:opacity-25 cursor-pointer"
                                title="Move earlier"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === comboPresetIds.length - 1}
                                onClick={() => handleMoveComboItem(idx, 'down')}
                                className="p-1 text-[#64748B] hover:text-[#F8FAFC] disabled:opacity-25 cursor-pointer"
                                title="Move later"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveComboItem(idx)}
                                className="p-1 text-[#64748B] hover:text-rose-400 cursor-pointer"
                                title="Remove from combo"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Preset Checklist Picker */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[#94A3B8]">
                    Select Presets
                  </span>
                  <div className="rounded-md bg-[#0A0C10] border border-[#202634] divide-y divide-[#171C27] max-h-52 overflow-y-auto">
                    {selectablePresets.map((preset) => {
                      const selected = comboPresetIds.includes(preset.id);
                      const swatches = getPresetSwatches(preset).slice(0, 4);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleTogglePresetInCombo(preset.id)}
                          className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                            selected ? 'bg-[#171E2E]' : 'hover:bg-[#131722]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`w-4 h-4 rounded-xs border flex items-center justify-center shrink-0 ${
                                selected
                                  ? 'bg-amber-500 border-amber-400 text-[#0A0C10]'
                                  : 'border-[#334155] bg-[#0D1017]'
                              }`}
                            >
                              {selected && <Check className="w-3 h-3 stroke-[3]" />}
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-[#F1F5F9] truncate">
                                {preset.name}
                              </div>
                              <div className="text-[11px] text-[#64748B]">
                                {preset.category}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {swatches.map((hex) => (
                              <span
                                key={hex}
                                className="w-2.5 h-2.5 rounded-xs border border-white/15"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {comboSavedNotice && (
                <p className="text-xs text-amber-400 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  <span>{comboSavedNotice}</span>
                </p>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!comboName.trim() || comboPresetIds.length < 2}
                  onClick={() => handleSubmitCombo(false)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2A3346] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>{editingComboId ? 'Update Combo' : 'Save Combo'}</span>
                </button>
                <button
                  type="button"
                  disabled={!comboName.trim() || comboPresetIds.length < 2}
                  onClick={() => handleSubmitCombo(true)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Repeat className="w-3.5 h-3.5" />
                  <span>{editingComboId ? 'Update & Load' : 'Save & Load'}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-3.5">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Backup & Share JSON</h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Export your layered scene or combo definition, or import a saved JSON file.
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
