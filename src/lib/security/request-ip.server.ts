/**
 * Best-effort client IP for the anonymous Sybil control.
 *
 * Anonymous Supabase identities are free to mint, so a per-user cap alone does
 * not bound abuse; the per-IP window in `llm-guard`/`generation-security` does.
 * The header is platform-set (Vercel), and `null` outside a request context
 * (unit tests) simply disables the IP gate.
 */
import { getRequestIP } from "@tanstack/react-start/server";

export function requestIp(): string | null {
  try {
    const ip = getRequestIP({ xForwardedFor: true });
    if (typeof ip !== "string") return null;
    const trimmed = ip.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 64) : null;
  } catch {
    return null;
  }
}
