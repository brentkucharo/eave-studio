import type { ScheduleRule, SolarBrightnessConfig, SolarLocation } from '../types/lighting.ts';

/**
 * Pure offline NOAA Solar Position Algorithm for computing local sunrise & sunset.
 * Zero external API keys or network dependencies — works identically in browser,
 * Node.js, and Docker containers anywhere on Earth.
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const ZENITH_OFFICIAL = 90.833; // Official sunrise/sunset zenith (includes atmospheric refraction)

export interface SolarTimes {
  sunrise: Date | null;
  sunset: Date | null;
  solarNoon: Date;
  daylightMinutes: number | null;
}

export const PRESET_CITIES: SolarLocation[] = [
  { label: 'New York, NY', latitude: 40.7128, longitude: -74.006 },
  { label: 'Chicago, IL', latitude: 41.8781, longitude: -87.6298 },
  { label: 'Denver, CO', latitude: 39.7392, longitude: -104.9903 },
  { label: 'Los Angeles, CA', latitude: 34.0522, longitude: -118.2437 },
  { label: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321 },
  { label: 'Dallas, TX', latitude: 32.7767, longitude: -96.797 },
  { label: 'Atlanta, GA', latitude: 33.749, longitude: -84.388 },
  { label: 'Phoenix, AZ', latitude: 33.4484, longitude: -112.074 },
  { label: 'Miami, FL', latitude: 25.7617, longitude: -80.1918 },
  { label: 'Minneapolis, MN', latitude: 44.9778, longitude: -93.265 },
  { label: 'Boston, MA', latitude: 42.3601, longitude: -71.0589 },
  { label: 'Toronto, ON', latitude: 43.6532, longitude: -79.3832 },
  { label: 'London, UK', latitude: 51.5072, longitude: -0.1276 },
  { label: 'Sydney, AU', latitude: -33.8688, longitude: 151.2093 },
];

function toJulianDay(year: number, month: number, day: number): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + B - 1524.5;
}

/**
 * Calculates local Sunrise, Sunset, and Solar Noon for the calendar date of `date`
 * in the runtime's local timezone.
 */
export function calculateSolarTimes(
  date: Date,
  latitude: number,
  longitude: number
): SolarTimes {
  const lat = Math.max(-89.9, Math.min(89.9, latitude));
  const lng = Math.max(-180, Math.min(180, longitude));

  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();

  // Local midday for accurate DST timezone offset on that specific date
  const localMidnight = new Date(year, month - 1, day, 0, 0, 0, 0);
  const localNoonProbe = new Date(year, month - 1, day, 12, 0, 0, 0);
  // getTimezoneOffset() is minutes WEST of UTC (e.g. +480 for PST / UTC-8)
  const tzOffsetHours = -localNoonProbe.getTimezoneOffset() / 60;

  const jd = toJulianDay(year, month, day) + 0.5 - tzOffsetHours / 24;
  const jc = (jd - 2451545.0) / 36525.0;

  const geomMeanLongSun = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
  const geomMeanAnomSun = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
  const eccentEarthOrbit = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);

  const sunEqOfCtr =
    Math.sin(geomMeanAnomSun * DEG_TO_RAD) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) +
    Math.sin(2 * geomMeanAnomSun * DEG_TO_RAD) * (0.019993 - 0.000101 * jc) +
    Math.sin(3 * geomMeanAnomSun * DEG_TO_RAD) * 0.000289;

  const sunTrueLong = geomMeanLongSun + sunEqOfCtr;
  const omega = 125.04 - 1934.136 * jc;
  const sunAppLong = sunTrueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG_TO_RAD);

  const meanObliqEcliptic =
    23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60;
  const obliqCorr = meanObliqEcliptic + 0.00256 * Math.cos(omega * DEG_TO_RAD);

  const sunDeclin =
    Math.asin(Math.sin(obliqCorr * DEG_TO_RAD) * Math.sin(sunAppLong * DEG_TO_RAD)) * RAD_TO_DEG;

  const y = Math.tan((obliqCorr / 2) * DEG_TO_RAD) ** 2;
  const eqOfTime =
    4 *
    RAD_TO_DEG *
    (y * Math.sin(2 * geomMeanLongSun * DEG_TO_RAD) -
      2 * eccentEarthOrbit * Math.sin(geomMeanAnomSun * DEG_TO_RAD) +
      4 *
        eccentEarthOrbit *
        y *
        Math.sin(geomMeanAnomSun * DEG_TO_RAD) *
        Math.cos(2 * geomMeanLongSun * DEG_TO_RAD) -
      0.5 * y * y * Math.sin(4 * geomMeanLongSun * DEG_TO_RAD) -
      1.25 * eccentEarthOrbit * eccentEarthOrbit * Math.sin(2 * geomMeanAnomSun * DEG_TO_RAD));

  const cosHa =
    Math.cos(ZENITH_OFFICIAL * DEG_TO_RAD) /
      (Math.cos(lat * DEG_TO_RAD) * Math.cos(sunDeclin * DEG_TO_RAD)) -
    Math.tan(lat * DEG_TO_RAD) * Math.tan(sunDeclin * DEG_TO_RAD);

  const solarNoonFrac = (720 - 4 * lng - eqOfTime + tzOffsetHours * 60) / 1440;
  const solarNoon = new Date(localMidnight.getTime() + solarNoonFrac * 86400000);

  if (cosHa > 1 || cosHa < -1) {
    // Polar night or midnight sun
    return {
      sunrise: null,
      sunset: null,
      solarNoon,
      daylightMinutes: cosHa < -1 ? 1440 : 0,
    };
  }

  const haSunriseDeg = Math.acos(cosHa) * RAD_TO_DEG;
  const sunriseFrac = solarNoonFrac - (haSunriseDeg * 4) / 1440;
  const sunsetFrac = solarNoonFrac + (haSunriseDeg * 4) / 1440;

  const sunrise = new Date(localMidnight.getTime() + sunriseFrac * 86400000);
  const sunset = new Date(localMidnight.getTime() + sunsetFrac * 86400000);
  const daylightMinutes = Math.round((sunset.getTime() - sunrise.getTime()) / 60000);

  return { sunrise, sunset, solarNoon, daylightMinutes };
}

/**
 * Resolves a ScheduleRule to its exact Date on the specified calendar day.
 */
export function resolveRuleTimeForDate(
  rule: ScheduleRule,
  date: Date,
  location: SolarLocation
): Date | null {
  const offsetMs = Math.max(0, Math.min(360, Math.round(rule.offsetMinutes || 0))) * 60000;

  if (rule.triggerType === 'fixed_time') {
    const match = /^(\d{1,2}):(\d{2})$/.exec((rule.fixedTime || '').trim());
    if (!match) return null;
    const hh = Math.max(0, Math.min(23, Number(match[1])));
    const mm = Math.max(0, Math.min(59, Number(match[2])));
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hh, mm, 0, 0);
  }

  const solar = calculateSolarTimes(date, location.latitude, location.longitude);
  if (rule.triggerType === 'before_sunset') {
    return solar.sunset ? new Date(solar.sunset.getTime() - offsetMs) : null;
  }
  if (rule.triggerType === 'after_sunset') {
    return solar.sunset ? new Date(solar.sunset.getTime() + offsetMs) : null;
  }
  if (rule.triggerType === 'before_sunrise') {
    return solar.sunrise ? new Date(solar.sunrise.getTime() - offsetMs) : null;
  }
  if (rule.triggerType === 'after_sunrise') {
    return solar.sunrise ? new Date(solar.sunrise.getTime() + offsetMs) : null;
  }
  return null;
}

export function getRuleFadeInMinutes(rule: ScheduleRule): number {
  if (rule.action === 'turn_off') return 0;
  return Math.max(0, Math.min(180, Math.round(Number(rule.fadeInMinutes) || 0)));
}

export interface ResolvedRuleWindow {
  scheduledAt: Date;
  startAt: Date;
  fadeInMinutes: number;
}

/**
 * Resolves a rule's scheduled target time and its fade-in start time (which occurs
 * `fadeInMinutes` before `scheduledAt` when fade-in is enabled).
 */
export function resolveRuleStartTimeForDate(
  rule: ScheduleRule,
  date: Date,
  location: SolarLocation
): ResolvedRuleWindow | null {
  const scheduledAt = resolveRuleTimeForDate(rule, date, location);
  if (!scheduledAt) return null;
  const fadeInMinutes = getRuleFadeInMinutes(rule);
  const startAt =
    fadeInMinutes > 0
      ? new Date(scheduledAt.getTime() - fadeInMinutes * 60000)
      : scheduledAt;
  return { scheduledAt, startAt, fadeInMinutes };
}

/**
 * Computes gradual perceptual brightness (0 -> targetBrightness) during a scheduled fade-in.
 * Uses a gentle power curve (t^1.6) so LEDs awaken smoothly from dark without jumping bright
 * immediately, reaching full targetBrightness (100%) right at endMs.
 */
export function computeFadeInBrightness(
  nowMs: number,
  startMs: number,
  endMs: number,
  targetBrightness = 100
): number {
  const clampedTarget = Math.max(1, Math.min(100, targetBrightness));
  if (endMs <= startMs || nowMs >= endMs) return clampedTarget;
  if (nowMs <= startMs) return 0;
  const t = Math.max(0, Math.min(1, (nowMs - startMs) / (endMs - startMs)));
  return clampedTarget * Math.pow(t, 1.6);
}

export interface NextOccurrence {
  rule: ScheduleRule;
  triggerAt: Date;
  scheduledAt: Date;
  fadeInMinutes: number;
}

/**
 * Finds the next upcoming enabled rule occurrence over the next 8 days.
 * Accounts for fade-in lead times (including cross-midnight fade-in starts).
 */
export function findNextScheduledEvent(
  rules: ScheduleRule[],
  location: SolarLocation,
  now: Date = new Date()
): NextOccurrence | null {
  let earliest: NextOccurrence | null = null;

  for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
    const candidateDay = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + dayOffset,
      12,
      0,
      0,
      0
    );
    const dow = candidateDay.getDay();

    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (!Array.isArray(rule.daysOfWeek) || !rule.daysOfWeek.includes(dow)) continue;

      const resolved = resolveRuleStartTimeForDate(rule, candidateDay, location);
      if (!resolved) continue;
      if (resolved.startAt.getTime() <= now.getTime()) continue;

      if (!earliest || resolved.startAt.getTime() < earliest.triggerAt.getTime()) {
        earliest = {
          rule,
          triggerAt: resolved.startAt,
          scheduledAt: resolved.scheduledAt,
          fadeInMinutes: resolved.fadeInMinutes,
        };
      }
    }

    if (earliest && dayOffset >= 2) {
      break;
    }
  }

  return earliest;
}

export function formatClockTime(date: Date | null): string {
  if (!date) return '—';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatTriggerSummary(rule: ScheduleRule): string {
  const m = Math.max(0, Math.round(rule.offsetMinutes || 0));
  switch (rule.triggerType) {
    case 'before_sunset':
      return m === 0 ? 'At Sunset' : `${m} min before Sunset`;
    case 'after_sunset':
      return m === 0 ? 'At Sunset' : `${m} min after Sunset`;
    case 'before_sunrise':
      return m === 0 ? 'At Sunrise' : `${m} min before Sunrise`;
    case 'after_sunrise':
      return m === 0 ? 'At Sunrise' : `${m} min after Sunrise`;
    case 'fixed_time': {
      const match = /^(\d{1,2}):(\d{2})$/.exec((rule.fixedTime || '').trim());
      if (!match) return rule.fixedTime || 'Fixed time';
      const d = new Date(2026, 0, 1, Number(match[1]), Number(match[2]));
      return formatClockTime(d);
    }
  }
}

export function formatRelativeDuration(target: Date, now: Date = new Date()): string {
  const diffMin = Math.max(0, Math.round((target.getTime() - now.getTime()) / 60000));
  if (diffMin < 1) return 'in <1 min';
  if (diffMin < 60) return `in ${diffMin} min`;
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hrs < 24) {
    return mins > 0 ? `in ${hrs}h ${mins}m` : `in ${hrs}h`;
  }
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `in ${days}d ${remHrs}h` : `in ${days}d`;
}

export const DEFAULT_SOLAR_BRIGHTNESS: SolarBrightnessConfig = {
  enabled: false,
  minBrightness: 30,
  maxBrightness: 100,
  twilightMinutes: 60,
  targetStripIds: [],
};

export function normalizeSolarBrightness(
  raw?: Partial<SolarBrightnessConfig> | null
): SolarBrightnessConfig {
  const maxBrightness = Math.max(
    5,
    Math.min(100, Math.round(Number(raw?.maxBrightness ?? DEFAULT_SOLAR_BRIGHTNESS.maxBrightness)))
  );
  const minBrightness = Math.max(
    5,
    Math.min(
      maxBrightness,
      Math.round(Number(raw?.minBrightness ?? DEFAULT_SOLAR_BRIGHTNESS.minBrightness))
    )
  );
  const twilightMinutes = Math.max(
    15,
    Math.min(180, Math.round(Number(raw?.twilightMinutes ?? DEFAULT_SOLAR_BRIGHTNESS.twilightMinutes)))
  );
  const targetStripIds = Array.isArray(raw?.targetStripIds)
    ? Array.from(
        new Set(
          raw.targetStripIds
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim().slice(0, 64))
        )
      ).slice(0, 16)
    : [];
  return {
    enabled: Boolean(raw?.enabled),
    minBrightness,
    maxBrightness,
    twilightMinutes,
    targetStripIds,
  };
}

export function isStripAffectedBySolarBrightness(
  stripId: string,
  rawConfig?: Partial<SolarBrightnessConfig> | null
): boolean {
  if (!rawConfig?.enabled) return false;
  const targets = Array.isArray(rawConfig.targetStripIds)
    ? rawConfig.targetStripIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
    : [];
  if (targets.length === 0) return true;
  return targets.includes(stripId);
}

export type SolarBrightnessPhase = 'day' | 'dusk' | 'night' | 'dawn';

export interface SolarBrightnessState {
  brightness: number; // 5..100 integer
  factor: number; // 0 (fully dark / min) .. 1 (daylight / max)
  phase: SolarBrightnessPhase;
  phaseLabel: string;
  dawnStart: Date | null;
  dawnEnd: Date | null;
  duskStart: Date | null;
  duskEnd: Date | null;
}

function cosineEase(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}

/**
 * Computes brightness based on local sunrise/sunset:
 *  - Daylight (sunrise .. sunset): maxBrightness
 *  - Dusk (sunset .. sunset + twilightMinutes): smooth cosine ramp max -> min
 *  - Full Dark (night): minBrightness
 *  - Dawn (sunrise - twilightMinutes .. sunrise): smooth cosine ramp min -> max
 */
export function calculateSolarBrightness(
  now: Date,
  location: SolarLocation,
  rawConfig?: Partial<SolarBrightnessConfig> | null
): SolarBrightnessState {
  const cfg = normalizeSolarBrightness(rawConfig);
  const today = calculateSolarTimes(now, location.latitude, location.longitude);
  const twilightMs = cfg.twilightMinutes * 60000;

  if (!today.sunrise || !today.sunset) {
    const isMidnightSun = (today.daylightMinutes ?? 0) >= 720;
    const factor = isMidnightSun ? 1 : 0;
    return {
      brightness: isMidnightSun ? cfg.maxBrightness : cfg.minBrightness,
      factor,
      phase: isMidnightSun ? 'day' : 'night',
      phaseLabel: isMidnightSun ? 'Daylight (Max)' : 'Fully Dark (Min)',
      dawnStart: null,
      dawnEnd: null,
      duskStart: null,
      duskEnd: null,
    };
  }

  const dawnStart = new Date(today.sunrise.getTime() - twilightMs);
  const dawnEnd = today.sunrise;
  const duskStart = today.sunset;
  const duskEnd = new Date(today.sunset.getTime() + twilightMs);

  const tNow = now.getTime();
  let factor = 0;
  let phase: SolarBrightnessPhase = 'night';

  if (tNow >= dawnEnd.getTime() && tNow <= duskStart.getTime()) {
    factor = 1;
    phase = 'day';
  } else if (tNow < dawnEnd.getTime()) {
    // Check dawn ramp before today's sunrise
    let dawnFactor = 0;
    if (tNow >= dawnStart.getTime()) {
      dawnFactor = cosineEase((tNow - dawnStart.getTime()) / twilightMs);
    }

    // Also check if yesterday's dusk twilight carried past midnight (high-latitude summer)
    let prevDuskFactor = 0;
    const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0);
    const yesterday = calculateSolarTimes(yesterdayDate, location.latitude, location.longitude);
    if (yesterday.sunset) {
      const prevDuskEnd = yesterday.sunset.getTime() + twilightMs;
      if (tNow <= prevDuskEnd) {
        prevDuskFactor = cosineEase(1 - (tNow - yesterday.sunset.getTime()) / twilightMs);
      }
    }

    if (dawnFactor >= prevDuskFactor && dawnFactor > 0) {
      factor = dawnFactor;
      phase = 'dawn';
    } else if (prevDuskFactor > 0) {
      factor = prevDuskFactor;
      phase = 'dusk';
    } else {
      factor = 0;
      phase = 'night';
    }
  } else {
    // After today's sunset
    let duskFactor = 0;
    if (tNow <= duskEnd.getTime()) {
      duskFactor = cosineEase(1 - (tNow - duskStart.getTime()) / twilightMs);
    }

    // Also check if tomorrow's dawn twilight starts before midnight (high-latitude summer)
    let nextDawnFactor = 0;
    const tomorrowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12, 0, 0, 0);
    const tomorrow = calculateSolarTimes(tomorrowDate, location.latitude, location.longitude);
    if (tomorrow.sunrise) {
      const nextDawnStart = tomorrow.sunrise.getTime() - twilightMs;
      if (tNow >= nextDawnStart) {
        nextDawnFactor = cosineEase((tNow - nextDawnStart) / twilightMs);
      }
    }

    if (duskFactor >= nextDawnFactor && duskFactor > 0) {
      factor = duskFactor;
      phase = 'dusk';
    } else if (nextDawnFactor > 0) {
      factor = nextDawnFactor;
      phase = 'dawn';
    } else {
      factor = 0;
      phase = 'night';
    }
  }

  const brightness = Math.round(
    cfg.minBrightness + (cfg.maxBrightness - cfg.minBrightness) * factor
  );

  const phaseLabel =
    phase === 'day'
      ? 'Daylight (Max)'
      : phase === 'dusk'
        ? 'Dusk Dimming'
        : phase === 'dawn'
          ? 'Dawn Brightening'
          : 'Fully Dark (Min)';

  return {
    brightness: Math.max(5, Math.min(100, brightness)),
    factor,
    phase,
    phaseLabel,
    dawnStart,
    dawnEnd,
    duskStart,
    duskEnd,
  };
}
