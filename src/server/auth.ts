import type { NextFunction, Request, Response } from 'express';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { sessions, users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { generateSessionToken, hashSessionToken } from '../lib/auth-crypto.ts';
import type { AuthUser, UserRole } from '../lib/types.ts';

export const SESSION_COOKIE_NAME = 'lt_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface ServerAuthUser extends Omit<AuthUser, 'id' | 'doId'> {
  id: number;
  doId: number | null;
}

export interface AuthedRequest extends Request {
  authUser?: ServerAuthUser;
  authSource?: 'cookie' | 'bearer';
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function setSessionCookie(res: Response, rawToken: string, expiresAt: Date): void {
  const expires = expiresAt.toUTCString();
  const isSecure = true; // AI Studio preview and production run over HTTPS
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; Expires=${expires}; HttpOnly; ${isSecure ? 'Secure; ' : ''}SameSite=None; Partitioned`;
  res.setHeader('Set-Cookie', cookie);
}

export function clearSessionCookie(res: Response): void {
  const cookie = `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.setHeader('Set-Cookie', cookie);
}

export async function createDbSession(userId: number): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt,
  });
  return { rawToken, expiresAt };
}

export async function revokeAllUserSessions(userId: number): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function revokeTokenSession(rawToken: string): Promise<void> {
  const tokenHash = hashSessionToken(rawToken);
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

export async function toAuthUser(userId: number): Promise<ServerAuthUser | null> {
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      mobile: users.mobile,
      role: users.role,
      doId: users.doId,
      isActive: users.isActive,
      firebaseUid: users.firebaseUid,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return null;

  let doName: string | null = null;
  if (row.doId) {
    const [doRow] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, row.doId))
      .limit(1);
    doName = doRow?.name ?? null;
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    mobile: row.mobile,
    role: row.role as UserRole,
    doId: row.doId,
    doName,
    isActive: row.isActive,
    hasGoogleLinked: Boolean(row.firebaseUid),
  };
}

function isCsrfSafe(req: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) return true;
  if (req.headers['x-requested-with'] === 'LeadTrack') return true;
  const origin = req.headers.origin;
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const host = forwardedHost || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function resolveAuthFromRequest(req: Request): Promise<{ user: ServerAuthUser; source: 'cookie' | 'bearer' } | { error: string; status: number }> {
  // 1. Check Bearer token (Firebase Google Sign-In ID token)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return { error: 'Unauthorized: Missing token.', status: 401 };
    }
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      const email = (decoded.email ?? '').trim().toLowerCase();
      if (!email) {
        return { error: 'Unauthorized: Email missing from Google account.', status: 401 };
      }

      let [existing] = await db
        .select()
        .from(users)
        .where(eq(users.firebaseUid, decoded.uid))
        .limit(1);

      if (!existing) {
        [existing] = await db
          .select()
          .from(users)
          .where(eq(users.email, email))
          .limit(1);
        if (existing) {
          await db
            .update(users)
            .set({ firebaseUid: decoded.uid, updatedAt: new Date() })
            .where(eq(users.id, existing.id));
        }
      }

      // First-run auto-provisioning ONLY if zero master_admin accounts exist yet
      if (!existing) {
        const [{ count }] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(users)
          .where(eq(users.role, 'master_admin'));
        if (count === 0) {
          const [created] = await db
            .insert(users)
            .values({
              firebaseUid: decoded.uid,
              email,
              name: decoded.name || email.split('@')[0],
              mobile: '',
              role: 'master_admin',
              doId: null,
              isActive: true,
            })
            .returning();
          existing = created;
        } else {
          return {
            error: 'No LeadTrack account is provisioned for this email. Contact your administrator.',
            status: 403,
          };
        }
      }

      if (!existing.isActive) {
        return {
          error: 'Your account has been deactivated. Contact your administrator.',
          status: 403,
        };
      }

      const authUser = await toAuthUser(existing.id);
      if (!authUser) {
        return { error: 'Unauthorized.', status: 401 };
      }
      return { user: authUser, source: 'bearer' };
    } catch (error) {
      console.error('Firebase token verification failed:', error);
      return { error: 'Unauthorized: Invalid session token.', status: 401 };
    }
  }

  // 2. Check HttpOnly DB-backed session cookie (email/password login)
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) {
    return { error: 'Authentication required.', status: 401 };
  }

  const tokenHash = hashSessionToken(rawToken);
  const [sessRow] = await db
    .select({
      sessionId: sessions.id,
      userId: sessions.userId,
      expiresAt: sessions.expiresAt,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
    .limit(1);

  if (!sessRow) {
    return { error: 'Session expired or revoked. Please sign in again.', status: 401 };
  }

  if (!sessRow.isActive) {
    await revokeAllUserSessions(sessRow.userId);
    return { error: 'Your account has been deactivated. Access denied.', status: 403 };
  }

  const authUser = await toAuthUser(sessRow.userId);
  if (!authUser) {
    return { error: 'Authentication required.', status: 401 };
  }
  return { user: authUser, source: 'cookie' };
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const resolved = await resolveAuthFromRequest(req);
    if ('error' in resolved) {
      if (resolved.status === 401) {
        clearSessionCookie(res);
      }
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    if (resolved.source === 'cookie' && !isCsrfSafe(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }

    req.authUser = resolved.user;
    req.authSource = resolved.source;
    next();
  } catch (err) {
    console.error('Auth middleware error:', err);
    res.status(500).json({ error: 'Authentication service temporarily unavailable.' });
  }
}

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser || !allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}
