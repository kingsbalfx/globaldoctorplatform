import { actorSessionFromRequest } from '../auth/actor-session-proof.js'

const VITAL_NAMES = new Set([
  'blood_pressure', 'heart_rate', 'temperature', 'oxygen_level',
  'respiratory_rate', 'glucose', 'weight', 'notes',
  'stress_level', 'tremor', 'reaction_time',
])
const ACTIVE_STATUSES = new Set(['active', 'in_progress'])
const REQUEST_STATUSES = new Set(['pending', 'measuring', 'completed', 'cancelled'])

function sendDbError(res, error, fallback) {
  const code = String(error?.code || '')
  if (code === '42501') return res.status(403).json({ error: 'Your session cannot access this consultation.' })
  if (code === 'P0002') return res.status(404).json({ error: 'Consultation or vital reading was not found.' })
  if (code === '22023') return res.status(400).json({ error: error.message || 'Vital reading is invalid.' })
  if (code === '23505') return res.status(409).json({ error: error.message || 'Vital reading conflicts with an existing value.' })
  console.error(fallback, { code: error?.code || null, message: error?.message || null })
  return res.status(503).json({ error: fallback })
}

async function findConsultation(supabase, consultationId) {
  return supabase.from('consultations_ng')
    .select('id,patient_id,doctor_id,facility_id,status')
    .eq('id', String(consultationId)).maybeSingle()
}

async function authorizeConsultation(req, res, supabase, consultationId, { active = false } = {}) {
  if (!consultationId) {
    res.status(400).json({ error: 'consultationId is required.' })
    return null
  }
  const actor = actorSessionFromRequest(req)
  if (!actor) {
    res.status(401).json({ error: 'A valid signed patient, doctor, or facility session is required.' })
    return null
  }
  const { data: consultation, error } = await findConsultation(supabase, consultationId)
  if (error) {
    console.error('Consultation vital access lookup failed:', error.message)
    res.status(503).json({ error: 'Consultation access could not be verified.' })
    return null
  }
  if (!consultation) {
    res.status(404).json({ error: 'Consultation not found.' })
    return null
  }
  const matches = actor.actorType === 'patient'
    ? String(consultation.patient_id || '') === actor.actorId
    : actor.actorType === 'doctor'
      ? String(consultation.doctor_id || '') === actor.actorId
      : actor.actorType === 'facility'
        && Boolean(consultation.facility_id)
        && String(consultation.facility_id) === actor.actorId
  if (!matches) {
    res.status(403).json({ error: 'Your signed session is not a participant in this consultation.' })
    return null
  }
  if (active && !ACTIVE_STATUSES.has(String(consultation.status || '').toLowerCase())) {
    res.status(409).json({ error: 'Vital readings can only be changed while the consultation is active.' })
    return null
  }
  return { actor, consultation }
}

export function registerConsultationVitalsRoutes(app, {
  supabase,
  generateId,
  insertAdaptive,
  findPatientByIdentifier,
  getDoctorProfile,
  sendUserNotificationEmail,
  getPublicAppUrl,
}) {
  app.post('/api/vital-requests', async (req, res) => {
    try {
      const body = req.body || {}
      const authorized = await authorizeConsultation(req, res, supabase, body.consultationId, { active: true })
      if (!authorized) return
      const { actor, consultation } = authorized
      const parameterName = String(body.parameterName || '').trim().toLowerCase()
      if (!['doctor', 'facility'].includes(actor.actorType)) return res.status(403).json({ error: 'Only the doctor or assigned facility can request measurements.' })
      if (!VITAL_NAMES.has(parameterName)) return res.status(400).json({ error: 'Choose a supported vital parameter.' })

      const now = new Date().toISOString()
      const { error: cancelError } = await supabase.from('vital_parameter_requests')
        .update({ status: 'cancelled', updated_at: now })
        .eq('consultation_id', consultation.id)
        .eq('patient_id', consultation.patient_id)
        .eq('doctor_id', consultation.doctor_id)
        .eq('parameter_name', parameterName)
        .in('status', ['pending', 'measuring'])
      if (cancelError) return res.status(503).json({ error: 'Previous vital request could not be closed.' })

      const request = {
        id: generateId('vreq'), consultation_id: consultation.id,
        patient_id: consultation.patient_id, doctor_id: consultation.doctor_id,
        facility_id: consultation.facility_id || null, parameter_name: parameterName,
        instructions: String(body.instructions || '').trim().slice(0, 1000) || null,
        status: 'pending', requested_at: now, created_at: now, updated_at: now,
      }
      const insert = await insertAdaptive('vital_parameter_requests', request)
      if (insert.error) return res.status(503).json({ error: 'Vital request could not be saved.' })

      await insertAdaptive('notifications', {
        id: generateId('notif'), user_id: consultation.patient_id, user_type: 'patient',
        notification_type: 'vital_request', type: 'vital_request', title: 'Vital sign requested',
        message: request.instructions || `Your doctor requested ${parameterName}. Open the active consultation to capture and save it.`,
        related_resource_type: 'vital_parameter_request', related_resource_id: request.id,
        is_read: false, notification_channels: ['in_app', 'voice_prompt'], created_at: now,
      }).catch(() => null)

      const patient = await findPatientByIdentifier(consultation.patient_id).catch(() => null)
      const emailDelivery = patient?.email
        ? await sendUserNotificationEmail({
          userId: consultation.patient_id, userType: 'patient', email: patient.email, name: patient.name,
          subject: 'GlobalDoc vital sign request',
          message: request.instructions || `Your doctor requested ${parameterName}. Open your active consultation to accept or skip the request.`,
          actionUrl: `${getPublicAppUrl()}/patient`, purpose: 'vital_request',
          resourceType: 'vital_parameter_request', resourceId: request.id,
        }).catch(() => ({ sent: false, reason: 'Email delivery unavailable' }))
        : { sent: false, reason: 'Patient email missing' }
      return res.status(201).json({ request, emailDelivery, message: 'Vital request sent.' })
    } catch (error) {
      console.error('Vital request failed:', error.message)
      return res.status(500).json({ error: 'Vital request could not be completed.' })
    }
  })

  app.get('/api/vital-requests', async (req, res) => {
    try {
      const authorized = await authorizeConsultation(req, res, supabase, req.query?.consultationId)
      if (!authorized) return
      let query = supabase.from('vital_parameter_requests').select('*')
        .eq('consultation_id', authorized.consultation.id)
        .order('requested_at', { ascending: false }).limit(50)
      if (req.query?.status) query = query.eq('status', String(req.query.status))
      const { data, error } = await query
      if (error) return res.status(503).json({ error: 'Vital requests could not be loaded.' })
      return res.json({ requests: data || [] })
    } catch (error) {
      console.error('Vital request load failed:', error.message)
      return res.status(500).json({ error: 'Vital requests could not be loaded.' })
    }
  })

  app.patch('/api/vital-requests/:requestId', async (req, res) => {
    try {
      const { data: request, error: lookupError } = await supabase.from('vital_parameter_requests')
        .select('id,consultation_id,patient_id,doctor_id,facility_id,status').eq('id', req.params.requestId).maybeSingle()
      if (lookupError) return res.status(503).json({ error: 'Vital request could not be verified.' })
      if (!request) return res.status(404).json({ error: 'Vital request not found.' })
      const authorized = await authorizeConsultation(req, res, supabase, request.consultation_id, { active: true })
      if (!authorized) return
      const { actor } = authorized
      const status = String(req.body?.status || '')
      if (!REQUEST_STATUSES.has(status)) return res.status(400).json({ error: 'Choose a valid vital request status.' })
      if (actor.actorType === 'patient' && !['measuring', 'cancelled'].includes(status)) {
        return res.status(403).json({ error: 'Patients may accept or skip a vital request.' })
      }
      const now = new Date().toISOString()
      const { data, error } = await supabase.from('vital_parameter_requests').update({
        status, completed_at: status === 'completed' ? now : null, updated_at: now,
      }).eq('id', request.id).eq('consultation_id', authorized.consultation.id).select('*').maybeSingle()
      if (error) return res.status(503).json({ error: 'Vital request could not be updated.' })
      return res.json({ request: data, message: 'Vital request updated.' })
    } catch (error) {
      console.error('Vital request update failed:', error.message)
      return res.status(500).json({ error: 'Vital request could not be updated.' })
    }
  })

  app.post('/api/vital-requests/cancel-active', async (req, res) => {
    try {
      const authorized = await authorizeConsultation(req, res, supabase, req.body?.consultationId, { active: true })
      if (!authorized) return
      const { actor, consultation } = authorized
      if (actor.actorType === 'patient') return res.status(403).json({ error: 'Patients may skip a specific vital request.' })
      const { error } = await supabase.from('vital_parameter_requests').update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('consultation_id', consultation.id).in('status', ['pending', 'measuring'])
      if (error) return res.status(503).json({ error: 'Active vital requests could not be cancelled.' })
      return res.json({ message: 'Active vital requests cancelled.' })
    } catch (error) {
      console.error('Vital request cancellation failed:', error.message)
      return res.status(500).json({ error: 'Active vital requests could not be cancelled.' })
    }
  })

  app.get('/api/vital-parameters', async (req, res) => {
    try {
      const authorized = await authorizeConsultation(req, res, supabase, req.query?.consultationId)
      if (!authorized) return
      const { data, error } = await supabase.from('vital_parameters').select('*')
        .eq('consultation_id', authorized.consultation.id)
        .order('measured_at', { ascending: false }).limit(100)
      if (error) return res.status(503).json({ error: 'Vital readings could not be loaded.' })
      return res.json({ vitals: data || [] })
    } catch (error) {
      console.error('Vital readings load failed:', error.message)
      return res.status(500).json({ error: 'Vital readings could not be loaded.' })
    }
  })

  app.post('/api/vital-parameters', async (req, res) => {
    try {
      const body = req.body || {}
      const authorized = await authorizeConsultation(req, res, supabase, body.consultation_id, { active: true })
      if (!authorized) return
      const { actor, consultation } = authorized
      const parameterName = String(body.parameter_name || '').trim().toLowerCase()
      if (!VITAL_NAMES.has(parameterName)) return res.status(400).json({ error: 'Choose a supported vital parameter.' })
      if (body.patient_id && String(body.patient_id) !== String(consultation.patient_id)) return res.status(403).json({ error: 'Vital patient does not match this consultation.' })
      if (body.doctor_id && String(body.doctor_id) !== String(consultation.doctor_id)) return res.status(403).json({ error: 'Vital doctor does not match this consultation.' })
      if (actor.actorType === 'patient' && !body.request_id) return res.status(403).json({ error: 'Patients can submit readings only for a current consultation request.' })
      if (body.request_id) {
        const { data: request, error: requestError } = await supabase.from('vital_parameter_requests')
          .select('id,consultation_id,patient_id,doctor_id,parameter_name,status').eq('id', body.request_id).maybeSingle()
        if (requestError) return res.status(503).json({ error: 'Vital request could not be verified.' })
        if (!request || request.consultation_id !== consultation.id || request.patient_id !== consultation.patient_id
          || request.doctor_id !== consultation.doctor_id || request.parameter_name !== parameterName
          || !['pending', 'measuring'].includes(request.status)) {
          return res.status(409).json({ error: 'The vital request is no longer active or does not match this consultation.' })
        }
      }
      const idempotencyKey = String(body.idempotency_key || '').trim() || null
      const { data, error } = await supabase.rpc('gd_save_consultation_vital', {
        p_consultation_id: consultation.id,
        p_patient_id: consultation.patient_id,
        p_doctor_id: consultation.doctor_id,
        p_facility_id: consultation.facility_id || null,
        p_vital_id: body.vital_id ? String(body.vital_id) : null,
        p_idempotency_key: idempotencyKey,
        p_request_id: body.request_id ? String(body.request_id) : null,
        p_parameter_name: parameterName,
        p_parameter_value: String(body.parameter_value ?? ''),
        p_unit: String(body.unit || '').trim() || null,
        p_source: String(body.source || 'manual').trim().slice(0, 80) || 'manual',
        p_confidence: body.confidence === undefined || body.confidence === null ? null : Number(body.confidence),
        p_metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
        p_measured_at: body.measured_at || new Date().toISOString(),
        p_actor_type: actor.actorType,
        p_actor_id: actor.actorId,
      })
      if (error) return sendDbError(res, error, 'Vital reading could not be saved.')
      const vital = data?.vital || null
      if (!vital) return res.status(503).json({ error: 'Vital reading was not returned after saving.' })
      return res.status(data.replayed ? 200 : 201).json({ vital, signalId: data.signalId || null, replayed: data.replayed === true, message: 'Vital reading saved and shared with consultation participants.' })
    } catch (error) {
      console.error('Vital reading save failed:', error.message)
      return res.status(500).json({ error: 'Vital reading could not be saved.' })
    }
  })
}
