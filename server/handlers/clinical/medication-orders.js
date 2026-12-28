import { clean, db, jsonError, makeId, tryAudit, authorizePatientAccess, getActorSession, getPlatformAdminFromRequest } from '../_healthCore.js'
import { runClinicalMedicationScreening } from './medication-safety.js'

function listFrom(value) {
  if (Array.isArray(value)) return value.map((item) => clean(item, 160)).filter(Boolean)
  return String(value || '').split(',').map((item) => clean(item, 160)).filter(Boolean)
}

function medicineName(item) {
  return clean(item?.medicineName || item?.medicine_name || item?.drugName || item?.name, 180)
}

function patientCode() {
  return `PHC-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`
}

function pinHash(pin) {
  const text = String(pin || '')
  let hash = 0
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) - hash) + text.charCodeAt(i)
  return `pin_${Math.abs(hash)}_${text.length}`
}

function lines(text, max = 8) {
  return clean(text, 5000).split(/[.!?\n]/).map((item) => item.trim()).filter(Boolean).slice(0, max)
}

function buildChecks(items, allergies, currentMeds, pregnancyStatus, patientAge) {
  const checks = []
  const allergyText = allergies.join(' ').toLowerCase()
  const current = currentMeds.map((item) => item.toLowerCase())
  const names = items.map((item) => medicineName(item).toLowerCase()).filter(Boolean)
  items.forEach((item, index) => {
    const name = medicineName(item)
    const lower = name.toLowerCase()
    if (!name) return
    if (allergyText && allergyText.includes(lower)) checks.push({ checkType: 'allergy_match', severity: 'critical', message: `${name} appears to match a recorded allergy. Clinician must review before issuing.`, itemIndex: index })
    if (current.includes(lower)) checks.push({ checkType: 'duplicate_current_medicine', severity: 'warning', message: `${name} also appears in current medicines. Confirm duplication is intended.`, itemIndex: index })
    if (!clean(item.dose, 120)) checks.push({ checkType: 'missing_dose', severity: 'warning', message: `${name} has no dose entered.`, itemIndex: index })
    if (!clean(item.frequency, 120)) checks.push({ checkType: 'missing_frequency', severity: 'warning', message: `${name} has no frequency entered.`, itemIndex: index })
  })
  Array.from(new Set(names.filter((name, index) => names.indexOf(name) !== index))).forEach((name) => checks.push({ checkType: 'duplicate_order_item', severity: 'warning', message: `${name} appears more than once in this order.` }))
  if (String(pregnancyStatus || '').toLowerCase().includes('preg')) checks.push({ checkType: 'pregnancy_review', severity: 'warning', message: 'Pregnancy status was marked. A licensed clinician must confirm medicine safety before issuing.' })
  const ageNumber = Number(patientAge)
  if (ageNumber > 0 && ageNumber < 12) checks.push({ checkType: 'pediatric_review', severity: 'warning', message: 'Patient age appears pediatric. Confirm age/weight-based dosing before issuing.' })
  if (!checks.length) checks.push({ checkType: 'basic_completeness', severity: 'info', message: 'No basic warning detected. This is not a full drug interaction engine.' })
  return checks
}

function buildPatientSummary(body) {
  const rows = [['Main issue', body.diagnosis], ['Treatment', body.treatmentGiven], ['Medicines', body.medicationSummary], ['Tests/labs', body.labSummary], ['Follow-up', body.followUpPlan], ['Urgent warning signs', body.redFlags]]
  return rows.map(([label, value]) => clean(value, 1200) ? `${label}: ${clean(value, 1200)}` : '').filter(Boolean).join('\n') || 'Your consultation summary is ready. Follow your clinician instructions and seek urgent care if symptoms worsen.'
}

function safetyRouting(text) {
  return /urgent|emergency|faint|bleeding|breathing|severe|chest|stroke/i.test(String(text || '')) ? 'urgent clinician review' : 'normal clinician review'
}

async function passportEvent(supabase, patientId, code, type, title, summary, table, id) {
  if (!patientId && !code) return null
  return supabase.from('health_passport_events').insert({ id: makeId('hpe'), patient_id: patientId || code, event_type: type, title, summary, source_table: table, source_id: id, event_at: new Date().toISOString(), metadata: { patientCode: code }, created_at: new Date().toISOString() }).then(() => null, () => null)
}

async function hydrateOrders(supabase, rows) {
  const orders = Array.isArray(rows) ? rows : []
  if (!orders.length) return orders
  const ids = orders.map((order) => order.id)
  const [items, checks] = await Promise.all([
    supabase.from('medication_order_items').select('*').in('order_id', ids).order('created_at', { ascending: true }),
    supabase.from('medication_order_checks').select('*').in('order_id', ids).order('created_at', { ascending: true }),
  ])
  const group = (values = []) => values.reduce((acc, row) => { if (!acc[row.order_id]) acc[row.order_id] = []; acc[row.order_id].push(row); return acc }, {})
  const itemMap = group(items.data || [])
  const checkMap = group(checks.data || [])
  return orders.map((order) => ({ ...order, items: itemMap[order.id] || [], safetyChecks: checkMap[order.id] || [] }))
}

async function insertRow(supabase, table, row, res, responseKey, message, migrationRequired = 'Run phase migrations in Supabase.') {
  const { data, error } = await supabase.from(table).insert(row).select('*').maybeSingle()
  if (error) return jsonError(res, 500, error.message, { migrationRequired })
  return res.status(201).json({ [responseKey]: data || row, message })
}

async function getMedicationOrders(supabase, req, res) {
  const patientId = clean(req.query?.patientId, 160)
  const doctorId = clean(req.query?.doctorId, 160)
  const code = clean(req.query?.code, 160)
  if (code) {
    // The high-entropy verification code is a bearer reference; return status only, never patient data.
    const { data, error } = await supabase.from('medication_orders')
      .select('id,status,verification_code,issued_at,expires_at,created_at')
      .eq('verification_code', code).maybeSingle()
    if (error) return jsonError(res, 500, error.message)
    if (!data || (data.expires_at && new Date(data.expires_at).getTime() < Date.now())) return jsonError(res, 404, 'Medication order code is invalid or expired.')
    return res.json({ verification: data })
  }

  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid patient or doctor session is required.')
  if (patientId) {
    const access = await authorizePatientAccess(supabase, req, patientId)
    if (!access.ok) return jsonError(res, access.status, access.error)
  } else if (!doctorId || actor.type !== 'doctor' || doctorId !== actor.id) {
    return jsonError(res, 403, 'Use a patient ID linked to your session, or your own doctor ID.')
  }

  let query = supabase.from('medication_orders').select('*').order('created_at', { ascending: false }).limit(50)
  if (patientId) query = query.eq('patient_id', patientId)
  if (doctorId) query = query.eq('doctor_id', doctorId)
  const { data, error } = await query
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase2-clinical-safety.sql in Supabase.' })
  return res.json({ medicationOrders: await hydrateOrders(supabase, data || []) })
}

async function getSimpleTable(supabase, req, res, table, key) {
  const patientId = clean(req.query?.patientId, 160)
  if (!patientId) return jsonError(res, 400, 'patientId is required.')
  const access = await authorizePatientAccess(supabase, req, patientId)
  if (!access.ok) return jsonError(res, access.status, access.error)
  const { data, error } = await supabase.from(table).select('*').eq('patient_id', patientId).order('created_at', { ascending: false }).limit(80)
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run phase migrations in Supabase.' })
  return res.json({ [key]: data || [] })
}

async function getOperations(supabase, req, res) {
  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A signed-in doctor session is required for PHC operations.')
  if (actor.type !== 'doctor') return jsonError(res, 403, 'Facility-wide PHC access is not enabled for this account.')
  const code = clean(req.query?.patientCode, 160)
  if (!code) return jsonError(res, 400, 'A patientCode linked to your clinical records is required.')

  const { data: phcPatient, error: patientError } = await supabase.from('phc_patients')
    .select('id,patient_code').eq('patient_code', code).maybeSingle()
  if (patientError) return jsonError(res, 500, patientError.message)
  if (!phcPatient) return jsonError(res, 404, 'PHC patient not found.')
  const access = await authorizePatientAccess(supabase, req, phcPatient.id, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)

  const tables = ['facility_queue_entries', 'facility_referrals', 'pharmacy_dispense_records', 'lab_workflow_orders']
  const queries = tables.map((table) => supabase.from(table).select('*').eq('patient_code', code)
    .eq('patient_id', phcPatient.id).order('created_at', { ascending: false }).limit(80))
  const [queue, referrals, pharmacy, labOrders] = await Promise.all(queries)
  const errors = [patientError, queue.error, referrals.error, pharmacy.error, labOrders.error].filter(Boolean).map((error) => error.message)
  if (errors.length) return jsonError(res, 500, errors.join(' | '), { migrationRequired: 'Run server/phase3-hospital-phc.sql in Supabase.' })
  return res.json({ phcPatient, queue: queue.data || [], referrals: referrals.data || [], pharmacy: pharmacy.data || [], labOrders: labOrders.data || [] })
}

async function getCompliance(supabase, req, res) {
  const patientId = clean(req.query?.patientId, 160)
  if (!patientId) return jsonError(res, 400, 'patientId is required.')
  const access = await authorizePatientAccess(supabase, req, patientId)
  if (!access.ok) return jsonError(res, access.status, access.error)
  const [permissions, fileLogs, dataRequests, consentHistory, securitySteps] = await Promise.all([
    supabase.from('gd_role_permissions').select('role_name,permission_key,permission_scope,allowed,description').order('created_at', { ascending: false }).limit(80),
    supabase.from('gd_file_access_events').select('*').eq('patient_id', patientId).order('created_at', { ascending: false }).limit(80),
    supabase.from('gd_patient_data_requests').select('*').eq('patient_id', patientId).order('created_at', { ascending: false }).limit(80),
    supabase.from('gd_consent_history').select('*').eq('patient_id', patientId).order('created_at', { ascending: false }).limit(80),
    supabase.from('gd_admin_security_steps').select('id,user_id,user_type,method_name,status,verified_at,created_at').eq('user_id', access.actor.id).order('created_at', { ascending: false }).limit(40),
  ])
  const errors = [permissions.error, fileLogs.error, dataRequests.error, consentHistory.error, securitySteps.error].filter(Boolean).map((error) => error.message)
  if (errors.length) return jsonError(res, 500, errors.join(' | '), { migrationRequired: 'Run server/phase4-population-health.sql in Supabase.' })
  return res.json({ permissions: permissions.data || [], fileLogs: fileLogs.data || [], dataRequests: dataRequests.data || [], consentHistory: consentHistory.data || [], securitySteps: securitySteps.data || [], patientId })
}

async function createMedicationOrder(supabase, body, req, res) {
  const patientId = clean(body.patientId, 160)
  const items = Array.isArray(body.items) ? body.items : []
  if (!patientId || !items.length) return jsonError(res, 400, 'patientId and at least one medicine item are required.')
  const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)
  const doctorId = access.actor.id
  if (body.status === 'issued') return jsonError(res, 409, 'This release only saves unsigned draft orders. The verified prescription-signing workflow is not implemented.')

  // A draft is not saved unless both the licensed interaction service and the
  // configured dose-screening adapter return complete, versioned results.
  const screening = await runClinicalMedicationScreening({ body, patientId, doctorId, supabase })
  if (!screening.ok) return jsonError(res, screening.status, screening.error, {
    code: screening.code,
    missingProviders: screening.missingProviders,
    missingContext: screening.missingContext,
  })

  const now = new Date().toISOString()
  const verificationCode = makeId('rxv').toUpperCase()
  const bodyMetadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? body.metadata : {}
  const order = {
    id: makeId('medorder'),
    patient_id: patientId,
    doctor_id: doctorId,
    consultation_id: clean(body.consultationId, 160) || null,
    diagnosis: clean(body.diagnosis, 800) || null,
    patient_age: clean(body.patientAge || body.screeningContext?.ageYears, 80) || null,
    pregnancy_status: clean(body.pregnancyStatus || body.screeningContext?.pregnancyStatus, 80) || null,
    allergies: listFrom(body.allergies),
    current_medications: listFrom(body.currentMedications),
    status: 'draft',
    verification_code: verificationCode,
    verification_url: '/verify-medication-order?code=' + encodeURIComponent(verificationCode),
    expires_at: body.expiresAt || null,
    issued_at: null,
    metadata: {
      ...bodyMetadata,
      clinicalMedicationSafety: {
        status: screening.result.status,
        checkedAt: screening.result.checkedAt,
        providers: screening.result.providers,
        alertCount: screening.result.alertCount,
        highSeverityCount: screening.result.highSeverityCount,
        allergyStatus: screening.result.allergyStatus,
        medicationReconciliationStatus: screening.result.medicationReconciliationStatus,
        prescribingAllowed: false,
      },
    },
    created_at: now,
    updated_at: now,
  }

  const mappedItems = items.map((item, sourceIndex) => ({
    sourceIndex,
    row: {
      id: makeId('meditem'),
      order_id: order.id,
      medicine_name: medicineName(item),
      dose: clean(item.dose, 120) || null,
      route: clean(item.route, 120) || null,
      frequency: clean(item.frequency, 120) || null,
      duration: clean(item.duration, 120) || null,
      quantity: clean(item.quantity, 120) || null,
      instructions: clean(item.instructions, 1000) || null,
      allow_substitution: Boolean(item.allowSubstitution),
      refill_count: Number(item.refillCount || 0),
      drugbank_product_concept_id: clean(item.drugBankProductConceptId || item.productConceptId, 40) || null,
      drugbank_id: clean(item.drugBankId, 40) || null,
      created_at: now,
    },
  })).filter((item) => item.row.medicine_name)
  if (!mappedItems.length) return jsonError(res, 400, 'At least one medicine name is required.')
  const cleanItems = mappedItems.map((item) => item.row)
  const itemIdBySourceIndex = new Map(mappedItems.map((item) => [item.sourceIndex, item.row.id]))

  const basicChecks = buildChecks(items, order.allergies, order.current_medications, order.pregnancy_status, order.patient_age)
    .filter((check) => !String(check.message || '').toLowerCase().includes('no basic warning detected'))
  const providerChecks = screening.result.alerts.map((alert) => ({
    checkType: alert.source === 'DrugBank DDI' ? 'drug_interaction' : 'dose_range',
    severity: alert.severity,
    message: [alert.title, alert.message, alert.management].filter(Boolean).join(' — ').slice(0, 1800),
  }))
  const checkDrafts = [...basicChecks, ...providerChecks]
  if (!checkDrafts.length) {
    checkDrafts.push({
      checkType: 'clinical_screening',
      severity: 'info',
      message: 'DrugBank interaction and dose-screening providers completed this check and returned no alerts. Clinician review remains required.',
    })
  }
  const checks = checkDrafts.map((check) => ({
    id: makeId('medcheck'),
    order_id: order.id,
    check_type: check.checkType,
    severity: check.severity,
    message: check.message,
    item_id: typeof check.itemIndex === 'number' ? itemIdBySourceIndex.get(check.itemIndex) || null : null,
    created_at: now,
  }))

  const passportEvent = {
    id: makeId('hpe'),
    patient_id: patientId,
    event_type: 'medication_order',
    title: 'Medication order created',
    summary: order.diagnosis || 'Structured medication order added',
    source_table: 'medication_orders',
    source_id: order.id,
    event_at: now,
    metadata: {
      status: 'draft',
      safetyCheckCount: checks.length,
      clinicalScreeningStatus: screening.result.status,
      clinicalScreeningAlertCount: screening.result.alertCount,
    },
    created_at: now,
  }
  const screeningAudit = { ...screening.audit, order_id: order.id }
  const { data: bundle, error } = await supabase.rpc('gd_create_medication_order_bundle_with_screening', {
    p_order: order,
    p_items: cleanItems,
    p_checks: checks,
    p_passport_event: passportEvent,
    p_screening_audit: screeningAudit,
  })
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase6-campaign-medication-safety.sql in Supabase.' })

  const savedOrder = bundle?.medicationOrder || order
  const savedItems = bundle?.items || cleanItems
  const savedChecks = bundle?.safetyChecks || checks
  await tryAudit(supabase, {
    actorId: doctorId,
    actorType: 'doctor',
    action: 'medication_order_created_after_clinical_screening',
    resourceType: 'medication_orders',
    resourceId: order.id,
    riskLevel: screening.result.highSeverityCount ? 'critical' : 'high',
    metadata: {
      patientId,
      warningCount: savedChecks.length,
      providers: screening.result.providers,
      screeningAuditId: screeningAudit.id,
    },
  })
  return res.status(201).json({
    medicationOrder: { ...savedOrder, items: savedItems, safetyChecks: savedChecks },
    clinicalMedicationSafety: screening.result,
    message: 'Unsigned medication draft and clinical screening audit saved atomically. Prescription signing remains disabled.',
  })
}

async function createLabResult(supabase, body, req, res) {
  const patientId = clean(body.patientId, 160)
  const testName = clean(body.testName, 240)
  if (!patientId || !testName) return jsonError(res, 400, 'patientId and testName are required.')
  const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)
  const now = new Date().toISOString()
  const row = { id: makeId('labres'), patient_id: patientId, doctor_id: access.actor.id, lab_order_id: clean(body.labOrderId, 160) || null, test_name: testName, result_text: clean(body.resultText, 8000) || null, result_value: clean(body.resultValue, 240) || null, unit: clean(body.unit, 120) || null, reference_range: clean(body.referenceRange, 240) || null, abnormal_flag: body.abnormalFlag === true, critical_flag: body.criticalFlag === true, doctor_acknowledged: false, acknowledged_at: null, status: body.criticalFlag === true ? 'critical_pending_acknowledgement' : 'uploaded', uploaded_by_type: 'doctor', uploaded_by_id: access.actor.id, metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {}, created_at: now, updated_at: now }
  const event = {
    id: makeId('hpe'),
    patient_id: patientId,
    event_type: row.critical_flag ? 'critical_lab_result' : row.abnormal_flag ? 'abnormal_lab_result' : 'lab_result',
    title: row.critical_flag ? `CRITICAL lab result: ${row.test_name}` : row.abnormal_flag ? `Abnormal lab result: ${row.test_name}` : row.test_name,
    summary: row.result_text || 'Lab result uploaded',
    source_table: 'lab_results',
    source_id: row.id,
    event_at: now,
    metadata: { criticalFlag: row.critical_flag, abnormalFlag: row.abnormal_flag },
    created_at: now,
  }
  const populationTask = row.critical_flag ? {
    id: makeId('poptask'),
    program_id: null,
    patient_id: patientId,
    patient_code: null,
    assigned_to: access.actor.id,
    assigned_facility: null,
    task_type: 'critical_lab_follow_up',
    title: `Review critical lab result: ${row.test_name}`,
    details: 'A critical result has been recorded. Review the result, contact/escalate as clinically appropriate, and document the follow-up plan. Acknowledgement alone does not resolve the finding.',
    priority: 'urgent',
    due_at: now,
    status: 'open',
    completed_at: null,
    created_by_type: 'doctor',
    created_by_id: access.actor.id,
    metadata: { source: 'lab_results', labResultId: row.id, criticalFlag: true },
    created_at: now,
    updated_at: now,
  } : null
  const { data: bundle, error } = await supabase.rpc('gd_create_lab_result_bundle', {
    p_lab_result: row,
    p_passport_event: event,
    p_population_task: populationTask,
  })
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })
  const savedLabResult = bundle?.labResult || row
  await tryAudit(supabase, {
    actorId: access.actor.id,
    actorType: 'doctor',
    action: row.critical_flag ? 'critical_lab_result_recorded' : 'lab_result_recorded',
    resourceType: 'lab_results',
    resourceId: row.id,
    riskLevel: row.critical_flag ? 'critical' : row.abnormal_flag ? 'high' : 'medium',
    metadata: { patientId, testName: row.test_name, criticalFlag: row.critical_flag, abnormalFlag: row.abnormal_flag, followUpTaskId: bundle?.followUpTask?.id || null },
  })
  return res.status(201).json({
    labResult: savedLabResult,
    followUpTask: bundle?.followUpTask || null,
    message: row.critical_flag ? 'Critical lab result saved. An urgent Phase 4 follow-up task is assigned and clinician acknowledgement is required.' : 'Lab result saved.',
  })
}

async function createSummary(supabase, body, req, res) {
  const patientId = clean(body.patientId, 160)
  if (!patientId) return jsonError(res, 400, 'patientId is required.')
  const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)
  const doctorId = access.actor.id
  const now = new Date().toISOString()
  const status = clean(body.status, 40) || 'draft'
  const row = { id: makeId('summary'), consultation_id: clean(body.consultationId, 160) || null, patient_id: patientId, doctor_id: doctorId, reason_for_visit: clean(body.reasonForVisit, 2000) || null, clinical_findings: clean(body.clinicalFindings, 4000) || null, diagnosis: clean(body.diagnosis, 1000) || null, treatment_given: clean(body.treatmentGiven, 4000) || null, medication_summary: clean(body.medicationSummary, 4000) || null, lab_summary: clean(body.labSummary, 4000) || null, follow_up_plan: clean(body.followUpPlan, 4000) || null, red_flags: clean(body.redFlags, 4000) || null, patient_friendly_summary: clean(body.patientFriendlySummary, 8000) || buildPatientSummary(body), status, finalized_at: status === 'final' ? now : null, metadata: body.metadata || {}, created_at: now, updated_at: now }
  const passportEventRow = {
    id: makeId('hpe'),
    patient_id: patientId,
    event_type: status === 'final' ? 'final_consultation_summary' : 'consultation_summary',
    title: row.diagnosis ? `Consultation summary: ${row.diagnosis}` : 'Consultation summary',
    summary: row.patient_friendly_summary,
    source_table: 'consultation_summaries',
    source_id: row.id,
    event_at: now,
    metadata: { status, consultationId: row.consultation_id },
    created_at: now,
  }
  const { data: bundle, error } = await supabase.rpc('gd_create_consultation_summary_bundle', {
    p_summary: row,
    p_passport_event: passportEventRow,
  })
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase1-to-phase5-hardening.sql in Supabase.' })
  return res.status(201).json({ summary: bundle?.summary || row, message: 'Consultation summary and Health Passport event saved atomically.' })
}

async function createPhcPatient(supabase, body, req, res) {
  const admin = await getPlatformAdminFromRequest(supabase, req)
  if (!admin) return jsonError(res, 403, 'PHC patient registration requires an authorised facility-staff identity; this release only permits platform-admin setup.')
  const fullName = clean(body.fullName || body.name, 180)
  const pin = clean(body.pin, 40)
  if (!fullName || pin.length < 4) return jsonError(res, 400, 'fullName and PIN are required.')
  const now = new Date().toISOString()
  const row = { id: makeId('phcpatient'), patient_code: patientCode(), facility_id: clean(body.facilityId, 160) || null, full_name: fullName, phone: clean(body.phone, 80) || null, gender: clean(body.gender, 80) || null, pin_hash: pinHash(pin), consent_given: false, notes: clean(body.notes, 2000) || null, created_by_type: 'admin', created_by_id: admin.id, created_at: now, updated_at: now }
  const { data, error } = await supabase.from('phc_patients').insert(row).select('*').maybeSingle()
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase3-hospital-phc.sql in Supabase.' })
  await tryAudit(supabase, { actorId: admin.id, actorType: 'admin', action: 'phc_patient_created', resourceType: 'phc_patients', resourceId: row.id, riskLevel: 'medium', metadata: { patientCode: row.patient_code } })
  return res.status(201).json({ phcPatient: data || row, patientCode: row.patient_code, message: 'PHC patient created.' })
}

async function createOperationRow(supabase, body, res, table, row, responseKey, eventType, title) {
  const { data, error } = await supabase.from(table).insert(row).select('*').maybeSingle()
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase3-hospital-phc.sql in Supabase.' })
  await passportEvent(supabase, row.patient_id, row.patient_code, eventType, title, row.reason || row.status || row.quantity || row.test_name || '', table, row.id)
  return res.status(201).json({ [responseKey]: data || row, message: `${title} saved.` })
}

async function createPhase3Operation(supabase, body, req, res) {
  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid signed-in doctor session is required for clinical facility operations.')
  if (actor.type !== 'doctor') return jsonError(res, 403, 'This operation requires an authorised doctor or facility-staff role.')
  if (body.module === 'pharmacy') return jsonError(res, 403, 'Dispensing requires a verified facility-pharmacist role; this release does not issue dispense records from doctor sessions.')

  let patientId = clean(body.patientId, 160)
  let linkedPatientCode = clean(body.patientCode, 160)
  if (!patientId && linkedPatientCode) {
    const { data: phcPatient, error } = await supabase.from('phc_patients').select('id,patient_code').eq('patient_code', linkedPatientCode).maybeSingle()
    if (error) return jsonError(res, 500, error.message)
    patientId = phcPatient?.id || ''
    linkedPatientCode = phcPatient?.patient_code || linkedPatientCode
  }
  if (!patientId) return jsonError(res, 400, 'A valid patient ID or registered PHC patient code is required.')
  const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)
  body.patientId = access.patientId
  body.patientCode = linkedPatientCode
  body.doctorId = actor.id
  const now = new Date().toISOString()
  if (body.module === 'queue') return createOperationRow(supabase, body, res, 'facility_queue_entries', { id: makeId('queue'), facility_id: clean(body.facilityId, 160), patient_id: clean(body.patientId, 160) || null, patient_code: clean(body.patientCode, 160) || null, queue_type: clean(body.queueType, 80) || 'triage', priority: clean(body.priority, 80) || 'normal', reason: clean(body.reason, 2000) || null, vitals: body.vitals || {}, status: 'waiting', checked_in_at: now, metadata: body.metadata || {}, created_at: now, updated_at: now }, 'queueEntry', 'facility_queue', 'Queue entry')
  if (body.module === 'referral') {
    const fromFacilityId = clean(body.fromFacilityId || body.facilityId, 160)
    const toFacilityId = clean(body.toFacilityId, 160)
    const targetFacilityId = toFacilityId || fromFacilityId
    const reason = clean(body.reason, 4000)
    if (!targetFacilityId || !reason) return jsonError(res, 400, 'A source/target facility and referral reason are required.')
    return createOperationRow(supabase, body, res, 'facility_referrals', {
      id: makeId('referral'),
      code: makeId('referral-code').toUpperCase(),
      facility_id: targetFacilityId,
      facility_type: clean(body.facilityType || body.specialty, 160) || 'referral',
      patient_id: clean(body.patientId, 160) || null,
      patient_code: clean(body.patientCode, 160) || null,
      from_facility_id: fromFacilityId || null,
      to_facility_id: toFacilityId || null,
      specialty: clean(body.specialty, 180) || null,
      reason,
      urgency: clean(body.urgency, 80) || 'routine',
      status: 'pending',
      referred_by_type: 'facility',
      created_at: now,
      updated_at: now,
    }, res, 'referral', 'facility_referral', 'Referral')
  }
  if (body.module === 'pharmacy') return createOperationRow(supabase, body, res, 'pharmacy_dispense_records', { id: makeId('dispense'), facility_id: clean(body.facilityId, 160) || null, patient_id: clean(body.patientId, 160) || null, patient_code: clean(body.patientCode, 160) || null, medication_order_id: clean(body.medicationOrderId, 160) || null, medicine_name: clean(body.medicineName, 180), quantity: clean(body.quantity, 120) || null, status: 'dispensed', dispensed_at: now, created_at: now, updated_at: now }, 'dispenseRecord', 'pharmacy_dispense', 'Pharmacy dispense')
  if (body.module === 'lab_workflow') return createOperationRow(supabase, body, res, 'lab_workflow_orders', { id: makeId('labflow'), facility_id: clean(body.facilityId, 160) || null, patient_id: clean(body.patientId, 160) || null, patient_code: clean(body.patientCode, 160) || null, doctor_id: clean(body.doctorId, 160) || null, test_name: clean(body.testName, 240), specimen_type: clean(body.specimenType, 160) || null, status: clean(body.status, 80) || 'requested', priority: clean(body.priority, 80) || 'routine', created_at: now, updated_at: now }, 'labWorkflow', 'lab_workflow', 'Lab workflow')
  return jsonError(res, 400, 'Unknown module.')
}

async function createCompliance(supabase, body, req, res) {
  const admin = await getPlatformAdminFromRequest(supabase, req)
  if (!admin) return jsonError(res, 403, 'Only a verified platform administrator may change the permission catalogue.')
  const now = new Date().toISOString()
  if (body.module === 'role_permission') return insertRow(supabase, 'gd_role_permissions', { id: makeId('perm'), role_name: clean(body.roleName, 120), permission_key: clean(body.permissionKey, 180), permission_scope: clean(body.permissionScope, 120) || 'global', allowed: body.allowed !== false, description: clean(body.description, 1000) || null, created_at: now }, res, 'permission', 'Role permission saved.', 'Run server/phase4-population-health.sql in Supabase.')
  return jsonError(res, 403, 'Legacy compliance writes are disabled. Use the authenticated Health Consent, Population Health and server-side audit workflows.')
}

async function createAssistantOutput(supabase, body, req, res) {
  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid signed-in patient or doctor session is required.')
  return jsonError(res, 410, 'This legacy non-AI summary endpoint has been retired. Use the authenticated Health AI assistant and explicit save-to-record workflow.')
}

async function acknowledgeLabResult(supabase, req, res) {
  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid signed-in doctor session is required.')
  if (actor.type !== 'doctor') return jsonError(res, 403, 'Only an authorised doctor can acknowledge a clinical lab result.')
  const body = req.body || {}
  const patientId = clean(body.patientId, 160)
  const labResultId = clean(body.labResultId, 160)
  const acknowledgementNote = clean(body.acknowledgementNote, 1600)
  if (!patientId || !labResultId) return jsonError(res, 400, 'patientId and labResultId are required.')

  const access = await authorizePatientAccess(supabase, req, patientId, { doctorOnly: true })
  if (!access.ok) return jsonError(res, access.status, access.error)

  const { data: existing, error: lookupError } = await supabase.from('lab_results')
    .select('id,patient_id,test_name,critical_flag,abnormal_flag,doctor_acknowledged,metadata')
    .eq('id', labResultId).eq('patient_id', patientId).maybeSingle()
  if (lookupError) return jsonError(res, 500, lookupError.message, { migrationRequired: 'Run server/phase2-clinical-safety.sql in Supabase.' })
  if (!existing) return jsonError(res, 404, 'Lab result not found for this patient.')
  if (existing.doctor_acknowledged) return res.json({ labResult: existing, message: 'This result has already been acknowledged.' })
  if (existing.critical_flag && acknowledgementNote.length < 10) {
    return jsonError(res, 400, 'A meaningful acknowledgement note of at least 10 characters is required for a critical result.')
  }

  const now = new Date().toISOString()
  const passportEvent = {
    id: makeId('hpe'),
    patient_id: patientId,
    event_type: existing.critical_flag ? 'critical_lab_acknowledged' : 'lab_result_acknowledged',
    title: existing.critical_flag ? 'Critical lab result acknowledged' : 'Lab result acknowledged',
    summary: `Dr. review recorded for ${existing.test_name}. Acknowledgement does not itself resolve the clinical finding.`,
    source_table: 'lab_results',
    source_id: labResultId,
    event_at: now,
    metadata: { acknowledgementNote, reviewerId: actor.id },
    created_at: now,
  }
  const { data: bundle, error } = await supabase.rpc('gd_acknowledge_lab_result_bundle', {
    p_lab_result_id: labResultId,
    p_patient_id: patientId,
    p_doctor_id: actor.id,
    p_acknowledgement_note: acknowledgementNote,
    p_passport_event: passportEvent,
  })
  if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })
  const updated = bundle?.labResult || existing

  await tryAudit(supabase, {
    actorId: actor.id,
    actorType: 'doctor',
    action: existing.critical_flag ? 'critical_lab_result_acknowledged' : 'lab_result_acknowledged',
    resourceType: 'lab_results',
    resourceId: labResultId,
    riskLevel: existing.critical_flag ? 'critical' : 'high',
    metadata: { patientId, acknowledgementNote, followUpTaskAdvanced: Boolean(bundle?.followUpTaskAdvanced) },
  })
  return res.json({ labResult: updated, followUpTaskAdvanced: Boolean(bundle?.followUpTaskAdvanced), message: 'Clinician acknowledgement recorded. The linked urgent follow-up task remains open and is now in progress. Record treatment, escalation or repeat testing separately before completing that task.' })
}

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')
  if (req.method === 'GET') {
    const module = clean(req.query?.module, 80)
    if (module === 'lab_results') return getSimpleTable(supabase, req, res, 'lab_results', 'labResults')
    if (module === 'summaries') return getSimpleTable(supabase, req, res, 'consultation_summaries', 'summaries')
    if (module === 'operations') return getOperations(supabase, req, res)
    if (module === 'compliance') return getCompliance(supabase, req, res)
    return getMedicationOrders(supabase, req, res)
  }
  if (req.method === 'PATCH') return acknowledgeLabResult(supabase, req, res)
  if (req.method === 'POST') {
    const body = req.body || {}
    if (body.module === 'lab_result') return createLabResult(supabase, body, req, res)
    if (body.module === 'consultation_summary') return createSummary(supabase, body, req, res)
    if (body.module === 'phc_patient') return createPhcPatient(supabase, body, req, res)
    if (['queue', 'referral', 'pharmacy', 'lab_workflow'].includes(body.module)) return createPhase3Operation(supabase, body, req, res)
    if (['role_permission', 'file_access_log', 'patient_data_request', 'consent_history', 'security_step'].includes(body.module)) return createCompliance(supabase, body, req, res)
    if (['safe_navigator', 'local_language_intake', 'symptom_summary', 'doctor_summary', 'support_summary', 'safety_guardrail'].includes(body.module)) return createAssistantOutput(supabase, body, req, res)
    return createMedicationOrder(supabase, body, req, res)
  }
  res.setHeader('Allow', 'GET, POST, PATCH')
  return jsonError(res, 405, 'Method not allowed.')
}
