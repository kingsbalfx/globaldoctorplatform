# GlobalDoctorConnect: Supabase and Voice Support Setup

This document explains the database migration and runtime settings needed for the Phase 1–5 workflows, including assigned support staff and the support voice assistant.

## 1. Database migration

First run `SUPABASE_FULL_REPAIR_SCHEMA.sql` from the repository root only if this Supabase project does not already have the core platform tables. Then run the consolidated Phase 1–5 migration in the Supabase SQL Editor:

`server/SUPABASE_PHASE1_TO_PHASE5.sql`

Run it after the existing core platform schema at the repository root: `SUPABASE_FULL_REPAIR_SCHEMA.sql` (patients, doctors, facilities, appointments, and other main platform tables). It creates the Phase 1–5 feature tables, the legacy prescription compatibility table, support tickets/files/messages/notifications, secure staff access-token/session tables, and Phase 5 AI summary tables.

The migration is idempotent for the included feature tables. It does not delete patient records and does not create or enable Row Level Security policies. Production RLS policies and role-based grants must be reviewed separately before real patient data is enabled.

## 2. Required Vercel environment variables

Set these in the Vercel project settings for every environment that should run support assignment and voice AI.

### Supabase

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: the server-only service role key. Never expose this as a `VITE_` variable or in browser code.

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

### AI support assistant

- `OPENAI_API_KEY`: required for generated AI support responses. Keep it server-side only.
- `OPENAI_SUPPORT_MODEL`: optional model override. Defaults to `gpt-6.3-astra` in the current server implementation.

Without OPENAI_API_KEY, the widget falls back to deterministic basic navigation replies. Speech-to-text and spoken replies are provided by the user's browser; they are not a server-side real-time speech model.

## 3. Assigned staff workflow

1. Admin opens Patient Support in the platform admin workspace.
2. Admin enters the assigned staff member's work email address (not a display name).
3. Admin saves the case. The server creates a one-time 24-hour access token and emails a link to that staff mailbox.
4. Staff opens the link. The server consumes the one-time token, creates a 12-hour HttpOnly session cookie, and redirects to `/support/staff`.
5. The staff inbox lists only cases assigned to that signed-in email.
6. Staff can review uploaded documents, update status/internal notes, and reply to the customer. Staff replies are checked against the currently assigned email on the server.

Assignment email will not be delivered unless SMTP is configured and the Supabase feature migration has been run.

## 4. Voice support workflow

- Request form: browser speech recognition can dictate the request into the resizable details field before the ticket is submitted.
- Assistant chat: after a support request is submitted, the chat sends text to `/api/support/tickets?module=assistant` through the consolidated support API.
- AI answer: when OPENAI_API_KEY is configured, the server calls the OpenAI Responses API. The key is never sent to the browser.
- Spoken answer: switch Voice on to have the browser's text-to-speech engine read the assistant reply.
- Language: English, Hausa, Yoruba, Igbo, Arabic, and French locales are selected where supported by the user's browser and operating system.

Browser speech recognition and speech synthesis are not available in every browser, operating system, or language pack. A text input path remains available.

The assistant is restricted to non-clinical platform support. It must not diagnose, interpret lab results, recommend medicines, prescribe, or provide treatment instructions. Clinical questions are directed to a licensed clinician; possible emergencies are directed to local emergency services.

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

A successful Vercel build only verifies the frontend/serverless bundle. It does not prove Supabase migrations, email credentials, OpenAI credentials, storage policy, clinical safety, or regulatory compliance are configured correctly.
