-- Phase 6: opt-in campaign delivery and auditable clinical medication screening.
-- All tables remain server-only; no anon/authenticated policies or table grants are added.

CREATE TABLE IF NOT EXISTS public.gd_campaign_channel_consents (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('patient', 'doctor')),
  actor_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
  consent_given BOOLEAN NOT NULL DEFAULT FALSE,
  consent_version TEXT NOT NULL,
  source TEXT NOT NULL,
  withdrawn_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (actor_type, actor_id, channel)
);

CREATE INDEX IF NOT EXISTS gd_campaign_channel_consent_active_idx
  ON public.gd_campaign_channel_consents(actor_type, channel, consent_given, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.gd_campaign_deliveries (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES public.gd_health_campaigns(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('patient', 'doctor')),
  actor_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
  recipient_hash TEXT,
  provider_message_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  next_attempt_at TIMESTAMPTZ,
  provider_status TEXT,
  receipt_at TIMESTAMPTZ,
  last_error_code TEXT,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, actor_type, actor_id, channel)
);

ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE public.doctors_auth ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE public.gd_campaign_deliveries ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 5;
ALTER TABLE public.gd_campaign_deliveries ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
ALTER TABLE public.gd_campaign_deliveries ADD COLUMN IF NOT EXISTS provider_status TEXT;
ALTER TABLE public.gd_campaign_deliveries ADD COLUMN IF NOT EXISTS receipt_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS gd_campaign_deliveries_queue_idx
  ON public.gd_campaign_deliveries(campaign_id, channel, status, next_attempt_at, created_at);

CREATE TABLE IF NOT EXISTS public.gd_campaign_suppressions (
  id TEXT PRIMARY KEY DEFAULT ('suppression-' || gen_random_uuid()::TEXT),
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
  recipient_hash TEXT NOT NULL,
  source TEXT NOT NULL,
  keyword TEXT,
  suppressed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel, recipient_hash)
);
CREATE INDEX IF NOT EXISTS gd_campaign_suppressions_lookup_idx
  ON public.gd_campaign_suppressions(channel, recipient_hash);

ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS drugbank_product_concept_id TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS drugbank_id TEXT;

CREATE TABLE IF NOT EXISTS public.gd_medication_screening_audits (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES public.medication_orders(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  screening_status TEXT NOT NULL CHECK (screening_status = 'complete'),
  ddi_provider TEXT NOT NULL,
  ddi_dataset_version TEXT,
  dose_provider TEXT NOT NULL,
  dose_dataset_version TEXT NOT NULL,
  input_sha256 TEXT NOT NULL,
  alerts JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS gd_medication_screening_patient_idx
  ON public.gd_medication_screening_audits(patient_id, created_at DESC);

ALTER TABLE public.gd_campaign_channel_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_campaign_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_campaign_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_medication_screening_audits ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.gd_campaign_channel_consents FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.gd_campaign_deliveries FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.gd_campaign_suppressions FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.gd_medication_screening_audits FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_campaign_channel_consents TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.gd_campaign_deliveries TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.gd_campaign_suppressions TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.gd_medication_screening_audits TO service_role;

CREATE OR REPLACE FUNCTION public.gd_claim_campaign_delivery(p_delivery_id TEXT)
RETURNS SETOF public.gd_campaign_deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_campaign_claim$
BEGIN
  RETURN QUERY
  UPDATE public.gd_campaign_deliveries AS delivery
  SET status = 'sending',
      attempts = delivery.attempts + 1,
      next_attempt_at = NULL,
      updated_at = NOW()
  WHERE delivery.id = p_delivery_id
    AND delivery.status = 'queued'
    AND delivery.attempts < delivery.max_attempts
    AND (delivery.next_attempt_at IS NULL OR delivery.next_attempt_at <= NOW())
  RETURNING delivery.*;
END;
$gdc_campaign_claim$;

REVOKE ALL ON FUNCTION public.gd_claim_campaign_delivery(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_claim_campaign_delivery(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.gd_create_medication_order_bundle_with_screening(
  p_order JSONB,
  p_items JSONB,
  p_checks JSONB,
  p_passport_event JSONB,
  p_screening_audit JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_medication_screened_bundle$
DECLARE
  v_order public.medication_orders%ROWTYPE;
  v_items JSONB;
  v_checks JSONB;
  v_audit public.gd_medication_screening_audits%ROWTYPE;
BEGIN
  IF p_order IS NULL OR jsonb_typeof(p_order) <> 'object'
     OR p_screening_audit IS NULL OR jsonb_typeof(p_screening_audit) <> 'object' THEN
    RAISE EXCEPTION 'Medication order and completed clinical screening audit are required.';
  END IF;
  IF COALESCE(p_order->>'status', '') <> 'draft'
     OR COALESCE(p_screening_audit->>'screening_status', '') <> 'complete' THEN
    RAISE EXCEPTION 'Only screened unsigned medication drafts can be saved.';
  END IF;
  IF p_order->>'patient_id' IS DISTINCT FROM p_screening_audit->>'patient_id'
     OR p_order->>'doctor_id' IS DISTINCT FROM p_screening_audit->>'doctor_id' THEN
    RAISE EXCEPTION 'Medication screening audit does not match the order owner.';
  END IF;
  IF jsonb_typeof(COALESCE(p_items, '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_checks, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Medication items and safety checks must be arrays.';
  END IF;

  INSERT INTO public.medication_orders
  SELECT * FROM jsonb_populate_record(NULL::public.medication_orders, p_order)
  RETURNING * INTO v_order;

  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) > 0 THEN
    INSERT INTO public.medication_order_items
    SELECT * FROM jsonb_populate_recordset(NULL::public.medication_order_items, p_items);
  END IF;
  IF jsonb_array_length(COALESCE(p_checks, '[]'::jsonb)) > 0 THEN
    INSERT INTO public.medication_order_checks
    SELECT * FROM jsonb_populate_recordset(NULL::public.medication_order_checks, p_checks);
  END IF;
  IF p_passport_event IS NOT NULL THEN
    INSERT INTO public.health_passport_events
    SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);
  END IF;

  INSERT INTO public.gd_medication_screening_audits
  SELECT * FROM jsonb_populate_record(NULL::public.gd_medication_screening_audits, p_screening_audit)
  RETURNING * INTO v_audit;

  SELECT COALESCE(jsonb_agg(to_jsonb(item) ORDER BY item.created_at), '[]'::jsonb)
  INTO v_items FROM public.medication_order_items AS item WHERE item.order_id = v_order.id;
  SELECT COALESCE(jsonb_agg(to_jsonb(check_row) ORDER BY check_row.created_at), '[]'::jsonb)
  INTO v_checks FROM public.medication_order_checks AS check_row WHERE check_row.order_id = v_order.id;

  RETURN jsonb_build_object(
    'medicationOrder', to_jsonb(v_order),
    'items', COALESCE(v_items, '[]'::jsonb),
    'safetyChecks', COALESCE(v_checks, '[]'::jsonb),
    'screeningAudit', to_jsonb(v_audit)
  );
END;
$gdc_medication_screened_bundle$;

REVOKE ALL ON FUNCTION public.gd_create_medication_order_bundle_with_screening(JSONB, JSONB, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_create_medication_order_bundle_with_screening(JSONB, JSONB, JSONB, JSONB, JSONB)
  TO service_role;

NOTIFY pgrst, 'reload schema';
CREATE TABLE IF NOT EXISTS public.gd_schema_migrations (
  migration_id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_sha256 TEXT,
  applied_by TEXT NOT NULL DEFAULT current_user
);
ALTER TABLE public.gd_schema_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.gd_schema_migrations FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_schema_migrations TO service_role;

INSERT INTO public.gd_schema_migrations (migration_id)
VALUES ('phase6-campaign-medication-safety') ON CONFLICT (migration_id) DO NOTHING;
