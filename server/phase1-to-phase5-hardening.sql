-- GlobalDoc Connect: cross-phase clinical integrity and security hardening
-- Apply AFTER server/SUPABASE_PHASE1_TO_PHASE5.sql.
-- This migration is additive and safe to re-run. All privileged writes are performed
-- by server APIs using SUPABASE_SERVICE_ROLE_KEY. No browser role receives table access.

-- Phase 1-3 clinical and facility records are API-only. RLS with no anon/authenticated
-- policies blocks direct browser access; the service-role API remains the sole access path.
DO $gdc_rls$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'patient_consents',
    'clinical_triage_events',
    'patient_care_plans',
    'care_plan_tasks',
    'clinical_soap_notes',
    'health_passport_events',
    'advanced_audit_events',
    'medication_orders',
    'medication_order_items',
    'medication_order_checks',
    'order_verifications',
    'lab_results',
    'consultation_summaries',
    'phc_patients',
    'facility_queue_entries',
    'facility_referrals',
    'pharmacy_dispense_records',
    'lab_workflow_orders',
    'gd_consent_history',
    'gd_assistant_intakes',
    'gd_staff_summaries',
    'gd_safety_reviews',
    'gd_population_tasks',
    'gd_population_programs',
    'gd_health_campaigns',
    'gd_population_stock',
    'gd_population_metrics',
    'gd_file_access_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', v_table);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', v_table);
  END LOOP;
END;
$gdc_rls$;

-- Legacy views must run with the caller's privileges and respect base-table RLS.
ALTER VIEW public.consultation_ng SET (security_invoker = true);
ALTER VIEW public.vital_parameters_summary SET (security_invoker = true);
REVOKE ALL ON TABLE public.consultation_ng FROM anon, authenticated;
REVOKE ALL ON TABLE public.vital_parameters_summary FROM anon, authenticated;
GRANT SELECT ON TABLE public.consultation_ng, public.vital_parameters_summary TO service_role;

-- Pin existing utility-function lookup paths; check_password also needs pgcrypto's extensions schema.
ALTER FUNCTION public.check_password(TEXT, TEXT) SET search_path = pg_catalog, public, extensions;
ALTER FUNCTION public.set_updated_at() SET search_path = pg_catalog, public, extensions;
ALTER FUNCTION public.update_health_os_updated_at() SET search_path = pg_catalog, public, extensions;
ALTER FUNCTION public.update_phase3_updated_at() SET search_path = pg_catalog, public, extensions;


-- Keep consent state and its patient-visible history in one transaction.
CREATE OR REPLACE FUNCTION public.gd_record_patient_consents(
  p_consents JSONB,
  p_consent_history JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_consents$
DECLARE
  v_consents JSONB;
  v_history JSONB;
BEGIN
  IF jsonb_typeof(COALESCE(p_consents, '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_consent_history, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_consents, '[]'::jsonb)) = 0
     OR jsonb_array_length(COALESCE(p_consents, '[]'::jsonb)) <> jsonb_array_length(COALESCE(p_consent_history, '[]'::jsonb)) THEN
    RAISE EXCEPTION 'Consent records and consent history must be non-empty arrays of equal length.';
  END IF;

  INSERT INTO public.patient_consents
  SELECT * FROM jsonb_populate_recordset(NULL::public.patient_consents, p_consents);

  INSERT INTO public.gd_consent_history
  SELECT * FROM jsonb_populate_recordset(NULL::public.gd_consent_history, p_consent_history);

  SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC), '[]'::jsonb)
  INTO v_consents
  FROM public.patient_consents c
  WHERE c.id IN (SELECT value->>'id' FROM jsonb_array_elements(p_consents));

  SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.created_at DESC), '[]'::jsonb)
  INTO v_history
  FROM public.gd_consent_history h
  WHERE h.id IN (SELECT value->>'id' FROM jsonb_array_elements(p_consent_history));

  RETURN jsonb_build_object('consents', v_consents, 'consentHistory', v_history);
END;
$gdc_consents$;

-- Phase 1 care plan + Phase 4 operational follow-up + Health Passport event are atomic.
CREATE OR REPLACE FUNCTION public.gd_create_care_plan_bundle(
  p_plan JSONB,
  p_tasks JSONB,
  p_population_tasks JSONB,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_care_plan$
DECLARE
  v_plan public.patient_care_plans%ROWTYPE;
  v_tasks JSONB;
  v_population_count INTEGER;
BEGIN
  IF p_plan IS NULL OR jsonb_typeof(p_plan) <> 'object' THEN
    RAISE EXCEPTION 'A care plan record is required.';
  END IF;
  IF jsonb_typeof(COALESCE(p_tasks, '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_population_tasks, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Care plan tasks must be arrays.';
  END IF;
  IF jsonb_array_length(COALESCE(p_tasks, '[]'::jsonb)) <> jsonb_array_length(COALESCE(p_population_tasks, '[]'::jsonb)) THEN
    RAISE EXCEPTION 'Every Phase 1 care-plan task must have exactly one Phase 4 follow-up task.';
  END IF;

  INSERT INTO public.patient_care_plans
  SELECT * FROM jsonb_populate_record(NULL::public.patient_care_plans, p_plan)
  RETURNING * INTO v_plan;

  IF jsonb_array_length(COALESCE(p_tasks, '[]'::jsonb)) > 0 THEN
    INSERT INTO public.care_plan_tasks
    SELECT * FROM jsonb_populate_recordset(NULL::public.care_plan_tasks, p_tasks);

    INSERT INTO public.gd_population_tasks
    SELECT * FROM jsonb_populate_recordset(NULL::public.gd_population_tasks, p_population_tasks);
  END IF;

  IF p_passport_event IS NOT NULL THEN
    INSERT INTO public.health_passport_events
    SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.created_at), '[]'::jsonb)
  INTO v_tasks
  FROM public.care_plan_tasks t
  WHERE t.care_plan_id = v_plan.id;

  SELECT COUNT(*)::INTEGER
  INTO v_population_count
  FROM public.gd_population_tasks t
  WHERE t.metadata->>'carePlanId' = v_plan.id;

  RETURN jsonb_build_object(
    'carePlan', to_jsonb(v_plan),
    'tasks', COALESCE(v_tasks, '[]'::jsonb),
    'populationTaskCount', v_population_count
  );
END;
$gdc_care_plan$;

-- Phase 4 task status and the linked Phase 1 task update are atomic.
CREATE OR REPLACE FUNCTION public.gd_update_population_task_status(
  p_task_id TEXT,
  p_actor_id TEXT,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_task_sync$
DECLARE
  v_task public.gd_population_tasks%ROWTYPE;
  v_care_plan_task_id TEXT;
  v_care_plan_id TEXT;
  v_linked_task public.care_plan_tasks%ROWTYPE;
BEGIN
  IF p_status NOT IN ('open', 'in_progress', 'completed', 'blocked') THEN
    RAISE EXCEPTION 'Invalid follow-up task status.';
  END IF;

  UPDATE public.gd_population_tasks
  SET status = p_status,
      completed_at = CASE WHEN p_status = 'completed' THEN NOW() ELSE NULL END,
      updated_at = NOW()
  WHERE id = p_task_id
    AND assigned_to = p_actor_id
  RETURNING * INTO v_task;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assigned follow-up task not found.';
  END IF;

  v_care_plan_task_id := NULLIF(v_task.metadata->>'carePlanTaskId', '');
  IF v_care_plan_task_id IS NOT NULL THEN
    UPDATE public.care_plan_tasks
    SET completed = (p_status = 'completed'),
        completed_at = CASE WHEN p_status = 'completed' THEN NOW() ELSE NULL END
    WHERE id = v_care_plan_task_id
      AND patient_id = v_task.patient_id
    RETURNING * INTO v_linked_task;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked Health Passport task is missing; no status changes were committed.';
    END IF;

    v_care_plan_id := v_linked_task.care_plan_id;
    IF v_care_plan_id IS NOT NULL THEN
      UPDATE public.patient_care_plans
      SET status = CASE
        WHEN NOT EXISTS (
          SELECT 1 FROM public.care_plan_tasks t
          WHERE t.care_plan_id = v_care_plan_id
            AND COALESCE(t.completed, FALSE) = FALSE
        ) THEN 'completed'
        ELSE 'active'
      END,
      updated_at = NOW()
      WHERE id = v_care_plan_id
        AND status <> 'cancelled';
    END IF;
  END IF;

  RETURN jsonb_build_object('task', to_jsonb(v_task), 'carePlanTaskId', v_care_plan_task_id);
END;
$gdc_task_sync$;

-- Phase 5 patient-saved AI intake and its Health Passport event are atomic.
-- Shared, server-side check used by AI persistence and publication transactions.
CREATE OR REPLACE FUNCTION public.gd_patient_has_ai_consent(p_patient_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_ai_consent$
  SELECT COALESCE(bool_and(COALESCE(latest.consent_given, FALSE)), FALSE)
  FROM unnest(ARRAY['medical_data_processing', 'ai_assistance']::TEXT[]) AS required(consent_type)
  LEFT JOIN LATERAL (
    SELECT consent_given
    FROM public.patient_consents
    WHERE patient_id = p_patient_id
      AND consent_type = required.consent_type
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  ) latest ON TRUE;
$gdc_ai_consent$;

CREATE OR REPLACE FUNCTION public.gd_create_patient_ai_intake_bundle(
  p_intake JSONB,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_patient_ai$
DECLARE
  v_intake public.gd_assistant_intakes%ROWTYPE;
BEGIN
  IF NOT public.gd_patient_has_ai_consent(p_intake->>'patient_id') THEN
    RAISE EXCEPTION 'Current Medical Data Processing and AI Assistance consent is required to save AI intake.';
  END IF;

  INSERT INTO public.gd_assistant_intakes
  SELECT * FROM jsonb_populate_record(NULL::public.gd_assistant_intakes, p_intake)
  RETURNING * INTO v_intake;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  RETURN jsonb_build_object('intake', to_jsonb(v_intake));
END;
$gdc_patient_ai$;

-- Phase 5 doctor summary, safety-review record and Health Passport event are atomic.
CREATE OR REPLACE FUNCTION public.gd_create_doctor_ai_summary_bundle(
  p_summary JSONB,
  p_safety_review JSONB,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_doctor_ai$
DECLARE
  v_summary public.gd_staff_summaries%ROWTYPE;
  v_review public.gd_safety_reviews%ROWTYPE;
BEGIN
  IF NOT public.gd_patient_has_ai_consent(p_summary->>'patient_id') THEN
    RAISE EXCEPTION 'Current patient consent is required to save a doctor AI advisory.';
  END IF;

  INSERT INTO public.gd_staff_summaries
  SELECT * FROM jsonb_populate_record(NULL::public.gd_staff_summaries, p_summary)
  RETURNING * INTO v_summary;

  INSERT INTO public.gd_safety_reviews
  SELECT * FROM jsonb_populate_record(NULL::public.gd_safety_reviews, p_safety_review)
  RETURNING * INTO v_review;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  RETURN jsonb_build_object('staffSummary', to_jsonb(v_summary), 'safetyReview', to_jsonb(v_review));
END;
$gdc_doctor_ai$;

-- Replace the older two-table review function with a transaction that also writes the
-- patient-visible Passport event. The API still performs actor/session relationship checks.

CREATE OR REPLACE FUNCTION public.gd_review_ai_summary_with_event(
  p_summary_id TEXT,
  p_patient_id TEXT,
  p_decision TEXT,
  p_reviewer_id TEXT,
  p_reviewer_note TEXT,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_ai_review$
DECLARE
  v_summary public.gd_staff_summaries%ROWTYPE;
BEGIN
  IF p_decision NOT IN ('approved', 'rejected', 'needs_revision') THEN
    RAISE EXCEPTION 'Invalid AI review decision.';
  END IF;

  IF p_decision = 'approved' AND NOT public.gd_patient_has_ai_consent(p_patient_id) THEN
    RAISE EXCEPTION 'Current patient consent is required before publishing an AI-assisted summary.';
  END IF;

  UPDATE public.gd_staff_summaries
  SET status = p_decision,
      reviewer_type = 'doctor_reviewed',
      reviewer_note = NULLIF(p_reviewer_note, ''),
      reviewed_by = p_reviewer_id,
      reviewed_at = NOW()
  WHERE id = p_summary_id
    AND patient_id = p_patient_id
    AND status = 'pending_human_review'
  RETURNING * INTO v_summary;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI clinical draft was not found or was already reviewed.';
  END IF;

  UPDATE public.gd_safety_reviews
  SET review_result = p_decision,
      reviewer_note = COALESCE(NULLIF(p_reviewer_note, ''), 'Doctor reviewed the AI-assisted clinical draft.'),
      reviewed_by = p_reviewer_id,
      reviewed_at = NOW()
  WHERE staff_summary_id = p_summary_id
    AND patient_id = p_patient_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Safety-review record is missing; AI review was rolled back.';
  END IF;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  RETURN to_jsonb(v_summary);
END;
$gdc_ai_review$;

REVOKE ALL ON FUNCTION public.gd_patient_has_ai_consent(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_patient_has_ai_consent(TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.gd_record_patient_consents(JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_create_care_plan_bundle(JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_update_population_task_status(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_create_patient_ai_intake_bundle(JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_create_doctor_ai_summary_bundle(JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_review_ai_summary_with_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.gd_record_patient_consents(JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_create_care_plan_bundle(JSONB, JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_update_population_task_status(TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_create_patient_ai_intake_bundle(JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_create_doctor_ai_summary_bundle(JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_review_ai_summary_with_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;


-- Phase 2 critical lab results create a Phase 4 urgent follow-up task atomically.
CREATE OR REPLACE FUNCTION public.gd_create_lab_result_bundle(
  p_lab_result JSONB,
  p_passport_event JSONB,
  p_population_task JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_lab_create$
DECLARE
  v_lab public.lab_results%ROWTYPE;
  v_task public.gd_population_tasks%ROWTYPE;
  v_has_task BOOLEAN := FALSE;
BEGIN
  INSERT INTO public.lab_results
  SELECT * FROM jsonb_populate_record(NULL::public.lab_results, p_lab_result)
  RETURNING * INTO v_lab;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  IF p_population_task IS NOT NULL AND p_population_task <> 'null'::jsonb THEN
    INSERT INTO public.gd_population_tasks
    SELECT * FROM jsonb_populate_record(NULL::public.gd_population_tasks, p_population_task)
    RETURNING * INTO v_task;
    v_has_task := TRUE;
  END IF;

  RETURN jsonb_build_object(
    'labResult', to_jsonb(v_lab),
    'followUpTask', CASE WHEN v_has_task THEN to_jsonb(v_task) ELSE NULL END
  );
END;
$gdc_lab_create$;

-- Doctor acknowledgement records the review and advances the linked Phase 4 urgent task
-- to in_progress. The task stays open until the clinician separately documents completion.
CREATE OR REPLACE FUNCTION public.gd_acknowledge_lab_result_bundle(
  p_lab_result_id TEXT,
  p_patient_id TEXT,
  p_doctor_id TEXT,
  p_acknowledgement_note TEXT,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_lab_ack$
DECLARE
  v_lab public.lab_results%ROWTYPE;
  v_task_count INTEGER := 0;
BEGIN
  SELECT * INTO v_lab
  FROM public.lab_results
  WHERE id = p_lab_result_id
    AND patient_id = p_patient_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lab result not found for this patient.';
  END IF;

  IF v_lab.doctor_acknowledged THEN
    RETURN jsonb_build_object('labResult', to_jsonb(v_lab), 'followUpTaskAdvanced', FALSE, 'alreadyAcknowledged', TRUE);
  END IF;

  IF v_lab.critical_flag AND length(trim(COALESCE(p_acknowledgement_note, ''))) < 10 THEN
    RAISE EXCEPTION 'A meaningful acknowledgement note is required for a critical lab result.';
  END IF;

  UPDATE public.lab_results
  SET doctor_acknowledged = TRUE,
      acknowledged_at = NOW(),
      status = CASE WHEN v_lab.critical_flag THEN 'critical_acknowledged' ELSE 'acknowledged' END,
      metadata = COALESCE(v_lab.metadata, '{}'::jsonb) || jsonb_build_object(
        'acknowledgement',
        jsonb_build_object(
          'note', COALESCE(NULLIF(trim(p_acknowledgement_note), ''), 'Reviewed by authorised clinician.'),
          'acknowledgedBy', p_doctor_id,
          'acknowledgedAt', NOW()
        )
      ),
      updated_at = NOW()
  WHERE id = p_lab_result_id
    AND patient_id = p_patient_id
  RETURNING * INTO v_lab;

  UPDATE public.gd_population_tasks
  SET status = 'in_progress',
      completed_at = NULL,
      updated_at = NOW()
  WHERE patient_id = p_patient_id
    AND metadata->>'labResultId' = p_lab_result_id
    AND status <> 'completed';

  GET DIAGNOSTICS v_task_count = ROW_COUNT;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  RETURN jsonb_build_object(
    'labResult', to_jsonb(v_lab),
    'followUpTaskAdvanced', (v_task_count > 0),
    'alreadyAcknowledged', FALSE
  );
END;
$gdc_lab_ack$;

REVOKE ALL ON FUNCTION public.gd_create_lab_result_bundle(JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_acknowledge_lab_result_bundle(TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_create_lab_result_bundle(JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_acknowledge_lab_result_bundle(TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;


-- Phase 2 medication order, items, safety checks and Passport event commit atomically.
CREATE OR REPLACE FUNCTION public.gd_create_medication_order_bundle(
  p_order JSONB,
  p_items JSONB,
  p_checks JSONB,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_medication$
DECLARE
  v_order public.medication_orders%ROWTYPE;
  v_items JSONB;
  v_checks JSONB;
BEGIN
  IF p_order IS NULL OR jsonb_typeof(p_order) <> 'object'
     OR jsonb_typeof(COALESCE(p_items, '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(COALESCE(p_checks, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Medication order, items and safety checks are required.';
  END IF;

  INSERT INTO public.medication_orders
  SELECT * FROM jsonb_populate_record(NULL::public.medication_orders, p_order)
  RETURNING * INTO v_order;

  INSERT INTO public.medication_order_items
  SELECT * FROM jsonb_populate_recordset(NULL::public.medication_order_items, p_items);

  IF jsonb_array_length(COALESCE(p_checks, '[]'::jsonb)) > 0 THEN
    INSERT INTO public.medication_order_checks
    SELECT * FROM jsonb_populate_recordset(NULL::public.medication_order_checks, p_checks);
  END IF;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.created_at), '[]'::jsonb)
  INTO v_items
  FROM public.medication_order_items i
  WHERE i.order_id = v_order.id;

  SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.created_at), '[]'::jsonb)
  INTO v_checks
  FROM public.medication_order_checks c
  WHERE c.order_id = v_order.id;

  RETURN jsonb_build_object(
    'medicationOrder', to_jsonb(v_order),
    'items', COALESCE(v_items, '[]'::jsonb),
    'safetyChecks', COALESCE(v_checks, '[]'::jsonb)
  );
END;
$gdc_medication$;

-- Phase 2 consultation summary and Health Passport event commit atomically.
CREATE OR REPLACE FUNCTION public.gd_create_consultation_summary_bundle(
  p_summary JSONB,
  p_passport_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $gdc_consultation$
DECLARE
  v_summary public.consultation_summaries%ROWTYPE;
BEGIN
  INSERT INTO public.consultation_summaries
  SELECT * FROM jsonb_populate_record(NULL::public.consultation_summaries, p_summary)
  RETURNING * INTO v_summary;

  INSERT INTO public.health_passport_events
  SELECT * FROM jsonb_populate_record(NULL::public.health_passport_events, p_passport_event);

  RETURN jsonb_build_object('summary', to_jsonb(v_summary));
END;
$gdc_consultation$;

REVOKE ALL ON FUNCTION public.gd_create_medication_order_bundle(JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gd_create_consultation_summary_bundle(JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_create_medication_order_bundle(JSONB, JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.gd_create_consultation_summary_bundle(JSONB, JSONB) TO service_role;


-- Public Data API boundary: the application uses authenticated server-side
-- APIs backed by service_role. Browser roles receive no blanket table, sequence,
-- or function privileges in public. Any future direct-client access must be
-- introduced with a reviewed GRANT and a narrowly scoped RLS policy.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- Prevent PostgreSQL-owned application objects from inheriting browser grants.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL PRIVILEGES ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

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
VALUES ('phase1-5-hardening') ON CONFLICT (migration_id) DO NOTHING;
