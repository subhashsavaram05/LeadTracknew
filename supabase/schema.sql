-- =============================================================================
-- LeadTrack: Complete Supabase PostgreSQL Schema, Triggers & Row Level Security
-- Bluconn Round 2 Project — Paste and run in Supabase SQL Editor
-- =============================================================================

create extension if not exists "pgcrypto";

-- 1. Profiles (extends Supabase auth.users — disable public sign-up in Auth settings)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  name text not null,
  mobile text not null default '',
  role text not null check (role in ('master_admin', 'do', 'agent')),
  do_id uuid references public.profiles(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists profiles_role_idx on public.profiles(role);
create index if not exists profiles_do_id_idx on public.profiles(do_id);

-- Security-definer helper functions (avoid recursive RLS evaluation)
create or replace function public.current_user_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and is_active = true;
$$;

create or replace function public.current_user_do_id()
returns uuid language sql stable security definer set search_path = public as $$
  select case
    when role = 'do' then id
    when role = 'agent' then coalesce(do_id, id)
    else null
  end
  from public.profiles where id = auth.uid() and is_active = true;
$$;

-- Trigger: DO can be deactivated ONLY after active agents are moved to another DO
create or replace function public.guard_do_deactivation()
returns trigger language plpgsql as $$
declare
  active_agent_count int;
begin
  if old.role = 'do' and old.is_active = true and new.is_active = false then
    select count(*) into active_agent_count
    from public.profiles
    where role = 'agent' and do_id = old.id and is_active = true;
    if active_agent_count > 0 then
      raise exception 'Cannot deactivate DO while % active agent(s) are assigned. Move those agents to another DO first.', active_agent_count;
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_guard_do_deactivation on public.profiles;
create trigger trg_guard_do_deactivation
  before update on public.profiles
  for each row execute function public.guard_do_deactivation();

-- 2. Configurable Lead Stages (TC15, TC16)
create table if not exists public.lead_stages (
  id bigserial primary key,
  name text not null unique,
  category text not null check (category in ('open', 'won', 'lost')),
  sort_order int not null,
  color_hex text not null default '#1D4ED8',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists lead_stages_sort_order_idx on public.lead_stages(sort_order);

-- 3. Products & Lead Sources
create table if not exists public.products (
  id bigserial primary key,
  name text not null unique,
  code text not null default '',
  description text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.lead_sources (
  id bigserial primary key,
  name text not null unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 4. Leads (duplicate mobile enforced per DO team via unique index — TC13)
create table if not exists public.leads (
  id bigserial primary key,
  client_mutation_id text unique,
  agent_id uuid not null references public.profiles(id),
  do_id uuid not null references public.profiles(id),
  created_by_id uuid not null references public.profiles(id),
  name text not null check (char_length(trim(name)) >= 2),
  mobile text not null,
  mobile_normalized text not null check (mobile_normalized ~ '^[6-9][0-9]{9}$'),
  area text not null check (char_length(trim(area)) >= 2),
  occupation text not null default '',
  source_id bigint not null references public.lead_sources(id),
  product_id bigint not null references public.products(id),
  expected_annual_premium numeric(12,2) not null default 0 check (expected_annual_premium >= 0),
  actual_annual_premium numeric(12,2) check (actual_annual_premium is null or actual_annual_premium > 0),
  stage_id bigint not null references public.lead_stages(id),
  notes text not null default '',
  next_follow_up_date date,
  policy_issued_at timestamptz,
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists leads_do_mobile_unique on public.leads(do_id, mobile_normalized);
create index if not exists leads_agent_id_idx on public.leads(agent_id);
create index if not exists leads_do_id_idx on public.leads(do_id);
create index if not exists leads_stage_id_idx on public.leads(stage_id);
create index if not exists leads_last_activity_idx on public.leads(last_activity_at);
create index if not exists leads_policy_issued_idx on public.leads(policy_issued_at);

-- Trigger: Enforce actual_annual_premium when policy is issued & clear when moved back (TC20)
create or replace function public.enforce_lead_stage_rules()
returns trigger language plpgsql as $$
declare
  new_cat text;
  old_cat text;
begin
  select category into new_cat from public.lead_stages where id = new.stage_id;
  if tg_op = 'UPDATE' then
    select category into old_cat from public.lead_stages where id = old.stage_id;
  end if;

  if new_cat = 'won' then
    if new.actual_annual_premium is null or new.actual_annual_premium <= 0 then
      raise exception 'Actual annual premium (> 0) is required when moving a lead to a Policy Issued stage.';
    end if;
    if new.policy_issued_at is null then
      new.policy_issued_at := now();
    end if;
  elsif tg_op = 'UPDATE' and old_cat = 'won' and new_cat <> 'won' then
    new.actual_annual_premium := null;
    new.policy_issued_at := null;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_enforce_lead_stage_rules on public.leads;
create trigger trg_enforce_lead_stage_rules
  before insert or update on public.leads
  for each row execute function public.enforce_lead_stage_rules();

-- 5. Stage History (immutable audit log — TC14)
create table if not exists public.lead_stage_history (
  id bigserial primary key,
  lead_id bigint not null references public.leads(id) on delete cascade,
  from_stage_id bigint references public.lead_stages(id),
  to_stage_id bigint not null references public.lead_stages(id),
  changed_by_id uuid not null references public.profiles(id),
  note text not null default '',
  changed_at timestamptz not null default now()
);

create index if not exists lead_stage_history_lead_idx on public.lead_stage_history(lead_id);

-- Trigger: Block deleting a stage that is referenced by leads or stage history (TC16)
create or replace function public.block_stage_delete_in_use()
returns trigger language plpgsql as $$
begin
  if exists (select 1 from public.leads where stage_id = old.id)
     or exists (select 1 from public.lead_stage_history where to_stage_id = old.id or from_stage_id = old.id) then
    raise exception 'Cannot delete stage "%" because it is in use by existing leads or stage history.', old.name;
  end if;
  return old;
end;
$$;

drop trigger if exists trg_block_stage_delete_in_use on public.lead_stages;
create trigger trg_block_stage_delete_in_use
  before delete on public.lead_stages
  for each row execute function public.block_stage_delete_in_use();

-- 6. Lead Activities (notes, visits, follow-ups, reassignments)
create table if not exists public.lead_activities (
  id bigserial primary key,
  lead_id bigint not null references public.leads(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  activity_type text not null check (activity_type in ('note','visit','follow_up','reassigned','stage_change','meeting','created')),
  summary text not null,
  follow_up_date date,
  visited_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists lead_activities_lead_idx on public.lead_activities(lead_id);
create index if not exists lead_activities_type_idx on public.lead_activities(activity_type);

-- 7. DO Meetings (TC17, TC18)
create table if not exists public.meetings (
  id bigserial primary key,
  lead_id bigint not null references public.leads(id) on delete cascade,
  requested_by_id uuid not null references public.profiles(id),
  requested_to_id uuid not null references public.profiles(id),
  scheduled_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','accepted','rescheduled','declined','completed')),
  request_note text not null default '',
  response_reason text not null default '',
  outcome text not null default '',
  completed_at timestamptz,
  responded_by_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists meetings_requested_by_idx on public.meetings(requested_by_id);
create index if not exists meetings_requested_to_idx on public.meetings(requested_to_id);
create index if not exists meetings_lead_idx on public.meetings(lead_id);

-- 8. Monthly IST Targets (YYYY-MM in Asia/Kolkata — TC19, TC22)
create table if not exists public.monthly_targets (
  id bigserial primary key,
  agent_id uuid not null references public.profiles(id),
  do_id uuid not null references public.profiles(id),
  month_ist text not null check (month_ist ~ '^[0-9]{4}-[0-9]{2}$'),
  leads_target int not null default 0 check (leads_target >= 0),
  meetings_target int not null default 0 check (meetings_target >= 0),
  policies_target int not null default 0 check (policies_target >= 0),
  premium_target numeric(12,2) not null default 0 check (premium_target >= 0),
  set_by_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_id, month_ist)
);

-- =============================================================================
-- ROW LEVEL SECURITY (RLS) — HARDENED WITH "WITH CHECK" GUARDS (TC06–TC10)
-- =============================================================================
alter table public.profiles enable row level security;
alter table public.lead_stages enable row level security;
alter table public.products enable row level security;
alter table public.lead_sources enable row level security;
alter table public.leads enable row level security;
alter table public.lead_stage_history enable row level security;
alter table public.lead_activities enable row level security;
alter table public.meetings enable row level security;
alter table public.monthly_targets enable row level security;

-- Profiles
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles for select using (
  public.current_user_role() = 'master_admin'
  or id = auth.uid()
  or (public.current_user_role() = 'do' and (do_id = auth.uid() or role = 'master_admin'))
  or (public.current_user_role() = 'agent' and (id = public.current_user_do_id() or role = 'master_admin'))
);

drop policy if exists "profiles_insert_admin" on public.profiles;
create policy "profiles_insert_admin" on public.profiles for insert with check (
  public.current_user_role() = 'master_admin'
  or (public.current_user_role() = 'do' and role = 'agent' and do_id = auth.uid())
);

drop policy if exists "profiles_update_admin" on public.profiles;
create policy "profiles_update_admin" on public.profiles for update
  using (
    public.current_user_role() = 'master_admin'
    or (public.current_user_role() = 'do' and role = 'agent' and do_id = auth.uid())
  )
  with check (
    public.current_user_role() = 'master_admin'
    or (public.current_user_role() = 'do' and role = 'agent' and do_id = auth.uid())
  );

-- Lookup tables (read for all active users, write for Master Admin only)
drop policy if exists "stages_read" on public.lead_stages;
create policy "stages_read" on public.lead_stages for select using (public.current_user_role() is not null);
drop policy if exists "stages_admin" on public.lead_stages;
create policy "stages_admin" on public.lead_stages for all
  using (public.current_user_role() = 'master_admin')
  with check (public.current_user_role() = 'master_admin');

drop policy if exists "products_read" on public.products;
create policy "products_read" on public.products for select using (public.current_user_role() is not null);
drop policy if exists "products_admin" on public.products;
create policy "products_admin" on public.products for all
  using (public.current_user_role() = 'master_admin')
  with check (public.current_user_role() = 'master_admin');

drop policy if exists "sources_read" on public.lead_sources;
create policy "sources_read" on public.lead_sources for select using (public.current_user_role() is not null);
drop policy if exists "sources_admin" on public.lead_sources;
create policy "sources_admin" on public.lead_sources for all
  using (public.current_user_role() = 'master_admin')
  with check (public.current_user_role() = 'master_admin');

-- Leads: strict DO & Agent isolation (prevents ownership tampering via WITH CHECK)
drop policy if exists "leads_select" on public.leads;
create policy "leads_select" on public.leads for select using (
  public.current_user_role() = 'master_admin'
  or (public.current_user_role() = 'do' and do_id = auth.uid())
  or (public.current_user_role() = 'agent' and agent_id = auth.uid())
);

drop policy if exists "leads_insert" on public.leads;
create policy "leads_insert" on public.leads for insert with check (
  public.current_user_role() = 'master_admin'
  or (public.current_user_role() = 'do' and do_id = auth.uid())
  or (public.current_user_role() = 'agent' and agent_id = auth.uid() and do_id = public.current_user_do_id())
);

drop policy if exists "leads_update" on public.leads;
create policy "leads_update" on public.leads for update
  using (
    public.current_user_role() = 'master_admin'
    or (public.current_user_role() = 'do' and do_id = auth.uid())
    or (public.current_user_role() = 'agent' and agent_id = auth.uid())
  )
  with check (
    public.current_user_role() = 'master_admin'
    or (public.current_user_role() = 'do' and do_id = auth.uid())
    or (public.current_user_role() = 'agent' and agent_id = auth.uid() and do_id = public.current_user_do_id())
  );

-- Stage History & Activities inherit lead visibility
drop policy if exists "history_select" on public.lead_stage_history;
create policy "history_select" on public.lead_stage_history for select using (
  exists (select 1 from public.leads l where l.id = lead_id)
);
drop policy if exists "history_insert" on public.lead_stage_history;
create policy "history_insert" on public.lead_stage_history for insert with check (
  changed_by_id = auth.uid() and exists (select 1 from public.leads l where l.id = lead_id)
);

drop policy if exists "activities_select" on public.lead_activities;
create policy "activities_select" on public.lead_activities for select using (
  exists (select 1 from public.leads l where l.id = lead_id)
);
drop policy if exists "activities_insert" on public.lead_activities;
create policy "activities_insert" on public.lead_activities for insert with check (
  user_id = auth.uid() and exists (select 1 from public.leads l where l.id = lead_id)
);

-- Meetings (TC17: visible only to requester, recipient DO, or Master Admin)
drop policy if exists "meetings_select" on public.meetings;
create policy "meetings_select" on public.meetings for select using (
  public.current_user_role() = 'master_admin'
  or requested_by_id = auth.uid()
  or requested_to_id = auth.uid()
);

drop policy if exists "meetings_insert" on public.meetings;
create policy "meetings_insert" on public.meetings for insert with check (
  public.current_user_role() in ('agent', 'do', 'master_admin')
  and requested_by_id = auth.uid()
  and (
    public.current_user_role() = 'master_admin'
    or requested_to_id = public.current_user_do_id()
    or exists (select 1 from public.profiles p where p.id = requested_to_id and p.role = 'master_admin' and p.is_active = true)
  )
);

drop policy if exists "meetings_update" on public.meetings;
create policy "meetings_update" on public.meetings for update
  using (
    public.current_user_role() = 'master_admin'
    or requested_to_id = auth.uid()
  )
  with check (
    public.current_user_role() = 'master_admin'
    or requested_to_id = auth.uid()
  );

-- Targets
drop policy if exists "targets_select" on public.monthly_targets;
create policy "targets_select" on public.monthly_targets for select using (
  public.current_user_role() = 'master_admin'
  or (public.current_user_role() = 'do' and do_id = auth.uid())
  or (public.current_user_role() = 'agent' and agent_id = auth.uid())
);

drop policy if exists "targets_write" on public.monthly_targets;
create policy "targets_write" on public.monthly_targets for all
  using (
    public.current_user_role() = 'master_admin'
    or (public.current_user_role() = 'do' and do_id = auth.uid())
  )
  with check (
    public.current_user_role() = 'master_admin'
    or (public.current_user_role() = 'do' and do_id = auth.uid())
  );

-- =============================================================================
-- DEFAULT METADATA SEED (safe & idempotent)
-- =============================================================================
insert into public.lead_stages (name, category, sort_order, color_hex) values
  ('New', 'open', 1, '#2563EB'),
  ('Contacted', 'open', 2, '#0284C7'),
  ('Met', 'open', 3, '#0D9488'),
  ('Canvassing', 'open', 4, '#7C3AED'),
  ('DO Meeting', 'open', 5, '#D97706'),
  ('Proposal Submitted', 'open', 6, '#EA580C'),
  ('Policy Issued', 'won', 7, '#16A34A'),
  ('Lost', 'lost', 8, '#DC2626')
on conflict (name) do nothing;

insert into public.products (name, code, description) values
  ('Term Shield Plan', 'TSP-101', 'Pure term life protection cover with flexible riders.'),
  ('Endowment Plus', 'ENP-204', 'Savings and life cover plan for medium-to-long-term goals.'),
  ('Child Future Plan', 'CFP-305', 'Milestone-based education and career protection policy.'),
  ('Retirement Annuity', 'RTA-408', 'Guaranteed post-retirement pension income plan.'),
  ('Whole Life Care', 'WLC-510', 'Lifelong coverage with annual survival benefits.')
on conflict (name) do nothing;

insert into public.lead_sources (name) values
  ('Referral'), ('Warm Circle'), ('Cold Call'), ('Seminar / Camp'), ('Existing Client'), ('Walk-in')
on conflict (name) do nothing;

-- Helpful SQL view for IST month reporting & stale lead flag (14-day rule)
create or replace view public.leads_reporting_view as
select
  l.*,
  s.name as stage_name,
  s.category as stage_category,
  to_char(l.created_at at time zone 'Asia/Kolkata', 'YYYY-MM') as created_month_ist,
  case when l.policy_issued_at is not null
    then to_char(l.policy_issued_at at time zone 'Asia/Kolkata', 'YYYY-MM')
    else null
  end as issued_month_ist,
  (s.category = 'open' and l.last_activity_at <= now() - interval '14 days') as is_stale
from public.leads l
join public.lead_stages s on s.id = l.stage_id;

-- =============================================================================
-- FIRST MASTER ADMIN BOOTSTRAP (run after creating user in Auth -> Users)
-- Replace PASTE_USER_UUID and email with your real Supabase Auth user details:
--
-- insert into public.profiles (id, email, name, mobile, role, is_active)
-- values ('PASTE_USER_UUID', 'owner@example.com', 'Master Admin', '9000000000', 'master_admin', true)
-- on conflict (id) do update set role = 'master_admin', is_active = true;
-- =============================================================================
