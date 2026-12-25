import {
  getISTDateString,
  getISTDayEnd,
  getISTDayStart,
  getISTMonthBounds,
  getISTMonthKey,
  isLeadStale,
  isValidIndianMobile,
  normalizeIndianMobile,
  safePercent,
  shiftISTMonth,
} from './ist';
import { supabase } from './supabase';
import type {
  AgentTargetRow,
  AuthUser,
  DashboardSummary,
  LeadActivityEntry,
  LeadDetail,
  LeadFilters,
  LeadItem,
  LeadSource,
  MeetingItem,
  MeetingStatus,
  MetadataBundle,
  Product,
  Stage,
  StageCategory,
  StageHistoryEntry,
  TeamUser,
  UserRole,
} from './types';

class SupabaseApiError extends Error {
  status: number;
  code?: string;
  field?: string;
  constructor(message: string, status = 400, code?: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

function getClient() {
  if (!supabase) {
    throw new SupabaseApiError('Supabase is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.', 500);
  }
  return supabase;
}

interface ProfileRow {
  id: string;
  email: string;
  name: string;
  mobile: string;
  role: UserRole;
  do_id: string | null;
  is_active: boolean;
  created_at: string;
}

interface StageRow {
  id: number;
  name: string;
  category: StageCategory;
  sort_order: number;
  color_hex: string;
  is_active: boolean;
}

interface ProductRow {
  id: number;
  name: string;
  code: string;
  description: string;
  is_active: boolean;
}

interface SourceRow {
  id: number;
  name: string;
  is_active: boolean;
}

interface LeadRow {
  id: number;
  client_mutation_id: string | null;
  agent_id: string;
  do_id: string;
  created_by_id: string;
  name: string;
  mobile: string;
  mobile_normalized: string;
  area: string;
  occupation: string;
  source_id: number;
  product_id: number;
  expected_annual_premium: number | string;
  actual_annual_premium: number | string | null;
  stage_id: number;
  notes: string;
  next_follow_up_date: string | null;
  policy_issued_at: string | null;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
}

interface HistoryRow {
  id: number;
  lead_id: number;
  from_stage_id: number | null;
  to_stage_id: number;
  changed_by_id: string;
  note: string;
  changed_at: string;
}

interface ActivityRow {
  id: number;
  lead_id: number;
  user_id: string;
  activity_type: string;
  summary: string;
  follow_up_date: string | null;
  visited_at: string | null;
  created_at: string;
}

interface MeetingRow {
  id: number;
  lead_id: number;
  requested_by_id: string;
  requested_to_id: string;
  scheduled_at: string;
  status: MeetingStatus;
  request_note: string;
  response_reason: string;
  outcome: string;
  completed_at: string | null;
  responded_by_id: string | null;
  created_at: string;
  updated_at: string;
}

interface TargetRow {
  id: number;
  agent_id: string;
  do_id: string;
  month_ist: string;
  leads_target: number;
  meetings_target: number;
  policies_target: number;
  premium_target: number | string;
}

function daysSince(iso: string, nowMs = Date.now()): number {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return 0;
  return Math.max(0, Math.floor((nowMs - ms) / (24 * 60 * 60 * 1000)));
}

function csvCell(val: unknown): string {
  let str = val === null || val === undefined ? '' : String(val);
  // Formula-injection guard for Excel / Sheets exports
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function requireActiveProfile(): Promise<AuthUser> {
  const sb = getClient();
  const { data: sessionData, error: sessionErr } = await sb.auth.getSession();
  if (sessionErr || !sessionData.session?.user) {
    throw new SupabaseApiError('Authentication required.', 401);
  }
  const authUser = sessionData.session.user;
  const { data: profile, error: profErr } = await sb
    .from('profiles')
    .select('id,email,name,mobile,role,do_id,is_active,created_at')
    .eq('id', authUser.id)
    .maybeSingle();

  if (profErr) {
    throw new SupabaseApiError(profErr.message, 500);
  }
  if (!profile) {
    await sb.auth.signOut();
    throw new SupabaseApiError(
      'Your Supabase login has no profile row in public.profiles yet. Ask the Master Admin to add your UUID.',
      403,
    );
  }
  const row = profile as ProfileRow;
  if (!row.is_active) {
    await sb.auth.signOut();
    throw new SupabaseApiError('Your account has been deactivated. Contact your Development Officer or Master Admin.', 403);
  }

  let doName: string | null = null;
  if (row.do_id) {
    const { data: doRow } = await sb.from('profiles').select('name').eq('id', row.do_id).maybeSingle();
    doName = (doRow as { name?: string } | null)?.name ?? 'Assigned DO';
  }

  const providers = (authUser.app_metadata?.providers as string[] | undefined) ?? [];
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    mobile: row.mobile ?? '',
    role: row.role,
    doId: row.do_id,
    doName,
    isActive: row.is_active,
    hasGoogleLinked: providers.includes('google'),
  };
}

async function loadLookups() {
  const sb = getClient();
  const [stagesRes, productsRes, sourcesRes, profilesRes] = await Promise.all([
    sb.from('lead_stages').select('id,name,category,sort_order,color_hex,is_active').order('sort_order', { ascending: true }),
    sb.from('products').select('id,name,code,description,is_active').order('id', { ascending: true }),
    sb.from('lead_sources').select('id,name,is_active').order('id', { ascending: true }),
    sb.from('profiles').select('id,email,name,mobile,role,do_id,is_active,created_at').order('name', { ascending: true }),
  ]);

  if (stagesRes.error) throw new SupabaseApiError(stagesRes.error.message, 500);
  if (productsRes.error) throw new SupabaseApiError(productsRes.error.message, 500);
  if (sourcesRes.error) throw new SupabaseApiError(sourcesRes.error.message, 500);
  if (profilesRes.error) throw new SupabaseApiError(profilesRes.error.message, 500);

  const stages = (stagesRes.data ?? []) as StageRow[];
  const products = (productsRes.data ?? []) as ProductRow[];
  const sources = (sourcesRes.data ?? []) as SourceRow[];
  const profiles = (profilesRes.data ?? []) as ProfileRow[];

  return {
    stages,
    products,
    sources,
    profiles,
    stageMap: new Map(stages.map((s) => [Number(s.id), s])),
    productMap: new Map(products.map((p) => [Number(p.id), p])),
    sourceMap: new Map(sources.map((s) => [Number(s.id), s])),
    profileMap: new Map(profiles.map((p) => [p.id, p])),
  };
}

function enrichLead(
  row: LeadRow,
  lookups: Awaited<ReturnType<typeof loadLookups>>,
  nowMs = Date.now(),
): LeadItem {
  const stage = lookups.stageMap.get(Number(row.stage_id));
  const product = lookups.productMap.get(Number(row.product_id));
  const source = lookups.sourceMap.get(Number(row.source_id));
  const agent = lookups.profileMap.get(row.agent_id);
  const doUser = lookups.profileMap.get(row.do_id);
  const cat: StageCategory = stage?.category ?? 'open';
  const stale = isLeadStale(row.last_activity_at, cat, nowMs);

  return {
    id: Number(row.id),
    clientMutationId: row.client_mutation_id,
    agentId: row.agent_id,
    agentName: agent?.name ?? 'Assigned Agent',
    doId: row.do_id,
    doName: doUser?.name ?? 'Assigned DO',
    name: row.name,
    mobile: row.mobile,
    area: row.area,
    occupation: row.occupation ?? '',
    sourceId: Number(row.source_id),
    sourceName: source?.name ?? 'Unknown',
    productId: Number(row.product_id),
    productName: product?.name ?? 'Unknown',
    expectedAnnualPremium: Number(row.expected_annual_premium ?? 0),
    actualAnnualPremium: row.actual_annual_premium !== null && row.actual_annual_premium !== undefined
      ? Number(row.actual_annual_premium)
      : null,
    stageId: Number(row.stage_id),
    stageName: stage?.name ?? 'Stage',
    stageCategory: cat,
    stageColor: stage?.color_hex ?? '#1D4ED8',
    notes: row.notes ?? '',
    nextFollowUpDate: row.next_follow_up_date,
    policyIssuedAt: row.policy_issued_at,
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isStale: stale,
    daysSinceActivity: daysSince(row.last_activity_at, nowMs),
  };
}

function applyLeadFilters(items: LeadItem[], filters: LeadFilters): LeadItem[] {
  const search = filters.search?.trim().toLowerCase() ?? '';
  const area = filters.area?.trim().toLowerCase() ?? '';
  const todayIst = getISTDateString();

  return items.filter((l) => {
    if (search) {
      const hay = `${l.name} ${l.mobile} ${l.area} ${l.occupation} ${l.agentName} ${l.productName}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    if (filters.monthIst) {
      const { start, end } = getISTMonthBounds(filters.monthIst);
      const created = new Date(l.createdAt).getTime();
      if (created < start.getTime() || created >= end.getTime()) return false;
    }
    if (filters.issuedMonthIst) {
      if (!l.policyIssuedAt) return false;
      const { start, end } = getISTMonthBounds(filters.issuedMonthIst);
      const issued = new Date(l.policyIssuedAt).getTime();
      if (issued < start.getTime() || issued >= end.getTime()) return false;
    }
    if (filters.dateFrom) {
      if (new Date(l.createdAt).getTime() < getISTDayStart(filters.dateFrom).getTime()) return false;
    }
    if (filters.dateTo) {
      if (new Date(l.createdAt).getTime() > getISTDayEnd(filters.dateTo).getTime()) return false;
    }
    if (filters.doId && String(l.doId) !== String(filters.doId)) return false;
    if (filters.agentId && String(l.agentId) !== String(filters.agentId)) return false;
    if (filters.stageId && Number(l.stageId) !== Number(filters.stageId)) return false;
    if (filters.category && l.stageCategory !== filters.category) return false;
    if (filters.productId && Number(l.productId) !== Number(filters.productId)) return false;
    if (filters.sourceId && Number(l.sourceId) !== Number(filters.sourceId)) return false;
    if (area && l.area.toLowerCase() !== area) return false;
    if (filters.staleOnly && !l.isStale) return false;
    if (filters.followUpDue) {
      if (l.stageCategory !== 'open' || !l.nextFollowUpDate) return false;
      if (l.nextFollowUpDate > todayIst) return false;
    }
    return true;
  });
}

function parseQuery(path: string): { route: string; params: URLSearchParams } {
  const [route, qs] = path.split('?');
  return { route, params: new URLSearchParams(qs ?? '') };
}

function paramsToLeadFilters(params: URLSearchParams): LeadFilters {
  return {
    search: params.get('search') ?? undefined,
    monthIst: params.get('monthIst') ?? undefined,
    issuedMonthIst: params.get('issuedMonthIst') ?? undefined,
    dateFrom: params.get('dateFrom') ?? undefined,
    dateTo: params.get('dateTo') ?? undefined,
    doId: params.get('doId') ?? null,
    agentId: params.get('agentId') ?? null,
    stageId: params.get('stageId') ? Number(params.get('stageId')) : null,
    category: (params.get('category') as StageCategory | '') || '',
    productId: params.get('productId') ? Number(params.get('productId')) : null,
    sourceId: params.get('sourceId') ? Number(params.get('sourceId')) : null,
    area: params.get('area') ?? undefined,
    staleOnly: params.get('staleOnly') === 'true',
    followUpDue: params.get('followUpDue') === 'true',
  };
}

async function fetchAllVisibleLeads(lookups?: Awaited<ReturnType<typeof loadLookups>>): Promise<LeadItem[]> {
  const sb = getClient();
  const lkups = lookups ?? (await loadLookups());
  const { data, error } = await sb
    .from('leads')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) throw new SupabaseApiError(error.message, 500);
  const nowMs = Date.now();
  return ((data ?? []) as LeadRow[]).map((r) => enrichLead(r, lkups, nowMs));
}

function mapPgError(error: { code?: string; message?: string } | null, fallback: string): SupabaseApiError {
  if (!error) return new SupabaseApiError(fallback, 500);
  const msg = error.message ?? fallback;
  if (error.code === '23505') {
    if (msg.toLowerCase().includes('leads_do_mobile_unique') || msg.toLowerCase().includes('mobile')) {
      return new SupabaseApiError(
        'A lead with this mobile number already exists in your DO team.',
        409,
        'DUPLICATE_MOBILE',
        'mobile',
      );
    }
    return new SupabaseApiError('This record already exists.', 409, 'CONFLICT');
  }
  if (error.code === '42501') {
    return new SupabaseApiError('You do not have permission for this action.', 403);
  }
  if (msg.includes('Cannot delete stage')) {
    return new SupabaseApiError(msg, 409, 'STAGE_IN_USE');
  }
  if (msg.includes('Cannot deactivate DO')) {
    return new SupabaseApiError(msg, 409, 'DO_HAS_AGENTS');
  }
  if (msg.includes('Actual annual premium')) {
    return new SupabaseApiError(msg, 400, 'PREMIUM_REQUIRED', 'actualAnnualPremium');
  }
  return new SupabaseApiError(msg, 400);
}

// =============================================================================
// Public Auth Helpers
// =============================================================================

export async function sbSignInWithPassword(email: string, password: string): Promise<AuthUser> {
  const sb = getClient();
  const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error) {
    throw new SupabaseApiError('Invalid email or password.', 401);
  }
  return requireActiveProfile();
}

export async function sbSignInWithGoogle(): Promise<void> {
  const sb = getClient();
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  });
  if (error) {
    throw new SupabaseApiError(
      'Google Sign-In is not enabled in this Supabase project yet. Use email & password or enable Google under Auth → Providers.',
      400,
    );
  }
}

export async function sbSignOut(): Promise<void> {
  const sb = getClient();
  await sb.auth.signOut();
}

export async function sbExportCsv(filters: LeadFilters): Promise<void> {
  await requireActiveProfile();
  const leads = applyLeadFilters(await fetchAllVisibleLeads(), filters);
  const headers = [
    'Lead ID',
    'Name',
    'Mobile',
    'Area',
    'Occupation',
    'Product',
    'Source',
    'Stage',
    'Category',
    'Expected Annual Premium',
    'Actual Annual Premium',
    'Agent',
    'DO',
    'Next Follow-Up',
    'Stale',
    'Policy Issued At',
    'Created At',
  ];
  const lines = [headers.map(csvCell).join(',')];
  for (const l of leads) {
    lines.push(
      [
        l.id,
        l.name,
        l.mobile,
        l.area,
        l.occupation,
        l.productName,
        l.sourceName,
        l.stageName,
        l.stageCategory,
        l.expectedAnnualPremium,
        l.actualAnnualPremium ?? '',
        l.agentName,
        l.doName,
        l.nextFollowUpDate ?? '',
        l.isStale ? 'Yes' : 'No',
        l.policyIssuedAt ?? '',
        l.createdAt,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leadtrack-leads-${getISTDateString()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// =============================================================================
// Core Lead Creation & Sync (shared between single create and offline batch)
// =============================================================================

async function createLeadInternal(
  user: AuthUser,
  payload: {
    name: string;
    mobile: string;
    area: string;
    occupation?: string;
    sourceId: number;
    productId: number;
    expectedAnnualPremium?: number;
    notes?: string;
    nextFollowUpDate?: string | null;
    agentId?: string;
    clientMutationId?: string | null;
  },
  lookups: Awaited<ReturnType<typeof loadLookups>>,
): Promise<{ leadId: number; deduplicated: boolean }> {
  const sb = getClient();

  const normalized = normalizeIndianMobile(payload.mobile ?? '');
  if (!isValidIndianMobile(normalized)) {
    throw new SupabaseApiError(
      'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.',
      400,
      'INVALID_MOBILE',
      'mobile',
    );
  }
  if (!payload.name || payload.name.trim().length < 2) {
    throw new SupabaseApiError('Customer name is required (min 2 characters).', 400, 'INVALID_NAME', 'name');
  }
  if (!payload.area || payload.area.trim().length < 2) {
    throw new SupabaseApiError('Area / locality is required.', 400, 'INVALID_AREA', 'area');
  }

  // Idempotency check for offline queue sync (TC25)
  if (payload.clientMutationId) {
    const { data: existing } = await sb
      .from('leads')
      .select('id')
      .eq('client_mutation_id', payload.clientMutationId)
      .maybeSingle();
    if (existing) {
      return { leadId: Number((existing as { id: number }).id), deduplicated: true };
    }
  }

  const firstStage =
    lookups.stages.find((s) => s.is_active && s.category === 'open') ?? lookups.stages[0];
  if (!firstStage) {
    throw new SupabaseApiError('No active lead stage is configured.', 400);
  }

  let agentId = String(user.id);
  let doId = user.role === 'do' ? String(user.id) : user.doId ? String(user.doId) : String(user.id);

  if (user.role !== 'agent' && payload.agentId) {
    const target = lookups.profileMap.get(String(payload.agentId));
    if (!target || !target.is_active) {
      throw new SupabaseApiError('Selected agent is inactive or unavailable.', 400);
    }
    agentId = target.id;
    doId = target.role === 'do' ? target.id : target.do_id ?? target.id;
  }

  const nowIso = new Date().toISOString();
  const { data: inserted, error } = await sb
    .from('leads')
    .insert({
      client_mutation_id: payload.clientMutationId ?? null,
      agent_id: agentId,
      do_id: doId,
      created_by_id: String(user.id),
      name: payload.name.trim(),
      mobile: normalized,
      mobile_normalized: normalized,
      area: payload.area.trim(),
      occupation: (payload.occupation ?? '').trim(),
      source_id: Number(payload.sourceId),
      product_id: Number(payload.productId),
      expected_annual_premium: Math.max(0, Number(payload.expectedAnnualPremium ?? 0)),
      stage_id: Number(firstStage.id),
      notes: (payload.notes ?? '').trim(),
      next_follow_up_date: payload.nextFollowUpDate || null,
      last_activity_at: nowIso,
    })
    .select('id')
    .single();

  if (error) {
    throw mapPgError(error, 'Failed to create lead.');
  }
  const leadId = Number((inserted as { id: number }).id);

  await Promise.all([
    sb.from('lead_stage_history').insert({
      lead_id: leadId,
      from_stage_id: null,
      to_stage_id: Number(firstStage.id),
      changed_by_id: String(user.id),
      note: 'Lead created',
      changed_at: nowIso,
    }),
    sb.from('lead_activities').insert({
      lead_id: leadId,
      user_id: String(user.id),
      activity_type: 'created',
      summary: `Lead added in stage "${firstStage.name}"${payload.notes?.trim() ? ` — ${payload.notes.trim()}` : ''}`,
      follow_up_date: payload.nextFollowUpDate || null,
      created_at: nowIso,
    }),
  ]);

  return { leadId, deduplicated: false };
}

// =============================================================================
// Monthly IST Targets Computation
// =============================================================================

async function computeTargetRows(
  user: AuthUser,
  monthIst: string,
  lookups?: Awaited<ReturnType<typeof loadLookups>>,
): Promise<AgentTargetRow[]> {
  const sb = getClient();
  const lkups = lookups ?? (await loadLookups());
  const { start, end } = getISTMonthBounds(monthIst);
  const startIso = start.toISOString();
  const endIso = end.toISOString();

  const [leadsRes, visitsRes, meetingsRes, targetsRes] = await Promise.all([
    sb.from('leads').select('id,agent_id,do_id,stage_id,actual_annual_premium,policy_issued_at,created_at'),
    sb
      .from('lead_activities')
      .select('id,lead_id,user_id,activity_type,created_at')
      .eq('activity_type', 'visit')
      .gte('created_at', startIso)
      .lt('created_at', endIso),
    sb
      .from('meetings')
      .select('id,lead_id,requested_by_id,status,completed_at')
      .eq('status', 'completed')
      .gte('completed_at', startIso)
      .lt('completed_at', endIso),
    sb.from('monthly_targets').select('*').eq('month_ist', monthIst),
  ]);

  const leads = (leadsRes.data ?? []) as Array<{
    id: number;
    agent_id: string;
    do_id: string;
    stage_id: number;
    actual_annual_premium: number | string | null;
    policy_issued_at: string | null;
    created_at: string;
  }>;
  const visits = (visitsRes.data ?? []) as Array<{ id: number; lead_id: number; user_id: string }>;
  const completedMeetings = (meetingsRes.data ?? []) as Array<{ id: number; lead_id: number; requested_by_id: string }>;
  const targets = (targetsRes.data ?? []) as TargetRow[];

  const leadOwnerMap = new Map(leads.map((l) => [Number(l.id), l.agent_id]));
  const targetMap = new Map(targets.map((t) => [t.agent_id, t]));

  const relevantAgents = lkups.profiles.filter((p) => {
    if (user.role === 'agent') return p.id === String(user.id);
    if (user.role === 'do') return p.role === 'agent' && p.do_id === String(user.id);
    return p.role === 'agent';
  });

  const startMs = start.getTime();
  const endMs = end.getTime();

  return relevantAgents.map((agent) => {
    const t = targetMap.get(agent.id);
    const leadsAdded = leads.filter((l) => {
      if (l.agent_id !== agent.id) return false;
      const ms = new Date(l.created_at).getTime();
      return ms >= startMs && ms < endMs;
    }).length;

    const visitCount = visits.filter(
      (v) => v.user_id === agent.id || leadOwnerMap.get(Number(v.lead_id)) === agent.id,
    ).length;
    const meetingCount = completedMeetings.filter(
      (m) => m.requested_by_id === agent.id || leadOwnerMap.get(Number(m.lead_id)) === agent.id,
    ).length;
    const meetingsHeld = visitCount + meetingCount;

    const issuedLeads = leads.filter((l) => {
      if (l.agent_id !== agent.id || !l.policy_issued_at) return false;
      const st = lkups.stageMap.get(Number(l.stage_id));
      const ms = new Date(l.policy_issued_at).getTime();
      return st?.category === 'won' && ms >= startMs && ms < endMs;
    });
    const policiesIssued = issuedLeads.length;
    const actualPremium = issuedLeads.reduce((sum, l) => sum + Number(l.actual_annual_premium ?? 0), 0);

    const leadsTarget = Number(t?.leads_target ?? 0);
    const meetingsTarget = Number(t?.meetings_target ?? 0);
    const policiesTarget = Number(t?.policies_target ?? 0);
    const premiumTarget = Number(t?.premium_target ?? 0);

    const metrics = {
      leads: { target: leadsTarget, actual: leadsAdded, percent: safePercent(leadsAdded, leadsTarget) },
      meetings: { target: meetingsTarget, actual: meetingsHeld, percent: safePercent(meetingsHeld, meetingsTarget) },
      policies: { target: policiesTarget, actual: policiesIssued, percent: safePercent(policiesIssued, policiesTarget) },
      premium: { target: premiumTarget, actual: actualPremium, percent: safePercent(actualPremium, premiumTarget) },
    };

    const pctList = [
      leadsTarget > 0 ? metrics.leads.percent : null,
      meetingsTarget > 0 ? metrics.meetings.percent : null,
      policiesTarget > 0 ? metrics.policies.percent : null,
      premiumTarget > 0 ? metrics.premium.percent : null,
    ].filter((x): x is number => x !== null);
    const overallPercent = pctList.length > 0 ? Math.round(pctList.reduce((a, b) => a + b, 0) / pctList.length) : 0;

    return {
      agentId: agent.id,
      agentName: agent.name,
      agentEmail: agent.email,
      agentActive: agent.is_active,
      doId: agent.do_id ?? agent.id,
      doName: agent.do_id ? (lkups.profileMap.get(agent.do_id)?.name ?? 'Assigned DO') : 'Direct',
      monthIst,
      ...metrics,
      overallPercent,
    };
  });
}

// =============================================================================
// Unified Router mirroring /api/* routes so every view works seamlessly
// =============================================================================

export async function supabaseApiDispatch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const sb = getClient();
  const method = (options.method ?? 'GET').toUpperCase();
  const { route, params } = parseQuery(path);
  const body = typeof options.body === 'string' && options.body ? JSON.parse(options.body) : {};

  // ---- Auth ----
  if (route === '/api/auth/setup-status' && method === 'GET') {
    return { needsBootstrap: false, hasEnvAdmin: true } as T;
  }
  if (route === '/api/auth/me' && method === 'GET') {
    const user = await requireActiveProfile();
    return { user } as T;
  }
  if (route === '/api/auth/login' && method === 'POST') {
    const user = await sbSignInWithPassword(String(body.email ?? ''), String(body.password ?? ''));
    return { user } as T;
  }
  if (route === '/api/auth/logout' && method === 'POST') {
    await sbSignOut();
    return undefined as T;
  }

  // Everything below requires an authenticated, active profile
  const user = await requireActiveProfile();

  // ---- Metadata ----
  if (route === '/api/metadata' && method === 'GET') {
    const [lkups, allLeadsRes, histRes] = await Promise.all([
      loadLookups(),
      sb.from('leads').select('stage_id,area'),
      sb.from('lead_stage_history').select('from_stage_id,to_stage_id'),
    ]);

    const leadCounts = new Map<number, number>();
    const areaSet = new Set<string>();
    for (const row of (allLeadsRes.data ?? []) as Array<{ stage_id: number; area: string }>) {
      const sid = Number(row.stage_id);
      leadCounts.set(sid, (leadCounts.get(sid) ?? 0) + 1);
      if (row.area?.trim()) areaSet.add(row.area.trim());
    }
    const histCounts = new Map<number, number>();
    for (const h of (histRes.data ?? []) as Array<{ from_stage_id: number | null; to_stage_id: number }>) {
      const toId = Number(h.to_stage_id);
      histCounts.set(toId, (histCounts.get(toId) ?? 0) + 1);
      if (h.from_stage_id !== null) {
        const fId = Number(h.from_stage_id);
        histCounts.set(fId, (histCounts.get(fId) ?? 0) + 1);
      }
    }

    const stages: Stage[] = lkups.stages.map((s) => {
      const id = Number(s.id);
      const lc = leadCounts.get(id) ?? 0;
      const hc = histCounts.get(id) ?? 0;
      return {
        id,
        name: s.name,
        category: s.category,
        sortOrder: s.sort_order,
        colorHex: s.color_hex,
        isActive: s.is_active,
        leadCount: lc,
        historyCount: hc,
        inUse: lc > 0 || hc > 0,
      };
    });

    const products: Product[] = lkups.products.map((p) => ({
      id: Number(p.id),
      name: p.name,
      code: p.code ?? '',
      description: p.description ?? '',
      isActive: p.is_active,
    }));

    const sources: LeadSource[] = lkups.sources.map((s) => ({
      id: Number(s.id),
      name: s.name,
      isActive: s.is_active,
    }));

    const dos = lkups.profiles
      .filter((p) => p.role === 'do')
      .map((p) => ({ id: p.id, name: p.name, email: p.email, isActive: p.is_active }));

    const agents = lkups.profiles
      .filter((p) => p.role === 'agent')
      .map((p) => ({
        id: p.id,
        name: p.name,
        email: p.email,
        doId: p.do_id,
        doName: p.do_id ? (lkups.profileMap.get(p.do_id)?.name ?? 'Assigned DO') : null,
        isActive: p.is_active,
      }));

    const meetingRecipients: MetadataBundle['meetingRecipients'] = [];
    if (user.role === 'agent') {
      if (user.doId) {
        const myDo = lkups.profileMap.get(String(user.doId));
        meetingRecipients.push({
          id: String(user.doId),
          name: myDo?.name ?? 'Your DO',
          role: 'do',
          email: myDo?.email ?? '',
        });
      }
      for (const p of lkups.profiles) {
        if (p.role === 'master_admin' && p.is_active) {
          meetingRecipients.push({ id: p.id, name: p.name, role: p.role, email: p.email });
        }
      }
    } else if (user.role === 'do') {
      for (const p of lkups.profiles) {
        if (p.role === 'master_admin' && p.is_active) {
          meetingRecipients.push({ id: p.id, name: p.name, role: p.role, email: p.email });
        }
      }
    } else {
      for (const p of lkups.profiles) {
        if (p.role === 'do' && p.is_active) {
          meetingRecipients.push({ id: p.id, name: p.name, role: p.role, email: p.email });
        }
      }
    }

    return {
      stages,
      products,
      sources,
      dos,
      agents,
      areas: Array.from(areaSet).sort((a, b) => a.localeCompare(b)),
      meetingRecipients,
    } as T;
  }

  // ---- Stages / Products / Sources ----
  if (route === '/api/stages' && method === 'POST') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const { data: existing } = await sb.from('lead_stages').select('sort_order').order('sort_order', { ascending: false }).limit(1);
    const maxOrder = existing && existing.length > 0 ? Number((existing[0] as { sort_order: number }).sort_order) : 0;
    const { error } = await sb.from('lead_stages').insert({
      name: String(body.name ?? '').trim(),
      category: body.category ?? 'open',
      color_hex: body.colorHex ?? '#1D4ED8',
      sort_order: maxOrder + 1,
      is_active: true,
    });
    if (error) throw mapPgError(error, 'Failed to add stage.');
    return { ok: true } as T;
  }
  if (route === '/api/stages/reorder' && method === 'POST') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const orderedIds: number[] = Array.isArray(body.orderedIds) ? body.orderedIds.map(Number) : [];
    for (let i = 0; i < orderedIds.length; i++) {
      const { error } = await sb.from('lead_stages').update({ sort_order: i + 1 }).eq('id', orderedIds[i]);
      if (error) throw mapPgError(error, 'Failed to reorder stages.');
    }
    return { ok: true } as T;
  }
  const stageMatch = /^\/api\/stages\/(\d+)$/.exec(route);
  if (stageMatch && method === 'PATCH') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const stageId = Number(stageMatch[1]);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof body.name === 'string' && body.name.trim()) patch['name'] = body.name.trim();
    if (body.category === 'open' || body.category === 'won' || body.category === 'lost') patch['category'] = body.category;
    if (typeof body.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.colorHex)) patch['color_hex'] = body.colorHex;
    if (typeof body.isActive === 'boolean') patch['is_active'] = body.isActive;
    const { error } = await sb.from('lead_stages').update(patch).eq('id', stageId);
    if (error) throw mapPgError(error, 'Failed to update stage.');
    return { ok: true } as T;
  }
  if (stageMatch && method === 'DELETE') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const { error } = await sb.from('lead_stages').delete().eq('id', Number(stageMatch[1]));
    if (error) throw mapPgError(error, 'Cannot delete stage in use.');
    return { ok: true } as T;
  }

  if (route === '/api/products' && method === 'POST') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const { error } = await sb.from('products').insert({
      name: String(body.name ?? '').trim(),
      code: String(body.code ?? '').trim(),
      description: String(body.description ?? '').trim(),
      is_active: true,
    });
    if (error) throw mapPgError(error, 'Failed to add product.');
    return { ok: true } as T;
  }
  if (route === '/api/sources' && method === 'POST') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const { error } = await sb.from('lead_sources').insert({
      name: String(body.name ?? '').trim(),
      is_active: true,
    });
    if (error) throw mapPgError(error, 'Failed to add lead source.');
    return { ok: true } as T;
  }

  // ---- Users ----
  if (route === '/api/users' && method === 'GET') {
    if (user.role === 'agent') throw new SupabaseApiError('Access restricted.', 403);
    const [lkups, leadsRes] = await Promise.all([
      loadLookups(),
      sb.from('leads').select('agent_id,do_id,stage_id'),
    ]);
    const leads = (leadsRes.data ?? []) as Array<{ agent_id: string; do_id: string; stage_id: number }>;

    const users: TeamUser[] = lkups.profiles
      .filter((p) => (user.role === 'master_admin' ? true : p.id === String(user.id) || p.do_id === String(user.id)))
      .map((p) => {
        const owned = leads.filter((l) => (p.role === 'do' ? l.do_id === p.id : l.agent_id === p.id));
        const openCount = owned.filter((l) => lkups.stageMap.get(Number(l.stage_id))?.category === 'open').length;
        const issuedCount = owned.filter((l) => lkups.stageMap.get(Number(l.stage_id))?.category === 'won').length;
        const activeAgentCount = p.role === 'do'
          ? lkups.profiles.filter((a) => a.role === 'agent' && a.do_id === p.id && a.is_active).length
          : 0;
        return {
          id: p.id,
          email: p.email,
          name: p.name,
          mobile: p.mobile ?? '',
          role: p.role,
          doId: p.do_id,
          doName: p.do_id ? (lkups.profileMap.get(p.do_id)?.name ?? 'Assigned DO') : null,
          isActive: p.is_active,
          activeAgentCount,
          leadCount: owned.length,
          openLeadCount: openCount,
          issuedPolicyCount: issuedCount,
          createdAt: p.created_at,
        };
      });
    return { users } as T;
  }

  if (route === '/api/users' && method === 'POST') {
    if (user.role === 'agent') throw new SupabaseApiError('Access restricted.', 403);
    const authUuid = String(body.authUuid ?? '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(authUuid)) {
      throw new SupabaseApiError(
        'Enter the valid Auth User UUID created in Supabase Dashboard → Authentication → Users.',
        400,
      );
    }
    const role: UserRole = user.role === 'do' ? 'agent' : body.role === 'do' ? 'do' : 'agent';
    const doId = user.role === 'do' ? String(user.id) : role === 'agent' && body.doId ? String(body.doId) : null;
    const { error } = await sb.from('profiles').upsert({
      id: authUuid,
      email: String(body.email ?? '').trim().toLowerCase(),
      name: String(body.name ?? '').trim(),
      mobile: String(body.mobile ?? '').trim(),
      role,
      do_id: doId,
      is_active: true,
    });
    if (error) throw mapPgError(error, 'Failed to link Supabase user profile.');
    return { ok: true } as T;
  }

  const userReassignMatch = /^\/api\/users\/([^/]+)\/reassign-leads$/.exec(route);
  if (userReassignMatch && method === 'POST') {
    if (user.role === 'agent') throw new SupabaseApiError('Access restricted.', 403);
    const fromAgentId = userReassignMatch[1];
    const toAgentId = String(body.toAgentId ?? '');
    const lkups = await loadLookups();
    const toAgent = lkups.profileMap.get(toAgentId);
    if (!toAgent || !toAgent.is_active) throw new SupabaseApiError('Select an active target agent.', 400);
    const targetDoId = toAgent.role === 'do' ? toAgent.id : toAgent.do_id ?? toAgent.id;

    const { data: rows, error: fErr } = await sb.from('leads').select('id').eq('agent_id', fromAgentId);
    if (fErr) throw mapPgError(fErr, 'Failed to load agent leads.');
    const ids = (rows ?? []).map((r: { id: number }) => Number(r.id));
    if (ids.length > 0) {
      const { error: uErr } = await sb
        .from('leads')
        .update({ agent_id: toAgent.id, do_id: targetDoId, last_activity_at: new Date().toISOString() })
        .in('id', ids);
      if (uErr) throw mapPgError(uErr, 'Failed to reassign leads.');
      await sb.from('lead_activities').insert(
        ids.map((id) => ({
          lead_id: id,
          user_id: String(user.id),
          activity_type: 'reassigned',
          summary: `Bulk reassigned to ${toAgent.name} (history preserved).`,
        })),
      );
    }
    return { movedCount: ids.length } as T;
  }

  const userMoveMatch = /^\/api\/users\/([^/]+)\/move-agents$/.exec(route);
  if (userMoveMatch && method === 'POST') {
    if (user.role !== 'master_admin') throw new SupabaseApiError('Master Admin only.', 403);
    const fromDoId = userMoveMatch[1];
    const toDoId = String(body.toDoId ?? '');
    const { data: agents, error: aErr } = await sb
      .from('profiles')
      .select('id')
      .eq('role', 'agent')
      .eq('do_id', fromDoId);
    if (aErr) throw mapPgError(aErr, 'Failed to find agents.');
    const agentIds = (agents ?? []).map((a: { id: string }) => a.id);
    if (agentIds.length > 0) {
      const { error: pErr } = await sb.from('profiles').update({ do_id: toDoId }).in('id', agentIds);
      if (pErr) throw mapPgError(pErr, 'Failed to move agents.');
      await sb.from('leads').update({ do_id: toDoId }).eq('do_id', fromDoId);
      await sb.from('monthly_targets').update({ do_id: toDoId }).eq('do_id', fromDoId);
    }
    return { movedAgents: agentIds.length } as T;
  }

  const userPatchMatch = /^\/api\/users\/([^/]+)$/.exec(route);
  if (userPatchMatch && method === 'PATCH') {
    if (user.role === 'agent') throw new SupabaseApiError('Access restricted.', 403);
    const targetId = userPatchMatch[1];
    const patch: Record<string, unknown> = {};
    if (typeof body.isActive === 'boolean') patch['is_active'] = body.isActive;
    if (typeof body.name === 'string' && body.name.trim()) patch['name'] = body.name.trim();
    const { error } = await sb.from('profiles').update(patch).eq('id', targetId);
    if (error) throw mapPgError(error, 'Failed to update user.');
    return { ok: true } as T;
  }

  // ---- Leads ----
  if (route === '/api/leads' && method === 'GET') {
    const filters = paramsToLeadFilters(params);
    const leads = applyLeadFilters(await fetchAllVisibleLeads(), filters);
    return { leads, total: leads.length } as T;
  }

  if (route === '/api/leads' && method === 'POST') {
    const lkups = await loadLookups();
    const result = await createLeadInternal(user, body, lkups);
    return result as T;
  }

  if (route === '/api/leads/sync' && method === 'POST') {
    const lkups = await loadLookups();
    const items = Array.isArray(body.items) ? body.items : [];
    const results: Array<{ clientMutationId: string; status: 'synced' | 'duplicate' | 'error'; message: string }> = [];
    for (const item of items) {
      const mutId = String(item.clientMutationId ?? '');
      try {
        const res = await createLeadInternal(user, item, lkups);
        results.push({
          clientMutationId: mutId,
          status: 'synced',
          message: res.deduplicated ? 'Already synced.' : 'Synced.',
        });
      } catch (err) {
        if (err instanceof SupabaseApiError && err.code === 'DUPLICATE_MOBILE') {
          results.push({ clientMutationId: mutId, status: 'duplicate', message: err.message });
        } else {
          results.push({
            clientMutationId: mutId,
            status: 'error',
            message: err instanceof Error ? err.message : 'Sync failed.',
          });
        }
      }
    }
    return { results } as T;
  }

  const leadStageMatch = /^\/api\/leads\/(\d+)\/stage$/.exec(route);
  if (leadStageMatch && method === 'POST') {
    const leadId = Number(leadStageMatch[1]);
    const lkups = await loadLookups();
    const { data: leadRow, error: lErr } = await sb.from('leads').select('*').eq('id', leadId).maybeSingle();
    if (lErr) throw mapPgError(lErr, 'Failed to load lead.');
    if (!leadRow) throw new SupabaseApiError('Lead not found or access denied.', 404);
    const current = leadRow as LeadRow;
    const toStage = lkups.stageMap.get(Number(body.toStageId));
    if (!toStage) throw new SupabaseApiError('Invalid target stage.', 400);
    const fromStage = lkups.stageMap.get(Number(current.stage_id));

    const nowIso = new Date().toISOString();
    const updatePatch: Record<string, unknown> = {
      stage_id: Number(toStage.id),
      last_activity_at: nowIso,
    };
    if (toStage.category === 'won') {
      const amt = Number(body.actualAnnualPremium);
      if (!Number.isFinite(amt) || amt <= 0) {
        throw new SupabaseApiError('Actual annual premium (> ₹0) is required when issuing a policy.', 400);
      }
      updatePatch['actual_annual_premium'] = amt;
      updatePatch['policy_issued_at'] = current.policy_issued_at ?? nowIso;
    } else if (fromStage?.category === 'won') {
      updatePatch['actual_annual_premium'] = null;
      updatePatch['policy_issued_at'] = null;
    }

    const { error: uErr } = await sb.from('leads').update(updatePatch).eq('id', leadId);
    if (uErr) throw mapPgError(uErr, 'Failed to update stage.');

    const note = String(body.note ?? '').trim();
    await Promise.all([
      sb.from('lead_stage_history').insert({
        lead_id: leadId,
        from_stage_id: Number(current.stage_id),
        to_stage_id: Number(toStage.id),
        changed_by_id: String(user.id),
        note,
        changed_at: nowIso,
      }),
      sb.from('lead_activities').insert({
        lead_id: leadId,
        user_id: String(user.id),
        activity_type: 'stage_change',
        summary: `Stage changed from "${fromStage?.name ?? '—'}" to "${toStage.name}"${note ? ` — ${note}` : ''}`,
        created_at: nowIso,
      }),
    ]);
    return { ok: true } as T;
  }

  const leadActMatch = /^\/api\/leads\/(\d+)\/activities$/.exec(route);
  if (leadActMatch && method === 'POST') {
    const leadId = Number(leadActMatch[1]);
    const nowIso = new Date().toISOString();
    const actType = body.activityType === 'visit' || body.activityType === 'follow_up' ? body.activityType : 'note';
    const summary = String(body.summary ?? '').trim();
    if (!summary) throw new SupabaseApiError('Summary is required.', 400);

    const { error: aErr } = await sb.from('lead_activities').insert({
      lead_id: leadId,
      user_id: String(user.id),
      activity_type: actType,
      summary,
      follow_up_date: body.followUpDate || null,
      visited_at: actType === 'visit' ? nowIso : null,
      created_at: nowIso,
    });
    if (aErr) throw mapPgError(aErr, 'Failed to log activity.');

    const leadPatch: Record<string, unknown> = { last_activity_at: nowIso };
    if (body.followUpDate) leadPatch['next_follow_up_date'] = body.followUpDate;
    await sb.from('leads').update(leadPatch).eq('id', leadId);
    return { ok: true } as T;
  }

  const leadReassignMatch = /^\/api\/leads\/(\d+)\/reassign$/.exec(route);
  if (leadReassignMatch && method === 'POST') {
    if (user.role === 'agent') throw new SupabaseApiError('Access restricted.', 403);
    const leadId = Number(leadReassignMatch[1]);
    const lkups = await loadLookups();
    const newAgent = lkups.profileMap.get(String(body.newAgentId ?? ''));
    if (!newAgent || !newAgent.is_active) throw new SupabaseApiError('Choose an active agent.', 400);
    const newDoId = newAgent.role === 'do' ? newAgent.id : newAgent.do_id ?? newAgent.id;
    const nowIso = new Date().toISOString();

    const { error } = await sb
      .from('leads')
      .update({ agent_id: newAgent.id, do_id: newDoId, last_activity_at: nowIso })
      .eq('id', leadId);
    if (error) throw mapPgError(error, 'Failed to reassign lead.');

    await sb.from('lead_activities').insert({
      lead_id: leadId,
      user_id: String(user.id),
      activity_type: 'reassigned',
      summary: `Reassigned to ${newAgent.name}${body.reason ? ` — ${String(body.reason).trim()}` : ''}`,
      created_at: nowIso,
    });
    return { ok: true } as T;
  }

  const leadDetailMatch = /^\/api\/leads\/(\d+)$/.exec(route);
  if (leadDetailMatch && method === 'GET') {
    const leadId = Number(leadDetailMatch[1]);
    const lkups = await loadLookups();
    const [leadRes, histRes, actRes, meetRes] = await Promise.all([
      sb.from('leads').select('*').eq('id', leadId).maybeSingle(),
      sb.from('lead_stage_history').select('*').eq('lead_id', leadId).order('changed_at', { ascending: false }),
      sb.from('lead_activities').select('*').eq('lead_id', leadId).order('created_at', { ascending: false }),
      sb.from('meetings').select('*').eq('lead_id', leadId).order('scheduled_at', { ascending: false }),
    ]);
    if (leadRes.error) throw mapPgError(leadRes.error, 'Failed to load lead.');
    if (!leadRes.data) {
      throw new SupabaseApiError('Lead not found or you do not have access to this team record.', 403);
    }
    const lead = enrichLead(leadRes.data as LeadRow, lkups);
    const stageHistory: StageHistoryEntry[] = ((histRes.data ?? []) as HistoryRow[]).map((h) => {
      const changer = lkups.profileMap.get(h.changed_by_id);
      return {
        id: Number(h.id),
        leadId: Number(h.lead_id),
        fromStageId: h.from_stage_id ? Number(h.from_stage_id) : null,
        fromStageName: h.from_stage_id ? (lkups.stageMap.get(Number(h.from_stage_id))?.name ?? 'Stage') : null,
        toStageId: Number(h.to_stage_id),
        toStageName: lkups.stageMap.get(Number(h.to_stage_id))?.name ?? 'Stage',
        changedById: h.changed_by_id,
        changedByName: changer?.name ?? 'Team member',
        changedByRole: changer?.role ?? 'agent',
        note: h.note ?? '',
        changedAt: h.changed_at,
      };
    });
    const activities: LeadActivityEntry[] = ((actRes.data ?? []) as ActivityRow[]).map((a) => {
      const actor = lkups.profileMap.get(a.user_id);
      return {
        id: Number(a.id),
        leadId: Number(a.lead_id),
        userId: a.user_id,
        userName: actor?.name ?? 'Team member',
        userRole: actor?.role ?? 'agent',
        activityType: a.activity_type,
        summary: a.summary,
        followUpDate: a.follow_up_date,
        visitedAt: a.visited_at,
        createdAt: a.created_at,
      };
    });
    const meetings: MeetingItem[] = ((meetRes.data ?? []) as MeetingRow[]).map((m) => {
      const reqBy = lkups.profileMap.get(m.requested_by_id);
      const reqTo = lkups.profileMap.get(m.requested_to_id);
      const respBy = m.responded_by_id ? lkups.profileMap.get(m.responded_by_id) : null;
      return {
        id: Number(m.id),
        leadId: Number(m.lead_id),
        leadName: lead.name,
        leadArea: lead.area,
        requestedById: m.requested_by_id,
        requestedByName: reqBy?.name ?? 'Agent',
        requestedToId: m.requested_to_id,
        requestedToName: reqTo?.name ?? 'DO',
        requestedToRole: reqTo?.role ?? 'do',
        scheduledAt: m.scheduled_at,
        status: m.status,
        requestNote: m.request_note ?? '',
        responseReason: m.response_reason ?? '',
        outcome: m.outcome ?? '',
        completedAt: m.completed_at,
        respondedByName: respBy?.name ?? null,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      };
    });
    return { lead, stageHistory, activities, meetings } as LeadDetail as T;
  }

  if (leadDetailMatch && method === 'PATCH') {
    const leadId = Number(leadDetailMatch[1]);
    const patch: Record<string, unknown> = { last_activity_at: new Date().toISOString() };
    if (typeof body.name === 'string') patch['name'] = body.name.trim();
    if (typeof body.mobile === 'string') {
      const norm = normalizeIndianMobile(body.mobile);
      if (!isValidIndianMobile(norm)) {
        throw new SupabaseApiError('Enter a valid 10-digit Indian mobile number.', 400);
      }
      patch['mobile'] = norm;
      patch['mobile_normalized'] = norm;
    }
    if (typeof body.area === 'string') patch['area'] = body.area.trim();
    if (typeof body.occupation === 'string') patch['occupation'] = body.occupation.trim();
    if (body.expectedAnnualPremium !== undefined) patch['expected_annual_premium'] = Math.max(0, Number(body.expectedAnnualPremium));
    if (typeof body.notes === 'string') patch['notes'] = body.notes.trim();
    if (body.nextFollowUpDate !== undefined) patch['next_follow_up_date'] = body.nextFollowUpDate || null;

    const { error } = await sb.from('leads').update(patch).eq('id', leadId);
    if (error) throw mapPgError(error, 'Failed to update lead.');
    return { ok: true } as T;
  }

  // ---- Meetings ----
  if (route === '/api/meetings' && method === 'GET') {
    const lkups = await loadLookups();
    const status = params.get('status');
    let q = sb.from('meetings').select('*').order('scheduled_at', { ascending: false });
    if (status) q = q.eq('status', status);
    const { data, error } = await q;
    if (error) throw mapPgError(error, 'Failed to load meetings.');
    const rows = (data ?? []) as MeetingRow[];
    const leadIds = Array.from(new Set(rows.map((r) => Number(r.lead_id))));
    const leadMap = new Map<number, { name: string; area: string }>();
    if (leadIds.length > 0) {
      const { data: leadRows } = await sb.from('leads').select('id,name,area').in('id', leadIds);
      for (const lr of (leadRows ?? []) as Array<{ id: number; name: string; area: string }>) {
        leadMap.set(Number(lr.id), { name: lr.name, area: lr.area });
      }
    }
    const meetings: MeetingItem[] = rows.map((m) => {
      const reqBy = lkups.profileMap.get(m.requested_by_id);
      const reqTo = lkups.profileMap.get(m.requested_to_id);
      const respBy = m.responded_by_id ? lkups.profileMap.get(m.responded_by_id) : null;
      const lInfo = leadMap.get(Number(m.lead_id));
      return {
        id: Number(m.id),
        leadId: Number(m.lead_id),
        leadName: lInfo?.name ?? `Lead #${m.lead_id}`,
        leadArea: lInfo?.area ?? '',
        requestedById: m.requested_by_id,
        requestedByName: reqBy?.name ?? 'Agent',
        requestedToId: m.requested_to_id,
        requestedToName: reqTo?.name ?? 'DO',
        requestedToRole: reqTo?.role ?? 'do',
        scheduledAt: m.scheduled_at,
        status: m.status,
        requestNote: m.request_note ?? '',
        responseReason: m.response_reason ?? '',
        outcome: m.outcome ?? '',
        completedAt: m.completed_at,
        respondedByName: respBy?.name ?? null,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      };
    });
    return { meetings } as T;
  }

  if (route === '/api/meetings' && method === 'POST') {
    const nowIso = new Date().toISOString();
    const { error } = await sb.from('meetings').insert({
      lead_id: Number(body.leadId),
      requested_by_id: String(user.id),
      requested_to_id: String(body.requestedToId),
      scheduled_at: body.scheduledAt,
      status: 'pending',
      request_note: String(body.requestNote ?? '').trim(),
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (error) throw mapPgError(error, 'Failed to request meeting.');
    await sb.from('lead_activities').insert({
      lead_id: Number(body.leadId),
      user_id: String(user.id),
      activity_type: 'meeting',
      summary: `DO meeting requested${body.requestNote ? ` — ${String(body.requestNote).trim()}` : ''}`,
      created_at: nowIso,
    });
    await sb.from('leads').update({ last_activity_at: nowIso }).eq('id', Number(body.leadId));
    return { ok: true } as T;
  }

  const meetingMatch = /^\/api\/meetings\/(\d+)$/.exec(route);
  if (meetingMatch && method === 'PATCH') {
    const meetingId = Number(meetingMatch[1]);
    const nowIso = new Date().toISOString();
    const action = String(body.action ?? '');
    const statusMap: Record<string, MeetingStatus> = {
      accept: 'accepted',
      reschedule: 'rescheduled',
      decline: 'declined',
      complete: 'completed',
    };
    const nextStatus = statusMap[action];
    if (!nextStatus) throw new SupabaseApiError('Invalid meeting action.', 400);

    const patch: Record<string, unknown> = {
      status: nextStatus,
      responded_by_id: String(user.id),
      updated_at: nowIso,
    };
    if (body.scheduledAt) patch['scheduled_at'] = body.scheduledAt;
    if (body.reason !== undefined) patch['response_reason'] = String(body.reason).trim();
    if (body.outcome !== undefined) patch['outcome'] = String(body.outcome).trim();
    if (nextStatus === 'completed') patch['completed_at'] = nowIso;

    const { data: updated, error } = await sb
      .from('meetings')
      .update(patch)
      .eq('id', meetingId)
      .select('lead_id')
      .single();
    if (error) throw mapPgError(error, 'Failed to update meeting.');

    const leadId = Number((updated as { lead_id: number }).lead_id);
    const detailText = nextStatus === 'completed'
      ? `DO meeting completed${body.outcome ? ` — ${String(body.outcome).trim()}` : ''}`
      : `DO meeting ${nextStatus}${body.reason ? ` — ${String(body.reason).trim()}` : ''}`;
    await Promise.all([
      sb.from('lead_activities').insert({
        lead_id: leadId,
        user_id: String(user.id),
        activity_type: 'meeting',
        summary: detailText,
        created_at: nowIso,
      }),
      sb.from('leads').update({ last_activity_at: nowIso }).eq('id', leadId),
    ]);
    return { ok: true } as T;
  }

  // ---- Targets ----
  if (route === '/api/targets' && method === 'GET') {
    const monthIst = params.get('monthIst') || getISTMonthKey();
    const targets = await computeTargetRows(user, monthIst);
    return { monthIst, targets } as T;
  }

  if (route === '/api/targets' && method === 'PUT') {
    if (user.role === 'agent') throw new SupabaseApiError('Only DOs and Master Admin can set targets.', 403);
    const lkups = await loadLookups();
    const agent = lkups.profileMap.get(String(body.agentId));
    if (!agent) throw new SupabaseApiError('Agent not found.', 404);
    const doId = agent.do_id ?? agent.id;
    const { error } = await sb.from('monthly_targets').upsert(
      {
        agent_id: agent.id,
        do_id: doId,
        month_ist: String(body.monthIst),
        leads_target: Math.max(0, Number(body.leadsTarget ?? 0)),
        meetings_target: Math.max(0, Number(body.meetingsTarget ?? 0)),
        policies_target: Math.max(0, Number(body.policiesTarget ?? 0)),
        premium_target: Math.max(0, Number(body.premiumTarget ?? 0)),
        set_by_id: String(user.id),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'agent_id,month_ist' },
    );
    if (error) throw mapPgError(error, 'Failed to save target.');
    return { ok: true } as T;
  }

  // ---- Dashboard ----
  if (route === '/api/dashboard' && method === 'GET') {
    const monthIst = params.get('monthIst') || getISTMonthKey();
    const baseFilters = paramsToLeadFilters(params);
    delete baseFilters.monthIst;
    const lkups = await loadLookups();
    const [allLeads, targetRows, meetingsRes, recentActRes] = await Promise.all([
      fetchAllVisibleLeads(lkups),
      computeTargetRows(user, monthIst, lkups),
      sb.from('meetings').select('id,status,completed_at,requested_by_id,lead_id'),
      sb.from('lead_activities').select('id,lead_id,user_id,activity_type,summary,created_at').order('created_at', { ascending: false }).limit(8),
    ]);

    const filteredLeads = applyLeadFilters(allLeads, baseFilters);
    const { start, end } = getISTMonthBounds(monthIst);
    const startMs = start.getTime();
    const endMs = end.getTime();
    const todayIst = getISTDateString();

    const filteredLeadIds = new Set(filteredLeads.map((l) => l.id));
    const filteredTargetRows = targetRows.filter((r) => {
      if (baseFilters.doId && String(r.doId) !== String(baseFilters.doId)) return false;
      if (baseFilters.agentId && String(r.agentId) !== String(baseFilters.agentId)) return false;
      return true;
    });

    const sumMetric = (pick: (r: AgentTargetRow) => { target: number; actual: number }) => {
      const target = filteredTargetRows.reduce((s, r) => s + pick(r).target, 0);
      const actual = filteredTargetRows.reduce((s, r) => s + pick(r).actual, 0);
      return { target, actual, percent: safePercent(actual, target) };
    };

    const allMeetings = (meetingsRes.data ?? []) as Array<{ id: number; status: MeetingStatus; completed_at: string | null; lead_id: number }>;
    const scopedMeetings = allMeetings.filter((m) => filteredLeadIds.has(Number(m.lead_id)));
    const meetingsPending = scopedMeetings.filter((m) => m.status === 'pending').length;
    const meetingsCompletedThisMonth = scopedMeetings.filter(
      (m) =>
        m.status === 'completed' &&
        m.completed_at &&
        new Date(m.completed_at).getTime() >= startMs &&
        new Date(m.completed_at).getTime() < endMs,
    ).length;

    const totalVisitsActual = filteredTargetRows.reduce((s, r) => s + r.meetings.actual, 0);
    const visitsThisMonth = Math.max(0, totalVisitsActual - meetingsCompletedThisMonth);

    const openLeads = filteredLeads.filter((l) => l.stageCategory === 'open');
    const wonLeads = filteredLeads.filter((l) => l.stageCategory === 'won');
    const lostLeads = filteredLeads.filter((l) => l.stageCategory === 'lost');
    const staleLeads = openLeads.filter((l) => l.isStale);
    const upcomingFollowUps = openLeads.filter((l) => l.nextFollowUpDate && l.nextFollowUpDate <= todayIst).length;

    const stageDistribution = lkups.stages.map((s) => {
      const inStage = filteredLeads.filter((l) => l.stageId === Number(s.id));
      return {
        stageId: Number(s.id),
        name: s.name,
        category: s.category,
        colorHex: s.color_hex,
        count: inStage.length,
        expectedValue: inStage.reduce((sum, l) => sum + l.expectedAnnualPremium, 0),
        sortOrder: s.sort_order,
      };
    });

    const sourceBreakdown = lkups.sources.map((s) => ({
      sourceId: Number(s.id),
      name: s.name,
      count: filteredLeads.filter((l) => l.sourceId === Number(s.id)).length,
    })).filter((s) => s.count > 0);

    const productBreakdown = lkups.products.map((p) => {
      const matching = filteredLeads.filter((l) => l.productId === Number(p.id));
      const issued = matching.filter((l) => l.stageCategory === 'won');
      return {
        productId: Number(p.id),
        name: p.name,
        count: matching.length,
        issuedCount: issued.length,
        actualPremium: issued.reduce((sum, l) => sum + (l.actualAnnualPremium ?? 0), 0),
      };
    }).filter((p) => p.count > 0);

    const trendMonths = [-3, -2, -1, 0].map((d) => shiftISTMonth(monthIst, d));
    const monthlyTrend = trendMonths.map((mk) => {
      const b = getISTMonthBounds(mk);
      const bs = b.start.getTime();
      const be = b.end.getTime();
      const leadsAdded = filteredLeads.filter((l) => {
        const t = new Date(l.createdAt).getTime();
        return t >= bs && t < be;
      }).length;
      const issuedInM = filteredLeads.filter((l) => {
        if (l.stageCategory !== 'won' || !l.policyIssuedAt) return false;
        const t = new Date(l.policyIssuedAt).getTime();
        return t >= bs && t < be;
      });
      const completedM = scopedMeetings.filter((m) => {
        if (m.status !== 'completed' || !m.completed_at) return false;
        const t = new Date(m.completed_at).getTime();
        return t >= bs && t < be;
      }).length;
      const label = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'Asia/Kolkata' }).format(
        new Date(`${mk}-15T12:00:00+05:30`),
      );
      return {
        monthIst: mk,
        label,
        leadsAdded,
        policiesIssued: issuedInM.length,
        actualPremium: issuedInM.reduce((s, l) => s + (l.actualAnnualPremium ?? 0), 0),
        meetingsHeld: completedM,
      };
    });

    const leadNameMap = new Map(allLeads.map((l) => [l.id, l.name]));
    const recentActivities = ((recentActRes.data ?? []) as Array<{
      id: number;
      lead_id: number;
      user_id: string;
      activity_type: string;
      summary: string;
      created_at: string;
    }>).map((a) => ({
      id: Number(a.id),
      leadId: Number(a.lead_id),
      leadName: leadNameMap.get(Number(a.lead_id)) ?? `Lead #${a.lead_id}`,
      userName: lkups.profileMap.get(a.user_id)?.name ?? 'Team member',
      activityType: a.activity_type,
      summary: a.summary,
      createdAt: a.created_at,
    }));

    const summary: DashboardSummary = {
      monthIst,
      totalLeads: filteredLeads.length,
      openLeads: openLeads.length,
      policiesIssued: wonLeads.length,
      lostLeads: lostLeads.length,
      staleLeads: staleLeads.length,
      upcomingFollowUps,
      expectedPipeline: openLeads.reduce((s, l) => s + l.expectedAnnualPremium, 0),
      actualPremiumTotal: wonLeads.reduce((s, l) => s + (l.actualAnnualPremium ?? 0), 0),
      meetingsPending,
      meetingsCompletedThisMonth,
      visitsThisMonth,
      targets: {
        leads: sumMetric((r) => r.leads),
        meetings: sumMetric((r) => r.meetings),
        policies: sumMetric((r) => r.policies),
        premium: sumMetric((r) => r.premium),
      },
      stageDistribution,
      sourceBreakdown,
      productBreakdown,
      monthlyTrend,
      agentRanking: [...filteredTargetRows].sort((a, b) => b.overallPercent - a.overallPercent),
      recentActivities,
    };

    return summary as T;
  }

  throw new SupabaseApiError(`Unsupported action: ${method} ${route}`, 404);
}
