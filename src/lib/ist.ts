const IST_TZ = 'Asia/Kolkata';

/**
 * Returns the YYYY-MM month key in India Standard Time (IST / UTC+05:30).
 * Ensures activity near midnight at month-end counts in the correct IST month (TC22).
 */
export function getISTMonthKey(input: Date | string | number = new Date()): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(d);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  return `${year}-${month}`;
}

/**
 * Returns the YYYY-MM-DD date string in India Standard Time (IST).
 */
export function getISTDateString(input: Date | string | number = new Date()): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Converts a YYYY-MM month key into UTC Date boundaries covering the exact IST month:
 * [YYYY-MM-01T00:00:00+05:30, nextMonth-01T00:00:00+05:30)
 */
export function getISTMonthBounds(monthKey: string): { start: Date; end: Date } {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) {
    return getISTMonthBounds(getISTMonthKey());
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const start = new Date(`${year}-${String(month).padStart(2, '0')}-01T00:00:00+05:30`);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const end = new Date(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+05:30`);
  return { start, end };
}

/**
 * Converts a YYYY-MM-DD IST date string into start/end UTC Dates for inclusive filtering.
 */
export function getISTDayStart(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00+05:30`);
}

export function getISTDayEnd(dateStr: string): Date {
  return new Date(`${dateStr}T23:59:59.999+05:30`);
}

export function formatISTDateTime(input: Date | string | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export function formatISTDate(input: Date | string | null | undefined): string {
  if (!input) return '—';
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const d = new Date(`${input}T12:00:00+05:30`);
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: IST_TZ,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d);
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatMonthLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  const d = new Date(`${match[1]}-${match[2]}-15T12:00:00+05:30`);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    month: 'long',
    year: 'numeric',
  }).format(d);
}

export function shiftISTMonth(monthKey: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  const base = match ? { y: Number(match[1]), m: Number(match[2]) } : { y: 2026, m: 1 };
  const total = base.y * 12 + (base.m - 1) + delta;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return `${y}-${String(m).padStart(2, '0')}`;
}

export function formatINR(value: number | string | null | undefined, compact = false): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '₹0';
  if (compact) {
    if (num >= 10000000) return `₹${(num / 10000000).toFixed(2)} Cr`;
    if (num >= 100000) return `₹${(num / 100000).toFixed(2)} L`;
    if (num >= 1000) return `₹${(num / 1000).toFixed(1)}K`;
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(num);
}

export function toSafeNumber(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

export function safePercent(
  actual: number | string | null | undefined,
  target: number | string | null | undefined,
): number {
  const safeActual = Number(actual ?? 0);
  const safeTarget = Number(target ?? 0);
  if (
    !Number.isFinite(safeTarget) ||
    safeTarget <= 0 ||
    !Number.isFinite(safeActual) ||
    safeActual < 0
  ) {
    return 0;
  }
  const raw = (safeActual / safeTarget) * 100;
  if (!Number.isFinite(raw)) {
    return 0;
  }
  return Math.round((raw + Number.EPSILON) * 100) / 100;
}

export function computeOverallPercent(
  items: Array<{
    actual: number | string | null | undefined;
    target: number | string | null | undefined;
  }>,
): number {
  const validPercents = items
    .filter((item) => {
      const t = Number(item.target ?? 0);
      return Number.isFinite(t) && t > 0;
    })
    .map((item) => Math.min(100, Math.max(0, safePercent(item.actual, item.target))));

  if (validPercents.length === 0) return 0;
  const avg = validPercents.reduce((sum, p) => sum + p, 0) / validPercents.length;
  return Number.isFinite(avg) ? Math.round((avg + Number.EPSILON) * 100) / 100 : 0;
}

export function normalizeIndianMobile(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

export function isValidIndianMobile(raw: string): boolean {
  const normalized = normalizeIndianMobile(raw);
  return /^[6-9]\d{9}$/.test(normalized);
}

export function isLeadStale(lastActivityAt: Date | string, stageCategory: string, nowMs = Date.now()): boolean {
  if (stageCategory === 'won' || stageCategory === 'lost') return false;
  const lastMs = lastActivityAt instanceof Date ? lastActivityAt.getTime() : new Date(lastActivityAt).getTime();
  if (Number.isNaN(lastMs)) return false;
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  return nowMs - lastMs >= fourteenDaysMs;
}
