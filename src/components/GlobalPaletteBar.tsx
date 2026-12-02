import React, { useEffect, useState } from 'react';
import { Check, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import { formatHsvCompact, normalizeHexToFullValue } from '../engine/colorHsv';
import type { ColorSwatch } from '../types/lighting';
import { HsvColorPopover } from './HsvColorPicker';

interface GlobalPaletteBarProps {
  palette: ColorSwatch[];
  activeHex: string;
  targetLabel?: string;
  onSelectColor: (hex: string) => void;
  onAddSwatch: (hex: string, name?: string) => void;
  onRemoveSwatch: (id: string) => void;
  onResetPalette: () => void;
}

export const GlobalPaletteBar: React.FC<GlobalPaletteBarProps> = ({
  palette,
  activeHex,
  targetLabel,
  onSelectColor,
  onAddSwatch,
  onRemoveSwatch,
  onResetPalette,
}) => {
  const [isAdding, setIsAdding] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [draftHex, setDraftHex] = useState(() => normalizeHexToFullValue(activeHex || '#FFE4B5'));
  const [draftName, setDraftName] = useState('');
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);

  // Keep draft color synced to the current active color when opening the add form
  useEffect(() => {
    if (!isAdding && activeHex) {
      setDraftHex(normalizeHexToFullValue(activeHex));
    }
  }, [activeHex, isAdding]);

  const handleConfirmAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeHexToFullValue(draftHex);
    onAddSwatch(cleaned, draftName.trim() || undefined);
    setDraftName('');
    setPickerAnchor(null);
    setIsAdding(false);
  };

  const handleOpenAdd = () => {
    setDraftHex(normalizeHexToFullValue(activeHex || '#FFE4B5'));
    setDraftName('');
    setPickerAnchor(null);
    setIsEditing(false);
    setIsAdding((v) => !v);
  };

  const handleToggleEdit = () => {
    setPickerAnchor(null);
    setIsAdding(false);
    setIsEditing((v) => !v);
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[#64748B] truncate">
          Global Palette{targetLabel ? ` · ${targetLabel}` : ''}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleOpenAdd}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
              isAdding
                ? 'bg-amber-500/15 text-amber-300'
                : 'text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130]'
            }`}
            title="Add a color to the global palette"
          >
            <Plus className="w-3 h-3" />
            <span>Add</span>
          </button>

          <button
            type="button"
            onClick={handleToggleEdit}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
              isEditing
                ? 'bg-amber-500/15 text-amber-300'
                : 'text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2130]'
            }`}
            title={isEditing ? 'Finish removing swatches' : 'Remove swatches from the global palette'}
          >
            {isEditing ? <Check className="w-3 h-3" /> : <Pencil className="w-3 h-3" />}
            <span>{isEditing ? 'Done' : 'Edit'}</span>
          </button>
        </div>
      </div>

      {/* Swatches Row */}
      <div className="flex flex-wrap items-center gap-1.5">
        {palette.length === 0 ? (
          <span className="text-[11px] text-[#64748B] italic py-0.5">
            No saved colors yet — click Add to save one.
          </span>
        ) : (
          palette.map((sw) => {
            const isActive = activeHex.toLowerCase() === sw.hex.toLowerCase();
            return (
              <div key={sw.id} className="relative group">
                <button
                  type="button"
                  title={
                    isEditing
                      ? `Remove ${sw.name} (${formatHsvCompact(sw.hex)})`
                      : `${sw.name} · H/S ${formatHsvCompact(sw.hex)} (${sw.hex})`
                  }
                  onClick={() => {
                    if (isEditing) {
                      onRemoveSwatch(sw.id);
                    } else {
                      onSelectColor(normalizeHexToFullValue(sw.hex));
                    }
                  }}
                  className={`relative w-6 h-6 rounded border transition-transform hover:scale-110 cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                    isEditing
                      ? 'border-rose-400/80 ring-1 ring-rose-500/40'
                      : isActive
                        ? 'border-amber-400 ring-1 ring-amber-400/50'
                        : 'border-white/15'
                  }`}
                  style={{ backgroundColor: sw.hex }}
                  aria-label={isEditing ? `Remove ${sw.name}` : `Apply ${sw.name}`}
                >
                  {isEditing && (
                    <span className="w-3.5 h-3.5 rounded-full bg-[#0A0C10]/85 text-rose-300 flex items-center justify-center">
                      <X className="w-2.5 h-2.5" />
                    </span>
                  )}
                </button>
              </div>
            );
          })
        )}

        {/* Quick Inline Add Button at End of Swatch Strip */}
        {!isEditing && (
          <button
            type="button"
            onClick={handleOpenAdd}
            title="Add new color swatch to global palette"
            aria-label="Add new color swatch"
            className={`w-6 h-6 rounded border border-dashed flex items-center justify-center transition-colors cursor-pointer ${
              isAdding
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-[#334155] text-[#64748B] hover:text-[#E2E8F0] hover:border-[#64748B] bg-[#0A0C10]'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Inline Add Swatch Form (HSV V=100% popover on swatch click) */}
      {isAdding && (
        <form
          onSubmit={handleConfirmAdd}
          className="flex flex-wrap items-center gap-2 p-2 rounded-md bg-[#0A0C10] border border-[#232936]"
        >
          <button
            type="button"
            onClick={(e) => {
              const anchorEl = e.currentTarget;
              setPickerAnchor((prev) => (prev ? null : anchorEl));
            }}
            aria-expanded={Boolean(pickerAnchor)}
            aria-label="Choose new swatch HSV color"
            title={`Click to pick HSV color (${formatHsvCompact(draftHex)})`}
            className="w-7 h-7 rounded cursor-pointer border border-white/25 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            style={{ backgroundColor: draftHex }}
          />

          <HsvColorPopover
            open={Boolean(pickerAnchor)}
            anchorEl={pickerAnchor}
            onClose={() => setPickerAnchor(null)}
            value={draftHex}
            onChange={setDraftHex}
            label="New Palette Swatch"
            compact
          />

          <input
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder={draftHex}
            maxLength={32}
            aria-label="Swatch name (optional)"
            className="flex-1 min-w-[110px] bg-[#11151E] border border-[#232936] focus:border-amber-500 rounded px-2 py-1 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:outline-none"
          />

          <button
            type="submit"
            className="px-2.5 py-1 text-xs font-semibold rounded bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors whitespace-nowrap cursor-pointer"
          >
            Save Color
          </button>
          <button
            type="button"
            onClick={() => {
              setPickerAnchor(null);
              setIsAdding(false);
            }}
            className="px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Edit Mode Hint + Reset Defaults */}
      {isEditing && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#94A3B8] pt-0.5">
          <span>Click any swatch above to remove it.</span>
          <button
            type="button"
            onClick={() => {
              onResetPalette();
              setIsEditing(false);
            }}
            className="inline-flex items-center gap-1 text-[#94A3B8] hover:text-amber-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset Defaults</span>
          </button>
        </div>
      )}
    </div>
  );
};
