import type { ScheduleRule, SolarLocation } from '../types/lighting.ts';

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

export interface NextOccurrence {
  rule: ScheduleRule;
  triggerAt: Date;
}

/**
 * Finds the next upcoming enabled rule occurrence over the next 8 days.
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

      const resolved = resolveRuleTimeForDate(rule, candidateDay, location);
      if (!resolved) continue;
      if (resolved.getTime() <= now.getTime()) continue;

      if (!earliest || resolved.getTime() < earliest.triggerAt.getTime()) {
        earliest = { rule, triggerAt: resolved };
      }
    }

    if (earliest && dayOffset >= 1) {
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
