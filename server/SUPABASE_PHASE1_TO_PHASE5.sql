-- =====================================================================
-- GLOBALDOCTORCONNECT PHASE 1–5 ADDITIVE SUPABASE MIGRATION
-- Run AFTER the core platform schema (patients, doctors, facilities, etc.).
-- Creates all feature tables for Health OS, Clinical Safety, PHC operations,
-- Compliance, AI summaries, plus support and legacy prescription compatibility.
-- Idempotent feature-table creation; does not delete clinical/user records.
-- Does not enable RLS policies. Review and apply production RLS separately.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;


-- =====================================================================
-- INCLUDED SOURCE MIGRATION: server/phase1-health-os.sql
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
-- INCLUDED SOURCE MIGRATION: server/phase2-clinical-safety.sql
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
-- INCLUDED SOURCE MIGRATION: server/phase3-hospital-phc.sql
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
-- INCLUDED SOURCE MIGRATION: server/phase4-population-health.sql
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


 
-- PHASE 2 LEGACY PRESCRIPTION API COMPATIBILITY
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
CREATE INDEX IF NOT EXISTS idx_prescriptions_patient_id ON public.prescriptions(patient_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_doctor_id ON public.prescriptions(doctor_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_facility_id ON public.prescriptions(facility_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_consultation_id ON public.prescriptions(consultation_id);

-- SUPPORT REQUESTS, MESSAGES, FILES AND STAFF ACCESS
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
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS assigned_to TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE public.support_tickets ADD COLUMN IF NOT EXISTS agent_email TEXT;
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
CREATE TABLE IF NOT EXISTS public.support_notifications (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  recipient_email TEXT,
  is_read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  sender_type TEXT DEFAULT 'agent',
  sender_email TEXT,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.support_staff_access_tokens (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  staff_email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.support_staff_sessions (
  id TEXT PRIMARY KEY,
  staff_email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_created_at ON public.support_tickets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_email ON public.support_tickets(email);
CREATE INDEX IF NOT EXISTS idx_support_tickets_assigned_to ON public.support_tickets(assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_support_files_ticket ON public.support_files(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_notifications_recipient ON public.support_notifications(recipient_email, is_read);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON public.support_messages(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_staff_access_tokens_ticket ON public.support_staff_access_tokens(ticket_id, staff_email);
CREATE INDEX IF NOT EXISTS idx_support_staff_access_tokens_expiry ON public.support_staff_access_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_support_staff_sessions_email ON public.support_staff_sessions(staff_email, expires_at);

-- PHASE 5 AI SUPPORT / CLINICAL SUMMARY DATA (no raw audio is stored)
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

-- Notify PostgREST to refresh its table/column cache after migration.
NOTIFY pgrst, 'reload schema';
