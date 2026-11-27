import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Container,
  LocateFixed,
  Play,
  Plus,
  Sunrise,
  Sunset,
  Trash2,
} from 'lucide-react';
import {
  calculateSolarTimes,
  findNextScheduledEvent,
  formatClockTime,
  formatRelativeDuration,
  formatTriggerSummary,
  PRESET_CITIES,
  resolveRuleTimeForDate,
} from '../engine/solarCalc';
import type {
  ScenePreset,
  ScheduleActionType,
  ScheduleConfig,
  ScheduleRule,
  ScheduleTriggerType,
  SolarLocation,
} from '../types/lighting';

interface SchedulePanelProps {
  schedule: ScheduleConfig;
  onUpdateSchedule: (next: ScheduleConfig) => void;
  presets: ScenePreset[];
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

  const addRule = (template: 'before_sunset' | 'before_sunrise' | 'fixed_off' | 'custom') => {
    const id = `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let nextRule: ScheduleRule;
    if (template === 'before_sunset') {
      nextRule = {
        id,
        name: 'Pre-Sunset Twinkle',
        enabled: true,
        daysOfWeek: [...ALL_DAYS],
        triggerType: 'before_sunset',
        offsetMinutes: 30,
        fixedTime: '18:00',
        action: 'start_scene',
        presetId: presets[0]?.id || 'current',
      };
    } else if (template === 'before_sunrise') {
      nextRule = {
        id,
        name: 'Pre-Sunrise Glow',
        enabled: true,
        daysOfWeek: [...ALL_DAYS],
        triggerType: 'before_sunrise',
        offsetMinutes: 45,
        fixedTime: '06:00',
        action: 'start_scene',
        presetId: presets[0]?.id || 'current',
      };
    } else if (template === 'fixed_off') {
      nextRule = {
        id,
        name: 'Nighttime Shutoff',
        enabled: true,
        daysOfWeek: [...ALL_DAYS],
        triggerType: 'fixed_time',
        offsetMinutes: 0,
        fixedTime: '23:00',
        action: 'turn_off',
        presetId: 'current',
      };
    } else {
      nextRule = {
        id,
        name: 'Custom Timer',
        enabled: true,
        daysOfWeek: [...ALL_DAYS],
        triggerType: 'fixed_time',
        offsetMinutes: 15,
        fixedTime: '20:00',
        action: 'turn_on',
        presetId: 'current',
      };
    }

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
                  {formatClockTime(nextEvent.triggerAt)} · {formatRelativeDuration(nextEvent.triggerAt, now)}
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

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => addRule('before_sunset')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-amber-500 hover:bg-amber-400 text-[#0A0C10] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Before Sunset</span>
              </button>
              <button
                type="button"
                onClick={() => addRule('before_sunrise')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#E2E8F0] border border-[#2B3447] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Before Sunrise</span>
              </button>
              <button
                type="button"
                onClick={() => addRule('fixed_off')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#1B2130] hover:bg-[#232B3E] text-[#E2E8F0] border border-[#2B3447] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Fixed Time Off</span>
              </button>
            </div>
          </div>

          {lastExecutedNote && (
            <div className="px-5 py-2 border-b border-[#1D222E] text-xs text-emerald-300 bg-emerald-500/10">
              {lastExecutedNote}
            </div>
          )}

          {schedule.rules.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm text-[#94A3B8]">No timer rules configured yet.</p>
              <button
                type="button"
                onClick={() => addRule('before_sunset')}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-[#0A0C10] hover:bg-amber-400 cursor-pointer"
              >
                Create Sunset Rule
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#1D222E]">
              {schedule.rules.map((rule) => {
                const resolvedToday = resolveRuleTimeForDate(rule, now, schedule.location);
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
                          {resolvedToday ? ` · Today ${formatClockTime(resolvedToday)}` : ''}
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
                          onChange={(e) =>
                            updateRule(rule.id, {
                              action: e.target.value as ScheduleActionType,
                            })
                          }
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
                            <option value="current">Current Studio Layers</option>
                            {presets.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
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
