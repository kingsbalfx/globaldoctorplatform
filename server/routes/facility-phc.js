import { actorSessionFromRequest } from '../auth/actor-session-proof.js'

const QUEUE_STATUSES = new Set(['waiting', 'triage', 'in_consultation', 'completed', 'cancelled'])
const LAB_STATUSES = new Set(['requested', 'collected', 'processing', 'resulted', 'reviewed', 'cancelled'])
const ACTIVE_CONSULTATION_STATUSES = new Set(['active', 'in_progress'])
// Triage fields shared with the live consultation vital stream (see gd_save_consultation_vital).
const CONSULTATION_VITALS = [
  ['blood_pressure', 'mmHg'],
  ['heart_rate', 'bpm'],
  ['temperature', '°C'],
  ['oxygen_level', '%'],
  ['respiratory_rate', 'breaths/min'],
  ['glucose', 'mg/dL'],
  ['weight', 'kg'],
  ['notes', ''],
]
const NUMERIC_VITAL_PATTERN = /^[0-9]+(\.[0-9]{1,2})?$/
const BLOOD_PRESSURE_PATTERN = /^[0-9]{2,3}\/[0-9]{2,3}$/

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max)
}

function triageVitalIsStorable(name, value) {
  if (name === 'notes') return value.length <= 2000
  if (name === 'blood_pressure') return BLOOD_PRESSURE_PATTERN.test(value)
  return NUMERIC_VITAL_PATTERN.test(value) && value.length <= 80
}

function normalizeTriage(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const output = {}
  for (const key of ['blood_pressure', 'heart_rate', 'temperature', 'oxygen_level', 'respiratory_rate', 'glucose', 'weight', 'notes']) {
    const item = text(source[key], key === 'notes' ? 2000 : 32)
    if (item) output[key] = item
  }
  return output
}

async function authorizeFacility(req, res, supabase, facilityId) {
  const actor = actorSessionFromRequest(req)
  if (!actor || actor.actorType !== 'facility' || actor.actorId !== String(facilityId || '')) {
    res.status(401).json({ error: 'A valid signed session for this facility is required.' })
    return null
  }
  const { data: facility, error } = await supabase.from('facilities')
    .select('id,type,is_active,name').eq('id', String(facilityId)).maybeSingle()
  if (error) {
    console.error('Facility PHC authorization lookup failed:', error.message)
    res.status(503).json({ error: 'Facility access could not be verified.' })
    return null
  }
  if (!facility) {
    res.status(404).json({ error: 'Facility not found.' })
    return null
  }
  if (facility.is_active === false) {
    res.status(403).json({ error: 'This facility account is paused.' })
    return null
  }
  if (!['phc', 'private_clinic'].includes(String(facility.type || '').toLowerCase())) {
    res.status(403).json({ error: 'PHC workflows are available to PHC and private clinic facilities.' })
    return null
  }
  return facility
}

async function findFacilityPatient(supabase, facilityId, patientId) {
  const { data, error } = await supabase.from('patients')
    .select('id,name,phone,facility_id')
    .eq('id', String(patientId || '')).eq('facility_id', String(facilityId)).maybeSingle()
  return { patient: data, error }
}

function sendQueryError(res, label, error) {
  console.error(label, { code: error?.code || null, message: error?.message || null })
  return res.status(503).json({ error: `${label} could not be completed.` })
}

function entryMetadata(entry) {
  return entry && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata) ? entry.metadata : {}
}

async function resolveTriageConsultation(supabase, facilityId, entry, consultationId) {
  const targetId = text(consultationId, 180) || text(entry?.consultation_id, 180) || text(entryMetadata(entry).consultation_id, 180)
  if (!targetId) return { consultation: null, reason: 'No consultation is linked to this triage entry.' }
  const { data, error } = await supabase.from('consultations_ng')
    .select('id,patient_id,doctor_id,facility_id,status').eq('id', targetId).maybeSingle()
  if (error) return { consultation: null, error, reason: 'Consultation lookup failed.' }
  if (!data) return { consultation: null, reason: 'The linked consultation was not found.' }
  if (String(data.patient_id || '') !== String(entry?.patient_id || '')) {
    return { consultation: null, reason: 'The linked consultation belongs to another patient.' }
  }
  if (String(data.facility_id || '') !== facilityId) {
    return { consultation: null, reason: 'The linked consultation is assigned to another facility.' }
  }
  if (!data.doctor_id) return { consultation: null, reason: 'The linked consultation has no assigned doctor.' }
  if (!ACTIVE_CONSULTATION_STATUSES.has(String(data.status || '').toLowerCase())) {
    return { consultation: null, reason: 'The linked consultation is not active.' }
  }
  return { consultation: data, reason: null }
}

// Facility triage readings are mirrored into the consultation vital stream so the assigned
// doctor receives them live (gd_save_consultation_vital also emits a vitals_update signal).
async function syncTriageVitalsToConsultation({ supabase, facilityId, entry, triage, consultationId }) {
  const resolved = await resolveTriageConsultation(supabase, facilityId, entry, consultationId)
  if (!resolved.consultation) {
    return { consultationId: null, synced: [], skipped: [], reason: resolved.reason, error: resolved.error || null }
  }
  const consultation = resolved.consultation
  const previousIds = entryMetadata(entry).vital_ids
  const vitalIds = previousIds && typeof previousIds === 'object' && !Array.isArray(previousIds) ? { ...previousIds } : {}
  const synced = []
  const skipped = []
  const now = new Date().toISOString()
  for (const [name, unit] of CONSULTATION_VITALS) {
    const value = text(triage?.[name], name === 'notes' ? 2000 : 80)
    if (!value) continue
    if (!triageVitalIsStorable(name, value)) {
      skipped.push({ parameter: name, reason: 'The recorded value is not a valid consultation vital reading.' })
      continue
    }
    const { data, error } = await supabase.rpc('gd_save_consultation_vital', {
      p_consultation_id: consultation.id,
      p_patient_id: consultation.patient_id,
      p_doctor_id: consultation.doctor_id,
      p_facility_id: consultation.facility_id,
      p_vital_id: vitalIds[name] ? String(vitalIds[name]) : null,
      p_idempotency_key: null,
      p_request_id: null,
      p_parameter_name: name,
      p_parameter_value: value,
      p_unit: unit || null,
      p_source: 'facility_triage',
      p_confidence: null,
      p_metadata: { queueEntryId: entry.id, facilityId, triage: true },
      p_measured_at: now,
      p_actor_type: 'facility',
      p_actor_id: facilityId,
    })
    if (error || !data?.vital?.id) {
      delete vitalIds[name]
      skipped.push({ parameter: name, reason: error?.message || 'The vital reading could not be stored in the consultation.' })
      continue
    }
    vitalIds[name] = data.vital.id
    synced.push(name)
  }
  return { consultationId: consultation.id, synced, skipped, vitalIds, reason: null, error: null }
}

export function registerFacilityPhcRoutes(app, { supabase, generateId }) {
  const base = '/api/facilities/:facilityId/phc'

  app.get(`${base}/workspace`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const now = new Date()
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
      const [patientsResult, queueResult, outgoingResult, incomingResult, pharmacyResult, labsResult] = await Promise.all([
        supabase.from('patients').select('id,name,phone,gender,facility_id').eq('facility_id', facilityId).order('created_at', { ascending: false }).limit(200),
        supabase.from('facility_queue_entries').select('*').eq('facility_id', facilityId).gte('checked_in_at', start).order('checked_in_at', { ascending: false }).limit(200),
        supabase.from('facility_referrals').select('*').eq('from_facility_id', facilityId).order('created_at', { ascending: false }).limit(100),
        supabase.from('facility_referrals').select('*').eq('to_facility_id', facilityId).order('created_at', { ascending: false }).limit(100),
        supabase.from('pharmacy_dispense_records').select('*').eq('facility_id', facilityId).order('dispensed_at', { ascending: false }).limit(100),
        supabase.from('lab_workflow_orders').select('*').eq('facility_id', facilityId).order('created_at', { ascending: false }).limit(100),
      ])
      const failed = [patientsResult, queueResult, outgoingResult, incomingResult, pharmacyResult, labsResult].find((result) => result.error)
      if (failed) return sendQueryError(res, 'Facility PHC workspace load', failed.error)
      const referrals = [...(outgoingResult.data || []), ...(incomingResult.data || [])]
        .filter((item, index, all) => all.findIndex((candidate) => candidate.id === item.id) === index)
      const patientIds = (patientsResult.data || []).map((patient) => patient.id)
      const prescriptionsResult = patientIds.length
        ? await supabase.from('prescriptions').select('id,patient_id,consultation_id,medications,status,issued_at,facility_id').in('patient_id', patientIds).order('issued_at', { ascending: false }).limit(200)
        : { data: [], error: null }
      if (prescriptionsResult.error) return sendQueryError(res, 'Facility prescription load', prescriptionsResult.error)
      return res.json({
        facility: { id: facility.id, name: facility.name, type: facility.type },
        patients: patientsResult.data || [], queue: queueResult.data || [], referrals,
        pharmacy: pharmacyResult.data || [], labs: labsResult.data || [], prescriptions: prescriptionsResult.data || [],
      })
    } catch (error) {
      console.error('Facility PHC workspace load failed:', error.message)
      return res.status(500).json({ error: 'Facility PHC workspace could not be loaded.' })
    }
  })

  app.post(`${base}/queue`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const patientResult = await findFacilityPatient(supabase, facilityId, req.body?.patientId)
      if (patientResult.error) return sendQueryError(res, 'Facility patient lookup', patientResult.error)
      if (!patientResult.patient) return res.status(404).json({ error: 'Patient is not registered to this facility.' })
      const now = new Date().toISOString()
      const triage = normalizeTriage(req.body?.vitals)
      const consultationId = text(req.body?.consultationId, 180)
      const row = {
        id: generateId('phcqueue'), facility_id: facilityId, patient_id: patientResult.patient.id,
        patient_code: patientResult.patient.id, queue_type: 'triage',
        priority: ['normal', 'urgent', 'emergency'].includes(text(req.body?.priority, 20)) ? text(req.body.priority, 20) : 'normal',
        reason: text(req.body?.reason, 1000) || null, vitals: triage,
        status: 'waiting', checked_in_at: now, consultation_id: consultationId || null,
        metadata: { source: 'facility_phc_portal' },
        created_at: now, updated_at: now,
      }
      const { data: entry, error } = await supabase.from('facility_queue_entries').insert(row).select('*').single()
      if (error) return sendQueryError(res, 'PHC queue check-in', error)
      let record = entry
      let vitalsSync = null
      if (Object.keys(triage).length) {
        vitalsSync = await syncTriageVitalsToConsultation({
          supabase, facilityId, entry: record, triage, consultationId,
        })
        if (vitalsSync.consultationId) {
          const metadata = { ...entryMetadata(record), vital_ids: vitalsSync.vitalIds }
          const { data: refreshed, error: metadataError } = await supabase.from('facility_queue_entries')
            .update({ metadata, consultation_id: vitalsSync.consultationId, updated_at: new Date().toISOString() })
            .eq('id', record.id).eq('facility_id', facilityId).select('*').maybeSingle()
          if (!metadataError && refreshed) record = refreshed
        }
      }
      return res.status(201).json({ entry: record, vitalsSync })
    } catch (error) {
      console.error('PHC queue check-in failed:', error.message)
      return res.status(500).json({ error: 'Patient could not be checked in.' })
    }
  })

  app.patch(`${base}/queue/:entryId`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const updates = { updated_at: new Date().toISOString() }
      if (req.body?.status !== undefined) {
        const status = text(req.body.status, 32)
        if (!QUEUE_STATUSES.has(status)) return res.status(400).json({ error: 'Choose a valid queue status.' })
        updates.status = status
        if (status === 'completed') updates.completed_at = updates.updated_at
      }
      if (req.body?.vitals !== undefined) {
        updates.vitals = normalizeTriage(req.body.vitals)
        updates.triage_completed_at = updates.updated_at
        updates.triage_by = facilityId
      }
      if (req.body?.reason !== undefined) updates.reason = text(req.body.reason, 1000) || null
      const { data: updated, error } = await supabase.from('facility_queue_entries').update(updates)
        .eq('id', req.params.entryId).eq('facility_id', facilityId).select('*').maybeSingle()
      if (error) return sendQueryError(res, 'PHC triage update', error)
      if (!updated) return res.status(404).json({ error: 'Queue entry not found for this facility.' })
      let record = updated
      let vitalsSync = null
      if (updates.vitals && Object.keys(updates.vitals).length) {
        vitalsSync = await syncTriageVitalsToConsultation({
          supabase, facilityId, entry: record, triage: updates.vitals, consultationId: req.body?.consultationId,
        })
        if (vitalsSync.consultationId) {
          const metadata = { ...entryMetadata(record), vital_ids: vitalsSync.vitalIds }
          const { data: refreshed, error: metadataError } = await supabase.from('facility_queue_entries')
            .update({ metadata, consultation_id: vitalsSync.consultationId, updated_at: new Date().toISOString() })
            .eq('id', record.id).eq('facility_id', facilityId).select('*').maybeSingle()
          if (!metadataError && refreshed) record = refreshed
        }
      }
      return res.json({ entry: record, vitalsSync })
    } catch (error) {
      console.error('PHC triage update failed:', error.message)
      return res.status(500).json({ error: 'Queue entry could not be updated.' })
    }
  })

  app.post(`${base}/referrals`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const patientResult = await findFacilityPatient(supabase, facilityId, req.body?.patientId)
      if (patientResult.error) return sendQueryError(res, 'Facility patient lookup', patientResult.error)
      if (!patientResult.patient) return res.status(404).json({ error: 'Patient is not registered to this facility.' })
      const toFacilityId = text(req.body?.toFacilityId, 180)
      if (!toFacilityId || toFacilityId === facilityId) return res.status(400).json({ error: 'Choose a different receiving facility.' })
      const { data: target, error: targetError } = await supabase.from('facilities').select('id,type,is_active').eq('id', toFacilityId).maybeSingle()
      if (targetError) return sendQueryError(res, 'Referral facility lookup', targetError)
      if (!target || target.is_active === false) return res.status(404).json({ error: 'Receiving facility is unavailable.' })
      const now = new Date().toISOString()
      const row = {
        id: generateId('phcref'), code: `GD-${String(target.type || 'FAC').slice(0, 3).toUpperCase()}-${generateId('').replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase()}`,
        facility_id: toFacilityId, facility_type: target.type, patient_id: patientResult.patient.id,
        patient_code: patientResult.patient.id, from_facility_id: facilityId, to_facility_id: toFacilityId,
        consultation_id: text(req.body?.consultationId, 180) || null,
        specialty: text(req.body?.specialty, 120) || null, reason: text(req.body?.reason, 1000),
        urgency: ['routine', 'urgent', 'emergency'].includes(text(req.body?.urgency, 20)) ? text(req.body.urgency, 20) : 'routine',
        status: 'pending', referred_by_type: 'facility', referred_by_id: facilityId,
        notes: text(req.body?.notes, 2000) || null, created_at: now, updated_at: now,
      }
      if (!row.reason) return res.status(400).json({ error: 'Referral reason is required.' })
      const { data, error } = await supabase.from('facility_referrals').insert(row).select('*').single()
      if (error) return sendQueryError(res, 'PHC referral', error)
      return res.status(201).json({ referral: data })
    } catch (error) {
      console.error('PHC referral failed:', error.message)
      return res.status(500).json({ error: 'Referral could not be created.' })
    }
  })

  app.post(`${base}/pharmacy/dispense`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const patientResult = await findFacilityPatient(supabase, facilityId, req.body?.patientId)
      if (patientResult.error) return sendQueryError(res, 'Facility patient lookup', patientResult.error)
      if (!patientResult.patient) return res.status(404).json({ error: 'Patient is not registered to this facility.' })
      const prescriptionId = text(req.body?.prescriptionId, 180)
      const { data: prescription, error: prescriptionError } = await supabase.from('prescriptions')
        .select('id,patient_id,consultation_id,medications,status,facility_id').eq('id', prescriptionId).maybeSingle()
      if (prescriptionError) return sendQueryError(res, 'Prescription lookup', prescriptionError)
      if (!prescription || prescription.patient_id !== patientResult.patient.id) return res.status(404).json({ error: 'A prescription for this facility patient was not found.' })
      if (!['sent', 'active', 'issued'].includes(String(prescription.status || '').toLowerCase())) {
        return res.status(409).json({ error: 'Only active clinician prescriptions can be dispensed.' })
      }
      if (prescription.facility_id && prescription.facility_id !== facilityId) return res.status(403).json({ error: 'This prescription is assigned to another facility.' })
      const medicineName = text(req.body?.medicineName, 180)
      const quantity = text(req.body?.quantity, 80)
      const idempotencyKey = text(req.body?.idempotencyKey, 180)
      if (!medicineName || !quantity || !idempotencyKey) return res.status(400).json({ error: 'Medicine, quantity, and idempotency key are required.' })
      const row = {
        id: generateId('dispense'), facility_id: facilityId, patient_id: patientResult.patient.id,
        patient_code: patientResult.patient.id, medication_order_id: prescriptionId,
        prescription_id: prescriptionId, consultation_id: prescription.consultation_id || null,
        idempotency_key: idempotencyKey, medicine_name: medicineName, quantity,
        dispensed_by: facilityId, dispensed_by_type: 'facility', status: 'dispensed',
        dispense_details: { prescriptionId }, notes: text(req.body?.notes, 1000) || null,
        dispensed_at: new Date().toISOString(),
      }
      const { data: existing } = await supabase.from('pharmacy_dispense_records').select('*')
        .eq('facility_id', facilityId).eq('idempotency_key', idempotencyKey).maybeSingle()
      if (existing) return res.json({ dispense: existing, replayed: true })
      const { data, error } = await supabase.from('pharmacy_dispense_records').insert(row).select('*').single()
      if (error?.code === '23505') {
        const { data: replay } = await supabase.from('pharmacy_dispense_records').select('*')
          .eq('facility_id', facilityId).eq('idempotency_key', idempotencyKey).maybeSingle()
        if (replay) return res.json({ dispense: replay, replayed: true })
      }
      if (error) return sendQueryError(res, 'PHC pharmacy dispense', error)
      return res.status(201).json({ dispense: data, replayed: false })
    } catch (error) {
      console.error('PHC pharmacy dispense failed:', error.message)
      return res.status(500).json({ error: 'Medication could not be recorded as dispensed.' })
    }
  })

  app.post(`${base}/labs`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const patientResult = await findFacilityPatient(supabase, facilityId, req.body?.patientId)
      if (patientResult.error) return sendQueryError(res, 'Facility patient lookup', patientResult.error)
      if (!patientResult.patient) return res.status(404).json({ error: 'Patient is not registered to this facility.' })
      const testName = text(req.body?.testName, 180)
      if (!testName) return res.status(400).json({ error: 'Lab test name is required.' })
      const row = {
        id: generateId('phclab'), facility_id: facilityId, patient_id: patientResult.patient.id,
        patient_code: patientResult.patient.id, consultation_id: text(req.body?.consultationId, 180) || null,
        doctor_id: text(req.body?.doctorId, 180) || null, test_name: testName,
        specimen_type: text(req.body?.specimenType, 120) || null,
        status: 'requested', priority: ['routine', 'urgent', 'emergency'].includes(text(req.body?.priority, 20)) ? text(req.body.priority, 20) : 'routine',
        requested_by: facilityId, notes: text(req.body?.notes, 1000) || null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }
      const { data, error } = await supabase.from('lab_workflow_orders').insert(row).select('*').single()
      if (error) return sendQueryError(res, 'PHC lab workflow', error)
      return res.status(201).json({ lab: data })
    } catch (error) {
      console.error('PHC lab workflow create failed:', error.message)
      return res.status(500).json({ error: 'Lab workflow request could not be created.' })
    }
  })

  app.patch(`${base}/labs/:labId`, async (req, res) => {
    try {
      const facilityId = String(req.params.facilityId)
      const facility = await authorizeFacility(req, res, supabase, facilityId)
      if (!facility) return
      const updates = { updated_at: new Date().toISOString(), reviewed_by: facilityId }
      if (req.body?.status !== undefined) {
        const status = text(req.body.status, 32)
        if (!LAB_STATUSES.has(status)) return res.status(400).json({ error: 'Choose a valid lab workflow status.' })
        updates.status = status
        if (status === 'collected') updates.collected_at = updates.updated_at
        if (status === 'resulted' || status === 'reviewed') updates.resulted_at = updates.updated_at
        if (status === 'reviewed') updates.reviewed_at = updates.updated_at
      }
      if (req.body?.resultValue !== undefined) updates.result_value = text(req.body.resultValue, 1000)
      if (req.body?.resultUnit !== undefined) updates.result_unit = text(req.body.resultUnit, 80)
      if (req.body?.resultNotes !== undefined) updates.result_notes = text(req.body.resultNotes, 2000)
      const { data, error } = await supabase.from('lab_workflow_orders').update(updates)
        .eq('id', req.params.labId).eq('facility_id', facilityId).select('*').maybeSingle()
      if (error) return sendQueryError(res, 'PHC lab workflow update', error)
      if (!data) return res.status(404).json({ error: 'Lab workflow order not found for this facility.' })
      return res.json({ lab: data })
    } catch (error) {
      console.error('PHC lab workflow update failed:', error.message)
      return res.status(500).json({ error: 'Lab workflow order could not be updated.' })
    }
  })
}
