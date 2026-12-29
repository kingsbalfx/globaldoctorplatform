// Doctor directory, availability, reviews, appointments, notifications and reminder processing routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import { actorSessionFromRequest, getRequestSessionProof, verifyActorSessionProof } from '../auth/actor-session-proof.js'
import { getFairConsultationTokens } from '../../src/lib/consultationPricing.js'

export function registerMarketplaceRoutes(app, deps = {}) {
  const { createConsultationProof, creditPatientTokens, deductPatientTokens, findPatientByIdentifier, generateId, getDoctorProfile, getPatientTokenBalance, getPublicAppUrl, insertAdaptive, isMissingColumnError, isMissingConflictConstraintError, isPlatformAdminRequest, patientSessionIsValid, requireCronAuthorization, sanitizeDoctorForResponse, sendUserNotificationEmail, specialtyMatches, supabase, updateAdaptive, verifyConsultationProof } = deps

  app.get('/api/doctors', async (req, res) => {
    const buildQuery = (withStatus = true) => {
      let query = supabase.from('doctors').select('*').eq('verified', true).eq('license_verified', true)
      if (withStatus) query = query.or('account_status.is.null,account_status.eq.active')
      if (req.query.minRating) query = query.gte('rating', Number(req.query.minRating))
      return query.order('rating', { ascending: false })
    }
    let { data, error } = await buildQuery(true)
    if (error && isMissingColumnError(error)) {
      const fallback = await buildQuery(false)
      data = fallback.data || []
      error = fallback.error
    }
    if (error) return res.status(500).json({ error: error.message })
    const specialty = String(req.query.specialty || '').trim()
    const wantsOnlineFilter = req.query.online !== undefined && req.query.online !== ''
    const requiredOnline = req.query.online === 'true'
    const doctors = (data || [])
      .filter((doctor) => specialtyMatches(doctor.specialty, specialty))
      .map(sanitizeDoctorForResponse)
      .filter((doctor) => !wantsOnlineFilter || Boolean(doctor.isOnline) === requiredOnline)
    res.json({ doctors })
  })

  function buildDefaultAvailabilitySlots(date) {
    const slots = {}
    const day = date.getDay()
    if (day >= 1 && day <= 5) {
      for (let h = 9; h < 17; h += 1) {
        for (let m = 0; m < 60; m += 30) {
          slots[`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`] = true
        }
      }
    }
    return slots
  }

  function normalizeSlotTime(value) {
    return String(value || '').slice(0, 5)
  }

  function getAppointmentLocalSlotTime(value) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: process.env.APP_TIME_ZONE || 'Africa/Lagos',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(date)
      const hour = parts.find((part) => part.type === 'hour')?.value
      const minute = parts.find((part) => part.type === 'minute')?.value
      return hour && minute ? `${hour}:${minute}` : ''
    } catch {
      return date.toISOString().slice(11, 16)
    }
  }

  async function getDoctorAvailabilityForDate(doctorId, dateStr) {
    const date = new Date(`${dateStr}T00:00:00`)
    if (!doctorId || Number.isNaN(date.getTime())) {
      return { slots: {}, source: 'invalid' }
    }
    const slots = buildDefaultAvailabilitySlots(date)

    const slotPromise = supabase
      .from('doctor_availability_slots')
      .select('*')
      .eq('doctor_id', String(doctorId))
      .eq('slot_date', dateStr)

    const start = `${dateStr}T00:00:00.000Z`
    const end = `${dateStr}T23:59:59.999Z`
    const appointmentPromise = supabase
      .from('appointments')
      .select('scheduled_date,status')
      .eq('doctor_id', String(doctorId))
      .gte('scheduled_date', start)
      .lte('scheduled_date', end)
      .not('status', 'in', '("cancelled","canceled","completed","rejected")')
    const [slotResult, appointmentResult] = await Promise.all([slotPromise, appointmentPromise])

    if (!slotResult.error) {
      for (const slot of slotResult.data || []) {
        const time = normalizeSlotTime(slot.slot_time)
        if (time) slots[time] = Boolean(slot.is_available)
      }
    } else if (!isMissingColumnError(slotResult.error)) {
      throw slotResult.error
    }

    if (!appointmentResult.error) {
      for (const appointment of appointmentResult.data || []) {
        const time = getAppointmentLocalSlotTime(appointment.scheduled_date)
        if (time) slots[time] = false
      }
    } else {
      throw appointmentResult.error
    }

    return { slots, source: slotResult.error ? 'default' : 'database' }
  }

  // ---------- DOCTOR AVAILABILITY ----------
  app.get('/api/doctors/:doctorId/availability', async (req, res) => {
    const dateStr = String(req.query.date || new Date().toISOString().slice(0, 10)).trim()
    try {
      const availability = await getDoctorAvailabilityForDate(req.params.doctorId, dateStr)
      return res.json({ ...availability, date: dateStr })
    } catch (error) {
      return res.status(500).json({ error: error.message || 'Failed to load doctor availability' })
    }
  })

  app.patch('/api/doctors/:doctorId/availability', async (req, res) => {
    const { doctorId } = req.params
    const dateStr = String(req.body?.date || req.body?.slotDate || '').trim()
    const slots = req.body?.slots || {}
    if (!dateStr || typeof slots !== 'object') return res.status(400).json({ error: 'date and slots are required' })
    const rows = Object.entries(slots).map(([time, available]) => ({
      id: generateId('slot'),
      doctor_id: String(doctorId),
      slot_date: dateStr,
      slot_time: `${normalizeSlotTime(time)}:00`,
      is_available: Boolean(available),
      source: 'doctor',
      updated_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    })).filter((row) => /^\d{2}:\d{2}:00$/.test(row.slot_time))
    if (rows.length === 0) return res.status(400).json({ error: 'At least one valid slot is required' })
    let { error } = await supabase
      .from('doctor_availability_slots')
      .upsert(rows, { onConflict: 'doctor_id,slot_date,slot_time' })
    if (isMissingConflictConstraintError(error)) {
      const removal = await supabase
        .from('doctor_availability_slots')
        .delete()
        .eq('doctor_id', String(doctorId))
        .eq('slot_date', dateStr)
      if (removal.error && !isMissingColumnError(removal.error)) return res.status(500).json({ error: removal.error.message })
      const replacement = await insertAdaptive('doctor_availability_slots', rows)
      error = replacement.error
    }
    if (error) return res.status(500).json({ error: error.message })
    const availability = await getDoctorAvailabilityForDate(doctorId, dateStr)
    res.json({ ...availability, date: dateStr, message: 'Availability updated' })
  })

  // ---------- REVIEWS ----------
  app.post('/api/reviews', async (req, res) => {
    const { consultationId, doctorId, patientId, comment, verifiedPatient, actionProof } = req.body
    const rating = Number(req.body.rating)
    if (!consultationId || !doctorId || !patientId || !Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'A completed consultation and a rating from 1 to 5 are required' })
    }
    if (!verifiedPatient) return res.status(403).json({ error: 'Only verified patients may submit reviews' })
    if (!verifyConsultationProof(actionProof, consultationId, 'patient', patientId)) {
      return res.status(403).json({ error: 'A valid patient consultation proof is required to submit this rating' })
    }

    const { data: consultation, error: consultationError } = await supabase
      .from('consultations_ng')
      .select('id,patient_id,doctor_id,status')
      .eq('id', consultationId)
      .maybeSingle()
    if (consultationError) return res.status(500).json({ error: consultationError.message })
    if (!consultation) return res.status(404).json({ error: 'Consultation not found' })
    if (String(consultation.patient_id) !== String(patientId) || String(consultation.doctor_id) !== String(doctorId)) {
      return res.status(403).json({ error: 'This consultation does not belong to the selected patient and doctor' })
    }
    if (String(consultation.status).toLowerCase() !== 'completed') {
      return res.status(409).json({ error: 'The consultation must be completed before it can be rated' })
    }

    const { data: existingReview } = await supabase
      .from('reviews')
      .select('*')
      .eq('consultation_id', consultationId)
      .eq('patient_id', patientId)
      .maybeSingle()
    if (existingReview) return res.json({ review: existingReview, message: 'Consultation was already rated', existing: true })

    const id = generateId('rev')
    const review = {
      id,
      consultation_id: consultationId,
      doctor_id: doctorId,
      patient_id: patientId,
      rating,
      comment: String(comment || '').trim() || null,
      verified: true,
      created_at: new Date().toISOString(),
    }
    const insert = await insertAdaptive('reviews', review)
    if (insert.error) return res.status(500).json({ error: insert.error.message })

    const { data: reviews } = await supabase.from('reviews').select('rating').eq('doctor_id', doctorId)
    const validReviews = (reviews || []).filter((item) => Number(item.rating) >= 1 && Number(item.rating) <= 5)
    const avg = validReviews.length ? validReviews.reduce((sum, item) => sum + Number(item.rating), 0) / validReviews.length : 0
    await supabase.from('doctors').update({ rating: Number(avg.toFixed(2)), rating_count: validReviews.length }).eq('id', doctorId)

    res.status(201).json({ review, doctorRating: Number(avg.toFixed(2)), ratingCount: validReviews.length, message: 'Thank you. Your doctor rating was recorded.' })
  })

  app.get('/api/reviews/pending', async (req, res) => {
    const patientId = String(req.query.patientId || '').trim()
    if (!patientId) return res.status(400).json({ error: 'patientId required' })
    if (!verifyActorSessionProof(getRequestSessionProof(req), 'patient', patientId)) {
      return res.status(403).json({ error: 'A valid patient session is required to load pending ratings' })
    }

    const { data: consultations, error: consultationError } = await supabase
      .from('consultations_ng')
      .select('id,patient_id,doctor_id,status,completed_at,created_at')
      .eq('patient_id', patientId)
      .eq('status', 'completed')
      .order('completed_at', { ascending: false })
      .limit(30)
    if (consultationError) return res.status(500).json({ error: consultationError.message })
    if (!consultations?.length) return res.json({ consultations: [] })

    const consultationIds = consultations.map((item) => item.id)
    const doctorIds = [...new Set(consultations.map((item) => item.doctor_id).filter(Boolean))]
    const [reviewResult, doctorResult] = await Promise.all([
      supabase.from('reviews').select('consultation_id').eq('patient_id', patientId).in('consultation_id', consultationIds),
      doctorIds.length
        ? supabase.from('doctors').select('id,name,specialty,gender,profile_photo_url,rating,rating_count').in('id', doctorIds)
        : Promise.resolve({ data: [] }),
    ])
    if (reviewResult.error) return res.status(500).json({ error: reviewResult.error.message })
    const rated = new Set((reviewResult.data || []).map((item) => String(item.consultation_id)))
    const doctorsById = new Map((doctorResult.data || []).map((doctor) => [String(doctor.id), sanitizeDoctorForResponse(doctor)]))
    const pending = consultations
      .filter((item) => !rated.has(String(item.id)))
      .map((item) => ({
        ...item,
        action_proof: createConsultationProof(item.id, 'patient', patientId),
        doctor: doctorsById.get(String(item.doctor_id)) || null,
      }))

    res.json({ consultations: pending })
  })

  // ---------- APPOINTMENTS ----------
  app.post('/api/appointments', async (req, res) => {
    let deductedTokens = 0
    let patientId = ''
    try {
      const { doctorId, consultationType, notes, subscriptionType } = req.body
      patientId = req.body.patientId
      if (!patientSessionIsValid(req, String(patientId || ''))) return res.status(401).json({ error: 'A valid patient session is required.' })
      const scheduledDate = req.body.scheduledDate || (req.body.date && req.body.time ? new Date(`${req.body.date}T${req.body.time}:00`).toISOString() : '')
      if (!patientId || !doctorId || !scheduledDate || !consultationType) return res.status(400).json({ error: 'Missing fields' })
      const scheduled = new Date(scheduledDate)
      if (Number.isNaN(scheduled.getTime())) return res.status(400).json({ error: 'Invalid appointment date' })
      const slotDate = String(req.body.slotDate || req.body.date || scheduled.toISOString().slice(0, 10)).slice(0, 10)
      const slotTime = normalizeSlotTime(req.body.slotTime || req.body.time || scheduled.toISOString().slice(11, 16))
      if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDate) || !/^\d{2}:\d{2}$/.test(slotTime)) {
        return res.status(400).json({ error: 'Invalid appointment slot date or time' })
      }

      const [availability, existingResult, balance, doctorResult, patientRecord] = await Promise.all([
        getDoctorAvailabilityForDate(doctorId, slotDate),
        supabase
          .from('appointments')
          .select('*')
          .eq('patient_id', patientId)
          .eq('doctor_id', String(doctorId))
          .eq('scheduled_date', scheduledDate)
          .not('status', 'in', '("cancelled","canceled","rejected")')
          .limit(1)
          .maybeSingle(),
        getPatientTokenBalance(patientId),
        supabase.from('doctors').select('name,email,specialty,price,fee,consultation_fee').eq('id', doctorId).maybeSingle(),
        findPatientByIdentifier(patientId),
      ])
      if (existingResult.data) {
        return res.json({ appointment: existingResult.data, message: 'Appointment was already scheduled', existing: true })
      }
      if (existingResult.error && !isMissingColumnError(existingResult.error)) throw existingResult.error
      if (!availability.slots?.[slotTime]) return res.status(409).json({ error: 'Selected appointment slot is no longer available.' })

      const doctor = doctorResult.data
      if (!doctor) return res.status(404).json({ error: 'Doctor not found' })
      const requiredTokens = getFairConsultationTokens(doctor, subscriptionType)
      if (balance < requiredTokens) return res.status(402).json({ error: 'Insufficient tokens' })

      const deducted = await deductPatientTokens(patientId, requiredTokens, '', { currentBalance: balance })
      if (!deducted) return res.status(402).json({ error: 'Insufficient tokens' })
      deductedTokens = requiredTokens

      const id = generateId('appt')
      const appointment = {
        id, patient_id: patientId, doctor_id: doctorId, doctor_name: doctor?.name || '',
        consultation_type: consultationType, scheduled_date: scheduledDate, notes,
        subscription_type: subscriptionType, tokens_charged: requiredTokens,
        status: 'confirmed', created_at: new Date().toISOString()
      }
      const appointmentInsert = await insertAdaptive('appointments', appointment)
      if (appointmentInsert.error) throw new Error(appointmentInsert.error.message)
      deductedTokens = 0

      const date = new Date(scheduledDate)
      void insertAdaptive('appointment_reminders', [
        {
          id: generateId('rem24'), appointment_id: id, reminder_type: '24_hours',
          should_send_to: ['doctor', 'patient'], notification_channels: ['in_app', 'email'],
          scheduled_send_time: new Date(date.getTime() - 24 * 60 * 60 * 1000).toISOString(),
          is_sent: false, created_at: new Date().toISOString()
        },
        {
          id: generateId('rem1h'), appointment_id: id, reminder_type: '1_hour',
          should_send_to: ['doctor', 'patient'], notification_channels: ['in_app', 'email'],
          scheduled_send_time: new Date(date.getTime() - 60 * 60 * 1000).toISOString(),
          is_sent: false, created_at: new Date().toISOString()
        }
      ]).catch((error) => console.warn('Appointment reminder creation skipped:', error.message))

      void insertAdaptive('notifications', [
        {
          id: generateId('notif'), user_id: patientId, user_type: 'patient',
          notification_type: 'appointment_confirmed', title: 'Appointment confirmed',
          message: `Your appointment with ${doctor?.name || ''} is on ${new Date(scheduledDate).toLocaleString()}`,
          related_resource_type: 'appointment', related_resource_id: id,
          is_read: false, notification_channels: ['in_app', 'email'], created_at: new Date().toISOString()
        },
        {
          id: generateId('notif'), user_id: doctorId, user_type: 'doctor',
          notification_type: 'appointment_confirmed', title: 'New appointment',
          message: `You have a new appointment on ${new Date(scheduledDate).toLocaleString()}`,
          related_resource_type: 'appointment', related_resource_id: id,
          is_read: false, notification_channels: ['in_app', 'email'], created_at: new Date().toISOString()
        }
      ]).catch((error) => console.warn('Appointment notification creation skipped:', error.message))

      const appointmentMessage = `Your appointment with ${doctor?.name || 'your doctor'} is scheduled for ${new Date(scheduledDate).toLocaleString()}.`
      const emailDelivery = await Promise.all([
        sendUserNotificationEmail({
          userId: patientRecord?.id || patientId,
          userType: 'patient',
          email: patientRecord?.email,
          name: patientRecord?.name,
          subject: 'GlobalDoc appointment confirmed',
          message: appointmentMessage,
          actionUrl: `${getPublicAppUrl()}/patient`,
          purpose: 'appointment_confirmed',
          resourceType: 'appointment',
          resourceId: id,
        }),
        sendUserNotificationEmail({
          userId: doctorId,
          userType: 'doctor',
          email: doctor?.email,
          name: doctor?.name,
          subject: 'New GlobalDoc appointment',
          message: `You have a new appointment scheduled for ${new Date(scheduledDate).toLocaleString()}.`,
          actionUrl: `${getPublicAppUrl()}/doctor`,
          purpose: 'appointment_confirmed',
          resourceType: 'appointment',
          resourceId: id,
        }),
      ])

      return res.status(201).json({ appointment, emailDelivery, message: 'Appointment scheduled' })
    } catch (error) {
      if (deductedTokens > 0 && patientId) {
        await creditPatientTokens(patientId, deductedTokens, 'Automatic refund: appointment scheduling failed').catch(() => null)
      }
      return res.status(500).json({ error: error.name === 'AbortError' ? 'Appointment service timed out. Please try again.' : error.message || 'Failed to schedule appointment' })
    }
  })

  app.get('/api/appointments', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor) return res.status(401).json({ error: 'A valid signed session is required.' })
    let query = supabase.from('appointments').select('*')
    if (actor.actorType === 'patient') {
      if (String(req.query.patientId || '') !== actor.actorId) return res.status(403).json({ error: 'Patients can only read their own appointments.' })
      query = query.eq('patient_id', actor.actorId)
    } else if (actor.actorType === 'doctor') {
      if (req.query.doctorId && String(req.query.doctorId) !== actor.actorId) return res.status(403).json({ error: 'Doctors can only read their own appointments.' })
      query = query.eq('doctor_id', actor.actorId)
      if (req.query.patientId) query = query.eq('patient_id', String(req.query.patientId))
    } else return res.status(403).json({ error: 'This account cannot read appointments.' })
    const { data, error } = await query
    if (error) return res.status(503).json({ error: 'Appointments could not be loaded.' })
    res.json({ appointments: data || [] })
  })

  // ---------- NOTIFICATIONS ----------
  app.get('/api/notifications', async (req, res) => {
    const { userId, userType } = req.query
    if (!userId || !userType) return res.status(400).json({ error: 'userId and userType required' })
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorId !== String(userId) || actor.actorType !== String(userType)) return res.status(401).json({ error: 'A valid signed account session is required.' })
    const { data, error } = await supabase.from('notifications').select('*')
      .eq('user_id', userId).eq('user_type', userType)
      .order('created_at', { ascending: false })
    if (error) return res.status(503).json({ error: 'Notifications could not be loaded.' })
    res.json({ notifications: data || [] })
  })

  app.patch('/api/notifications/:notificationId/read', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor) return res.status(401).json({ error: 'A valid signed account session is required.' })
    const { data: notification, error: lookupError } = await supabase.from('notifications').select('id,user_id,user_type').eq('id', req.params.notificationId).maybeSingle()
    if (lookupError) return res.status(503).json({ error: 'Notification access could not be verified.' })
    if (!notification || String(notification.user_id) !== actor.actorId || String(notification.user_type) !== actor.actorType) return res.status(404).json({ error: 'Notification not found.' })
    const { error } = await supabase.from('notifications').update({ is_read: true, read_at: new Date().toISOString() }).eq('id', notification.id)
    if (error) return res.status(503).json({ error: 'Notification could not be updated.' })
    res.json({ message: 'Marked as read' })
  })

  async function processDueAppointmentEmailReminders(req, res) {
    const authHeader = String(req.headers.authorization || '')
    const cronAuthorized = Boolean(process.env.CRON_SECRET && authHeader === `Bearer ${process.env.CRON_SECRET}`)
    if (!cronAuthorized && !await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })

    const now = new Date().toISOString()
    let reminderResult = await supabase
      .from('appointment_reminders')
      .select('*')
      .eq('is_sent', false)
      .lte('scheduled_send_time', now)
      .order('scheduled_send_time', { ascending: true })
      .limit(25)
    if (reminderResult.error && isMissingColumnError(reminderResult.error)) {
      reminderResult = await supabase
        .from('appointment_reminders')
        .select('*')
        .eq('sent', false)
        .lte('scheduled_for', now)
        .order('scheduled_for', { ascending: true })
        .limit(25)
    }
    if (reminderResult.error) return res.status(500).json({ error: reminderResult.error.message })

    const results = []
    for (const reminder of reminderResult.data || []) {
      const { data: appointment } = await supabase.from('appointments').select('*').eq('id', reminder.appointment_id).maybeSingle()
      if (!appointment || ['cancelled', 'canceled', 'rejected', 'completed'].includes(String(appointment.status || '').toLowerCase())) {
        await updateAdaptive('appointment_reminders', { is_sent: true, sent: true }, (query) => query.eq('id', reminder.id), { select: null, maybeSingle: false })
        continue
      }
      const [patient, doctor] = await Promise.all([
        findPatientByIdentifier(appointment.patient_id),
        appointment.doctor_id ? getDoctorProfile(appointment.doctor_id) : Promise.resolve(null),
      ])
      const scheduledText = new Date(appointment.scheduled_date).toLocaleString()
      const delivery = await Promise.all([
        sendUserNotificationEmail({
          userId: patient?.id || appointment.patient_id,
          userType: 'patient',
          email: patient?.email,
          name: patient?.name,
          subject: 'GlobalDoc appointment reminder',
          message: `Reminder: your appointment with ${doctor?.name || appointment.doctor_name || 'your doctor'} is scheduled for ${scheduledText}.`,
          actionUrl: `${getPublicAppUrl()}/patient`,
          purpose: `appointment_reminder_${reminder.reminder_type || 'scheduled'}`,
          resourceType: 'appointment',
          resourceId: appointment.id,
        }),
        doctor
          ? sendUserNotificationEmail({
              userId: doctor.id,
              userType: 'doctor',
              email: doctor.email,
              name: doctor.name,
              subject: 'GlobalDoc appointment reminder',
              message: `Reminder: you have an appointment with ${patient?.name || appointment.patient_id} scheduled for ${scheduledText}.`,
              actionUrl: `${getPublicAppUrl()}/doctor`,
              purpose: `appointment_reminder_${reminder.reminder_type || 'scheduled'}`,
              resourceType: 'appointment',
              resourceId: appointment.id,
            })
          : Promise.resolve({ sent: false, reason: 'Doctor record missing' }),
      ])
      const delivered = delivery.some((item) => item.sent)
      if (delivered) {
        await updateAdaptive('appointment_reminders', { is_sent: true, sent: true }, (query) => query.eq('id', reminder.id), { select: null, maybeSingle: false })
      }
      results.push({ reminderId: reminder.id, appointmentId: appointment.id, delivered, delivery })
    }

    res.json({
      processed: results.length,
      delivered: results.filter((item) => item.delivered).length,
      results,
      message: 'Due appointment email reminders processed.',
    })
  }



  app.get('/api/notifications/process-email-reminders', requireCronAuthorization, processDueAppointmentEmailReminders)
  app.post('/api/notifications/process-email-reminders', requireCronAuthorization, processDueAppointmentEmailReminders)

}
