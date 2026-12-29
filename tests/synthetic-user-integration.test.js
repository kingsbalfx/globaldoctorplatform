import assert from 'node:assert/strict'
import { test } from 'node:test'

const config = {
  baseUrl: String(process.env.GD_TEST_API_BASE_URL || '').replace(/\/+$/, ''),
  patientAId: process.env.GD_TEST_PATIENT_A_ID || '',
  patientAProof: process.env.GD_TEST_PATIENT_A_PROOF || '',
  patientBId: process.env.GD_TEST_PATIENT_B_ID || '',
  patientBConsultationId: process.env.GD_TEST_PATIENT_B_CONSULTATION_ID || '',
  facilityAId: process.env.GD_TEST_FACILITY_A_ID || '',
  facilityAProof: process.env.GD_TEST_FACILITY_A_PROOF || '',
  facilityBId: process.env.GD_TEST_FACILITY_B_ID || '',
  consultationAId: process.env.GD_TEST_CONSULTATION_A_ID || '',
  doctorAId: process.env.GD_TEST_DOCTOR_A_ID || '',
}
const configured = Boolean(
  config.baseUrl && config.patientAId && config.patientAProof && config.patientBId
  && config.patientBConsultationId && config.facilityAId && config.facilityAProof
  && config.facilityBId && config.consultationAId && config.doctorAId,
)
const skipReason = configured ? false : 'Set the GD_TEST_* synthetic account variables and run against an isolated non-production Supabase project.'

function actorHeaders(type, id, proof) {
  return { 'Content-Type': 'application/json', 'x-actor-type': type, 'x-actor-id': id, 'x-session-proof': proof }
}

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${config.baseUrl}${path}`, options)
  return { response, data: await response.json().catch(() => ({})) }
}

test('synthetic patient A cannot read patient B Passport records or consultation vitals', { skip: skipReason }, async () => {
  const patientHeaders = actorHeaders('patient', config.patientAId, config.patientAProof)
  const passport = await jsonRequest(`/api/health/passport?patientId=${encodeURIComponent(config.patientBId)}`, { headers: patientHeaders })
  assert.equal(passport.response.status, 403, 'patient A must not read patient B Health Passport')

  const vitals = await jsonRequest(`/api/vital-parameters?consultationId=${encodeURIComponent(config.patientBConsultationId)}`, { headers: patientHeaders })
  assert.equal(vitals.response.status, 403, 'patient A must not read patient B consultation vitals')
})

test('synthetic facility sessions cannot cross facility boundaries', { skip: skipReason }, async () => {
  const facilityHeaders = actorHeaders('facility', config.facilityAId, config.facilityAProof)
  const workspace = await jsonRequest(`/api/facilities/${encodeURIComponent(config.facilityBId)}/phc/workspace`, { headers: facilityHeaders })
  assert.equal(workspace.response.status, 401, 'facility A proof must not open facility B PHC workspace')

  const crossPatientQueue = await jsonRequest(`/api/facilities/${encodeURIComponent(config.facilityAId)}/phc/queue`, {
    method: 'POST', headers: facilityHeaders,
    body: JSON.stringify({ patientId: config.patientBId, reason: 'Synthetic facility-boundary test' }),
  })
  assert.equal(crossPatientQueue.response.status, 404, 'facility A must not enqueue a patient registered to facility B')
})

test('facility vital writes persist and arrive through consultation signaling', { skip: skipReason }, async () => {
  const facilityHeaders = actorHeaders('facility', config.facilityAId, config.facilityAProof)
  const patientHeaders = actorHeaders('patient', config.patientAId, config.patientAProof)
  const idempotencyKey = `synthetic-vitals-${config.consultationAId}`
  const save = await jsonRequest('/api/vital-parameters', {
    method: 'POST', headers: facilityHeaders,
    body: JSON.stringify({
      consultation_id: config.consultationAId,
      patient_id: config.patientAId,
      doctor_id: config.doctorAId,
      parameter_name: 'notes',
      parameter_value: 'Synthetic integration check',
      unit: '',
      source: 'synthetic_integration_test',
      idempotency_key: idempotencyKey,
      metadata: { synthetic: true },
    }),
  })
  assert.ok([200, 201].includes(save.response.status), save.data.error || 'facility vital write failed')
  assert.equal(save.data.vital?.consultation_id, config.consultationAId)
  assert.equal(save.data.vital?.facility_id, config.facilityAId)

  const vitals = await jsonRequest(`/api/vital-parameters?consultationId=${encodeURIComponent(config.consultationAId)}`, { headers: patientHeaders })
  assert.equal(vitals.response.status, 200)
  assert.ok(vitals.data.vitals?.some((item) => item.id === save.data.vital.id), 'patient view must read the persisted facility vital')

  const signals = await jsonRequest(`/api/video-signal?roomId=${encodeURIComponent(config.consultationAId)}&senderId=${encodeURIComponent(config.patientAId)}&senderType=patient&since=0&type=vitals_update`, { headers: patientHeaders })
  assert.equal(signals.response.status, 200)
  assert.ok(signals.data.signals?.some((item) => item.payload?.vital?.id === save.data.vital.id), 'patient signaling view must receive the vitals update')
})

test('facility PHC triage mirrors readings into the live consultation vital stream', { skip: skipReason }, async (t) => {
  const facilityHeaders = actorHeaders('facility', config.facilityAId, config.facilityAProof)
  const patientHeaders = actorHeaders('patient', config.patientAId, config.patientAProof)
  const triage = { blood_pressure: '118/76', heart_rate: '72', temperature: '37.4' }

  const triageOnOtherFacility = await jsonRequest(`/api/facilities/${encodeURIComponent(config.facilityBId)}/phc/queue/phcqueue-synthetic`, {
    method: 'PATCH', headers: facilityHeaders,
    body: JSON.stringify({ status: 'completed', vitals: triage }),
  })
  assert.equal(triageOnOtherFacility.response.status, 401, 'facility A proof must not triage on facility B')

  const checkIn = await jsonRequest(`/api/facilities/${encodeURIComponent(config.facilityAId)}/phc/queue`, {
    method: 'POST', headers: facilityHeaders,
    body: JSON.stringify({
      patientId: config.patientAId,
      reason: 'Synthetic PHC triage bridge check',
      priority: 'normal',
      consultationId: config.consultationAId,
      vitals: triage,
    }),
  })
  if (checkIn.response.status === 404) {
    t.skip('Synthetic patient A is not registered to facility A, so the facility PHC queue cannot be exercised.')
    return
  }
  assert.equal(checkIn.response.status, 201, checkIn.data.error || 'PHC queue check-in failed')
  assert.equal(checkIn.data.entry?.consultation_id, config.consultationAId, 'check-in must persist the linked consultation id')
  const checkInSync = checkIn.data.vitalsSync || {}
  assert.equal(checkInSync.consultationId, config.consultationAId, checkInSync.reason || 'triage readings were not linked to the consultation')
  assert.deepEqual([...(checkInSync.synced || [])].sort(), ['blood_pressure', 'heart_rate', 'temperature'])
  assert.deepEqual(checkInSync.skipped || [], [], 'valid triage readings must not be skipped')
  assert.ok(checkInSync.vitalIds?.blood_pressure, 'triage blood pressure must be stored as a consultation vital')

  const patientVitals = await jsonRequest(`/api/vital-parameters?consultationId=${encodeURIComponent(config.consultationAId)}`, { headers: patientHeaders })
  assert.equal(patientVitals.response.status, 200)
  const sharedVital = patientVitals.data.vitals?.find((item) => item.id === checkInSync.vitalIds.blood_pressure)
  assert.ok(sharedVital, 'patient vital view must expose the triage vital')
  assert.equal(sharedVital.parameter_value, '118/76')
  assert.equal(sharedVital.source, 'facility_triage')
  assert.equal(sharedVital.facility_id, config.facilityAId)
  assert.equal(sharedVital.metadata?.queueEntryId, checkIn.data.entry.id)

  const signals = await jsonRequest(`/api/video-signal?roomId=${encodeURIComponent(config.consultationAId)}&senderId=${encodeURIComponent(config.patientAId)}&senderType=patient&since=0&type=vitals_update`, { headers: patientHeaders })
  assert.equal(signals.response.status, 200)
  assert.ok(signals.data.signals?.some((item) => item.payload?.vital?.id === checkInSync.vitalIds.blood_pressure), 'doctor-facing signaling must carry the triage vital')

  const entryId = checkIn.data.entry.id
  const triageUpdate = await jsonRequest(`/api/facilities/${encodeURIComponent(config.facilityAId)}/phc/queue/${encodeURIComponent(entryId)}`, {
    method: 'PATCH', headers: facilityHeaders,
    body: JSON.stringify({ status: 'triage', consultationId: config.consultationAId, vitals: triage }),
  })
  assert.equal(triageUpdate.response.status, 200, triageUpdate.data.error || 'PHC triage update failed')
  assert.equal(triageUpdate.data.entry?.status, 'triage')
  assert.equal(triageUpdate.data.entry?.triage_by, config.facilityAId)
  assert.ok(triageUpdate.data.entry?.triage_completed_at, 'triage completion must be timestamped')
  assert.deepEqual(triageUpdate.data.vitalsSync?.vitalIds, checkInSync.vitalIds, 're-saving the same triage readings must update the same vital rows')

  const completion = await jsonRequest(`/api/facilities/${encodeURIComponent(config.facilityAId)}/phc/queue/${encodeURIComponent(entryId)}`, {
    method: 'PATCH', headers: facilityHeaders,
    body: JSON.stringify({ status: 'completed' }),
  })
  assert.equal(completion.response.status, 200)
  assert.equal(completion.data.entry?.status, 'completed')
})
