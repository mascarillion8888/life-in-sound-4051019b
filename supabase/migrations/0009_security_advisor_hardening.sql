-- Security advisor remediation for the existing owner-scoped app tables.
-- Keeps the existing PUBLIC policy role and ownership semantics unchanged.
-- auth.uid() is evaluated once per statement via an initplan, not per row.
-- Trigger functions use an empty search_path and schema-qualified builtins.
BEGIN;

CREATE OR REPLACE FUNCTION public.touch_journey_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.touch_profile_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$$;

DROP POLICY IF EXISTS "journeys_owner_select" ON public.journeys;

CREATE POLICY "journeys_owner_select" ON public.journeys FOR select USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "journeys_owner_insert" ON public.journeys;

CREATE POLICY "journeys_owner_insert" ON public.journeys FOR insert WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "journeys_owner_update" ON public.journeys;

CREATE POLICY "journeys_owner_update" ON public.journeys FOR update USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "journeys_owner_delete" ON public.journeys;

CREATE POLICY "journeys_owner_delete" ON public.journeys FOR delete USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_select" ON public.cards;

CREATE POLICY "cards_owner_select" ON public.cards FOR select USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_insert" ON public.cards;

CREATE POLICY "cards_owner_insert" ON public.cards FOR insert WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_update" ON public.cards;

CREATE POLICY "cards_owner_update" ON public.cards FOR update USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_delete" ON public.cards;

CREATE POLICY "cards_owner_delete" ON public.cards FOR delete USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_select" ON public.profiles;

CREATE POLICY "profiles_owner_select" ON public.profiles FOR select USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_insert" ON public.profiles;

CREATE POLICY "profiles_owner_insert" ON public.profiles FOR insert WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_update" ON public.profiles;

CREATE POLICY "profiles_owner_update" ON public.profiles FOR update USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_delete" ON public.profiles;

CREATE POLICY "profiles_owner_delete" ON public.profiles FOR delete USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_select" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_select" ON public.collection_entries FOR select USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_insert" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_insert" ON public.collection_entries FOR insert WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_update" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_update" ON public.collection_entries FOR update USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_delete" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_delete" ON public.collection_entries FOR delete USING ((SELECT auth.uid()) = user_id);

COMMIT;
