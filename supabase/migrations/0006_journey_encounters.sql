BEGIN;
-- ===========================================================================
-- 0006 — Music Encounter persistence (Stage 7.1B, schema only)
-- ===========================================================================
--
-- Adds the persistent home of the Music Encounter model agreed in
-- docs/architecture/CINEMATIC_LIFE_POSTER.md §4.4–§4.6:
--
--   journeys.encounters           jsonb  (nullable, NO default)
--   journeys.encounters_meta      jsonb  not null default '{}'
--   journeys.encounters_rev       bigint not null default 0
--   journeys.encounters_conflicts jsonb  not null default '{}'
--
-- Presence semantics (must match src/lib/encounters.ts §4.5.1):
--
--   encounters IS NULL   -> never migrated; legacy `songs` fallback applies
--   encounters = '{}'    -> explicitly cleared; NO fallback
--   encounters = {..}    -> authoritative for the stages it contains;
--                           stages without a key may still fall back
--
-- The nullable-without-default choice is deliberate: `NOT NULL DEFAULT '{}'`
-- would mark every legacy row as "cleared" and hide its songs (§4.6.7).
--
-- Backfill rules (7.1A-4 / 7.1A-5, A2-1):
--   * only rows with encounters IS NULL AND encounters_meta = '{}'::jsonb
--   * a row with encounters IS NULL and non-empty metadata aborts the
--     migration (ADR-08 fail-closed); metadata is never overwritten
--   * only when `songs` is a JSON object
--   * only stages resolved by array_position(['1'..'8'], key) — no integer
--     cast, so "01", "9", "abc" can never overflow or be coerced
--   * only entries that satisfy the isValidTrackRef rules, including the
--     provider allowlist ('musicbrainz','itunes','spotify','manual')
--   * at least one valid stage must remain, otherwise the row is untouched
--     and encounters stays NULL
--   * `songs` is never modified by this migration
--
-- Trigger (created AFTER the backfill, so the first run cannot see it):
--   * BEFORE INSERT OR UPDATE on public.journeys
--   * INSERT: encounters_rev = 0, stage rev = 0, appliedAt = server time;
--     client-supplied rev / appliedAt values are discarded
--   * UPDATE: bumps encounters_rev on encounters / encounters_meta /
--     encounters_conflicts changes
--   * bumps meta[stage].rev only for stages whose payload actually changed
--   * sets meta[stage].appliedAt from server time
--   * ignores any client-supplied encounters_rev / rev / appliedAt
--   * does nothing when the transaction-local backfill flag is set
--   * a songs-only update never bumps revisions
--
-- TRANSACTION REQUIRED (A2-1): the backfill takes
--   LOCK TABLE public.journeys IN SHARE ROW EXCLUSIVE MODE
-- so no application write can interleave between the metadata anomaly check
-- and the backfill UPDATE. That lock, and the fail-closed guarantee, only hold
-- while the whole file runs inside ONE transaction. A statement-by-statement
-- runner (some SQL editors) breaks both. Application writes MUST also be
-- stopped operationally before this migration is applied.
--
-- Idempotence: every statement is safe to re-run (ADD COLUMN IF NOT EXISTS,
-- CREATE OR REPLACE, DROP TRIGGER IF EXISTS, constraints guarded by
-- pg_constraint, backfill guarded by `encounters IS NULL` AND
-- `encounters_meta = '{}'`). The backfill flag is transaction-local and is
-- set in the same DO block as the UPDATE. It is NOT a security boundary: any
-- role that can run SQL can set it; it only tells this migration's write
-- apart from application writes.
--
-- OUT OF SCOPE (7.2–7.7): TypeScript types, provenance read layer, CAS writes,
-- conflict append, songs mirror, merge hardening, conflict UI. This file only
-- prepares the schema; no conflict data is written here.
--
-- Staging verification checklist (run manually, never from this file):
--   1. Legacy client upsert
--        payload { user_id, current, answers, songs, version: 1 }
--        must leave encounters / encounters_meta / encounters_rev unchanged.
--   2. SQL privileges
--        select * from information_schema.column_privileges
--         where table_schema='public' and table_name='journeys';
--        select grantee, privilege_type
--          from information_schema.table_privileges
--         where table_schema='public' and table_name='journeys';
--      Column privileges are NOT assumed empty; if any column-level grant
--      exists, the new columns must be granted explicitly.
--   3. Transaction / rollback: inject a failing statement, confirm the
--      migration leaves no partial state (or that a re-run converges).
--   4. Backfill checksum: `songs` must be byte-identical before/after.
--        select md5(string_agg(id::text || md5(songs::text), '' order by id))
--          from public.journeys;
--   5. Trigger smoke test: change encounters -> encounters_rev + 1 and the
--      touched stage's meta.rev + 1; change songs only -> no revision bump;
--      INSERT with encounters_rev = 999 and stage rev = 999 -> both become 0.
--   6. Missed backfill (must return 0):
--        select count(*) from public.journeys j
--         where j.encounters is null
--           and j.encounters_meta = '{}'::jsonb
--           and exists (
--             select 1
--               from jsonb_each(case when jsonb_typeof(j.songs) = 'object'
--                                    then j.songs else '{}'::jsonb end) s
--              where array_position(array['1','2','3','4','5','6','7','8'], s.key) is not null
--                and jsonb_typeof(s.value) = 'object'
--                and jsonb_typeof(s.value -> 'provider')   = 'string' and s.value ->> 'provider'   <> ''
--                and s.value ->> 'provider' in ('musicbrainz','itunes','spotify','manual')
--                and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
--                and jsonb_typeof(s.value -> 'title')      = 'string' and s.value ->> 'title'      <> ''
--                and jsonb_typeof(s.value -> 'artist')     = 'string'
--           );
--   7. Skipped keys report (informational):
--        select j.user_id, k
--          from public.journeys j,
--               jsonb_object_keys(case when jsonb_typeof(j.songs) = 'object'
--                                      then j.songs else '{}'::jsonb end) k
--         where k not in ('1','2','3','4','5','6','7','8');
-- ===========================================================================



-- ---------------------------------------------------------------------------
-- 0. Pre-flight: refuse to continue if a column already exists with the wrong
--    shape or default. `ADD COLUMN IF NOT EXISTS` would silently keep a bad
--    definition, and a pre-existing DEFAULT on `encounters` would turn every
--    new row into "explicitly cleared" (SQL-01).
-- ---------------------------------------------------------------------------
do $$
declare
  v_col     record;
  v_def     text;
  v_norm    text;
  v_present boolean;
begin
  -- 0a. Type / nullability, for columns that already exist.
  for v_col in
    select * from (values
      ('encounters',           'jsonb',  'YES'),
      ('encounters_meta',      'jsonb',  'NO'),
      ('encounters_rev',       'bigint', 'NO'),
      ('encounters_conflicts', 'jsonb',  'NO')
    ) as expected(name, expected_type, expected_nullable)
  loop
    if exists (
      select 1
        from information_schema.columns c
       where c.table_schema = 'public'
         and c.table_name   = 'journeys'
         and c.column_name  = v_col.name
         and (c.data_type <> v_col.expected_type
              or c.is_nullable <> v_col.expected_nullable)
    ) then
      raise exception
        'journeys.% already exists with an unexpected type/nullability (expected % %)',
        v_col.name, v_col.expected_type, v_col.expected_nullable;
    end if;
  end loop;

  -- 0b. Defaults (SQL-01). Only checked for columns that already exist: a
  --     missing column is created below with the correct default.

  -- `encounters` must have NO default: NULL is the "never migrated" state.
  select exists (
    select 1
      from pg_attribute a
     where a.attrelid = 'public.journeys'::regclass
       and a.attname  = 'encounters'
       and a.attnum > 0
       and not a.attisdropped
  ) into v_present;

  if v_present then
    select pg_get_expr(d.adbin, d.adrelid)
      into v_def
      from pg_attribute a
      left join pg_attrdef d
             on d.adrelid = a.attrelid
            and d.adnum   = a.attnum
     where a.attrelid = 'public.journeys'::regclass
       and a.attname  = 'encounters'
       and a.attnum > 0
       and not a.attisdropped;

    if v_def is not null then
      raise exception
        'journeys.encounters must not have a DEFAULT (found: %)', v_def;
    end if;
  end if;

  -- `encounters_meta` / `encounters_conflicts` default to '{}', `rev` to 0.
  for v_col in
    select * from (values
      ('encounters_meta',      '{}'),
      ('encounters_rev',       '0'),
      ('encounters_conflicts', '{}')
    ) as expected(name, expected_default)
  loop
    select exists (
      select 1
        from pg_attribute a
       where a.attrelid = 'public.journeys'::regclass
         and a.attname  = v_col.name
         and a.attnum > 0
         and not a.attisdropped
    ) into v_present;

    continue when not v_present;

    select pg_get_expr(d.adbin, d.adrelid)
      into v_def
      from pg_attribute a
      left join pg_attrdef d
             on d.adrelid = a.attrelid
            and d.adnum   = a.attnum
     where a.attrelid = 'public.journeys'::regclass
       and a.attname  = v_col.name
       and a.attnum > 0
       and not a.attisdropped;

    -- The deparsed text is version-dependent: strip whitespace, one outer
    -- parenthesis pair, a trailing cast and literal quotes before comparing.
    -- [UNKNOWN] exact deparse per PostgreSQL version — verified in staging.
    v_norm := regexp_replace(coalesce(v_def, ''), '\s+', '', 'g');
    v_norm := regexp_replace(v_norm, '^\((.*)\)$', '\1');
    v_norm := regexp_replace(v_norm, '::[a-zA-Z_ ]+$', '');
    v_norm := replace(v_norm, '''', '');

    if v_norm <> v_col.expected_default then
      raise exception
        'journeys.% has an unexpected DEFAULT (expected %, found %)',
        v_col.name, v_col.expected_default, coalesce(v_def, '<none>');
    end if;
  end loop;
end $$;


-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
alter table public.journeys
  add column if not exists encounters jsonb;

alter table public.journeys
  add column if not exists encounters_meta jsonb not null default '{}'::jsonb;

alter table public.journeys
  add column if not exists encounters_rev bigint not null default 0;

alter table public.journeys
  add column if not exists encounters_conflicts jsonb not null default '{}'::jsonb;

comment on column public.journeys.encounters is
  'Music Encounter map (stage question id -> MusicEncounter[]). NULL = never migrated (legacy songs win); {} = explicitly cleared; partial map = authoritative for the stages it contains.';

comment on column public.journeys.encounters_meta is
  'Per-stage provenance/ordering metadata (origin, state, sourceKey, sourceTrack, updatedAt, rev, appliedAt). rev and appliedAt are server-owned.';

comment on column public.journeys.encounters_rev is
  'Row-level optimistic concurrency token, incremented by journeys_bump_encounters_rev() whenever encounters, encounters_meta or encounters_conflicts change. Never written by clients.';

comment on column public.journeys.encounters_conflicts is
  'Same-stage conflict snapshots kept for recovery (7.4+). Schema only at this stage; no data is written by this migration.';


-- ---------------------------------------------------------------------------
-- 2. Concurrency guard and JSONB shape constraints (A2-1)
-- ---------------------------------------------------------------------------
-- TRANSACTION REQUIRED. SHARE ROW EXCLUSIVE conflicts with the ROW EXCLUSIVE
-- lock taken by INSERT / UPDATE / DELETE, so application writes are blocked
-- until this transaction commits. Reads are not blocked. Application writes
-- MUST also be stopped operationally before the migration is applied.
-- With a statement-by-statement runner this lock ends with the statement and
-- the guarantee is lost.
lock table public.journeys in share row exclusive mode;

-- 2a. Refuse to add the constraints over data that would violate them: the
--     migration must fail, never silently rewrite or drop rows.
do $$
declare
  v_bad bigint;
begin
  select count(*)
    into v_bad
    from public.journeys j
   where (j.encounters is not null and jsonb_typeof(j.encounters) <> 'object')
      or j.encounters_meta is null
      or jsonb_typeof(j.encounters_meta) <> 'object'
      or j.encounters_conflicts is null
      or jsonb_typeof(j.encounters_conflicts) <> 'object';

  if v_bad > 0 then
    raise exception
      'cannot add JSONB object constraints: % row(s) hold non-object or NULL JSONB',
      v_bad;
  end if;
end $$;

-- 2b. Constraints, idempotent. An existing constraint with a different
--     definition aborts the migration instead of being trusted.
do $$
declare
  v_def text;
begin
  -- encounters: SQL NULL (never migrated) or a JSON object (SQL-02).
  select pg_get_constraintdef(c.oid)
    into v_def
    from pg_constraint c
   where c.conrelid = 'public.journeys'::regclass
     and c.conname  = 'journeys_encounters_object';

  if v_def is null then
    alter table public.journeys
      add constraint journeys_encounters_object
      check (encounters is null or jsonb_typeof(encounters) = 'object');
  elsif v_def not ilike '%jsonb_typeof%' or v_def not ilike '%object%' then
    raise exception
      'constraint journeys_encounters_object exists with an unexpected definition: %',
      v_def;
  end if;

  -- encounters_meta: always a JSON object (NOT NULL).
  select pg_get_constraintdef(c.oid)
    into v_def
    from pg_constraint c
   where c.conrelid = 'public.journeys'::regclass
     and c.conname  = 'journeys_encounters_meta_object';

  if v_def is null then
    alter table public.journeys
      add constraint journeys_encounters_meta_object
      check (jsonb_typeof(encounters_meta) = 'object');
  elsif v_def not ilike '%jsonb_typeof%' or v_def not ilike '%object%' then
    raise exception
      'constraint journeys_encounters_meta_object exists with an unexpected definition: %',
      v_def;
  end if;

  -- encounters_conflicts: always a JSON object (NOT NULL).
  select pg_get_constraintdef(c.oid)
    into v_def
    from pg_constraint c
   where c.conrelid = 'public.journeys'::regclass
     and c.conname  = 'journeys_encounters_conflicts_object';

  if v_def is null then
    alter table public.journeys
      add constraint journeys_encounters_conflicts_object
      check (jsonb_typeof(encounters_conflicts) = 'object');
  elsif v_def not ilike '%jsonb_typeof%' or v_def not ilike '%object%' then
    raise exception
      'constraint journeys_encounters_conflicts_object exists with an unexpected definition: %',
      v_def;
  end if;
end $$;


-- ---------------------------------------------------------------------------
-- 3. Backfill + in-migration invariant checks
-- ---------------------------------------------------------------------------
do $$
declare
  v_updated bigint;
  v_skipped bigint;
  v_missed  bigint;
  v_orphan  bigint;
  v_anomaly bigint;
begin
  -- Transaction-local flag: the trigger must not treat this write as a client
  -- update. Set in the same DO block as the UPDATE so it is visible regardless
  -- of runner behaviour. Not a security boundary (see the header).
  perform set_config('app.journeys_backfill', 'on', true);

  -- ADR-08 — fail closed. encounters IS NULL means "never migrated"; metadata
  -- for such a row is an anomaly, and backfilling it would overwrite that
  -- metadata. The table lock makes this check and the UPDATE atomic.
  select count(*)
    into v_anomaly
    from public.journeys j
   where j.encounters is null
     and j.encounters_meta <> '{}'::jsonb;

  if v_anomaly > 0 then
    raise exception
      'refusing to backfill: % row(s) have encounters IS NULL and non-empty encounters_meta',
      v_anomaly;
  end if;

  -- Keys that will be skipped: non-canonical ("01", "9"), invalid songs, or a
  -- provider outside the allowlist. Counted BEFORE the update, because rows
  -- with at least one valid stage leave the NULL set afterwards. `songs` keeps
  -- every skipped key untouched.
  select count(*)
    into v_skipped
    from public.journeys j
    cross join lateral jsonb_each(
      case
        when jsonb_typeof(j.songs) = 'object' then j.songs
        else '{}'::jsonb
      end
    ) as s(key, value)
   where j.encounters is null
     and (
       array_position(array['1','2','3','4','5','6','7','8'], s.key) is null
       or not (
         jsonb_typeof(s.value) = 'object'
         and jsonb_typeof(s.value -> 'provider')   = 'string' and s.value ->> 'provider'   <> ''
         and s.value ->> 'provider' in ('musicbrainz','itunes','spotify','manual')
         and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
         and jsonb_typeof(s.value -> 'title')      = 'string' and s.value ->> 'title'      <> ''
         and jsonb_typeof(s.value -> 'artist')     = 'string'
       )
     );

  with candidates as (
    select
      j.id                                   as journey_id,
      s.key                                  as raw_key,
      s.value                                as song,
      array_position(
        array['1','2','3','4','5','6','7','8'],
        s.key
      )                                      as stage
    from public.journeys j
    cross join lateral jsonb_each(
      case
        when jsonb_typeof(j.songs) = 'object' then j.songs
        else '{}'::jsonb
      end
    ) as s(key, value)
    where j.encounters is null
  ),
  valid as (
    select c.*
    from candidates c
    where c.stage is not null
      and jsonb_typeof(c.song) = 'object'
      and jsonb_typeof(c.song -> 'provider')   = 'string' and c.song ->> 'provider'   <> ''
      and c.song ->> 'provider' in ('musicbrainz','itunes','spotify','manual')
      and jsonb_typeof(c.song -> 'providerId') = 'string' and c.song ->> 'providerId' <> ''
      and jsonb_typeof(c.song -> 'title')      = 'string' and c.song ->> 'title'      <> ''
      and jsonb_typeof(c.song -> 'artist')     = 'string'
  ),
  built as (
    select
      v.journey_id,
      v.stage,
      -- Single canonical TrackRef expression, reused for the encounter track
      -- and for meta.sourceTrack so the two can never diverge.
      (
        jsonb_build_object(
          'provider',   v.song ->> 'provider',
          'providerId', v.song ->> 'providerId',
          'title',      v.song ->> 'title',
          'artist',     coalesce(v.song ->> 'artist', ''),
          'album',      case when jsonb_typeof(v.song -> 'album')      = 'string' then nullif(v.song ->> 'album', '')      end,
          'artworkUrl', case when jsonb_typeof(v.song -> 'artworkUrl') = 'string' then nullif(v.song ->> 'artworkUrl', '') end,
          'releaseYear',case when jsonb_typeof(v.song -> 'releaseYear')= 'number' then v.song -> 'releaseYear'             end,
          'isrc',       case when jsonb_typeof(v.song -> 'isrc')       = 'string' then nullif(v.song ->> 'isrc', '')       end,
          'genre',      case when jsonb_typeof(v.song -> 'genre')      = 'string' then nullif(v.song ->> 'genre', '')      end,
          'mood',       case when jsonb_typeof(v.song -> 'mood')       = 'string' then nullif(v.song ->> 'mood', '')       end
        )
        || case when v.song -> 'verified' = 'true'::jsonb
                then jsonb_build_object('verified', true)
                else '{}'::jsonb end
        || case when v.song ->> 'period' in
                  ('childhood','teen','youth','youngAdult','adulthood','laterLife','now')
                then jsonb_build_object('period', v.song -> 'period')
                else '{}'::jsonb end
      ) as track
    from valid v
  ),
  synthesized as (
    select
      b.journey_id,
      jsonb_object_agg(
        b.stage::text,
        jsonb_build_array(
          jsonb_build_object(
            'id',              'legacy-' || b.stage::text,
            'stageQuestionId', b.stage,
            'age',             jsonb_build_object('kind', 'unknown'),
            'tracks',          jsonb_build_array(b.track)
          )
        )
      ) as enc_map,
      jsonb_object_agg(
        b.stage::text,
        jsonb_build_object(
          'origin',      'legacy',
          'state',       'backfilled',
          'sourceKey',   (b.track ->> 'provider') || ':' || (b.track ->> 'providerId'),
          'sourceTrack', b.track,
          'updatedAt',   '1970-01-01T00:00:00.000Z',
          'rev',         0,
          'appliedAt',   to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        )
      ) as meta_map
    from built b
    group by b.journey_id
  )
  update public.journeys j
     set encounters      = s.enc_map,
         encounters_meta = s.meta_map
    from synthesized s
   where j.id = s.journey_id
     and j.encounters is null
     and j.encounters_meta = '{}'::jsonb;

  get diagnostics v_updated = row_count;

  -- Hard invariant: every backfilled stage must carry metadata. Only this
  -- migration writes encounters at this point, so a violation is a bug.
  -- The jsonb_typeof guard keeps jsonb_object_keys off scalar/array values.
  select count(*)
    into v_orphan
    from public.journeys j
   where j.encounters is not null
     and jsonb_typeof(j.encounters) = 'object'
     and exists (
       select 1
         from jsonb_object_keys(j.encounters) as keys(stage_key)
        where not (j.encounters_meta ? keys.stage_key)
     );

  -- Soft check: rows that still qualify for backfill but were not filled.
  -- Can be non-zero only if a legacy client wrote songs concurrently; a re-run
  -- converges. Reported as a warning, never an abort.
  select count(*)
    into v_missed
    from public.journeys j
   where j.encounters is null
     and j.encounters_meta = '{}'::jsonb
     and exists (
       select 1
         from jsonb_each(
           case
             when jsonb_typeof(j.songs) = 'object' then j.songs
             else '{}'::jsonb
           end
         ) as s(key, value)
        where array_position(array['1','2','3','4','5','6','7','8'], s.key) is not null
          and jsonb_typeof(s.value) = 'object'
          and jsonb_typeof(s.value -> 'provider')   = 'string' and s.value ->> 'provider'   <> ''
          and s.value ->> 'provider' in ('musicbrainz','itunes','spotify','manual')
          and jsonb_typeof(s.value -> 'providerId') = 'string' and s.value ->> 'providerId' <> ''
          and jsonb_typeof(s.value -> 'title')      = 'string' and s.value ->> 'title'      <> ''
          and jsonb_typeof(s.value -> 'artist')     = 'string'
     );

  perform set_config('app.journeys_backfill', '', true);

  raise notice
    'journey encounters backfill: % row(s) updated, % key(s) skipped, % row(s) still pending',
    v_updated, v_skipped, v_missed;

  if v_orphan > 0 then
    raise exception
      'backfill invariant violated: % row(s) have encounters without metadata',
      v_orphan;
  end if;
end $$;


-- ---------------------------------------------------------------------------
-- 4. Revision trigger (created only after the backfill)
-- ---------------------------------------------------------------------------
create or replace function public.journeys_bump_encounters_rev()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_applied      text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_new_enc      jsonb := case when jsonb_typeof(new.encounters) = 'object' then new.encounters else '{}'::jsonb end;
  v_client_meta  jsonb := case when jsonb_typeof(new.encounters_meta) = 'object' then new.encounters_meta else '{}'::jsonb end;
  v_old_enc      jsonb;
  v_old_meta     jsonb;
  v_meta         jsonb := '{}'::jsonb;
  v_stage        text;
  v_stage_meta   jsonb;
  v_rev          int;
  v_data_changed boolean;
  v_meta_changed boolean;
  v_conf_changed boolean;
begin
  -- -------------------------------------------------------------------------
  -- INSERT — server-owned fields from the very first row (ADR-07).
  -- -------------------------------------------------------------------------
  if tg_op = 'INSERT' then
    new.encounters_rev := 0;

    -- NULL means "never migrated": there is nothing for metadata to describe.
    -- Metadata without an encounter map would be silently lost, so a
    -- non-empty map is rejected instead of being reset (ADR-08 fail-closed).
    if new.encounters is null then
      if new.encounters_meta is not null
         and new.encounters_meta <> '{}'::jsonb then
        raise exception
          'journeys: encounters IS NULL but encounters_meta is not empty';
      end if;

      new.encounters_meta := '{}'::jsonb;
      return new;
    end if;

    -- Rebuild the map from the client metadata, forcing rev = 0 and appliedAt
    -- to server time. origin / state / sourceKey / sourceTrack / updatedAt are
    -- client-owned and preserved. Stages present in only one of the two maps
    -- are kept, never silently dropped.
    for v_stage in
      select jsonb_object_keys(v_new_enc)
      union
      select jsonb_object_keys(v_client_meta)
    loop
      v_stage_meta := case
        when jsonb_typeof(v_client_meta -> v_stage) = 'object'
        then v_client_meta -> v_stage
        else '{}'::jsonb
      end;

      v_meta := v_meta || jsonb_build_object(
        v_stage,
        v_stage_meta || jsonb_build_object('rev', 0, 'appliedAt', v_applied)
      );
    end loop;

    new.encounters_meta := v_meta;
    return new;
  end if;

  -- -------------------------------------------------------------------------
  -- UPDATE
  -- -------------------------------------------------------------------------
  -- A migration/backfill write must never look like a client update.
  if coalesce(current_setting('app.journeys_backfill', true), '') = 'on' then
    return new;
  end if;

  v_old_enc      := case when jsonb_typeof(old.encounters) = 'object' then old.encounters else '{}'::jsonb end;
  v_old_meta     := case when jsonb_typeof(old.encounters_meta) = 'object' then old.encounters_meta else '{}'::jsonb end;
  v_data_changed := new.encounters is distinct from old.encounters;
  v_meta_changed := new.encounters_meta is distinct from old.encounters_meta;
  v_conf_changed := new.encounters_conflicts is distinct from old.encounters_conflicts;

  -- A client must never be able to re-enable the legacy fallback by writing
  -- NULL: NULL is reserved for "never migrated", clearing is expressed as '{}'.
  if new.encounters is null and old.encounters is not null then
    new.encounters := '{}'::jsonb;
    v_new_enc      := '{}'::jsonb;
    v_data_changed := true;
  end if;

  -- Row revision is server-owned: always overwrite whatever the client sent.
  new.encounters_rev := coalesce(old.encounters_rev, 0)
    + case when v_data_changed or v_meta_changed or v_conf_changed then 1 else 0 end;

  -- Conflicts-only change: row revision only, stage metadata untouched.
  if not (v_data_changed or v_meta_changed) then
    return new;
  end if;

  -- Start from the existing metadata so entries for stages that were removed
  -- from the map earlier are never silently dropped.
  v_meta := v_old_meta;

  -- Rebuild the metadata map from the stages that exist in the incoming
  -- encounters. Client-owned fields are kept; rev / appliedAt are server-owned.
  for v_stage in select jsonb_object_keys(v_new_enc) loop
    v_stage_meta :=
      coalesce(v_old_meta -> v_stage, '{}'::jsonb)
      || case
           when jsonb_typeof(v_client_meta -> v_stage) = 'object'
           then v_client_meta -> v_stage
           else '{}'::jsonb
         end;

    -- Cast guarded by its own regex: never evaluate ::int on a bad value.
    v_rev := case
               when coalesce(v_old_meta -> v_stage ->> 'rev', '') ~ '^[0-9]{1,9}$'
               then (v_old_meta -> v_stage ->> 'rev')::int
               else 0
             end;

    if v_new_enc -> v_stage is distinct from v_old_enc -> v_stage then
      v_rev := v_rev + 1;
      v_stage_meta := v_stage_meta
        || jsonb_build_object('rev', v_rev, 'appliedAt', v_applied);
    else
      v_stage_meta := v_stage_meta
        || jsonb_build_object(
             'rev', v_rev,
             'appliedAt', coalesce(v_old_meta -> v_stage ->> 'appliedAt', v_applied)
           );
    end if;

    v_meta := v_meta || jsonb_build_object(v_stage, v_stage_meta);
  end loop;

  -- A stage key removed from the map: keep its metadata (so a later read can
  -- tell the stage was owned) and order the removal with a revision bump.
  -- Clearing a stage must be expressed as [] , not by deleting the key.
  for v_stage in
    select jsonb_object_keys(v_old_enc)
    except
    select jsonb_object_keys(v_new_enc)
  loop
    v_rev := case
               when coalesce(v_old_meta -> v_stage ->> 'rev', '') ~ '^[0-9]{1,9}$'
               then (v_old_meta -> v_stage ->> 'rev')::int
               else 0
             end;

    v_meta := v_meta || jsonb_build_object(
      v_stage,
      coalesce(v_old_meta -> v_stage, '{}'::jsonb)
      || jsonb_build_object('rev', v_rev + 1, 'appliedAt', v_applied)
    );
  end loop;

  new.encounters_meta := v_meta;
  return new;
end;
$$;

comment on function public.journeys_bump_encounters_rev() is
  'BEFORE INSERT OR UPDATE: INSERT forces encounters_rev = 0 and stage rev = 0 with server appliedAt; UPDATE bumps journeys.encounters_rev and per-stage meta rev/appliedAt. Client-supplied revision fields are ignored. No-op when app.journeys_backfill is set.';

drop trigger if exists journeys_bump_encounters_rev on public.journeys;

create trigger journeys_bump_encounters_rev
  before insert or update on public.journeys
  for each row execute function public.journeys_bump_encounters_rev();


-- ---------------------------------------------------------------------------
-- 5. Post-flight: the trigger must exist and cover INSERT + UPDATE
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
      from pg_trigger
     where tgname = 'journeys_bump_encounters_rev'
       and tgrelid = 'public.journeys'::regclass
       and not tgisinternal
       -- tgtype bits: 1 = ROW, 2 = BEFORE, 4 = INSERT, 16 = UPDATE
       and (tgtype & 4)  <> 0
       and (tgtype & 16) <> 0
  ) then
    raise exception
      'journeys_bump_encounters_rev must exist and fire BEFORE INSERT OR UPDATE';
  end if;
end $$;
COMMIT;
