# Vercel deployment guide

This repository deploys a Vite/React web app and one Express API function. The API entry is `api/index.js`, which exports `server/index.js`. Payments use Kora and application data uses Supabase.

## Before deploying

1. Use Node.js 20 and confirm the repository checks locally:

   ```bash
   npm ci
   npm test
   npm run build
   npm run verify:migrations
   ```

2. Apply the reviewed Supabase schema/migration path described in `README.md` and `docs/SUPABASE_AND_VOICE_AI_SETUP.md`.
3. Configure a private `support-documents` bucket. The consultation audio migration creates the private `consultation-audio` bucket.
4. Confirm the project’s production URL and every approved browser origin. Set `APP_BASE_URL` and `CORS_ALLOWED_ORIGINS` to the production origin plus any deliberately supported frontend origins.

## Vercel environment variables

Set server variables in each intended Vercel environment. Do not expose server secrets with a `VITE_` prefix.

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Server-side Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only privileged database/Storage access. |
| `VITE_SUPABASE_URL` | Browser Supabase Auth project URL. |
| `VITE_SUPABASE_KEY` | Browser-safe Supabase anon/public key. |
| `JWT_SECRET` | Stable signing secret for server-issued actor and consultation proofs. |
| `APP_BASE_URL` | Canonical public app URL used in links and CORS. |
| `CORS_ALLOWED_ORIGINS` | Comma-separated exact allowed browser origins. |
| `CRON_SECRET` | Bearer credential required by the scheduled appointment reminder endpoint. |
| `KORA_SECRET_KEY` | Server-side Kora checkout/verification. |
| `KORA_CHARGE_CURRENCY` | `NGN` or `USD` for token and prepaid-plan checkout. |
| `KORA_USD_EXCHANGE_RATE` | Current NGN per USD rate used for NGN charges and NGN revenue accounting. Token checkout fails closed until this is a valid positive number. |
| `OPENAI_API_KEY` | Optional support/Health AI service key. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Support email and email campaigns. |
| `TERMII_BASE_URL`, `TERMII_API_KEY`, `TERMII_SMS_SENDER_ID` | SMS delivery. |
| `TERMII_WHATSAPP_DEVICE_ID`, `TERMII_WHATSAPP_TEMPLATE_ID` | Approved WhatsApp template delivery. |
| `AGORA_APP_ID`, `AGORA_APP_CERTIFICATE` | Agora token generation where configured. |
| `VIDEO_TURN_URLS`, `VIDEO_TURN_SHARED_SECRET` | Optional coturn relay using time-limited credentials. The TURN server must use the same REST shared secret. |
| `DRUGBANK_API_KEY` | Licensed DrugBank clinical API. |
| `DOSE_SCREENING_ADAPTER_URL`, `DOSE_SCREENING_ADAPTER_TOKEN` | Private contracted dose-screening adapter. |

The exact current variable list is `.env.example`. Do not paste credentials into source, docs or support messages.

## Project settings

- Framework/build command: `npm run build`.
- Output directory: `dist`.
- API function: `api/index.js`, maximum duration configured in `vercel.json`.
- `VITE_API_BASE` is for local development. Production uses the deployed page origin for API calls.
- Vercel Preview and Production environment variables are separate; configure both intentionally.

## Post-deployment checks

1. Open the public landing page and confirm `/api/health` returns the service readiness response.
2. Sign in with synthetic patient, doctor, facility and admin accounts in a non-production database.
3. Confirm actor access boundaries, consultation signaling, private audio-note playback, Storage privacy, payments and provider delivery with test credentials.
4. Confirm required Supabase migrations and PostgREST schema refresh completed.
5. Check server logs and provider dashboards for failed requests without logging credentials or patient content.

A green deployment only proves that Vercel built and started the configured code. It does not establish safe clinical use, legal compliance, vendor availability or correct live database permissions.
