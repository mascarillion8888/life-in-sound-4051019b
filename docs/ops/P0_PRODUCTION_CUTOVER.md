# P0 Production Cutover — Supabase

Status: **prepared, not executed**. This runbook records the verified baseline and the gates required before applying migrations 0007–0009 to Production.

## Verified live baseline (read-only)

Project: `jswdkpjqwcetygxgqjwm` (`ACTIVE_HEALTHY`, PostgreSQL 17.12).

- `public.journeys`: expected 8 columns, including `songs jsonb`; 14 rows.
- `public.cards`: expected 16 columns; 120 rows.
- `public.profiles`: expected 4 columns; 10 rows.
- `public.collection_entries`: expected 4 columns; 1 row.
- Existing `journeys_set_updated_at` and `profiles_set_updated_at` triggers are present.
- `card-artworks` Storage bucket exists and is private.
- Migration files 0001–0005 correspond to the current application table shape.
- Supabase MCP `list_migrations` returned an empty list; `supabase_migrations.schema_migrations` is absent. This is migration-history drift, not evidence that the application tables or rows are missing.
- Live database does not yet contain `card_generation_reservations`, `llm_call_reservations`, or the four quota RPCs.

## Required cutover sequence

1. **Confirm a recoverable backup first.** In Dashboard → Database → Backups, verify the latest daily backup and its timestamp. Confirm PITR restore points if enabled. Supabase documents daily backups for Pro/Team/Enterprise; Free projects should export their data and maintain an off-site copy. PITR is a paid add-on. A database backup does not include Storage API object bytes, so preserve any required `card-artworks` objects separately.
2. **Repair history only after baseline review.** Use the Supabase CLI v3 `supabase migration repair <versions> --status applied --remote` operation for the existing versions `0001 0002 0003 0004 0005`. This records those versions as already applied; it must not execute their SQL. Confirm the CLI's current help and target project before running. Never run a blind `db push` while the history is empty.
3. Confirm `supabase migration list --remote` shows 0001–0005 applied and 0007–0009 pending.
4. Apply 0007, then 0008, then 0009 in order. 0008 depends on objects created by 0007; 0009 hardens existing triggers and RLS.
5. Re-run Supabase Security, Performance, and Health issues. Confirm quota RPC grants, RLS owner isolation, anonymous Auth session access, Storage upload/read, and exact-claim refunds.
6. Only after database verification, deploy the matching application commit and run authenticated Preview/Production smoke tests.

## Pending settings outside this migration

- The app accepts the modern server-only `SUPABASE_SECRET_KEY` first and falls back to the legacy `SUPABASE_SERVICE_ROLE_KEY`. Supabase is deprecating legacy `anon`/`service_role` keys in early 2027; create a new Secret key and add it under `SUPABASE_SECRET_KEY` in both Vercel Production and Preview before retiring any legacy key. Never disable the legacy key until both environments have been smoke-tested with the new key.
- The app intentionally uses Supabase anonymous Auth sessions. These users assume the `authenticated` Postgres role, so the new `TO authenticated` policies preserve their own-user access while excluding unauthenticated `anon`-role requests. Supabase's `auth_allow_anonymous_sign_ins` advisor may still warn because anonymous Auth users share the authenticated role; do not suppress it by blocking these sessions unless the product's sign-in model is deliberately changed.
- Leaked-password protection is an Auth project setting, not a SQL migration. Supabase documents it under Auth settings and makes it available on Pro and above. This app currently creates anonymous Auth sessions; the setting matters if password-based sign-in is enabled. It was not changed through the available project connection.
- Backup/PITR status and project billing plan are not exposed by the connected Supabase project tools, so they remain unverified.
- Do not restore over Production as a test. If restore capability needs validation, restore to a separate project.

## Safety

No migration was applied, no production row/table/policy/function was changed, no deploy or merge was performed, and no secret value was read.
