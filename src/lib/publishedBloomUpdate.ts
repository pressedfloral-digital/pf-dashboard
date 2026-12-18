import { mondayOf } from '@/lib/designInventory';

const STUDIO_TIME_ZONES = {
  Utah: 'America/Denver',
  Georgia: 'America/New_York',
} as const;

export type BloomUpdateLocation = keyof typeof STUDIO_TIME_ZONES;

export function isIntakeMonday(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return date.getUTCDay() === 1 && date.toISOString().slice(0, 10) === value;
}

export function publishedDesignMonday(
  location: BloomUpdateLocation, sentAt: string, weeksUntilDesigned: number,
): string | null {
  if (typeof sentAt !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(sentAt)
      || !Number.isSafeInteger(weeksUntilDesigned) || weeksUntilDesigned < 0) return null;
  const sent = new Date(sentAt);
  if (!Number.isFinite(sent.getTime())) return null;
  // Use the studio's calendar in both the browser and the service.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: STUDIO_TIME_ZONES[location], year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(sent);
  const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const sentMonday = mondayOf(`${year.padStart(4, '0')}-${month}-${day}`);
  const estimate = new Date(`${sentMonday}T00:00:00Z`);
  estimate.setUTCDate(estimate.getUTCDate() + weeksUntilDesigned * 7);
  return Number.isFinite(estimate.getTime()) && estimate.getUTCFullYear() <= 9999
    ? estimate.toISOString().slice(0, 10)
    : null;
}
