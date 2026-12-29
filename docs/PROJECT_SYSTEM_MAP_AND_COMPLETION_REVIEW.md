# GlobalDoc Connect — system map and completion review

## Purpose and status language

This review maps the repository's current runtime, phase structure, connections and known boundaries. It is based on source, SQL, configuration and documentation in this checkout. It does not verify the live Supabase project, Vercel settings, provider credentials, clinical governance or production behaviour.

- **Implemented** means a UI/API/schema path is present in the repository.
- **Partial / gated** means code exists but an external service, migration, validation step or operational control is still required.
- **Unconnected** means code or a document exists but the current main application/backend path does not route to it.
- **Additional** means a platform feature sits beside the Phase 1–6 clinical sequence.
- **Upgrade** means a recommended follow-up; it is not evidence that the feature is absent unless the review says so.

“Implemented” is a code status, not a production or clinical release approval.

## 1. Root application and request path

```mermaid
flowchart TD
  Browser[Browser or Capacitor WebView] --> Html[index.html]
  Html --> Main[src/main.jsx]
  Main --> App[src/App.jsx: path and portal selection]
  App --> Pages[Patient, doctor, facility, admin, support and phase pages]
  Pages --> ApiClient[src/lib/apiFetch.js]
  Pages -. sign-in and OAuth .-> SupaAuth[Supabase Auth client]
  ApiClient --> Rewrite[Vercel /api/* rewrite]
  Rewrite --> VercelEntry[api/index.js]
  VercelEntry --> Express[server/index.js: Express app]
  Express --> CoreRoutes[Marketplace, account, payment, consultation and facility routes]
  Express --> PhaseHandlers[Health, clinical, population, AI and support handlers]
  CoreRoutes --> Supabase[Supabase Postgres and Storage via server service role]
  PhaseHandlers --> Supabase
  Express --> Providers[Kora, Agora/TURN, SMTP, Termii, OpenAI, DrugBank and dose adapter]
  Supabase --> Tables[Core tables plus Phase 1–6 tables and SQL transaction functions]
```

### Main entry points

| Area | Root and connection | Current role |
|---|---|---|
| Web app | `index.html` → `src/main.jsx` → `src/App.jsx` | Vite-served React app; `App.jsx` maps URL paths to portal/workspace pages and applies portal session state. |
| API | `vercel.json` → `api/index.js` → `server/index.js` | `/api/*` requests are rewritten to one Vercel Express function. The Express app contains older platform routes and mounts the newer feature handlers. |
| Database | `src/lib/supabaseClient.js` and the server Supabase client | Browser Supabase use in active call sites is for Auth flows. An exported `getDoctorProfile` helper also queries `doctors`, but no call site was found. Feature data otherwise goes through the server API; server handlers use the service-role client. |
| Mobile | `capacitor.config.json` → `android/` | Android Capacitor shell packages the root `dist` web app. The repository does not establish a signed store release or a completed native release pipeline. |
| Deployment | Vite, `vercel.json`, `.github/workflows/` | Vercel hosts the static app and single API function. CI is configured to install dependencies, run source tests and build. |

The app has a custom path-to-view switch in `src/App.jsx`, not a separate routing package. Server session proofs and role checks are used by API workflows; several older portal paths and newer phase handlers have different request/auth conventions and should be audited together.

## 2. Phase 1–6 clinical workflows layered on the primary core

The dependency direction is from the primary core into each clinical phase. Phases use the same patient, doctor, facility, consultation, payment and support records and return clinical events or operational status to that core.

```mermaid
flowchart TB
  subgraph Core[Section 3 · Primary core platform]
    Market[Marketplace and accounts]
    Consult[Consultations · video · audio · chat]
    Pay[Kora payments and wallets]
    Facilities[Facility network and PHC portal]
    Support[Support and service operations]
    CoreData[Shared identity, consultation, facility and transaction records]
    Market --> CoreData
    Consult --> CoreData
    Pay --> CoreData
    Facilities --> CoreData
    Support --> CoreData
  end
  CoreData <--> P1[Phase 1 · Health Passport and care plans]
  CoreData <--> P2[Phase 2 · Clinical safety]
  CoreData <--> P3[Phase 3 · Facility PHC workflows]
  CoreData <--> P4[Phase 4 · Population health]
  CoreData <--> P5[Phase 5 · AI workflow]
  CoreData <--> P6[Phase 6 · Campaign and medication safety]
  P1 -->|care-plan tasks| P4
  P2 -->|critical lab follow-up| P4
  P6 -->|screening audit and order bundle| P2
  P4 -->|campaign consent and delivery state| CoreData
```

| Phase | Implemented scope in this repository | Connections to other phases | Status and boundary |
|---|---|---|---|
| **1 — Health OS / Passport** | Patient consent, Health Passport timeline, triage, care plans/tasks and structured notes. UI: `AdvancedHealthOS.jsx`; handlers: `server/handlers/health/`; schema: `server/phase1-health-os.sql`. | Care-plan tasks create linked Phase 4 follow-up tasks and Passport events. Consent gates Phase 5 AI intake/review and patient access to approved AI records. Phase 2 clinical events also appear in the Passport. | **Implemented.** Depends on the core schema and the Phase 1–5 migration/hardening being applied to the target database. Triage rules are only a limited safety net. |
| **2 — Clinical Safety** | Medication orders, lab results, consultation summaries and clinician review flows. UI: `ClinicalSafetyOS.jsx`; handler: `server/handlers/clinical/medication-orders.js`; schema: `server/phase2-clinical-safety.sql`. | Medication orders and consultation summaries write Passport events. Critical lab results create urgent Phase 4 follow-up tasks. Phase 6 adds licensed medication screening before a medication draft is persisted. | **Implemented with clinical limits.** Orders are unsigned drafts. Basic checks are not a validated drug-interaction or dosing engine. |
| **3 — Hospital / PHC operations** | Facility-scoped patient queue, triage, referrals, pharmacy dispense and lab workflow APIs and UI. UI: `FacilityPhcWorkspace.jsx` in the Facility Portal; routes: `server/routes/facility-phc.js`; schema: `server/phase3-hospital-phc.sql` plus `server/phase3-phc-workflows.sql`. | Reads core facility and patient records; writes queue, triage, referral, prescription dispense and lab states back to the shared facility record. Facility triage readings recorded against a linked active consultation are mirrored into the consultation vital stream through `gd_save_consultation_vital` (`p_source = 'facility_triage'`, `p_actor_type = 'facility'`), so the assigned doctor receives them live through the same `vitals_update` signal the live consultation vitals panel reads. | **Implemented in source.** The triage-to-consultation vital bridge is covered by `tests/phase3-phc-workspace.test.js`. Database migration application and synthetic facility-boundary integration execution remain environment checks. |
| **4 — Population health and governance** | Programs, assigned tasks, campaigns, stock/metrics, data requests, consent history, role permissions and file-access audit records. UI: `PopulationHealthOS.jsx`; handler: `server/handlers/health/population.js`; schema: `server/phase4-population-health.sql`. | Receives Phase 1 care-plan follow-ups and Phase 2 critical-lab urgent tasks. Phase 6 reads Phase 4 campaigns and adds channel-specific consent/delivery records. | **Implemented.** Data access is server-mediated. External campaign delivery still depends on provider setup and delivery operations. |
| **5 — AI workflow** | AI intake/summary persistence, doctor review/approval, AI usage billing and patient-facing/support assistant routes. UI includes `HumanoidAssistant.jsx` and Phase 1 Health OS review panels; handlers include `ai-records.js` and support ticket AI. | Requires Phase 1 consent. Patient/doctor summaries are persisted with review state and Passport events; approved patient summaries are consent-gated. Token billing requires `server/HEALTH_AI_REGISTERED_TOKENS.sql`. | **Partial / gated.** OpenAI credentials and migrations are external. Outputs are not clinically validated; the assistant is not a diagnostic or prescribing system. |
| **6 — Campaign and medication safety** | Per-channel consent, doctor phone profiles, suppression records, bounded automatic retries, provider receipt and opt-out webhook routes, DrugBank lookup/DDI checks, dose-adapter contract and medication-screening audit. | Delivery consumes Phase 4 campaign records and opt-ins, checks suppression before send, and writes status back to the shared core. Medication screening gates Phase 2 order creation and persists the order, screening audit and Passport event together. | **Implemented in source; provider and clinical gates remain.** Termii, SMTP and licensed DrugBank credentials plus a contracted dose-screening adapter are deployment requirements. |

### Cross-phase connections

```mermaid
flowchart LR
  P1[Phase 1: consent, care plan, Passport] -->|care-plan follow-ups| P4[Phase 4: assigned tasks and population health]
  P2[Phase 2: orders, labs, summaries] -->|critical lab follow-up| P4
  P2 -->|clinical event| P1
  P1 -->|active consent| P5[Phase 5: AI intake and clinician review]
  P5 -->|approved summary + event| P1
  P4 -->|active campaign| P6[Phase 6: channel delivery]
  P6 -->|screened draft + audit + event| P2
  P6 -->|delivery consent/status| P4
  Core[Section 3: marketplace, consultations, Kora, facilities and support]
  Core -->|shared records and transactions| P1[Phase 1: Health Passport]
  Core -->|consultation and patient data| P2[Phase 2: Clinical safety]
  Core -->|facility-scoped records| P3[Phase 3: PHC operations]
  Core -->|campaign audiences and state| P4[Phase 4: Population health]
  Core -->|consent and billing| P5[Phase 5: AI workflow]
  Core -->|opt-in, delivery and screening| P6[Phase 6: Campaign and medication safety]
```

The repository implements cross-phase database transactions for the care-plan bundle, task status, AI intake/review, critical-lab follow-up/acknowledgement, medication order and consultation summary. The cross-phase chain is therefore more than a set of UI tabs, but its runtime completion still depends on the target database having the matching functions and tables.

## 3. Primary core platform foundation

These features form the platform foundation for every numbered clinical phase. Each Phase 1–6 workflow depends on the shared account, consultation, patient, doctor, facility, payment or support surfaces as applicable, and writes its clinical or operational result back to those records.

- **Marketplace and accounts:** doctor discovery, patient/doctor sign-in, appointment scheduling, availability, reviews and referrals. These services provide the people and consultation records used across all phases.
- **Consultations and communication:** video, audio, text chat, durable signaling, reconnect/ICE restart, audio notes and live audio-only calls. Live vitals are persisted against the consultation and signaled to all participants. Audio-note files use private Supabase Storage.
- **Kora payments and wallets:** checkout and server-side verification, patient token purchase, prepaid plans, consultation accounting and wallet ledgers. Credits use atomic receipts and exact provider amount/reference/currency checks.
- **Facilities:** facility identity, scoped patient records, assisted consultation and PHC workflows for queues, triage, referrals, dispensing and labs.
- **Support:** public intake, ticket tracking, assigned staff inbox, private support files, email replies and support assistant. Support operations share the platform's identity and audit boundary.
- **Legal/accessibility/localization:** terms/privacy pages, consent UI, language selection and accessibility controls. Their presence does not establish legal compliance or regulatory approval.
- **Android shell:** Capacitor project targets the root web build. It is an additional packaging target, not a separate native feature set in this repository.

## 4. Completion marks

### Implemented in source

- The main React app, portal pages, custom URL navigation and lazy-loaded workspaces.
- A single Express/Vercel API entry, `server/index.js`, that wires middleware and mounts 16 domain route modules from `server/routes/` plus the phase feature handlers.
- Core Supabase schema and Phase 1–6 SQL assets, plus chat-audio, shared-rate-limit and atomic token-payment migrations. A service-only migration ledger is checked by `/api/health`.
- Token purchase enforces a whole-USD amount between the configured minimum and $10,000; monthly prepaid plan is $50 for 500 tokens/30 days; yearly prepaid plan is $500 for 6,000 tokens/365 days. Provider verification and database crediting are idempotent. Plans are paid once and renewed manually; automatic recurring billing is not implemented.
- Consultation video UI stays mounted while patients switch consultation tabs; authenticated signals use a database sequence across serverless instances, ICE restart is attempted after recoverable connection loss, and chat supports preview/send/playback of audio notes and in-call voice controls.
- Database-backed rate limits cover support/assistant requests, chat, audio uploads, video signaling and ICE configuration after `server/platform-rate-limit.sql` is applied.
- Phase 1–6 workflow paths connected to the Section 3 primary core, including Passport vitals persistence, Phase 3 facility PHC UI/APIs, and Phase 6 campaign controls.
- Live consultation vitals transaction and durable signal event. Patient, doctor and facility views use signed participant sessions, and Phase 1/3 read the shared vital record. Phase 3 facility triage written against a linked consultation is stored through the same vitals transaction, marked with `source = 'facility_triage'`, and becomes idempotent through the recorded `vital_ids`.
- Shared actor-session proof verification used by the Express entry point and the newer server handlers. Both signing schemes live in `server/auth/actor-session-proof.js`: the 30-day actor-session proof and the legacy 7-day consultation `action_proof` that older clients still send. `server/index.js` no longer defines its own signer or verifier. All 16 domain route modules live under `server/routes/` (`accounts`, `admin`, `chat`, `clinical`, `consultation-vitals`, `consultations`, `doctors`, `facility`, `facility-phc`, `labs`, `marketplace`, `payments`, `referrals`, `system`, `tokens`, `video-signal`); `server/index.js` only builds the app, wires middleware and mounts them.
- Phase 6 doctor phone profiles, hashed suppression checks, STOP/UNSUBSCRIBE handling, delivery receipt webhook and scheduled bounded retry worker.
- Synthetic-user integration tests covering Patient A/B record isolation, consultation vitals signaling and facility boundaries. They need an isolated Supabase project and synthetic fixture environment variables to execute.
- CI configuration that installs dependencies, verifies migration checksums, runs source tests and builds the frontend on configured pushes and pull requests.

### Partial, pending or not demonstrated as complete

- **Live database:** migration state, schema-cache state, Storage bucket privacy, live RLS/grants and production data are not verified by this repository review.
- **Provider setup:** credentials and service contracts for OpenAI, Kora, Agora/TURN, SMTP, Termii and DrugBank are deployment-specific. Kora token checkout also requires an operator-maintained, current `KORA_USD_EXCHANGE_RATE`; checkout fails closed without a valid rate. A real dose-screening adapter is explicitly not bundled.
- **Clinical release:** clinical review, vendor validation, local formulary coverage, incident response and regulatory assessment remain release gates. Medication ordering does not issue signed prescriptions.
- **Security/operations:** production debug data is hidden and reminder processing requires `CRON_SECRET`. Admin MFA, full route-by-route authorization review, provider/queue monitoring, rate-limit cleanup metrics and incident/restore drills still need operational evidence. The shared rate limiter fails closed if its database function is unavailable.
- **End-to-end proof:** repository tests include source-shape assertions. They do not prove Supabase functions, provider credentials, role boundaries or workflows against live services. Local test/build commands could not run in the available shell because `npm` is not installed or on PATH.
- **Migration/runtime verification:** the new `phase3-phc-workflows`, `consultation-vitals-phase3` and updated Phase 6 migrations still need to be applied to the target Supabase database and checked through `/api/health`.
- **Actor/session boundary:** consultation start/end, signaling, vital writes, PHC workflows, facility registration/referral redemption, patient files and records, appointments, notifications, clinical notes, prescriptions, lab orders, token balance/deduction and patient Kora verification now validate signed actor sessions and scope identifiers to the signed participant.
- **End-to-end proof:** synthetic integration tests are present, but they were not executed here because the shell lacks Node/npm and no isolated Supabase synthetic fixture was configured.
- **Route modularization:** the core, payment, marketplace and facility route groups are now split out of `server/index.js` into `server/routes/` modules, so the entry file only wires configuration, middleware and route registration. Route-coupled tests now load route modules through `tests/serverSource.js` instead of asserting against the entry file.
- **Android release:** the wrapper is present, but signed release, store configuration and native-device acceptance are not established here.

### Known product limits

- General Health AI and Advanced Clinical AI are informational/decision-support workflows, not validated medical devices, emergency services or autonomous clinicians.
- Emergency pattern matching is limited and cannot safely rule out an emergency.
- Unsigned medication drafts remain clinician work products. The basic checks described in Phase 1–5 docs are not a full drug safety engine.
- Phase 6 only persists after complete licensed interaction and dose screening. Its external provider acceptance status is not handset/mailbox delivery confirmation.
- Campaign retry timing and receipt handling are implemented in source, but provider webhook configuration and delivery behavior require a live Termii integration test.
- Browser speech recognition and speech synthesis depend on browser/device support; this is not a dedicated real-time voice model.
- Some older marketplace and payment endpoints still use legacy authorization conventions. The shared proof validator is in place, while a full route-by-route authorization refactor and privileged-account MFA remain outstanding.

## 5. Findings that should be addressed

### High priority

1. **Legacy server and credential:** the unused root `index.js` was removed. Rotate its embedded credential if it was ever valid in a reachable environment.
2. **Local API fallback:** fixed. Local development uses the current origin or explicit `VITE_API_BASE`; it no longer silently falls back to the production API.
3. **Database install path:** README, Vercel guide and Supabase/voice guide document the ordered core, Phase 1–5, audio, shared-rate-limit, required atomic token-payment and optional migrations. The runtime health check reports missing required ledger entries.
4. **Operations OS:** retired and redirected to `/facility`; the Facility Portal now exposes facility-scoped Phase 3 queue, triage, referral, pharmacy and lab workflows.
5. **Setup documentation:** README and deployment guide now describe the Kora + Supabase + signed-session implementation.
6. **Token amounts and credits:** purchase quotes and plan prices are server-owned; provider callbacks are checked against the saved payment reference, currency and amount; token wallet, ledger, subscription and payment status update atomically. The configured FX rate and live Kora account are deployment requirements, and monthly/yearly plans are prepaid with manual renewal.

### Next upgrades

- Shared signed actor-session proof validation is consolidated for the Express core and feature handlers. Finish the route-by-route authorization review and add MFA for privileged accounts.
- The explicit CORS allowlist and shared database-backed rate limits for consultation media and support/assistant endpoints are implemented. Continue extending route-specific policy after an authorization review.
- Synthetic-user integration tests now cover patient A/B isolation, consultation vitals signaling and facility boundaries. Add assigned/unassigned clinician, admin action, campaign withdrawal and provider failure cases to the isolated test suite.
- A migration ID ledger and `/api/health` schema preflight are implemented. The migration manifest records source SHA-256 checksums and CI verifies them; the DB ledger tracks applied IDs, not source hashes.
- Consultation vitals, video signaling, Phase 3 PHC and the remaining core/payment/marketplace/facility route groups are split into 16 domain modules under `server/routes/` while `server/index.js` remains the single Express entry. Next: finish the route-by-route authorization review. The legacy 7-day consultation proofs now live beside the 30-day actor-session scheme in `server/auth/actor-session-proof.js`, so both keep verifying while clients move over.
- `/api/health` checks the required Phase 3, vitals, Phase 6 and billing migrations. Add provider-status and queue-backlog metrics after external webhook credentials are configured.
- Track data retention, export/deletion fulfilment, encryption responsibilities and audit coverage as implemented controls with evidence, instead of relying on broad README compliance claims.
- `myapp/` (unreferenced stock Vite starter) and `public/phase4-board.html`, `public/phase4-compliance.html`, `public/phase5-board.html` (unreferenced local-storage prototypes) were removed; `.vite-email-build-check/` is ignored generated output. Nothing in the active application referenced them.

## 6. Migration and provider dependency map

| Order | Repository file / setting | Role |
|---:|---|---|
| 1 | `SUPABASE_FULL_REPAIR_SCHEMA.sql` | Core tables, only for a new database or an explicitly approved core repair. Confirm existing data/schema before running. |
| 2 | `server/SUPABASE_PHASE1_TO_PHASE5.sql` | Consolidated Phase 1–5 feature schema and hardening path for a fresh installation after core schema. |
| 2a | `server/phase1-to-phase5-hardening.sql` | Existing-install hardening path when Phase 1–5 base tables exist and this hardening update is still missing. |
| 3 | `server/phase3-hospital-phc.sql` | Idempotent PHC base tables/triggers; those tables are also in the consolidated Phase 1–5 migration. |
| 4 | `server/consultation-chat-audio.sql` | Private audio storage, chat attachment columns and the database-backed video signal sequence. |
| 5 | `server/phase3-phc-workflows.sql` | Facility-scoped queue, referral, pharmacy and lab workflow columns, indexes and server-only table grants. |
| 6 | `server/consultation-vitals-phase3.sql` | Consultation-linked vital persistence, facility ownership, idempotency and atomic `vitals_update` signaling. |
| 7 | `server/platform-rate-limit.sql` | Shared database-backed API rate-limit function and private counter table. |
| 8 | `server/token-payment-atomic.sql` | Required idempotent payment and administrator-credit receipts, token wallet/ledger updates and prepaid subscription records. |
| 9 | `server/HEALTH_AI_REGISTERED_TOKENS.sql` | Optional Advanced Clinical AI usage ledger and atomic billing function. |
| 10 | `server/phase6-campaign-medication-safety.sql` | Campaign consent/suppression/delivery/retry schema, doctor phone fields and medication-screening transactions. |

Do not run every schema variant just because it is present. The deployment owner should select the applicable path, review changes against the target database, and verify the resulting function signatures and grants.

| Provider | Used for | Required condition / present limit |
|---|---|---|
| Supabase | Postgres, Auth, Storage | Project URL, server service-role key, browser public key, selected SQL path, private bucket policies and grants. |
| OpenAI | Support and Health AI responses | Server-only API key and configured model. No clinical validation follows from an API response. |
| Kora | Payments and payment verification | Server secret, `KORA_CHARGE_CURRENCY`, current positive `KORA_USD_EXCHANGE_RATE` and server-side verified charge details. |
| Agora + TURN | Video calling connectivity | Agora credentials; TURN config improves network traversal. No provider config means video cannot be treated as available. |
| SMTP/Nodemailer | Support assignment/replies and email campaigns | SMTP credentials and sender setup. |
| Termii | SMS/WhatsApp campaign sends, STOP keywords and delivery receipts | API key, sender/template/device configuration, `TERMII_WEBHOOK_SECRET`, configured receipt/opt-out callbacks and recipient opt-in. Provider acceptance is not final delivery. |
| DrugBank + dose adapter | Medication interaction/product and dose screening | Licensed DrugBank key and a separately built/contracted dose adapter. No adapter implementation or vendor key is included. |

## 7. Review boundary

This review did not connect to Supabase or external providers, inspect Vercel settings, apply migrations, or execute tests/builds. Node/npm are unavailable in the current shell and no isolated synthetic Supabase fixture was configured. Apply the ordered migrations in a non-production project, verify `/api/health`, and run the source and synthetic integration suites there before production use.
