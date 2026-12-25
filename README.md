# LeadTrack — Insurance Lead, Meeting & Target CRM (PWA)

Built from scratch according to the **Bluconn Round 2 LeadTrack Project** requirements. LeadTrack helps insurance agents and Development Officers (DOs) manage customer leads, stage transitions, joint DO meetings, and monthly IST targets across desktop and mobile (installable Android PWA).

> Uses **dummy data only**. No third-party insurance logos (including LIC) are used.

## Key Capabilities

- **Role-Based Access & Team Isolation**:
  - `Master Admin` (owner): Full visibility across all DOs, agents, stages, products, sources, targets, and leads.
  - `Admin (DO)`: Adds/deactivates their own agents, sets monthly IST targets, handles meeting requests, and views only their team's data.
  - `Agent`: Adds/updates own leads, logs visits, schedules follow-ups, requests DO meetings, and tracks own monthly progress.
  - Server-side authorization enforced on every `/api/*` endpoint (no frontend-only hiding).
- **Lead Journey & Configurable Stages**:
  - Default stages: `New → Contacted → Met → Canvassing → DO Meeting → Proposal Submitted → Policy Issued` or `Lost`.
  - Immutable stage history recording old stage, new stage, user, note, and timestamp.
  - `Policy Issued` requires `Actual Annual Premium`; moving a policy back automatically decreases target counts.
  - Master Admin can add, rename, reorder, deactivate, and mark stages (`open` / `won` / `lost`). Deleting a stage in use is blocked.
- **IST Targets & Stale Leads**:
  - Monthly boundaries strictly follow **Asia/Kolkata (IST, UTC+05:30)**.
  - Meetings held = logged visits + completed DO meetings.
  - Open leads with no update for `>= 14 days` are flagged stale; issued and lost leads are never stale.
- **Duplicate Mobile Protection**: Enforced per DO team at both the API and PostgreSQL unique index `(do_id, mobile_normalized)` without revealing another agent's notes.
- **Filters, Drill-Down & CSV Export**: Combined date, DO, agent, stage, product, source, area, and stale filters. Clicking KPI cards or chart bars opens the matching lead list with formula-safe CSV export.
- **Installable Android PWA & Offline Queue**:
  - Complete Web App Manifest (`id`, `name`, `short_name: LeadTrack`, `display: standalone`, separate `any` and `maskable` icons, `apple-touch-icon.png`).
  - Service worker with `NetworkOnly` for `/api/*` so sensitive lead PII is never stored in shared device caches.
  - Offline lead queueing with UUID idempotency keys (`client_mutation_id`) so reconnecting syncs **exactly once**. Duplicate conflicts are surfaced visibly for review.
  - Safe update prompt prevents losing unsynced offline leads during releases.
  - Logout warns if unsynced leads exist and clears all local caches for shared phones.

## Quick Start: Supabase + Vercel Deployment (Recommended)

LeadTrack uses a **single role-based login screen** — Master Admin, Development Officer (DO), and Agent all sign in at the same URL and are automatically routed to their permitted views with Row Level Security (RLS) enforced in PostgreSQL.

1. **Create a Supabase project**: Open [supabase.com](https://supabase.com) and create a new project.
2. **Run database schema & seed lookup data**: Open **SQL Editor**, paste and run `supabase/schema.sql`. This creates all tables, unique indexes, triggers, RLS policies, default stages, products, sources, and `leads_reporting_view`.
3. **Create the first Master Admin**:
   - Go to **Authentication → Users → Add user → Create new user** (check **Auto Confirm User**) and copy the user's **UUID**.
   - Run the commented `insert into public.profiles ...` snippet at the bottom of `supabase/schema.sql` with that UUID (without angle brackets).
4. **Disable public sign-up**: Under **Authentication → Sign In / Up settings** (or **Providers → Email**), disable new public sign-ups so only invited team members can log in.
5. **Deploy on Vercel**:
   - Push this repository to GitHub, then import it in [Vercel](https://vercel.com/new).
   - Keep the default Vite settings (`npm run build`, output directory `dist`).
   - Add two environment variables in Vercel Project Settings:
     - `VITE_SUPABASE_URL` — your Supabase Project URL
     - `VITE_SUPABASE_ANON_KEY` — your Supabase publishable (`anon`) key (never add `service_role` keys)
   - Click **Deploy**, then add your live Vercel URL to Supabase **Authentication → URL Configuration → Site URL & Redirect URLs**.
6. **Add DOs & Agents**: Create each user in Supabase **Authentication → Users**, copy their UUID, and link them inside LeadTrack on **Team & Users → Add DO / Agent**.

## Local Development

```bash
cp .env.example .env
# Fill in VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env
npm install
npm run dev        # starts on http://localhost:3000
```

(Optional legacy PostgreSQL / Express API mode is also included in `src/db/` and `src/server/` if Supabase env vars are not set.)

## Verification Matrix (TC01–TC28)

- **Access & Users (TC01–TC05)**: Role-based home redirect, generic login error, DO creates agent under self, agent deactivation immediately revokes active sessions in PostgreSQL, bulk/single lead reassignment preserves history.
- **Data Isolation (TC06–TC10)**: DO-A cannot see DO-B leads or open `/leads/:id` across teams (`403`); Agents cannot read peer leads or call admin endpoints (`403`); Master Admin views all.
- **Leads & Stages (TC11–TC16)**: New leads start in first active open stage, Indian mobile validation, team-scoped duplicate mobile block without leaking notes, stage history audit trail, configurable stage reorder, delete blocked when in use.
- **Meetings (TC17–TC18)**: Visible only to requester, recipient DO, or Master Admin; reschedule/decline reasons & outcomes shown to agent.
- **Targets & Dashboards (TC19–TC23)**: Policy issuance %, moving issued lead back reduces counts, matching filter totals across dashboard/drill-down/CSV, IST month-end grouping, empty-state safe (`0%` / `—`, zero `NaN`).
- **PWA & Sync (TC24–TC28)**: Standalone Android install, idempotent offline queue sync with duplicate review, shared-phone logout cache clearing, safe prompt update preserving unsynced items.
