/**
 * One session resolution path for every client caller.
 *
 * Before this module each hook resolved (and, if needed, created) its own
 * anonymous Supabase session, so a page with eight cards could race eight
 * `signInAnonymously()` calls — minting several identities, invalidating the
 * server-side quota/caches keyed on the previous one. Sign-in is now
 * single-flight and shared.
 *
 * The access token is read from `getSession()` on every call (it refreshes
 * itself); only the identity is cached, and only to detect user changes.
 */
import { getSupabase } from "./client";

export type ClientSession = {
  userId: string;
  accessToken: string;
  isAnonymous: boolean;
};

let cachedIdentity: { userId: string; isAnonymous: boolean } | null = null;
/** Last session this tab resolved — survives a lagging `getSession()` read. */
let cachedSession: ClientSession | null = null;
let pending: Promise<ClientSession | null> | null = null;

function readIdentity(user: { id?: string; is_anonymous?: boolean } | null | undefined) {
  if (!user?.id) return null;
  return { userId: user.id, isAnonymous: user.is_anonymous === true };
}

/** Resolve the current session, creating one anonymous identity if needed. */
export async function ensureClientSession(): Promise<ClientSession | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  if (pending) return pending;

  pending = (async (): Promise<ClientSession | null> => {
    try {
      const existing = (await supabase.auth.getSession()).data.session;
      let session = existing;
      if (!session && cachedSession) return cachedSession;
      if (!session) {
        // Single-flight: concurrent callers share this one sign-in.
        const created = await supabase.auth.signInAnonymously().catch(() => null);
        session = created?.data?.session ?? null;
      }
      if (!session?.access_token) {
        cachedIdentity = null;
        cachedSession = null;
        return null;
      }
      const identity = readIdentity(session.user as { id?: string; is_anonymous?: boolean });
      if (!identity) {
        cachedIdentity = null;
        cachedSession = null;
        return null;
      }
      cachedIdentity = identity;
      cachedSession = { ...identity, accessToken: session.access_token };
      return cachedSession;
    } catch {
      cachedIdentity = null;
      return null;
    }
  })();

  try {
    return await pending;
  } finally {
    pending = null;
  }
}

/** The caller's token only — for server functions that just need identity. */
export async function getAccessToken(): Promise<string | null> {
  return (await ensureClientSession())?.accessToken ?? null;
}

/** True when the resolved identity differs from the last one we handed out. */
export function hasIdentityChanged(userId: string | null): boolean {
  const previous = cachedIdentity?.userId ?? null;
  return previous !== (userId ?? null);
}

/** Forget the resolved identity (sign-out, account switch, tests). */
export function resetClientSession(): void {
  cachedIdentity = null;
  cachedSession = null;
  pending = null;
}
