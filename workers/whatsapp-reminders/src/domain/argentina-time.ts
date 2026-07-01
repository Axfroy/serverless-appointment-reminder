import type { DateWindow } from '../types.ts';

export const ARGENTINA_TIME_ZONE = 'America/Argentina/Buenos_Aires';
export const ARGENTINA_UTC_OFFSET = '-03:00';

function getArgentinaDateParts(date: Date): { day: number; month: number; year: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    month: '2-digit',
    timeZone: ARGENTINA_TIME_ZONE,
    year: 'numeric',
  }).formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));

  return {
    day: Number(byType.get('day')),
    month: Number(byType.get('month')),
    year: Number(byType.get('year')),
  };
}

function formatDateFromUtc(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addLocalDays(parts: { day: number; month: number; year: number }, days: number): string {
  return formatDateFromUtc(new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days)));
}

export function getArgentinaDateWindow(now: Date, daysFromNow = 1): DateWindow {
  const today = getArgentinaDateParts(now);
  const targetDate = addLocalDays(today, daysFromNow);
  const nextDate = addLocalDays(today, daysFromNow + 1);

  return {
    targetDate,
    timeMax: `${nextDate}T00:00:00${ARGENTINA_UTC_OFFSET}`,
    timeMin: `${targetDate}T00:00:00${ARGENTINA_UTC_OFFSET}`,
  };
}

export function formatSessionDateLabel(startAt: string): string {
  return new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: ARGENTINA_TIME_ZONE,
    weekday: 'long',
  })
    .format(new Date(startAt))
    .replace(',', '');
}

export function formatSessionTimeLabel(startAt: string): string {
  return new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit',
    hour12: false,
    minute: '2-digit',
    timeZone: ARGENTINA_TIME_ZONE,
  }).format(new Date(startAt));
}
