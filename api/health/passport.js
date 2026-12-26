import { clean, db, jsonError, safeSelect, tryAudit } from '../_healthCore.js'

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

async function selectRows(supabase, table, patientId, patientCode, orderColumn = 'created_at', limit = 50, supportsPatientCode = false) {
  const attempts = []
  if (patientId) {
    attempts.push(safeSelect(supabase, table, (q) => q.select('*').eq('patient_id', patientId).order(orderColumn, { ascending: false }).limit(limit)))
  }
  if (supportsPatientCode && patientCode && patientCode !== patientId) {
    attempts.push(safeSelect(supabase, table, (q) => q.select('*').eq('patient_code', patientCode).order(orderColumn, { ascending: false }).limit(limit)))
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

  const selectedPatient = await selectPatient(supabase, requestedPatientId, requestedPatientCode)
  const patient = selectedPatient.patient
  const patientId = clean(patient?.id, 160) || requestedPatientId
  const patientCode = clean(patient?.patient_code, 160) || requestedPatientCode
  const patientFilters = [patientId, patientCode].filter(Boolean)

  const tables = [
    ['consultations', 'created_at', 30, false],
    ['patient_files', 'created_at', 50, false],
    ['health_records', 'created_at', 50, false],
    ['prescriptions', 'issued_at', 50, false],
    ['lab_orders', 'created_at', 50, false],
    ['patient_consents', 'created_at', 80, false],
    ['gd_consent_history', 'created_at', 80, true],
    ['patient_care_plans', 'created_at', 50, false],
    ['clinical_soap_notes', 'created_at', 50, false],
    ['health_passport_events', 'event_at', 100, false],
    ['clinical_triage_events', 'created_at', 50, false],
    ['medication_orders', 'created_at', 50, false],
    ['lab_results', 'created_at', 50, false],
    ['consultation_summaries', 'created_at', 50, false],
    ['facility_queue_entries', 'created_at', 50, true],
    ['facility_referrals', 'created_at', 50, true],
    ['pharmacy_dispense_records', 'created_at', 50, true],
    ['lab_workflow_orders', 'created_at', 50, true],
  ]

  const loaded = await Promise.all(tables.map(async ([table, orderColumn, limit, supportsPatientCode]) => {
    const result = await selectRows(supabase, table, patientId, patientCode, orderColumn, limit, supportsPatientCode)
    return [table, result]
  }))
  const data = Object.fromEntries(loaded.map(([table, result]) => [table, result.data]))
  const warnings = [
    ...selectedPatient.errors,
    ...loaded.flatMap(([table, result]) => result.errors.map((message) => `${table}: ${message}`)),
  ]

  const timeline = [...(data.health_passport_events || []).map(normalizeTimelineItem)]
  appendItems(timeline, data.consultations, 'consultation', (item) => item.consultation_type || item.channel || 'Consultation', (item) => item.status || item.description || item.notes || '', (item) => item.scheduled_date || item.created_at)
  appendItems(timeline, data.patient_files, 'document', (item) => item.file_name || item.name || 'Patient document', (item) => item.file_type || item.mime_type || item.upload_type || '', 'created_at')
  appendItems(timeline, data.health_records, 'health_record', (item) => item.file_name || item.record_type || 'Health record', (item) => item.test_result || item.notes || item.record_type || '', 'created_at')
  appendItems(timeline, data.prescriptions, 'prescription', 'Prescription issued', (item) => item.medications || item.prescription_text || item.notes || '', (item) => item.issued_at || item.created_at)
  appendItems(timeline, data.lab_orders, 'lab_order', (item) => item.test_name || 'Lab request', (item) => item.status || item.notes || '', 'created_at')
  appendItems(timeline, data.patient_consents, 'consent', (item) => `Consent: ${item.consent_type || 'care'}`, (item) => item.consent_given ? 'Consent recorded as given' : 'Consent not given', 'created_at')
  appendItems(timeline, data.gd_consent_history, 'consent_history', (item) => `Consent history: ${item.consent_type || 'care'}`, (item) => item.consent_status || '', 'created_at')
  appendItems(timeline, data.patient_care_plans, 'care_plan', (item) => item.title || item.plan_title || 'Care plan', (item) => item.instructions || item.goals || item.red_flags || '', 'created_at')
  appendItems(timeline, data.clinical_soap_notes, 'clinical_note', (item) => item.diagnosis ? `Clinical note: ${item.diagnosis}` : 'Clinical note saved', (item) => [item.subjective, item.objective, item.assessment, item.plan, item.follow_up].filter(Boolean).join('\n\n'), 'created_at')
  appendItems(timeline, data.clinical_triage_events, 'triage', (item) => item.emergency_recommended ? 'Emergency red-flag triage' : 'Symptom triage', (item) => item.recommended_action || item.symptoms || '', 'created_at')
  appendItems(timeline, data.medication_orders, 'medication_order', (item) => item.diagnosis ? `Medication order: ${item.diagnosis}` : 'Medication order created', (item) => item.status || '', 'created_at')
  appendItems(timeline, data.lab_results, 'lab_result', (item) => item.critical_flag ? `CRITICAL lab result: ${item.test_name}` : item.abnormal_flag ? `Abnormal lab result: ${item.test_name}` : `Lab result: ${item.test_name}`, (item) => item.result_text || item.result_value || item.status || '', 'created_at')
  appendItems(timeline, data.consultation_summaries, 'consultation_summary', (item) => item.diagnosis ? `Consultation summary: ${item.diagnosis}` : 'Consultation summary', (item) => item.patient_friendly_summary || item.follow_up_plan || item.treatment_given || '', (item) => item.finalized_at || item.created_at)
  appendItems(timeline, data.facility_queue_entries, 'facility_queue', (item) => `${item.queue_type || 'Facility'} queue entry`, (item) => item.reason || item.status || '', 'created_at')
  appendItems(timeline, data.facility_referrals, 'facility_referral', (item) => `Referral: ${item.specialty || item.to_facility_id || 'Care team'}`, (item) => item.reason || item.status || '', 'created_at')
  appendItems(timeline, data.pharmacy_dispense_records, 'pharmacy_dispense', (item) => `Dispensed: ${item.medicine_name || 'Medicine'}`, (item) => item.quantity || item.status || '', (item) => item.dispensed_at || item.created_at)
  appendItems(timeline, data.lab_workflow_orders, 'lab_workflow', (item) => `Lab workflow: ${item.test_name || 'Test'}`, (item) => item.status || item.specimen_type || '', 'created_at')

  const sortedTimeline = timeline
    .filter((item) => item.id)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 250)

  await tryAudit(supabase, {
    actorId: patientId || patientCode,
    actorType: 'patient',
    action: 'health_passport_viewed',
    resourceType: 'patient',
    resourceId: patientId || patientCode,
    riskLevel: 'medium',
    metadata: { timelineCount: sortedTimeline.length },
  })

  return res.json({
    patient,
    patientCode: patientCode || null,
    timeline: sortedTimeline,
    consultations: data.consultations || [],
    files: data.patient_files || [],
    healthRecords: data.health_records || [],
    prescriptions: data.prescriptions || [],
    labOrders: [...(data.lab_orders || []), ...(data.lab_workflow_orders || [])],
    medicationOrders: data.medication_orders || [],
    labResults: data.lab_results || [],
    consultationSummaries: data.consultation_summaries || [],
    consents: data.patient_consents || [],
    consentHistory: data.gd_consent_history || [],
    carePlans: data.patient_care_plans || [],
    clinicalNotes: data.clinical_soap_notes || [],
    triageEvents: data.clinical_triage_events || [],
    queueEntries: data.facility_queue_entries || [],
    referrals: data.facility_referrals || [],
    pharmacyRecords: data.pharmacy_dispense_records || [],
    warnings: warnings.filter(Boolean),
  })
}
