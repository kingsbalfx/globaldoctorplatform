# GlobalDoc Connect

GlobalDoc Connect is a React telehealth and clinical-workflow platform with patient, doctor, facility, platform-admin and support workspaces. This repository contains a working application foundation and guarded clinical workflows. A successful build does not establish legal compliance, clinical validation or readiness for unsupervised patient care.

## Architecture

- **Web:** React 18, Vite 5 and Tailwind CSS. `index.html` loads `src/main.jsx`; `src/App.jsx` selects the portal and workspace from the URL.
- **API:** Express in `server/index.js`. `api/index.js` exports that app as one Vercel function, and `vercel.json` routes `/api/*` to it.
- **Data:** Supabase Auth, Postgres and Storage. Privileged feature data is accessed through server routes using `SUPABASE_SERVICE_ROLE_KEY`; never place this key in a `VITE_` variable.
- **Mobile:** Capacitor Android wraps the web build from `dist`.
- **Payments:** Kora. The current implementation does not use Stripe.
- **Consultation media:** Browser WebRTC with database-backed signaling, ICE recovery and optional TURN. Chat supports text and private audio notes.

## Main workspaces

- Patient portal: doctor discovery, booking, token wallet, consultations, chat, files and Health Passport.
- Doctor portal: consultation workspace, availability, records, clinical workflows, referrals and earnings.
- Facility portal: facility registration, consultations, referrals and facility operations.
- Health OS and Clinical Safety: consent, Passport, care plans, triage, labs, summaries and unsigned medication drafts.
- Population Health: programs, assigned tasks, campaigns and data-rights workflows.
- Support: ticket intake/tracking, assigned staff workflows and support assistance.

Phase 6 campaign delivery and advanced medication screening are gated on explicit consent and configured external providers. Consultations and medication orders do not become autonomous diagnosis or signed prescribing workflows.

## Local development

1. Install the Node.js version used by CI (Node 20) and install locked dependencies:

   ```bash
   npm ci
   ```

2. Copy `.env.example` to `.env`. Set Supabase URL, browser public key, server service-role key and a stable `JWT_SECRET`. For local browser/API development, use `VITE_API_BASE=http://localhost:4000`.

3. Start the API and Vite in separate terminals:

   ```bash
   npm run server
   npm run dev
   ```

The local frontend no longer falls back to the production API when a local request fails. Configure providers only in server-side variables unless a key is explicitly browser-safe.

## Supabase setup

For a new project, review the target schema and apply these migrations in order:

1. `SUPABASE_FULL_REPAIR_SCHEMA.sql` — core platform tables.
2. `server/SUPABASE_PHASE1_TO_PHASE5.sql` — consolidated Health OS, Clinical Safety, hospital/PHC, Population Health, AI workflow and hardening schema.
3. `server/phase3-hospital-phc.sql` — idempotent Phase 3 PHC queue/referral/pharmacy/lab base schema. It is already represented in the consolidated Phase 1–5 schema.
4. `server/consultation-chat-audio.sql` — private audio-note bucket, chat attachment columns and protected signaling tables.
5. `server/phase3-phc-workflows.sql` — facility-scoped workflow fields, indexes and service-only table grants.
6. `server/consultation-vitals-phase3.sql` — consultation-linked vital persistence and atomic participant signaling.
7. `server/platform-rate-limit.sql` — shared API rate-limit table and service-only RPC.
8. `server/token-payment-atomic.sql` — required atomic and idempotent token purchase/prepaid plan credits.
9. `server/HEALTH_AI_REGISTERED_TOKENS.sql` — optional paid Advanced Clinical AI ledger and atomic billing function.
10. `server/phase6-campaign-medication-safety.sql` — campaign consent, doctor phone, suppression, retry and receipt records/functions plus medication screening.

For a database that already has the Phase 1–5 tables but predates the consolidated hardening update, apply `server/phase1-to-phase5-hardening.sql` after confirming all required base tables exist. Do not apply every schema variant in the repository. The detailed setup and compatibility notes are in `docs/SUPABASE_AND_VOICE_AI_SETUP.md`, `docs/PHASE1_TO_PHASE5_RELEASE_HARDENING.md`, and `docs/PHASE6_CAMPAIGN_AND_CLINICAL_MEDICATION_SAFETY.md`.

The migration IDs are tracked in the private `gd_schema_migrations` table. `/api/health` lists missing required and optional migrations. `server/migration-manifest.json` records SHA-256 checksums for SQL sources; CI verifies them with `npm run verify:migrations`. Section 3 of the system map is the primary core platform; Phases 1–6 read and write shared identity, consultation, facility, payment and support records. Kora token and prepaid-plan amounts are fixed on the server; set `KORA_CHARGE_CURRENCY` and the current `KORA_USD_EXCHANGE_RATE` before enabling checkout. A missing or invalid exchange rate makes checkout fail closed.
## Provider configuration

- **Supabase:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY`, `JWT_SECRET`.
- **Kora:** `KORA_SECRET_KEY`, `KORA_CHARGE_CURRENCY`, `KORA_USD_EXCHANGE_RATE`, and the base URL. Use the current NGN per USD rate for NGN checkout.
- **OpenAI:** `OPENAI_API_KEY` and optional server-side model overrides.
- **Email:** SMTP variables in `.env.example`.
- **SMS/WhatsApp:** Termii variables and approved sender/template setup.
- **Video relay:** `VIDEO_TURN_URLS` and either short-lived `VIDEO_TURN_SHARED_SECRET` configured on the TURN server or legacy static TURN credentials. TURN is needed for some restrictive networks.
- **Medication screening:** licensed DrugBank key plus a private adapter for a contracted dose-screening vendor. No dose vendor adapter is shipped in this repository.

## Validation commands

```bash
npm test
npm run build
npm run verify:migrations
```

Tests include source-level regression checks. They do not replace database-backed end-to-end checks with synthetic patients, doctors, facilities and admins, nor provider contract tests.

## Important release boundaries

- Health AI is not a validated medical device, emergency service or clinician replacement.
- Medication drafts are unsigned and require qualified clinician review. Clinical screening depends on licensed, current vendor data and local validation.
- External provider configuration, database migrations, private Storage policies, access review, monitoring, incident response and country-specific legal/clinical approvals must be completed by the deployment owner.
- Privacy and security language in this repository is design intent and workflow documentation, not a certification claim.

See `docs/PROJECT_SYSTEM_MAP_AND_COMPLETION_REVIEW.md` for the architecture map, cross-phase connections, known limits and remediation status.
