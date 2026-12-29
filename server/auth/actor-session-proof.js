import crypto from 'node:crypto'

const ACTOR_SESSION_PROOF_TTL_MS = Math.max(
  60 * 60 * 1000,
  Number(process.env.ACTOR_SESSION_PROOF_TTL_MS || 30 * 24 * 60 * 60 * 1000),
)
// Consultation action proofs are the older, consultation-scoped proof scheme published as
// `action_proof` on consultation payloads. They still verify alongside actor sessions so
// existing clients keep working; both schemes share the same signing secret.
const CONSULTATION_PROOF_TTL_MS = Math.max(
  60 * 60 * 1000,
  Number(process.env.CONSULTATION_PROOF_TTL_MS || 7 * 24 * 60 * 60 * 1000),
)

function signingSecret() {
  return String(process.env.JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
}

export function createActorSessionProof(actorType, actorId) {
  const secret = signingSecret()
  if (!secret || !actorType || !actorId) return ''
  const payload = Buffer.from(JSON.stringify({
    purpose: 'actor_session',
    actorType: String(actorType),
    actorId: String(actorId),
    expiresAt: Date.now() + ACTOR_SESSION_PROOF_TTL_MS,
  })).toString('base64url')
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

export function verifyActorSessionProof(proof, actorType, actorId) {
  const secret = signingSecret()
  if (!secret || !proof || !actorType || !actorId) return false
  const [payload, signature, extra] = String(proof).split('.')
  if (!payload || !signature || extra !== undefined) return false
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  const providedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(providedBuffer, expectedBuffer)) return false
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return parsed.purpose === 'actor_session'
      && Number.isFinite(Number(parsed.expiresAt))
      && parsed.expiresAt > Date.now()
      && String(parsed.actorType) === String(actorType)
      && String(parsed.actorId) === String(actorId)
  } catch {
    return false
  }
}

export function createConsultationProof(consultationId, actorType, actorId) {
  const secret = signingSecret()
  if (!secret || !consultationId || !actorType || !actorId) return ''
  const payload = Buffer.from(JSON.stringify({
    consultationId: String(consultationId),
    actorType: String(actorType),
    actorId: String(actorId),
    expiresAt: Date.now() + CONSULTATION_PROOF_TTL_MS,
  })).toString('base64url')
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

export function verifyConsultationProof(proof, consultationId, actorType, actorId) {
  const secret = signingSecret()
  if (!secret || !proof || !consultationId || !actorType || !actorId) return false
  const [payload, signature, extra] = String(proof).split('.')
  if (!payload || !signature || extra !== undefined) return false
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  const providedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(providedBuffer, expectedBuffer)) return false
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return Number.isFinite(Number(parsed.expiresAt))
      && parsed.expiresAt > Date.now()
      && String(parsed.consultationId) === String(consultationId)
      && String(parsed.actorType) === String(actorType)
      && String(parsed.actorId) === String(actorId)
  } catch {
    return false
  }
}

export function getRequestSessionProof(req) {
  return String(req.headers?.['x-session-proof'] || req.body?.sessionProof || req.query?.sessionProof || '').trim()
}

export function actorSessionFromRequest(req) {
  const actorType = String(req.headers?.['x-actor-type'] || req.body?.actorType || req.query?.actorType || '').trim()
  const actorId = String(req.headers?.['x-actor-id'] || req.body?.actorId || req.query?.actorId || '').trim()
  const proof = getRequestSessionProof(req)
  if (!verifyActorSessionProof(proof, actorType, actorId)) return null
  return { actorType, actorId }
}
