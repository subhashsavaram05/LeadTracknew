import { Router, type Response } from 'express';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  leadActivities,
  leadSources,
  leadStageHistory,
  leadStages,
  leads,
  meetings,
  monthlyTargets,
  products,
  users,
} from '../db/schema.ts';
import { ensureBaseMetadata, seedDemoDataset } from '../db/seed-core.ts';
import { hashPassword, verifyPassword } from '../lib/auth-crypto.ts';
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
} from '../lib/ist.ts';
import type {
  AgentTargetRow,
  AuthUser,
  LeadItem,
  StageCategory,
  UserRole,
} from '../lib/types.ts';
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  createDbSession,
  parseCookies,
  requireAuth,
  requireRoles,
  revokeAllUserSessions,
  revokeTokenSession,
  setSessionCookie,
  toAuthUser,
  type AuthedRequest,
  type ServerAuthUser,
} from './auth.ts';

export const apiRouter = Router();

// Neutralize spreadsheet formula injection in CSV export
function csvCell(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function handleServerError(res: Response, err: unknown, fallbackMessage: string) {
  console.error(fallbackMessage, err);
  res.status(500).json({ error: fallbackMessage });
}

function parseIntParam(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// =============================================================================
// AUTH & BOOTSTRAP ROUTES
// =============================================================================

apiRouter.get('/auth/setup-status', async (_req, res) => {
  try {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'master_admin'));
    res.json({
      needsBootstrap: count === 0,
      hasEnvAdmin: Boolean(process.env['ADMIN_EMAIL'] && process.env['ADMIN_INITIAL_PASSWORD']),
    });
  } catch (err) {
    handleServerError(res, err, 'Failed to check setup status.');
  }
});

const bootstrapSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(120),
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  mobile: z.string().trim().optional().default(''),
  loadDemoData: z.boolean().optional().default(true),
});

apiRouter.post('/auth/bootstrap', async (req, res) => {
  try {
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
      return;
    }

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'master_admin'));

    if (count > 0) {
      res.status(403).json({ error: 'Initial setup is already complete. Please sign in.' });
      return;
    }

    await ensureBaseMetadata();

    const [owner] = await db
      .insert(users)
      .values({
        email: parsed.data.email.toLowerCase(),
        name: parsed.data.name,
        mobile: parsed.data.mobile,
        passwordHash: hashPassword(parsed.data.password),
        role: 'master_admin',
        doId: null,
        isActive: true,
      })
      .returning();

    let demoInfo: { accounts: string[]; message: string } | null = null;
    if (parsed.data.loadDemoData) {
      demoInfo = await seedDemoDataset(owner.id, parsed.data.password);
    }

    const { rawToken, expiresAt } = await createDbSession(owner.id);
    setSessionCookie(res, rawToken, expiresAt);
    const authUser = await toAuthUser(owner.id);

    res.status(201).json({ user: authUser, demoInfo });
  } catch (err) {
    handleServerError(res, err, 'Failed to initialize Master Admin account.');
  }
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

apiRouter.post('/auth/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      // Generic error per TC02
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!row || !verifyPassword(parsed.data.password, row.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (!row.isActive) {
      res.status(403).json({ error: 'Your account has been deactivated. Contact your administrator.' });
      return;
    }

    const { rawToken, expiresAt } = await createDbSession(row.id);
    setSessionCookie(res, rawToken, expiresAt);
    const authUser = await toAuthUser(row.id);

    res.json({ user: authUser });
  } catch (err) {
    handleServerError(res, err, 'Login failed. Please try again.');
  }
});

apiRouter.post('/auth/google', requireAuth, async (req: AuthedRequest, res) => {
  res.json({ user: req.authUser });
});

apiRouter.get('/auth/me', requireAuth, async (req: AuthedRequest, res) => {
  res.json({ user: req.authUser });
});

apiRouter.post('/auth/logout', async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      await revokeTokenSession(rawToken);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to log out.');
  }
});

// =============================================================================
// METADATA BUNDLE (stages, products, sources, scoped DOs & agents, areas)
// =============================================================================

apiRouter.get('/metadata', requireAuth, async (req: AuthedRequest, res) => {
  try {
    await ensureBaseMetadata();
    const user = req.authUser!;

    const stageRows = await db
      .select()
      .from(leadStages)
      .orderBy(asc(leadStages.sortOrder), asc(leadStages.id));

    const stageLeadCounts = await db
      .select({ stageId: leads.stageId, count: sql<number>`count(*)::int` })
      .from(leads)
      .groupBy(leads.stageId);
    const stageHistoryCounts = await db
      .select({ stageId: leadStageHistory.toStageId, count: sql<number>`count(*)::int` })
      .from(leadStageHistory)
      .groupBy(leadStageHistory.toStageId);
    const stageFromHistoryCounts = await db
      .select({ stageId: leadStageHistory.fromStageId, count: sql<number>`count(*)::int` })
      .from(leadStageHistory)
      .groupBy(leadStageHistory.fromStageId);

    const leadCountMap = new Map(stageLeadCounts.map((r) => [r.stageId, r.count]));
    const histCountMap = new Map<number, number>();
    for (const r of stageHistoryCounts) {
      histCountMap.set(r.stageId, (histCountMap.get(r.stageId) ?? 0) + r.count);
    }
    for (const r of stageFromHistoryCounts) {
      if (r.stageId) {
        histCountMap.set(r.stageId, (histCountMap.get(r.stageId) ?? 0) + r.count);
      }
    }

    const stagesOut = stageRows.map((s) => {
      const leadCount = leadCountMap.get(s.id) ?? 0;
      const historyCount = histCountMap.get(s.id) ?? 0;
      return {
        ...s,
        leadCount,
        historyCount,
        inUse: leadCount > 0 || historyCount > 0,
      };
    });

    const productRows = await db.select().from(products).orderBy(asc(products.name));
    const sourceRows = await db.select().from(leadSources).orderBy(asc(leadSources.name));

    const allUsers = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        doId: users.doId,
        isActive: users.isActive,
      })
      .from(users)
      .orderBy(asc(users.name));

    const nameById = new Map(allUsers.map((u) => [u.id, u.name]));

    let dos = allUsers
      .filter((u) => u.role === 'do' || u.role === 'master_admin')
      .map((u) => ({ id: u.id, name: u.name, email: u.email, isActive: u.isActive }));

    let agents = allUsers
      .filter((u) => u.role === 'agent')
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        doId: u.doId,
        doName: u.doId ? nameById.get(u.doId) ?? null : null,
        isActive: u.isActive,
      }));

    if (user.role === 'do') {
      dos = dos.filter((d) => d.id === user.id);
      agents = agents.filter((a) => a.doId === user.id);
    } else if (user.role === 'agent') {
      dos = dos.filter((d) => d.id === user.doId);
      agents = agents.filter((a) => a.id === user.id);
    }

    // Meeting recipients: Agent can request meeting with their DO or any active Master Admin
    const meetingRecipients = allUsers
      .filter((u) => {
        if (!u.isActive) return false;
        if (u.role === 'master_admin') return true;
        if (user.role === 'agent' && u.id === user.doId) return true;
        if (user.role === 'do' && u.role === 'master_admin') return true;
        return false;
      })
      .map((u) => ({ id: u.id, name: u.name, role: u.role as UserRole, email: u.email }));

    // Scoped areas list for filters
    const areaScope =
      user.role === 'master_admin'
        ? undefined
        : user.role === 'do'
          ? eq(leads.doId, user.id)
          : eq(leads.agentId, user.id);

    const areaRows = await db
      .selectDistinct({ area: leads.area })
      .from(leads)
      .where(areaScope)
      .orderBy(asc(leads.area));

    res.json({
      stages: stagesOut,
      products: productRows,
      sources: sourceRows,
      dos,
      agents,
      areas: areaRows.map((a) => a.area).filter(Boolean),
      meetingRecipients,
    });
  } catch (err) {
    handleServerError(res, err, 'Failed to load reference data.');
  }
});

// =============================================================================
// DEMO DATA SEEDING (Master Admin only, explicit password provided)
// =============================================================================

apiRouter.post('/admin/seed-demo', requireAuth, requireRoles('master_admin'), async (req: AuthedRequest, res) => {
  try {
    const schema = z.object({ demoPassword: z.string().min(8, 'Demo password must be at least 8 characters') });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid password.' });
      return;
    }
    const result = await seedDemoDataset(req.authUser!.id, parsed.data.demoPassword);
    res.json(result);
  } catch (err) {
    handleServerError(res, err, 'Failed to seed demo data.');
  }
});

// =============================================================================
// CONFIGURABLE STAGES, PRODUCTS & SOURCES (Master Admin only — TC15, TC16)
// =============================================================================

const stageCreateSchema = z.object({
  name: z.string().trim().min(2).max(60),
  category: z.enum(['open', 'won', 'lost']),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#1D4ED8'),
});

apiRouter.post('/stages', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const parsed = stageCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid stage input.' });
      return;
    }
    const [{ maxOrder }] = await db
      .select({ maxOrder: sql<number>`coalesce(max(${leadStages.sortOrder}), 0)::int` })
      .from(leadStages);

    const [created] = await db
      .insert(leadStages)
      .values({
        name: parsed.data.name,
        category: parsed.data.category,
        colorHex: parsed.data.colorHex,
        sortOrder: maxOrder + 1,
        isActive: true,
      })
      .returning();

    res.status(201).json({ stage: created });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      res.status(409).json({ error: 'A stage with this name already exists.' });
      return;
    }
    handleServerError(res, err, 'Failed to create stage.');
  }
});

const stageUpdateSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  category: z.enum(['open', 'won', 'lost']).optional(),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  isActive: z.boolean().optional(),
});

apiRouter.patch('/stages/:id', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid stage ID.' });
      return;
    }
    const parsed = stageUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid stage data.' });
      return;
    }

    const [updated] = await db
      .update(leadStages)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(leadStages.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Stage not found.' });
      return;
    }
    res.json({ stage: updated });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      res.status(409).json({ error: 'Stage name is already taken.' });
      return;
    }
    handleServerError(res, err, 'Failed to update stage.');
  }
});

apiRouter.post('/stages/reorder', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const parsed = z.object({ orderedIds: z.array(z.number().int().positive()).min(1) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid stage order list.' });
      return;
    }
    await db.transaction(async (tx) => {
      for (let i = 0; i < parsed.data.orderedIds.length; i++) {
        await tx
          .update(leadStages)
          .set({ sortOrder: i + 1, updatedAt: new Date() })
          .where(eq(leadStages.id, parsed.data.orderedIds[i]));
      }
    });
    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to reorder stages.');
  }
});

apiRouter.delete('/stages/:id', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid stage ID.' });
      return;
    }

    const [{ leadCount }] = await db
      .select({ leadCount: sql<number>`count(*)::int` })
      .from(leads)
      .where(eq(leads.stageId, id));

    const [{ histCount }] = await db
      .select({ histCount: sql<number>`count(*)::int` })
      .from(leadStageHistory)
      .where(or(eq(leadStageHistory.toStageId, id), eq(leadStageHistory.fromStageId, id)));

    if (leadCount > 0 || histCount > 0) {
      res.status(409).json({
        error: 'This stage is in use by existing leads or stage history and cannot be deleted. You can deactivate it instead.',
      });
      return;
    }

    const [deleted] = await db.delete(leadStages).where(eq(leadStages.id, id)).returning();
    if (!deleted) {
      res.status(404).json({ error: 'Stage not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to delete stage.');
  }
});

// Products CRUD (Master Admin)
apiRouter.post('/products', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const parsed = z
      .object({
        name: z.string().trim().min(2).max(100),
        code: z.string().trim().max(30).optional().default(''),
        description: z.string().trim().max(300).optional().default(''),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid product.' });
      return;
    }
    const [created] = await db.insert(products).values(parsed.data).returning();
    res.status(201).json({ product: created });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      res.status(409).json({ error: 'Product name already exists.' });
      return;
    }
    handleServerError(res, err, 'Failed to create product.');
  }
});

apiRouter.patch('/products/:id', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }
    const parsed = z
      .object({
        name: z.string().trim().min(2).max(100).optional(),
        code: z.string().trim().max(30).optional(),
        description: z.string().trim().max(300).optional(),
        isActive: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid product update.' });
      return;
    }
    const [updated] = await db.update(products).set(parsed.data).where(eq(products.id, id)).returning();
    if (!updated) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    res.json({ product: updated });
  } catch (err) {
    handleServerError(res, err, 'Failed to update product.');
  }
});

// Sources CRUD (Master Admin)
apiRouter.post('/sources', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const parsed = z.object({ name: z.string().trim().min(2).max(80) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid source name.' });
      return;
    }
    const [created] = await db.insert(leadSources).values(parsed.data).returning();
    res.status(201).json({ source: created });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      res.status(409).json({ error: 'Lead source already exists.' });
      return;
    }
    handleServerError(res, err, 'Failed to create lead source.');
  }
});

apiRouter.patch('/sources/:id', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid source ID.' });
      return;
    }
    const parsed = z
      .object({
        name: z.string().trim().min(2).max(80).optional(),
        isActive: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid source update.' });
      return;
    }
    const [updated] = await db.update(leadSources).set(parsed.data).where(eq(leadSources.id, id)).returning();
    if (!updated) {
      res.status(404).json({ error: 'Source not found.' });
      return;
    }
    res.json({ source: updated });
  } catch (err) {
    handleServerError(res, err, 'Failed to update source.');
  }
});

// =============================================================================
// USER MANAGEMENT (DO & Master Admin only — TC03, TC04, TC09)
// =============================================================================

apiRouter.get('/users', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const me = req.authUser!;
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        mobile: users.mobile,
        role: users.role,
        doId: users.doId,
        isActive: users.isActive,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(asc(users.role), asc(users.name));

    const nameById = new Map(rows.map((r) => [r.id, r.name]));

    const visible =
      me.role === 'master_admin'
        ? rows
        : rows.filter((r) => r.id === me.id || (r.role === 'agent' && r.doId === me.id));

    const leadRows = await db
      .select({
        agentId: leads.agentId,
        doId: leads.doId,
        stageCategory: leadStages.category,
      })
      .from(leads)
      .innerJoin(leadStages, eq(leads.stageId, leadStages.id));

    const statsByAgent = new Map<number, { total: number; open: number; won: number }>();
    const statsByDo = new Map<number, { total: number; open: number; won: number }>();

    for (const l of leadRows) {
      const a = statsByAgent.get(l.agentId) ?? { total: 0, open: 0, won: 0 };
      a.total++;
      if (l.stageCategory === 'open') a.open++;
      if (l.stageCategory === 'won') a.won++;
      statsByAgent.set(l.agentId, a);

      const d = statsByDo.get(l.doId) ?? { total: 0, open: 0, won: 0 };
      d.total++;
      if (l.stageCategory === 'open') d.open++;
      if (l.stageCategory === 'won') d.won++;
      statsByDo.set(l.doId, d);
    }

    const activeAgentsByDo = new Map<number, number>();
    for (const r of rows) {
      if (r.role === 'agent' && r.isActive && r.doId) {
        activeAgentsByDo.set(r.doId, (activeAgentsByDo.get(r.doId) ?? 0) + 1);
      }
    }

    const enriched = visible.map((u) => {
      const st = u.role === 'agent' ? statsByAgent.get(u.id) : statsByDo.get(u.id);
      return {
        ...u,
        doName: u.doId ? nameById.get(u.doId) ?? null : null,
        activeAgentCount: activeAgentsByDo.get(u.id) ?? 0,
        leadCount: st?.total ?? 0,
        openLeadCount: st?.open ?? 0,
        issuedPolicyCount: st?.won ?? 0,
        createdAt: u.createdAt.toISOString(),
      };
    });

    res.json({ users: enriched });
  } catch (err) {
    handleServerError(res, err, 'Failed to fetch users.');
  }
});

const createUserSchema = z.object({
  name: z.string().trim().min(2, 'Full name is required').max(120),
  email: z.string().trim().email('Valid email is required'),
  mobile: z.string().trim().optional().default(''),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: z.enum(['do', 'agent']),
  doId: z.number().int().positive().nullable().optional(),
});

apiRouter.post('/users', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const me = req.authUser!;
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid user details.' });
      return;
    }

    let role: UserRole = parsed.data.role;
    let doId: number | null = parsed.data.doId ?? null;

    if (me.role === 'do') {
      // DO can ONLY create agents under themselves (TC03)
      if (role !== 'agent') {
        res.status(403).json({ error: 'Development Officers can only add agents to their own team.' });
        return;
      }
      doId = me.id;
    } else if (me.role === 'master_admin' && role === 'agent') {
      if (!doId) {
        // Master Admin can have direct agents
        doId = me.id;
      } else {
        const [doUser] = await db
          .select({ id: users.id, role: users.role, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, doId))
          .limit(1);
        if (!doUser || (doUser.role !== 'do' && doUser.role !== 'master_admin')) {
          res.status(400).json({ error: 'Selected DO is invalid.' });
          return;
        }
      }
    } else {
      doId = null;
    }

    const [created] = await db
      .insert(users)
      .values({
        email: parsed.data.email.toLowerCase(),
        name: parsed.data.name,
        mobile: parsed.data.mobile,
        passwordHash: hashPassword(parsed.data.password),
        role,
        doId,
        isActive: true,
      })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        mobile: users.mobile,
        role: users.role,
        doId: users.doId,
        isActive: users.isActive,
        createdAt: users.createdAt,
      });

    res.status(201).json({ user: created });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }
    handleServerError(res, err, 'Failed to create user.');
  }
});

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  mobile: z.string().trim().max(20).optional(),
  password: z.string().min(8).max(128).optional(),
  doId: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
});

apiRouter.patch('/users/:id', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const me = req.authUser!;
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid user ID.' });
      return;
    }

    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' });
      return;
    }

    const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (me.role === 'do') {
      if (target.role !== 'agent' || target.doId !== me.id) {
        res.status(403).json({ error: 'You can only manage agents assigned to your team.' });
        return;
      }
      if (parsed.data.doId !== undefined && parsed.data.doId !== me.id) {
        res.status(403).json({ error: 'Only Master Admin can move agents between DOs.' });
        return;
      }
    }

    if (target.id === me.id && parsed.data.isActive === false) {
      res.status(400).json({ error: 'You cannot deactivate your own account.' });
      return;
    }

    // Rule: DO can be deactivated ONLY after their agents are moved to another DO
    if (target.role === 'do' && parsed.data.isActive === false) {
      const [{ activeCount }] = await db
        .select({ activeCount: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.role, 'agent'), eq(users.doId, target.id), eq(users.isActive, true)));
      if (activeCount > 0) {
        res.status(400).json({
          error: `Cannot deactivate DO while ${activeCount} active agent(s) are assigned. Move those agents to another DO first.`,
        });
        return;
      }
    }

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.name !== undefined) patch['name'] = parsed.data.name;
    if (parsed.data.mobile !== undefined) patch['mobile'] = parsed.data.mobile;
    if (parsed.data.isActive !== undefined) patch['isActive'] = parsed.data.isActive;
    if (parsed.data.password) patch['passwordHash'] = hashPassword(parsed.data.password);

    if (parsed.data.doId !== undefined && me.role === 'master_admin' && target.role === 'agent') {
      const newDoId = parsed.data.doId ?? me.id;
      const [newDo] = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(eq(users.id, newDoId))
        .limit(1);
      if (!newDo || (newDo.role !== 'do' && newDo.role !== 'master_admin')) {
        res.status(400).json({ error: 'Target DO is invalid.' });
        return;
      }
      patch['doId'] = newDoId;
      // Keep the agent's leads synced with their new DO team
      await db.update(leads).set({ doId: newDoId, updatedAt: new Date() }).where(eq(leads.agentId, target.id));
    }

    const [updated] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, id))
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        mobile: users.mobile,
        role: users.role,
        doId: users.doId,
        isActive: users.isActive,
        createdAt: users.createdAt,
      });

    // TC04: Immediately revoke all active sessions on deactivation!
    if (parsed.data.isActive === false) {
      await revokeAllUserSessions(id);
    }

    res.json({ user: updated });
  } catch (err) {
    handleServerError(res, err, 'Failed to update user.');
  }
});

// Move all agents from one DO to another DO (Master Admin only)
apiRouter.post('/users/:id/move-agents', requireAuth, requireRoles('master_admin'), async (req, res) => {
  try {
    const fromDoId = parseIntParam(req.params['id']);
    const parsed = z.object({ toDoId: z.number().int().positive() }).safeParse(req.body);
    if (!fromDoId || !parsed.success || fromDoId === parsed.data.toDoId) {
      res.status(400).json({ error: 'Select a different target DO.' });
      return;
    }

    const [toDo] = await db
      .select({ id: users.id, role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, parsed.data.toDoId))
      .limit(1);

    if (!toDo || !toDo.isActive || (toDo.role !== 'do' && toDo.role !== 'master_admin')) {
      res.status(400).json({ error: 'Target DO must be active.' });
      return;
    }

    const moved = await db.transaction(async (tx) => {
      const agents = await tx
        .update(users)
        .set({ doId: toDo.id, updatedAt: new Date() })
        .where(and(eq(users.role, 'agent'), eq(users.doId, fromDoId)))
        .returning({ id: users.id });

      await tx
        .update(leads)
        .set({ doId: toDo.id, updatedAt: new Date() })
        .where(eq(leads.doId, fromDoId));

      await tx
        .update(monthlyTargets)
        .set({ doId: toDo.id, updatedAt: new Date() })
        .where(eq(monthlyTargets.doId, fromDoId));

      return agents.length;
    });

    res.json({ ok: true, movedAgents: moved });
  } catch (err) {
    handleServerError(res, err, 'Failed to move agents to target DO.');
  }
});

// =============================================================================
// LEADS QUERY HELPER (Guarantees Dashboard totals === Drill-down === CSV, TC21)
// =============================================================================

interface ParsedLeadFilters {
  search: string;
  monthIst: string;
  issuedMonthIst: string;
  dateFrom: string;
  dateTo: string;
  doId: number | null;
  agentId: number | null;
  stageId: number | null;
  category: StageCategory | '';
  productId: number | null;
  sourceId: number | null;
  area: string;
  staleOnly: boolean;
  followUpDue: boolean;
}

function parseLeadFilters(query: Record<string, unknown>): ParsedLeadFilters {
  const str = (k: string) => (typeof query[k] === 'string' ? (query[k] as string).trim() : '');
  const catRaw = str('category');
  const category: StageCategory | '' =
    catRaw === 'open' || catRaw === 'won' || catRaw === 'lost' ? catRaw : '';

  return {
    search: str('search'),
    monthIst: /^\d{4}-\d{2}$/.test(str('monthIst')) ? str('monthIst') : '',
    issuedMonthIst: /^\d{4}-\d{2}$/.test(str('issuedMonthIst')) ? str('issuedMonthIst') : '',
    dateFrom: /^\d{4}-\d{2}-\d{2}$/.test(str('dateFrom')) ? str('dateFrom') : '',
    dateTo: /^\d{4}-\d{2}-\d{2}$/.test(str('dateTo')) ? str('dateTo') : '',
    doId: parseIntParam(query['doId']),
    agentId: parseIntParam(query['agentId']),
    stageId: parseIntParam(query['stageId']),
    category,
    productId: parseIntParam(query['productId']),
    sourceId: parseIntParam(query['sourceId']),
    area: str('area'),
    staleOnly: query['staleOnly'] === 'true' || query['staleOnly'] === '1',
    followUpDue: query['followUpDue'] === 'true' || query['followUpDue'] === '1',
  };
}

async function fetchScopedLeads(user: ServerAuthUser, filters: ParsedLeadFilters): Promise<LeadItem[]> {
  const conditions: SQL[] = [];

  // Mandatory server-side RBAC isolation (TC06 - TC10)
  if (user.role === 'agent') {
    conditions.push(eq(leads.agentId, user.id));
  } else if (user.role === 'do') {
    conditions.push(eq(leads.doId, user.id));
  }

  if (filters.doId && user.role === 'master_admin') {
    conditions.push(eq(leads.doId, filters.doId));
  }
  if (filters.agentId && user.role !== 'agent') {
    conditions.push(eq(leads.agentId, filters.agentId));
  }
  if (filters.stageId) {
    conditions.push(eq(leads.stageId, filters.stageId));
  }
  if (filters.category) {
    conditions.push(eq(leadStages.category, filters.category));
  }
  if (filters.productId) {
    conditions.push(eq(leads.productId, filters.productId));
  }
  if (filters.sourceId) {
    conditions.push(eq(leads.sourceId, filters.sourceId));
  }
  if (filters.area) {
    conditions.push(eq(leads.area, filters.area));
  }
  if (filters.monthIst) {
    const { start, end } = getISTMonthBounds(filters.monthIst);
    conditions.push(gte(leads.createdAt, start));
    conditions.push(lt(leads.createdAt, end));
  }
  if (filters.issuedMonthIst) {
    const { start, end } = getISTMonthBounds(filters.issuedMonthIst);
    conditions.push(eq(leadStages.category, 'won'));
    conditions.push(gte(leads.policyIssuedAt, start));
    conditions.push(lt(leads.policyIssuedAt, end));
  }
  if (filters.dateFrom) {
    conditions.push(gte(leads.createdAt, getISTDayStart(filters.dateFrom)));
  }
  if (filters.dateTo) {
    conditions.push(lte(leads.createdAt, getISTDayEnd(filters.dateTo)));
  }
  if (filters.staleOnly) {
    const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    conditions.push(eq(leadStages.category, 'open'));
    conditions.push(lte(leads.lastActivityAt, cutoff));
  }
  if (filters.followUpDue) {
    const todayIst = getISTDateString();
    conditions.push(eq(leadStages.category, 'open'));
    conditions.push(lte(leads.nextFollowUpDate, todayIst));
  }
  if (filters.search) {
    const like = `%${filters.search}%`;
    const cond = or(
      ilike(leads.name, like),
      ilike(leads.mobile, like),
      ilike(leads.area, like),
      ilike(leads.occupation, like),
      ilike(leads.notes, like),
    );
    if (cond) conditions.push(cond);
  }

  const rows = await db
    .select({
      lead: leads,
      stageName: leadStages.name,
      stageCategory: leadStages.category,
      stageColor: leadStages.colorHex,
      sourceName: leadSources.name,
      productName: products.name,
    })
    .from(leads)
    .innerJoin(leadStages, eq(leads.stageId, leadStages.id))
    .innerJoin(leadSources, eq(leads.sourceId, leadSources.id))
    .innerJoin(products, eq(leads.productId, products.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(leads.updatedAt), desc(leads.id));

  const userRows = await db.select({ id: users.id, name: users.name }).from(users);
  const nameMap = new Map(userRows.map((u) => [u.id, u.name]));
  const nowMs = Date.now();

  return rows.map(({ lead, stageName, stageCategory, stageColor, sourceName, productName }) => {
    const stale = isLeadStale(lead.lastActivityAt, stageCategory, nowMs);
    const daysSinceActivity = Math.max(
      0,
      Math.floor((nowMs - lead.lastActivityAt.getTime()) / (24 * 60 * 60 * 1000)),
    );
    return {
      id: lead.id,
      clientMutationId: lead.clientMutationId,
      agentId: lead.agentId,
      agentName: nameMap.get(lead.agentId) ?? 'Unknown Agent',
      doId: lead.doId,
      doName: nameMap.get(lead.doId) ?? 'Unknown DO',
      name: lead.name,
      mobile: lead.mobile,
      area: lead.area,
      occupation: lead.occupation,
      sourceId: lead.sourceId,
      sourceName,
      productId: lead.productId,
      productName,
      expectedAnnualPremium: Number(lead.expectedAnnualPremium ?? 0),
      actualAnnualPremium: lead.actualAnnualPremium !== null ? Number(lead.actualAnnualPremium) : null,
      stageId: lead.stageId,
      stageName,
      stageCategory: stageCategory as StageCategory,
      stageColor,
      notes: lead.notes,
      nextFollowUpDate: lead.nextFollowUpDate,
      policyIssuedAt: lead.policyIssuedAt ? lead.policyIssuedAt.toISOString() : null,
      lastActivityAt: lead.lastActivityAt.toISOString(),
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      isStale: stale,
      daysSinceActivity,
    };
  });
}

// =============================================================================
// LEADS CRUD, STAGE HISTORY, VISITS, NOTES, REASSIGNMENT & OFFLINE SYNC
// =============================================================================

apiRouter.get('/leads', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const filters = parseLeadFilters(req.query as Record<string, unknown>);
    const items = await fetchScopedLeads(req.authUser!, filters);
    res.json({ leads: items, total: items.length });
  } catch (err) {
    handleServerError(res, err, 'Failed to fetch leads.');
  }
});

apiRouter.get('/leads/export', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const filters = parseLeadFilters(req.query as Record<string, unknown>);
    const items = await fetchScopedLeads(req.authUser!, filters);

    const headers = [
      'ID',
      'Customer Name',
      'Mobile',
      'Area',
      'Occupation',
      'Stage',
      'Category',
      'Product',
      'Source',
      'Agent',
      'DO',
      'Expected Annual Premium (INR)',
      'Actual Annual Premium (INR)',
      'Next Follow-up (IST)',
      'Stale (>14d)',
      'Created At (IST)',
      'Policy Issued At (IST)',
      'Notes',
    ];

    const lines = [headers.map(csvCell).join(',')];
    for (const l of items) {
      lines.push(
        [
          l.id,
          l.name,
          l.mobile,
          l.area,
          l.occupation,
          l.stageName,
          l.stageCategory,
          l.productName,
          l.sourceName,
          l.agentName,
          l.doName,
          l.expectedAnnualPremium,
          l.actualAnnualPremium ?? '',
          l.nextFollowUpDate ?? '',
          l.isStale ? 'Yes' : 'No',
          new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' }).format(new Date(l.createdAt)),
          l.policyIssuedAt ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(new Date(l.policyIssuedAt)) : '',
          l.notes,
        ]
          .map(csvCell)
          .join(','),
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="leadtrack-leads-${getISTDateString()}.csv"`);
    res.send(lines.join('\r\n'));
  } catch (err) {
    handleServerError(res, err, 'Failed to export CSV.');
  }
});

const createLeadSchema = z.object({
  clientMutationId: z.string().trim().min(6).max(120).optional(),
  name: z.string().trim().min(2, 'Customer name is required.').max(120),
  mobile: z.string().trim().min(1, 'Mobile number is required.').max(24),
  area: z.string().trim().min(2, 'Area is required.').max(120),
  occupation: z.string().trim().max(120).optional().default(''),
  sourceId: z.number().int().positive('Select a lead source.'),
  productId: z.number().int().positive('Select a product interest.'),
  expectedAnnualPremium: z.number().finite().min(0, 'Expected premium cannot be negative.'),
  notes: z.string().trim().max(2000).optional().default(''),
  nextFollowUpDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Follow-up date must be YYYY-MM-DD')
    .nullable()
    .optional(),
  agentId: z.number().int().positive().optional(),
});

async function createLeadInternal(user: ServerAuthUser, rawBody: unknown) {
  const parsed = createLeadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return { status: 400, body: { error: parsed.error.issues[0]?.message ?? 'Invalid lead details.' } };
  }

  const data = parsed.data;

  // Validate Indian mobile (TC12)
  if (!isValidIndianMobile(data.mobile)) {
    return {
      status: 400,
      body: { error: 'Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.', field: 'mobile' },
    };
  }
  const mobileNormalized = normalizeIndianMobile(data.mobile);

  // Idempotency check for offline sync (TC25)
  if (data.clientMutationId) {
    const [existingMut] = await db
      .select()
      .from(leads)
      .where(eq(leads.clientMutationId, data.clientMutationId))
      .limit(1);
    if (existingMut) {
      return { status: 200, body: { leadId: existingMut.id, deduplicated: true } };
    }
  }

  // Resolve owner agentId & doId securely
  let ownerAgentId = user.id;
  let ownerDoId = user.role === 'agent' ? user.doId : user.id;

  if ((user.role === 'do' || user.role === 'master_admin') && data.agentId) {
    const [targetAgent] = await db
      .select()
      .from(users)
      .where(eq(users.id, data.agentId))
      .limit(1);
    if (!targetAgent || !targetAgent.isActive) {
      return { status: 400, body: { error: 'Selected agent is invalid or inactive.' } };
    }
    if (user.role === 'do' && targetAgent.doId !== user.id) {
      return { status: 403, body: { error: 'You can only assign leads to agents in your own team.' } };
    }
    ownerAgentId = targetAgent.id;
    ownerDoId = targetAgent.role === 'agent' ? targetAgent.doId ?? user.id : targetAgent.id;
  }

  if (!ownerDoId) {
    return { status: 400, body: { error: 'Agent is not assigned to a Development Officer.' } };
  }

  // Duplicate mobile check within DO team WITHOUT leaking other agent's notes (TC13)
  const [dup] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.doId, ownerDoId), eq(leads.mobileNormalized, mobileNormalized)))
    .limit(1);

  if (dup) {
    return {
      status: 409,
      body: {
        error: 'A lead with this mobile number already exists in your DO team.',
        code: 'DUPLICATE_MOBILE',
        field: 'mobile',
      },
    };
  }

  // TC11: Always save in the FIRST active open stage
  const [firstStage] = await db
    .select()
    .from(leadStages)
    .where(and(eq(leadStages.isActive, true), eq(leadStages.category, 'open')))
    .orderBy(asc(leadStages.sortOrder), asc(leadStages.id))
    .limit(1);

  if (!firstStage) {
    return { status: 500, body: { error: 'No active opening stage is configured.' } };
  }

  const now = new Date();
  const createdLead = await db.transaction(async (tx) => {
    const [lead] = await tx
      .insert(leads)
      .values({
        clientMutationId: data.clientMutationId ?? null,
        agentId: ownerAgentId,
        doId: ownerDoId,
        createdById: user.id,
        name: data.name,
        mobile: data.mobile,
        mobileNormalized,
        area: data.area,
        occupation: data.occupation,
        sourceId: data.sourceId,
        productId: data.productId,
        expectedAnnualPremium: String(data.expectedAnnualPremium),
        actualAnnualPremium: null,
        stageId: firstStage.id,
        notes: data.notes,
        nextFollowUpDate: data.nextFollowUpDate ?? null,
        policyIssuedAt: null,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(leadStageHistory).values({
      leadId: lead.id,
      fromStageId: null,
      toStageId: firstStage.id,
      changedById: user.id,
      note: 'Lead created',
      changedAt: now,
    });

    await tx.insert(leadActivities).values({
      leadId: lead.id,
      userId: user.id,
      activityType: 'created',
      summary: `Lead added for ${data.name} (${data.area}) in ${firstStage.name}.`,
      followUpDate: data.nextFollowUpDate ?? null,
      createdAt: now,
    });

    return lead;
  });

  return { status: 201, body: { leadId: createdLead.id, deduplicated: false } };
}

apiRouter.post('/leads', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const result = await createLeadInternal(req.authUser!, req.body);
    res.status(result.status).json(result.body);
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      res.status(409).json({
        error: 'A lead with this mobile number already exists in your DO team.',
        code: 'DUPLICATE_MOBILE',
      });
      return;
    }
    handleServerError(res, err, 'Failed to create lead.');
  }
});

// Batch offline sync endpoint (TC25: idempotent, reports duplicates clearly)
apiRouter.post('/leads/sync', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const parsed = z.object({ items: z.array(z.unknown()).max(50) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid sync payload.' });
      return;
    }
    const results: Array<{ clientMutationId: string; status: 'synced' | 'duplicate' | 'error'; message: string; leadId?: number }> = [];
    for (const rawItem of parsed.data.items) {
      const mutId =
        rawItem && typeof rawItem === 'object' && 'clientMutationId' in rawItem
          ? String((rawItem as { clientMutationId?: unknown }).clientMutationId ?? '')
          : '';
      const outcome = await createLeadInternal(req.authUser!, rawItem);
      if (outcome.status === 201 || outcome.status === 200) {
        results.push({
          clientMutationId: mutId,
          status: 'synced',
          message: outcome.body.deduplicated ? 'Already synced earlier.' : 'Synced successfully.',
          leadId: outcome.body.leadId,
        });
      } else if (outcome.status === 409) {
        results.push({
          clientMutationId: mutId,
          status: 'duplicate',
          message: outcome.body.error ?? 'Duplicate mobile number in your DO team.',
        });
      } else {
        results.push({
          clientMutationId: mutId,
          status: 'error',
          message: outcome.body.error ?? 'Failed to sync lead.',
        });
      }
    }
    res.json({ results });
  } catch (err) {
    handleServerError(res, err, 'Offline sync failed.');
  }
});

// Single lead read with strict access denial (TC07, TC08)
async function assertLeadAccess(
  user: ServerAuthUser,
  leadId: number,
): Promise<{ error: string; status: 403 | 404 } | { lead: typeof leads.$inferSelect }> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!lead) return { error: 'Lead not found.', status: 404 };
  if (user.role === 'agent' && lead.agentId !== user.id) {
    return { error: 'Access denied to this lead.', status: 403 };
  }
  if (user.role === 'do' && lead.doId !== user.id) {
    return { error: 'Access denied to this lead.', status: 403 };
  }
  return { lead };
}

apiRouter.get('/leads/:id', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid lead ID.' });
      return;
    }

    const access = await assertLeadAccess(req.authUser!, id);
    if ('error' in access) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const [item] = await fetchScopedLeads(req.authUser!, {
      search: '',
      monthIst: '',
      issuedMonthIst: '',
      dateFrom: '',
      dateTo: '',
      doId: null,
      agentId: null,
      stageId: null,
      category: '',
      productId: null,
      sourceId: null,
      area: '',
      staleOnly: false,
      followUpDue: false,
    });
    // Query exact single lead cleanly
    const [leadRow] = await db
      .select({
        lead: leads,
        stageName: leadStages.name,
        stageCategory: leadStages.category,
        stageColor: leadStages.colorHex,
        sourceName: leadSources.name,
        productName: products.name,
      })
      .from(leads)
      .innerJoin(leadStages, eq(leads.stageId, leadStages.id))
      .innerJoin(leadSources, eq(leads.sourceId, leadSources.id))
      .innerJoin(products, eq(leads.productId, products.id))
      .where(eq(leads.id, id))
      .limit(1);

    const userRows = await db.select({ id: users.id, name: users.name, role: users.role }).from(users);
    const userMap = new Map(userRows.map((u) => [u.id, u]));
    const allStages = await db.select().from(leadStages);
    const stageMap = new Map(allStages.map((s) => [s.id, s]));

    const historyRows = await db
      .select()
      .from(leadStageHistory)
      .where(eq(leadStageHistory.leadId, id))
      .orderBy(desc(leadStageHistory.changedAt), desc(leadStageHistory.id));

    const activityRows = await db
      .select()
      .from(leadActivities)
      .where(eq(leadActivities.leadId, id))
      .orderBy(desc(leadActivities.createdAt), desc(leadActivities.id));

    // Meetings visibility filtered to permitted viewer (TC17)
    const meetingConditions: SQL[] = [eq(meetings.leadId, id)];
    if (req.authUser!.role === 'agent') {
      meetingConditions.push(eq(meetings.requestedById, req.authUser!.id));
    } else if (req.authUser!.role === 'do') {
      const cond = or(
        eq(meetings.requestedToId, req.authUser!.id),
        eq(meetings.requestedById, req.authUser!.id),
      );
      if (cond) meetingConditions.push(cond);
    }

    const meetingRows = await db
      .select()
      .from(meetings)
      .where(and(...meetingConditions))
      .orderBy(desc(meetings.scheduledAt), desc(meetings.id));

    const nowMs = Date.now();
    const l = leadRow.lead;
    const leadDetail: LeadItem = {
      id: l.id,
      clientMutationId: l.clientMutationId,
      agentId: l.agentId,
      agentName: userMap.get(l.agentId)?.name ?? 'Unknown',
      doId: l.doId,
      doName: userMap.get(l.doId)?.name ?? 'Unknown',
      name: l.name,
      mobile: l.mobile,
      area: l.area,
      occupation: l.occupation,
      sourceId: l.sourceId,
      sourceName: leadRow.sourceName,
      productId: l.productId,
      productName: leadRow.productName,
      expectedAnnualPremium: Number(l.expectedAnnualPremium ?? 0),
      actualAnnualPremium: l.actualAnnualPremium !== null ? Number(l.actualAnnualPremium) : null,
      stageId: l.stageId,
      stageName: leadRow.stageName,
      stageCategory: leadRow.stageCategory as StageCategory,
      stageColor: leadRow.stageColor,
      notes: l.notes,
      nextFollowUpDate: l.nextFollowUpDate,
      policyIssuedAt: l.policyIssuedAt ? l.policyIssuedAt.toISOString() : null,
      lastActivityAt: l.lastActivityAt.toISOString(),
      createdAt: l.createdAt.toISOString(),
      updatedAt: l.updatedAt.toISOString(),
      isStale: isLeadStale(l.lastActivityAt, leadRow.stageCategory, nowMs),
      daysSinceActivity: Math.max(0, Math.floor((nowMs - l.lastActivityAt.getTime()) / (24 * 60 * 60 * 1000))),
    };

    void item; // avoid unused warning
    res.json({
      lead: leadDetail,
      stageHistory: historyRows.map((h) => {
        const u = userMap.get(h.changedById);
        return {
          id: h.id,
          leadId: h.leadId,
          fromStageId: h.fromStageId,
          fromStageName: h.fromStageId ? stageMap.get(h.fromStageId)?.name ?? 'Removed' : null,
          toStageId: h.toStageId,
          toStageName: stageMap.get(h.toStageId)?.name ?? 'Removed',
          changedById: h.changedById,
          changedByName: u?.name ?? 'Unknown',
          changedByRole: (u?.role ?? 'agent') as UserRole,
          note: h.note,
          changedAt: h.changedAt.toISOString(),
        };
      }),
      activities: activityRows.map((a) => {
        const u = userMap.get(a.userId);
        return {
          id: a.id,
          leadId: a.leadId,
          userId: a.userId,
          userName: u?.name ?? 'Unknown',
          userRole: (u?.role ?? 'agent') as UserRole,
          activityType: a.activityType,
          summary: a.summary,
          followUpDate: a.followUpDate,
          visitedAt: a.visitedAt ? a.visitedAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
        };
      }),
      meetings: meetingRows.map((m) => {
        const reqBy = userMap.get(m.requestedById);
        const reqTo = userMap.get(m.requestedToId);
        const respBy = m.respondedById ? userMap.get(m.respondedById) : undefined;
        return {
          id: m.id,
          leadId: m.leadId,
          leadName: l.name,
          leadArea: l.area,
          requestedById: m.requestedById,
          requestedByName: reqBy?.name ?? 'Unknown',
          requestedToId: m.requestedToId,
          requestedToName: reqTo?.name ?? 'Unknown',
          requestedToRole: (reqTo?.role ?? 'do') as UserRole,
          scheduledAt: m.scheduledAt.toISOString(),
          status: m.status,
          requestNote: m.requestNote,
          responseReason: m.responseReason,
          outcome: m.outcome,
          completedAt: m.completedAt ? m.completedAt.toISOString() : null,
          respondedByName: respBy?.name ?? null,
          createdAt: m.createdAt.toISOString(),
          updatedAt: m.updatedAt.toISOString(),
        };
      }),
    });
  } catch (err) {
    handleServerError(res, err, 'Failed to fetch lead details.');
  }
});

const updateLeadSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  mobile: z.string().trim().max(24).optional(),
  area: z.string().trim().min(2).max(120).optional(),
  occupation: z.string().trim().max(120).optional(),
  sourceId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
  expectedAnnualPremium: z.number().finite().min(0).optional(),
  notes: z.string().trim().max(2000).optional(),
  nextFollowUpDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

apiRouter.patch('/leads/:id', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid lead ID.' });
      return;
    }
    const access = await assertLeadAccess(req.authUser!, id);
    if ('error' in access) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const parsed = updateLeadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid lead update.' });
      return;
    }

    const existing = access.lead;
    const now = new Date();
    const patch: Record<string, unknown> = { updatedAt: now, lastActivityAt: now };

    if (parsed.data.name !== undefined) patch['name'] = parsed.data.name;
    if (parsed.data.area !== undefined) patch['area'] = parsed.data.area;
    if (parsed.data.occupation !== undefined) patch['occupation'] = parsed.data.occupation;
    if (parsed.data.sourceId !== undefined) patch['sourceId'] = parsed.data.sourceId;
    if (parsed.data.productId !== undefined) patch['productId'] = parsed.data.productId;
    if (parsed.data.expectedAnnualPremium !== undefined) {
      patch['expectedAnnualPremium'] = String(parsed.data.expectedAnnualPremium);
    }
    if (parsed.data.notes !== undefined) patch['notes'] = parsed.data.notes;
    if (parsed.data.nextFollowUpDate !== undefined) patch['nextFollowUpDate'] = parsed.data.nextFollowUpDate;

    if (parsed.data.mobile !== undefined) {
      if (!isValidIndianMobile(parsed.data.mobile)) {
        res.status(400).json({ error: 'Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.' });
        return;
      }
      const norm = normalizeIndianMobile(parsed.data.mobile);
      if (norm !== existing.mobileNormalized) {
        const [dup] = await db
          .select({ id: leads.id })
          .from(leads)
          .where(and(eq(leads.doId, existing.doId), eq(leads.mobileNormalized, norm)))
          .limit(1);
        if (dup) {
          res.status(409).json({ error: 'Another lead with this mobile number already exists in your DO team.' });
          return;
        }
      }
      patch['mobile'] = parsed.data.mobile;
      patch['mobileNormalized'] = norm;
    }

    await db.transaction(async (tx) => {
      await tx.update(leads).set(patch).where(eq(leads.id, id));
      if (parsed.data.nextFollowUpDate !== undefined && parsed.data.nextFollowUpDate !== existing.nextFollowUpDate) {
        await tx.insert(leadActivities).values({
          leadId: id,
          userId: req.authUser!.id,
          activityType: 'follow_up',
          summary: parsed.data.nextFollowUpDate
            ? `Next follow-up scheduled for ${parsed.data.nextFollowUpDate}.`
            : 'Follow-up date cleared.',
          followUpDate: parsed.data.nextFollowUpDate,
          createdAt: now,
        });
      }
    });

    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to update lead.');
  }
});

// Change stage (TC14, TC20)
apiRouter.post('/leads/:id/stage', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid lead ID.' });
      return;
    }
    const access = await assertLeadAccess(req.authUser!, id);
    if ('error' in access) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const parsed = z
      .object({
        toStageId: z.number().int().positive(),
        note: z.string().trim().max(500).optional().default(''),
        actualAnnualPremium: z.number().finite().positive().nullable().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid stage change.' });
      return;
    }

    const existing = access.lead;
    const [fromStage] = await db.select().from(leadStages).where(eq(leadStages.id, existing.stageId)).limit(1);
    const [toStage] = await db.select().from(leadStages).where(eq(leadStages.id, parsed.data.toStageId)).limit(1);

    if (!toStage || !toStage.isActive) {
      res.status(400).json({ error: 'Selected stage is unavailable.' });
      return;
    }

    if (toStage.id === existing.stageId) {
      res.status(400).json({ error: 'Lead is already in this stage.' });
      return;
    }

    // Rule: Actual annual premium is required when policy is issued
    let newActualPremium: string | null = existing.actualAnnualPremium;
    let newPolicyIssuedAt: Date | null = existing.policyIssuedAt;
    const now = new Date();

    if (toStage.category === 'won') {
      const amt = parsed.data.actualAnnualPremium ?? (existing.actualAnnualPremium ? Number(existing.actualAnnualPremium) : null);
      if (!amt || amt <= 0) {
        res.status(400).json({ error: 'Actual annual premium (> ₹0) is required when issuing a policy.' });
        return;
      }
      newActualPremium = String(amt);
      newPolicyIssuedAt = fromStage?.category === 'won' && existing.policyIssuedAt ? existing.policyIssuedAt : now;
    } else if (fromStage?.category === 'won') {
      // TC20: Moving an issued policy back clears issued date & actual premium so target counts decrease
      newActualPremium = null;
      newPolicyIssuedAt = null;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(leads)
        .set({
          stageId: toStage.id,
          actualAnnualPremium: newActualPremium,
          policyIssuedAt: newPolicyIssuedAt,
          lastActivityAt: now,
          updatedAt: now,
        })
        .where(eq(leads.id, id));

      await tx.insert(leadStageHistory).values({
        leadId: id,
        fromStageId: existing.stageId,
        toStageId: toStage.id,
        changedById: req.authUser!.id,
        note: parsed.data.note || (toStage.category === 'won' ? `Policy issued with actual premium ₹${newActualPremium}` : ''),
        changedAt: now,
      });

      await tx.insert(leadActivities).values({
        leadId: id,
        userId: req.authUser!.id,
        activityType: 'stage_change',
        summary: `Stage changed from ${fromStage?.name ?? 'Unknown'} to ${toStage.name}${parsed.data.note ? ` — ${parsed.data.note}` : ''}`,
        createdAt: now,
      });
    });

    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to change lead stage.');
  }
});

// Log visit / note / follow-up
apiRouter.post('/leads/:id/activities', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid lead ID.' });
      return;
    }
    const access = await assertLeadAccess(req.authUser!, id);
    if ('error' in access) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const parsed = z
      .object({
        activityType: z.enum(['note', 'visit', 'follow_up']),
        summary: z.string().trim().min(2, 'Enter a brief summary or note.').max(1500),
        followUpDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        visitedAt: z.string().datetime().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid activity data.' });
      return;
    }

    const now = new Date();
    const visitDate = parsed.data.activityType === 'visit'
      ? (parsed.data.visitedAt ? new Date(parsed.data.visitedAt) : now)
      : null;

    await db.transaction(async (tx) => {
      await tx.insert(leadActivities).values({
        leadId: id,
        userId: req.authUser!.id,
        activityType: parsed.data.activityType,
        summary: parsed.data.summary,
        followUpDate: parsed.data.followUpDate ?? null,
        visitedAt: visitDate,
        createdAt: now,
      });

      const leadPatch: Record<string, unknown> = {
        lastActivityAt: now,
        updatedAt: now,
      };
      if (parsed.data.followUpDate !== undefined) {
        leadPatch['nextFollowUpDate'] = parsed.data.followUpDate;
      }
      await tx.update(leads).set(leadPatch).where(eq(leads.id, id));
    });

    res.status(201).json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to log activity.');
  }
});

// Reassign lead (DO or Master Admin — TC05 preserves full stage history!)
apiRouter.post('/leads/:id/reassign', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid lead ID.' });
      return;
    }
    const access = await assertLeadAccess(req.authUser!, id);
    if ('error' in access) {
      res.status(access.status).json({ error: access.error });
      return;
    }
    const parsed = z
      .object({
        newAgentId: z.number().int().positive(),
        reason: z.string().trim().max(300).optional().default(''),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select a valid agent.' });
      return;
    }

    const me = req.authUser!;
    const [newAgent] = await db.select().from(users).where(eq(users.id, parsed.data.newAgentId)).limit(1);
    if (!newAgent || !newAgent.isActive) {
      res.status(400).json({ error: 'Target agent must be active.' });
      return;
    }
    if (me.role === 'do' && newAgent.doId !== me.id) {
      res.status(403).json({ error: 'You can only reassign leads to agents in your own team.' });
      return;
    }

    const existing = access.lead;
    const newDoId = newAgent.role === 'agent' ? newAgent.doId ?? me.id : newAgent.id;

    // If moving to a different DO team, guard unique mobile constraint
    if (newDoId !== existing.doId) {
      const [dup] = await db
        .select({ id: leads.id })
        .from(leads)
        .where(and(eq(leads.doId, newDoId), eq(leads.mobileNormalized, existing.mobileNormalized)))
        .limit(1);
      if (dup) {
        res.status(409).json({ error: 'A lead with this mobile number already exists in the destination DO team.' });
        return;
      }
    }

    const [oldAgent] = await db.select({ name: users.name }).from(users).where(eq(users.id, existing.agentId)).limit(1);
    const now = new Date();

    await db.transaction(async (tx) => {
      await tx
        .update(leads)
        .set({ agentId: newAgent.id, doId: newDoId, updatedAt: now })
        .where(eq(leads.id, id));

      await tx.insert(leadActivities).values({
        leadId: id,
        userId: me.id,
        activityType: 'reassigned',
        summary: `Lead reassigned from ${oldAgent?.name ?? 'previous agent'} to ${newAgent.name}${parsed.data.reason ? ` — ${parsed.data.reason}` : ''}. History preserved.`,
        createdAt: now,
      });
    });

    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to reassign lead.');
  }
});

// Bulk reassign all leads from one agent to another (e.g., when an agent leaves — TC05)
apiRouter.post('/users/:id/reassign-leads', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const fromAgentId = parseIntParam(req.params['id']);
    const parsed = z.object({ toAgentId: z.number().int().positive() }).safeParse(req.body);
    if (!fromAgentId || !parsed.success || fromAgentId === parsed.data.toAgentId) {
      res.status(400).json({ error: 'Select a different target agent.' });
      return;
    }

    const me = req.authUser!;
    const [fromAgent] = await db.select().from(users).where(eq(users.id, fromAgentId)).limit(1);
    const [toAgent] = await db.select().from(users).where(eq(users.id, parsed.data.toAgentId)).limit(1);

    if (!fromAgent || !toAgent || !toAgent.isActive) {
      res.status(400).json({ error: 'Source or target agent is invalid.' });
      return;
    }
    if (me.role === 'do' && (fromAgent.doId !== me.id || toAgent.doId !== me.id)) {
      res.status(403).json({ error: 'You can only reassign leads between agents in your own team.' });
      return;
    }

    const newDoId = toAgent.role === 'agent' ? toAgent.doId ?? me.id : toAgent.id;
    const now = new Date();

    const movedCount = await db.transaction(async (tx) => {
      const movedLeads = await tx
        .update(leads)
        .set({ agentId: toAgent.id, doId: newDoId, updatedAt: now })
        .where(eq(leads.agentId, fromAgentId))
        .returning({ id: leads.id });

      for (const ml of movedLeads) {
        await tx.insert(leadActivities).values({
          leadId: ml.id,
          userId: me.id,
          activityType: 'reassigned',
          summary: `Bulk reassigned from ${fromAgent.name} to ${toAgent.name}. History preserved.`,
          createdAt: now,
        });
      }
      return movedLeads.length;
    });

    res.json({ ok: true, movedCount });
  } catch (err) {
    handleServerError(res, err, 'Failed to reassign leads.');
  }
});

// =============================================================================
// MEETINGS WORKFLOW (TC17, TC18)
// =============================================================================

apiRouter.get('/meetings', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const me = req.authUser!;
    const conditions: SQL[] = [];

    if (me.role === 'agent') {
      conditions.push(eq(meetings.requestedById, me.id));
    } else if (me.role === 'do') {
      const cond = or(eq(meetings.requestedToId, me.id), eq(meetings.requestedById, me.id));
      if (cond) conditions.push(cond);
    }

    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'].trim() : '';
    if (['pending', 'accepted', 'rescheduled', 'declined', 'completed'].includes(statusFilter)) {
      conditions.push(eq(meetings.status, statusFilter));
    }

    const rows = await db
      .select({
        meeting: meetings,
        leadName: leads.name,
        leadArea: leads.area,
      })
      .from(meetings)
      .innerJoin(leads, eq(meetings.leadId, leads.id))
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(meetings.scheduledAt), desc(meetings.id));

    const userRows = await db.select({ id: users.id, name: users.name, role: users.role }).from(users);
    const userMap = new Map(userRows.map((u) => [u.id, u]));

    res.json({
      meetings: rows.map(({ meeting: m, leadName, leadArea }) => {
        const reqBy = userMap.get(m.requestedById);
        const reqTo = userMap.get(m.requestedToId);
        const respBy = m.respondedById ? userMap.get(m.respondedById) : undefined;
        return {
          id: m.id,
          leadId: m.leadId,
          leadName,
          leadArea,
          requestedById: m.requestedById,
          requestedByName: reqBy?.name ?? 'Unknown',
          requestedToId: m.requestedToId,
          requestedToName: reqTo?.name ?? 'Unknown',
          requestedToRole: (reqTo?.role ?? 'do') as UserRole,
          scheduledAt: m.scheduledAt.toISOString(),
          status: m.status,
          requestNote: m.requestNote,
          responseReason: m.responseReason,
          outcome: m.outcome,
          completedAt: m.completedAt ? m.completedAt.toISOString() : null,
          respondedByName: respBy?.name ?? null,
          createdAt: m.createdAt.toISOString(),
          updatedAt: m.updatedAt.toISOString(),
        };
      }),
    });
  } catch (err) {
    handleServerError(res, err, 'Failed to fetch meetings.');
  }
});

apiRouter.post('/meetings', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const parsed = z
      .object({
        leadId: z.number().int().positive(),
        requestedToId: z.number().int().positive(),
        scheduledAt: z.string().min(1, 'Select a meeting date & time.'),
        requestNote: z.string().trim().max(1000).optional().default(''),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid meeting request.' });
      return;
    }

    const me = req.authUser!;
    const access = await assertLeadAccess(me, parsed.data.leadId);
    if ('error' in access) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const [recipient] = await db
      .select()
      .from(users)
      .where(eq(users.id, parsed.data.requestedToId))
      .limit(1);

    if (!recipient || !recipient.isActive) {
      res.status(400).json({ error: 'Selected recipient is unavailable.' });
      return;
    }

    // TC17: Agent can only request a meeting from their own DO or Master Admin
    if (me.role === 'agent' && recipient.role !== 'master_admin' && recipient.id !== me.doId) {
      res.status(403).json({ error: 'You can only request a meeting from your assigned DO or the Master Admin.' });
      return;
    }

    const schedDate = new Date(parsed.data.scheduledAt);
    if (Number.isNaN(schedDate.getTime())) {
      res.status(400).json({ error: 'Invalid date/time format.' });
      return;
    }

    const now = new Date();
    const [created] = await db.transaction(async (tx) => {
      const [m] = await tx
        .insert(meetings)
        .values({
          leadId: parsed.data.leadId,
          requestedById: me.id,
          requestedToId: recipient.id,
          scheduledAt: schedDate,
          status: 'pending',
          requestNote: parsed.data.requestNote,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await tx.insert(leadActivities).values({
        leadId: parsed.data.leadId,
        userId: me.id,
        activityType: 'meeting',
        summary: `Meeting requested with ${recipient.name}.`,
        createdAt: now,
      });

      await tx.update(leads).set({ lastActivityAt: now, updatedAt: now }).where(eq(leads.id, parsed.data.leadId));
      return [m];
    });

    res.status(201).json({ meeting: created });
  } catch (err) {
    handleServerError(res, err, 'Failed to request meeting.');
  }
});

apiRouter.patch('/meetings/:id', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const id = parseIntParam(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Invalid meeting ID.' });
      return;
    }

    const [existing] = await db.select().from(meetings).where(eq(meetings.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Meeting not found.' });
      return;
    }

    const me = req.authUser!;
    if (me.role !== 'master_admin' && existing.requestedToId !== me.id) {
      res.status(403).json({ error: 'Only the chosen DO or Master Admin can respond to this meeting.' });
      return;
    }

    const parsed = z
      .object({
        action: z.enum(['accept', 'reschedule', 'decline', 'complete']),
        scheduledAt: z.string().optional(),
        reason: z.string().trim().max(500).optional().default(''),
        outcome: z.string().trim().max(1000).optional().default(''),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid meeting action.' });
      return;
    }

    const now = new Date();
    const patch: Record<string, unknown> = {
      respondedById: me.id,
      updatedAt: now,
    };

    let activitySummary = '';
    if (parsed.data.action === 'accept') {
      patch['status'] = 'accepted';
      patch['responseReason'] = parsed.data.reason || 'Confirmed';
      activitySummary = `DO meeting accepted by ${me.name}.`;
    } else if (parsed.data.action === 'reschedule') {
      if (!parsed.data.scheduledAt) {
        res.status(400).json({ error: 'Select a new date and time to reschedule.' });
        return;
      }
      const dt = new Date(parsed.data.scheduledAt);
      if (Number.isNaN(dt.getTime())) {
        res.status(400).json({ error: 'Invalid rescheduled date/time.' });
        return;
      }
      patch['status'] = 'rescheduled';
      patch['scheduledAt'] = dt;
      patch['responseReason'] = parsed.data.reason || 'Rescheduled';
      activitySummary = `DO meeting rescheduled by ${me.name}${parsed.data.reason ? ` — ${parsed.data.reason}` : ''}.`;
    } else if (parsed.data.action === 'decline') {
      if (!parsed.data.reason) {
        res.status(400).json({ error: 'Please provide a reason when declining a meeting.' });
        return;
      }
      patch['status'] = 'declined';
      patch['responseReason'] = parsed.data.reason;
      activitySummary = `DO meeting declined by ${me.name} — ${parsed.data.reason}.`;
    } else if (parsed.data.action === 'complete') {
      if (!parsed.data.outcome) {
        res.status(400).json({ error: 'Record the meeting outcome before completing.' });
        return;
      }
      patch['status'] = 'completed';
      patch['outcome'] = parsed.data.outcome;
      patch['completedAt'] = now;
      activitySummary = `DO meeting completed by ${me.name}. Outcome: ${parsed.data.outcome}`;
    }

    await db.transaction(async (tx) => {
      await tx.update(meetings).set(patch).where(eq(meetings.id, id));
      await tx.insert(leadActivities).values({
        leadId: existing.leadId,
        userId: me.id,
        activityType: 'meeting',
        summary: activitySummary,
        createdAt: now,
      });
      await tx.update(leads).set({ lastActivityAt: now, updatedAt: now }).where(eq(leads.id, existing.leadId));
    });

    res.json({ ok: true });
  } catch (err) {
    handleServerError(res, err, 'Failed to update meeting.');
  }
});

// =============================================================================
// MONTHLY IST TARGETS & PERFORMANCE CALCULATION (TC19, TC20, TC22, TC23)
// =============================================================================

async function computeAgentTargetRows(user: ServerAuthUser, monthIst: string, filterDoId?: number | null): Promise<AgentTargetRow[]> {
  const { start, end } = getISTMonthBounds(monthIst);

  const allUsers = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      doId: users.doId,
      isActive: users.isActive,
    })
    .from(users)
    .orderBy(asc(users.name));

  const nameById = new Map(allUsers.map((u) => [u.id, u.name]));

  let agentRows = allUsers.filter((u) => u.role === 'agent');
  if (user.role === 'agent') {
    agentRows = agentRows.filter((a) => a.id === user.id);
  } else if (user.role === 'do') {
    agentRows = agentRows.filter((a) => a.doId === user.id);
  } else if (filterDoId) {
    agentRows = agentRows.filter((a) => a.doId === filterDoId);
  }

  if (agentRows.length === 0) return [];
  const agentIds = agentRows.map((a) => a.id);

  // Target rows for this IST month
  const targetRows = await db
    .select()
    .from(monthlyTargets)
    .where(and(eq(monthlyTargets.monthIst, monthIst), inArray(monthlyTargets.agentId, agentIds)));
  const targetMap = new Map(targetRows.map((t) => [t.agentId, t]));

  // Leads added in this IST month
  const leadsAddedRows = await db
    .select({ agentId: leads.agentId, count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(inArray(leads.agentId, agentIds), gte(leads.createdAt, start), lt(leads.createdAt, end)))
    .groupBy(leads.agentId);
  const addedMap = new Map(leadsAddedRows.map((r) => [r.agentId, r.count]));

  // Policies issued & actual premium in this IST month (won stage only!)
  const issuedRows = await db
    .select({
      agentId: leads.agentId,
      count: sql<number>`count(*)::int`,
      premium: sql<string>`coalesce(sum(${leads.actualAnnualPremium}), 0)::text`,
    })
    .from(leads)
    .innerJoin(leadStages, eq(leads.stageId, leadStages.id))
    .where(
      and(
        inArray(leads.agentId, agentIds),
        eq(leadStages.category, 'won'),
        gte(leads.policyIssuedAt, start),
        lt(leads.policyIssuedAt, end),
      ),
    )
    .groupBy(leads.agentId);
  const issuedMap = new Map(issuedRows.map((r) => [r.agentId, { count: r.count, premium: Number(r.premium) }]));

  // Visits logged in this IST month
  const visitRows = await db
    .select({ userId: leadActivities.userId, count: sql<number>`count(*)::int` })
    .from(leadActivities)
    .where(
      and(
        inArray(leadActivities.userId, agentIds),
        eq(leadActivities.activityType, 'visit'),
        gte(leadActivities.visitedAt, start),
        lt(leadActivities.visitedAt, end),
      ),
    )
    .groupBy(leadActivities.userId);
  const visitMap = new Map(visitRows.map((r) => [r.userId, r.count]));

  // Completed DO meetings in this IST month
  const completedMeetingsRows = await db
    .select({ requestedById: meetings.requestedById, count: sql<number>`count(*)::int` })
    .from(meetings)
    .where(
      and(
        inArray(meetings.requestedById, agentIds),
        eq(meetings.status, 'completed'),
        gte(meetings.completedAt, start),
        lt(meetings.completedAt, end),
      ),
    )
    .groupBy(meetings.requestedById);
  const meetingMap = new Map(completedMeetingsRows.map((r) => [r.requestedById, r.count]));

  return agentRows.map((agent) => {
    const t = targetMap.get(agent.id);
    const leadsTarget = t?.leadsTarget ?? 0;
    const meetingsTarget = t?.meetingsTarget ?? 0;
    const policiesTarget = t?.policiesTarget ?? 0;
    const premiumTarget = Number(t?.premiumTarget ?? 0);

    const leadsActual = addedMap.get(agent.id) ?? 0;
    const meetingsActual = (visitMap.get(agent.id) ?? 0) + (meetingMap.get(agent.id) ?? 0);
    const policiesActual = issuedMap.get(agent.id)?.count ?? 0;
    const premiumActual = issuedMap.get(agent.id)?.premium ?? 0;

    const lPct = safePercent(leadsActual, leadsTarget);
    const mPct = safePercent(meetingsActual, meetingsTarget);
    const pPct = safePercent(policiesActual, policiesTarget);
    const prPct = safePercent(premiumActual, premiumTarget);

    const configuredMetrics = [
      leadsTarget > 0 ? lPct : null,
      meetingsTarget > 0 ? mPct : null,
      policiesTarget > 0 ? pPct : null,
      premiumTarget > 0 ? prPct : null,
    ].filter((v): v is number => v !== null);

    const overallPercent = configuredMetrics.length
      ? Math.round(configuredMetrics.reduce((s, v) => s + v, 0) / configuredMetrics.length)
      : 0;

    return {
      agentId: agent.id,
      agentName: agent.name,
      agentEmail: agent.email,
      agentActive: agent.isActive,
      doId: agent.doId ?? agent.id,
      doName: agent.doId ? nameById.get(agent.doId) ?? 'Direct' : 'Direct',
      monthIst,
      leads: { target: leadsTarget, actual: leadsActual, percent: lPct },
      meetings: { target: meetingsTarget, actual: meetingsActual, percent: mPct },
      policies: { target: policiesTarget, actual: policiesActual, percent: pPct },
      premium: { target: premiumTarget, actual: premiumActual, percent: prPct },
      overallPercent,
    };
  });
}

apiRouter.get('/targets', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const monthIst =
      typeof req.query['monthIst'] === 'string' && /^\d{4}-\d{2}$/.test(req.query['monthIst'])
        ? req.query['monthIst']
        : getISTMonthKey();
    const doId = parseIntParam(req.query['doId']);
    const rows = await computeAgentTargetRows(req.authUser!, monthIst, doId);
    res.json({ monthIst, targets: rows });
  } catch (err) {
    handleServerError(res, err, 'Failed to load targets.');
  }
});

apiRouter.put('/targets', requireAuth, requireRoles('master_admin', 'do'), async (req: AuthedRequest, res) => {
  try {
    const parsed = z
      .object({
        agentId: z.number().int().positive(),
        monthIst: z.string().regex(/^\d{4}-\d{2}$/),
        leadsTarget: z.number().int().min(0).max(10000),
        meetingsTarget: z.number().int().min(0).max(10000),
        policiesTarget: z.number().int().min(0).max(10000),
        premiumTarget: z.number().finite().min(0).max(100000000),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid target values.' });
      return;
    }

    const me = req.authUser!;
    const [agent] = await db.select().from(users).where(eq(users.id, parsed.data.agentId)).limit(1);
    if (!agent || agent.role !== 'agent') {
      res.status(404).json({ error: 'Agent not found.' });
      return;
    }
    if (me.role === 'do' && agent.doId !== me.id) {
      res.status(403).json({ error: 'You can only set targets for your own agents.' });
      return;
    }

    const ownerDoId = agent.doId ?? me.id;
    const [saved] = await db
      .insert(monthlyTargets)
      .values({
        agentId: agent.id,
        doId: ownerDoId,
        monthIst: parsed.data.monthIst,
        leadsTarget: parsed.data.leadsTarget,
        meetingsTarget: parsed.data.meetingsTarget,
        policiesTarget: parsed.data.policiesTarget,
        premiumTarget: String(parsed.data.premiumTarget),
        setById: me.id,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [monthlyTargets.agentId, monthlyTargets.monthIst],
        set: {
          doId: ownerDoId,
          leadsTarget: parsed.data.leadsTarget,
          meetingsTarget: parsed.data.meetingsTarget,
          policiesTarget: parsed.data.policiesTarget,
          premiumTarget: String(parsed.data.premiumTarget),
          setById: me.id,
          updatedAt: new Date(),
        },
      })
      .returning();

    res.json({ target: saved });
  } catch (err) {
    handleServerError(res, err, 'Failed to save target.');
  }
});

// =============================================================================
// DASHBOARD & ANALYTICS SUMMARY (Matches drill-down filters & CSV — TC21-TC23)
// =============================================================================

apiRouter.get('/dashboard', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const me = req.authUser!;
    const monthIst =
      typeof req.query['monthIst'] === 'string' && /^\d{4}-\d{2}$/.test(req.query['monthIst'])
        ? req.query['monthIst']
        : getISTMonthKey();
    const doId = parseIntParam(req.query['doId']);
    const agentId = parseIntParam(req.query['agentId']);
    const productId = parseIntParam(req.query['productId']);
    const sourceId = parseIntParam(req.query['sourceId']);
    const area = typeof req.query['area'] === 'string' ? req.query['area'].trim() : '';

    const portfolioLeads = await fetchScopedLeads(me, {
      search: '',
      monthIst: '',
      issuedMonthIst: '',
      dateFrom: '',
      dateTo: '',
      doId,
      agentId,
      stageId: null,
      category: '',
      productId,
      sourceId,
      area,
      staleOnly: false,
      followUpDue: false,
    });

    const todayIst = getISTDateString();
    const openLeads = portfolioLeads.filter((l) => l.stageCategory === 'open');
    const wonLeads = portfolioLeads.filter((l) => l.stageCategory === 'won');
    const lostLeads = portfolioLeads.filter((l) => l.stageCategory === 'lost');
    const staleLeads = openLeads.filter((l) => l.isStale);
    const upcomingFollowUps = openLeads.filter((l) => l.nextFollowUpDate && l.nextFollowUpDate <= todayIst);

    const expectedPipeline = openLeads.reduce((s, l) => s + l.expectedAnnualPremium, 0);
    const actualPremiumTotal = wonLeads.reduce((s, l) => s + (l.actualAnnualPremium ?? 0), 0);

    // Stage distribution & funnel (all stages in configured order)
    const stageRows = await db.select().from(leadStages).orderBy(asc(leadStages.sortOrder));
    const stageDistribution = stageRows.map((s) => {
      const matching = portfolioLeads.filter((l) => l.stageId === s.id);
      return {
        stageId: s.id,
        name: s.name,
        category: s.category as StageCategory,
        colorHex: s.colorHex,
        count: matching.length,
        expectedValue: matching.reduce((sum, l) => sum + (s.category === 'won' ? (l.actualAnnualPremium ?? 0) : l.expectedAnnualPremium), 0),
        sortOrder: s.sortOrder,
      };
    });

    // Source breakdown
    const sourceCounts = new Map<number, { sourceId: number; name: string; count: number }>();
    for (const l of portfolioLeads) {
      const entry = sourceCounts.get(l.sourceId) ?? { sourceId: l.sourceId, name: l.sourceName, count: 0 };
      entry.count++;
      sourceCounts.set(l.sourceId, entry);
    }

    // Product breakdown
    const productCounts = new Map<number, { productId: number; name: string; count: number; issuedCount: number; actualPremium: number }>();
    for (const l of portfolioLeads) {
      const entry = productCounts.get(l.productId) ?? {
        productId: l.productId,
        name: l.productName,
        count: 0,
        issuedCount: 0,
        actualPremium: 0,
      };
      entry.count++;
      if (l.stageCategory === 'won') {
        entry.issuedCount++;
        entry.actualPremium += l.actualAnnualPremium ?? 0;
      }
      productCounts.set(l.productId, entry);
    }

    // Targets & Agent ranking (IST month)
    let targetRows = await computeAgentTargetRows(me, monthIst, doId);
    if (agentId) {
      targetRows = targetRows.filter((r) => r.agentId === agentId);
    }

    const totalLeadsTarget = targetRows.reduce((s, r) => s + r.leads.target, 0);
    const totalLeadsActual = targetRows.reduce((s, r) => s + r.leads.actual, 0);
    const totalMeetingsTarget = targetRows.reduce((s, r) => s + r.meetings.target, 0);
    const totalMeetingsActual = targetRows.reduce((s, r) => s + r.meetings.actual, 0);
    const totalPoliciesTarget = targetRows.reduce((s, r) => s + r.policies.target, 0);
    const totalPoliciesActual = targetRows.reduce((s, r) => s + r.policies.actual, 0);
    const totalPremiumTarget = targetRows.reduce((s, r) => s + r.premium.target, 0);
    const totalPremiumActual = targetRows.reduce((s, r) => s + r.premium.actual, 0);

    // Pending meetings count & visits this month (scoped to viewer)
    const { start: mStart, end: mEnd } = getISTMonthBounds(monthIst);
    const meetingConds: SQL[] = [eq(meetings.status, 'pending')];
    if (me.role === 'agent') meetingConds.push(eq(meetings.requestedById, me.id));
    else if (me.role === 'do') {
      const c = or(eq(meetings.requestedToId, me.id), eq(meetings.requestedById, me.id));
      if (c) meetingConds.push(c);
    }
    const [{ meetingsPending }] = await db
      .select({ meetingsPending: sql<number>`count(*)::int` })
      .from(meetings)
      .where(and(...meetingConds));

    const completedConds: SQL[] = [
      eq(meetings.status, 'completed'),
      gte(meetings.completedAt, mStart),
      lt(meetings.completedAt, mEnd),
    ];
    if (me.role === 'agent') completedConds.push(eq(meetings.requestedById, me.id));
    else if (me.role === 'do') {
      const c = or(eq(meetings.requestedToId, me.id), eq(meetings.requestedById, me.id));
      if (c) completedConds.push(c);
    }
    const [{ meetingsCompletedThisMonth }] = await db
      .select({ meetingsCompletedThisMonth: sql<number>`count(*)::int` })
      .from(meetings)
      .where(and(...completedConds));

    const scopedLeadIds = portfolioLeads.map((l) => l.id);
    let visitsThisMonth = 0;
    if (scopedLeadIds.length > 0) {
      const [{ vc }] = await db
        .select({ vc: sql<number>`count(*)::int` })
        .from(leadActivities)
        .where(
          and(
            inArray(leadActivities.leadId, scopedLeadIds),
            eq(leadActivities.activityType, 'visit'),
            gte(leadActivities.visitedAt, mStart),
            lt(leadActivities.visitedAt, mEnd),
          ),
        );
      visitsThisMonth = vc;
    }

    // 4-month IST trend line chart
    const trendMonths = [-3, -2, -1, 0].map((d) => shiftISTMonth(monthIst, d));
    const monthlyTrend = await Promise.all(
      trendMonths.map(async (mk) => {
        const bounds = getISTMonthBounds(mk);
        const label = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', month: 'short' }).format(
          new Date(`${mk}-15T12:00:00+05:30`),
        );
        const leadsAdded = portfolioLeads.filter((l) => {
          const t = new Date(l.createdAt);
          return t >= bounds.start && t < bounds.end;
        }).length;
        const issuedInMonth = portfolioLeads.filter((l) => {
          if (l.stageCategory !== 'won' || !l.policyIssuedAt) return false;
          const t = new Date(l.policyIssuedAt);
          return t >= bounds.start && t < bounds.end;
        });
        const actualPremium = issuedInMonth.reduce((s, l) => s + (l.actualAnnualPremium ?? 0), 0);

        let meetingsHeld = 0;
        if (scopedLeadIds.length > 0) {
          const [{ vCount }] = await db
            .select({ vCount: sql<number>`count(*)::int` })
            .from(leadActivities)
            .where(
              and(
                inArray(leadActivities.leadId, scopedLeadIds),
                eq(leadActivities.activityType, 'visit'),
                gte(leadActivities.visitedAt, bounds.start),
                lt(leadActivities.visitedAt, bounds.end),
              ),
            );
          const [{ mCount }] = await db
            .select({ mCount: sql<number>`count(*)::int` })
            .from(meetings)
            .where(
              and(
                inArray(meetings.leadId, scopedLeadIds),
                eq(meetings.status, 'completed'),
                gte(meetings.completedAt, bounds.start),
                lt(meetings.completedAt, bounds.end),
              ),
            );
          meetingsHeld = vCount + mCount;
        }
        return {
          monthIst: mk,
          label,
          leadsAdded,
          policiesIssued: issuedInMonth.length,
          actualPremium,
          meetingsHeld,
        };
      }),
    );

    // Recent activities
    let recentActivities: Array<{
      id: number;
      leadId: number;
      leadName: string;
      userName: string;
      activityType: string;
      summary: string;
      createdAt: string;
    }> = [];
    if (scopedLeadIds.length > 0) {
      const actRows = await db
        .select({
          id: leadActivities.id,
          leadId: leadActivities.leadId,
          leadName: leads.name,
          userName: users.name,
          activityType: leadActivities.activityType,
          summary: leadActivities.summary,
          createdAt: leadActivities.createdAt,
        })
        .from(leadActivities)
        .innerJoin(leads, eq(leadActivities.leadId, leads.id))
        .innerJoin(users, eq(leadActivities.userId, users.id))
        .where(inArray(leadActivities.leadId, scopedLeadIds))
        .orderBy(desc(leadActivities.createdAt), desc(leadActivities.id))
        .limit(10);

      recentActivities = actRows.map((a) => ({
        ...a,
        createdAt: a.createdAt.toISOString(),
      }));
    }

    const agentRanking = [...targetRows].sort(
      (a, b) => b.premium.actual - a.premium.actual || b.policies.actual - a.policies.actual || b.overallPercent - a.overallPercent,
    );

    res.json({
      monthIst,
      totalLeads: portfolioLeads.length,
      openLeads: openLeads.length,
      policiesIssued: wonLeads.length,
      lostLeads: lostLeads.length,
      staleLeads: staleLeads.length,
      upcomingFollowUps: upcomingFollowUps.length,
      expectedPipeline,
      actualPremiumTotal,
      meetingsPending,
      meetingsCompletedThisMonth,
      visitsThisMonth,
      targets: {
        leads: { target: totalLeadsTarget, actual: totalLeadsActual, percent: safePercent(totalLeadsActual, totalLeadsTarget) },
        meetings: { target: totalMeetingsTarget, actual: totalMeetingsActual, percent: safePercent(totalMeetingsActual, totalMeetingsTarget) },
        policies: { target: totalPoliciesTarget, actual: totalPoliciesActual, percent: safePercent(totalPoliciesActual, totalPoliciesTarget) },
        premium: { target: totalPremiumTarget, actual: totalPremiumActual, percent: safePercent(totalPremiumActual, totalPremiumTarget) },
      },
      stageDistribution,
      sourceBreakdown: Array.from(sourceCounts.values()).sort((a, b) => b.count - a.count),
      productBreakdown: Array.from(productCounts.values()).sort((a, b) => b.count - a.count),
      monthlyTrend,
      agentRanking,
      recentActivities,
    });
  } catch (err) {
    handleServerError(res, err, 'Failed to load dashboard analytics.');
  }
});
