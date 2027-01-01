-- ---------------------------------------------------------------------------
-- Generation guard hardening (P0 security remediation).
--
-- Replaces replay-friendly reservations with one-shot claims and adds durable
-- per-user quotas for the four LLM server functions.
--
-- LLM request_key is a SHA-256 digest. A unique (user, bucket, request_key)
-- index makes duplicate requests fail closed across separate server isolates.
-- Refunds delete only the exact claim. Refund RPCs are service_role-only.
-- ---------------------------------------------------------------------------
BEGIN;

-- Era Card generation reservations (one-shot).
ALTER TABLE public.card_generation_reservations
  ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS claim_id uuid NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX IF NOT EXISTS card_generation_reservations_claim_uidx
  ON public.card_generation_reservations (claim_id);

DROP FUNCTION IF EXISTS public.reserve_card_generation(text);
CREATE FUNCTION public.reserve_card_generation(p_track_key text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_is_anon boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
  v_daily_limit integer;
  v_count integer;
  v_claim_id uuid;
BEGIN
  IF v_user_id IS NULL OR p_track_key IS NULL
     OR char_length(p_track_key) < 1 OR char_length(p_track_key) > 200 THEN
    RETURN NULL;
  END IF;

  v_daily_limit := CASE WHEN v_is_anon THEN 6 ELSE 20 END;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  DELETE FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND created_at < now() - interval '24 hours';

  INSERT INTO public.card_generation_reservations
    (user_id, track_key, created_at, is_anonymous)
  VALUES (v_user_id, p_track_key, now(), v_is_anon)
  ON CONFLICT (user_id, track_key) DO NOTHING
  RETURNING claim_id INTO v_claim_id;

  IF v_claim_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO v_count
    FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND created_at >= now() - interval '24 hours';
  IF v_count > v_daily_limit THEN
    DELETE FROM public.card_generation_reservations
     WHERE user_id = v_user_id AND claim_id = v_claim_id;
    RETURN NULL;
  END IF;

  RETURN v_claim_id;
END;
$$;

DROP FUNCTION IF EXISTS public.release_card_generation(text);
DROP FUNCTION IF EXISTS public.release_card_generation(uuid, text);
DROP FUNCTION IF EXISTS public.release_card_generation(uuid, uuid);
CREATE FUNCTION public.release_card_generation(p_user_id uuid, p_claim_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR p_claim_id IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM public.card_generation_reservations
   WHERE user_id = p_user_id AND claim_id = p_claim_id;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_card_generation(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_card_generation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_card_generation(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_card_generation(uuid, uuid) TO service_role;

-- LLM call quota (analysis / story / mood / insight).
CREATE TABLE IF NOT EXISTS public.llm_call_reservations (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bucket text NOT NULL CHECK (bucket IN ('analysis', 'story', 'mood', 'insight')),
  request_key text NOT NULL CHECK (char_length(request_key) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Safe for an already-created table from a partial earlier deployment.
ALTER TABLE public.llm_call_reservations
  ADD COLUMN IF NOT EXISTS request_key text;
UPDATE public.llm_call_reservations
   SET request_key = 'legacy:' || id::text
 WHERE request_key IS NULL;
ALTER TABLE public.llm_call_reservations
  ALTER COLUMN request_key SET NOT NULL;

CREATE INDEX IF NOT EXISTS llm_call_reservations_user_bucket_idx
  ON public.llm_call_reservations (user_id, bucket, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS llm_call_reservations_request_uidx
  ON public.llm_call_reservations (user_id, bucket, request_key);

ALTER TABLE public.llm_call_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.llm_call_reservations FROM anon, authenticated;

DROP FUNCTION IF EXISTS public.reserve_llm_call(text);
DROP FUNCTION IF EXISTS public.reserve_llm_call(text, text);
CREATE OR REPLACE FUNCTION public.reserve_llm_call(p_bucket text, p_request_key text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_is_anon boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
  v_limit integer;
  v_count integer;
  v_claim_id bigint;
BEGIN
  IF v_user_id IS NULL OR p_bucket IS NULL
     OR p_bucket NOT IN ('analysis', 'story', 'mood', 'insight')
     OR p_request_key IS NULL OR p_request_key !~ '^[a-f0-9]{64}$' THEN
    RETURN NULL;
  END IF;

  v_limit := CASE p_bucket
    WHEN 'analysis' THEN CASE WHEN v_is_anon THEN 10 ELSE 40 END
    WHEN 'story' THEN CASE WHEN v_is_anon THEN 10 ELSE 40 END
    WHEN 'mood' THEN CASE WHEN v_is_anon THEN 60 ELSE 300 END
    WHEN 'insight' THEN CASE WHEN v_is_anon THEN 30 ELSE 120 END
  END;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text || p_bucket, 0));

  DELETE FROM public.llm_call_reservations
   WHERE user_id = v_user_id AND created_at < now() - interval '24 hours';

  SELECT count(*) INTO v_count
    FROM public.llm_call_reservations
   WHERE user_id = v_user_id AND bucket = p_bucket
     AND created_at >= now() - interval '24 hours';
  IF v_count >= v_limit THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.llm_call_reservations (user_id, bucket, request_key)
  VALUES (v_user_id, p_bucket, p_request_key)
  ON CONFLICT (user_id, bucket, request_key) DO NOTHING
  RETURNING id INTO v_claim_id;

  IF v_claim_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN v_claim_id;
END;
$$;

DROP FUNCTION IF EXISTS public.release_llm_call(text);
CREATE OR REPLACE FUNCTION public.release_llm_call(p_user_id uuid, p_reservation_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR p_reservation_id IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM public.llm_call_reservations
   WHERE id = p_reservation_id AND user_id = p_user_id;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_llm_call(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_llm_call(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_llm_call(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_llm_call(uuid, bigint) TO service_role;

COMMIT;
