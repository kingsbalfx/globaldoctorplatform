-- GlobalDoc Connect — Registered Clinical AI Access and Fractional Token Billing
-- Run AFTER SUPABASE_FULL_REPAIR_SCHEMA.sql and server/SUPABASE_PHASE1_TO_PHASE5.sql.
-- Additive and re-runnable. Preserves existing patient and doctor token balances.
-- One successful Advanced Clinical AI response costs exactly 0.10 tokens.

BEGIN;

-- Existing patient wallet columns are integers. Convert them to fractional token precision.
ALTER TABLE public.patients
  ALTER COLUMN tokens TYPE NUMERIC(14,2)
  USING ROUND(COALESCE(tokens, 0)::NUMERIC, 2);

ALTER TABLE public.patient_tokens
  ALTER COLUMN balance TYPE NUMERIC(14,2)
  USING ROUND(COALESCE(balance, 0)::NUMERIC, 2);

ALTER TABLE public.token_transactions
  ALTER COLUMN amount TYPE NUMERIC(14,2)
  USING ROUND(COALESCE(amount, 0)::NUMERIC, 2);

-- Shared immutable usage ledger for patient wallet debits and doctor earnings debits.
CREATE TABLE IF NOT EXISTS public.health_ai_token_transactions (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('patient', 'doctor')),
  actor_id TEXT NOT NULL,
  transaction_type TEXT NOT NULL DEFAULT 'usage',
  amount NUMERIC(14,2) NOT NULL,
  balance_before NUMERIC(14,2) NOT NULL,
  balance_after NUMERIC(14,2) NOT NULL,
  description TEXT NOT NULL,
  reference TEXT NOT NULL,
  model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT health_ai_actor_request_unique UNIQUE (actor_type, actor_id, reference)
);

CREATE INDEX IF NOT EXISTS idx_health_ai_token_transactions_actor
  ON public.health_ai_token_transactions(actor_type, actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_health_ai_token_transactions_usage
  ON public.health_ai_token_transactions(actor_type, actor_id, transaction_type);

-- The API calls this SECURITY DEFINER function through the server-only Supabase service role.
-- Row locks and the conditional UPDATE prevent concurrent requests from overspending a balance.
CREATE OR REPLACE FUNCTION public.gd_charge_health_ai_tokens(
  p_actor_type TEXT,
  p_actor_id TEXT,
  p_amount NUMERIC,
  p_request_id TEXT,
  p_description TEXT DEFAULT 'Advanced Clinical AI query',
  p_model TEXT DEFAULT NULL
)
RETURNS TABLE (
  charged BOOLEAN,
  balance_after NUMERIC,
  message TEXT,
  transaction_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_balance NUMERIC(14,2) := 0;
  v_wallet_balance NUMERIC(14,2) := 0;
  v_ledger_balance NUMERIC(14,2) := 0;
  v_ledger_count BIGINT := 0;
  v_new_balance NUMERIC(14,2) := 0;
  v_transaction_id TEXT;
  v_patient_name TEXT;
  v_doctor RECORD;
  v_existing RECORD;
BEGIN
  IF COALESCE(p_actor_type, '') NOT IN ('patient', 'doctor')
    OR COALESCE(BTRIM(p_actor_id), '') = ''
    OR COALESCE(BTRIM(p_request_id), '') = ''
    OR ROUND(COALESCE(p_amount, 0), 2) <> 0.10 THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'invalid_charge_request'::TEXT, NULL::TEXT;
    RETURN;
  END IF;

  -- Server-generated request IDs make accidental replay detectable.
  SELECT h.id, h.balance_after
    INTO v_existing
    FROM public.health_ai_token_transactions h
   WHERE h.actor_type = p_actor_type
     AND h.actor_id = p_actor_id
     AND h.reference = p_request_id
   LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT FALSE, v_existing.balance_after, 'duplicate_request'::TEXT, v_existing.id;
    RETURN;
  END IF;

  v_transaction_id := 'hai-' || REPLACE(gen_random_uuid()::TEXT, '-', '');

  IF p_actor_type = 'patient' THEN
    -- Lock the registered patient record first, then the wallet row.
    SELECT p.tokens
      INTO v_balance
      FROM public.patients p
     WHERE p.id = p_actor_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'registered_patient_required'::TEXT, NULL::TEXT;
      RETURN;
    END IF;

    INSERT INTO public.patient_tokens(patient_id, balance)
    VALUES (p_actor_id, COALESCE(v_balance, 0))
    ON CONFLICT (patient_id) DO NOTHING;

    SELECT pt.balance
      INTO v_wallet_balance
      FROM public.patient_tokens pt
     WHERE pt.patient_id = p_actor_id
     FOR UPDATE;

    -- Existing transaction history is the primary ledger if it exists.
    SELECT COUNT(*), COALESCE(SUM(t.amount), 0)
      INTO v_ledger_count, v_ledger_balance
      FROM public.token_transactions t
     WHERE t.patient_id = p_actor_id;

    IF v_ledger_count > 0 THEN
      v_balance := GREATEST(0, ROUND(v_ledger_balance, 2));
    ELSE
      v_balance := GREATEST(COALESCE(v_balance, 0), COALESCE(v_wallet_balance, 0));
      IF v_balance > 0 THEN
        INSERT INTO public.token_transactions(
          id, patient_id, transaction_type, amount, description, reference, metadata, created_at
        ) VALUES (
          'txn-' || REPLACE(gen_random_uuid()::TEXT, '-', ''),
          p_actor_id,
          'opening_balance',
          v_balance,
          'Legacy wallet opening balance before Clinical AI usage billing',
          'clinical-ai-opening-' || p_actor_id,
          jsonb_build_object('source', 'health_ai_fractional_token_migration'),
          NOW()
        );
      END IF;
    END IF;

    IF v_balance < p_amount THEN
      RETURN QUERY SELECT FALSE, ROUND(v_balance, 2), 'insufficient_tokens'::TEXT, NULL::TEXT;
      RETURN;
    END IF;

    v_new_balance := ROUND(v_balance - p_amount, 2);

    UPDATE public.patient_tokens
       SET balance = v_new_balance,
           updated_at = NOW()
     WHERE patient_id = p_actor_id;

    UPDATE public.patients
       SET tokens = v_new_balance
     WHERE id = p_actor_id;

    INSERT INTO public.token_transactions(
      id, patient_id, transaction_type, amount, description, reference, metadata, created_at
    ) VALUES (
      'txn-' || REPLACE(gen_random_uuid()::TEXT, '-', ''),
      p_actor_id,
      'use',
      -p_amount,
      COALESCE(NULLIF(p_description, ''), 'Advanced Clinical AI query'),
      p_request_id,
      jsonb_build_object('source', 'health_ai', 'model', p_model, 'charge', p_amount),
      NOW()
    );

  ELSE
    -- Doctor balance comes from accumulated, withdrawable consultation earnings.
    SELECT d.earnings_tokens, d.account_status, d.verified, d.license_verified,
           d.license_number, d.license_expiry
      INTO v_doctor
      FROM public.doctors d
     WHERE d.id = p_actor_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'registered_doctor_required'::TEXT, NULL::TEXT;
      RETURN;
    END IF;

    IF LOWER(COALESCE(v_doctor.account_status, 'active')) NOT IN ('active', 'approved', 'verified')
      OR COALESCE(v_doctor.verified, FALSE) IS NOT TRUE
      OR COALESCE(v_doctor.license_verified, FALSE) IS NOT TRUE
      OR COALESCE(BTRIM(v_doctor.license_number), '') = ''
      OR (v_doctor.license_expiry IS NOT NULL AND v_doctor.license_expiry < CURRENT_DATE) THEN
      RETURN QUERY SELECT FALSE, ROUND(COALESCE(v_doctor.earnings_tokens, 0), 2),
        'verified_active_doctor_required'::TEXT, NULL::TEXT;
      RETURN;
    END IF;

    v_balance := GREATEST(0, ROUND(COALESCE(v_doctor.earnings_tokens, 0), 2));
    IF v_balance < p_amount THEN
      RETURN QUERY SELECT FALSE, v_balance, 'insufficient_tokens'::TEXT, NULL::TEXT;
      RETURN;
    END IF;

    v_new_balance := ROUND(v_balance - p_amount, 2);

    UPDATE public.doctors
       SET earnings_tokens = v_new_balance
     WHERE id = p_actor_id;
  END IF;

  INSERT INTO public.health_ai_token_transactions(
    id, actor_type, actor_id, transaction_type, amount,
    balance_before, balance_after, description, reference, model, created_at
  ) VALUES (
    v_transaction_id,
    p_actor_type,
    p_actor_id,
    'usage',
    -p_amount,
    v_balance,
    v_new_balance,
    COALESCE(NULLIF(p_description, ''), 'Advanced Clinical AI query'),
    p_request_id,
    p_model,
    NOW()
  );

  RETURN QUERY SELECT TRUE, v_new_balance, 'charged'::TEXT, v_transaction_id;
END;
$$;

-- The usage ledger is private: only the server service role may read or write it.
ALTER TABLE public.health_ai_token_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.health_ai_token_transactions FROM PUBLIC;
REVOKE ALL ON TABLE public.health_ai_token_transactions FROM anon;
REVOKE ALL ON TABLE public.health_ai_token_transactions FROM authenticated;
GRANT ALL ON TABLE public.health_ai_token_transactions TO service_role;

REVOKE ALL ON FUNCTION public.gd_charge_health_ai_tokens(TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gd_charge_health_ai_tokens(TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.gd_charge_health_ai_tokens(TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.gd_charge_health_ai_tokens(TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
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
VALUES ('health-ai-token-billing') ON CONFLICT (migration_id) DO NOTHING;
