import { createHmac, timingSafeEqual } from 'node:crypto'
import { clean, db, jsonError, makeId, safeSelect, tryAudit } from '../_healthCore.js'

function verifyActorSessionProof(proof, actorType, actorId) {
  const secret = String(process.env.JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!secret || !proof) return false
  const [payload, signature] = String(proof).split('.')
  if (!payload || !signature) return false
  const expected = createHmac('sha256', secret).update(payload).digest('base64url')
  const providedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length || !timingSafeEqual(providedBuffer, expectedBuffer)) return false
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return parsed.purpose === 'actor_session'
      && parsed.expiresAt > Date.now()
      && String(parsed.actorType) === String(actorType)
      && String(parsed.actorId) === String(actorId)
  } catch {
    return false
  }
}

function sanitizePatient(patient) {
  if (!patient || typeof patient !== 'object') return patient
  const {
    password,
    portal_pin,
    pin_hash,
    session_proof,
    refresh_token,
    access_token,
    ...safe
  } = patient
  return safe
}

async function doctorHasPatientRelationship(supabase, doctorId, patientId) {
  const relationshipTables = ['consultations_ng', 'appointments', 'prescriptions', 'lab_orders', 'patient_clinical_notes', 'clinical_soap_notes']
  const results = await Promise.all(relationshipTables.map((table) =>
    safeSelect(supabase, table, (q) => q.select('id').eq('doctor_id', doctorId).eq('patient_id', patientId).limit(1))
  ))
  return results.some((result) => (result.data || []).length > 0)
}

function normalizeTimelineItem(item) {
  return {
    id: item.id,
    type: item.event_type || item.type || 'event',
    title: item.title || item.subject || item.file_name || item.name || item.test_name || item.diagnosis || item.status || 'Health event',
    summary: item.summary || item.complaint || item.description || item.diagnosis || item.notes || item.result_text || item.instructions || '',
    at: item.event_at || item.created_at || item.updated_at || item.scheduled_date || item.issued_at || new Date().toISOString(),
    source: item.source_table || item.source || '',
    metadata: item.metadata || {},
  }
}

async function selectRows(supabase, table, patientId, patientCode, orderColumn = 'created_at', limit = 50, supportsPatientCode = false, selectColumns = '*') {
  const attempts = []
  if (patientId) {
    attempts.push(safeSelect(supabase, table, (q) => q.select(selectColumns).eq('patient_id', patientId).order(orderColumn, { ascending: false }).limit(limit)))
  }
  if (supportsPatientCode && patientCode && patientCode !== patientId) {
    attempts.push(safeSelect(supabase, table, (q) => q.select(selectColumns).eq('patient_code', patientCode).order(orderColumn, { ascending: false }).limit(limit)))
  }
  if (attempts.length === 0) return { data: [], errors: [] }
  const results = await Promise.all(attempts)
  const byId = new Map()
  for (const result of results) {
    for (const row of result.data || []) byId.set(row.id || JSON.stringify(row), row)
  }
  return {
    data: [...byId.values()].sort((a, b) => new Date(b[orderColumn] || b.created_at || 0) - new Date(a[orderColumn] || a.created_at || 0)).slice(0, limit),
    errors: results.map((result) => result.error).filter(Boolean),
  }
}

async function selectPatient(supabase, patientId, patientCode) {
  const [patient, phcById, phcByCode] = await Promise.all([
    patientId ? safeSelect(supabase, 'patients', (q) => q.select('*').eq('id', patientId).maybeSingle(), null) : { data: null, error: null },
    patientId ? safeSelect(supabase, 'phc_patients', (q) => q.select('*').eq('id', patientId).maybeSingle(), null) : { data: null, error: null },
    patientCode ? safeSelect(supabase, 'phc_patients', (q) => q.select('*').eq('patient_code', patientCode).maybeSingle(), null) : { data: null, error: null },
  ])
  return {
    patient: patient.data || phcById.data || phcByCode.data || null,
    phc: phcById.data || phcByCode.data || null,
    errors: [patient.error, phcById.error, phcByCode.error].filter(Boolean),
  }
}

function appendItems(timeline, rows, type, title, summary, at) {
  for (const item of rows || []) {
    timeline.push(normalizeTimelineItem({
      ...item,
      event_type: type,
      title: typeof title === 'function' ? title(item) : title,
      summary: typeof summary === 'function' ? summary(item) : item[summary] || '',
      event_at: typeof at === 'function' ? at(item) : item[at] || item.created_at,
    }))
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return jsonError(res, 405, 'Method not allowed.')
  }

  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')

  const requestedPatientId = clean(req.query?.patientId, 160)
  const requestedPatientCode = clean(req.query?.patientCode, 160)
  if (!requestedPatientId && !requestedPatientCode) return jsonError(res, 400, 'patientId or patientCode is required.')

  const actorType = clean(req.headers['x-actor-type'], 24)
  const actorId = clean(req.headers['x-actor-id'], 160)
  const sessionProof = clean(req.headers['x-session-proof'], 1200)
  if (!['patient', 'doctor'].includes(actorType) || !actorId || !verifyActorSessionProof(sessionProof, actorType, actorId)) {
    return jsonError(res, 401, 'A valid patient or doctor session is required to access Health Passport records.')
  }

  const selectedPatient = await selectPatient(supabase, requestedPatientId, requestedPatientCode)
  const patient = selectedPatient.patient
  const patientId = clean(patient?.id, 160) || requestedPatientId
  const patientCode = clean(patient?.patient_code, 160) || requestedPatientCode
  if (!patientId) return jsonError(res, 404, 'Patient record not found.')

  if (actorType === 'patient' && actorId !== patientId) {
    return jsonError(res, 403, 'You can only view your own Health Passport.')
  }
  if (actorType === 'doctor' && !(await doctorHasPatientRelationship(supabase, actorId, patientId))) {
    return jsonError(res, 403, 'This patient is not linked to your clinical records.')
  }

  const tables = [
    ['appointments', 'scheduled_date', 50, false, '*'],
    ['consultations_ng', 'created_at', 50, false, '*'],
    // Older production patient_files tables may not have uploaded_at; created_at is the portable timestamp.
    ['patient_files', 'created_at', 50, false, 'id,patient_id,name,file_name,file_type,mime_type,file_size,created_at'],
    ['prescriptions', 'issued_at', 50, false, '*'],
    ['lab_orders', 'created_at', 50, false, '*'],
    ['patient_clinical_notes', 'created_at', 80, false, '*'],
    ['vital_parameter_requests', 'created_at', 80, false, '*'],
    ['vital_parameters', 'measured_at', 100, false, '*'],
    ['emergency_requests', 'created_at', 50, false, '*'],
    ['patient_consents', 'created_at', 80, false, '*'],
    ['gd_consent_history', 'created_at', 80, true, '*'],
    ['patient_care_plans', 'created_at', 50, false, '*'],
    ['care_plan_tasks', 'created_at', 120, false, '*'],
    ['clinical_soap_notes', 'created_at', 50, false, '*'],
    ['health_passport_events', 'event_at', 100, false, '*'],
    ['clinical_triage_events', 'created_at', 50, false, '*'],
    ['medication_orders', 'created_at', 50, false, '*'],
    ['lab_results', 'created_at', 50, false, '*'],
    ['consultation_summaries', 'created_at', 50, false, '*'],
    ['facility_queue_entries', 'created_at', 50, true, '*'],
    ['facility_referrals', 'created_at', 50, true, '*'],
    ['pharmacy_dispense_records', 'created_at', 50, true, '*'],
    ['lab_workflow_orders', 'created_at', 50, true, '*'],
    ['gd_assistant_intakes', 'created_at', 50, true, 'id,patient_id,patient_code,language_name,summary_text,routing_note,safety_notice,status,created_at'],
    ['gd_staff_summaries', 'created_at', 50, false, 'id,patient_id,patient_code,summary_type,summary_text,reviewer_type,reviewer_note,actor_id,reviewed_by,reviewed_at,status,consultation_id,created_at'],
  ]

  const loaded = await Promise.all(tables.map(async ([table, orderColumn, limit, supportsPatientCode, selectColumns]) => {
    const result = await selectRows(supabase, table, patientId, patientCode, orderColumn, limit, supportsPatientCode, selectColumns)
    return [table, result]
  }))
  const data = Object.fromEntries(loaded.map(([table, result]) => [table, result.data]))
  if (actorType === 'patient') {
    // AI clinical summaries remain private until a doctor has explicitly approved them.
    data.gd_staff_summaries = (data.gd_staff_summaries || []).filter((row) => row.status === 'approved')
  }
  const warnings = [
    ...selectedPatient.errors,
    ...loaded.flatMap(([table, result]) => result.errors.map((message) => `${table}: ${message}`)),
  ]

  const timeline = [...(data.health_passport_events || []).map(normalizeTimelineItem)]
  appendItems(timeline, data.appointments, 'appointment', (item) => item.consultation_type || item.doctor_specialty || 'Appointment', (item) => item.status || item.doctor_name || '', (item) => item.scheduled_date || item.created_at)
  appendItems(timeline, data.consultations_ng, 'consultation', (item) => item.channel || item.track || 'Consultation', (item) => item.status || '', (item) => item.completed_at || item.created_at)
  appendItems(timeline, data.patient_clinical_notes, 'clinical_note_legacy', (item) => item.diagnosis ? `Clinical note: ${item.diagnosis}` : 'Clinical note', (item) => [item.diagnosis, item.plan, item.follow_up].filter(Boolean).join('\n\n'), 'created_at')
  appendItems(timeline, data.vital_parameters, 'vital_parameter', (item) => item.parameter_name || 'Vital parameter', (item) => [item.parameter_value, item.unit].filter(Boolean).join(' '), (item) => item.measured_at || item.created_at)
  appendItems(timeline, data.vital_parameter_requests, 'vital_request', (item) => item.parameter_name || 'Vital measurement requested', (item) => item.instructions || item.status || '', (item) => item.requested_at || item.created_at)
  appendItems(timeline, data.emergency_requests, 'emergency_request', 'Emergency request', (item) => item.reason || item.status || '', 'created_at')
  appendItems(timeline, data.patient_files, 'document', (item) => item.file_name || item.name || 'Patient document', (item) => item.file_type || item.mime_type || item.upload_type || '', 'created_at')
  appendItems(timeline, data.prescriptions, 'prescription', 'Prescription issued', (item) => item.medications || item.prescription_text || item.notes || '', (item) => item.issued_at || item.created_at)
  appendItems(timeline, data.lab_orders, 'lab_order', (item) => item.test_name || 'Lab request', (item) => item.status || item.notes || '', 'created_at')
  appendItems(timeline, data.patient_consents, 'consent', (item) => `Consent: ${item.consent_type || 'care'}`, (item) => item.consent_given ? 'Consent recorded as given' : 'Consent not given', 'created_at')
  appendItems(timeline, data.gd_consent_history, 'consent_history', (item) => `Consent history: ${item.consent_type || 'care'}`, (item) => item.consent_status || '', 'created_at')
  appendItems(timeline, data.patient_care_plans, 'care_plan', (item) => item.title || item.plan_title || 'Care plan', (item) => item.instructions || item.goals || item.red_flags || '', 'created_at')
  appendItems(timeline, data.care_plan_tasks, 'care_plan_task', (item) => item.title || item.task_type || 'Care plan task', (item) => item.details || item.status || '', (item) => item.due_at || item.created_at)
  appendItems(timeline, data.clinical_soap_notes, 'clinical_note', (item) => item.diagnosis ? `Clinical note: ${item.diagnosis}` : 'Clinical note saved', (item) => [item.subjective, item.objective, item.assessment, item.plan, item.follow_up].filter(Boolean).join('\n\n'), 'created_at')
  appendItems(timeline, data.clinical_triage_events, 'triage', (item) => item.emergency_recommended ? 'Emergency red-flag triage' : 'Symptom triage', (item) => item.recommended_action || item.symptoms || '', 'created_at')
  appendItems(timeline, data.medication_orders, 'medication_order', (item) => item.diagnosis ? `Medication order: ${item.diagnosis}` : 'Medication order created', (item) => item.status || '', 'created_at')
  appendItems(timeline, data.lab_results, 'lab_result', (item) => item.critical_flag ? `CRITICAL lab result: ${item.test_name}` : item.abnormal_flag ? `Abnormal lab result: ${item.test_name}` : `Lab result: ${item.test_name}`, (item) => item.result_text || item.result_value || item.status || '', 'created_at')
  appendItems(timeline, data.consultation_summaries, 'consultation_summary', (item) => item.diagnosis ? `Consultation summary: ${item.diagnosis}` : 'Consultation summary', (item) => item.patient_friendly_summary || item.follow_up_plan || item.treatment_given || '', (item) => item.finalized_at || item.created_at)
  appendItems(timeline, data.facility_queue_entries, 'facility_queue', (item) => `${item.queue_type || 'Facility'} queue entry`, (item) => item.reason || item.status || '', 'created_at')
  appendItems(timeline, data.facility_referrals, 'facility_referral', (item) => `Referral: ${item.specialty || item.to_facility_id || 'Care team'}`, (item) => item.reason || item.status || '', 'created_at')
  appendItems(timeline, data.pharmacy_dispense_records, 'pharmacy_dispense', (item) => `Dispensed: ${item.medicine_name || 'Medicine'}`, (item) => item.quantity || item.status || '', (item) => item.dispensed_at || item.created_at)
  appendItems(timeline, data.lab_workflow_orders, 'lab_workflow', (item) => `Lab workflow: ${item.test_name || 'Test'}`, (item) => item.status || item.specimen_type || '', 'created_at')
  appendItems(timeline, data.gd_assistant_intakes, 'ai_health_intake', 'Patient-saved AI health intake', (item) => item.summary_text || item.routing_note || 'AI information saved by patient; not a diagnosis.', 'created_at')
  appendItems(timeline, data.gd_staff_summaries, actorType === 'doctor' ? 'clinical_ai_draft' : 'clinician_approved_ai_summary', actorType === 'doctor' ? 'AI-assisted clinical draft' : 'Doctor-approved AI-assisted summary', (item) => item.summary_text || (item.status === 'pending_human_review' ? 'Draft pending human review.' : 'Reviewed summary.'), (item) => item.reviewed_at || item.created_at)

  const sortedTimeline = timeline
    .filter((item) => item.id)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 250)

  const accessLog = await supabase.from('gd_file_access_events').insert({
    id: makeId('access'),
    file_id: null,
    file_name: 'Health Passport',
    patient_id: patientId,
    patient_code: patientCode || null,
    actor_id: actorId,
    actor_type: actorType,
    access_reason: 'Authenticated Health Passport view',
    action_name: 'viewed_health_passport',
    metadata: { timelineCount: sortedTimeline.length },
    created_at: new Date().toISOString(),
  })
  if (accessLog.error) warnings.push(`gd_file_access_events: ${accessLog.error.message}`)

  await tryAudit(supabase, {
    actorId,
    actorType,
    action: 'health_passport_viewed',
    resourceType: 'patient',
    resourceId: patientId || patientCode,
    riskLevel: 'medium',
    metadata: { timelineCount: sortedTimeline.length },
  })

  const safeFiles = (data.patient_files || []).map((file) => ({
    id: file.id,
    patient_id: file.patient_id,
    name: file.name,
    file_name: file.file_name || file.name,
    file_type: file.file_type,
    mime_type: file.mime_type,
    file_size: file.file_size,
    uploaded_at: file.uploaded_at || file.created_at || null,
    created_at: file.created_at || null,
  }))

  return res.json({
    patient: sanitizePatient(patient),
    patientCode: patientCode || null,
    timeline: sortedTimeline,
    appointments: data.appointments || [],
    consultations: data.consultations_ng || [],
    files: safeFiles,
    prescriptions: data.prescriptions || [],
    labOrders: [...(data.lab_orders || []), ...(data.lab_workflow_orders || [])],
    patientClinicalNotes: data.patient_clinical_notes || [],
    vitalParameters: data.vital_parameters || [],
    vitalParameterRequests: data.vital_parameter_requests || [],
    emergencyRequests: data.emergency_requests || [],
    medicationOrders: data.medication_orders || [],
    labResults: data.lab_results || [],
    consultationSummaries: data.consultation_summaries || [],
    consents: data.patient_consents || [],
    consentHistory: data.gd_consent_history || [],
    carePlans: data.patient_care_plans || [],
    carePlanTasks: data.care_plan_tasks || [],
    passportEvents: data.health_passport_events || [],
    clinicalNotes: data.clinical_soap_notes || [],
    triageEvents: data.clinical_triage_events || [],
    assistantIntakes: data.gd_assistant_intakes || [],
    staffSummaries: data.gd_staff_summaries || [],
    queueEntries: data.facility_queue_entries || [],
    referrals: data.facility_referrals || [],
    pharmacyRecords: data.pharmacy_dispense_records || [],
    warnings: warnings.filter(Boolean),
  })
}
