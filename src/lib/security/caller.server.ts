/**
 * Caller identity for every server function that spends provider money.
 *
 * The client supplies only its own Supabase access token. The user id, the
 * anonymous/permanent distinction and all quota state are resolved here, from
 * the verified session — never from the request payload.
 *
 * Fail-closed contract: a missing, malformed, oversized or invalid token
 * resolves to `null`, and callers must treat `null` as "deny".
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const MAX_TOKEN_CHARS = 4096;
const MAX_TEXT_CHARS = 2000;

export type Caller = {
  userId: string;
  /** Supabase anonymous identity — real, but cheap to create, so capped lower. */
  isAnonymous: boolean;
  /** Caller-scoped client (anon key + the caller's JWT); RLS applies to it. */
  supabase: SupabaseClient;
};

export function supabaseServerEnv(): { url: string; anonKey: string } | null {
  const url = process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

/** Trim and length-cap a caller-supplied token; anything odd is rejected. */
export function normalizeAccessToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  if (token.length === 0 || token.length > MAX_TOKEN_CHARS) return null;
  // A Supabase token is dot-separated base64url — anything else is not one.
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) return null;
  return token;
}

/**
 * Verify the token against Supabase Auth and build the caller-scoped client.
 * `getUser(token)` (not `getSession`) keeps the identity server-verified.
 */
export async function resolveCaller(accessToken: unknown): Promise<Caller | null> {
  const token = normalizeAccessToken(accessToken);
  const env = supabaseServerEnv();
  if (!token || !env) return null;
  try {
    const supabase = createClient(env.url, env.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data, error } = await supabase.auth.getUser(token);
    const user = data?.user as (typeof data)["user"] & { is_anonymous?: boolean };
    if (error || !user?.id) return null;
    return { userId: user.id, isAnonymous: user.is_anonymous === true, supabase };
  } catch {
    return null;
  }
}

/** One-way digest — prompt/memory text never lands in quota or cache keys raw. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Collapse whitespace, strip control characters and cap the length. Used for
 * every string that reaches a provider prompt or a storage key.
 */
export function normalizeText(value: unknown, maxChars = MAX_TEXT_CHARS): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

/** Cache/reservation identity of a track — non-empty, bounded, control-free. */
export function normalizeTrackKey(value: unknown): string | null {
  const key = normalizeText(value, 200);
  return key.length > 0 ? key : null;
}

/** Integer inside an inclusive range, or null — never a fabricated value. */
export function normalizeInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.floor(value);
  return rounded >= min && rounded <= max ? rounded : null;
}
