# Phase 1–5 Clinical Release Hardening

This release connects the Health Passport, Clinical Safety, Population Health and Advanced AI workflows. It also tightens access to clinical tables. It is not, by itself, regulatory certification or proof of clinical safety.

## Required deployment configuration

Set these in Vercel for **Development, Preview and Production** as appropriate:

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: the server-only service-role secret. Never prefix it with `VITE_`; never expose it to browser code.
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`: browser-safe project URL and anon/public key only.
- `JWT_SECRET`: a strong, random server-side signing secret. Keep it stable across deployments so active session proofs remain verifiable.
- `OPENAI_API_KEY`: required for AI responses; do not expose it as a Vite variable. Add it to every Vercel environment where the assistant will run (Production and Preview are separate targets).
- `OPENAI_HEALTH_MODEL`: optional server-only model override for patient-facing Health AI. The default is `gpt-6.3-astra`; use a model ID enabled for your OpenAI API project.

The privileged API now refuses to use the anonymous key as a substitute for the service-role key. Missing server configuration should fail closed. Patient-facing Health AI also requires a signed-in patient session and active Medical Data Processing and AI Assistance consent before it can answer personal health questions. A simple greeting is handled locally and does not require an OpenAI request. Upstream OpenAI failures are logged with status/model/request identifiers only; API keys and patient prompts are never logged.

## Supabase migration

For a new database, run `server/SUPABASE_PHASE1_TO_PHASE5.sql` in Supabase SQL Editor. The consolidated migration includes the new hardening functions.

For an existing database that has already run the consolidated Phase 1–5 migration, run:

```sql
-- Supabase SQL Editor
-- Run the complete contents of:
-- server/phase1-to-phase5-hardening.sql
```

This is additive and re-runnable. It enables RLS and revokes direct anon/authenticated table access for Phase 1–5 clinical, Health Passport, AI-review, population-health and audit tables. The service-role APIs remain the write/read path for those records. The privileged server APIs use the service-role key. Do not apply this migration until all Phase 1–5 base tables exist.

Before the migration, confirm the existing target tables and columns match the live project. The migration also changes the two legacy summary views to invoker-security, revokes direct browser access to them, and pins old utility function search paths. After the migration, verify the functions are visible in Supabase and test through the application:
- `gd_patient_has_ai_consent`
- `gd_record_patient_consents`
- `gd_create_care_plan_bundle`
- `gd_update_population_task_status`
- `gd_create_patient_ai_intake_bundle`
- `gd_create_doctor_ai_summary_bundle`
- `gd_review_ai_summary_with_event`
- `gd_create_lab_result_bundle`
- `gd_acknowledge_lab_result_bundle`
- `gd_create_medication_order_bundle`
- `gd_create_consultation_summary_bundle`

## Public Data API boundary

Application data in the `public` schema is accessed through the Express API using the server-only `SUPABASE_SERVICE_ROLE_KEY`. Browser clients use Supabase Auth, but must not query application tables directly through PostgREST.

The hardening SQL therefore revokes table and sequence privileges from `anon` and `authenticated` across the `public` schema, and removes public/anonymous/authenticated execution from public-schema functions. The server role retains its explicit privileges. PostgreSQL-owned future tables, sequences and functions do not inherit browser grants. The production database was verified after the change: all 82 public tables retain RLS, browser roles have zero table-level privileges, and `service_role` retains access to all 82 tables.

Supabase's "RLS enabled, no policy" advisor entries are fail-closed tables, not a reason to add blanket policies. If a future feature genuinely needs direct browser access, first define the exact columns and rows it may access, then add a narrowly scoped policy and the minimum required grants. Do not grant blanket access to clinical, financial, credential, audit or support tables.

The Vercel project's SSO protection is configured for Preview deployments only. Production uses GlobalDoc's own patient, doctor and administrator authentication; re-enabling Vercel SSO on the production Vercel domain would block public visitors before they reach the application login.

## What now happens across phases

1. A doctor saves a Phase 1 care plan. The care plan, its Phase 1 tasks, matching Phase 4 follow-up tasks and Passport event commit in one database transaction.
2. A doctor updates a linked Phase 4 task. Its Phase 1 task and care-plan completion state update in the same transaction.
3. A critical Phase 2 lab result creates its Passport event and an urgent Phase 4 follow-up task in one transaction. A doctor acknowledgement is recorded with a meaningful note and advances the linked Phase 4 task to `in_progress`; it does not complete or close the follow-up. The doctor must separately document treatment, escalation or repeat testing before completing the task.
4. Patient consent and its history are written together. Unchecked consent choices are recorded as not granted; switching a previously granted choice off is recorded as withdrawn. Patient Health AI, Advanced Clinical AI and AI-record saving require the latest Medical Data Processing and AI Assistance consent. The database also checks consent when an AI intake/advisory is saved and when a doctor attempts to approve it for patient viewing.
5. Medication orders, their line items, safety checks and Passport event are saved atomically. Consultation summaries and their Passport events are also saved atomically. Patient AI intake, doctor AI draft, its safety-review record and its Passport event are saved atomically. A doctor review updates the AI summary, safety review and Passport event together. Only approved summaries with current patient consent are exposed to the patient.
6. Doctor inventory and facility metrics are restricted to facilities appearing in the doctor's assigned operational tasks. Campaigns are filtered by audience and scheduled publication time.

## Validation before production

The GitHub Actions workflow runs `npm ci`, `npm test` and `npm run build` for pushes to the hardening branch and pull requests to main.

Before enabling the release for real patient data, verify:

- Patient A cannot read Patient B's Passport, lab results, tasks or AI records.
- A patient cannot create or acknowledge clinical orders.
- A doctor without an active consultation, appointment, clinical record or an explicitly assigned patient-specific Phase 4 task cannot open or modify the patient's chart.
- A failed Phase 1/Phase 4 transaction leaves no partial rows behind.
- A critical lab result cannot be acknowledged without a meaningful note; its urgent Phase 4 task moves to `in_progress` and stays open until separately completed.
- AI output remains patient-hidden until a doctor explicitly approves it while the patient's required AI consents remain active.
- Vercel Preview and Production both use the correct server-only secrets and the verified production domain.

## Known clinical limitations

Medication checks in this release remain basic completeness and simple text-match checks. They are not a validated drug-interaction, contraindication, renal-dose, pregnancy-safety or paediatric-dose engine. Prescription signing/issuing remains disabled. Do not use these features as a substitute for licensed clinician judgement or a validated clinical decision-support system.
