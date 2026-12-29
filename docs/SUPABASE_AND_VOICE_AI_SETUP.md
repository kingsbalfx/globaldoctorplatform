# GlobalDoctorConnect: Supabase and Voice Support Setup

The Section 3 marketplace, consultation/video/audio, Kora payment, facility and support surfaces are the primary core platform. Phase 1–6 workflows use those shared records. This document explains the ordered database migration and runtime settings.

## 1. Database migration

For a fresh database, run the SQL files below in order. For an existing installation, first compare current tables/functions to the core repair schema and run only approved additive migrations. Each applied file records a service-only migration ID in `gd_schema_migrations`.

1. `SUPABASE_FULL_REPAIR_SCHEMA.sql` (core platform schema)
2. `server/SUPABASE_PHASE1_TO_PHASE5.sql`
3. `server/phase3-hospital-phc.sql` (idempotent Phase 3 base; its tables also ship in the consolidated migration)
4. `server/consultation-chat-audio.sql`
5. `server/phase3-phc-workflows.sql` (required facility PHC workflows)
6. `server/consultation-vitals-phase3.sql` (required consultation vitals and signaling)
7. `server/platform-rate-limit.sql`
8. `server/token-payment-atomic.sql` (required token purchases and prepaid plans)
9. `server/HEALTH_AI_REGISTERED_TOKENS.sql` (optional paid AI billing)
10. `server/phase6-campaign-medication-safety.sql` (required Phase 6 campaign schema and medication screening)

For an existing installation that already has Phase 1–5 base tables, apply `server/phase1-to-phase5-hardening.sql` only if that hardening path is still missing. Do not use it instead of the consolidated migration when the base feature tables do not exist. Run SQL in the Supabase SQL Editor and inspect the target database before applying the core repair file.

The consolidated Phase 1–5 migration is:

`server/SUPABASE_PHASE1_TO_PHASE5.sql`

Run it after the existing core platform schema at the repository root: `SUPABASE_FULL_REPAIR_SCHEMA.sql` (patients, doctors, facilities, appointments, and other main platform tables). It creates the Phase 1–5 feature tables, the legacy prescription compatibility table, support tickets/files/messages/notifications, secure staff access-token/session tables, and Phase 5 AI summary tables.

The migration ledger is available to the service role only. `/api/health` returns `503` with `missingRequired` when the core, Phase 1–5, PHC, consultation media/vitals, shared rate-limit, atomic token-payment or Phase 6 campaign migration IDs are absent. Optional AI billing is reported separately. CI checks the SHA-256 values in `server/migration-manifest.json` with `npm run verify:migrations`; the database ledger records migration IDs and application timestamps.

Phase 3 facility routes require a signed facility session and scope each patient and workflow query to that facility. The live consultation vital transaction validates the signed patient, doctor or facility participant, writes the shared `vital_parameters` row, and inserts a durable `vitals_update` signal in the same database transaction.

Phase 6 dispatch uses the doctor or patient phone only after explicit channel opt-in. Configure `TERMII_WEBHOOK_SECRET` for `/api/health/campaign-delivery-receipt` and `/api/health/campaign-opt-out`; both endpoints require the secret header. Vercel invokes `/api/health/campaign-delivery-worker` every five minutes with `CRON_SECRET` to process due work and retry transient provider failures up to the delivery row's attempt cap.

Token purchases use whole USD amounts from the configured minimum through $10,000. The monthly prepaid plan costs $50 for 500 tokens and lasts 30 days; the yearly prepaid plan costs $500 for 6,000 tokens and lasts 365 days. These are one-time payments with manual renewal; recurring billing is not configured. The server owns both plan prices and token awards. Set `KORA_CHARGE_CURRENCY` to `NGN` or `USD` and set `KORA_USD_EXCHANGE_RATE` to the current NGN per USD rate. Token checkout fails closed when the rate is missing, non-numeric, or not positive. Kora's server-side charge lookup must report the matching reference, currency, and exact expected amount before a wallet can be credited.

For the paid Advanced Clinical AI feature, run this additional migration after the core schema and Phase 1–5 migration:

`server/HEALTH_AI_REGISTERED_TOKENS.sql`

This migration changes patient token balances and patient token-ledger amounts to two-decimal numeric precision while preserving existing whole-token balances. It creates a private AI usage ledger and a server-only atomic billing function. It is additive and does not delete patient or doctor balances. Advanced Clinical AI will refuse to generate a response until this billing migration and its database function are available.

The Phase 1–5 migration does not delete patient records and does not create or enable general production Row Level Security policies. The new Health AI usage ledger has RLS enabled and direct access revoked from `anon` and `authenticated`; its billing function is executable by `service_role` only. Review all other production RLS policies and role grants separately before real patient data is enabled.

## 2. Required Vercel environment variables

Set these in the Vercel project settings for every environment that should run support assignment and voice AI.

### Supabase

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: the server-only service role key. Never expose this as a `VITE_` variable or in browser code.
- `JWT_SECRET`: configure one stable, strong server-side secret consistently for the platform API and Vercel functions. The Clinical AI verifies the same HMAC-signed patient/doctor session proof used by the platform. If unset, the current signing code falls back to `SUPABASE_SERVICE_ROLE_KEY`.

The assigned-staff inbox, one-time staff sign-in, and support message workflow intentionally require the server-side service role key. These actions now share the consolidated `/api/support/tickets` handler to keep the serverless function count lower.

### Support assignment email and customer replies

- `SMTP_USER`: SMTP account username or Gmail address.
- `SMTP_PASS`: SMTP password or Gmail app password.
- `SMTP_HOST`: optional; defaults to `smtp.gmail.com`.
- `SMTP_PORT`: optional; defaults to `587`.
- `SMTP_SECURE`: optional; use `true` for implicit TLS (normally port 465).
- `SMTP_FROM`: optional sender address; defaults to SMTP_USER.
- `SMTP_FROM_NAME`: optional display name; defaults to GlobalDoctorConnect Support.
- `APP_BASE_URL`: public app origin used in staff assignment links, for example `https://globaldoctorplatform.vercel.app`.
- `SUPPORT_BUCKET`: optional private Supabase Storage bucket name; defaults to `support-documents`.

Create the `support-documents` bucket in Supabase Storage as a private bucket. Do not make patient/support uploads public. The API creates temporary signed URLs when an authorised dashboard opens a file.

### OpenAI assistants

- `OPENAI_API_KEY`: required for generated AI responses. Keep it server-side only.
- `OPENAI_SUPPORT_MODEL`: optional model override for platform-support conversations. Defaults to `gpt-6.3-astra` in the current server implementation.
- `OPENAI_HEALTH_MODEL`: optional separate model override for patient Health AI. If unset, it inherits `OPENAI_SUPPORT_MODEL`, then the current server default.

Never add these values as `VITE_` variables. The browser calls the server endpoint; the OpenAI key is not sent to the client. Without the key, platform support falls back to basic navigation replies and the Health AI cannot answer normal clinical questions. The server can still return its limited urgent-symptom safety messages before checking the key.

Speech-to-text and spoken replies are provided by the user's browser; they are not a server-side real-time speech model.

## 3. Assigned staff workflow

1. Admin opens Patient Support in the platform admin workspace.
2. Admin enters the assigned staff member's work email address (not a display name).
3. Admin saves the case. The server creates a one-time 24-hour access token and emails a link to that staff mailbox.
4. Staff opens the link. The server consumes the one-time token, creates a 12-hour HttpOnly session cookie, and redirects to `/support/staff`.
5. The staff inbox lists only cases assigned to that signed-in email.
6. Staff can review uploaded documents, update status/internal notes, and reply to the customer. Staff replies are checked against the currently assigned email on the server.

Assignment email will not be delivered unless SMTP is configured and the Supabase feature migration has been run.

## 4. Patient Health AI, platform support, and voice

### Patient Health & Medicines mode

- The Patient portal opens in **Health & medicines** mode by default. Patients can ask symptom and general health questions without first creating a customer-support ticket.
- The UI sends these messages to `/api/support/tickets?module=health-assistant`.
- The separate platform-support mode continues to use `/api/support/tickets?module=assistant` and retains the support-ticket intake requirement.
- The health assistant can explain general symptoms and health concepts, ask focused follow-up questions, describe medicine uses and common safety precautions, provide cautious urgency guidance, and suggest an appropriate type of clinician.
- Specialist suggestions are limited to specialties currently present in the platform directory: General Practitioner, Cardiology, Dermatology, Psychiatry, Pediatrics, Oncology, Orthopedics, Neurology, Urology, Obstetrics & Gynecology/Gynaecologist, and Ophthalmology. For unclear symptoms or a specialty not represented in the directory, the assistant should recommend starting with a General Practitioner or an appropriate local health facility.
- The assistant must not claim a specific doctor is available, diagnose a condition, prescribe, select a medicine for an undiagnosed complaint, calculate an individualized dose, or tell a patient to start, stop, or change a prescribed medicine. For personalized medicine decisions, it directs the patient to a licensed clinician or pharmacist.
- Current symptom patterns that match the server's limited emergency rules are escalated to emergency care instead of routine specialist booking. These rules are a safety net, not a comprehensive or clinically validated triage engine.

### Platform support and voice

- Platform support chat remains available after the user submits a support request.
- Request form: browser speech recognition can dictate the request into the resizable details field before the ticket is submitted.
- Spoken answer: switch Voice on to have the browser's text-to-speech engine read the assistant reply.
- Language: English, Hausa, Yoruba, Igbo, Arabic, and French locales are selected where supported by the user's browser and operating system.

Browser speech recognition and speech synthesis are not available in every browser, operating system, or language pack. A text input path remains available. This is browser-native speech input/output, not a real-time two-way audio session with a dedicated voice model.

### Paid Advanced Clinical AI access and token billing

- The ordinary **Health & medicines** mode remains a general health-information and care-navigation feature. It is not the paid diagnostic/clinical-decision-support mode.
- **Advanced Clinical AI** is a separate feature for registered patient accounts and registered doctor accounts.
- Patient access is authenticated with the server-issued patient session proof. A patient query costs **0.10 token**, deducted from the patient's fractional token wallet.
- Doctor access requires an active doctor profile approved by the platform, with `verified = true`, `license_verified = true`, a recorded licence number, and no expired licence. A doctor query costs **0.10 token**, deducted from accumulated doctor earnings tokens.
- Each successfully generated and released Advanced Clinical AI response costs exactly 0.10 token. Authentication failures, ineligible accounts, insufficient balances, missing billing migration, model failures, timeouts, and empty responses do not result in a deduction.
- The deduction is performed after a valid model response is generated and before the response is returned to the browser. PostgreSQL row locks protect the balance update from concurrent overspending.
- Advanced Clinical AI balance and usage transactions are handled on the server. Do not accept an actor ID, balance, or requested price as proof of identity or as billing authority from the browser.
- Run `server/HEALTH_AI_REGISTERED_TOKENS.sql` before enabling this feature. If the migration has not been run, the API fails closed before sending the clinical prompt to the model.
- The patient and doctor interfaces show the current token balance and the 0.10 token query cost.

### Clinical, medication, and privacy limits

This release includes a paid, registered-account clinical decision-support mode for patients and approved doctors. It is **not** a clinically validated medical-grade diagnostic system or autonomous prescribing system, emergency service, or live drug-interaction checker. The doctor interface may draft prescription wording for clinician review, but it does not issue, sign, save, or transmit a prescription. It does not currently retrieve from a verified, continuously updated clinical guideline, formulary, or drug-monograph database. The AI prompt alone cannot make medical answers complete or clinically authoritative.

The health API sends recent chat turns as conversation context and sets `store: false` in its OpenAI Responses API request. This route does not write the chat transcript to Supabase. Support/assistant, chat, audio-upload, video-signal and ICE configuration endpoints use a database-backed shared rate limiter. The limiter hashes observed client IP and actor identifiers before storing keys and fails closed if its database function is unavailable. Configure and verify forwarded client IP handling at the hosting edge, review thresholds under real traffic, and monitor database rate-limit table growth. This does not replace a full privacy notice, vendor data-processing review, access-control assessment, abuse monitoring, service budget or retention policy.

Before the Health AI is used for real clinical decision-making, complete all of the following:
- Have licensed doctors and pharmacists review and approve the scope, symptom escalation rules, medicine content, and patient-facing language.
- Add a maintained, licensed medicines knowledge source for indications, contraindications, pregnancy/paediatric cautions, adverse effects, and drug-drug interactions. Do not rely on model memory for interaction checking or patient-specific dosing.
- Validate clinical content against approved and current national/local guidance; run clinical red-team testing covering children, pregnancy, older adults, chronic disease, allergies, overdose, self-harm, emergencies, and misleading/incomplete patient histories.
- Complete privacy, consent, data-retention, security, role-access, and applicable Nigerian/international regulatory reviews before enabling real patient use. For Nigeria, assess the product's intended purpose against NAFDAC's [Software as a Medical Device registration guideline](https://nafdac.gov.ng/wp-content/uploads/Files/Resources/Guidelines/DR_And_R_Guidelines/Guidelines-for-Registration-of-Software-as-a-Medical-Device-SaMD-in-Nigeria.pdf), including its clinical evaluation, technical validation, clinical validation, classification, and registration requirements where applicable.
- Provide clinician escalation and an auditable process for reviewing safety incidents and outdated content.

Do not market this implementation as a medical-grade or fully validated clinical AI until those release gates have been independently completed.

## 5. Clinical Safety and Health Passport tables

Clinical Safety uses these Phase 2 tables:

- `public.medication_orders`
- `public.medication_order_items`
- `public.medication_order_checks`
- `public.order_verifications`
- `public.lab_results`
- `public.consultation_summaries`

The separate legacy prescription API uses `public.prescriptions`. Do not confuse it with `public.medication_orders`; both tables are included for compatibility.

Health Passport reads:

- `public.health_passport_events`
- `public.patient_consents`
- `public.patient_care_plans`
- `public.care_plan_tasks`
- `public.clinical_soap_notes`
- `public.clinical_triage_events`
- `public.patient_files`
- `public.prescriptions`
- Phase 2 and Phase 3 clinical/facility record tables.
- Phase 4 `public.gd_consent_history`.

If PostgREST reports a schema-cache error after running the migration, run:

`NOTIFY pgrst, 'reload schema';`

## 6. Deployment verification

Before production patient use:

- Run the migration in the intended Supabase project.
- Set all Vercel server environment variables.
- Confirm the Storage bucket is private and upload/download ACLs are tested.
- Test staff assignment with a real staff mailbox and a different staff account.
- Test staff access after the 24-hour one-time link and 12-hour session expiry rules.
- Test support customer email replies and bounced/failed SMTP handling.
- Test support dictation and playback on the browsers and languages you intend to support.
- Test medication, lab, consultation-summary, and Health Passport reads against real migrated test records.
- Apply reviewed RLS policies, MFA, and admin authentication before production PHI is enabled.

A successful Vercel build only verifies the frontend/serverless bundle. It does not prove Supabase migrations, email credentials, OpenAI credentials, storage policy, clinical safety, or regulatory compliance are configured correctly. Consultation audio notes require the private `consultation-audio` bucket migration. Voice calls use the same WebRTC consultation panel as video, so both users need working browser media permissions and network connectivity; TURN should be configured for restrictive networks.
