import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readServerSource } from './serverSource.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const server = readServerSource()
const app = read('../src/App.jsx')
const patientPortal = read('../src/pages/PatientDashboard.jsx')
const doctorPortal = read('../src/pages/AdminDashboard.jsx')
const phaseNavigation = read('../src/components/HealthPhaseNavigation.jsx')
const populationUi = read('../src/pages/PopulationHealthOS.jsx')
const populationApi = read('../server/handlers/health/population.js')
const phase4Sql = read('../server/phase4-population-health.sql')
const phase5Sql = read('../server/phase5-ai-upgrade.sql')
const aiApi = read('../server/handlers/health/ai-records.js')
const aiAssistant = read('../src/components/ai/HumanoidAssistant.jsx')
const passportApi = read('../server/handlers/health/passport.js')
const healthPassportUi = read('../src/pages/AdvancedHealthOS.jsx')
const carePlanApi = read('../server/handlers/health/care-plan.js')
const clinicalApi = read('../server/handlers/clinical/medication-orders.js')
const supportApi = read('../server/handlers/support/tickets.js')
const hardeningSql = read('../server/phase1-to-phase5-hardening.sql')
const healthCore = read('../server/handlers/_healthCore.js')
const consentUi = read('../src/pages/AdvancedHealthOS.jsx')
const consentApi = read('../server/handlers/health/consent.js')
const clinicalSafetyUi = read('../src/pages/ClinicalSafetyOS.jsx')
const assistant = read('../src/components/ai/HumanoidAssistant.jsx')
const populationNavigation = read('../src/pages/PopulationHealthOS.jsx')

test('Vercel Express entry mounts the Health Passport, Clinical Safety, Phase 4 and Phase 5 APIs', () => {
  assert.match(server, /app\.all\('\/api\/health\/passport', healthPassportHandler\)/)
  assert.match(server, /app\.all\('\/api\/health\/consent', healthConsentHandler\)/)
  assert.match(server, /app\.all\('\/api\/health\/care-plan', healthCarePlanHandler\)/)
  assert.match(server, /app\.all\('\/api\/health\/triage', healthTriageHandler\)/)
  assert.match(server, /app\.all\('\/api\/clinical\/medication-orders', clinicalSafetyHandler\)/)
  assert.match(server, /app\.all\('\/api\/health\/population', populationHealthHandler\)/)
  assert.match(server, /app\.all\('\/api\/health\/ai-records', aiRecordsHandler\)/)
})

test('patient portal embeds its own read/write Health Passport, read-only Clinical Safety and Phase 4 data rights', () => {
  assert.match(patientPortal, /id: 'health-passport', label: 'Health Passport'/)
  assert.match(patientPortal, /id: 'clinical-safety', label: 'Clinical Safety'/)
  assert.match(patientPortal, /id: 'population-health', label: 'Population Health'/)
  assert.match(patientPortal, /<AdvancedHealthOS sessionOverride=\{\{ role: 'patient', user: patient \}\}/)
  assert.match(patientPortal, /<ClinicalSafetyOS sessionOverride=\{\{ role: 'patient', user: patient \}\}/)
  assert.match(patientPortal, /<PopulationHealthOS sessionOverride=\{\{ role: 'patient', user: patient \}\}/)
  assert.match(clinicalSafetyUi, /session\.role === 'patient'.*records/s)
})

test('doctor portal embeds clinical modules in the selected patient consultation, not a generic workspace', () => {
  assert.match(doctorPortal, /\['health-passport', 'Health Passport'\]/)
  assert.match(doctorPortal, /\['clinical-safety', 'Clinical Safety'\]/)
  assert.match(doctorPortal, /patientIdOverride=\{selectedConsultationPatient\.id\}/)
  assert.match(doctorPortal, /consultationIdOverride=\{selectedConsultation\.id\}/)
  assert.match(doctorPortal, /id: 'population-health', label: 'Population Health'/)
  assert.match(doctorPortal, /<PopulationHealthOS sessionOverride=\{\{ role: 'doctor', user: doctor \}\}/)
})

test('the global header no longer duplicates Health Passport and Clinical Safety navigation links', () => {
  assert.doesNotMatch(app, /navigate\('health-os'\)/)
  assert.doesNotMatch(app, /navigate\('clinical-safety'\)/)
  assert.match(app, /path\.startsWith\('\/population-health'\)/)
  assert.match(phaseNavigation, /title: 'Population Health', href: '\/population-health'/)
  assert.equal((phaseNavigation.match(/title: 'Population Health'/g) || []).length, 1)
})

test('Phase 4 is backed by persistent programme, task, campaign, stock and aggregate-metric tables', () => {
  for (const table of [
    'gd_population_programs',
    'gd_population_tasks',
    'gd_health_campaigns',
    'gd_population_stock',
    'gd_population_metrics',
    'gd_patient_data_requests',
    'gd_consent_history',
    'gd_file_access_events',
  ]) {
    assert.match(phase4Sql, new RegExp('CREATE TABLE IF NOT EXISTS public\\.' + table))
  }
  assert.equal((phase4Sql.match(/ENABLE ROW LEVEL SECURITY/g) || []).length >= 10, true)
  assert.match(populationApi, /getActorSession\(req\)/)
  assert.match(populationApi, /getPlatformAdminFromRequest\(supabase, req\)/)
  assert.match(populationApi, /eq\('assigned_to', actor\.id\)/)
  assert.match(populationApi, /Patient accounts may only submit requests about their own data/)
  assert.match(populationUi, /My data rights/)
  assert.match(populationUi, /My assigned tasks/)
  assert.match(populationUi, /Create programme/)
})

test('Phase 1 care-plan tasks flow into the Phase 4 doctor follow-up queue', () => {
  assert.match(carePlanApi, /rpc\('gd_create_care_plan_bundle'/)
  assert.match(carePlanApi, /p_tasks: tasks/)
  assert.match(carePlanApi, /p_population_tasks: populationTasks/)
  assert.match(carePlanApi, /assigned_to: access\.actor\.id/)
  assert.match(carePlanApi, /carePlanId: plan\.id/)
  assert.match(healthPassportUi, /follow-up task\(s\) added to Population Health/)
  assert.match(hardeningSql, /carePlanTaskId/)
  assert.match(populationApi, /rpc\('gd_update_population_task_status'/)
  assert.match(populationApi, /carePlanSyncWarning/)
  assert.match(populationUi, /originating care-plan task could not be synchronised/)
  assert.doesNotMatch(populationUi, /originating originating/)
})

test('legacy Phase 3 and Phase 4 writes are not exposed as anonymous patient-ID operations', () => {
  assert.match(clinicalApi, /getActorSession\(req\)/)
  assert.match(clinicalApi, /authorizePatientAccess\(supabase, req, patientId, \{ doctorOnly: true \}\)/)
  assert.match(clinicalApi, /getPlatformAdminFromRequest\(supabase, req\)/)
  assert.match(clinicalApi, /Dispensing requires a verified facility-pharmacist role/)
  assert.match(clinicalApi, /Legacy compliance writes are disabled/)
  assert.match(clinicalApi, /This legacy non-AI summary endpoint has been retired/)
  assert.match(clinicalApi, /A patientCode linked to your clinical records is required/)
})

test('Phase 5 AI outputs are deliberately saved, with patient and doctor workflows separated', () => {
  assert.match(aiAssistant, /Save to my Health Passport/)
  assert.match(aiAssistant, /Save advisory to patient record/)
  assert.match(aiAssistant, /POST.*\/api\/health\/ai-records/s)
  assert.match(aiApi, /status: 'saved_by_patient'/)
  assert.match(aiApi, /status: 'pending_human_review'/)
  assert.match(aiApi, /gd_staff_summaries/)
  assert.match(passportApi, /AI-assisted clinical draft/)
})

test('only doctor-approved AI summaries are published in the patient Health Passport', () => {
  assert.match(passportApi, /row\.status === 'approved'/)
  assert.match(passportApi, /Doctor-approved AI-assisted summary/)
  assert.match(aiApi, /eq\('status', 'approved'\)/)
  assert.match(healthPassportUi, /CLINICAL INTELLIGENCE · AI DRAFT REVIEW/)
  assert.match(healthPassportUi, /Approve for patient/)
  assert.match(healthPassportUi, /needs_revision/)
})

test('AI approval atomically updates the summary and safety review through a restricted database function', () => {
  assert.match(aiApi, /rpc\('gd_review_ai_summary_with_event'/)
  assert.match(phase5Sql, /CREATE OR REPLACE FUNCTION public\.gd_review_ai_summary/)
  assert.match(hardeningSql, /CREATE OR REPLACE FUNCTION public\.gd_review_ai_summary_with_event/)
  assert.match(phase5Sql, /UPDATE public\.gd_staff_summaries/)
  assert.match(phase5Sql, /UPDATE public\.gd_safety_reviews/)
  assert.match(phase5Sql, /RAISE EXCEPTION 'Safety-review record is missing; AI review was rolled back\.'/)
  assert.match(phase5Sql, /REVOKE ALL ON FUNCTION public\.gd_review_ai_summary/)
  assert.match(phase5Sql, /GRANT EXECUTE ON FUNCTION public\.gd_review_ai_summary.* TO service_role/)
  assert.match(phase5Sql, /AS \$gdc_ai_review\$/)
  assert.match(phase5Sql, /\$gdc_ai_review\$;/)
})

test('hardening migration secures Phase 1-3 tables and grants transaction functions only to service_role', () => {
  for (const table of [
    'patient_consents', 'clinical_triage_events', 'patient_care_plans', 'care_plan_tasks',
    'clinical_soap_notes', 'health_passport_events', 'advanced_audit_events',
    'medication_orders', 'medication_order_items', 'medication_order_checks',
    'order_verifications', 'lab_results', 'consultation_summaries',
    'phc_patients', 'facility_queue_entries', 'facility_referrals',
    'pharmacy_dispense_records', 'lab_workflow_orders',
    'gd_consent_history', 'gd_assistant_intakes', 'gd_staff_summaries', 'gd_safety_reviews',
    'gd_population_tasks', 'gd_population_programs', 'gd_health_campaigns',
    'gd_population_stock', 'gd_population_metrics', 'gd_file_access_events',
  ]) {
    assert.match(hardeningSql, new RegExp('ALTER TABLE public\\.' + table + ' ENABLE ROW LEVEL SECURITY|%I ENABLE ROW LEVEL SECURITY'))
  }
  assert.match(hardeningSql, /REVOKE ALL ON TABLE public\.%I FROM anon, authenticated/)
  assert.match(hardeningSql, /GRANT ALL ON TABLE public\.%I TO service_role/)
  assert.match(hardeningSql, /ALTER VIEW public\.consultation_ng SET \(security_invoker = true\)/)
  assert.match(hardeningSql, /ALTER VIEW public\.vital_parameters_summary SET \(security_invoker = true\)/)
  assert.match(hardeningSql, /REVOKE ALL ON TABLE public\.consultation_ng FROM anon, authenticated/)
  assert.match(hardeningSql, /SET search_path = pg_catalog, public, extensions/)

  assert.match(hardeningSql, /gd_create_care_plan_bundle/)
  assert.match(hardeningSql, /gd_update_population_task_status/)
  assert.match(hardeningSql, /gd_create_doctor_ai_summary_bundle/)
  assert.match(hardeningSql, /gd_record_patient_consents/)
  assert.match(hardeningSql, /CREATE OR REPLACE FUNCTION public\.gd_patient_has_ai_consent/)
  assert.match(hardeningSql, /Current patient consent is required before publishing an AI-assisted summary/)
  assert.doesNotMatch(hardeningSql, /DROP FUNCTION IF EXISTS public\\.gd_review_ai_summary/)
  assert.match(hardeningSql, /SET search_path = pg_catalog, public/)
})

test('privileged APIs require server-only Supabase service-role credentials', () => {
  assert.match(healthCore, /const key = process\.env\.SUPABASE_SERVICE_ROLE_KEY/)
  assert.match(healthCore, /assigned_to', doctorId\)\.eq\('patient_id', patientId/)
  assert.doesNotMatch(healthCore, /SUPABASE_ANON_KEY/)
  assert.doesNotMatch(healthCore, /VITE_SUPABASE_KEY/)
  assert.match(server, /const supabaseServiceKey = process\.env\.SUPABASE_SERVICE_ROLE_KEY/)
  assert.match(server, /SUPABASE_SERVICE_ROLE_KEY/)
})

test('patient consent is opt-in, loads the latest saved state, and writes consent plus history atomically', () => {
  assert.match(consentUi, /consentItems\.map\(\(item\) => \[item\.type, false\]\)/)
  assert.match(consentUi, /setConsents\(Object\.fromEntries\(consentItems\.map/)
  assert.match(consentApi, /rpc\('gd_record_patient_consents'/)
  assert.match(consentApi, /given: item\.given === true \|\| item\.consent_given === true/)
  assert.match(hardeningSql, /INSERT INTO public\.patient_consents/)
  assert.match(hardeningSql, /INSERT INTO public\.gd_consent_history/)
})

test('critical lab results remain flagged until a doctor acknowledges them with a clinical note', () => {
  assert.match(clinicalApi, /critical_pending_acknowledgement/)
  assert.match(clinicalApi, /doctor_acknowledged: false/)
  assert.match(clinicalApi, /uploaded_by_type: 'doctor'/)
  assert.match(clinicalApi, /abnormal_flag: body\.abnormalFlag === true/)
  assert.match(clinicalApi, /rpc\('gd_create_lab_result_bundle'/)
  assert.match(clinicalApi, /rpc\('gd_acknowledge_lab_result_bundle'/)
  assert.match(hardeningSql, /gd_create_lab_result_bundle/)
  assert.match(hardeningSql, /gd_acknowledge_lab_result_bundle/)
  assert.match(clinicalApi, /req\.method === 'PATCH'/)
  assert.match(clinicalApi, /acknowledgementNote\.length < 10/)
  assert.match(clinicalApi, /critical_lab_result_acknowledged/)
  assert.match(clinicalSafetyUi, /Acknowledge reviewed/)
  assert.match(clinicalSafetyUi, /does not resolve the abnormality/i)
})

test('Phase 5 navigation opens clinical AI mode and Phase 4 exposes shared phase navigation', () => {
  assert.match(phaseNavigation, /assistant=clinical/)
  assert.match(assistant, /initialAssistantMode/)
  assert.match(populationNavigation, /HealthPhaseNavigation activePhase=\{4\}/)
})

test('the consolidated migration contains Phase 4 and Phase 5 reviewer workflow schema', () => {
  const combined = read('../server/SUPABASE_PHASE1_TO_PHASE5.sql')
  assert.match(combined, /gd_population_programs/)
  assert.match(combined, /gd_population_tasks/)
  assert.match(combined, /gd_staff_summaries ADD COLUMN IF NOT EXISTS reviewer_note/)
  assert.match(combined, /gd_safety_reviews ADD COLUMN IF NOT EXISTS staff_summary_id/)
  assert.match(combined, /gd_review_ai_summary/)
})


test('Public Data API permissions remain server-only and do not inherit broad defaults', () => {
  assert.match(hardeningSql, /REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon, authenticated/)
  assert.match(hardeningSql, /REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated/)
  assert.match(hardeningSql, /REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated/)
  assert.match(hardeningSql, /ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public/)
  assert.match(hardeningSql, /REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC/)
})


test('check_password startup diagnostics distinguish RPC failures from a missing function', () => {
  assert.match(server, /check_password RPC diagnostic failed/)
  assert.match(server, /fnError\.code/)
  assert.match(server, /fnError\.message/)
  assert.doesNotMatch(server, /check_password function missing! Run this SQL/)
})
