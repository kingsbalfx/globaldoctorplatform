import { createClient } from '@supabase/supabase-js'
import { createHmac, timingSafeEqual } from 'node:crypto'

export function db() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
}

export function clean(value, max = 4000) {
  return String(value || '').replace(/[<>]/g, '').trim().slice(0, max)
}

export function makeId(prefix = 'item') {
  const stamp = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}-${stamp}-${rand}`
}

export function okEmail(value) {
  return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(String(value || '').trim())
}

export function jsonError(res, status, message, extra = {}) {
  return res.status(status).json({ error: message, ...extra })
}

export function verifyActorSessionProof(proof, actorType, actorId) {
  const secret = String(process.env.JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!secret || !proof || !actorType || !actorId) return false
  const parts = String(proof).split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false
  const [payload, signature] = parts
  const expected = createHmac('sha256', secret).update(payload).digest('base64url')
  const providedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length || !timingSafeEqual(providedBuffer, expectedBuffer)) return false
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return parsed.purpose === 'actor_session'
      && Number(parsed.expiresAt) > Date.now()
      && String(parsed.actorType) === String(actorType)
      && String(parsed.actorId) === String(actorId)
  } catch {
    return false
  }
}

export function getActorSession(req) {
  const actorType = clean(req?.headers?.['x-actor-type'], 24).toLowerCase()
  const actorId = clean(req?.headers?.['x-actor-id'], 180)
  const sessionProof = clean(req?.headers?.['x-session-proof'], 1200)
  if (!['patient', 'doctor'].includes(actorType) || !actorId || !verifyActorSessionProof(sessionProof, actorType, actorId)) return null
  return { type: actorType, id: actorId }
}

export async function doctorHasPatientRelationship(supabase, doctorId, patientId) {
  if (!doctorId || !patientId) return false
  const relationshipTables = ['consultations_ng', 'appointments', 'prescriptions', 'lab_orders', 'patient_clinical_notes', 'clinical_soap_notes']
  const results = await Promise.all(relationshipTables.map((table) =>
    safeSelect(supabase, table, (q) => q.select('id').eq('doctor_id', doctorId).eq('patient_id', patientId).limit(1))
  ))
  if (results.some((result) => (result.data || []).length > 0)) return true

  // A task explicitly assigned to this doctor for this patient is also a
  // documented operational relationship, allowing the assigned clinician to
  // open the linked Passport and Clinical Safety workflows.
  const assignedTask = await safeSelect(supabase, 'gd_population_tasks', (q) =>
    q.select('id').eq('assigned_to', doctorId).eq('patient_id', patientId).limit(1)
  )
  return (assignedTask.data || []).length > 0
}

export async function authorizePatientAccess(supabase, req, patientId, options = {}) {
  const actor = getActorSession(req)
  if (!actor) return { ok: false, status: 401, error: 'A valid signed-in patient or doctor session is required.' }
  const targetPatientId = clean(patientId, 160)
  if (!targetPatientId) return { ok: false, status: 400, error: 'patientId is required.' }

  if (actor.type === 'patient') {
    if (options.doctorOnly) return { ok: false, status: 403, error: 'Only an authorised doctor may perform this action.' }
    if (actor.id !== targetPatientId) return { ok: false, status: 403, error: 'Patients can only access their own health records.' }
    if (options.patientOnly === false) return { ok: false, status: 403, error: 'This action is not available to patient accounts.' }
    return { ok: true, actor, patientId: targetPatientId }
  }

  if (options.patientOnly) return { ok: false, status: 403, error: 'Only the patient can perform this action.' }
  if (!(await doctorHasPatientRelationship(supabase, actor.id, targetPatientId))) {
    return { ok: false, status: 403, error: 'This patient is not linked to your clinical records.' }
  }
  return { ok: true, actor, patientId: targetPatientId }
}

export async function getPlatformAdminFromRequest(supabase, req) {
  const email = clean(req?.headers?.['x-admin-email'], 180).toLowerCase()
  const password = String(req?.headers?.['x-admin-password'] || '')
  if (!email || !password) return null
  const { data: admin, error: adminError } = await supabase.from('admins').select('email,password').eq('email', email).maybeSingle()
  if (adminError || !admin?.password) return null
  const { data: valid, error } = await supabase.rpc('check_password', { pass: password, hashed: admin.password })
  return !error && valid === true ? { type: 'admin', id: email } : null
}

export async function tryAudit(supabase, event = {}) {
  if (!supabase) return null
  const now = new Date().toISOString()
  const base = {
    id: makeId('audit'),
    actor_id: clean(event.actorId || event.userId || 'system', 160) || 'system',
    actor_type: clean(event.actorType || event.userType || 'system', 40) || 'system',
    action: clean(event.action || 'health_os_event', 120),
    resource_type: clean(event.resourceType || 'health_os', 120),
    resource_id: clean(event.resourceId || '', 180) || null,
    risk_level: clean(event.riskLevel || 'info', 40),
    metadata: event.metadata || {},
    created_at: now,
  }

  const advanced = await supabase.from('advanced_audit_events').insert(base)
  if (!advanced.error) return advanced

  return supabase.from('audit_logs').insert({
    id: base.id,
    user_id: base.actor_id,
    user_type: ['doctor', 'patient', 'admin', 'system'].includes(base.actor_type) ? base.actor_type : 'system',
    action: base.action,
    action_category: 'health_os',
    resource_type: base.resource_type,
    resource_id: base.resource_id,
    changes: base.metadata,
    sensitive_data_involved: true,
    personal_data_involved: true,
    health_data_involved: true,
    result: 'success',
    created_at: now,
  })
}

export async function safeSelect(supabase, table, builder, fallback = []) {
  try {
    const result = await builder(supabase.from(table))
    if (result.error) return { data: fallback, error: result.error.message }
    return { data: result.data || fallback, error: null }
  } catch (error) {
    return { data: fallback, error: error.message }
  }
}
