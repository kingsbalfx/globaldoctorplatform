import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  actorSessionFromRequest,
  createActorSessionProof,
  createConsultationProof,
  verifyActorSessionProof,
  verifyConsultationProof,
} from '../server/auth/actor-session-proof.js'

const authModule = readFileSync(new URL('../server/auth/actor-session-proof.js', import.meta.url), 'utf8')
const entryFile = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8')
const TEST_SECRET = 'synthetic-proof-signing-secret'

function withSigningSecret(action) {
  const previousJwt = process.env.JWT_SECRET
  const previousServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.JWT_SECRET = TEST_SECRET
  delete process.env.SUPABASE_SERVICE_ROLE_KEY
  try {
    return action()
  } finally {
    if (previousJwt === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = previousJwt
    if (previousServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousServiceKey
  }
}

test('the shared auth module issues both actor-session and consultation proofs', () => {
  assert.match(authModule, /export function createActorSessionProof/)
  assert.match(authModule, /export function verifyActorSessionProof/)
  assert.match(authModule, /export function createConsultationProof/)
  assert.match(authModule, /export function verifyConsultationProof/)
  assert.doesNotMatch(entryFile, /function createConsultationProof/)
  assert.doesNotMatch(entryFile, /function verifyConsultationProof/)
  assert.match(entryFile, /import \{ createActorSessionProof, createConsultationProof, getRequestSessionProof, verifyActorSessionProof, verifyConsultationProof \} from '\.\/auth\/actor-session-proof\.js'/)
})

test('actor session proofs bind the signed actor and reject other actors or tampering', () => {
  withSigningSecret(() => {
    const proof = createActorSessionProof('patient', 'patient-a')
    assert.ok(proof)
    assert.equal(verifyActorSessionProof(proof, 'patient', 'patient-a'), true)
    assert.equal(verifyActorSessionProof(proof, 'patient', 'patient-b'), false)
    assert.equal(verifyActorSessionProof(proof, 'doctor', 'patient-a'), false)
    assert.equal(verifyActorSessionProof(`${proof}x`, 'patient', 'patient-a'), false)
    assert.equal(verifyActorSessionProof(`${proof}.extra`, 'patient', 'patient-a'), false)
    assert.equal(verifyActorSessionProof('', 'patient', 'patient-a'), false)
  })
})

test('consultation action proofs still verify for their consultation and actor only', () => {
  withSigningSecret(() => {
    const proof = createConsultationProof('consultation-a', 'patient', 'patient-a')
    assert.ok(proof)
    assert.equal(verifyConsultationProof(proof, 'consultation-a', 'patient', 'patient-a'), true)
    assert.equal(verifyConsultationProof(proof, 'consultation-b', 'patient', 'patient-a'), false)
    assert.equal(verifyConsultationProof(proof, 'consultation-a', 'doctor', 'patient-a'), false)
    assert.equal(verifyConsultationProof(proof, 'consultation-a', 'patient', 'patient-b'), false)
    assert.equal(verifyConsultationProof(`${proof}.extra`, 'consultation-a', 'patient', 'patient-a'), false)
    assert.equal(verifyConsultationProof(proof, '', 'patient', 'patient-a'), false)
  })
})

test('actor session proofs and consultation action proofs are not interchangeable', () => {
  withSigningSecret(() => {
    const sessionProof = createActorSessionProof('patient', 'patient-a')
    const consultationProof = createConsultationProof('consultation-a', 'patient', 'patient-a')
    assert.equal(verifyConsultationProof(sessionProof, 'consultation-a', 'patient', 'patient-a'), false)
    assert.equal(verifyActorSessionProof(consultationProof, 'patient', 'patient-a'), false)
  })
})

test('without a signing secret no proof is issued or accepted', () => {
  const previousJwt = process.env.JWT_SECRET
  const previousServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  delete process.env.JWT_SECRET
  delete process.env.SUPABASE_SERVICE_ROLE_KEY
  try {
    assert.equal(createActorSessionProof('patient', 'patient-a'), '')
    assert.equal(createConsultationProof('consultation-a', 'patient', 'patient-a'), '')
    assert.equal(verifyActorSessionProof('payload.signature', 'patient', 'patient-a'), false)
    assert.equal(verifyConsultationProof('payload.signature', 'consultation-a', 'patient', 'patient-a'), false)
  } finally {
    if (previousJwt !== undefined) process.env.JWT_SECRET = previousJwt
    if (previousServiceKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = previousServiceKey
  }
})

test('request actor sessions come from the signed actor headers', () => {
  withSigningSecret(() => {
    const proof = createActorSessionProof('facility', 'facility-a')
    const headers = { 'x-actor-type': 'facility', 'x-actor-id': 'facility-a', 'x-session-proof': proof }
    assert.deepEqual(actorSessionFromRequest({ headers }), { actorType: 'facility', actorId: 'facility-a' })
    assert.equal(actorSessionFromRequest({ headers: { ...headers, 'x-actor-id': 'facility-b' } }), null)
    assert.equal(actorSessionFromRequest({ headers: {} }), null)
  })
})
