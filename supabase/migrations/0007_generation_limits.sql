-- Atomic per-user Era Card generation quota.
-- One reservation is a distinct track + prompt fingerprint in a rolling 24h window.
-- The fingerprint is computed server-side; raw prompt or memory text is never stored.
BEGIN;

CREATE TABLE IF NOT EXISTS public.card_generation_reservations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  track_key text NOT NULL CHECK (char_length(track_key) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, track_key)
);

CREATE INDEX IF NOT EXISTS card_generation_reservations_user_created_idx
  ON public.card_generation_reservations (user_id, created_at DESC);

ALTER TABLE public.card_generation_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.card_generation_reservations FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.reserve_card_generation(p_track_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_created_at timestamptz;
  v_count integer;
BEGIN
  IF v_user_id IS NULL OR p_track_key IS NULL
     OR char_length(p_track_key) < 1 OR char_length(p_track_key) > 200 THEN
    RETURN false;
  END IF;

  -- Serialize quota decisions for one user to prevent concurrent overbooking.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  DELETE FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND created_at < now() - interval '24 hours';

  SELECT created_at INTO v_created_at
    FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND track_key = p_track_key;
  IF v_created_at IS NOT NULL AND v_created_at >= now() - interval '24 hours' THEN
    RETURN true;
  END IF;

  SELECT count(*) INTO v_count
    FROM public.card_generation_reservations
   WHERE user_id = v_user_id AND created_at >= now() - interval '24 hours';
  IF v_count >= 20 THEN RETURN false; END IF;

  INSERT INTO public.card_generation_reservations (user_id, track_key, created_at)
  VALUES (v_user_id, p_track_key, now())
  ON CONFLICT (user_id, track_key)
  DO UPDATE SET created_at = EXCLUDED.created_at;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_card_generation(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_card_generation(text) TO authenticated;

COMMIT;
