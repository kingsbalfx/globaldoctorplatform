import { createHash } from 'node:crypto'
import { clean, db, getActorSession, authorizePatientAccess, jsonError, tryAudit } from '../_healthCore.js'

const DRUGBANK_BASE = 'https://api.drugbank.com/v1'
const REQUEST_TIMEOUT_MS = 12000

function asArray(value) {
  return Array.isArray(value) ? value : []
}
function validProductConceptId(value) {
  return /^DBPC[A-Z0-9]+$/i.test(String(value || '').trim())
}
function validDrugBankId(value) {
  return /^DB[A-Z0-9]+$/i.test(String(value || '').trim())
}
function numberOrNaN(value) {
  if (value === null || value === undefined || String(value).trim() === '') return Number.NaN
  const number = Number(value)
  return Number.isFinite(number) ? number : Number.NaN
}
function ageFromDob(value) {
  if (!value) return null
  const dob = new Date(value)
  if (Number.isNaN(dob.getTime()) || dob.getTime() > Date.now()) return null
  const now = new Date()
  let age = now.getFullYear() - dob.getFullYear()
  const beforeBirthday = now.getMonth() < dob.getMonth() || (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate())
  if (beforeBirthday) age -= 1
  return age >= 0 && age <= 120 ? age : null
}
function listText(value, max = 50) {
  if (Array.isArray(value)) return value.map((item) => clean(item, 180)).filter(Boolean).slice(0, max)
  return String(value || '').split(/\r?\n|,/).map((item) => clean(item, 180)).filter(Boolean).slice(0, max)
}
function responseArray(payload) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.interactions)) return payload.interactions
  if (Array.isArray(payload?.data)) return payload.data
  if (Array.isArray(payload?.results)) return payload.results
  return null
}
function normalizeAlert(row, source) {
  const severityText = clean(row?.severity || row?.level || row?.significance || 'warning', 40).toLowerCase()
  const severity = ['contraindicated', 'critical', 'major'].includes(severityText) ? 'critical'
    : ['moderate', 'high'].includes(severityText) ? 'warning'
      : ['minor', 'low', 'informational', 'info'].includes(severityText) ? 'info' : 'warning'
  return {
    source,
    severity,
    clinicalSeverity: severityText,
    title: clean(row?.title || row?.name || row?.interaction || row?.type || source, 220),
    message: clean(row?.extended_description || row?.description || row?.message || row?.management || row?.recommendation || 'The clinical screening provider returned an alert requiring review.', 2500),
    management: clean(row?.management || row?.recommendation || '', 1200) || null,
    evidence: clean(row?.evidence || row?.evidence_level || '', 80) || null,
    reference: clean(row?.reference || row?.url || '', 500) || null,
  }
}
function contextCompleteness(context) {
  const missing = []
  if (!Number.isFinite(context.ageYears) || context.ageYears < 0 || context.ageYears > 120) missing.push('patient age')
  if (!Number.isFinite(context.weightKg) || context.weightKg <= 0 || context.weightKg > 350) missing.push('weight in kg')
  if (!Number.isFinite(context.egfr) || context.egfr < 0 || context.egfr > 250) missing.push('recent eGFR/renal function')
  if (!context.diagnosis) missing.push('clinical indication')
  if (!['known', 'none_known'].includes(context.allergyStatus)) missing.push('allergy history reconciliation')
  if (context.allergyStatus === 'known' && !context.allergies.length) missing.push('known allergy details')
  if (context.allergyStatus === 'none_known' && context.allergies.length) missing.push('consistent allergy history')
  if (!['reconciled', 'none_current'].includes(context.medicationReconciliationStatus)) missing.push('current medication reconciliation')
  if (context.medicationReconciliationStatus === 'reconciled' && !context.currentMedicationNames.length) missing.push('current medicine list')
  if (context.medicationReconciliationStatus === 'none_current' && context.currentMedicationNames.length) missing.push('consistent current medicine reconciliation')
  if (!['not_pregnant', 'pregnant', 'not_applicable'].includes(context.pregnancyStatus)) missing.push('confirmed pregnancy status')
  if (!['lactating', 'not_lactating', 'not_applicable'].includes(context.lactationStatus)) missing.push('confirmed lactation status')
  return missing
}

async function drugBankRequest(url) {
  const key = String(process.env.DRUGBANK_API_KEY || '').trim()
  if (!key) {
    const error = new Error('DrugBank clinical API is not configured.')
    error.code = 'DRUGBANK_NOT_CONFIGURED'
    throw error
  }
  const response = await fetch(url, {
    headers: { authorization: key, accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) {
    const error = new Error('DrugBank clinical screening request failed.')
    error.code = 'DRUGBANK_UPSTREAM_' + response.status
    throw error
  }
  return { payload, version: response.headers.get('x-drugbank-version') || response.headers.get('etag') || null }
}

async function searchDrugBank(query) {
  const url = new URL(DRUGBANK_BASE + '/product_concepts')
  url.searchParams.set('q', query)
  url.searchParams.set('hit_details', 'true')
  const { payload } = await drugBankRequest(url.toString())
  const hits = asArray(payload?.hits || payload?.product_concepts || payload?.data)
  return hits.slice(0, 12).map((item) => ({
    productConceptId: clean(item?.drugbank_pcid || item?.product_concept_id || item?.id, 40),
    name: clean(item?.name || item?.display_name || item?.brand, 180),
    brand: clean(item?.brand || '', 120) || null,
    route: clean(item?.route || '', 100) || null,
    form: clean(item?.form || '', 100) || null,
    strengths: clean(item?.strengths || item?.strength || '', 120) || null,
    ingredients: asArray(item?.ingredients).map((ingredient) => ({
      name: clean(ingredient?.name, 160),
      drugBankId: clean(ingredient?.drug?.drugbank_id || ingredient?.drugbank_id, 40),
    })).filter((ingredient) => ingredient.name),
  })).filter((item) => validProductConceptId(item.productConceptId) && item.name)
}

export async function runClinicalMedicationScreening({ body, patientId, doctorId, supabase }) {
  const drugBankKey = String(process.env.DRUGBANK_API_KEY || '').trim()
  const doseAdapterUrl = String(process.env.DOSE_SCREENING_ADAPTER_URL || '').trim()
  const doseAdapterToken = String(process.env.DOSE_SCREENING_ADAPTER_TOKEN || '').trim()
  const missingProviders = []
  if (!drugBankKey) missingProviders.push('DrugBank Clinical API license/API key')
  if (!doseAdapterUrl || !doseAdapterToken) missingProviders.push('Medi-Span/FDB dose-screening adapter URL and token')
  if (missingProviders.length) {
    return {
      ok: false, status: 503, code: 'clinical_screening_not_configured',
      error: 'Clinical medication screening is not fully configured. No medication order was saved.',
      missingProviders,
    }
  }

  const { data: patient, error: patientError } = await supabase.from('patients')
    .select('date_of_birth,gender').eq('id', patientId).maybeSingle()
  if (patientError) return { ok: false, status: 500, code: 'patient_context_unavailable', error: 'Patient clinical context could not be loaded.' }

  const supplied = body.screeningContext || {}
  const currentNames = listText(body.currentMedications, 30)
  const currentProductIds = listText(body.currentMedicationProductConceptIds || body.currentMedicationDrugBankIds, 30).map((id) => id.toUpperCase())
  const ageYears = ageFromDob(patient?.date_of_birth) ?? numberOrNaN(supplied.ageYears ?? body.patientAge)
  const weightKg = numberOrNaN(supplied.weightKg ?? body.weightKg)
  const egfr = numberOrNaN(supplied.egfr ?? supplied.eGfr ?? body.egfr)
  const bsa = numberOrNaN(supplied.bodySurfaceAreaM2 ?? supplied.bsa)
  const context = {
    ageYears,
    weightKg,
    egfr,
    bodySurfaceAreaM2: Number.isFinite(bsa) && bsa > 0 ? bsa : null,
    sex: clean(supplied.sex || patient?.gender || '', 24).toLowerCase() || 'unknown',
    pregnancyStatus: clean(supplied.pregnancyStatus || body.pregnancyStatus || 'unknown', 32).toLowerCase(),
    lactationStatus: clean(supplied.lactationStatus || 'unknown', 32).toLowerCase(),
    diagnosis: clean(body.diagnosis || supplied.diagnosis, 800),
    conditions: listText(supplied.conditions || body.conditions, 30),
    allergies: listText(body.allergies, 40),
    allergyStatus: clean(body.allergyStatus || supplied.allergyStatus, 32).toLowerCase(),
    medicationReconciliationStatus: clean(body.medicationReconciliationStatus || supplied.medicationReconciliationStatus, 32).toLowerCase(),
    currentMedicationNames: currentNames,
  }
  const missingContext = contextCompleteness(context)
  if (missingContext.length) {
    return {
      ok: false, status: 422, code: 'clinical_context_incomplete',
      error: 'The dose screen cannot run until the required patient context is entered.',
      missingContext,
    }
  }

  const orderItems = asArray(body.items)
  if (!orderItems.length) return { ok: false, status: 400, code: 'medications_required', error: 'At least one proposed medication is required.' }
  const medications = []
  for (const item of orderItems) {
    const name = clean(item?.medicineName || item?.medicine_name || item?.name, 180)
    const productConceptId = clean(item?.drugBankProductConceptId || item?.productConceptId || '', 40).toUpperCase()
    const drugBankId = clean(item?.drugBankId || '', 40).toUpperCase()
    if (!name || (!validProductConceptId(productConceptId) && !validDrugBankId(drugBankId))) {
      return { ok: false, status: 422, code: 'drug_identifier_required', error: 'Select each proposed medicine from the licensed DrugBank directory before screening.' }
    }
    if (!clean(item?.dose, 120) || !clean(item?.frequency, 120) || !clean(item?.route, 80) || !clean(item?.duration, 80)) {
      return { ok: false, status: 422, code: 'regimen_incomplete', error: 'Dose, frequency, route, and duration (or ongoing status) are required for the dose-range screen.' }
    }
    medications.push({
      name,
      productConceptId: validProductConceptId(productConceptId) ? productConceptId : null,
      drugBankId: validDrugBankId(drugBankId) ? drugBankId : null,
      dose: clean(item?.dose, 120),
      frequency: clean(item?.frequency, 120),
      route: clean(item?.route, 80),
      duration: clean(item?.duration, 80),
    })
  }

  if (currentNames.length !== currentProductIds.length) {
    return { ok: false, status: 422, code: 'current_medication_identifiers_required', error: 'Select every current medicine in the DrugBank directory so interaction screening covers the complete active medication list.' }
  }
  for (let i = 0; i < currentProductIds.length; i += 1) {
    if (!validProductConceptId(currentProductIds[i]) && !validDrugBankId(currentProductIds[i])) {
      return { ok: false, status: 422, code: 'current_medication_identifier_invalid', error: 'A current medicine has an invalid DrugBank identifier.' }
    }
    medications.push({
      name: currentNames[i],
      productConceptId: validProductConceptId(currentProductIds[i]) ? currentProductIds[i] : null,
      drugBankId: validDrugBankId(currentProductIds[i]) ? currentProductIds[i] : null,
      current: true,
    })
  }
  if (medications.length > 40) return { ok: false, status: 422, code: 'too_many_medications', error: 'Screen no more than 40 medication products at a time.' }

  let ddiAlerts = []
  let ddiVersion = null
  if (medications.length >= 2) {
    const params = new URLSearchParams()
    const pcids = medications.filter((item) => item.productConceptId).map((item) => item.productConceptId)
    const dbids = medications.filter((item) => item.drugBankId).map((item) => item.drugBankId)
    if (pcids.length) params.set('product_concept_id', pcids.join(','))
    if (dbids.length) params.set('drugbank_id', dbids.join(','))
    params.set('include_references', 'true')
    try {
      const result = await drugBankRequest(DRUGBANK_BASE + '/ddi?' + params.toString())
      const rows = responseArray(result.payload)
      if (!rows) return { ok: false, status: 502, code: 'drugbank_response_invalid', error: 'Drug interaction service returned an unsupported response format. Screening stopped.' }
      ddiVersion = result.version
      ddiAlerts = rows.map((row) => normalizeAlert(row, 'DrugBank DDI')).filter(Boolean)
    } catch (error) {
      return { ok: false, status: 502, code: clean(error?.code || 'drugbank_unavailable', 80), error: 'Drug interaction screening failed. No medication order was saved.' }
    }
  }

  let dosePayload
  try {
    const response = await fetch(doseAdapterUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        authorization: 'Bearer ' + doseAdapterToken,
      },
      body: JSON.stringify({
        protocol: 'globaldoc-dose-screening-v1',
        requestedProvider: 'medi-span-or-fdb',
        patient: {
          ageYears: context.ageYears,
          weightKg: context.weightKg,
          bodySurfaceAreaM2: context.bodySurfaceAreaM2,
          sex: context.sex,
          pregnancyStatus: context.pregnancyStatus,
          lactationStatus: context.lactationStatus,
          renalFunction: { egfr: context.egfr },
          conditions: context.conditions,
          allergies: context.allergies,
          allergyStatus: context.allergyStatus,
          medicationReconciliationStatus: context.medicationReconciliationStatus,
        },
        indication: context.diagnosis,
        medications,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    dosePayload = await response.json().catch(() => null)
    if (!response.ok || !dosePayload) throw new Error('Dose screening adapter request failed.')
  } catch {
    return { ok: false, status: 502, code: 'dose_screening_unavailable', error: 'Dose-range screening is unavailable. No medication order was saved.' }
  }
  const doseStatus = clean(dosePayload?.status || dosePayload?.screeningStatus, 32).toLowerCase()
  const doseVersion = clean(dosePayload?.datasetVersion || dosePayload?.dataVersion || dosePayload?.version, 120)
  const doseRows = responseArray(dosePayload?.alerts || dosePayload?.results || [])
  if (doseStatus !== 'complete' || !doseVersion || !doseRows) {
    return { ok: false, status: 502, code: 'dose_screening_incomplete', error: 'Dose screening did not return a complete, versioned result. No medication order was saved.' }
  }
  const doseAlerts = doseRows.map((row) => normalizeAlert(row, 'Dose screening')).filter(Boolean)
  const alerts = [...ddiAlerts, ...doseAlerts]
  const checkedAt = new Date().toISOString()
  const inputDigest = createHash('sha256').update(JSON.stringify({
    patientId, doctorId, ageYears: context.ageYears, weightKg: context.weightKg, egfr: context.egfr,
    bsa: context.bodySurfaceAreaM2, diagnosis: context.diagnosis, medications,
    allergies: context.allergies, allergyStatus: context.allergyStatus,
    medicationReconciliationStatus: context.medicationReconciliationStatus,
    conditions: context.conditions, pregnancyStatus: context.pregnancyStatus, lactationStatus: context.lactationStatus,
  })).digest('hex')
  return {
    ok: true,
    result: {
      status: 'complete',
      checkedAt,
      providers: {
        ddi: { name: 'DrugBank Clinical DDI API', datasetVersion: ddiVersion || 'provider-version-not-exposed' },
        dose: { name: clean(dosePayload.provider || 'Medi-Span/FDB adapter', 100), datasetVersion: doseVersion },
      },
      alerts,
      alertCount: alerts.length,
      highSeverityCount: alerts.filter((alert) => alert.severity === 'critical').length,
      allergyStatus: context.allergyStatus,
      medicationReconciliationStatus: context.medicationReconciliationStatus,
      prescribingAllowed: false,
      clinicianReviewRequired: alerts.length > 0,
    },
    audit: {
      id: 'medscreen-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9),
      order_id: null,
      patient_id: patientId,
      doctor_id: doctorId,
      screening_status: 'complete',
      ddi_provider: 'DrugBank Clinical DDI API',
      ddi_dataset_version: ddiVersion || null,
      dose_provider: clean(dosePayload.provider || 'Medi-Span/FDB adapter', 100),
      dose_dataset_version: doseVersion,
      input_sha256: inputDigest,
      alerts,
      created_at: checkedAt,
    },
  }
}


export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')
  const actor = getActorSession(req)
  if (!actor || actor.type !== 'doctor') return jsonError(res, 403, 'A signed-in doctor is required for medication screening.')

  if (req.method === 'GET') {
    const query = clean(req.query?.q, 120)
    if (query.length < 2) return jsonError(res, 400, 'Enter at least two characters to search the licensed medicine directory.')
    try {
      const products = await searchDrugBank(query)
      return res.json({ products, source: 'DrugBank Clinical API' })
    } catch (error) {
      const missing = error?.code === 'DRUGBANK_NOT_CONFIGURED'
      return jsonError(res, missing ? 503 : 502, missing ? 'DrugBank API access is not configured.' : 'The licensed medicine directory is currently unavailable.')
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return jsonError(res, 405, 'Method not allowed.')
  }
  const body = req.body || {}
  const patientId = clean(body.patientId, 160)
  const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)
  const screening = await runClinicalMedicationScreening({ body, patientId, doctorId: actor.id, supabase })
  if (!screening.ok) return jsonError(res, screening.status, screening.error, {
    code: screening.code, missingProviders: screening.missingProviders, missingContext: screening.missingContext,
  })
  await tryAudit(supabase, {
    actorId: actor.id, actorType: 'doctor', action: 'medication_safety_screening_completed',
    resourceType: 'medication_safety', resourceId: patientId, riskLevel: screening.result.highSeverityCount ? 'critical' : 'medium',
    metadata: { patientId, alertCount: screening.result.alertCount, providers: screening.result.providers },
  })
  return res.json({ screening: screening.result })
}
