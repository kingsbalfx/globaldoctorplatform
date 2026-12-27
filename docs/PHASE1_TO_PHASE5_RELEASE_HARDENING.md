# Phase 1–5 Clinical Release Hardening

This release connects the Health Passport, Clinical Safety, Population Health and Advanced AI workflows. It also tightens access to clinical tables. It is not, by itself, regulatory certification or proof of clinical safety.

## Required deployment configuration

Set these in Vercel for **Development, Preview and Production** as appropriate:

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: the server-only service-role secret. Never prefix it with `VITE_`; never expose it to browser code.
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`: browser-safe project URL and anon/public key only.
- `JWT_SECRET`: a strong, random server-side signing secret. Keep it stable across deployments so active session proofs remain verifiable.
- `OPENAI_API_KEY`: required for AI responses; do not expose it as a Vite variable.

The privileged API now refuses to use the anonymous key as a substitute for the service-role key. Missing server configuration should fail closed.

## Supabase migration

For a new database, run `server/SUPABASE_PHASE1_TO_PHASE5.sql` in Supabase SQL Editor. The consolidated migration includes the new hardening functions.

For an existing database that has already run the consolidated Phase 1–5 migration, run:

```sql
-- Supabase SQL Editor
-- Run the complete contents of:
-- server/phase1-to-phase5-hardening.sql
```

This is additive and re-runnable. It enables RLS on Phase 1–3 clinical/facility tables without granting direct anon/authenticated table access. The privileged server APIs use the service-role key. Do not apply this migration until all Phase 1–5 base tables exist.

After the migration, verify the functions are visible in Supabase and test through the application:
- `gd_record_patient_consents`
- `gd_create_care_plan_bundle`
- `gd_update_population_task_status`
- `gd_create_patient_ai_intake_bundle`
- `gd_create_doctor_ai_summary_bundle`
- `gd_review_ai_summary_with_event`
- `gd_create_lab_result_bundle`
- `gd_acknowledge_lab_result_bundle`

## What now happens across phases

1. A doctor saves a Phase 1 care plan. The care plan, its Phase 1 tasks, matching Phase 4 follow-up tasks and Passport event commit in one database transaction.
2. A doctor updates a linked Phase 4 task. Its Phase 1 task and care-plan completion state update in the same transaction.
3. A critical Phase 2 lab result creates its Passport event and an urgent Phase 4 follow-up task in one transaction. A doctor acknowledgement is recorded with a note and closes the linked Phase 4 alert atomically. Acknowledgement is not proof that treatment or escalation is complete.
4. Patient consent and its history are written together. Unchecked consent choices are recorded as not granted; switching a previously granted choice off is recorded as withdrawn.
5. Patient AI intake, doctor AI draft, its safety-review record and its Passport event are saved atomically. A doctor review updates the AI summary, safety review and Passport event together. Only approved summaries are exposed to the patient.

## Validation before production

The GitHub Actions workflow runs `npm ci`, `npm test` and `npm run build` for pushes to the hardening branch and pull requests to main.

Before enabling the release for real patient data, verify:

- Patient A cannot read Patient B's Passport, lab results, tasks or AI records.
- A patient cannot create or acknowledge clinical orders.
- A doctor without an existing clinical relationship cannot open or modify the patient's chart.
- A failed Phase 1/Phase 4 transaction leaves no partial rows behind.
- A critical lab result cannot be acknowledged without a meaningful note and its Phase 4 alert is synchronised.
- AI output remains patient-hidden until a doctor explicitly approves it.
- Vercel Preview and Production both use the correct server-only secrets and the verified production domain.

## Known clinical limitations

Medication checks in this release remain basic completeness and simple text-match checks. They are not a validated drug-interaction, contraindication, renal-dose, pregnancy-safety or paediatric-dose engine. Prescription signing/issuing remains disabled. Do not use these features as a substitute for licensed clinician judgement or a validated clinical decision-support system.
