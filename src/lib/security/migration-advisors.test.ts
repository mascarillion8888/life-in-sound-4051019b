import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  resolve(process.cwd(), "supabase/migrations/0009_security_advisor_hardening.sql"),
  "utf8",
);
const FLAT = SQL.replace(/\s+/g, " ");

const QUOTA_SQL = [
  "0007_generation_limits.sql",
  "0008_generation_guard.sql",
].map((file) =>
  readFileSync(resolve(process.cwd(), "supabase/migrations", file), "utf8"),
).join("\n").replace(/\s+/g, " ");

describe("quota RPC search_path hardening", () => {
  it("pins every SECURITY DEFINER quota RPC to an empty search_path", () => {
    expect(QUOTA_SQL.match(/SECURITY DEFINER/g)).toHaveLength(5);
    expect(QUOTA_SQL.match(/SET search_path = ''/g)).toHaveLength(5);
    expect(QUOTA_SQL).not.toContain("SET search_path = public");
  });
});

describe("migration 0009 — advisor hardening without changing ownership", () => {
  it("pins both trigger functions to an empty search_path", () => {
    expect(FLAT.match(/SET search_path = ''/g)).toHaveLength(2);
    expect(FLAT).toContain("NEW.updated_at = pg_catalog.now();");
  });

  it("optimizes all 20 owner and storage policies with scalar auth.uid initplans", () => {
    expect(FLAT.match(/CREATE POLICY/g)).toHaveLength(20);
    expect(FLAT.match(/\(SELECT auth\.uid\(\)\)/g)).toHaveLength(25);
  });

  it("preserves owner predicates and update WITH CHECK guards", () => {
    expect(FLAT.match(/= user_id/g)).toHaveLength(20);
    expect(FLAT.match(/WITH CHECK/g)).toHaveLength(10);
    expect(FLAT.match(/CREATE POLICY[^;]*? TO authenticated/g)).toHaveLength(20);
    expect(FLAT).not.toMatch(/TO public|TO anon/);
    expect(FLAT.match(/REVOKE ALL ON TABLE public\./g)).toHaveLength(4);
    expect(FLAT.match(/FROM anon, authenticated/g)).toHaveLength(4);
    expect(FLAT.match(/GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\./g)).toHaveLength(4);
  });
});
