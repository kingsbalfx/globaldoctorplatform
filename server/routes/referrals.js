// Specialty, patient, facility and administrative referral routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import crypto from 'crypto'

export function registerReferralRoutes(app, deps = {}) {
  const { buildPatientRecordSnapshot, calculateFacilitySpecialtySplit, chargePatientTokensForNgn, creditFacilityWallet, findPatientByIdentifier, generateId, getDoctorProfile, getFacilityById, getOrCreateFacilityWallet, getPlatformBalances, getPublicAppUrl, hasFacilitySessionProof, insertAdaptive, isDoctorRecentlyOnline, isMissingColumnError, isPatientRecentlyOnline, recordConsultationFinancials, sanitizeDoctorForResponse, sanitizePatientForResponse, sendUserNotificationEmail, specialtyMatches, supabase, updateAdaptive, updatePlatformBalance, withTimeout } = deps

  app.get('/api/referrals/pending/:userId/:consultationId', async (req, res) => {
    const { userId, consultationId } = req.params
    let query = supabase
      .from('specialty_referrals')
      .select('*')
      .in('status', ['pending', 'pending_doctor_approval', 'pending_patient_approval'])
      .order('created_at', { ascending: false })
      .limit(50)
    if (consultationId && consultationId !== 'none') query = query.eq('source_consultation_id', consultationId)
    if (userId) query = query.or(`patient_id.eq.${userId},from_doctor_id.eq.${userId},target_doctor_id.eq.${userId}`)
    const { data, error } = await query
    if (error) return res.status(500).json({ error: error.message })
    res.json({ referral: data?.[0] || null, referrals: data || [], userId, consultationId })
  })

  app.post('/api/referrals/request', async (req, res) => {
    const patientId = req.body?.patientId || req.body?.userId
    const toSpecialty = req.body?.toSpecialty || req.body?.specialty || req.body?.targetSpecialty
    const reason = req.body?.reason || req.body?.message || 'Patient requested specialty referral'
    if (!patientId || !toSpecialty) return res.status(400).json({ error: 'patientId and specialty are required' })
    const snapshot = await buildPatientRecordSnapshot(patientId)
    if (!snapshot?.patient) return res.status(404).json({ error: 'Patient not found' })
    const referral = {
      id: generateId('sref'),
      patient_id: patientId,
      from_doctor_id: req.body?.doctorId || null,
      from_specialty: req.body?.fromSpecialty || null,
      to_specialty: toSpecialty,
      target_doctor_id: req.body?.targetDoctorId || null,
      source_consultation_id: req.body?.consultationId || null,
      reason,
      notes: req.body?.notes || null,
      patient_snapshot: snapshot.patient,
      record_snapshot: snapshot,
      status: 'pending_doctor_approval',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    const insert = await insertAdaptive('specialty_referrals', referral)
    if (insert.error) return res.status(500).json({ error: insert.error.message })
    res.status(201).json({ referral, message: 'Referral request submitted' })
  })

  app.post('/api/referrals/initiate', async (req, res) => {
    const patientId = req.body?.patientId
    const doctorId = req.body?.doctorId || req.body?.fromDoctorId
    const toSpecialty = req.body?.toSpecialty || req.body?.specialty || req.body?.targetSpecialty
    const reason = req.body?.reason || 'Doctor initiated specialty referral'
    if (!patientId || !doctorId || !toSpecialty) return res.status(400).json({ error: 'patientId, doctorId, and target specialty are required' })
    const doctor = await getDoctorProfile(doctorId)
    const snapshot = await buildPatientRecordSnapshot(patientId)
    if (!doctor) return res.status(404).json({ error: 'Doctor not found' })
    if (!snapshot?.patient) return res.status(404).json({ error: 'Patient not found' })
    const referral = {
      id: generateId('sref'),
      patient_id: patientId,
      from_doctor_id: doctorId,
      from_doctor_name: doctor.name,
      from_specialty: doctor.specialty,
      to_specialty: toSpecialty,
      target_doctor_id: req.body?.targetDoctorId || null,
      source_consultation_id: req.body?.consultationId || null,
      reason,
      notes: req.body?.notes || null,
      patient_snapshot: snapshot.patient,
      record_snapshot: snapshot,
      status: 'pending_patient_approval',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    const insert = await insertAdaptive('specialty_referrals', referral)
    if (insert.error) return res.status(500).json({ error: insert.error.message })
    res.status(201).json({ referral, message: 'Referral initiated' })
  })

  app.patch('/api/referrals/:referralId/respond', async (req, res) => {
    const status = req.body?.accepted === false ? 'rejected' : 'pending'
    const updates = {
      status,
      updated_at: new Date().toISOString(),
    }
    const update = await updateAdaptive(
      'specialty_referrals',
      updates,
      (query) => query.eq('id', req.params.referralId)
    )
    if (update.error) return res.status(500).json({ error: update.error.message })
    res.json({ referral: update.data || { id: req.params.referralId, ...updates }, message: 'Referral response recorded' })
  })

  // ---------- ADMIN: DOCTOR MANAGEMENT ----------


  // ---------- SPECIALTY REFERRALS ----------
  app.get('/api/referrals/specialty/doctors', async (req, res) => {
    const specialty = String(req.query.specialty || '').trim()
    const excludeDoctorId = String(req.query.excludeDoctorId || '').trim()
    if (!specialty) return res.status(400).json({ error: 'specialty is required' })

    const buildQuery = (withStatus = true) => {
      let query = supabase
      .from('doctors')
        .select('*')
      .eq('verified', true)
      .eq('license_verified', true)
      if (withStatus) query = query.or('account_status.is.null,account_status.eq.active')
      if (excludeDoctorId) query = query.neq('id', excludeDoctorId)
      return query.order('rating', { ascending: false }).limit(100)
    }

    let { data, error } = await buildQuery(true)
    if (error && isMissingColumnError(error)) {
      const fallback = await buildQuery(false)
      data = fallback.data || []
      error = fallback.error
    }
    if (error) return res.status(500).json({ error: error.message })
    const doctors = (data || []).filter((doctor) => specialtyMatches(doctor.specialty, specialty)).map((doctor) => {
      const online = isDoctorRecentlyOnline(doctor)
      return sanitizeDoctorForResponse({
        ...doctor,
        is_online: online,
        availability_status: online ? 'online' : 'offline',
      })
    })
    res.json({ doctors })
  })

  app.post('/api/referrals/specialty/create', async (req, res) => {
    const { doctorId, patientId, consultationId, fromSpecialty, toSpecialty, targetDoctorId, appointmentAt, reason, notes } = req.body || {}
    if (!doctorId || !patientId || !toSpecialty || !reason) {
      return res.status(400).json({ error: 'doctorId, patientId, target specialty, and reason are required' })
    }
    const [doctor, snapshot, targetDoctor] = await Promise.all([
      getDoctorProfile(doctorId),
      buildPatientRecordSnapshot(patientId),
      targetDoctorId ? getDoctorProfile(targetDoctorId) : Promise.resolve(null),
    ])
    if (!doctor) return res.status(404).json({ error: 'Referring doctor not found' })
    if (!snapshot?.patient) return res.status(404).json({ error: 'Patient not found' })
    if (targetDoctorId) {
      if (!targetDoctor) return res.status(404).json({ error: 'Selected specialist not found' })
      if (!specialtyMatches(targetDoctor.specialty, toSpecialty)) {
        return res.status(400).json({ error: 'Selected doctor does not match the target specialty' })
      }
    }
    const appointmentDate = appointmentAt ? new Date(appointmentAt) : null
    if (appointmentDate && Number.isNaN(appointmentDate.getTime())) return res.status(400).json({ error: 'Invalid appointment time' })

    const referral = {
      id: generateId('sref'),
      patient_id: snapshot.patient.id,
      from_doctor_id: String(doctorId),
      from_doctor_name: doctor.name || '',
      from_specialty: fromSpecialty || doctor.specialty || 'General Practitioner',
      to_specialty: String(toSpecialty).trim(),
      target_doctor_id: targetDoctorId ? String(targetDoctorId) : null,
      target_doctor_name: targetDoctor?.name || null,
      source_consultation_id: consultationId || null,
      consultation_id: consultationId || null,
      reason: String(reason).trim(),
      notes: String(notes || '').trim() || null,
      patient_snapshot: snapshot.patient,
      record_snapshot: snapshot,
      status: 'pending',
      created_at: new Date().toISOString(),
    }
    const insert = await insertAdaptive('specialty_referrals', referral)
    if (insert.error) return res.status(500).json({ error: insert.error.message })

    let targetDoctors = targetDoctorId ? [{ id: String(targetDoctorId) }] : []
    if (!targetDoctorId) {
      let doctorLookup = await supabase
        .from('doctors')
        .select('id,specialty')
        .eq('verified', true)
        .eq('license_verified', true)
        .or('account_status.is.null,account_status.eq.active')
        .limit(100)
      if (doctorLookup.error && isMissingColumnError(doctorLookup.error)) {
        doctorLookup = await supabase
          .from('doctors')
          .select('id,specialty')
          .eq('verified', true)
          .eq('license_verified', true)
          .limit(100)
      }
      targetDoctors = (doctorLookup.data || []).filter((doctor) => specialtyMatches(doctor.specialty, referral.to_specialty)).slice(0, 20)
    }

    Promise.all((targetDoctors || []).map((targetDoctor) => insertAdaptive('notifications', {
      id: generateId('notif'),
      user_id: targetDoctor.id,
      user_type: 'doctor',
      notification_type: 'specialty_referral',
      type: 'referral',
      title: 'Specialty referral available',
      message: `${doctor.name || 'A doctor'} referred ${snapshot.patient.name || snapshot.patient.id} to ${referral.to_specialty}.`,
      related_resource_type: 'specialty_referral',
      related_resource_id: referral.id,
      is_read: false,
      notification_channels: ['in_app', 'email'],
      created_at: new Date().toISOString(),
    }))).catch((error) => console.warn('Referral doctor notifications skipped:', error.message))

    insertAdaptive('notifications', {
      id: generateId('notif'),
      user_id: snapshot.patient.id,
      user_type: 'patient',
      notification_type: 'specialty_referral_created',
      type: 'referral',
      title: 'Specialty referral created',
      message: `${doctor.name || 'Your doctor'} referred you to ${targetDoctor?.name ? `Dr. ${targetDoctor.name}` : referral.to_specialty}. You can review this in your notifications and appointments.`,
      related_resource_type: 'specialty_referral',
      related_resource_id: referral.id,
      is_read: false,
      notification_channels: ['in_app', 'email'],
      created_at: new Date().toISOString(),
    }).catch((error) => console.warn('Referral patient notification skipped:', error.message))

    let appointment = null
    if (appointmentAt) {
      const appointmentId = generateId('apt-ref')
      appointment = {
        id: appointmentId,
        patient_id: snapshot.patient.id,
        doctor_id: targetDoctorId ? String(targetDoctorId) : null,
        doctor_name: targetDoctor?.name || referral.to_specialty,
        doctor_specialty: referral.to_specialty,
        consultation_type: 'specialty_referral',
        subscription_type: 'referral',
        scheduled_date: appointmentDate.toISOString(),
        duration_minutes: 30,
        status: 'scheduled',
        notes: `Referral from Dr. ${doctor.name || doctorId}: ${referral.reason}`,
        tokens_charged: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }
      await insertAdaptive('appointments', appointment)
      await insertAdaptive('notifications', {
        id: generateId('notif'),
        user_id: snapshot.patient.id,
        user_type: 'patient',
        notification_type: 'specialty_referral_appointment',
        type: 'appointment',
        title: 'Specialist appointment suggested',
        message: `A ${referral.to_specialty} appointment was scheduled for ${appointmentDate.toLocaleString()}.`,
        related_resource_type: 'appointment',
        related_resource_id: appointmentId,
        is_read: false,
        notification_channels: ['in_app', 'email'],
        created_at: new Date().toISOString(),
      })
    }

    const referralEmailDelivery = await Promise.all([
      sendUserNotificationEmail({
        userId: snapshot.patient.id,
        userType: 'patient',
        email: snapshot.patient.email,
        name: snapshot.patient.name,
        subject: 'GlobalDoc specialty referral created',
        message: `${doctor.name || 'Your doctor'} referred you to ${targetDoctor?.name ? `Dr. ${targetDoctor.name}` : referral.to_specialty}.${appointmentDate ? ` A suggested appointment is scheduled for ${appointmentDate.toLocaleString()}.` : ''}`,
        actionUrl: `${getPublicAppUrl()}/patient`,
        purpose: 'specialty_referral_created',
        resourceType: 'specialty_referral',
        resourceId: referral.id,
      }),
      targetDoctor
        ? sendUserNotificationEmail({
            userId: targetDoctor.id,
            userType: 'doctor',
            email: targetDoctor.email,
            name: targetDoctor.name,
            subject: 'New GlobalDoc specialty referral',
            message: `${doctor.name || 'A doctor'} referred ${snapshot.patient.name || snapshot.patient.id} to you for ${referral.to_specialty}.`,
            actionUrl: `${getPublicAppUrl()}/doctor`,
            purpose: 'specialty_referral',
            resourceType: 'specialty_referral',
            resourceId: referral.id,
          })
        : Promise.resolve({ sent: false, reason: 'No individual specialist selected' }),
    ])

    res.status(201).json({ referral, appointment, emailDelivery: referralEmailDelivery, message: 'Specialty referral created with patient record attached.' })
  })

  app.get('/api/referrals/specialty', async (req, res) => {
    let query = supabase.from('specialty_referrals').select('*').order('created_at', { ascending: false })
    if (req.query.patientId) query = query.eq('patient_id', req.query.patientId)
    if (req.query.doctorId) query = query.eq('from_doctor_id', req.query.doctorId)
    const { data, error } = await query.limit(100)
    if (error) return res.status(500).json({ error: error.message })
    const specialty = String(req.query.specialty || '').trim()
    const targetDoctorId = String(req.query.targetDoctorId || '').trim()
    const referrals = (data || []).filter((referral) => {
      if (!specialtyMatches(referral.to_specialty, specialty)) return false
      const status = String(referral.status || 'pending').toLowerCase()
      if (['rejected', 'cancelled', 'canceled'].includes(status)) return false
      if (!targetDoctorId) return true
      if (referral.target_doctor_id) return String(referral.target_doctor_id) === targetDoctorId
      if (status === 'accepted') return String(referral.accepted_by_doctor_id || '') === targetDoctorId
      return true
    })
    res.json({ referrals })
  })

  app.post('/api/referrals/specialty/:referralId/accept', async (req, res) => {
    const referralId = String(req.params.referralId || '').trim()
    const doctorId = String(req.body?.doctorId || '').trim()
    if (!referralId || !doctorId) return res.status(400).json({ error: 'referralId and doctorId required' })

    const { data: referral, error: referralError } = await supabase
      .from('specialty_referrals')
      .select('*')
      .eq('id', referralId)
      .maybeSingle()
    if (referralError) return res.status(500).json({ error: referralError.message })
    if (!referral) return res.status(404).json({ error: 'Referral not found' })
    if (String(referral.status || '').toLowerCase() === 'accepted') {
      const patient = await findPatientByIdentifier(referral.patient_id)
      const patientOnline = isPatientRecentlyOnline(patient || {})
      const { data: existingConsultation } = referral.consultation_id
        ? await supabase.from('consultations_ng').select('*').eq('id', referral.consultation_id).maybeSingle()
        : { data: null }
      return res.json({
        referral,
        patient: sanitizePatientForResponse(patient ? { ...patient, is_online: patientOnline } : patient),
        consultation: existingConsultation,
        tokensCharged: Number(existingConsultation?.patient_tokens_charged || 0),
        message: patientOnline
          ? 'Referral was already accepted. Existing consultation room reopened.'
          : 'Referral was already accepted. The patient is offline and will be notified to join later.',
      })
    }

    const doctor = await getDoctorProfile(doctorId)
    if (!doctor) return res.status(404).json({ error: 'Doctor not found' })
    const resolvedDoctorId = String(doctor.id || doctorId)
    if (!specialtyMatches(doctor.specialty, referral.to_specialty)) {
      return res.status(403).json({ error: 'This referral belongs to a different specialty' })
    }
    if (referral.target_doctor_id && ![doctorId, resolvedDoctorId].includes(String(referral.target_doctor_id))) {
      return res.status(403).json({ error: 'This referral was assigned to another specialist' })
    }

    const patient = await findPatientByIdentifier(referral.patient_id)
    if (!patient) return res.status(404).json({ error: 'Patient not found' })
    const patientOnline = isPatientRecentlyOnline(patient)

    const split = calculateFacilitySpecialtySplit({
      channel: 'specialty_referral',
      doctor,
      durationMin: Number(req.body?.durationMin || 15),
    })
    const consultation = {
      id: generateId('cng-ref'),
      patient_id: patient.id,
      doctor_id: resolvedDoctorId,
      facility_id: patient.facility_id || null,
      channel: 'specialty_referral',
      track: doctor.specialty || referral.to_specialty || 'specialty',
      duration_min: split.durationMin,
      blocks: split.blocks,
      total_ngn: split.total_ngn,
      status: 'in_progress',
      created_at: new Date().toISOString(),
    }
    const consultationInsert = await insertAdaptive('consultations_ng', consultation)
    if (consultationInsert.error) return res.status(500).json({ error: consultationInsert.error.message })
    const { data: insertedConsultation } = await supabase.from('consultations_ng').select('*').eq('id', consultation.id).maybeSingle()

    const acceptedAt = new Date().toISOString()
    const referralUpdate = await updateAdaptive(
      'specialty_referrals',
      {
        status: 'accepted',
        accepted_by_doctor_id: resolvedDoctorId,
        accepted_at: acceptedAt,
        consultation_id: insertedConsultation?.id || consultation.id,
        updated_at: acceptedAt,
      },
      (query) => query.eq('id', referralId)
    )
    if (referralUpdate.error) return res.status(500).json({ error: referralUpdate.error.message })
    const updatedReferral = referralUpdate.data

    if (referral.source_consultation_id || (referral.consultation_id && referral.consultation_id !== (insertedConsultation?.id || consultation.id))) {
      void updateAdaptive(
        'consultations_ng',
        { status: 'referred', completed_at: acceptedAt, updated_at: acceptedAt },
        (query) => query.eq('id', referral.source_consultation_id || referral.consultation_id).neq('id', insertedConsultation?.id || consultation.id),
        { select: null, maybeSingle: false }
      ).catch((error) => console.warn('Previous referral consultation close skipped:', error.message))
    }

    void insertAdaptive('notifications', [
      {
        id: generateId('notif'),
        user_id: patient.id,
        user_type: 'patient',
        notification_type: 'specialty_referral_accepted',
        type: 'referral',
        title: 'Specialist accepted your referral',
        message: `Dr. ${doctor.name || doctorId} accepted your ${doctor.specialty || referral.to_specialty} referral. Open the video room when ready.`,
        related_resource_type: 'consultation',
        related_resource_id: insertedConsultation?.id || consultation.id,
        is_read: false,
        notification_channels: ['in_app', 'email'],
        created_at: acceptedAt,
      },
      {
        id: generateId('notif'),
        user_id: referral.from_doctor_id,
        user_type: 'doctor',
        notification_type: 'specialty_referral_accepted',
        type: 'referral',
        title: 'Referral accepted',
        message: `Dr. ${doctor.name || doctorId} accepted ${patient.name || patient.id}. The previous consultation was closed as referred.`,
        related_resource_type: 'specialty_referral',
        related_resource_id: referralId,
        is_read: false,
        notification_channels: ['in_app', 'email'],
        created_at: acceptedAt,
      },
    ]).catch((error) => console.warn('Referral acceptance notifications skipped:', error.message))

    const financials = await withTimeout(
      recordConsultationFinancials({
        consultationId: insertedConsultation?.id || consultation.id,
        patientId: patient.id,
        doctorId: resolvedDoctorId,
        facilityId: patient.facility_id || null,
        split,
        source: 'specialty_referral',
        chargePatient: false,
        debitFacilityTopup: false,
      }),
      3500,
      { ok: true, split, tokensCharged: 0, settlementPending: true }
    )
    const referringDoctor = referral.from_doctor_id ? await getDoctorProfile(referral.from_doctor_id) : null
    const emailDelivery = await Promise.all([
      sendUserNotificationEmail({
        userId: patient.id,
        userType: 'patient',
        email: patient.email,
        name: patient.name,
        subject: 'Your GlobalDoc referral was accepted',
        message: `Dr. ${doctor.name || doctorId} accepted your ${doctor.specialty || referral.to_specialty} referral.${patientOnline ? ' You can open the consultation room now.' : ' You will see the room when you next come online.'}`,
        actionUrl: `${getPublicAppUrl()}/patient`,
        purpose: 'specialty_referral_accepted',
        resourceType: 'specialty_referral',
        resourceId: referralId,
      }),
      referringDoctor
        ? sendUserNotificationEmail({
            userId: referringDoctor.id,
            userType: 'doctor',
            email: referringDoctor.email,
            name: referringDoctor.name,
            subject: 'Your GlobalDoc referral was accepted',
            message: `Dr. ${doctor.name || doctorId} accepted ${patient.name || patient.id}. The patient record and consultation were transferred.`,
            actionUrl: `${getPublicAppUrl()}/doctor`,
            purpose: 'specialty_referral_accepted',
            resourceType: 'specialty_referral',
            resourceId: referralId,
          })
        : Promise.resolve({ sent: false, reason: 'Referring doctor email missing' }),
    ])

    res.json({
      referral: updatedReferral || referral,
      patient: sanitizePatientForResponse({ ...patient, is_online: patientOnline }),
      consultation: { ...(insertedConsultation || consultation), patient_tokens_charged: financials.tokensCharged },
      split: financials.split,
      tokensCharged: financials.tokensCharged,
      doctor: sanitizeDoctorForResponse(doctor),
      emailDelivery,
      settlementPending: Boolean(financials.settlementPending),
      message: patientOnline
        ? 'Referral accepted and consultation room opened'
        : 'Referral accepted. The patient was notified and the room will become available when they come online.',
    })
  })

  app.post('/api/patients/referrals', async (req, res) => {
    req.url = '/api/referrals/specialty/create'
    req.body = {
      ...req.body,
      doctorId: req.body.doctorId || req.body.fromDoctorId || 'system-doctor',
    }
    app.handle(req, res)
  })

  app.get('/api/patients/:patientId/referrals', async (req, res) => {
    const { data } = await supabase.from('specialty_referrals').select('*').eq('patient_id', req.params.patientId).order('created_at', { ascending: false })
    res.json({ referrals: data || [] })
  })

  // ---------- ADMIN: REFERRALS ----------

  app.post('/api/referrals/facility/create', async (req, res) => {
    const { doctorId, patientId, facilityId, reason, notes } = req.body
    if (!doctorId || !patientId || !facilityId || !reason) return res.status(400).json({ error: 'doctorId, patientId, facilityId, reason required' })

    const facility = await getFacilityById(facilityId)
    if (!facility) return res.status(404).json({ error: 'Facility not found' })

    const code = `GD-${facility.type.toUpperCase().slice(0, 3)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
    const { data: latestVitals } = await supabase
      .from('vital_parameters')
      .select('*')
      .eq('patient_id', patientId)
      .order('measured_at', { ascending: false })
      .limit(20)
    const referral = {
      id: generateId('fref'), code, from_doctor_id: doctorId, patient_id: patientId,
      facility_id: facilityId, facility_type: facility.type, reason, notes: notes || null,
      vitals_snapshot: latestVitals || [],
      payout_ngn: facility.referral_payout_ngn || 0, status: 'pending',
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    }
    const insert = await insertAdaptive('facility_referrals', referral)
    if (insert.error) return res.status(500).json({ error: insert.error.message })

    const patient = await findPatientByIdentifier(patientId)
    await insertAdaptive('notifications', {
      id: generateId('notif'),
      user_id: patient?.id || patientId,
      user_type: 'patient',
      notification_type: 'facility_referral',
      type: 'referral',
      title: 'Facility referral created',
      message: `You were referred to ${facility.name || facilityId}. Referral code: ${code}.`,
      related_resource_type: 'facility_referral',
      related_resource_id: referral.id,
      is_read: false,
      notification_channels: ['in_app', 'email'],
      created_at: new Date().toISOString(),
    })
    const emailDelivery = await sendUserNotificationEmail({
      userId: patient?.id || patientId,
      userType: 'patient',
      email: patient?.email,
      name: patient?.name,
      subject: 'GlobalDoc facility referral',
      message: `You were referred to ${facility.name || facilityId}. Your referral code is ${code}.`,
      actionUrl: `${getPublicAppUrl()}/patient`,
      purpose: 'facility_referral',
      resourceType: 'facility_referral',
      resourceId: referral.id,
    })

    res.status(201).json({ referral, referralCode: code, emailDelivery, message: 'Facility referral created' })
  })

  app.get('/api/referrals/facility', async (req, res) => {
    let query = supabase.from('facility_referrals').select('*')
    if (req.query.doctorId) query = query.eq('from_doctor_id', req.query.doctorId)
    if (req.query.facilityId) query = query.eq('facility_id', req.query.facilityId)
    if (req.query.patientId) query = query.eq('patient_id', req.query.patientId)
    const { data } = await query
    res.json({ referrals: data || [] })
  })

  app.post('/api/referrals/facility/redeem', async (req, res) => {
    const { facilityId, code } = req.body || {}
    if (!facilityId || !code) return res.status(400).json({ error: 'facilityId and code are required' })
    if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })

    const facility = await getFacilityById(facilityId)
    if (!facility) return res.status(404).json({ error: 'Facility not found.' })
    if (facility.is_active === false) return res.status(403).json({ error: 'This facility account is paused.' })

    const { data: referral } = await supabase.from('facility_referrals').select('*').eq('code', code).eq('facility_id', facilityId).maybeSingle()
    if (!referral) return res.status(404).json({ error: 'Referral not found' })
    if (referral.status !== 'pending') return res.status(400).json({ error: `Referral is ${referral.status}` })
    if (new Date(referral.expires_at) <= Date.now()) {
      await supabase.from('facility_referrals').update({ status: 'expired' }).eq('id', referral.id)
      return res.status(400).json({ error: 'Referral expired' })
    }

    let tokensCharged = 0
    if (referral.payout_ngn > 0) {
      const charge = await chargePatientTokensForNgn({
        patientId: referral.patient_id,
        amountNgn: referral.payout_ngn,
        description: `Facility referral redeemed at ${facility.name || facilityId}: ${referral.payout_ngn} NGN equivalent`,
      })
      if (!charge.ok) {
        return res.status(402).json({
          error: `Insufficient patient tokens for facility referral. Required ${charge.tokens} tokens.`,
          requiredTokens: charge.tokens,
          balanceTokens: charge.balance,
        })
      }
      tokensCharged = charge.tokens
    }

    await updateAdaptive('facility_referrals', {
      status: 'redeemed',
      redeemed_at: new Date().toISOString(),
      tokens_charged: tokensCharged,
    }, (query) => query.eq('id', referral.id), { select: null, maybeSingle: false })

    if (referral.payout_ngn > 0) {
      await creditFacilityWallet(facilityId, referral.payout_ngn, {
        reason: 'Referral payout',
        ref_type: 'facility_referral',
        ref_id: referral.id
      })
      const balances = await getPlatformBalances()
      await updatePlatformBalance(-referral.payout_ngn, 0)
    }

    const wallet = await getOrCreateFacilityWallet(facilityId)
    res.json({
      referral: { ...referral, status: 'redeemed', tokens_charged: tokensCharged },
      wallet_balance_ngn: wallet.balance_ngn,
      tokensCharged,
      message: 'Referral redeemed and patient tokens charged',
    })
  })

  // ---------- LAB ORDERS & PAYMENTS ----------

}
