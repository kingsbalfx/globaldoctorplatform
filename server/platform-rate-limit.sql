-- Shared API rate limits for serverless instances.
-- Apply after the core schema. Only the service role can access the ledger or RPC.

CREATE TABLE IF NOT EXISTS public.gd_schema_migrations (
  migration_id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_sha256 TEXT,
  applied_by TEXT NOT NULL DEFAULT current_user
);

CREATE TABLE IF NOT EXISTS public.gd_api_rate_limit_windows (
  bucket_key TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gd_api_rate_limit_windows_updated_idx
  ON public.gd_api_rate_limit_windows (updated_at);

ALTER TABLE public.gd_api_rate_limit_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.gd_api_rate_limit_windows FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_api_rate_limit_windows TO service_role;

CREATE OR REPLACE FUNCTION public.gd_consume_api_rate_limit(
  p_bucket_key TEXT,
  p_limit INTEGER,
  p_window_seconds INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_count INTEGER;
BEGIN
  IF p_bucket_key IS NULL OR length(p_bucket_key) < 12 OR length(p_bucket_key) > 240
     OR p_limit < 1 OR p_limit > 10000 OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Invalid rate limit arguments';
  END IF;

  INSERT INTO public.gd_api_rate_limit_windows AS current_window
    (bucket_key, window_started_at, request_count, updated_at)
  VALUES (p_bucket_key, v_now, 1, v_now)
  ON CONFLICT (bucket_key) DO UPDATE SET
    window_started_at = CASE
      WHEN current_window.window_started_at <= v_now - make_interval(secs => p_window_seconds)
        THEN v_now
      ELSE current_window.window_started_at
    END,
    request_count = CASE
      WHEN current_window.window_started_at <= v_now - make_interval(secs => p_window_seconds)
        THEN 1
      ELSE current_window.request_count + 1
    END,
    updated_at = v_now
  RETURNING request_count INTO v_count;

  IF mod(hashtext(p_bucket_key)::BIGINT, 128) = 0 THEN
    DELETE FROM public.gd_api_rate_limit_windows
      WHERE updated_at < v_now - INTERVAL '1 day';
  END IF;

  RETURN v_count <= p_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.gd_consume_api_rate_limit(TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_consume_api_rate_limit(TEXT, INTEGER, INTEGER)
  TO service_role;

INSERT INTO public.gd_schema_migrations (migration_id)
VALUES ('platform-shared-rate-limits') ON CONFLICT (migration_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
