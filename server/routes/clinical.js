// Clinical notes, prescriptions, patient files, emergency calls and the patient health record route.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import { actorSessionFromRequest } from '../auth/actor-session-proof.js'
import { doctorHasPatientRelationship } from '../handlers/_healthCore.js'

export function registerClinicalRecordRoutes(app, deps = {}) {
  const { authorizePatientRecordActor, findConsultationRoom, findPatientByIdentifier, generateId, getPublicAppUrl, insertAdaptive, sanitizePatientForResponse, sendUserNotificationEmail, supabase } = deps

  app.get('/api/patients/:patientId/clinical-notes', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorType !== 'doctor') return res.status(401).json({ error: 'A valid signed doctor session is required.' })
    const patient = await findPatientByIdentifier(req.params.patientId)
    if (!patient) return res.status(404).json({ error: 'Patient not found' })
    if (!await doctorHasPatientRelationship(supabase, actor.actorId, patient.id)) return res.status(403).json({ error: 'This patient is not linked to your clinical records.' })
    let query = supabase.from('patient_clinical_notes').select('*').eq('patient_id', patient.id).eq('doctor_id', actor.actorId)
    const { data, error } = await query.order('created_at', { ascending: false }).limit(100)
    if (error) return res.status(500).json({ error: error.message })
    res.json({ notes: data || [] })
  })

  app.post('/api/patients/:patientId/clinical-notes', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorType !== 'doctor') return res.status(401).json({ error: 'A valid signed doctor session is required.' })
    const patient = await findPatientByIdentifier(req.params.patientId)
    if (!patient) return res.status(404).json({ error: 'Patient not found' })
    const { doctorId, consultationId, diagnosis, plan, followUp, visibility } = req.body || {}
    if (!doctorId || String(doctorId) !== actor.actorId || !diagnosis || !plan) {
      return res.status(400).json({ error: 'doctorId, diagnosis, and plan are required' })
    }
    if (consultationId) {
      const { room, error } = await findConsultationRoom(String(consultationId))
      if (error) return res.status(503).json({ error: 'Consultation access could not be verified.' })
      if (!room || String(room.patient_id || '') !== String(patient.id) || String(room.doctor_id || '') !== actor.actorId) {
        return res.status(403).json({ error: 'This consultation does not match the patient and doctor.' })
      }
    } else if (!await doctorHasPatientRelationship(supabase, actor.actorId, patient.id)) {
      return res.status(403).json({ error: 'This patient is not linked to your clinical records.' })
    }
    const note = {
      id: generateId('note'),
      patient_id: patient.id,
      doctor_id: doctorId,
      consultation_id: consultationId || null,
      diagnosis: String(diagnosis).trim(),
      plan: String(plan).trim(),
      follow_up: followUp ? String(followUp).trim() : null,
      visibility: visibility || 'care_team',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    const insert = await insertAdaptive('patient_clinical_notes', note)
    if (insert.error) return res.status(500).json({ error: insert.error.message })
    res.status(201).json({ note, message: 'Clinical note saved' })
  })



  app.get('/api/prescriptions', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor) return res.status(401).json({ error: 'A valid signed session is required.' })
    const { patientId, doctorId, facilityId, consultationId } = req.query
    let query = supabase.from('prescriptions').select('*').order('issued_at', { ascending: false })
    if (actor.actorType === 'patient') {
      if (!patientId || String(patientId) !== actor.actorId) return res.status(403).json({ error: 'Patients can only read their own prescriptions.' })
      query = query.eq('patient_id', actor.actorId)
    } else if (actor.actorType === 'doctor') {
      if (doctorId && String(doctorId) !== actor.actorId) return res.status(403).json({ error: 'Doctors can only read their own prescriptions.' })
      query = query.eq('doctor_id', actor.actorId)
      if (patientId && !await doctorHasPatientRelationship(supabase, actor.actorId, patientId)) return res.status(403).json({ error: 'This patient is not linked to your clinical records.' })
      if (patientId) query = query.eq('patient_id', patientId)
    } else if (actor.actorType === 'facility') {
      if (!facilityId || String(facilityId) !== actor.actorId) return res.status(403).json({ error: 'Facilities can only read their own prescriptions.' })
      query = query.eq('facility_id', actor.actorId)
      if (patientId) {
        const scopedPatient = await supabase.from('patients').select('id').eq('id', patientId).eq('facility_id', actor.actorId).maybeSingle()
        if (scopedPatient.error) return res.status(503).json({ error: 'Facility patient access could not be verified.' })
        if (!scopedPatient.data) return res.status(404).json({ error: 'Patient not found for this facility.' })
        query = query.eq('patient_id', patientId)
      }
    } else return res.status(403).json({ error: 'This account cannot read prescriptions.' })
    if (consultationId) query = query.eq('consultation_id', consultationId)
    const { data, error } = await query.limit(100)
    if (error) return res.status(500).json({ error: error.message })
    res.json({ prescriptions: data || [] })
  })

  app.post('/api/prescriptions', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorType !== 'doctor') return res.status(401).json({ error: 'A valid signed doctor session is required.' })
    const {
      consultationId,
      patientId,
      patientName,
      doctorId,
      doctorName,
      doctorLicenseNumber,
      doctorSignatureDataUrl,
      facilityId,
      medications,
      notes,
    } = req.body || {}

    if (!consultationId || !patientId || !doctorId || String(doctorId) !== actor.actorId || !medications) {
      return res.status(400).json({ error: 'consultationId, patientId, doctorId, and medications are required' })
    }

    const { room, error: consultationError } = await findConsultationRoom(String(consultationId))
    if (consultationError) return res.status(503).json({ error: 'Consultation access could not be verified.' })
    if (!room || String(room.patient_id || '') !== String(patientId) || String(room.doctor_id || '') !== actor.actorId) {
      return res.status(403).json({ error: 'This consultation does not match the patient and doctor.' })
    }
    if (facilityId && String(room.facility_id || '') !== String(facilityId)) return res.status(403).json({ error: 'This consultation belongs to a different facility.' })

    const [{ data: doctorRow }, patientRecord] = await Promise.all([
      supabase
        .from('doctors')
        .select('name, license_number, signature_data_url')
        .eq('id', doctorId)
        .maybeSingle(),
      findPatientByIdentifier(patientId),
    ])
    const signatureDataUrl = doctorRow?.signature_data_url || null
    const resolvedPatientId = patientRecord?.id || patientId
    const resolvedPatientName = patientRecord?.name || 'Patient'
    const resolvedDoctorName = doctorRow?.name || 'Doctor'
    const resolvedDoctorLicenseNumber = doctorRow?.license_number || null

    const row = {
      id: generateId('rx'),
      consultation_id: consultationId,
      patient_id: resolvedPatientId,
      patient_name: resolvedPatientName,
      doctor_id: doctorId,
      doctor_name: resolvedDoctorName,
      doctor_license_number: resolvedDoctorLicenseNumber,
      doctor_signature_data_url: signatureDataUrl,
      facility_id: room.facility_id || null,
      company_name: 'GlobalDoc',
      logo_text: 'GD',
      medications,
      prescription_text: medications,
      notes: notes || null,
      status: 'sent',
      issued_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    }

    const insert = await insertAdaptive('prescriptions', row)
    if (insert.error) return res.status(500).json({ error: insert.error.message })

    await insertAdaptive('notifications', {
      id: generateId('notif'),
      user_id: resolvedPatientId,
      user_type: 'patient',
      notification_type: 'prescription',
      type: 'prescription',
      title: 'New prescription available',
      message: `Dr. ${resolvedDoctorName || 'your doctor'} sent a prescription you can download.`,
      related_resource_type: 'prescription',
      related_resource_id: row.id,
      is_read: false,
      created_at: new Date().toISOString(),
    })

    const emailDelivery = await sendUserNotificationEmail({
      userId: resolvedPatientId,
      userType: 'patient',
      email: patientRecord?.email,
      name: resolvedPatientName,
      subject: 'New GlobalDoc prescription',
      message: `Dr. ${resolvedDoctorName || 'your doctor'} sent a prescription. It is saved in your prescription portal for review and download.`,
      actionUrl: `${getPublicAppUrl()}/patient`,
      purpose: 'prescription',
      resourceType: 'prescription',
      resourceId: row.id,
    })

    res.status(201).json({ prescription: row, emailDelivery, message: 'Prescription sent' })
  })

  // ---------- PATIENT FILES ----------
  app.post('/api/patients/files/upload', async (req, res) => {
    const { patientId, name, mimeType, size, contentBase64 } = req.body || {}
    const access = await authorizePatientRecordActor(req, patientId)
    if (!access.ok) return res.status(access.status).json({ error: access.error })
    if (access.actorType !== 'patient') return res.status(403).json({ error: 'Only the patient can upload files to their record.' })
    const byteSize = Number(size)
    const encodedContent = String(contentBase64 || '')
    if (!patientId || !String(name || '').trim() || !String(mimeType || '').trim() || !Number.isFinite(byteSize) || byteSize < 1 || byteSize > 10 * 1024 * 1024 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encodedContent)) {
      return res.status(400).json({ error: 'File name, type, content and a size from 1 byte to 10 MB are required.' })
    }
    const decodedSize = Buffer.from(encodedContent, 'base64').length
    if (decodedSize !== byteSize || decodedSize > 10 * 1024 * 1024) return res.status(400).json({ error: 'Encoded file content does not match the declared file size.' })
    const id = generateId('file')
    const { error } = await supabase.from('patient_files').insert({
      id, patient_id: patientId, name: String(name).slice(0, 255), mime_type: String(mimeType).slice(0, 160), size: byteSize, content_base64: encodedContent, created_at: new Date().toISOString()
    })
    if (error) return res.status(503).json({ error: 'Patient file could not be stored.' })
    res.status(201).json({ file: { id, name, mimeType, size }, message: 'File uploaded' })
  })

  app.get('/api/patients/files', async (req, res) => {
    const { patientId } = req.query
    if (!patientId) return res.status(400).json({ error: 'patientId required' })
    const access = await authorizePatientRecordActor(req, patientId)
    if (!access.ok) return res.status(access.status).json({ error: access.error })
    const { data, error } = await supabase.from('patient_files').select('id,patient_id,name,file_name,file_type,mime_type,size,file_size,created_at').eq('patient_id', patientId)
    if (error) return res.status(503).json({ error: 'Patient files could not be loaded.' })
    res.json({ files: (data || []).map((file) => ({
      id: file.id,
      patient_id: file.patient_id,
      name: file.name || file.file_name || 'Patient file',
      mimeType: file.mime_type || file.file_type || '',
      size: Number(file.size ?? file.file_size ?? 0),
      createdAt: file.created_at || file.uploaded_at || null,
    })) })
  })

  app.get('/api/patients/files/:fileId/download', async (req, res) => {
    const { patientId } = req.query
    const { fileId } = req.params
    if (!patientId) return res.status(400).json({ error: 'patientId required' })
    const access = await authorizePatientRecordActor(req, patientId)
    if (!access.ok) return res.status(access.status).json({ error: access.error })
    const { data: file, error } = await supabase.from('patient_files').select('*').eq('id', fileId).eq('patient_id', patientId).maybeSingle()
    if (error) return res.status(503).json({ error: 'Patient file could not be loaded.' })
    if (!file) return res.status(404).json({ error: 'File not found' })
    res.json({ id: file.id, name: file.name, mimeType: file.mime_type, contentBase64: file.content_base64 })
  })

  // ---------- EMERGENCY ----------
  app.post('/api/emergency/call', async (req, res) => {
    const { patientId, patientName, reason } = req.body
    if (!patientId || !patientName || !reason) return res.status(400).json({ error: 'Missing fields' })
    const id = generateId('emerg')
    await supabase.from('emergency_requests').insert({ id, patient_id: patientId, patient_name: patientName, reason, status: 'pending', created_at: new Date().toISOString() })
    res.status(201).json({ message: 'Emergency request created' })
  })

  // ---------- COMMUNITY CHAT ----------

  app.get('/api/patients/:patientId/record', async (req, res) => {
    const access = await authorizePatientRecordActor(req, req.params.patientId)
    if (!access.ok) return res.status(access.status).json({ error: access.error })
    const patient = await findPatientByIdentifier(req.params.patientId)
    if (!patient) return res.status(404).json({ error: 'Patient not found' })
    const patientId = patient.id

    const [tokens, files, appointments, consultations, labOrders, labPayments, facilityReferrals, specialtyReferrals, vitals, vitalRequests, reviews, prescriptions, clinicalNotes] = await Promise.all([
      supabase.from('patient_tokens').select('balance').eq('patient_id', patientId).maybeSingle(),
      supabase.from('patient_files').select('*').eq('patient_id', patientId),
      supabase.from('appointments').select('*').eq('patient_id', patientId),
      supabase.from('consultations_ng').select('*').eq('patient_id', patientId),
      supabase.from('lab_orders').select('*').eq('patient_id', patientId),
      supabase.from('lab_payments').select('*').in('order_id', (await supabase.from('lab_orders').select('id').eq('patient_id', patientId)).data?.map(o => o.id) || []),
      supabase.from('facility_referrals').select('*').eq('patient_id', patientId),
      supabase.from('specialty_referrals').select('*').eq('patient_id', patientId).order('created_at', { ascending: false }),
      supabase.from('vital_parameters').select('*').eq('patient_id', patientId).order('measured_at', { ascending: false }),
      supabase.from('vital_parameter_requests').select('*').eq('patient_id', patientId).order('requested_at', { ascending: false }),
      supabase.from('reviews').select('*').eq('patient_id', patientId).order('created_at', { ascending: false }),
      supabase.from('prescriptions').select('*').eq('patient_id', patientId).order('issued_at', { ascending: false }),
      supabase.from('patient_clinical_notes').select('*').eq('patient_id', patientId).order('created_at', { ascending: false })
    ])

    res.json({
      patient: sanitizePatientForResponse(patient),
      tokens: { balance: tokens.data?.balance || 0, transactions: [] },
      files: files.data || [],
      referrals: { specialty: specialtyReferrals.data || [], facility: facilityReferrals.data || [] },
      appointments: appointments.data || [],
      consultations_ng: consultations.data || [],
      labs: { orders: labOrders.data || [], payments: labPayments.data || [] },
      vitals: vitals.data || [],
      vital_requests: vitalRequests.data || [],
      reviews: reviews.data || [],
      prescriptions: prescriptions.data || [],
      clinical_notes: clinicalNotes.data || []
    })
  })


}
