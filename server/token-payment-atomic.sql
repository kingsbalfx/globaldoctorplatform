-- Atomic, idempotent token purchases and prepaid subscription plan credits.
-- Apply after SUPABASE_FULL_REPAIR_SCHEMA.sql and before enabling token checkout.

BEGIN;

CREATE TABLE IF NOT EXISTS public.gd_token_payment_receipts (
  payment_id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  payment_reference TEXT NOT NULL UNIQUE,
  payment_type TEXT NOT NULL CHECK (payment_type IN ('token_purchase', 'subscription')),
  tokens_added INTEGER NOT NULL CHECK (tokens_added > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.gd_admin_token_credit_receipts (
  credit_id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  admin_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS amount_usd NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS price NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS tokens_included INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_id TEXT;

UPDATE public.subscriptions
   SET started_at = COALESCE(started_at, created_at, now()),
       amount_usd = COALESCE(amount_usd, price, 0),
       price = COALESCE(price, amount_usd, 0),
       tokens_included = CASE
         WHEN plan = 'monthly' AND tokens_included = 0 THEN 500
         WHEN plan = 'yearly' AND tokens_included = 0 THEN 6000
         ELSE tokens_included
       END,
       expires_at = COALESCE(
         expires_at,
         COALESCE(started_at, created_at, now()) + CASE
           WHEN plan = 'monthly' THEN INTERVAL '30 days'
           WHEN plan = 'yearly' THEN INTERVAL '365 days'
           ELSE INTERVAL '0 days'
         END
       )
 WHERE TRUE;

ALTER TABLE public.subscriptions
  ALTER COLUMN started_at SET DEFAULT now(),
  ALTER COLUMN started_at SET NOT NULL,
  ALTER COLUMN amount_usd SET DEFAULT 0,
  ALTER COLUMN amount_usd SET NOT NULL,
  ALTER COLUMN price SET DEFAULT 0,
  ALTER COLUMN price SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_patient_active_expiry
  ON public.subscriptions(patient_id, status, expires_at);

ALTER TABLE public.gd_token_payment_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.gd_token_payment_receipts FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_token_payment_receipts TO service_role;
ALTER TABLE public.gd_admin_token_credit_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.gd_admin_token_credit_receipts FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_admin_token_credit_receipts TO service_role;

CREATE OR REPLACE FUNCTION public.gd_admin_credit_patient_tokens(
  p_credit_id TEXT,
  p_patient_id TEXT,
  p_amount INTEGER,
  p_admin_id TEXT,
  p_reason TEXT
)
RETURNS TABLE (
  credited BOOLEAN,
  balance_after NUMERIC,
  message TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_receipt public.gd_admin_token_credit_receipts%ROWTYPE;
  v_patient_balance NUMERIC(14,2);
  v_wallet_balance NUMERIC(14,2);
  v_ledger_balance NUMERIC(14,2);
  v_new_balance NUMERIC(14,2);
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF COALESCE(BTRIM(p_credit_id), '') = '' OR LENGTH(p_credit_id) > 128
     OR COALESCE(BTRIM(p_patient_id), '') = ''
     OR p_amount IS NULL OR p_amount < 1 OR p_amount > 1000000
     OR COALESCE(BTRIM(p_admin_id), '') = ''
     OR LENGTH(COALESCE(p_reason, '')) < 8 OR LENGTH(COALESCE(p_reason, '')) > 500 THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'invalid_admin_token_credit_request'::TEXT;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_credit_id, 0));
  SELECT * INTO v_receipt
    FROM public.gd_admin_token_credit_receipts r
   WHERE r.credit_id = p_credit_id;
  IF FOUND THEN
    IF v_receipt.patient_id IS DISTINCT FROM p_patient_id
       OR v_receipt.amount IS DISTINCT FROM p_amount
       OR v_receipt.admin_id IS DISTINCT FROM p_admin_id
       OR v_receipt.reason IS DISTINCT FROM p_reason THEN
      RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'admin_credit_idempotency_key_mismatch'::TEXT;
      RETURN;
    END IF;
    SELECT COALESCE(p.tokens, 0)::NUMERIC(14,2) INTO v_patient_balance
      FROM public.patients p WHERE p.id = p_patient_id;
    RETURN QUERY SELECT FALSE, v_patient_balance, 'admin_credit_already_recorded'::TEXT;
    RETURN;
  END IF;

  SELECT COALESCE(p.tokens, 0)::NUMERIC(14,2)
    INTO v_patient_balance
    FROM public.patients p
   WHERE p.id = p_patient_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'patient_not_found'::TEXT;
    RETURN;
  END IF;

  INSERT INTO public.patient_tokens(patient_id, balance, updated_at)
  VALUES (p_patient_id, v_patient_balance, v_now)
  ON CONFLICT (patient_id) DO NOTHING;

  SELECT COALESCE(pt.balance, 0)::NUMERIC(14,2)
    INTO v_wallet_balance
    FROM public.patient_tokens pt
   WHERE pt.patient_id = p_patient_id
   FOR UPDATE;

  SELECT COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)
    INTO v_ledger_balance
    FROM public.token_transactions t
   WHERE t.patient_id = p_patient_id;

  v_new_balance := GREATEST(v_patient_balance, v_wallet_balance, v_ledger_balance, 0) + p_amount;
  INSERT INTO public.gd_admin_token_credit_receipts(credit_id, patient_id, amount, admin_id, reason, created_at)
  VALUES (p_credit_id, p_patient_id, p_amount, p_admin_id, p_reason, v_now);

  UPDATE public.patients
     SET tokens = v_new_balance,
         updated_at = v_now
   WHERE id = p_patient_id;

  INSERT INTO public.patient_tokens(patient_id, balance, updated_at)
  VALUES (p_patient_id, v_new_balance, v_now)
  ON CONFLICT (patient_id) DO UPDATE
    SET balance = EXCLUDED.balance,
        updated_at = EXCLUDED.updated_at;

  INSERT INTO public.token_transactions(
    id, patient_id, transaction_type, amount, description, reference, metadata, created_at
  ) VALUES (
    'admin-credit-' || p_credit_id,
    p_patient_id,
    'admin_credit',
    p_amount,
    'Administrator credit: ' || BTRIM(p_reason),
    'admin-credit-' || p_credit_id,
    jsonb_build_object('administrator', p_admin_id, 'reason', BTRIM(p_reason)),
    v_now
  );

  RETURN QUERY SELECT TRUE, v_new_balance, 'admin_credit_recorded'::TEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.gd_admin_credit_patient_tokens(TEXT, TEXT, INTEGER, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_admin_credit_patient_tokens(TEXT, TEXT, INTEGER, TEXT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.gd_credit_verified_token_payment(
  p_payment_id TEXT,
  p_patient_id TEXT,
  p_payment_reference TEXT,
  p_payment_type TEXT,
  p_tokens INTEGER,
  p_amount_usd NUMERIC(12,2),
  p_plan TEXT DEFAULT NULL,
  p_duration_days INTEGER DEFAULT 0
)
RETURNS TABLE (
  credited BOOLEAN,
  balance_after NUMERIC,
  message TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_metadata JSONB;
  v_expected_tokens INTEGER;
  v_expected_amount NUMERIC(12,2);
  v_expected_kora_amount NUMERIC(14,2);
  v_expected_kora_currency TEXT;
  v_patient_balance NUMERIC(14,2) := 0;
  v_wallet_balance NUMERIC(14,2) := 0;
  v_ledger_balance NUMERIC(14,2) := 0;
  v_new_balance NUMERIC(14,2) := 0;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_expires_at TIMESTAMPTZ;
  v_subscription_id TEXT;
  v_receipt public.gd_token_payment_receipts%ROWTYPE;
  v_amount_ngn INTEGER := 0;
  v_doctors_pool_ngn INTEGER := 0;
  v_admin_ngn INTEGER := 0;
  v_exchange_rate NUMERIC;
BEGIN
  IF COALESCE(BTRIM(p_payment_id), '') = ''
     OR COALESCE(BTRIM(p_patient_id), '') = ''
     OR COALESCE(BTRIM(p_payment_reference), '') = ''
     OR COALESCE(p_payment_type, '') NOT IN ('token_purchase', 'subscription')
     OR p_tokens IS NULL OR p_tokens < 1
     OR p_amount_usd IS NULL OR p_amount_usd <= 0 THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'invalid_payment_credit_request'::TEXT;
    RETURN;
  END IF;

  SELECT * INTO v_receipt
    FROM public.gd_token_payment_receipts r
   WHERE r.payment_id = p_payment_id
      OR r.payment_reference = p_payment_reference
   LIMIT 1;
  IF FOUND THEN
    IF v_receipt.patient_id IS DISTINCT FROM p_patient_id
       OR v_receipt.payment_reference IS DISTINCT FROM p_payment_reference
       OR v_receipt.payment_type IS DISTINCT FROM p_payment_type THEN
      RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'payment_receipt_mismatch'::TEXT;
      RETURN;
    END IF;
    SELECT COALESCE(p.tokens, 0)::NUMERIC(14,2) INTO v_patient_balance
      FROM public.patients p WHERE p.id = p_patient_id;
    RETURN QUERY SELECT FALSE, v_patient_balance, 'payment_already_credited'::TEXT;
    RETURN;
  END IF;

  SELECT * INTO v_payment
    FROM public.payments p
   WHERE p.id = p_payment_id
   FOR UPDATE;
  IF NOT FOUND
     OR v_payment.patient_id IS DISTINCT FROM p_patient_id
     OR v_payment.reference IS DISTINCT FROM p_payment_reference THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'payment_record_mismatch'::TEXT;
    RETURN;
  END IF;

  -- Recheck after locking the payment row. Another verification may have
  -- inserted the receipt while this call waited for the lock.
  SELECT * INTO v_receipt
    FROM public.gd_token_payment_receipts r
   WHERE r.payment_id = p_payment_id
      OR r.payment_reference = p_payment_reference
   LIMIT 1;
  IF FOUND THEN
    IF v_receipt.patient_id IS DISTINCT FROM p_patient_id
       OR v_receipt.payment_reference IS DISTINCT FROM p_payment_reference
       OR v_receipt.payment_type IS DISTINCT FROM p_payment_type THEN
      RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'payment_receipt_mismatch'::TEXT;
      RETURN;
    END IF;
    SELECT COALESCE(p.tokens, 0)::NUMERIC(14,2) INTO v_patient_balance
      FROM public.patients p WHERE p.id = p_patient_id;
    RETURN QUERY SELECT FALSE, v_patient_balance, 'payment_already_processed'::TEXT;
    RETURN;
  END IF;

  v_metadata := COALESCE(v_payment.metadata, '{}'::JSONB);
  IF p_payment_type = 'token_purchase' THEN
    v_expected_tokens := NULLIF(v_metadata ->> 'tokensExpected', '')::INTEGER;
  ELSE
    v_expected_tokens := NULLIF(v_metadata ->> 'tokensIncluded', '')::INTEGER;
  END IF;
  v_expected_amount := NULLIF(v_metadata ->> 'amountUSD', '')::NUMERIC(12,2);
  v_expected_kora_amount := NULLIF(v_metadata ->> 'koraAmount', '')::NUMERIC(14,2);
  v_expected_kora_currency := UPPER(COALESCE(v_metadata ->> 'koraCurrency', ''));

  IF COALESCE(v_metadata ->> 'purpose', '') <> p_payment_type
     OR v_expected_tokens IS DISTINCT FROM p_tokens
     OR v_expected_amount IS DISTINCT FROM p_amount_usd
     OR v_expected_kora_amount IS DISTINCT FROM v_payment.amount
     OR v_expected_kora_currency NOT IN ('NGN', 'USD')
     OR v_expected_kora_currency IS DISTINCT FROM UPPER(COALESCE(v_payment.currency, '')) THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'payment_metadata_mismatch'::TEXT;
    RETURN;
  END IF;

  IF p_payment_type = 'subscription'
     AND (COALESCE(p_plan, '') NOT IN ('monthly', 'yearly')
       OR COALESCE(v_metadata ->> 'plan', '') <> p_plan
       OR NOT (
         (p_plan = 'monthly' AND p_duration_days = 30 AND p_tokens = 500 AND p_amount_usd = 50)
         OR (p_plan = 'yearly' AND p_duration_days = 365 AND p_tokens = 6000 AND p_amount_usd = 500)
       )) THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'subscription_plan_mismatch'::TEXT;
    RETURN;
  END IF;

  SELECT COALESCE(p.tokens, 0)::NUMERIC(14,2)
    INTO v_patient_balance
    FROM public.patients p
   WHERE p.id = p_patient_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'patient_not_found'::TEXT;
    RETURN;
  END IF;

  INSERT INTO public.patient_tokens(patient_id, balance, updated_at)
  VALUES (p_patient_id, v_patient_balance, v_now)
  ON CONFLICT (patient_id) DO NOTHING;

  SELECT COALESCE(pt.balance, 0)::NUMERIC(14,2)
    INTO v_wallet_balance
    FROM public.patient_tokens pt
   WHERE pt.patient_id = p_patient_id
   FOR UPDATE;

  SELECT COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)
    INTO v_ledger_balance
    FROM public.token_transactions t
   WHERE t.patient_id = p_patient_id;

  v_new_balance := GREATEST(v_patient_balance, v_wallet_balance, v_ledger_balance, 0) + p_tokens;

  INSERT INTO public.gd_token_payment_receipts(
    payment_id, patient_id, payment_reference, payment_type, tokens_added, created_at
  ) VALUES (
    p_payment_id, p_patient_id, p_payment_reference, p_payment_type, p_tokens, v_now
  );

  UPDATE public.patients
     SET tokens = v_new_balance,
         updated_at = v_now
   WHERE id = p_patient_id;

  INSERT INTO public.patient_tokens(patient_id, balance, updated_at)
  VALUES (p_patient_id, v_new_balance, v_now)
  ON CONFLICT (patient_id) DO UPDATE
    SET balance = EXCLUDED.balance,
        updated_at = EXCLUDED.updated_at;

  INSERT INTO public.token_transactions(
    id, patient_id, transaction_type, amount, description, reference, metadata, created_at
  ) VALUES (
    'payment-credit-' || p_payment_id,
    p_patient_id,
    CASE WHEN p_payment_type = 'token_purchase' THEN 'purchase' ELSE 'subscription' END,
    p_tokens,
    CASE WHEN p_payment_type = 'subscription'
      THEN 'Prepaid ' || p_plan || ' subscription token credit'
      ELSE 'Verified token purchase credit'
    END,
    p_payment_reference,
    jsonb_build_object('paymentId', p_payment_id, 'purpose', p_payment_type, 'plan', p_plan),
    v_now
  );

  IF p_payment_type = 'subscription' THEN
    SELECT s.id, GREATEST(COALESCE(s.expires_at, v_now), v_now)
      INTO v_subscription_id, v_expires_at
      FROM public.subscriptions s
     WHERE s.patient_id = p_patient_id
       AND s.status = 'active'
       AND (s.expires_at IS NULL OR s.expires_at > v_now)
     ORDER BY s.expires_at DESC NULLS LAST, s.started_at DESC NULLS LAST
     LIMIT 1
     FOR UPDATE;

    v_expires_at := COALESCE(v_expires_at, v_now) + make_interval(days => p_duration_days);
    IF v_subscription_id IS NULL THEN
      v_subscription_id := 'sub-' || p_payment_id;
      INSERT INTO public.subscriptions(
        id, patient_id, plan, amount_usd, price, status, started_at, created_at,
        tokens_included, expires_at, payment_id
      ) VALUES (
        v_subscription_id, p_patient_id, p_plan, p_amount_usd, p_amount_usd, 'active', v_now, v_now,
        p_tokens, v_expires_at, p_payment_id
      );
    ELSE
      UPDATE public.subscriptions
         SET plan = p_plan,
             amount_usd = p_amount_usd,
             price = p_amount_usd,
             tokens_included = COALESCE(tokens_included, 0) + p_tokens,
             expires_at = v_expires_at,
             payment_id = p_payment_id
       WHERE id = v_subscription_id;
    END IF;
  ELSE
    IF UPPER(COALESCE(v_payment.currency, '')) = 'NGN' THEN
      v_amount_ngn := ROUND(v_payment.amount)::INTEGER;
    ELSIF UPPER(COALESCE(v_payment.currency, '')) = 'USD' THEN
      v_exchange_rate := NULLIF(v_metadata ->> 'exchangeRate', '')::NUMERIC;
      IF v_exchange_rate IS NULL OR v_exchange_rate <= 0 THEN
        RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'payment_exchange_rate_missing'::TEXT;
        RETURN;
      END IF;
      v_amount_ngn := ROUND(p_amount_usd * v_exchange_rate)::INTEGER;
    ELSE
      RETURN QUERY SELECT FALSE, NULL::NUMERIC, 'payment_currency_unsupported'::TEXT;
      RETURN;
    END IF;
    v_doctors_pool_ngn := ROUND(v_amount_ngn * 0.50)::INTEGER;
    v_admin_ngn := ROUND(v_amount_ngn * 0.40)::INTEGER;
    INSERT INTO public.token_revenue_splits(
      id, payment_id, patient_id, amount_ngn, doctors_pool_ngn, admin_ngn,
      company_ngn, status, metadata, created_at
    ) VALUES (
      'token-split-' || p_payment_id,
      p_payment_id,
      p_patient_id,
      v_amount_ngn,
      v_doctors_pool_ngn,
      v_admin_ngn,
      v_amount_ngn - v_doctors_pool_ngn - v_admin_ngn,
      'pending_distribution',
      jsonb_build_object(
        'source', 'verified_token_purchase',
        'rule', '50% doctors pool, 40% admin/management, 10% platform',
        'tokensExpected', p_tokens
      ),
      v_now
    );
  END IF;

  UPDATE public.payments SET status = 'success' WHERE id = p_payment_id;
  RETURN QUERY SELECT TRUE, v_new_balance, 'payment_credited'::TEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.gd_credit_verified_token_payment(TEXT, TEXT, TEXT, TEXT, INTEGER, NUMERIC, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_credit_verified_token_payment(TEXT, TEXT, TEXT, TEXT, INTEGER, NUMERIC, TEXT, INTEGER)
  TO service_role;

INSERT INTO public.gd_schema_migrations (migration_id)
VALUES ('token-payment-atomic') ON CONFLICT (migration_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;
