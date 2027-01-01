import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  resolve(process.cwd(), "supabase/migrations/0009_security_advisor_hardening.sql"),
  "utf8",
);
const FLAT = SQL.replace(/\\s+/g, " ");

describe("migration 0009 — advisor hardening without changing ownership", () => {
  it("pins both trigger functions to an empty search_path", () => {
    expect(FLAT.match(/SET search_path = ''/g)).toHaveLength(2);
    expect(FLAT).toContain("NEW.updated_at = pg_catalog.now();");
  });

  it("optimizes all 16 owner policies with scalar auth.uid initplans", () => {
    expect(FLAT.match(/CREATE POLICY/g)).toHaveLength(16);
    expect(FLAT.match(/\\(SELECT auth\\.uid\\(\\)\\)/g)).toHaveLength(16);
  });

  it("preserves owner predicates and update WITH CHECK guards", () => {
    expect(FLAT.match(/= user_id/g)).toHaveLength(20);
    expect(FLAT.match(/WITH CHECK/g)).toHaveLength(8);
    expect(FLAT).not.toMatch(/TO authenticated|TO anon/);
  });
});
