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
