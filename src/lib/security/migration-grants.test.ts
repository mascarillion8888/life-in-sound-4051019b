/**
 * Static guard over migration 0008's grant posture.
 *
 * The refund hole was not a logic bug — it was a GRANT. `SECURITY DEFINER` does
 * not restrict who may call a function, so these assertions pin the access
 * control that actually matters: refunds are executable by `service_role`
 * alone, and a refund must name an exact claim.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  resolve(process.cwd(), "supabase/migrations/0008_generation_guard.sql"),
  "utf8",
);
const FLAT = SQL.replace(/\s+/g, " ");

/** Body of one `CREATE OR REPLACE FUNCTION` (up to the closing `$$;`). */
function functionBody(name: string): string {
  const start = SQL.indexOf(`FUNCTION public.${name}(`);
  expect(start, `${name} must exist in 0008`).toBeGreaterThan(-1);
  const end = SQL.indexOf("$$;", start);
  return SQL.slice(start, end);
}

describe("migration 0008 — refund RPCs are server-only", () => {
  it("revokes card refund execution from every client role", () => {
    expect(FLAT).toContain(
      "REVOKE ALL ON FUNCTION public.release_card_generation(uuid, uuid) FROM PUBLIC, anon, authenticated;",
    );
    expect(FLAT).toContain(
      "GRANT EXECUTE ON FUNCTION public.release_card_generation(uuid, uuid) TO service_role;",
    );
  });

  it("revokes LLM refund execution from every client role", () => {
    expect(FLAT).toContain(
      "REVOKE ALL ON FUNCTION public.release_llm_call(uuid, bigint) FROM PUBLIC, anon, authenticated;",
    );
    expect(FLAT).toContain(
      "GRANT EXECUTE ON FUNCTION public.release_llm_call(uuid, bigint) TO service_role;",
    );
  });

  it("never grants a refund to a browser-reachable role", () => {
    expect(FLAT).not.toMatch(
      /GRANT EXECUTE ON FUNCTION public\.release_[a-z_]+\([^)]*\) TO (anon|authenticated|PUBLIC)/,
    );
    // The old client-callable signatures must not linger as overloads.
    expect(FLAT).toContain("DROP FUNCTION IF EXISTS public.release_llm_call(text);");
    expect(FLAT).toContain("DROP FUNCTION IF EXISTS public.release_card_generation(text);");
  });

  it("binds every refund to the exact claim, not to whoever asks last", () => {
    const card = functionBody("release_card_generation");
    expect(card).toContain("p_user_id uuid");
    expect(card).toContain("p_claim_id uuid");
    expect(card).toContain("WHERE user_id = p_user_id AND claim_id = p_claim_id");

    const llm = functionBody("release_llm_call");
    expect(llm).toContain("p_user_id uuid");
    expect(llm).toContain("p_reservation_id bigint");
    expect(llm).toContain("WHERE id = p_reservation_id AND user_id = p_user_id");
  });

  it("no longer trusts auth.uid() inside a service-role refund", () => {
    expect(functionBody("release_card_generation")).not.toContain("auth.uid()");
    expect(functionBody("release_llm_call")).not.toContain("auth.uid()");
  });

  it("hands the caller the claim id so a refund can name it", () => {
    expect(FLAT).toContain(
      "FUNCTION public.reserve_card_generation(p_track_key text) RETURNS uuid",
    );
    expect(FLAT).toContain(
      "ADD COLUMN IF NOT EXISTS claim_id uuid NOT NULL DEFAULT gen_random_uuid();",
    );
    expect(FLAT).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS card_generation_reservations_claim_uidx ON public.card_generation_reservations (claim_id);",
    );
    expect(functionBody("reserve_card_generation")).toContain("RETURNING claim_id INTO v_claim_id");
    expect(FLAT).toContain(
      "FUNCTION public.reserve_llm_call(p_bucket text, p_request_key text) RETURNS bigint",
    );
    expect(functionBody("reserve_llm_call")).toContain("RETURNING id INTO v_claim_id");
  });

  it("enforces a unique hashed request key across server isolates", () => {
    expect(FLAT).toContain("request_key text NOT NULL");
    expect(FLAT).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS llm_call_reservations_request_uidx ON public.llm_call_reservations (user_id, bucket, request_key);",
    );
    const reserve = functionBody("reserve_llm_call");
    expect(reserve).toContain("p_request_key text");
    expect(reserve).toContain("p_request_key !~");
    expect(reserve).toContain("a-f0-9");
    expect(reserve).toContain("ON CONFLICT (user_id, bucket, request_key) DO NOTHING");
    expect(reserve.replace(/\s+/g, " ")).toContain("IF v_claim_id IS NULL THEN RETURN NULL;");
  });

  it("keeps quota state unreadable and reserves self-service to the caller's own row", () => {
    expect(FLAT).toContain("ALTER TABLE public.llm_call_reservations ENABLE ROW LEVEL SECURITY;");
    expect(FLAT).toContain("REVOKE ALL ON public.llm_call_reservations FROM anon, authenticated;");
    expect(FLAT).toContain(
      "GRANT EXECUTE ON FUNCTION public.reserve_card_generation(text) TO authenticated;",
    );
    expect(FLAT).toContain(
      "GRANT EXECUTE ON FUNCTION public.reserve_llm_call(text, text) TO authenticated;",
    );
  });
});
