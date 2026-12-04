import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Container,
  LocateFixed,
  Play,
  Plus,
  Sun,
  Sunrise,
  Sunset,
  Trash2,
} from 'lucide-react';
import {
  calculateSolarBrightness,
  calculateSolarTimes,
  findNextScheduledEvent,
  formatClockTime,
  formatRelativeDuration,
  formatTriggerSummary,
  getRuleFadeInMinutes,
  normalizeSolarBrightness,
  PRESET_CITIES,
  resolveRuleStartTimeForDate,
} from '../engine/solarCalc';
import type {
  LightStrip,
  ScenePreset,
  ScheduleActionType,
  ScheduleConfig,
  ScheduleRule,
  ScheduleTriggerType,
  SolarBrightnessConfig,
  SolarLocation,
} from '../types/lighting';

interface SchedulePanelProps {
  schedule: ScheduleConfig;
  onUpdateSchedule: (next: ScheduleConfig) => void;
  presets: ScenePreset[];
  strips: LightStrip[];
  onTestRuleNow: (rule: ScheduleRule) => Promise<void>;
  lastExecutedNote: string | null;
  isCloudHosted: boolean;
  serverSyncedAt: number | null;
  headlessStreaming: boolean;
}

const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKENDS = [0, 6];

const TRIGGER_OPTIONS: Array<{ value: ScheduleTriggerType; label: string }> = [
  { value: 'before_sunset', label: 'Minutes before Sunset' },
  { value: 'after_sunset', label: 'Minutes after Sunset' },
  { value: 'before_sunrise', label: 'Minutes before Sunrise' },
  { value: 'after_sunrise', label: 'Minutes after Sunrise' },
  { value: 'fixed_time', label: 'Specific Clock Time' },
];

const ACTION_OPTIONS: Array<{ value: ScheduleActionType; label: string }> = [
  { value: 'start_scene', label: 'Start Lighting Scene' },
  { value: 'turn_on', label: 'Turn Lights On' },
  { value: 'turn_off', label: 'Turn Lights Off' },
];

export const SchedulePanel: React.FC<SchedulePanelProps> = ({
  schedule,
  onUpdateSchedule,
  presets,
  strips,
  onTestRuleNow,
  lastExecutedNote,
  isCloudHosted,
  serverSyncedAt,
  headlessStreaming,
}) => {
  const [now, setNow] = useState<Date>(() => new Date());
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const [testingRuleId, setTestingRuleId] = useState<string | null>(null);

  // Refresh live clock every 15s for countdown accuracy
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const solarToday = useMemo(
    () =>
      calculateSolarTimes(
        now,
        schedule.location.latitude,
        schedule.location.longitude
      ),
    [now, schedule.location.latitude, schedule.location.longitude]
  );

  const nextEvent = useMemo(
    () =>
      schedule.enabled
        ? findNextScheduledEvent(schedule.rules, schedule.location, now)
        : null,
    [schedule.enabled, schedule.rules, schedule.location, now]
  );

  const solarBrightnessCfg = useMemo(
    () => normalizeSolarBrightness(schedule.solarBrightness),
    [schedule.solarBrightness]
  );

  const solarBrightnessNow = useMemo(
    () => calculateSolarBrightness(now, schedule.location, solarBrightnessCfg),
    [now, schedule.location, solarBrightnessCfg]
  );

  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;

  const solarCurve = useMemo(() => {
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const startMs = startOfDay.getTime();
    const dayMs = 24 * 60 * 60 * 1000;

    const svgW = 480;
    const svgH = 144;
    const padL = 34;
    const padR = 12;
    const padT = 14;
    const padB = 24;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    const xForTime = (date: Date | null): number | null => {
      if (!date) return null;
      const frac = Math.max(0, Math.min(1, (date.getTime() - startMs) / dayMs));
      return padL + frac * plotW;
    };

    const yForBrightness = (b: number): number => {
      const clamped = Math.max(0, Math.min(100, b));
      return padT + plotH * (1 - clamped / 100);
    };

    const steps = 96;
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const sampleDate = new Date(startMs + frac * dayMs);
      const st = calculateSolarBrightness(sampleDate, schedule.location, solarBrightnessCfg);
      pts.push({
        x: padL + frac * plotW,
        y: yForBrightness(st.brightness),
      });
    }

    const linePath = pts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const baselineY = padT + plotH;
    const areaPath = `${linePath} L ${(padL + plotW).toFixed(1)} ${baselineY.toFixed(1)} L ${padL.toFixed(1)} ${baselineY.toFixed(1)} Z`;

    const dawnStartX = xForTime(solarBrightnessNow.dawnStart);
    const dawnEndX = xForTime(solarBrightnessNow.dawnEnd);
    const duskStartX = xForTime(solarBrightnessNow.duskStart);
    const duskEndX = xForTime(solarBrightnessNow.duskEnd);

    const nowFrac = Math.max(0, Math.min(1, (now.getTime() - startMs) / dayMs));
    const nowX = padL + nowFrac * plotW;
    const nowY = yForBrightness(solarBrightnessNow.brightness);

    return {
      svgW,
      svgH,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      linePath,
      areaPath,
      dawnStartX,
      dawnEndX,
      duskStartX,
      duskEndX,
      nowX,
      nowY,
      y100: yForBrightness(100),
      y50: yForBrightness(50),
      y0: yForBrightness(0),
    };
  }, [
    todayKey,
    schedule.location,
    solarBrightnessCfg,
    solarBrightnessNow.dawnStart,
    solarBrightnessNow.dawnEnd,
    solarBrightnessNow.duskStart,
    solarBrightnessNow.duskEnd,
    solarBrightnessNow.brightness,
    now,
  ]);

  const updateSolarBrightness = (patch: Partial<SolarBrightnessConfig>) => {
    const merged: SolarBrightnessConfig = {
      ...solarBrightnessCfg,
      ...patch,
    };
    if (patch.minBrightness !== undefined && merged.minBrightness > merged.maxBrightness) {
      merged.maxBrightness = merged.minBrightness;
    } else if (patch.maxBrightness !== undefined && merged.maxBrightness < merged.minBrightness) {
      merged.minBrightness = merged.maxBrightness;
    }
    onUpdateSchedule({
      ...schedule,
      solarBrightness: normalizeSolarBrightness(merged),
    });
  };

  const toggleSolarStrip = (stripId: string) => {
    const validIds = new Set(strips.map((s) => s.id));
    const current = (solarBrightnessCfg.targetStripIds || []).filter((id) => validIds.has(id));
    if (current.length === 0) {
      updateSolarBrightness({ targetStripIds: [stripId] });
      return;
    }
    const exists = current.includes(stripId);
    const next = exists ? current.filter((id) => id !== stripId) : [...current, stripId];
    const normalized = next.length === 0 || next.length >= strips.length ? [] : next;
    updateSolarBrightness({ targetStripIds: normalized });
  };

  const updateLocation = (patch: Partial<SolarLocation>) => {
    onUpdateSchedule({
      ...schedule,
      location: { ...schedule.location, ...patch },
    });
  };

  const handleUseBrowserLocation = () => {
    if (!navigator.geolocation) {
      setLocError('Geolocation is not supported in this browser. Pick a city or enter coordinates.');
      return;
    }
    setLocating(true);
    setLocError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        onUpdateSchedule({
          ...schedule,
          location: {
            label: 'My Local Coordinates',
            latitude: Number(pos.coords.latitude.toFixed(4)),
            longitude: Number(pos.coords.longitude.toFixed(4)),
          },
        });
      },
      (err) => {
        setLocating(false);
        setLocError(
          err.code === err.PERMISSION_DENIED
            ? 'Location permission denied. Pick a nearby city or type your latitude & longitude.'
            : 'Unable to determine location automatically.'
        );
      },
      { timeout: 8000 }
    );
  };

  const addRule = () => {
    const id = `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const nextRule: ScheduleRule = {
      id,
      name: `Event ${schedule.rules.length + 1}`,
      enabled: true,
      daysOfWeek: [...ALL_DAYS],
      triggerType: 'before_sunset',
      offsetMinutes: 15,
      fixedTime: '18:00',
      action: 'start_scene',
      presetId: presets[0]?.id || 'current',
      targetStripIds: [],
      fadeInMinutes: 0,
    };

    onUpdateSchedule({
      ...schedule,
      rules: [...schedule.rules, nextRule],
    });
  };

  const updateRule = (id: string, patch: Partial<ScheduleRule>) => {
    onUpdateSchedule({
      ...schedule,
      rules: schedule.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    });
  };

  const toggleRuleDay = (rule: ScheduleRule, dayIndex: number) => {
    const has = rule.daysOfWeek.includes(dayIndex);
    const nextDays = has
      ? rule.daysOfWeek.filter((d) => d !== dayIndex)
      : [...rule.daysOfWeek, dayIndex].sort((a, b) => a - b);
    updateRule(rule.id, { daysOfWeek: nextDays });
  };

  const toggleRuleStrip = (rule: ScheduleRule, stripId: string) => {
    const validIds = new Set(strips.map((s) => s.id));
    const current = (rule.targetStripIds || []).filter((id) => validIds.has(id));
    if (current.length === 0) {
      // Switching from "All Strips" to a single chosen strip
      updateRule(rule.id, { targetStripIds: [stripId] });
      return;
    }
    const exists = current.includes(stripId);
    const next = exists ? current.filter((id) => id !== stripId) : [...current, stripId];
    // If all strips are selected or none remain, normalize to [] ("All Strips")
    const normalized = next.length === 0 || next.length >= strips.length ? [] : next;
    updateRule(rule.id, { targetStripIds: normalized });
  };

  const deleteRule = (id: string) => {
    onUpdateSchedule({
      ...schedule,
      rules: schedule.rules.filter((r) => r.id !== id),
    });
  };

  const handleTest = async (rule: ScheduleRule) => {
    setTestingRuleId(rule.id);
    try {
      await onTestRuleNow(rule);
    } finally {
      setTestingRuleId(null);
    }
  };

  const daylightFormatted =
    solarToday.daylightMinutes !== null
      ? `${Math.floor(solarToday.daylightMinutes / 60)}h ${solarToday.daylightMinutes % 60}m`
      : '—';

  return (
    <div className="flex flex-col gap-5">
      {/* Solar Ephemeris & Master Scheduler Bar */}
      <section className="border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-[#1D222E]">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Solar &amp; Clock Timer Schedule
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Offline NOAA astronomical sunrise &amp; sunset calculation for {schedule.location.label}.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
              <span className="text-xs font-medium text-[#CBD5E1]">
                {schedule.enabled ? 'Scheduler Active' : 'Scheduler Paused'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={schedule.enabled}
                onClick={() =>
                  onUpdateSchedule({ ...schedule, enabled: !schedule.enabled })
                }
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer ${
                  schedule.enabled ? 'bg-amber-500' : 'bg-[#232936]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-[#0A0C10] transition-transform ${
                    schedule.enabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </label>
          </div>
        </div>

        {/* 4-Column Solar Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#1D222E] bg-[#0D1017]">
          <div className="px-5 py-3.5">
            <div className="flex items-center gap-1.5 text-xs text-[#64748B]">
              <Sunrise className="w-3.5 h-3.5 text-amber-400" />
              <span>Local Sunrise</span>
            </div>
            <div className="font-mono tabular-nums text-lg font-semibold text-[#F8FAFC] mt-1">
              {formatClockTime(solarToday.sunrise)}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="flex items-center gap-1.5 text-xs text-[#64748B]">
              <Sunset className="w-3.5 h-3.5 text-amber-400" />
              <span>Local Sunset</span>
            </div>
            <div className="font-mono tabular-nums text-lg font-semibold text-[#F8FAFC] mt-1">
              {formatClockTime(solarToday.sunset)}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="flex items-center gap-1.5 text-xs text-[#64748B]">
              <Clock className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>Daylight</span>
            </div>
            <div className="font-mono tabular-nums text-lg font-semibold text-[#CBD5E1] mt-1">
              {daylightFormatted}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-xs text-[#64748B]">Next Scheduled Event</div>
            {nextEvent ? (
              <div className="mt-1">
                <div className="text-sm font-semibold text-amber-300 truncate">
                  {nextEvent.rule.name}
                </div>
                <div className="font-mono tabular-nums text-xs text-[#94A3B8]">
                  {nextEvent.fadeInMinutes > 0
                    ? `Fade ${nextEvent.fadeInMinutes}m · ${formatClockTime(nextEvent.triggerAt)} → ${formatClockTime(nextEvent.scheduledAt)} · ${formatRelativeDuration(nextEvent.triggerAt, now)}`
                    : `${formatClockTime(nextEvent.triggerAt)} · ${formatRelativeDuration(nextEvent.triggerAt, now)}`}
                </div>
              </div>
            ) : (
              <div className="text-xs text-[#64748B] mt-1.5">
                {schedule.enabled ? 'No enabled rules scheduled' : 'Enable scheduler above to arm rules'}
              </div>
            )}
          </div>
        </div>

        {/* Location Controls Row */}
        <div className="px-5 py-3.5 border-t border-[#1D222E] flex flex-wrap items-end gap-3 bg-[#11151E]">
          <div>
            <label htmlFor="city-preset" className="block text-[11px] font-medium text-[#64748B] mb-1">
              Quick City
            </label>
            <select
              id="city-preset"
              value={
                PRESET_CITIES.find(
                  (c) =>
                    Math.abs(c.latitude - schedule.location.latitude) < 0.01 &&
                    Math.abs(c.longitude - schedule.location.longitude) < 0.01
                )?.label || ''
              }
              onChange={(e) => {
                const match = PRESET_CITIES.find((c) => c.label === e.target.value);
                if (match) updateLocation(match);
              }}
              className="bg-[#0A0C10] border border-[#232936] rounded-md px-3 py-1.5 text-xs text-[#E2E8F0] focus:border-amber-500 focus:outline-none cursor-pointer"
            >
              <option value="">Custom Coordinates</option>
              {PRESET_CITIES.map((city) => (
                <option key={city.label} value={city.label}>
                  {city.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="solar-lat" className="block text-[11px] font-medium text-[#64748B] mb-1">
              Latitude
            </label>
            <input
              id="solar-lat"
              type="number"
              step="0.0001"
              min={-89.9}
              max={89.9}
              value={schedule.location.latitude}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  updateLocation({ label: 'Custom Coordinates', latitude: v });
                }
              }}
              className="w-28 bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-1.5 font-mono tabular-nums text-xs text-[#F8FAFC] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="solar-lng" className="block text-[11px] font-medium text-[#64748B] mb-1">
              Longitude
            </label>
            <input
              id="solar-lng"
              type="number"
              step="0.0001"
              min={-180}
              max={180}
              value={schedule.location.longitude}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  updateLocation({ label: 'Custom Coordinates', longitude: v });
                }
              }}
              className="w-28 bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-1.5 font-mono tabular-nums text-xs text-[#F8FAFC] focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={locating}
            onClick={handleUseBrowserLocation}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#F1F5F9] border border-[#2B3447] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            <LocateFixed className="w-3.5 h-3.5 text-amber-400" />
            <span>{locating ? 'Locating…' : 'Use My Location'}</span>
          </button>

          <span className="text-[11px] text-[#64748B] ml-auto font-mono">
            Timezone: {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </span>
        </div>

        {locError && (
          <div className="px-5 py-2 border-t border-[#1D222E] text-xs text-amber-300 bg-amber-500/10">
            {locError}
          </div>
        )}
      </section>

      {/* Solar Adaptive Brightness */}
      <section className="border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-[#1D222E]">
          <div className="flex items-start gap-2.5">
            <Sun
              className={`w-4 h-4 mt-0.5 shrink-0 ${
                solarBrightnessCfg.enabled ? 'text-amber-400' : 'text-[#64748B]'
              }`}
            />
            <div>
              <h3 className="text-sm font-semibold text-[#F8FAFC]">
                Solar Adaptive Brightness
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5">
                Holds max brightness during daylight, dims gradually after sunset to night minimum, and brightens smoothly before sunrise.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="font-mono tabular-nums text-sm font-semibold text-amber-300">
                {solarBrightnessNow.brightness}%
              </div>
              <div className="text-[11px] text-[#94A3B8]">
                {solarBrightnessNow.phaseLabel}
              </div>
            </div>

            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
              <span className="text-xs font-medium text-[#CBD5E1] whitespace-nowrap">
                {solarBrightnessCfg.enabled ? 'Auto Brightness On' : 'Manual Brightness'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={solarBrightnessCfg.enabled}
                onClick={() =>
                  updateSolarBrightness({ enabled: !solarBrightnessCfg.enabled })
                }
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer ${
                  solarBrightnessCfg.enabled ? 'bg-amber-500' : 'bg-[#232936]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-[#0A0C10] transition-transform ${
                    solarBrightnessCfg.enabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#1D222E] bg-[#0D1017]">
          {/* Controls Column */}
          <div className="lg:col-span-5 p-5 flex flex-col gap-4">
            {/* Daylight Max Brightness */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="solar-max-brightness"
                  className="text-xs font-medium text-[#CBD5E1]"
                >
                  Daylight Max Brightness
                </label>
                <span className="font-mono tabular-nums text-xs font-semibold text-amber-300">
                  {solarBrightnessCfg.maxBrightness}%
                </span>
              </div>
              <input
                id="solar-max-brightness"
                type="range"
                min={5}
                max={100}
                step={1}
                value={solarBrightnessCfg.maxBrightness}
                onChange={(e) =>
                  updateSolarBrightness({ maxBrightness: Number(e.target.value) })
                }
                className="studio-slider w-full"
              />
              <p className="text-[11px] text-[#64748B] mt-1">
                Active once the sun has risen ({formatClockTime(solarToday.sunrise)}) until sunset ({formatClockTime(solarToday.sunset)}).
              </p>
            </div>

            {/* Fully Dark Min Brightness */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="solar-min-brightness"
                  className="text-xs font-medium text-[#CBD5E1]"
                >
                  Fully Dark Min Brightness
                </label>
                <span className="font-mono tabular-nums text-xs font-semibold text-[#E2E8F0]">
                  {solarBrightnessCfg.minBrightness}%
                </span>
              </div>
              <input
                id="solar-min-brightness"
                type="range"
                min={5}
                max={100}
                step={1}
                value={solarBrightnessCfg.minBrightness}
                onChange={(e) =>
                  updateSolarBrightness({ minBrightness: Number(e.target.value) })
                }
                className="studio-slider w-full"
              />
              <p className="text-[11px] text-[#64748B] mt-1">
                Held once dusk twilight completes ({formatClockTime(solarBrightnessNow.duskEnd)}) until dawn begins ({formatClockTime(solarBrightnessNow.dawnStart)}).
              </p>
            </div>

            {/* Twilight Transition Duration */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="solar-twilight-minutes"
                  className="text-xs font-medium text-[#CBD5E1]"
                >
                  Twilight Transition Window
                </label>
                <span className="font-mono tabular-nums text-xs font-semibold text-[#CBD5E1]">
                  {solarBrightnessCfg.twilightMinutes} min
                </span>
              </div>
              <input
                id="solar-twilight-minutes"
                type="range"
                min={15}
                max={180}
                step={5}
                value={solarBrightnessCfg.twilightMinutes}
                onChange={(e) =>
                  updateSolarBrightness({ twilightMinutes: Number(e.target.value) })
                }
                className="studio-slider w-full"
              />
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                {[30, 45, 60, 90, 120].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => updateSolarBrightness({ twilightMinutes: mins })}
                    className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border transition-colors cursor-pointer ${
                      solarBrightnessCfg.twilightMinutes === mins
                        ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                        : 'bg-[#11151E] border-[#232936] text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {mins}m
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 24-Hour Brightness Curve Column */}
          <div className="lg:col-span-7 p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#CBD5E1]">
                24-Hour Solar Brightness Curve
              </span>
              <span className="text-[11px] text-[#64748B] font-mono tabular-nums">
                {solarBrightnessCfg.enabled
                  ? 'Active on Preview & 24/7 LAN Stream'
                  : 'Preview only — toggle switch above to activate'}
              </span>
            </div>

            <div className="rounded-md bg-[#090C12] border border-[#1D222E] px-2 pt-2 pb-1">
              <svg
                viewBox={`0 0 ${solarCurve.svgW} ${solarCurve.svgH}`}
                className="w-full h-36 block"
                role="img"
                aria-label="24-hour solar brightness curve"
              >
                <defs>
                  <linearGradient id="solarCurveFill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={solarBrightnessCfg.enabled ? '#F59E0B' : '#94A3B8'}
                      stopOpacity="0.28"
                    />
                    <stop
                      offset="100%"
                      stopColor={solarBrightnessCfg.enabled ? '#F59E0B' : '#94A3B8'}
                      stopOpacity="0.02"
                    />
                  </linearGradient>
                </defs>

                {/* Dawn twilight band */}
                {solarCurve.dawnStartX !== null &&
                  solarCurve.dawnEndX !== null &&
                  solarCurve.dawnEndX > solarCurve.dawnStartX && (
                    <rect
                      x={solarCurve.dawnStartX}
                      y={solarCurve.padT}
                      width={solarCurve.dawnEndX - solarCurve.dawnStartX}
                      height={solarCurve.plotH}
                      fill="#F59E0B"
                      fillOpacity="0.08"
                    />
                  )}

                {/* Dusk twilight band */}
                {solarCurve.duskStartX !== null &&
                  solarCurve.duskEndX !== null &&
                  solarCurve.duskEndX > solarCurve.duskStartX && (
                    <rect
                      x={solarCurve.duskStartX}
                      y={solarCurve.padT}
                      width={solarCurve.duskEndX - solarCurve.duskStartX}
                      height={solarCurve.plotH}
                      fill="#F59E0B"
                      fillOpacity="0.08"
                    />
                  )}

                {/* Horizontal gridlines */}
                {[
                  { y: solarCurve.y100, label: '100%' },
                  { y: solarCurve.y50, label: '50%' },
                  { y: solarCurve.y0, label: '0%' },
                ].map((g) => (
                  <g key={g.label}>
                    <line
                      x1={solarCurve.padL}
                      x2={solarCurve.svgW - solarCurve.padR}
                      y1={g.y}
                      y2={g.y}
                      stroke="#1D222E"
                      strokeDasharray={g.label === '0%' ? undefined : '3 3'}
                    />
                    <text
                      x={solarCurve.padL - 6}
                      y={g.y + 3}
                      textAnchor="end"
                      fill="#64748B"
                      fontSize="9"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {g.label}
                    </text>
                  </g>
                ))}

                {/* Sunrise & Sunset vertical reference lines */}
                {solarCurve.dawnEndX !== null && (
                  <line
                    x1={solarCurve.dawnEndX}
                    x2={solarCurve.dawnEndX}
                    y1={solarCurve.padT}
                    y2={solarCurve.padT + solarCurve.plotH}
                    stroke="#F59E0B"
                    strokeOpacity="0.35"
                    strokeDasharray="2 3"
                  />
                )}
                {solarCurve.duskStartX !== null && (
                  <line
                    x1={solarCurve.duskStartX}
                    x2={solarCurve.duskStartX}
                    y1={solarCurve.padT}
                    y2={solarCurve.padT + solarCurve.plotH}
                    stroke="#F59E0B"
                    strokeOpacity="0.35"
                    strokeDasharray="2 3"
                  />
                )}

                {/* Filled area & brightness curve */}
                <path d={solarCurve.areaPath} fill="url(#solarCurveFill)" />
                <path
                  d={solarCurve.linePath}
                  fill="none"
                  stroke={solarBrightnessCfg.enabled ? '#F59E0B' : '#94A3B8'}
                  strokeWidth="2"
                  strokeLinejoin="round"
                />

                {/* Current time indicator */}
                <line
                  x1={solarCurve.nowX}
                  x2={solarCurve.nowX}
                  y1={solarCurve.padT}
                  y2={solarCurve.padT + solarCurve.plotH}
                  stroke="#E2E8F0"
                  strokeOpacity="0.35"
                  strokeWidth="1"
                />
                <circle
                  cx={solarCurve.nowX}
                  cy={solarCurve.nowY}
                  r="6"
                  fill={solarBrightnessCfg.enabled ? '#F59E0B' : '#94A3B8'}
                  fillOpacity="0.25"
                />
                <circle
                  cx={solarCurve.nowX}
                  cy={solarCurve.nowY}
                  r="3.2"
                  fill={solarBrightnessCfg.enabled ? '#FBBF24' : '#CBD5E1'}
                  stroke="#0A0C10"
                  strokeWidth="1.2"
                />

                {/* X-axis clock ticks */}
                {[
                  { frac: 0, label: '12a' },
                  { frac: 0.25, label: '6a' },
                  { frac: 0.5, label: '12p' },
                  { frac: 0.75, label: '6p' },
                  { frac: 1, label: '12a' },
                ].map((tick, idx) => (
                  <text
                    key={`${tick.label}-${idx}`}
                    x={solarCurve.padL + tick.frac * solarCurve.plotW}
                    y={solarCurve.svgH - 6}
                    textAnchor={idx === 0 ? 'start' : idx === 4 ? 'end' : 'middle'}
                    fill="#64748B"
                    fontSize="9"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {tick.label}
                  </text>
                ))}
              </svg>
            </div>

            {/* 4-point solar milestone strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="px-2.5 py-1.5 rounded bg-[#11151E] border border-[#1D222E]">
                <div className="text-[10px] text-[#64748B]">Dawn Ramp</div>
                <div className="font-mono tabular-nums text-[#CBD5E1] mt-0.5">
                  {formatClockTime(solarBrightnessNow.dawnStart)}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded bg-[#11151E] border border-[#1D222E]">
                <div className="text-[10px] text-[#64748B]">Full Day ({solarBrightnessCfg.maxBrightness}%)</div>
                <div className="font-mono tabular-nums text-amber-300 mt-0.5">
                  {formatClockTime(solarBrightnessNow.dawnEnd)}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded bg-[#11151E] border border-[#1D222E]">
                <div className="text-[10px] text-[#64748B]">Dusk Dim</div>
                <div className="font-mono tabular-nums text-amber-300 mt-0.5">
                  {formatClockTime(solarBrightnessNow.duskStart)}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded bg-[#11151E] border border-[#1D222E]">
                <div className="text-[10px] text-[#64748B]">Full Dark ({solarBrightnessCfg.minBrightness}%)</div>
                <div className="font-mono tabular-nums text-[#CBD5E1] mt-0.5">
                  {formatClockTime(solarBrightnessNow.duskEnd)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Solar Brightness Affected Light Strips Selector */}
        {(() => {
          const validStripIds = new Set(strips.map((s) => s.id));
          const activeSolarTargets = (solarBrightnessCfg.targetStripIds || []).filter((id) =>
            validStripIds.has(id)
          );
          const isAllSolarStrips = activeSolarTargets.length === 0;
          return (
            <div className="px-5 py-3 border-t border-[#1D222E] bg-[#11151E] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium text-[#64748B] mr-0.5">
                  Affected Strips:
                </span>
                <button
                  type="button"
                  onClick={() => updateSolarBrightness({ targetStripIds: [] })}
                  className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
                    isAllSolarStrips
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                      : 'bg-[#0A0C10] text-[#94A3B8] border-[#1E2430] hover:text-[#E2E8F0]'
                  }`}
                >
                  All Strips ({strips.length})
                </button>
                {strips.map((strip) => {
                  const selected = !isAllSolarStrips && activeSolarTargets.includes(strip.id);
                  return (
                    <button
                      key={strip.id}
                      type="button"
                      onClick={() => toggleSolarStrip(strip.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                          : 'bg-[#0A0C10] text-[#94A3B8] border-[#1E2430] hover:text-[#E2E8F0]'
                      }`}
                      title={`${strip.name} (${strip.device.ip || 'No IP'})`}
                    >
                      {strip.name}
                    </button>
                  );
                })}
              </div>
              <span className="text-[11px] text-[#64748B] font-mono tabular-nums">
                {isAllSolarStrips
                  ? `Applies to all ${strips.length} ${strips.length === 1 ? 'strip' : 'strips'}`
                  : `Applies to ${activeSolarTargets.length} of ${strips.length} strips`}
              </span>
            </div>
          );
        })()}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Rules List (8 cols) */}
        <section className="lg:col-span-8 border border-[#202634] bg-[#11151E] rounded-lg overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[#1D222E]">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">Timer Rules</h3>
              <span className="font-mono tabular-nums text-xs text-[#64748B]">
                ({schedule.rules.length})
              </span>
            </div>

            <button
              type="button"
              onClick={addRule}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Event</span>
            </button>
          </div>

          {lastExecutedNote && (
            <div className="px-5 py-2 border-b border-[#1D222E] text-xs text-emerald-300 bg-emerald-500/10">
              {lastExecutedNote}
            </div>
          )}

          {schedule.rules.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm text-[#94A3B8]">No timer events configured yet.</p>
              <button
                type="button"
                onClick={addRule}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-[#0A0C10] hover:bg-amber-400 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Event</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#1D222E]">
              {schedule.rules.map((rule) => {
                const resolvedWindow = resolveRuleStartTimeForDate(rule, now, schedule.location);
                const fadeMins = getRuleFadeInMinutes(rule);
                const isSolar = rule.triggerType !== 'fixed_time';

                return (
                  <div
                    key={rule.id}
                    className={`p-5 space-y-4 transition-opacity ${
                      rule.enabled ? 'opacity-100' : 'opacity-55'
                    }`}
                  >
                    {/* Rule Header Row */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 flex-1 min-w-[200px]">
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={(e) => updateRule(rule.id, { enabled: e.target.checked })}
                          aria-label={`Enable ${rule.name}`}
                          className="accent-amber-500 w-4 h-4 rounded cursor-pointer shrink-0"
                        />
                        <input
                          type="text"
                          value={rule.name}
                          onChange={(e) => updateRule(rule.id, { name: e.target.value })}
                          aria-label="Rule name"
                          className="bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-1 text-sm font-semibold text-[#F8FAFC] focus:outline-none w-full max-w-[240px]"
                        />
                        <span className="hidden sm:inline text-xs text-[#64748B] whitespace-nowrap">
                          {formatTriggerSummary(rule)}
                          {resolvedWindow
                            ? fadeMins > 0
                              ? ` · Fade ${fadeMins}m (${formatClockTime(resolvedWindow.startAt)} → ${formatClockTime(resolvedWindow.scheduledAt)})`
                              : ` · Today ${formatClockTime(resolvedWindow.scheduledAt)}`
                            : ''}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={testingRuleId === rule.id}
                          onClick={() => handleTest(rule)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#E2E8F0] border border-[#2B3447] transition-colors cursor-pointer whitespace-nowrap"
                          title="Run this rule immediately to test"
                        >
                          <Play className="w-3 h-3 text-amber-400" />
                          <span>{testingRuleId === rule.id ? 'Running…' : 'Test Now'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteRule(rule.id)}
                          aria-label={`Delete ${rule.name}`}
                          className="p-1.5 rounded-md text-[#64748B] hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Trigger & Action Configuration Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-end">
                      {/* Trigger Type */}
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                          When to Trigger
                        </label>
                        <select
                          value={rule.triggerType}
                          onChange={(e) =>
                            updateRule(rule.id, {
                              triggerType: e.target.value as ScheduleTriggerType,
                            })
                          }
                          className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-2 text-xs text-[#E2E8F0] focus:outline-none cursor-pointer"
                        >
                          {TRIGGER_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Offset Minutes OR Fixed Time */}
                      <div className="sm:col-span-4">
                        {isSolar ? (
                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <label className="text-[11px] font-medium text-[#64748B]">
                                Offset Minutes
                              </label>
                              <span className="font-mono tabular-nums text-xs text-amber-300">
                                {rule.offsetMinutes} min
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <input
                                type="range"
                                min={0}
                                max={180}
                                step={5}
                                value={rule.offsetMinutes}
                                onChange={(e) =>
                                  updateRule(rule.id, { offsetMinutes: Number(e.target.value) })
                                }
                                className="studio-slider flex-1"
                              />
                              <input
                                type="number"
                                min={0}
                                max={240}
                                value={rule.offsetMinutes}
                                onChange={(e) =>
                                  updateRule(rule.id, {
                                    offsetMinutes: Math.max(
                                      0,
                                      Math.min(240, Math.round(Number(e.target.value) || 0))
                                    ),
                                  })
                                }
                                className="w-16 bg-[#0A0C10] border border-[#232936] rounded-md px-2 py-1 font-mono tabular-nums text-xs text-[#F8FAFC] focus:border-amber-500 focus:outline-none"
                              />
                            </div>
                          </div>
                        ) : (
                          <div>
                            <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                              Local Clock Time
                            </label>
                            <input
                              type="time"
                              value={rule.fixedTime}
                              onChange={(e) =>
                                updateRule(rule.id, { fixedTime: e.target.value })
                              }
                              className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-1.5 font-mono tabular-nums text-xs text-[#F8FAFC] focus:outline-none"
                            />
                          </div>
                        )}
                      </div>

                      {/* Action */}
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                          Action
                        </label>
                        <select
                          value={rule.action}
                          onChange={(e) => {
                            const nextAction = e.target.value as ScheduleActionType;
                            updateRule(rule.id, {
                              action: nextAction,
                              ...(nextAction === 'turn_off' ? { fadeInMinutes: 0 } : {}),
                            });
                          }}
                          className="w-full bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-2 text-xs text-[#E2E8F0] focus:outline-none cursor-pointer"
                        >
                          {ACTION_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Scene Selection (only when action === start_scene) & Days of Week */}
                    <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1">
                          {DAY_LABELS.map((lbl, dayIdx) => {
                            const active = rule.daysOfWeek.includes(dayIdx);
                            return (
                              <button
                                key={dayIdx}
                                type="button"
                                onClick={() => toggleRuleDay(rule, dayIdx)}
                                className={`w-7 h-7 text-xs font-mono font-medium rounded transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                                    : 'bg-[#0A0C10] text-[#64748B] border border-[#1E2430] hover:text-[#CBD5E1]'
                                }`}
                              >
                                {lbl}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-[#64748B] ml-1">
                          <button
                            type="button"
                            onClick={() => updateRule(rule.id, { daysOfWeek: [...ALL_DAYS] })}
                            className="hover:text-[#CBD5E1] cursor-pointer"
                          >
                            Every day
                          </button>
                          <span>·</span>
                          <button
                            type="button"
                            onClick={() => updateRule(rule.id, { daysOfWeek: [...WEEKDAYS] })}
                            className="hover:text-[#CBD5E1] cursor-pointer"
                          >
                            Weekdays
                          </button>
                          <span>·</span>
                          <button
                            type="button"
                            onClick={() => updateRule(rule.id, { daysOfWeek: [...WEEKENDS] })}
                            className="hover:text-[#CBD5E1] cursor-pointer"
                          >
                            Weekends
                          </button>
                        </div>
                      </div>

                      {rule.action === 'start_scene' && (
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-[#64748B]">Scene:</span>
                          <select
                            value={rule.presetId}
                            onChange={(e) => updateRule(rule.id, { presetId: e.target.value })}
                            className="bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2.5 py-1.5 text-xs text-[#E2E8F0] focus:outline-none cursor-pointer"
                          >
                            <option value="current">Current Strip Layers</option>
                            {presets.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    {/* Fade-In Wakeup Ramp (for start_scene & turn_on) */}
                    {rule.action !== 'turn_off' && (
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#1A1F2B]">
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={fadeMins > 0}
                              onChange={(e) =>
                                updateRule(rule.id, {
                                  fadeInMinutes: e.target.checked ? 30 : 0,
                                })
                              }
                              className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                            />
                            <span className="text-xs font-medium text-[#CBD5E1]">
                              Fade in (0% → 100%)
                            </span>
                          </label>

                          {fadeMins > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="number"
                                min={1}
                                max={180}
                                value={fadeMins}
                                onChange={(e) =>
                                  updateRule(rule.id, {
                                    fadeInMinutes: Math.max(
                                      1,
                                      Math.min(180, Math.round(Number(e.target.value) || 1))
                                    ),
                                  })
                                }
                                aria-label="Fade-in duration in minutes"
                                className="w-16 bg-[#0A0C10] border border-[#232936] focus:border-amber-500 rounded-md px-2 py-1 font-mono tabular-nums text-xs text-[#F8FAFC] focus:outline-none"
                              />
                              <span className="text-[11px] text-[#64748B] mr-1">min</span>
                              {[15, 30, 45, 60].map((mins) => (
                                <button
                                  key={mins}
                                  type="button"
                                  onClick={() => updateRule(rule.id, { fadeInMinutes: mins })}
                                  className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border transition-colors cursor-pointer ${
                                    fadeMins === mins
                                      ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                                      : 'bg-[#0A0C10] border-[#1E2430] text-[#94A3B8] hover:text-[#E2E8F0]'
                                  }`}
                                >
                                  {mins}m
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <span className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                          {fadeMins > 0
                            ? resolvedWindow
                              ? `Starts ${formatClockTime(resolvedWindow.startAt)} (0%) → 100% at ${formatClockTime(resolvedWindow.scheduledAt)}`
                              : `Starts ${fadeMins}m early at 0% → 100% at scheduled time`
                            : 'Instant start at scheduled time'}
                        </span>
                      </div>
                    )}

                    {/* Target Light Strips Selector */}
                    {(() => {
                      const validStripIds = new Set(strips.map((s) => s.id));
                      const activeTargets = (rule.targetStripIds || []).filter((id) =>
                        validStripIds.has(id)
                      );
                      const isAllStrips = activeTargets.length === 0;
                      return (
                        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[#1A1F2B]">
                          <span className="text-[11px] font-medium text-[#64748B] mr-0.5">
                            Target Strips:
                          </span>
                          <button
                            type="button"
                            onClick={() => updateRule(rule.id, { targetStripIds: [] })}
                            className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
                              isAllStrips
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                                : 'bg-[#0A0C10] text-[#94A3B8] border-[#1E2430] hover:text-[#E2E8F0]'
                            }`}
                          >
                            All Strips ({strips.length})
                          </button>
                          {strips.map((strip) => {
                            const selected = !isAllStrips && activeTargets.includes(strip.id);
                            return (
                              <button
                                key={strip.id}
                                type="button"
                                onClick={() => toggleRuleStrip(rule, strip.id)}
                                className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
                                  selected
                                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                                    : 'bg-[#0A0C10] text-[#94A3B8] border-[#1E2430] hover:text-[#E2E8F0]'
                                }`}
                                title={`${strip.name} (${strip.device.ip})`}
                              >
                                {strip.name}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Docker Self-Hosting & Headless Sync Sidebar (4 cols) */}
        <aside className="lg:col-span-4 flex flex-col gap-5">
          <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-4">
            <div className="flex items-start gap-3">
              <Container className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC]">
                  Docker 24/7 Headless Ready
                </h3>
                <p className="text-xs text-[#94A3B8] mt-1 leading-relaxed">
                  A production <span className="font-mono text-[#CBD5E1]">Dockerfile</span> and{' '}
                  <span className="font-mono text-[#CBD5E1]">docker-compose.yml</span> are included in the project root. When self-hosted in Docker on your home network, the server persists schedules to{' '}
                  <span className="font-mono text-[#CBD5E1]">/app/data/eave-state.json</span> and runs all sunrise, sunset, and fixed-time timers headlessly—no browser tab or local bridge script required.
                </p>
              </div>
            </div>

            <div className="bg-[#0A0C10] border border-[#1E2430] rounded-md p-3 font-mono text-xs text-[#CBD5E1] space-y-1">
              <div className="text-[#64748B]"># Set TZ in docker-compose.yml, then launch:</div>
              <div className="text-amber-300">docker compose up -d --build</div>
            </div>

            <div className="text-xs text-[#94A3B8] space-y-1.5 pt-1 border-t border-[#1D222E]">
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Execution Mode</span>
                <span className="font-mono text-[#CBD5E1]">
                  {isCloudHosted ? 'Browser + Bridge' : 'Direct Server / Docker'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Headless Loop</span>
                <span className="font-mono text-[#CBD5E1]">
                  {headlessStreaming ? 'Streaming Active' : 'Idle'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Server Sync</span>
                <span className="font-mono tabular-nums text-[#CBD5E1]">
                  {serverSyncedAt
                    ? new Date(serverSyncedAt).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                        second: '2-digit',
                      })
                    : 'Local Storage'}
                </span>
              </div>
            </div>
          </div>

          <div className="border border-[#202634] bg-[#11151E] rounded-lg p-5 space-y-2.5">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">How Timers Run</h3>
            <ul className="space-y-2 text-xs text-[#94A3B8] list-disc list-inside leading-relaxed">
              <li>
                <strong className="text-[#CBD5E1]">While using Cloud + Bridge</strong>: Keep this tab and{' '}
                <span className="font-mono text-[#CBD5E1]">govee-lan-bridge.mjs</span> open; rules fire automatically on schedule through your local bridge.
              </li>
              <li>
                <strong className="text-[#CBD5E1]">In Docker on your home network</strong>: Uses{' '}
                <span className="font-mono text-[#CBD5E1]">network_mode: host</span> so UDP multicast scan and Razer frames run natively 24/7 even when your browser is closed.
              </li>
              <li>
                <strong className="text-[#CBD5E1]">Clean Shutoff</strong>: Turn Off rules automatically stop the Razer stream, send{' '}
                <span className="font-mono text-[#CBD5E1]">0xB1</span> disable, and power off the lights.
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
};
