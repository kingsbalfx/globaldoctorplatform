-- =====================================================================
-- GLOBALDOCTORCONNECT - CONSOLIDATED PHASE 1 TO PHASE 5 MIGRATION
-- Run the existing core schema first (SUPABASE_FULL_REPAIR_SCHEMA.sql)
-- if this Supabase project does not already have patients, doctors,
-- facilities, appointments, consultations_ng, prescriptions, and related
-- platform tables. Then run THIS file once in Supabase SQL Editor.
--
-- Includes Health OS, Clinical Safety, Hospital/PHC, Compliance, AI Upgrade,
-- legacy prescriptions, support inbox/assigned staff, and schema compatibility.
-- Additive migration: does not delete patient data. Phase 4 and Phase 5 tables
-- have RLS enabled with no direct client policies; access is through guarded server APIs.
-- Review separate Phase 1-3 RLS policies before production PHI use.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;


-- =====================================================================
-- PHASE MIGRATION SOURCE: server/phase1-health-os.sql
-- =====================================================================

-- ============================================
-- GlobalDoc Connect - Phase 1 Advanced Health OS Core
-- Adds health passport events, consent capture, emergency triage,
-- care plans, structured SOAP notes, and advanced audit events.
-- Safe to run multiple times.
-- ============================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS patient_consents (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL,
  consent_type TEXT NOT NULL,
  consent_given BOOLEAN NOT NULL DEFAULT FALSE,
  consent_version TEXT DEFAULT 'phase1-v1',
  source TEXT DEFAULT 'health_os',
  actor_type TEXT DEFAULT 'patient',
  actor_id TEXT,
  ip_address TEXT,
  user_agent TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clinical_triage_events (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_name TEXT,
  symptoms TEXT NOT NULL,
  duration TEXT,
  severity TEXT DEFAULT 'unknown',
  pregnancy_status TEXT,
  age TEXT,
  red_flags JSONB DEFAULT '[]'::jsonb,
  emergency_recommended BOOLEAN DEFAULT FALSE,
  recommended_action TEXT,
  source TEXT DEFAULT 'ai_health_os',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS patient_care_plans (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL,
  doctor_id TEXT,
  consultation_id TEXT,
  title TEXT NOT NULL,
  diagnosis TEXT,
  goals TEXT,
  instructions TEXT,
  red_flags TEXT,
  follow_up_date TIMESTAMPTZ,
  status TEXT DEFAULT 'active' CHECK (status IN ('draft', 'active', 'completed', 'cancelled')),
  created_by_type TEXT DEFAULT 'system',
  created_by_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS care_plan_tasks (
  id TEXT PRIMARY KEY,
  care_plan_id TEXT NOT NULL REFERENCES patient_care_plans(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL,
  task_type TEXT DEFAULT 'instruction',
  title TEXT NOT NULL,
  details TEXT,
  due_at TIMESTAMPTZ,
  completed BOOLEAN DEFAULT FALSE,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clinical_soap_notes (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  consultation_id TEXT,
  subjective TEXT,
  objective TEXT,
  assessment TEXT,
  plan TEXT,
  diagnosis TEXT,
  follow_up TEXT,
  status TEXT DEFAULT 'draft' CHECK (status IN ('draft', 'signed', 'amended', 'voided')),
  signed_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS health_passport_events (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT,
  source_table TEXT,
  source_id TEXT,
  event_at TIMESTAMPTZ DEFAULT NOW(),
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS advanced_audit_events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  risk_level TEXT DEFAULT 'info',
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patient_consents_patient ON patient_consents(patient_id);
CREATE INDEX IF NOT EXISTS idx_patient_consents_type ON patient_consents(consent_type);
CREATE INDEX IF NOT EXISTS idx_triage_patient ON clinical_triage_events(patient_id);
CREATE INDEX IF NOT EXISTS idx_triage_emergency ON clinical_triage_events(emergency_recommended);
CREATE INDEX IF NOT EXISTS idx_care_plans_patient ON patient_care_plans(patient_id);
CREATE INDEX IF NOT EXISTS idx_care_plan_tasks_plan ON care_plan_tasks(care_plan_id);
CREATE INDEX IF NOT EXISTS idx_care_plan_tasks_patient ON care_plan_tasks(patient_id);
CREATE INDEX IF NOT EXISTS idx_soap_patient ON clinical_soap_notes(patient_id);
CREATE INDEX IF NOT EXISTS idx_soap_doctor ON clinical_soap_notes(doctor_id);
CREATE INDEX IF NOT EXISTS idx_health_passport_patient ON health_passport_events(patient_id);
CREATE INDEX IF NOT EXISTS idx_advanced_audit_actor ON advanced_audit_events(actor_id, actor_type);
CREATE INDEX IF NOT EXISTS idx_advanced_audit_resource ON advanced_audit_events(resource_type, resource_id);

CREATE OR REPLACE FUNCTION update_health_os_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_patient_care_plans_updated_at ON patient_care_plans;
CREATE TRIGGER update_patient_care_plans_updated_at BEFORE UPDATE ON patient_care_plans FOR EACH ROW EXECUTE FUNCTION update_health_os_updated_at();

DROP TRIGGER IF EXISTS update_clinical_soap_notes_updated_at ON clinical_soap_notes;
CREATE TRIGGER update_clinical_soap_notes_updated_at BEFORE UPDATE ON clinical_soap_notes FOR EACH ROW EXECUTE FUNCTION update_health_os_updated_at();



-- =====================================================================
-- PHASE MIGRATION SOURCE: server/phase2-clinical-safety.sql
-- =====================================================================

-- GlobalDoc Connect - Phase 2 Clinical Workflow
-- Structured medication orders, lab results, and final visit summaries.
-- Safe to run multiple times.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS medication_orders (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  consultation_id TEXT,
  diagnosis TEXT,
  patient_age TEXT,
  pregnancy_status TEXT,
  allergies JSONB DEFAULT '[]'::jsonb,
  current_medications JSONB DEFAULT '[]'::jsonb,
  status TEXT DEFAULT 'draft',
  verification_code TEXT UNIQUE,
  verification_url TEXT,
  expires_at TIMESTAMPTZ,
  issued_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS medication_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES medication_orders(id) ON DELETE CASCADE,
  medicine_name TEXT NOT NULL,
  dose TEXT,
  route TEXT,
  frequency TEXT,
  duration TEXT,
  quantity TEXT,
  instructions TEXT,
  allow_substitution BOOLEAN DEFAULT FALSE,
  refill_count INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS medication_order_checks (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES medication_orders(id) ON DELETE CASCADE,
  check_type TEXT NOT NULL,
  severity TEXT DEFAULT 'info',
  message TEXT NOT NULL,
  item_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_verifications (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES medication_orders(id) ON DELETE CASCADE,
  verification_code TEXT NOT NULL,
  verified_by_type TEXT,
  verified_by_id TEXT,
  verified_by_name TEXT,
  result TEXT DEFAULT 'viewed',
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lab_results (
  id TEXT PRIMARY KEY,
  lab_order_id TEXT,
  patient_id TEXT NOT NULL,
  doctor_id TEXT,
  facility_id TEXT,
  test_name TEXT NOT NULL,
  result_text TEXT,
  result_value TEXT,
  unit TEXT,
  reference_range TEXT,
  abnormal_flag BOOLEAN DEFAULT FALSE,
  critical_flag BOOLEAN DEFAULT FALSE,
  doctor_acknowledged BOOLEAN DEFAULT FALSE,
  acknowledged_at TIMESTAMPTZ,
  status TEXT DEFAULT 'uploaded',
  uploaded_by_type TEXT DEFAULT 'facility',
  uploaded_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS consultation_summaries (
  id TEXT PRIMARY KEY,
  consultation_id TEXT,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  reason_for_visit TEXT,
  clinical_findings TEXT,
  diagnosis TEXT,
  treatment_given TEXT,
  medication_summary TEXT,
  lab_summary TEXT,
  follow_up_plan TEXT,
  red_flags TEXT,
  patient_friendly_summary TEXT,
  status TEXT DEFAULT 'draft',
  finalized_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_medication_orders_patient ON medication_orders(patient_id);
CREATE INDEX IF NOT EXISTS idx_medication_orders_doctor ON medication_orders(doctor_id);
CREATE INDEX IF NOT EXISTS idx_medication_orders_consultation ON medication_orders(consultation_id);
CREATE INDEX IF NOT EXISTS idx_medication_orders_verification ON medication_orders(verification_code);
CREATE INDEX IF NOT EXISTS idx_medication_order_items_order ON medication_order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_medication_order_checks_order ON medication_order_checks(order_id);
CREATE INDEX IF NOT EXISTS idx_lab_results_patient ON lab_results(patient_id);
CREATE INDEX IF NOT EXISTS idx_lab_results_order ON lab_results(lab_order_id);
CREATE INDEX IF NOT EXISTS idx_lab_results_critical ON lab_results(critical_flag, abnormal_flag);
CREATE INDEX IF NOT EXISTS idx_consultation_summaries_patient ON consultation_summaries(patient_id);
CREATE INDEX IF NOT EXISTS idx_consultation_summaries_consultation ON consultation_summaries(consultation_id);



-- =====================================================================
-- PHASE MIGRATION SOURCE: server/phase3-hospital-phc.sql
-- =====================================================================

-- GlobalDoc Connect - Phase 3 Hospital / PHC Operations
-- Adds PHC patient PIN workflow, facility queue, referrals,
-- pharmacy dispensing and lab workflow records.
-- Safe to run multiple times.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS phc_patients (
  id TEXT PRIMARY KEY,
  patient_code TEXT UNIQUE NOT NULL,
  facility_id TEXT,
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  date_of_birth TEXT,
  gender TEXT,
  pin_hash TEXT NOT NULL,
  consent_given BOOLEAN DEFAULT FALSE,
  emergency_contact TEXT,
  notes TEXT,
  created_by_type TEXT DEFAULT 'facility',
  created_by_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS facility_queue_entries (
  id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL,
  patient_id TEXT,
  patient_code TEXT,
  queue_type TEXT DEFAULT 'triage',
  priority TEXT DEFAULT 'normal',
  reason TEXT,
  vitals JSONB DEFAULT '{}'::jsonb,
  assigned_to TEXT,
  status TEXT DEFAULT 'waiting',
  checked_in_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS facility_referrals (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  facility_id TEXT,
  facility_type TEXT,
  patient_id TEXT,
  patient_code TEXT,
  from_facility_id TEXT,
  to_facility_id TEXT,
  specialty TEXT,
  reason TEXT NOT NULL,
  urgency TEXT DEFAULT 'routine',
  status TEXT DEFAULT 'pending',
  referred_by_type TEXT DEFAULT 'facility',
  referred_by_id TEXT,
  accepted_by TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Add missing Phase 3 columns when an older core-schema referral table already exists.
-- Add fields required by both the old core referral workflow and this PHC referral workflow.
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS facility_id TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS facility_type TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS from_facility_id TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS to_facility_id TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS specialty TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS urgency TEXT DEFAULT 'routine';
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS referred_by_type TEXT DEFAULT 'facility';
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS referred_by_id TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS accepted_by TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending';
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE public.facility_referrals ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE TABLE IF NOT EXISTS pharmacy_dispense_records (
  id TEXT PRIMARY KEY,
  facility_id TEXT,
  patient_id TEXT,
  patient_code TEXT,
  medication_order_id TEXT,
  medicine_name TEXT NOT NULL,
  quantity TEXT,
  dispensed_by TEXT,
  status TEXT DEFAULT 'dispensed',
  notes TEXT,
  dispensed_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lab_workflow_orders (
  id TEXT PRIMARY KEY,
  facility_id TEXT,
  patient_id TEXT,
  patient_code TEXT,
  doctor_id TEXT,
  test_name TEXT NOT NULL,
  specimen_type TEXT,
  status TEXT DEFAULT 'requested',
  priority TEXT DEFAULT 'routine',
  requested_by TEXT,
  collected_at TIMESTAMPTZ,
  resulted_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_phc_patients_code ON phc_patients(patient_code);
CREATE INDEX IF NOT EXISTS idx_phc_patients_facility ON phc_patients(facility_id);
CREATE INDEX IF NOT EXISTS idx_facility_queue_facility ON facility_queue_entries(facility_id, status);
CREATE INDEX IF NOT EXISTS idx_facility_queue_patient ON facility_queue_entries(patient_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_facility_referrals_patient ON facility_referrals(patient_id, patient_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_facility_referrals_code ON facility_referrals(code);
CREATE INDEX IF NOT EXISTS idx_facility_referrals_from ON facility_referrals(from_facility_id, status);
CREATE INDEX IF NOT EXISTS idx_pharmacy_dispense_patient ON pharmacy_dispense_records(patient_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_lab_workflow_patient ON lab_workflow_orders(patient_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_lab_workflow_facility ON lab_workflow_orders(facility_id, status);

CREATE OR REPLACE FUNCTION update_phase3_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_phc_patients_updated_at ON phc_patients;
CREATE TRIGGER update_phc_patients_updated_at BEFORE UPDATE ON phc_patients FOR EACH ROW EXECUTE FUNCTION update_phase3_updated_at();

DROP TRIGGER IF EXISTS update_facility_queue_updated_at ON facility_queue_entries;
CREATE TRIGGER update_facility_queue_updated_at BEFORE UPDATE ON facility_queue_entries FOR EACH ROW EXECUTE FUNCTION update_phase3_updated_at();

DROP TRIGGER IF EXISTS update_facility_referrals_updated_at ON facility_referrals;
CREATE TRIGGER update_facility_referrals_updated_at BEFORE UPDATE ON facility_referrals FOR EACH ROW EXECUTE FUNCTION update_phase3_updated_at();

DROP TRIGGER IF EXISTS update_pharmacy_dispense_updated_at ON pharmacy_dispense_records;
CREATE TRIGGER update_pharmacy_dispense_updated_at BEFORE UPDATE ON pharmacy_dispense_records FOR EACH ROW EXECUTE FUNCTION update_phase3_updated_at();

DROP TRIGGER IF EXISTS update_lab_workflow_updated_at ON lab_workflow_orders;
CREATE TRIGGER update_lab_workflow_updated_at BEFORE UPDATE ON lab_workflow_orders FOR EACH ROW EXECUTE FUNCTION update_phase3_updated_at();



-- =====================================================================
-- PHASE MIGRATION SOURCE: server/phase4-population-health.sql
-- =====================================================================

-- GlobalDoc Connect - Phase 4 Compliance Hardening
-- Role permissions, access logs, data requests, consent history and MFA-ready records.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS gd_role_permissions (
  id TEXT PRIMARY KEY,
  role_name TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  permission_scope TEXT DEFAULT 'global',
  allowed BOOLEAN DEFAULT TRUE,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gd_file_access_events (
  id TEXT PRIMARY KEY,
  file_id TEXT,
  file_name TEXT,
  patient_id TEXT,
  patient_code TEXT,
  actor_id TEXT,
  actor_type TEXT,
  access_reason TEXT,
  action_name TEXT DEFAULT 'viewed',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gd_patient_data_requests (
  id TEXT PRIMARY KEY,
  request_code TEXT UNIQUE NOT NULL,
  patient_id TEXT,
  patient_code TEXT,
  request_type TEXT DEFAULT 'export',
  contact TEXT,
  status TEXT DEFAULT 'pending',
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gd_consent_history (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  consent_type TEXT NOT NULL,
  consent_status TEXT DEFAULT 'given',
  version TEXT DEFAULT 'v1',
  source TEXT DEFAULT 'app',
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gd_admin_security_steps (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_type TEXT DEFAULT 'admin',
  method_name TEXT DEFAULT 'email',
  destination TEXT,
  status TEXT DEFAULT 'pending',
  expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gd_role_permissions ON gd_role_permissions(role_name, permission_key);
CREATE INDEX IF NOT EXISTS idx_gd_file_access_patient ON gd_file_access_events(patient_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_gd_patient_data_requests ON gd_patient_data_requests(patient_id, patient_code, status);
CREATE INDEX IF NOT EXISTS idx_gd_consent_history ON gd_consent_history(patient_id, patient_code, consent_type);
CREATE INDEX IF NOT EXISTS idx_gd_admin_security_steps ON gd_admin_security_steps(user_id, user_type, status);



-- =====================================================================
-- PHASE MIGRATION SOURCE: server/phase5-ai-upgrade.sql
-- =====================================================================

-- GlobalDoctorConnect - Phase 5 AI Upgrade
-- Safe intake summaries, doctor-facing summaries, support summaries and guardrail audit records.
-- AI outputs are assistive text only and require human review. This migration does not store raw audio.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.gd_assistant_intakes (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  language_name TEXT DEFAULT 'English',
  intake_text TEXT,
  summary_text TEXT,
  routing_note TEXT DEFAULT 'human review',
  safety_notice TEXT DEFAULT 'summary only',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_staff_summaries (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  summary_type TEXT DEFAULT 'doctor',
  source_text TEXT,
  summary_text TEXT NOT NULL,
  reviewer_type TEXT DEFAULT 'staff',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_support_summaries (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  requester_name TEXT,
  source_text TEXT,
  summary_text TEXT NOT NULL,
  urgency TEXT DEFAULT 'normal',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_safety_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_type TEXT,
  source_text TEXT,
  review_result TEXT DEFAULT 'safe_summary_only',
  reviewer_note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gd_assistant_intakes_patient ON public.gd_assistant_intakes(patient_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_gd_staff_summaries_patient ON public.gd_staff_summaries(patient_id, patient_code, summary_type);
CREATE INDEX IF NOT EXISTS idx_gd_support_summaries_request ON public.gd_support_summaries(request_id);
CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_user ON public.gd_safety_reviews(user_id, user_type);

ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS language_name TEXT DEFAULT 'English';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS intake_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS routing_note TEXT DEFAULT 'human review';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS safety_notice TEXT DEFAULT 'summary only';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_type TEXT DEFAULT 'doctor';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_type TEXT DEFAULT 'staff';
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS request_id TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS requester_name TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS urgency TEXT DEFAULT 'normal';
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS user_type TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS review_result TEXT DEFAULT 'safe_summary_only';
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewer_note TEXT;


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

NOTIFY pgrst, 'reload schema';


-- =====================================================================
-- COMPATIBILITY: PHASE 1 TABLES
-- Ensure API columns exist when tables were created by earlier partial
-- migrations. ADD COLUMN IF NOT EXISTS preserves existing patient data.
-- =====================================================================

ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS consent_type TEXT;
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS consent_given BOOLEAN DEFAULT FALSE;
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS consent_version TEXT DEFAULT 'phase1-v1';
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'health_os';
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS actor_type TEXT DEFAULT 'patient';
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS ip_address TEXT;
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE public.patient_consents ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS patient_name TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS symptoms TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS duration TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS severity TEXT DEFAULT 'unknown';
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS pregnancy_status TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS age TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS red_flags JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS emergency_recommended BOOLEAN DEFAULT FALSE;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS recommended_action TEXT;
ALTER TABLE public.clinical_triage_events ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'ai_health_os';

ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS doctor_id TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS diagnosis TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS goals TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS instructions TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS red_flags TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS follow_up_date TIMESTAMPTZ;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active';
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS created_by_type TEXT DEFAULT 'system';
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS created_by_id TEXT;
ALTER TABLE public.patient_care_plans ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS care_plan_id TEXT;
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS task_type TEXT DEFAULT 'instruction';
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS details TEXT;
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS completed BOOLEAN DEFAULT FALSE;
ALTER TABLE public.care_plan_tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS doctor_id TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS subjective TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS objective TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS assessment TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS plan TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS diagnosis TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS follow_up TEXT;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'draft';
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.clinical_soap_notes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS event_type TEXT;
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS summary TEXT;
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS source_table TEXT;
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS source_id TEXT;
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS event_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.health_passport_events ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS actor_type TEXT;
ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS action TEXT;
ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS resource_type TEXT;
ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS resource_id TEXT;
ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS risk_level TEXT DEFAULT 'info';
ALTER TABLE public.advanced_audit_events ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

-- =====================================================================
-- COMPATIBILITY: PHASE 2 CLINICAL TABLES
-- The UI and API use these exact names. Legacy prescriptions remain a
-- separate table created below; do not substitute public.medication.
-- =====================================================================

ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS doctor_id TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS diagnosis TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS patient_age TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS pregnancy_status TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS allergies JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS current_medications JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'draft';
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS verification_code TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS verification_url TEXT;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.medication_orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS order_id TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS medicine_name TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS dose TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS route TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS frequency TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS duration TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS quantity TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS instructions TEXT;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS allow_substitution BOOLEAN DEFAULT FALSE;
ALTER TABLE public.medication_order_items ADD COLUMN IF NOT EXISTS refill_count INTEGER DEFAULT 0;

ALTER TABLE public.medication_order_checks ADD COLUMN IF NOT EXISTS order_id TEXT;
ALTER TABLE public.medication_order_checks ADD COLUMN IF NOT EXISTS check_type TEXT;
ALTER TABLE public.medication_order_checks ADD COLUMN IF NOT EXISTS severity TEXT DEFAULT 'info';
ALTER TABLE public.medication_order_checks ADD COLUMN IF NOT EXISTS message TEXT;
ALTER TABLE public.medication_order_checks ADD COLUMN IF NOT EXISTS item_id TEXT;

ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS order_id TEXT;
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS verification_code TEXT;
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS verified_by_type TEXT;
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS verified_by_id TEXT;
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS verified_by_name TEXT;
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS result TEXT DEFAULT 'viewed';
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS ip_address TEXT;
ALTER TABLE public.order_verifications ADD COLUMN IF NOT EXISTS user_agent TEXT;

ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS lab_order_id TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS doctor_id TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS facility_id TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS test_name TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS result_text TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS result_value TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS unit TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS reference_range TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS abnormal_flag BOOLEAN DEFAULT FALSE;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS critical_flag BOOLEAN DEFAULT FALSE;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS doctor_acknowledged BOOLEAN DEFAULT FALSE;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'uploaded';
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS uploaded_by_type TEXT DEFAULT 'facility';
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS uploaded_by_id TEXT;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.lab_results ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS doctor_id TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS reason_for_visit TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS clinical_findings TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS diagnosis TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS treatment_given TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS medication_summary TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS lab_summary TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS follow_up_plan TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS red_flags TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS patient_friendly_summary TEXT;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'draft';
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.consultation_summaries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- =====================================================================
-- LEGACY PRESCRIPTION COMPATIBILITY
-- Older doctor/patient portals use /api/prescriptions and public.prescriptions.
-- The Phase 2 Clinical Safety page uses medication_orders instead.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.prescriptions (
  id TEXT PRIMARY KEY,
  consultation_id TEXT,
  patient_id TEXT,
  patient_name TEXT,
  doctor_id TEXT,
  doctor_name TEXT,
  doctor_license_number TEXT,
  doctor_signature_data_url TEXT,
  facility_id TEXT,
  company_name TEXT DEFAULT 'GlobalDoc',
  logo_text TEXT DEFAULT 'GD',
  medications TEXT,
  prescription_text TEXT,
  notes TEXT,
  status TEXT DEFAULT 'sent',
  issued_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS patient_name TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS doctor_id TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS doctor_name TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS doctor_license_number TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS doctor_signature_data_url TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS facility_id TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT 'GlobalDoc';
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS logo_text TEXT DEFAULT 'GD';
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS medications TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS prescription_text TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'sent';
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- =====================================================================
-- COMPATIBILITY: SUPPORT TICKETS AND ASSIGNED STAFF EMAIL WORKFLOW
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  country TEXT,
  language TEXT DEFAULT 'English',
  subject TEXT,
  complaint TEXT NOT NULL,
  preferred_contact TEXT DEFAULT 'Email',
  status TEXT DEFAULT 'new',
  source TEXT DEFAULT 'ai_assistant',
  agent_email TEXT,
  assigned_to TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS full_name TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS language TEXT DEFAULT 'English';
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS subject TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS complaint TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS preferred_contact TEXT DEFAULT 'Email';
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'new';
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'ai_assistant';
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS agent_email TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS assigned_to TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE TABLE IF NOT EXISTS public.support_files (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_type TEXT,
  file_size BIGINT,
  file_url TEXT,
  file_path TEXT,
  storage_bucket TEXT DEFAULT 'support-documents',
  storage_status TEXT DEFAULT 'stored',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS ticket_id TEXT;
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS file_name TEXT;
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS file_type TEXT;
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS file_size BIGINT;
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS file_url TEXT;
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS file_path TEXT;
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS storage_bucket TEXT DEFAULT 'support-documents';
ALTER TABLE public.support_files ADD COLUMN IF NOT EXISTS storage_status TEXT DEFAULT 'stored';

CREATE TABLE IF NOT EXISTS public.support_notifications (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  recipient_email TEXT,
  is_read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.support_notifications ADD COLUMN IF NOT EXISTS ticket_id TEXT;
ALTER TABLE public.support_notifications ADD COLUMN IF NOT EXISTS notification_type TEXT;
ALTER TABLE public.support_notifications ADD COLUMN IF NOT EXISTS recipient_email TEXT;
ALTER TABLE public.support_notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  sender_type TEXT DEFAULT 'agent',
  sender_email TEXT,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.support_messages ADD COLUMN IF NOT EXISTS ticket_id TEXT;
ALTER TABLE public.support_messages ADD COLUMN IF NOT EXISTS sender_type TEXT DEFAULT 'agent';
ALTER TABLE public.support_messages ADD COLUMN IF NOT EXISTS sender_email TEXT;
ALTER TABLE public.support_messages ADD COLUMN IF NOT EXISTS message TEXT;

CREATE TABLE IF NOT EXISTS public.support_staff_access_tokens (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  staff_email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.support_staff_access_tokens ADD COLUMN IF NOT EXISTS ticket_id TEXT;
ALTER TABLE public.support_staff_access_tokens ADD COLUMN IF NOT EXISTS staff_email TEXT;
ALTER TABLE public.support_staff_access_tokens ADD COLUMN IF NOT EXISTS token_hash TEXT;
ALTER TABLE public.support_staff_access_tokens ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE public.support_staff_access_tokens ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.support_staff_sessions (
  id TEXT PRIMARY KEY,
  staff_email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.support_staff_sessions ADD COLUMN IF NOT EXISTS staff_email TEXT;
ALTER TABLE public.support_staff_sessions ADD COLUMN IF NOT EXISTS token_hash TEXT;
ALTER TABLE public.support_staff_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE public.support_staff_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_support_tickets_created_at ON public.support_tickets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_email ON public.support_tickets(email);
CREATE INDEX IF NOT EXISTS idx_support_tickets_assigned_to ON public.support_tickets(assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_support_files_ticket ON public.support_files(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_notifications_recipient ON public.support_notifications(recipient_email, is_read);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON public.support_messages(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_staff_access_tokens_ticket ON public.support_staff_access_tokens(ticket_id, staff_email);
CREATE INDEX IF NOT EXISTS idx_support_staff_access_tokens_expiry ON public.support_staff_access_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_support_staff_sessions_email ON public.support_staff_sessions(staff_email, expires_at);

-- =====================================================================
-- POSTGREST REFRESH
-- =====================================================================

NOTIFY pgrst, 'reload schema';


-- =====================================================================
-- PHASE 4/5 COMPLETION UPDATE — server/phase4-population-health.sql + server/phase5-ai-upgrade.sql
-- Repeated here so the consolidated migration stays self-contained and idempotent.
-- =====================================================================

-- GlobalDoc Connect - Phase 4 Population Health + Data Governance
-- Run through the consolidated migration or execute this file in Supabase SQL Editor.
-- All writes are performed by authenticated server endpoints using the service-role key.
-- No anon/authenticated table policies are created; direct client table access stays closed.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Data governance, consent history, access logging, patient data rights and admin MFA audit.
CREATE TABLE IF NOT EXISTS public.gd_role_permissions (
  id TEXT PRIMARY KEY,
  role_name TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  permission_scope TEXT DEFAULT 'global',
  allowed BOOLEAN DEFAULT TRUE,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_file_access_events (
  id TEXT PRIMARY KEY,
  file_id TEXT,
  file_name TEXT,
  patient_id TEXT,
  patient_code TEXT,
  actor_id TEXT,
  actor_type TEXT,
  access_reason TEXT,
  action_name TEXT DEFAULT 'viewed',
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_patient_data_requests (
  id TEXT PRIMARY KEY,
  request_code TEXT UNIQUE NOT NULL,
  patient_id TEXT,
  patient_code TEXT,
  request_type TEXT DEFAULT 'export',
  contact TEXT,
  status TEXT DEFAULT 'pending',
  notes TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_consent_history (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  consent_type TEXT NOT NULL,
  consent_status TEXT DEFAULT 'given',
  version TEXT DEFAULT 'v1',
  source TEXT DEFAULT 'app',
  actor_id TEXT,
  actor_type TEXT,
  notes TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_admin_security_steps (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_type TEXT DEFAULT 'admin',
  method_name TEXT DEFAULT 'email',
  destination TEXT,
  status TEXT DEFAULT 'pending',
  expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Population programme registry.
CREATE TABLE IF NOT EXISTS public.gd_population_programs (
  id TEXT PRIMARY KEY,
  program_code TEXT UNIQUE,
  name TEXT NOT NULL,
  target_group TEXT,
  description TEXT,
  region TEXT,
  status TEXT DEFAULT 'planned',
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Follow-up and public-health tasks; patient-specific tasks are guarded by doctor/patient relationship checks in the API.
CREATE TABLE IF NOT EXISTS public.gd_population_tasks (
  id TEXT PRIMARY KEY,
  program_id TEXT REFERENCES public.gd_population_programs(id) ON DELETE SET NULL,
  patient_id TEXT,
  patient_code TEXT,
  assigned_to TEXT,
  assigned_facility TEXT,
  task_type TEXT DEFAULT 'follow_up',
  title TEXT NOT NULL,
  details TEXT,
  priority TEXT DEFAULT 'normal',
  due_at TIMESTAMPTZ,
  status TEXT DEFAULT 'open',
  completed_at TIMESTAMPTZ,
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Published public-health campaigns. Campaign rows do not contain patient-level recipient data.
CREATE TABLE IF NOT EXISTS public.gd_health_campaigns (
  id TEXT PRIMARY KEY,
  campaign_code TEXT UNIQUE,
  program_id TEXT REFERENCES public.gd_population_programs(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  language_name TEXT DEFAULT 'English',
  target_audience TEXT DEFAULT 'general_public',
  channel TEXT DEFAULT 'in_app',
  status TEXT DEFAULT 'draft',
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Facility stock monitoring; this records inventory counts, not procurement or dispensing.
CREATE TABLE IF NOT EXISTS public.gd_population_stock (
  id TEXT PRIMARY KEY,
  facility_id TEXT,
  item_name TEXT NOT NULL,
  unit TEXT DEFAULT 'units',
  quantity_on_hand NUMERIC(14,2) NOT NULL DEFAULT 0,
  reorder_threshold NUMERIC(14,2) NOT NULL DEFAULT 0,
  expires_at DATE,
  status TEXT DEFAULT 'available',
  updated_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Aggregate metrics must be entered without identifiable patient information.
CREATE TABLE IF NOT EXISTS public.gd_population_metrics (
  id TEXT PRIMARY KEY,
  metric_key TEXT NOT NULL,
  metric_name TEXT NOT NULL,
  metric_value NUMERIC(16,4) NOT NULL,
  metric_unit TEXT,
  region TEXT,
  facility_id TEXT,
  period_start DATE,
  period_end DATE,
  source TEXT DEFAULT 'manual_entry',
  created_by_type TEXT,
  created_by_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Additive compatibility for installations with an earlier Phase 4 schema.
ALTER TABLE public.gd_role_permissions ADD COLUMN IF NOT EXISTS permission_scope TEXT DEFAULT 'global';
ALTER TABLE public.gd_role_permissions ADD COLUMN IF NOT EXISTS allowed BOOLEAN DEFAULT TRUE;
ALTER TABLE public.gd_file_access_events ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.gd_patient_data_requests ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE public.gd_patient_data_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE public.gd_patient_data_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.gd_consent_history ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.gd_consent_history ADD COLUMN IF NOT EXISTS actor_type TEXT;
ALTER TABLE public.gd_consent_history ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.gd_admin_security_steps ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS uq_gd_role_permissions_key ON public.gd_role_permissions(role_name, permission_key, permission_scope);
CREATE INDEX IF NOT EXISTS idx_gd_role_permissions ON public.gd_role_permissions(role_name, permission_key);
CREATE INDEX IF NOT EXISTS idx_gd_file_access_patient ON public.gd_file_access_events(patient_id, patient_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_patient_data_requests ON public.gd_patient_data_requests(patient_id, patient_code, status);
CREATE INDEX IF NOT EXISTS idx_gd_consent_history ON public.gd_consent_history(patient_id, patient_code, consent_type);
CREATE INDEX IF NOT EXISTS idx_gd_admin_security_steps ON public.gd_admin_security_steps(user_id, user_type, status);
CREATE INDEX IF NOT EXISTS idx_gd_population_program_status ON public.gd_population_programs(status, region);
CREATE INDEX IF NOT EXISTS idx_gd_population_tasks_assignee ON public.gd_population_tasks(assigned_to, status, due_at);
CREATE INDEX IF NOT EXISTS idx_gd_population_tasks_patient ON public.gd_population_tasks(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_health_campaigns_status ON public.gd_health_campaigns(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_gd_population_stock_facility ON public.gd_population_stock(facility_id, status);
CREATE INDEX IF NOT EXISTS idx_gd_population_metrics_period ON public.gd_population_metrics(metric_key, period_start, period_end);

-- Service-role API only. Enabling RLS without public policies denies direct anon/authenticated table access.
ALTER TABLE public.gd_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_file_access_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_patient_data_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_consent_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_admin_security_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_health_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_population_metrics ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';


-- GlobalDoctorConnect - Phase 5 AI workflow persistence
-- AI output is advisory only. Doctor-generated content remains pending human review.
-- No automated diagnosis, e-prescribing, prescription signature or autonomous clinical action is enabled.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.gd_assistant_intakes (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  language_name TEXT DEFAULT 'English',
  intake_text TEXT,
  summary_text TEXT,
  routing_note TEXT DEFAULT 'human review',
  safety_notice TEXT DEFAULT 'AI information only; not a diagnosis',
  actor_id TEXT,
  status TEXT DEFAULT 'saved',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_staff_summaries (
  id TEXT PRIMARY KEY,
  patient_id TEXT,
  patient_code TEXT,
  summary_type TEXT DEFAULT 'doctor_advisory',
  source_text TEXT,
  summary_text TEXT NOT NULL,
  reviewer_type TEXT DEFAULT 'doctor_unreviewed',
  actor_id TEXT,
  consultation_id TEXT,
  status TEXT DEFAULT 'pending_human_review',
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_support_summaries (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  requester_name TEXT,
  source_text TEXT,
  summary_text TEXT NOT NULL,
  urgency TEXT DEFAULT 'normal',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gd_safety_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_type TEXT,
  patient_id TEXT,
  patient_code TEXT,
  consultation_id TEXT,
  source_text TEXT,
  review_result TEXT DEFAULT 'pending_human_review',
  reviewer_note TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Additive compatibility for Phase 5 tables created by the first migration.
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS language_name TEXT DEFAULT 'English';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS intake_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS routing_note TEXT DEFAULT 'human review';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS safety_notice TEXT DEFAULT 'AI information only; not a diagnosis';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'saved';
ALTER TABLE public.gd_assistant_intakes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_type TEXT DEFAULT 'doctor_advisory';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_type TEXT DEFAULT 'doctor_unreviewed';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending_human_review';
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS request_id TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS requester_name TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS summary_text TEXT;
ALTER TABLE public.gd_support_summaries ADD COLUMN IF NOT EXISTS urgency TEXT DEFAULT 'normal';

ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS user_type TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS patient_id TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS patient_code TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS source_text TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS review_result TEXT DEFAULT 'pending_human_review';
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewer_note TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_gd_assistant_intakes_patient ON public.gd_assistant_intakes(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_staff_summaries_patient ON public.gd_staff_summaries(patient_id, patient_code, summary_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_staff_summaries_actor ON public.gd_staff_summaries(actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_support_summaries_request ON public.gd_support_summaries(request_id);
CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_user ON public.gd_safety_reviews(user_id, user_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_patient ON public.gd_safety_reviews(patient_id, created_at DESC);

ALTER TABLE public.gd_assistant_intakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_staff_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_support_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_safety_reviews ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';


-- Phase 5 clinician-review transaction update
-- Independent workflow fields for doctor review of AI-generated clinical drafts.
ALTER TABLE public.gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_note TEXT;
ALTER TABLE public.gd_safety_reviews ADD COLUMN IF NOT EXISTS staff_summary_id TEXT;

CREATE INDEX IF NOT EXISTS idx_gd_safety_reviews_summary ON public.gd_safety_reviews(staff_summary_id);

ALTER TABLE public.gd_assistant_intakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_staff_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_support_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gd_safety_reviews ENABLE ROW LEVEL SECURITY;


-- Atomically commit the doctor decision to both the AI summary and its safety-review record.
CREATE OR REPLACE FUNCTION public.gd_review_ai_summary(
  p_summary_id TEXT,
  p_patient_id TEXT,
  p_decision TEXT,
  p_reviewer_id TEXT,
  p_reviewer_note TEXT DEFAULT NULL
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

  RETURN to_jsonb(v_summary);
END;
$gdc_ai_review$;

REVOKE ALL ON FUNCTION public.gd_review_ai_summary(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gd_review_ai_summary(TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;


NOTIFY pgrst, 'reload schema';


-- =====================================================================
-- CROSS-PHASE INTEGRITY HARDENING
-- Keep server/phase1-to-phase5-hardening.sql in sync with this consolidated install.
-- =====================================================================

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
VALUES ('phase1-5-consolidated') ON CONFLICT (migration_id) DO NOTHING;
