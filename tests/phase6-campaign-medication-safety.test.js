import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readServerSource } from './serverSource.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const populationApi = read('../server/handlers/health/population.js')
const campaignConsent = read('../server/handlers/health/campaign-consent.js')
const campaignDelivery = read('../server/handlers/health/campaign-delivery.js')
const campaignMigration = read('../server/phase6-campaign-medication-safety.sql')
const medicationApi = read('../server/handlers/clinical/medication-orders.js')
const medicationSafety = read('../server/handlers/clinical/medication-safety.js')
const medicationUi = read('../src/pages/ClinicalSafetyOS.jsx')
const populationUi = read('../src/pages/PopulationHealthOS.jsx')
const server = readServerSource()

test('campaign APIs are mounted behind the server-only Express entry point', () => {
  assert.ok(server.includes("app.all('/api/health/campaign-consent', campaignConsentHandler)"))
  assert.ok(server.includes("app.all('/api/health/campaign-delivery', campaignDeliveryHandler)"))
  assert.ok(server.includes("app.all('/api/clinical/medication-safety', clinicalMedicationSafetyHandler)"))
})

test('campaign preferences are actor-bound, explicit opt-in, channel-specific and withdrawable', () => {
  assert.match(campaignConsent, /getActorSession\(req\)/)
  assert.match(campaignConsent, /actor\.type === 'doctor'.*unavailable/s)
  assert.match(populationUi, /session\.role === 'patient' \|\| channel\.id === 'email'/)
  assert.match(campaignConsent, /typeof body\.consentGiven !== 'boolean'/)
  assert.match(campaignConsent, /actor_id', actor\.id/)
  assert.match(campaignConsent, /withdrawn_at: body\.consentGiven \? null : now/)
  assert.match(campaignConsent, /consentVersion/)
  assert.match(populationUi, /All channels are off until you actively turn them on/)
  assert.match(populationUi, /saveChannelPreference\(channel\.id, event\.target\.checked\)/)
})

test('external campaigns are queued only for active campaigns and valid, currently opted-in recipients', () => {
  assert.match(populationApi, /metadata: \{ \.\.\.suppliedMetadata, deliveryChannels \}/)
  assert.match(campaignDelivery, /campaign\.status !== 'active'/)
  assert.match(campaignDelivery, /consent_given', true/)
  assert.match(campaignDelivery, /withdrawn_at', null/)
  assert.match(campaignDelivery, /consent_withdrawn/)
  assert.match(campaignDelivery, /gd_claim_campaign_delivery/)
  assert.match(campaignDelivery, /onConflict: 'campaign_id,actor_type,actor_id,channel'/)
})

test('campaign transport uses Termii SMS and WhatsApp plus SMTP email with bounded dispatch', () => {
  assert.match(campaignDelivery, /\/api\/sms\/send/)
  assert.match(campaignDelivery, /\/api\/send\/template/)
  assert.match(campaignDelivery, /nodemailer\.createTransport/)
  assert.match(campaignDelivery, /MAX_BATCH = 25/)
  assert.match(campaignDelivery, /recipient_hash/)
  assert.match(campaignDelivery, /Sent means accepted by the provider/)
})

test('campaign deliveries and consent are kept server-only in the database', () => {
  for (const table of ['gd_campaign_channel_consents', 'gd_campaign_deliveries', 'gd_medication_screening_audits']) {
    assert.match(campaignMigration, new RegExp('CREATE TABLE IF NOT EXISTS public\\.' + table))
    assert.match(campaignMigration, new RegExp('ALTER TABLE public\\.' + table + ' ENABLE ROW LEVEL SECURITY'))
    assert.match(campaignMigration, new RegExp('REVOKE ALL PRIVILEGES ON TABLE public\\.' + table + ' FROM PUBLIC, anon, authenticated'))
    assert.match(campaignMigration, new RegExp('GRANT ALL PRIVILEGES ON TABLE public\\.' + table + ' TO service_role'))
  }
  assert.match(campaignMigration, /gd_claim_campaign_delivery/)
})

test('DrugBank directory lookup requires a licensed normalized drug identifier', () => {
  assert.match(medicationSafety, /DRUGBANK_API_KEY/)
  assert.match(medicationSafety, /\/product_concepts/)
  assert.match(medicationSafety, /validProductConceptId\(productConceptId\)/)
  assert.match(medicationUi, /Search licensed drug directory/)
  assert.match(medicationUi, /currentMedicationProductConceptIds/)
})

test('dose screening requires age, weight, eGFR and clinical indication, and fails closed', () => {
  assert.match(medicationSafety, /DOSE_SCREENING_ADAPTER_URL/)
  assert.match(medicationSafety, /DOSE_SCREENING_ADAPTER_TOKEN/)
  assert.match(medicationSafety, /weight in kg/)
  assert.match(medicationSafety, /recent eGFR\/renal function/)
  assert.match(medicationSafety, /clinical indication/)
  assert.match(medicationSafety, /duration \(or ongoing status\)/)
  assert.match(medicationSafety, /screeningStatus/)
  assert.match(medicationSafety, /No medication order was saved/)
  assert.match(medicationSafety, /numberOrNaN/)
  assert.match(medicationSafety, /allergy history reconciliation/)
  assert.match(medicationSafety, /current medication reconciliation/)
  assert.match(medicationSafety, /allergyStatus: context\.allergyStatus/)
  assert.match(medicationSafety, /medicationReconciliationStatus: context\.medicationReconciliationStatus/)
  assert.match(medicationUi, /Allergy history reconciliation/)
  assert.match(medicationUi, /Medication reconciliation status/)
  assert.match(medicationUi, /No known allergies \(confirmed\)/)
  assert.match(medicationUi, /No current medicines \(confirmed\)/)
})

test('a screened medication draft, safety alerts, Health Passport event and provider audit persist atomically', () => {
  assert.match(medicationApi, /runClinicalMedicationScreening/)
  assert.match(medicationApi, /gd_create_medication_order_bundle_with_screening/)
  assert.match(campaignMigration, /screening_status.*complete/)
  assert.match(campaignMigration, /INSERT INTO public\.health_passport_events/)
  assert.match(campaignMigration, /INSERT INTO public\.gd_medication_screening_audits/)
  assert.match(campaignMigration, /REVOKE ALL ON FUNCTION public\.gd_create_medication_order_bundle_with_screening/)
  assert.ok(campaignMigration.includes('GRANT EXECUTE ON FUNCTION public.gd_create_medication_order_bundle_with_screening'))
  assert.match(medicationUi, /Screen and save unsigned draft/)
})

test('clinical medication orders remain unsigned until a separate validated e-prescribing release', () => {
  assert.match(medicationApi, /if \(body\.status === 'issued'\) return jsonError/)
  assert.match(medicationSafety, /prescribingAllowed: false/)
  assert.match(medicationUi, /All drafts remain unsigned/)
})
