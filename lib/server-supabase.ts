import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

export const TEAM_COOKIE_NAME = 'rallye_team_session';
export const ADMIN_COOKIE_NAME = 'rallye_admin_session';

export function getServiceSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export function getAdminPassword(): string {
  return process.env.ADMIN_PASSWORD || (process.env.NODE_ENV === 'production' ? '' : 'admin2026');
}

function getSessionSecret(): Buffer {
  const custom = process.env.SESSION_SECRET;
  if (custom) {
    return createHmac('sha256', custom).update('rallye-des-neiges').digest();
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'dev-fallback-key';
  return createHmac('sha256', key).update('rallye-des-neiges-session').digest();
}

export function safeEqualStrings(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function signPayload(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyPayload<T extends { exp?: number }>(token: string | null): T | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createTeamSessionToken(teamId: string): string {
  return signPayload({
    role: 'team',
    teamId,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  });
}

export function getAuthenticatedTeamId(req: Request): string | null {
  const cookieToken = readCookieValue(req, TEAM_COOKIE_NAME);
  const payload = verifyPayload<{ role?: string; teamId?: string; exp?: number }>(cookieToken);
  if (!payload || payload.role !== 'team' || !payload.teamId) return null;
  return payload.teamId;
}

export function createAdminSessionToken(): string {
  return signPayload({
    role: 'admin',
    exp: Date.now() + 1000 * 60 * 60 * 24,
  });
}

export function verifyAdminSessionToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const payload = verifyPayload<{ role?: string; exp?: number }>(token);
  return Boolean(payload && payload.role === 'admin');
}

export function hasValidAdminSessionCookie(req: Request): boolean {
  const cookieToken = readCookieValue(req, ADMIN_COOKIE_NAME);
  return verifyAdminSessionToken(cookieToken);
}

export function isAdminAuthorized(req: Request): boolean {
  if (hasValidAdminSessionCookie(req)) return true;

  const expected = getAdminPassword();
  const provided = req.headers.get('x-admin-password');
  return Boolean(expected && provided && safeEqualStrings(provided, expected));
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored) return false;
  if (stored.startsWith('scrypt:')) {
    const [, salt, hashHex] = stored.split(':');
    if (!salt || !hashHex) return false;
    const derived = scryptSync(password, salt, 64);
    const storedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return timingSafeEqual(derived, storedBuf);
  }
  return safeEqualStrings(password, stored);
}

export function readCookieValue(req: Request, cookieName: string): string | null {
  const cookieHeader = req.headers.get('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === cookieName) {
      return decodeURIComponent(v);
    }
  }
  return null;
}
