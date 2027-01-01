-- Security advisor remediation for the existing owner-scoped app tables.
-- Scopes owner policies to authenticated sessions while preserving user ownership.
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

CREATE POLICY "journeys_owner_select" ON public.journeys FOR select TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "journeys_owner_insert" ON public.journeys;

CREATE POLICY "journeys_owner_insert" ON public.journeys FOR insert TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "journeys_owner_update" ON public.journeys;

CREATE POLICY "journeys_owner_update" ON public.journeys FOR update TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "journeys_owner_delete" ON public.journeys;

CREATE POLICY "journeys_owner_delete" ON public.journeys FOR delete TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_select" ON public.cards;

CREATE POLICY "cards_owner_select" ON public.cards FOR select TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_insert" ON public.cards;

CREATE POLICY "cards_owner_insert" ON public.cards FOR insert TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_update" ON public.cards;

CREATE POLICY "cards_owner_update" ON public.cards FOR update TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "cards_owner_delete" ON public.cards;

CREATE POLICY "cards_owner_delete" ON public.cards FOR delete TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_select" ON public.profiles;

CREATE POLICY "profiles_owner_select" ON public.profiles FOR select TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_insert" ON public.profiles;

CREATE POLICY "profiles_owner_insert" ON public.profiles FOR insert TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_update" ON public.profiles;

CREATE POLICY "profiles_owner_update" ON public.profiles FOR update TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "profiles_owner_delete" ON public.profiles;

CREATE POLICY "profiles_owner_delete" ON public.profiles FOR delete TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_select" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_select" ON public.collection_entries FOR select TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_insert" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_insert" ON public.collection_entries FOR insert TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_update" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_update" ON public.collection_entries FOR update TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "collection_entries_owner_delete" ON public.collection_entries;

CREATE POLICY "collection_entries_owner_delete" ON public.collection_entries FOR delete TO authenticated USING ((SELECT auth.uid()) = user_id);

-- These tables are owned by Supabase Auth identities. Anonymous Auth users
-- still use the authenticated Postgres role; unauthenticated anon-key requests
-- receive no table privileges and cannot reach owner data.
REVOKE ALL ON TABLE public.journeys FROM anon, authenticated;
REVOKE ALL ON TABLE public.cards FROM anon, authenticated;
REVOKE ALL ON TABLE public.profiles FROM anon, authenticated;
REVOKE ALL ON TABLE public.collection_entries FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.journeys TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cards TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.collection_entries TO authenticated;


DROP POLICY IF EXISTS "card_artworks_owner_select" ON storage.objects;
CREATE POLICY "card_artworks_owner_select" ON storage.objects FOR select TO authenticated
  USING (bucket_id = 'card-artworks' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

DROP POLICY IF EXISTS "card_artworks_owner_insert" ON storage.objects;
CREATE POLICY "card_artworks_owner_insert" ON storage.objects FOR insert TO authenticated
  WITH CHECK (bucket_id = 'card-artworks' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

DROP POLICY IF EXISTS "card_artworks_owner_update" ON storage.objects;
CREATE POLICY "card_artworks_owner_update" ON storage.objects FOR update TO authenticated
  USING (bucket_id = 'card-artworks' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)
  WITH CHECK (bucket_id = 'card-artworks' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

DROP POLICY IF EXISTS "card_artworks_owner_delete" ON storage.objects;
CREATE POLICY "card_artworks_owner_delete" ON storage.objects FOR delete TO authenticated
  USING (bucket_id = 'card-artworks' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

COMMIT;
