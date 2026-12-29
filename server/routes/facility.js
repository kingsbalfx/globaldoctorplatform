// Facility patient roster, facility statistics and doctor facility-patient roster routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import { getRequestSessionProof, verifyActorSessionProof } from '../auth/actor-session-proof.js'

export function registerFacilityRoutes(app, deps = {}) {
  const { createConsultationProof, findPatientByIdentifier, generateId, getFacilityById, hasFacilitySessionProof, isPatientRecentlyOnline, isPlatformAdminRequest, PATIENT_ONLINE_WINDOW_MS, recordAuditLog, sanitizePatientForResponse, supabase, updateAdaptive } = deps

  app.get('/api/facilities/:facilityId/patients', async (req, res) => {
    const { facilityId } = req.params
    if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })
    const search = String(req.query.search || '').trim()
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 10)))
    const offset = Math.max(0, Number(req.query.offset || 0))

    const facility = await getFacilityById(facilityId)
    if (!facility) return res.status(404).json({ error: 'Facility not found' })
    if (facility.is_active === false) return res.status(403).json({ error: facility.suspension_reason || 'This facility is paused by platform admin pending review.' })

    let query = supabase
      .from('patients')
      .select('*', { count: 'exact' })
      .eq('facility_id', facilityId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (search) {
      const term = search.replace(/[%_,]/g, '')
      query = query.or(`id.ilike.%${term}%,name.ilike.%${term}%,phone.ilike.%${term}%`)
    }

    const { data, error, count } = await query
    if (error) return res.status(500).json({ error: error.message })
    res.json({
      patients: (data || []).map(sanitizePatientForResponse),
      total: count || 0,
      limit,
      offset,
    })
  })

  app.get('/api/facilities/:facilityId/patients/:patientId/record', async (req, res) => {
    const { facilityId, patientId } = req.params
    if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })
    const facility = await getFacilityById(facilityId)
    if (!facility) return res.status(404).json({ error: 'Facility not found' })
    if (facility.is_active === false) return res.status(403).json({ error: facility.suspension_reason || 'This facility is paused by platform admin pending review.' })

    const patient = await findPatientByIdentifier(patientId)
    if (!patient || String(patient.facility_id || '') !== String(facilityId)) return res.status(404).json({ error: 'Patient not found for this facility' })

    const patientIdResolved = patient.id
    const [tokens, files, appointments, consultations, labOrders, labPayments, facilityReferrals, specialtyReferrals, vitals, vitalRequests, reviews, prescriptions, clinicalNotes] = await Promise.all([
      supabase.from('patient_tokens').select('balance').eq('patient_id', patientIdResolved).maybeSingle(),
      supabase.from('patient_files').select('*').eq('patient_id', patientIdResolved),
      supabase.from('appointments').select('*').eq('patient_id', patientIdResolved),
      supabase.from('consultations_ng').select('*').eq('patient_id', patientIdResolved),
      supabase.from('lab_orders').select('*').eq('patient_id', patientIdResolved),
      supabase.from('lab_payments').select('*').in('order_id', (await supabase.from('lab_orders').select('id').eq('patient_id', patientIdResolved)).data?.map(o => o.id) || []),
      supabase.from('facility_referrals').select('*').eq('patient_id', patientIdResolved),
      supabase.from('specialty_referrals').select('*').eq('patient_id', patientIdResolved).order('created_at', { ascending: false }),
      supabase.from('vital_parameters').select('*').eq('patient_id', patientIdResolved).order('measured_at', { ascending: false }),
      supabase.from('vital_parameter_requests').select('*').eq('patient_id', patientIdResolved).order('requested_at', { ascending: false }),
      supabase.from('reviews').select('*').eq('patient_id', patientIdResolved).order('created_at', { ascending: false }),
      supabase.from('prescriptions').select('*').eq('patient_id', patientIdResolved).order('issued_at', { ascending: false }),
      supabase.from('patient_clinical_notes').select('*').eq('patient_id', patientIdResolved).order('created_at', { ascending: false })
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

  app.get('/api/facilities/:facilityId/stats', async (req, res) => {
    const { facilityId } = req.params
    if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })
    const facility = await getFacilityById(facilityId)
    if (!facility) return res.status(404).json({ error: 'Facility not found' })
    if (facility.is_active === false) return res.status(403).json({ error: facility.suspension_reason || 'This facility is paused by platform admin pending review.' })

    const now = new Date()
    const startOfDay = new Date(now)
    startOfDay.setHours(0, 0, 0, 0)
    const startOfWeek = new Date(startOfDay)
    startOfWeek.setDate(startOfDay.getDate() - startOfDay.getDay())

    const [patientsTotal, patientsToday, patientsWeek, consultsTotal, consultsToday, consultsWeek] = await Promise.all([
      supabase.from('patients').select('id', { count: 'exact', head: true }).eq('facility_id', facilityId),
      supabase.from('patients').select('id', { count: 'exact', head: true }).eq('facility_id', facilityId).gte('created_at', startOfDay.toISOString()),
      supabase.from('patients').select('id', { count: 'exact', head: true }).eq('facility_id', facilityId).gte('created_at', startOfWeek.toISOString()),
      supabase.from('consultations_ng').select('id', { count: 'exact', head: true }).eq('facility_id', facilityId),
      supabase.from('consultations_ng').select('id', { count: 'exact', head: true }).eq('facility_id', facilityId).gte('created_at', startOfDay.toISOString()),
      supabase.from('consultations_ng').select('id', { count: 'exact', head: true }).eq('facility_id', facilityId).gte('created_at', startOfWeek.toISOString()),
    ])

    res.json({
      patients: {
        total: patientsTotal.count || 0,
        today: patientsToday.count || 0,
        this_week: patientsWeek.count || 0,
      },
      consultations: {
        total: consultsTotal.count || 0,
        today: consultsToday.count || 0,
        this_week: consultsWeek.count || 0,
      },
    })
  })

  app.patch('/api/facilities/:facilityId/patients/:patientId', async (req, res) => {
    const { facilityId, patientId } = req.params
    if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })
    const facility = await getFacilityById(facilityId)
    if (!facility) return res.status(404).json({ error: 'Facility not found' })
    if (facility.is_active === false) return res.status(403).json({ error: facility.suspension_reason || 'This facility is paused by platform admin pending review.' })

    const patient = await findPatientByIdentifier(patientId)
    if (!patient || patient.facility_id !== facilityId) return res.status(404).json({ error: 'Patient not found for this facility' })

    const updates = {}
    if (req.body?.name !== undefined) updates.name = String(req.body.name || '').trim()
    if (req.body?.phone !== undefined) updates.phone = String(req.body.phone || '').trim()
    if (req.body?.gender !== undefined || req.body?.sex !== undefined) updates.gender = String(req.body.gender || req.body.sex || '').trim()
    if (req.body?.profilePhotoUrl !== undefined || req.body?.profile_photo_url !== undefined) {
      updates.profile_photo_url = String(req.body.profilePhotoUrl || req.body.profile_photo_url || '').trim()
    }
    if (req.body?.patientPin !== undefined || req.body?.portalPin !== undefined) {
      const nextPin = String(req.body.patientPin || req.body.portalPin || '').trim()
      if (nextPin && !/^\d{6}$/.test(nextPin)) return res.status(400).json({ error: 'Patient PIN must be 6 digits' })
      if (nextPin) updates.portal_pin = nextPin
    }
    if (!updates.name && !updates.phone && !updates.portal_pin && updates.gender === undefined && updates.profile_photo_url === undefined) return res.status(400).json({ error: 'No patient changes supplied' })

    const { data, error } = await updateAdaptive('patients', updates, (query) => query.eq('id', patient.id))
    if (error) return res.status(500).json({ error: error.message })
    res.json({ patient: sanitizePatientForResponse(data || { ...patient, ...updates }), message: 'Patient updated' })
  })

  app.get('/api/doctors/:doctorId/facility-patients', async (req, res) => {
    const { doctorId } = req.params
    const search = String(req.query.search || '').trim().toLowerCase()
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 10)))
    const offset = Math.max(0, Number(req.query.offset || 0))

    const { data: consultations, error: consultError } = await supabase
      .from('consultations_ng')
      .select('*')
      .eq('doctor_id', String(doctorId))
      .order('created_at', { ascending: false })
      .limit(300)
    if (consultError) return res.status(500).json({ error: consultError.message })

    const patientIds = [...new Set((consultations || []).map((item) => item.patient_id).filter(Boolean))]
    if (patientIds.length === 0) return res.json({ patients: [], total: 0, limit, offset })

    const { data: patients, error: patientError } = await supabase.from('patients').select('*').in('id', patientIds)
    if (patientError) return res.status(500).json({ error: patientError.message })

    const facilityIds = [...new Set([
      ...(consultations || []).map((item) => item.facility_id),
      ...(patients || []).map((item) => item.facility_id),
    ].filter(Boolean))]
    const { data: facilities } = facilityIds.length
      ? await supabase.from('facilities').select('id, type, name, state, lga').in('id', facilityIds)
      : { data: [] }
    const facilityById = new Map((facilities || []).map((facility) => [String(facility.id), facility]))

    const consultationByPatient = new Map()
    for (const item of consultations || []) {
      if (!consultationByPatient.has(item.patient_id)) consultationByPatient.set(item.patient_id, item)
    }

    let rows = (patients || []).map((patient) => {
      const latestConsultation = consultationByPatient.get(patient.id)
      return {
        ...sanitizePatientForResponse(patient),
        latest_consultation: latestConsultation || null,
        assigned_at: latestConsultation?.created_at || patient.created_at,
        facility_id: latestConsultation?.facility_id || patient.facility_id,
        facility: facilityById.get(String(latestConsultation?.facility_id || patient.facility_id || '')) || null,
        facility_name: facilityById.get(String(latestConsultation?.facility_id || patient.facility_id || ''))?.name || '',
        facility_type: facilityById.get(String(latestConsultation?.facility_id || patient.facility_id || ''))?.type || patient.facility_type || '',
      }
    })

    if (search) {
      rows = rows.filter((patient) => {
        const haystack = [patient.id, patient.name, patient.phone, patient.email, patient.facility_id]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return haystack.includes(search)
      })
    }

    rows.sort((a, b) => new Date(b.assigned_at || 0) - new Date(a.assigned_at || 0))
    res.json({
      patients: rows.slice(offset, offset + limit),
      total: rows.length,
      limit,
      offset,
    })
  })

  app.get('/api/doctors/:doctorId/consultation-patients', async (req, res) => {
    const { doctorId } = req.params
    if (!verifyActorSessionProof(getRequestSessionProof(req), 'doctor', doctorId)) {
      return res.status(403).json({ error: 'A valid doctor session is required to load consultation patients' })
    }
    const search = String(req.query.search || '').trim().toLowerCase()
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 10)))
    const offset = Math.max(0, Number(req.query.offset || 0))
    const onlineOnly = req.query.onlineOnly === undefined ? true : String(req.query.onlineOnly).toLowerCase() !== 'false'

    const { data: consultations, error: consultError } = await supabase
      .from('consultations_ng')
      .select('*')
      .eq('doctor_id', String(doctorId))
      .order('created_at', { ascending: false })
      .limit(500)
    if (consultError) return res.status(500).json({ error: consultError.message })

    const patientIds = [...new Set((consultations || []).map((item) => item.patient_id).filter(Boolean))]
    if (patientIds.length === 0) return res.json({ patients: [], total: 0, limit, offset })

    const { data: patients, error: patientError } = await supabase.from('patients').select('*').in('id', patientIds)
    if (patientError) return res.status(500).json({ error: patientError.message })

    const facilityIds = [...new Set([
      ...(consultations || []).map((item) => item.facility_id),
      ...(patients || []).map((item) => item.facility_id),
    ].filter(Boolean))]
    const { data: facilities } = facilityIds.length
      ? await supabase.from('facilities').select('id, type, name, state, lga').in('id', facilityIds)
      : { data: [] }
    const facilityById = new Map((facilities || []).map((facility) => [String(facility.id), facility]))

    const consultationIds = (consultations || []).map((item) => item.id).filter(Boolean)
    const { data: videoJoinSignals } = consultationIds.length
      ? await supabase
        .from('video_signals')
        .select('room_id, sender_id, sender_type, type, seq, created_at')
        .in('room_id', consultationIds)
        .in('type', ['join_request', 'join_accept'])
        .order('seq', { ascending: false })
        .limit(300)
      : { data: [] }
    const latestVideoSignalByRoom = new Map()
    for (const signal of videoJoinSignals || []) {
      if (!latestVideoSignalByRoom.has(signal.room_id)) latestVideoSignalByRoom.set(signal.room_id, signal)
    }

    const patientById = new Map((patients || []).map((patient) => [patient.id, patient]))
    const activeConsultations = (consultations || []).filter((consultation) => {
      const status = String(consultation.status || '').toLowerCase()
      return !['completed', 'cancelled', 'canceled', 'referred'].includes(status)
    })
    const isRecentJoinRequest = (signal) => {
      const createdAt = new Date(signal?.created_at || 0).getTime()
      return signal?.type === 'join_request'
        && Number.isFinite(createdAt)
        && Date.now() - createdAt <= PATIENT_ONLINE_WINDOW_MS
    }
    const consultationByPatient = new Map()
    for (const consultation of activeConsultations) {
      const current = consultationByPatient.get(consultation.patient_id)
      const latestVideoSignal = latestVideoSignalByRoom.get(consultation.id)
      const currentSignal = current ? latestVideoSignalByRoom.get(current.id) : null
      const consultationWaiting = isRecentJoinRequest(latestVideoSignal)
      const currentWaiting = isRecentJoinRequest(currentSignal)
      if (!current || (consultationWaiting && !currentWaiting) || new Date(consultation.created_at || 0) > new Date(current.created_at || 0)) {
        consultationByPatient.set(consultation.patient_id, consultation)
      }
    }

    let rows = [...consultationByPatient.values()].map((consultation) => {
      const patient = patientById.get(consultation.patient_id) || { id: consultation.patient_id, name: 'Patient' }
      const latestVideoSignal = latestVideoSignalByRoom.get(consultation.id)
      const patientOnline = isPatientRecentlyOnline(patient)
      const recentJoinRequest = isRecentJoinRequest(latestVideoSignal)
      const videoWaiting = patientOnline && recentJoinRequest
      const facilityId = consultation.facility_id || patient.facility_id || null
      const facility = facilityById.get(String(facilityId || '')) || null
      const channel = String(consultation.channel || '')
      const source = channel === 'direct_home'
        ? 'direct_patient'
        : channel === 'specialty_referral'
          ? 'specialty_referral'
          : 'facility'
      return {
        ...sanitizePatientForResponse(patient),
        latest_consultation: {
          ...consultation,
          action_proof: createConsultationProof(consultation.id, 'doctor', doctorId),
        },
        assigned_at: consultation.created_at,
        facility_id: facilityId,
        facility,
        facility_name: facility?.name || '',
        facility_type: facility?.type || patient.facility_type || '',
        source,
        is_online: patientOnline,
        video_waiting: videoWaiting,
        video_waiting_at: videoWaiting ? latestVideoSignal.created_at : null,
        online_status: patientOnline ? 'online' : 'offline',
      }
    })

    if (onlineOnly) {
      rows = rows.filter((patient) => patient.is_online)
    }

    if (search) {
      rows = rows.filter((patient) => {
        const haystack = [patient.id, patient.name, patient.phone, patient.email, patient.facility_id, patient.facility_name, patient.facility_type, patient.latest_consultation?.channel]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return haystack.includes(search)
      })
    }

    rows.sort((a, b) => {
      const waitingDelta = Number(Boolean(b.video_waiting)) - Number(Boolean(a.video_waiting))
      if (waitingDelta) return waitingDelta
      const sourceWeight = (patient) => patient.source === 'facility' ? 2 : patient.source === 'specialty_referral' ? 1 : 0
      const sourceDelta = sourceWeight(b) - sourceWeight(a)
      if (sourceDelta) return sourceDelta
      return new Date(b.assigned_at || 0) - new Date(a.assigned_at || 0)
    })

    res.json({
      patients: rows.slice(offset, offset + limit),
      total: rows.length,
      limit,
      offset,
    })
  })

  // ---------- FACILITIES ----------
  app.post('/api/facilities', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { type, name, state, lga, address, phone, email, referral_payout_ngn, pin } = req.body
    if (!type || !name) return res.status(400).json({ error: 'type and name required' })
    const id = generateId('fac')
    const facilityPin = pin || Math.floor(100000 + Math.random() * 900000).toString()
    await supabase.from('facilities').insert({
      id, type, name, state, lga, address, phone, email,
      pin: facilityPin, referral_payout_ngn: referral_payout_ngn || 0, is_active: true
    })
    await supabase.from('facility_wallets').insert({ facility_id: id, balance_ngn: 0 })
    await recordAuditLog(req, {
      action: 'facility.create',
      resourceType: 'facility',
      resourceId: id,
      changes: { type, name, state, lga },
    })
    res.status(201).json({ facility: { id, type, name, state, lga, address, phone, email, referral_payout_ngn: referral_payout_ngn || 0, pin: facilityPin }, message: 'Facility created' })
  })

  app.get('/api/facilities', async (req, res) => {
    const type = req.query.type
    let query = supabase.from('facilities').select('*, facility_wallets(balance_ngn)')
    if (type) query = query.eq('type', type)
    let { data, error } = await query
    if (error) {
      let fallback = supabase.from('facilities').select('*')
      if (type) fallback = fallback.eq('type', type)
      const fallbackResult = await fallback
      data = fallbackResult.data || []
    }
    const result = (data || []).map((facility) => ({
      id: facility.id,
      type: facility.type,
      name: facility.name,
      state: facility.state,
      lga: facility.lga,
      address: facility.address,
      phone: facility.phone,
      email: facility.email,
      referral_payout_ngn: facility.referral_payout_ngn || 0,
      is_active: facility.is_active !== false,
    }))
    res.json({ facilities: result })
  })


}
