// Live consultation start and end routes with pricing, splits and settlement.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import { getRequestSessionProof, verifyActorSessionProof } from '../auth/actor-session-proof.js'
import { getFairConsultationTokens } from '../../src/lib/consultationPricing.js'
import { calculateConsultationSplitNgn } from '../../src/lib/ngPricing.js'

export function registerConsultationRoutes(app, deps = {}) {
  const { calculateDirectConsultationProration, calculateFacilitySpecialtySplit, convertNgnToDoctorTokens, createConsultationProof, creditFacilityWallet, creditPatientTokens, debitFacilityWallet, deductPatientTokens, findPatientByIdentifier, generateId, getDoctorProfile, getFacilityById, getPatientTokenBalance, getPlatformBalances, getPublicAppUrl, hasFacilitySessionProof, insertAdaptive, prorateDirectHomeSplit, recordConsultationFinancials, sendUserNotificationEmail, supabase, updateAdaptive, updateDoctorEarnings, updatePlatformBalance, verifyConsultationProof, withTimeout } = deps

  app.post('/api/consultations/start', async (req, res) => {
    const { patientId, doctorId, channel, track, facilityId, durationMin } = req.body
    const allowedChannels = ['direct_home', 'facility_private', 'facility_phc']
    if (!patientId || !doctorId || !allowedChannels.includes(channel)) return res.status(400).json({ error: 'patientId, doctorId, and valid channel required' })
    if (channel === 'direct_home' && !verifyActorSessionProof(getRequestSessionProof(req), 'patient', patientId)) {
      return res.status(403).json({ error: 'A valid patient session is required to start a direct consultation' })
    }

    const [patientRecord, doctor] = await Promise.all([
      findPatientByIdentifier(patientId),
      getDoctorProfile(doctorId),
    ])
    if (!patientRecord) return res.status(404).json({ error: 'Patient not found' })
    if (!doctor) return res.status(404).json({ error: 'Doctor not found' })
    const resolvedDoctorId = String(doctor.id || doctorId)

    if (channel !== 'direct_home') {
      if (!facilityId) return res.status(400).json({ error: 'facilityId required' })
      if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })
      const facility = await getFacilityById(facilityId)
      if (!facility) return res.status(404).json({ error: 'Facility not found.' })
      if (facility.is_active === false) return res.status(403).json({ error: facility.suspension_reason || 'This facility is paused by platform admin pending review.' })
      if ((channel === 'facility_private' && facility.type !== 'private_clinic') ||
          (channel === 'facility_phc' && facility.type !== 'phc')) {
        return res.status(400).json({ error: 'Facility type mismatch' })
      }
      if (patientRecord.facility_id && String(patientRecord.facility_id) !== String(facilityId)) {
        return res.status(404).json({ error: 'Patient not found for this facility' })
      }
      if (!patientRecord.facility_id) {
        await supabase.from('patients').update({ facility_id: facilityId, facility_type: facility.type, registered_via: patientRecord.registered_via || 'facility' }).eq('id', patientRecord.id)
      }
    }

    const split = channel === 'direct_home'
      ? calculateConsultationSplitNgn({ channel, track: track || 'economy', durationMin: durationMin || 15 })
      : calculateFacilitySpecialtySplit({ channel, doctor, durationMin: durationMin || 15 })
    const id = generateId('cng')
    const now = new Date().toISOString()
    const consultation = {
      id, patient_id: patientRecord.id, doctor_id: resolvedDoctorId, facility_id: facilityId,
      channel: split.channel, track: split.track, duration_min: split.durationMin,
      blocks: split.blocks, total_ngn: split.total_ngn, status: 'in_progress',
      created_at: now
    }
    const consultationInsert = await withTimeout(
      insertAdaptive('consultations_ng', consultation),
      4000,
      { error: new Error('Consultation room creation timed out') }
    )
    if (consultationInsert.error) {
      return res.status(503).json({ error: 'Failed to create consultation room. Please retry.', details: consultationInsert.error.message })
    }

    let directHomeTokensCharged = 0
    if (channel === 'direct_home') {
      directHomeTokensCharged = getFairConsultationTokens(doctor, split.track === 'premium' ? 'premium' : 'basic')
      const charged = await deductPatientTokens(patientRecord.id, directHomeTokensCharged, `Direct ${split.track} consultation with Dr. ${doctor.name || doctorId}`)
      if (!charged) {
        await supabase.from('consultations_ng').update({ status: 'cancelled' }).eq('id', id)
        return res.status(402).json({
          ok: false,
          error: `Insufficient tokens. Required ${directHomeTokensCharged} tokens for this consultation.`,
          requiredTokens: directHomeTokensCharged,
          balanceTokens: await getPatientTokenBalance(patientRecord.id),
        })
      }
    }

    const financialsPromise = recordConsultationFinancials({
      consultationId: id,
      patientId: patientRecord.id,
      doctorId: resolvedDoctorId,
      facilityId,
      split,
      source: channel === 'direct_home' ? 'Direct live consultation' : 'Facility consultation',
      chargePatient: false,
      debitFacilityTopup: channel === 'facility_phc',
    })
    const financials = channel === 'direct_home'
      ? await withTimeout(financialsPromise, 2500, {
        ok: true,
        split,
        tokensCharged: 0,
        settlementPending: true,
      })
      : await financialsPromise
    if (!financials.ok) {
      await supabase.from('consultations_ng').update({ status: 'cancelled' }).eq('id', id)
      return res.status(402).json(financials)
    }
    if (directHomeTokensCharged > 0) {
      void updateAdaptive('consultations_ng', {
        patient_tokens_charged: directHomeTokensCharged,
      }, (query) => query.eq('id', id), { select: null, maybeSingle: false })
        .catch((error) => console.warn('Consultation token charge annotation skipped:', error.message))
    }

    void updateAdaptive('patients', {
      is_online: true,
      last_seen_at: now,
      updated_at: now,
    }, (query) => query.eq('id', patientRecord.id), { select: null, maybeSingle: false })
      .catch((error) => console.warn('Patient consultation heartbeat skipped:', error.message))

    const waitingSignal = {
      id: generateId('sig'),
      room_id: id,
      sender_id: String(patientRecord.id),
      sender_type: 'patient',
      type: 'join_request',
      payload: { source: 'consultation_start' },
      created_at: now,
    }
    void insertAdaptive('video_signals', waitingSignal)
      .then((result) => {
        if (result.error) console.warn('Consultation waiting signal skipped:', result.error.message)
      })
      .catch((error) => console.warn('Consultation waiting signal skipped:', error.message))

    void insertAdaptive('notifications', {
      id: generateId('notif'),
      user_id: resolvedDoctorId,
      user_type: 'doctor',
      notification_type: 'consultation_started',
      type: 'consultation',
      title: channel === 'direct_home' ? 'Patient started a live consultation' : 'Facility consultation started',
      message: `${patientRecord?.name || 'A patient'} is waiting in consultation ${id}.`,
      related_resource_type: 'consultation',
      related_resource_id: id,
      is_read: false,
      notification_channels: ['in_app', 'email'],
      created_at: now,
    })
      .then((result) => {
        if (result.error) console.warn('Consultation doctor notification skipped:', result.error.message)
      })
      .catch((error) => console.warn('Consultation doctor notification skipped:', error.message))

    const emailDelivery = await sendUserNotificationEmail({
      userId: resolvedDoctorId,
      userType: 'doctor',
      email: doctor.email,
      name: doctor.name,
      subject: channel === 'direct_home' ? 'Patient waiting for GlobalDoc consultation' : 'Facility consultation started',
      message: `${patientRecord?.name || 'A patient'} is waiting in consultation ${id}.`,
      actionUrl: `${getPublicAppUrl()}/doctor`,
      purpose: 'consultation_started',
      resourceType: 'consultation',
      resourceId: id,
    })

    res.status(201).json({
      consultation: {
        ...consultation,
        action_proof: createConsultationProof(id, 'patient', patientRecord.id),
        patient_tokens_charged: directHomeTokensCharged || financials.tokensCharged,
        total_ngn: financials.split?.total_ngn ?? split.total_ngn,
      },
      split: financials.split || split,
      tokensCharged: directHomeTokensCharged || financials.tokensCharged,
      settlementPending: Boolean(financials.settlementPending),
      emailDelivery,
    })
  })

  app.post('/api/consultations/end', async (req, res) => {
    const { consultationId, durationMin } = req.body
    if (!consultationId) return res.status(400).json({ error: 'consultationId required' })

    const { data: consultation } = await supabase.from('consultations_ng').select('*').eq('id', consultationId).maybeSingle()
    if (!consultation) return res.status(404).json({ error: 'Consultation not found' })

    const actorDoctorId = String(req.body?.doctorId || '').trim()
    const actorPatientId = String(req.body?.patientId || '').trim()
    const actionProof = String(req.body?.actionProof || '').trim()
    const actorIsDoctor = actorDoctorId
      && actorDoctorId === String(consultation.doctor_id || '')
      && verifyConsultationProof(actionProof, consultationId, 'doctor', actorDoctorId)
    const actorIsPatient = actorPatientId
      && actorPatientId === String(consultation.patient_id || '')
      && verifyConsultationProof(actionProof, consultationId, 'patient', actorPatientId)
    let actorIsFacility = false

    if (consultation.facility_id) {
      actorIsFacility = hasFacilitySessionProof(req, consultation.facility_id)
    }
    if (!actorIsDoctor && !actorIsPatient && !actorIsFacility) {
      return res.status(403).json({ error: 'Patient, doctor, or facility credentials are required to complete this consultation' })
    }
    if (consultation.status === 'completed') {
      return res.json({ consultation, ratingRequired: true, message: 'Consultation was already completed' })
    }

    const finalDurationMin = durationMin || consultation.duration_min
    const doctor = await getDoctorProfile(consultation.doctor_id)
    const split = consultation.channel === 'direct_home'
      ? calculateConsultationSplitNgn({
          channel: consultation.channel,
          track: consultation.track,
          durationMin: finalDurationMin
        })
      : calculateFacilitySpecialtySplit({
          channel: consultation.channel,
          doctor,
          durationMin: finalDurationMin
        })

    const { data: existingSplit } = await supabase
      .from('revenue_splits_ng')
      .select('*')
      .eq('consultation_id', consultationId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    let effectiveSplit = split
    let tokenProration = null
    if (String(consultation.channel || '') === 'direct_home') {
      const reservedTokens = Number(consultation.patient_tokens_charged || getFairConsultationTokens(doctor, consultation.track === 'premium' ? 'premium' : 'basic'))
      tokenProration = calculateDirectConsultationProration({
        consultation,
        reservedTokens,
        requestedDurationMin: durationMin,
      })
      effectiveSplit = prorateDirectHomeSplit(existingSplit || split, tokenProration.ratio, tokenProration.billableMinutes)
      if (tokenProration.refundTokens > 0 && consultation.patient_id) {
        await creditPatientTokens(
          consultation.patient_id,
          tokenProration.refundTokens,
          `Automatic refund: ${tokenProration.plannedMinutes - tokenProration.billableMinutes} unused consultation minute(s)`,
          {
            transactionType: 'refund',
            reference: `consult-refund-${consultationId}`,
            metadata: {
              consultationId,
              reservedTokens: tokenProration.reservedTokens,
              finalTokens: tokenProration.finalTokens,
              refundTokens: tokenProration.refundTokens,
              billableMinutes: tokenProration.billableMinutes,
              plannedMinutes: tokenProration.plannedMinutes,
            },
          }
        )
      }
      if (existingSplit) {
        const doctorDeltaNgn = Math.max(0, Number(existingSplit.doctor_ngn || 0) - Number(effectiveSplit.doctor_ngn || 0))
        const platformDeltaNgn = Math.max(0, Number(existingSplit.platform_ngn || 0) - Number(effectiveSplit.platform_ngn || 0))
        const dataDeltaNgn = Math.max(0, Number(existingSplit.data_fee_ngn || 0) - Number(effectiveSplit.data_fee_ngn || 0))
        if (doctorDeltaNgn > 0) await updateDoctorEarnings(consultation.doctor_id, -(await convertNgnToDoctorTokens(doctorDeltaNgn)))
        if (platformDeltaNgn > 0 || dataDeltaNgn > 0) await updatePlatformBalance(-platformDeltaNgn, -dataDeltaNgn)
        await updateAdaptive('revenue_splits_ng', {
          total_ngn: effectiveSplit.total_ngn,
          doctor_ngn: effectiveSplit.doctor_ngn,
          platform_ngn: effectiveSplit.platform_ngn,
          facility_ngn: effectiveSplit.facility_ngn || 0,
          data_fee_ngn: effectiveSplit.data_fee_ngn || 0,
          patient_copay_ngn: effectiveSplit.patient_copay_ngn || 0,
          facility_topup_ngn: effectiveSplit.facility_topup_ngn || 0,
        }, (query) => query.eq('id', existingSplit.id), { select: null, maybeSingle: false })
        Object.assign(existingSplit, effectiveSplit)
      }
    }

    if (!existingSplit && effectiveSplit.channel === 'facility_phc' && consultation.facility_id) {
      const debitResult = await debitFacilityWallet(consultation.facility_id, effectiveSplit.facility_topup_ngn, {
        reason: 'PHC consult topup funding',
        ref_type: 'consultation',
        ref_id: consultationId
      })
      if (!debitResult.ok) {
        return res.status(400).json({
          error: 'PHC wallet insufficient balance for topup',
          balance_ngn: debitResult.balance_ngn,
          required_ngn: debitResult.required_ngn
        })
      }
    }

    if (!existingSplit && consultation.facility_id && effectiveSplit.facility_ngn > 0) {
      await creditFacilityWallet(consultation.facility_id, effectiveSplit.facility_ngn, {
        reason: 'Facility share from consultation',
        ref_type: 'consultation', ref_id: consultationId
      })
    }

    if (!existingSplit && effectiveSplit.doctor_ngn > 0) {
      await updateDoctorEarnings(consultation.doctor_id, await convertNgnToDoctorTokens(effectiveSplit.doctor_ngn))
    }

    const platformDelta = effectiveSplit.platform_ngn || 0
    const dataDelta = effectiveSplit.data_fee_ngn || 0
    if (!existingSplit) await updatePlatformBalance(platformDelta, dataDelta)

    const revenueSplit = existingSplit || {
      id: generateId('rsng'),
      consultation_id: consultationId,
      channel: effectiveSplit.channel, track: effectiveSplit.track,
      total_ngn: effectiveSplit.total_ngn, doctor_ngn: effectiveSplit.doctor_ngn, platform_ngn: effectiveSplit.platform_ngn,
      facility_ngn: effectiveSplit.facility_ngn || 0, data_fee_ngn: effectiveSplit.data_fee_ngn || 0,
      patient_copay_ngn: effectiveSplit.patient_copay_ngn || 0, facility_topup_ngn: effectiveSplit.facility_topup_ngn || 0,
      created_at: new Date().toISOString()
    }
    if (!existingSplit) await supabase.from('revenue_splits_ng').insert(revenueSplit)

    await updateAdaptive('consultations_ng', {
      status: 'completed',
      duration_min: effectiveSplit.durationMin,
      blocks: effectiveSplit.blocks,
      total_ngn: effectiveSplit.total_ngn,
      patient_tokens_charged: tokenProration ? tokenProration.finalTokens : consultation.patient_tokens_charged,
      patient_tokens_refunded: tokenProration ? tokenProration.refundTokens : null,
      completed_at: new Date().toISOString(),
    }, (query) => query.eq('id', consultationId), { select: null, maybeSingle: false })

    const completedAt = new Date().toISOString()
    await Promise.all([
      insertAdaptive('notifications', {
        id: generateId('notif'),
        user_id: consultation.patient_id,
        user_type: 'patient',
        title: 'Please rate your doctor',
        message: 'Your consultation is complete. Rate your doctor to help other patients and improve care.',
        type: 'rating_required',
        notification_type: 'rating_required',
        related_resource_type: 'consultation',
        related_resource_id: consultationId,
        is_read: false,
        notification_channels: ['in_app'],
        created_at: completedAt,
      }),
      insertAdaptive('notifications', {
        id: generateId('notif'),
        user_id: consultation.doctor_id,
        user_type: 'doctor',
        title: 'Ask your patient for a rating',
        message: 'This consultation is complete. Please remind the patient to rate their care experience.',
        type: 'rating_reminder',
        notification_type: 'rating_reminder',
        related_resource_type: 'consultation',
        related_resource_id: consultationId,
        is_read: false,
        notification_channels: ['in_app'],
        created_at: completedAt,
      }),
    ])

    const currentBalances = await getPlatformBalances()
    res.json({
      consultation: {
        ...consultation,
        status: 'completed',
        ...effectiveSplit,
        patient_tokens_charged: tokenProration ? tokenProration.finalTokens : consultation.patient_tokens_charged,
        patient_tokens_refunded: tokenProration ? tokenProration.refundTokens : 0,
        billable_minutes: tokenProration ? tokenProration.billableMinutes : effectiveSplit.durationMin,
      },
      split: revenueSplit,
      ledgers: { platformBalanceNgn: currentBalances.platformBalanceNgn, dataFundBalanceNgn: currentBalances.dataFundBalanceNgn },
      ratingRequired: true,
      message: 'Consultation completed and split recorded. Please ask the patient to rate their care experience.'
    })
  })

  // ---------- FACILITY REFERRALS ----------

}
