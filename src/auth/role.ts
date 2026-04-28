/**
 * Admin role detection.
 *
 * The UiPath SDK does not currently expose the signed-in user's role at a
 * level we can read in the browser. We fall back to a config-driven allow-
 * list (`VITE_ADMIN_EMAILS`, comma-separated) and match the JWT's email
 * claim against it. Treat absence of the env var as "no admins"; treat
 * absence of an email claim as "not admin".
 *
 * For the in-app Templates feature, admin status determines:
 *   - Whether the "Upload new" button is rendered
 *   - Whether "Set as active" / "Archive" buttons are rendered
 *   - Whether the per-template authoring page is read-only
 *
 * The UI gates are enforced in the React layer; for runtime safety we also
 * gate adapter writes on this same predicate so non-admins can't drive
 * mutations via direct `dataAdapter` calls.
 */
import { getSdk } from '../uipath/client';

let cachedEmail: { value: string | null; fetchedAt: number } | null = null;
const EMAIL_CACHE_TTL_MS = 60_000;

function adminAllowList(): string[] {
  const raw = import.meta.env.VITE_ADMIN_EMAILS;
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  return raw
    .split(/[,\s;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
}

export async function getCurrentUserEmail(): Promise<string | null> {
  if (cachedEmail && Date.now() - cachedEmail.fetchedAt < EMAIL_CACHE_TTL_MS) {
    return cachedEmail.value;
  }
  try {
    const sdk = await getSdk();
    const token = sdk.getToken();
    const email = extractEmailFromJwt(token);
    cachedEmail = { value: email, fetchedAt: Date.now() };
    return email;
  } catch {
    cachedEmail = { value: null, fetchedAt: Date.now() };
    return null;
  }
}

export async function isAdminUser(): Promise<boolean> {
  const email = await getCurrentUserEmail();
  if (!email) return false;
  const allow = adminAllowList();
  if (allow.length === 0) return false;
  return allow.includes(email.toLowerCase());
}

export function clearRoleCache(): void {
  cachedEmail = null;
}

function extractEmailFromJwt(token: string | undefined): string | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const padded =
      payload + '='.repeat((4 - (payload.length % 4)) % 4);
    const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
    const claims = JSON.parse(decoded) as Record<string, unknown>;
    for (const key of ['email', 'preferred_username', 'upn', 'unique_name']) {
      const v = claims[key];
      if (typeof v === 'string' && v.includes('@')) return v;
    }
    // Some IdPs only put email in `name` if it happens to look like one.
    const name = claims.name;
    if (typeof name === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) {
      return name;
    }
    return null;
  } catch {
    return null;
  }
}
