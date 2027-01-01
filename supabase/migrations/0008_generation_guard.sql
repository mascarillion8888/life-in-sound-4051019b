-- ---------------------------------------------------------------------------
-- Generation guard hardening (P0 security remediation).
--
-- Replaces the replay-friendly reservation from 0007 with ONE-SHOT claims and
-- adds the durable per-user quota for the four LLM server functions.
--
-- Design notes:
--   * A reservation is inserted, not reused: `ON CONFLICT DO NOTHING` means a
--     replayed request gets `false` and can never buy a second provider call.
--   * Refunds (`release_*`) delete the claim, so a provider failure does not
--     consume quota and a genuine retry is possible.
--   * The anonymous/permanent distinction is read from the signed JWT claim
--     (`auth.jwt() ->> 'is_anonymous'`), never from client-supplied input.
--     Anonymous identities are free to mint, so their caps are much lower.
--   * Quota state is not readable by clients: RLS on, all grants revoked, and
--     the RPCs are the only entry points (SECURITY DEFINER + auth.uid()).
--   * REFUNDS ARE SERVER-ONLY. `release_*` is executable by `service_role`
--     alone, so a client cannot delete its own claim to reset the daily cap.
--     SECURITY DEFINER is not an access control: the EXECUTE grant is.
--   * A refund is bound to the exact claim (reservation id / track key), so a
--     failed request can never delete a concurrent request's claim.
-- ---------------------------------------------------------------------------
BEGIN;

-- ---------------------------------------------------------------------------
-- Era Card generation reservations (one-shot)
-- ---------------------------------------------------------------------------
ALTER TABLE public.card_generation_reservations
  ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.reserve_card_generation(p_track_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_is_anon boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
  v_daily_limit integer;
  v_count integer;
  v_inserted boolean;
BEGIN
  IF v_user_id IS NULL OR p_track_key IS NULL
     OR char_length(p_track_key) < 1 OR char_length(p_track_key) > 200 THEN
    RETURN false;
  END IF;

  -- Anonymous identities are free to mint: their card cap is much lower.
  v_daily_limit := CASE WHEN v_is_anon THEN 6 ELSE 20 END;

  -- Serialize quota decisions for one user to prevent concurrent overbooking.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  DELETE FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND created_at < now() - interval '24 hours';

  -- One-shot: an existing claim is NOT reused (that was the replay hole).
  INSERT INTO public.card_generation_reservations
    (user_id, track_key, created_at, is_anonymous)
  VALUES (v_user_id, p_track_key, now(), v_is_anon)
  ON CONFLICT (user_id, track_key) DO NOTHING
  RETURNING true INTO v_inserted;

  IF v_inserted IS NOT TRUE THEN
    RETURN false;
  END IF;

  SELECT count(*) INTO v_count
    FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND created_at >= now() - interval '24 hours';
  IF v_count > v_daily_limit THEN
    -- Over the cap: undo this claim so the failed attempt costs nothing.
    DELETE FROM public.card_generation_reservations
     WHERE user_id = v_user_id AND track_key = p_track_key;
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

-- Refund: drop ONE exact claim (used when provider work produced nothing).
--
-- `service_role` only — a browser client must never be able to delete its own
-- claim, because that would reset the daily cap. The user id comes from the
-- verified session on the server, and the DELETE is scoped to it, so a caller
-- can never touch another user's claim.
DROP FUNCTION IF EXISTS public.release_card_generation(text);
CREATE OR REPLACE FUNCTION public.release_card_generation(p_user_id uuid, p_track_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR p_track_key IS NULL
     OR char_length(p_track_key) < 1 OR char_length(p_track_key) > 200 THEN
    RETURN false;
  END IF;
  DELETE FROM public.card_generation_reservations
   WHERE user_id = p_user_id AND track_key = p_track_key;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_card_generation(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_card_generation(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_card_generation(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_card_generation(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- LLM call quota (analysis / story / mood / insight)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.llm_call_reservations (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bucket      text NOT NULL CHECK (bucket IN ('analysis', 'story', 'mood', 'insight')),
  request_key text NOT NULL CHECK (char_length(request_key) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.llm_call_reservations
  ADD COLUMN IF NOT EXISTS request_key text;

-- Safe for an already-created table from a partial earlier deployment.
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

-- Returns a new claim id, or NULL when the bucket is full, input is invalid,
-- or this exact logical request has already reserved a claim in another isolate.
-- request_key is a SHA-256 digest, never raw prompt or user text.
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
     OR p_request_key IS NULL OR p_request_key !~ '^[a-f0-9]{64}
    RETURN NULL;
  END IF;

  v_limit := CASE p_bucket
    WHEN 'analysis' THEN CASE WHEN v_is_anon THEN 10 ELSE 40 END
    WHEN 'story'    THEN CASE WHEN v_is_anon THEN 10 ELSE 40 END
    WHEN 'mood'     THEN CASE WHEN v_is_anon THEN 60 ELSE 300 END
    WHEN 'insight'  THEN CASE WHEN v_is_anon THEN 30 ELSE 120 END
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

  -- A matching claim already exists, possibly in another server isolate.
  IF v_claim_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN v_claim_id;
END;
$$;

-- Refund: delete exactly one claim, by id, owned by p_user_id.
--
-- `service_role` only. `SECURITY DEFINER` alone does not make this private:
-- while it was granted to `authenticated`, any client could call it and reset
-- its own daily cap. Requiring the claim id also means a failed request can
-- never delete a concurrent request's claim.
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
 THEN
    RETURN NULL;
  END IF;

  v_limit := CASE p_bucket
    WHEN 'analysis' THEN CASE WHEN v_is_anon THEN 10 ELSE 40 END
    WHEN 'story'    THEN CASE WHEN v_is_anon THEN 10 ELSE 40 END
    WHEN 'mood'     THEN CASE WHEN v_is_anon THEN 60 ELSE 300 END
    WHEN 'insight'  THEN CASE WHEN v_is_anon THEN 30 ELSE 120 END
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

  INSERT INTO public.llm_call_reservations (user_id, bucket)
  VALUES (v_user_id, p_bucket)
  RETURNING id INTO v_claim_id;
  RETURN v_claim_id;
END;
$$;

-- Refund: delete exactly one claim, by id, owned by p_user_id.
--
-- `service_role` only. `SECURITY DEFINER` alone does not make this private:
-- while it was granted to `authenticated`, any client could call it and reset
-- its own daily cap. Requiring the claim id also means a failed request can
-- never delete a concurrent request's claim.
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

REVOKE ALL ON FUNCTION public.reserve_llm_call(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_llm_call(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_llm_call(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_llm_call(uuid, bigint) TO service_role;

COMMIT;
