import { isSupabaseConfigured } from './supabase';
import { sbExportCsv, supabaseApiDispatch } from './supabase-backend';
import type { LeadFilters } from './types';

export class ApiError extends Error {
  status: number;
  code?: string;
  field?: string;
  constructor(message: string, status: number, code?: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { bearerToken?: string } = {},
): Promise<T> {
  if (isSupabaseConfigured) {
    try {
      return await supabaseApiDispatch<T>(path, options);
    } catch (err) {
      if (err && typeof err === 'object' && 'status' in err && 'message' in err) {
        const e = err as { message: string; status: number; code?: string; field?: string };
        throw new ApiError(e.message, e.status, e.code, e.field);
      }
      throw new ApiError(err instanceof Error ? err.message : 'Request failed.', 500);
    }
  }

  const { bearerToken, ...fetchOpts } = options;
  const headers = new Headers(fetchOpts.headers);
  headers.set('X-Requested-With', 'LeadTrack');
  if (typeof fetchOpts.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (bearerToken) {
    headers.set('Authorization', `Bearer ${bearerToken}`);
  }

  const res = await fetch(path, {
    ...fetchOpts,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let payload: { error?: string; code?: string; field?: string } = {};
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
    throw new ApiError(
      payload.error ?? `Request failed (${res.status})`,
      res.status,
      payload.code,
      payload.field,
    );
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export function buildLeadQueryString(filters: LeadFilters): string {
  const params = new URLSearchParams();
  if (filters.search?.trim()) params.set('search', filters.search.trim());
  if (filters.monthIst) params.set('monthIst', filters.monthIst);
  if (filters.issuedMonthIst) params.set('issuedMonthIst', filters.issuedMonthIst);
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters.dateTo) params.set('dateTo', filters.dateTo);
  if (filters.doId) params.set('doId', String(filters.doId));
  if (filters.agentId) params.set('agentId', String(filters.agentId));
  if (filters.stageId) params.set('stageId', String(filters.stageId));
  if (filters.category) params.set('category', filters.category);
  if (filters.productId) params.set('productId', String(filters.productId));
  if (filters.sourceId) params.set('sourceId', String(filters.sourceId));
  if (filters.area?.trim()) params.set('area', filters.area.trim());
  if (filters.staleOnly) params.set('staleOnly', 'true');
  if (filters.followUpDue) params.set('followUpDue', 'true');
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export async function downloadCsvExport(filters: LeadFilters): Promise<void> {
  if (isSupabaseConfigured) {
    await sbExportCsv(filters);
    return;
  }
  const qs = buildLeadQueryString(filters);
  const res = await fetch(`/api/leads/export${qs}`, {
    credentials: 'include',
    headers: { 'X-Requested-With': 'LeadTrack' },
  });
  if (!res.ok) {
    throw new ApiError('Failed to export CSV.', res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leadtrack-leads-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
