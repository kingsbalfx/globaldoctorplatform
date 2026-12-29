# Phase 6 — Campaign delivery and clinical medication safety

## Scope and safety posture

This phase adds SMS, WhatsApp and email campaigns, per-channel consent management, an idempotent delivery queue, and a clinical medication-screening gate.

This code does **not** make a medication order a prescription. Orders remain unsigned drafts. Issuing/signing is deliberately disabled. A production clinical decision-support service requires a current commercial data licence, correct local product coverage, hospital formulary configuration, clinical validation and monitoring.

## Database deployment

Apply **server/phase6-campaign-medication-safety.sql** to Supabase once. It creates:
- **gd_campaign_channel_consents**
- **gd_campaign_deliveries**
- **gd_campaign_suppressions**
- **gd_medication_screening_audits**
- Doctor phone fields, attempt caps, retry timing, provider receipt state and restricted claim/screening transaction functions.

RLS is enabled, table privileges are revoked from **PUBLIC**, **anon** and **authenticated**, and only the server **service_role** can access these objects. Do not add broad browser policies or expose the service-role key.

## Campaign API and workflow

Routes:
- **GET /api/health/campaign-consent** — read the signed-in patient's or doctor's own preferences.
- **POST /api/health/campaign-consent** — body { "channel": "sms|whatsapp|email", "consentGiven": true|false }. This requires an explicit boolean and changes only the signed-in actor's preference.
- **POST /api/health/campaign-delivery** — platform-admin only; body { "campaignId": "...", "channels": ["sms","whatsapp","email"] }.
- **GET /api/health/campaign-delivery-worker** — scheduler-only; Vercel runs this every five minutes with `CRON_SECRET` to dispatch due rows and retry transient failures, capped at five attempts with exponential backoff.
- **POST /api/health/campaign-delivery-receipt** — provider webhook; accepts a provider message id/status and requires `x-termii-webhook-secret` or `x-webhook-secret` matching `TERMII_WEBHOOK_SECRET`.
- **POST /api/health/campaign-opt-out** — provider inbound keyword webhook; requires the same secret and handles STOP, UNSUBSCRIBE, CANCEL, END, QUIT, START and UNSTOP. START removes the suppression hash but does not silently grant campaign consent again.

Campaigns must be active and not scheduled in the future. Each recipient is included only when they have affirmatively opted in to the selected channel; consent is checked again immediately before delivery. Each campaign/actor/channel has a unique idempotency key. Only a small batch is dispatched per request; invoke dispatch again while queued records remain.

Provider requirements:
- SMS uses Termii **POST /api/sms/send** and a sender ID.
- WhatsApp uses Termii template send and requires a configured device ID plus an approved WhatsApp template.
- Email uses the existing SMTP/Nodemailer configuration (**SMTP_HOST**, **SMTP_USER**, **SMTP_PASS**, **SMTP_FROM**).
- Doctors can add or update a profile phone number in the Doctor Portal. Both patient and doctor SMS/WhatsApp delivery still requires explicit per-channel consent. Campaign destination suppression hashes are checked before every send. Phone numbers are normalized to Nigeria's **+234** numbering plan for Termii delivery.

Required server-only environment values are listed in **.env.example**. Add them in Vercel Project Settings → Environment Variables for the desired environments. Never place secrets in **VITE_** variables, source code, client bundles or chat.

A delivery status of **sent** means the provider accepted the request. It does not mean the recipient handset or mailbox confirmed delivery; only a valid receipt webhook changes the row to **delivered**. Provider callbacks and retry behavior must be configured and verified with the live Termii account before production use.

Campaign message content must be general public-health material. Do not insert diagnoses, patient identifiers, prescriptions, lab results or other sensitive clinical information into external campaign content.

## Clinical medication screening

Routes:
- **GET /api/clinical/medication-safety?q=...** — authenticated doctor medicine-directory search through DrugBank.
- **POST /api/clinical/medication-safety** — authenticated doctor screening preview for a patient with an existing doctor-patient relationship.
- **POST /api/clinical/medication-orders** — the medication-order route runs the same server-side screen and persists only after both interaction and dose screening return complete results.

### Required provider integration

1. **DrugBank Clinical API** — commercial DrugBank access is required. The server uses its Product Concept search to map a typed medicine to a licensed normalized product identifier and its DDI API to screen the set of proposed and current products. Set **DRUGBANK_API_KEY**.
2. **Dose screening vendor adapter** — no production vendor key or endpoint is bundled. Build and deploy a private adapter against a contracted Medi-Span or FDB dose-checking service, then set **DOSE_SCREENING_ADAPTER_URL** and **DOSE_SCREENING_ADAPTER_TOKEN**.

The adapter request contract is:
\`\`\`json
{
  "protocol": "globaldoc-dose-screening-v1",
  "requestedProvider": "medi-span-or-fdb",
  "patient": {
    "ageYears": 42,
    "weightKg": 70,
    "bodySurfaceAreaM2": null,
    "sex": "unknown",
    "pregnancyStatus": "not_applicable",
    "lactationStatus": "not_applicable",
    "renalFunction": { "egfr": 90 },
    "conditions": [],
    "allergies": []
  },
  "indication": "clinical indication",
  "medications": [{
    "name": "normalized medicine",
    "productConceptId": "DBPC...",
    "dose": "500 mg",
    "frequency": "every 8 hours",
    "route": "oral",
    "duration": "5 days"
  }]
}
\`\`\`

Required response:
\`\`\`json
{
  "status": "complete",
  "provider": "licensed vendor name",
  "datasetVersion": "vendor dataset version",
  "alerts": [{
    "severity": "critical|major|moderate|minor|info",
    "title": "alert title",
    "description": "clinical explanation",
    "management": "recommended review action",
    "evidence": "evidence level"
  }]
}
\`\`\`

The adapter must call the actual licensed dose-screening product, translate the vendor response without dropping severity or evidence, and return its genuine dataset version. Do not fabricate **complete** responses or use LLM-generated dosage rules. Validate the adapter against vendor test vectors before production.

The current form asks for age, measured weight, eGFR, optional BSA, pregnancy and lactation status, conditions, allergies, diagnosis, proposed medicine and all current medicines. Allergy history must be explicitly reconciled as either known allergies (with details) or confirmed no known allergies; unknown is not treated as none. Pregnancy and lactation must also be explicitly confirmed as pregnant/not pregnant/not applicable and lactating/not lactating/not applicable; unknown status blocks the dose check. The active medication list must be reconciled as one or more selected products or confirmed no current medicines; unknown/incomplete lists block screening. These states and their input hash are retained in the clinical screening audit. Every medicine must be selected from the licensed directory so normalized identifiers are used. Missing context, missing provider credentials, an upstream failure or an incomplete/unversioned vendor result blocks draft persistence. A complete screening and the order/Health Passport event/audit are committed together.

### Clinical release gates

Before enabling this for patient care, complete:
- Contract and confirm coverage of DrugBank and Medi-Span/FDB for Nigerian marketed products and the local formulary.
- Implement the real dose adapter using the vendor's licensed API contract; this repository only defines its secure integration interface.
- Clinical pharmacy validation for adult, paediatric, neonatal, pregnancy, lactation, renal/hepatic impairment, maximum dose, frequency, duration, route, duplicate therapy, allergy, contraindication, drug-food and drug-disease checks.
- Test with de-identified test patients and vendor validation suites; document known coverage gaps and alert overrides.
- Clinical governance sign-off, audit review, uptime/latency monitoring, incident response, data-processing agreements, and change control for drug datasets.
- Keep prescription signing/dispensing blocked until a separately validated prescribing workflow, verified clinician signing and facility/pharmacist authorization are complete.

This should therefore be described as **a gated clinical medication-safety integration**, not as a validated clinical-grade prescribing engine, until those gates are completed.

## Test and acceptance priorities

Automated source-level checks cover:
1. patient self-access boundaries and no cross-patient query IDs;
2. patient write/acknowledgement restrictions;
3. doctor-patient relationship authorization;
4. atomic care-plan → follow-up task → Health Passport persistence;
5. critical-lab task and acknowledgement workflow;
6. AI consent and clinician review gating;
7. protected Phase 1–5 service-role database access;
8. explicit messaging consent, withdrawal, idempotent delivery and provider configuration;
9. required licensed DDI + dose-screening results before medication persistence.

These tests do not replace end-to-end tests using dedicated patient A, patient B, assigned doctor, unrelated doctor and platform-admin test accounts. Run those in a non-production test environment with synthetic patient data before declaring the 1–9 priorities clinically accepted.
