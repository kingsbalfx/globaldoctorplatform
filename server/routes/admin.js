// Platform administration routes for payouts, doctors, reviews, referrals, facilities, files and patients.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.

export function registerAdminRoutes(app, deps = {}) {
  const { buildDoctorConsultationPrice, creditFacilityWallet, DOCTOR_ONLINE_WINDOW_MS, findPatientByIdentifier, generateId, getOrCreateFacilityWallet, getPublicAppUrl, insertAdaptive, insertOneReturningAdaptive, isMissingColumnError, isPlatformAdminRequest, normalizeDoctorPayload, recordAuditLog, sanitizeDoctorForResponse, sanitizePatientForResponse, sendDoctorApprovalEmail, sendUserNotificationEmail, supabase, updateAdaptive, updateDoctorEarnings } = deps

  app.get('/api/admin/payouts', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const status = String(req.query.status || '').trim().toLowerCase()
    let query = supabase.from('payouts').select('*').order('created_at', { ascending: false }).limit(300)
    if (status && status !== 'all') query = query.eq('status', status)
    const { data: payouts, error } = await query
    if (error) return res.status(500).json({ error: error.message })

    const doctorIds = [...new Set((payouts || []).map((item) => item.doctor_id).filter(Boolean).map(String))]
    let doctorsById = new Map()
    if (doctorIds.length > 0) {
      const { data: doctors } = await supabase
        .from('doctors')
        .select('id,email,name,specialty,payout_method,currency,bank_code,bank_account,mobile_money_operator,mobile_money_number')
        .in('id', doctorIds)
      doctorsById = new Map((doctors || []).map((doctor) => [String(doctor.id), sanitizeDoctorForResponse(doctor)]))
    }

    res.json({
      payouts: (payouts || []).map((payout) => ({
        ...payout,
        doctor: doctorsById.get(String(payout.doctor_id)) || null,
      })),
    })
  })

  app.get('/api/admin/overview', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })

    const now = new Date()
    const startOfDay = new Date(now)
    startOfDay.setHours(0, 0, 0, 0)
    const startOfWeek = new Date(now)
    startOfWeek.setDate(now.getDate() - 7)
    const doctorActiveSince = new Date(Date.now() - DOCTOR_ONLINE_WINDOW_MS).toISOString()

    const countRows = async (table, apply = (query) => query) => {
      try {
        const query = apply(supabase.from(table).select('id', { count: 'exact', head: true }))
        const { count, error } = await query
        if (error) return 0
        return count || 0
      } catch {
        return 0
      }
    }

    const [
      patientsTotal,
      patientsToday,
      patientsWeek,
      patientsOnline,
      doctorProfilesTotal,
      doctorAccountsTotal,
      doctorsVerified,
      doctorsPending,
      doctorsOnline,
      doctorsPaused,
      facilitiesTotal,
      facilitiesActive,
      facilitiesPaused,
      consultationsTotal,
      consultationsToday,
      consultationsWeek,
      appointmentsTotal,
      paymentsTotal,
      successfulPayments,
      pendingPayments,
      failedPayments,
      payoutsPending,
      payoutsPaid,
      payoutsRejected,
      specialtyReferrals,
      facilityReferrals,
      appointmentsScheduled,
      appointmentsCompleted,
      consultationsCompleted,
      consultationsInProgress,
      prescriptionsTotal,
      labOrdersTotal,
      vitalRequestsTotal,
      adminsTotal,
      auditCount,
    ] = await Promise.all([
      countRows('patients'),
      countRows('patients', (query) => query.gte('created_at', startOfDay.toISOString())),
      countRows('patients', (query) => query.gte('created_at', startOfWeek.toISOString())),
      countRows('patients', (query) => query.eq('is_online', true)),
      countRows('doctors'),
      countRows('doctors_auth'),
      countRows('doctors', (query) => query.eq('verified', true).eq('license_verified', true)),
      countRows('doctors_auth', (query) => query.eq('verified', false)),
      countRows('doctors', (query) => query.eq('is_online', true).gte('updated_at', doctorActiveSince)),
      countRows('doctors', (query) => query.in('account_status', ['paused', 'stopped'])),
      countRows('facilities'),
      countRows('facilities', (query) => query.eq('is_active', true)),
      countRows('facilities', (query) => query.eq('is_active', false)),
      countRows('consultations_ng'),
      countRows('consultations_ng', (query) => query.gte('created_at', startOfDay.toISOString())),
      countRows('consultations_ng', (query) => query.gte('created_at', startOfWeek.toISOString())),
      countRows('appointments'),
      countRows('payments'),
      countRows('payments', (query) => query.in('status', ['success', 'successful', 'completed', 'paid'])),
      countRows('payments', (query) => query.eq('status', 'pending')),
      countRows('payments', (query) => query.in('status', ['failed', 'cancelled', 'rejected'])),
      countRows('payouts', (query) => query.eq('status', 'pending')),
      countRows('payouts', (query) => query.in('status', ['paid', 'completed'])),
      countRows('payouts', (query) => query.in('status', ['rejected', 'failed'])),
      countRows('specialty_referrals'),
      countRows('facility_referrals'),
      countRows('appointments', (query) => query.eq('status', 'scheduled')),
      countRows('appointments', (query) => query.in('status', ['completed', 'done'])),
      countRows('consultations_ng', (query) => query.eq('status', 'completed')),
      countRows('consultations_ng', (query) => query.in('status', ['in_progress', 'active'])),
      countRows('prescriptions'),
      countRows('lab_orders'),
      countRows('vital_parameter_requests'),
      countRows('admins'),
      countRows('audit_logs'),
    ])

    const [{ data: recentAuditLogs }, { data: recentConsultations }, { data: recentPayments }, { data: paymentRows }, { data: revenueRows }] = await Promise.all([
      supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(8),
      supabase.from('consultations_ng').select('id,patient_id,doctor_id,channel,track,status,total_ngn,created_at').order('created_at', { ascending: false }).limit(8),
      supabase.from('payments').select('id,patient_id,doctor_id,amount,currency,type,payment_type,status,created_at').order('created_at', { ascending: false }).limit(8),
      supabase.from('payments').select('amount,currency,status').limit(5000),
      supabase.from('revenue_splits_ng').select('total_ngn,doctor_ngn,platform_ngn,facility_ngn,data_fee_ngn').limit(5000),
    ])

    const paymentSummary = (paymentRows || []).reduce((summary, payment) => {
      const currency = String(payment.currency || 'NGN').toUpperCase()
      const amount = Number(payment.amount || 0)
      if (!Number.isFinite(amount)) return summary
      summary.byCurrency[currency] = (summary.byCurrency[currency] || 0) + amount
      if (['success', 'successful', 'completed', 'paid'].includes(String(payment.status || '').toLowerCase())) {
        summary.successByCurrency[currency] = (summary.successByCurrency[currency] || 0) + amount
      }
      return summary
    }, { byCurrency: {}, successByCurrency: {} })

    const revenueSummary = (revenueRows || []).reduce((summary, row) => ({
      totalNgn: summary.totalNgn + Number(row.total_ngn || 0),
      doctorNgn: summary.doctorNgn + Number(row.doctor_ngn || 0),
      platformNgn: summary.platformNgn + Number(row.platform_ngn || 0),
      facilityNgn: summary.facilityNgn + Number(row.facility_ngn || 0),
      dataFeeNgn: summary.dataFeeNgn + Number(row.data_fee_ngn || 0),
    }), { totalNgn: 0, doctorNgn: 0, platformNgn: 0, facilityNgn: 0, dataFeeNgn: 0 })

    const doctorsTotal = doctorAccountsTotal || doctorProfilesTotal

    res.json({
      overview: {
        users: {
          total: patientsTotal + doctorsTotal + facilitiesTotal,
          patients: patientsTotal,
          doctors: doctorsTotal,
          facilities: facilitiesTotal,
          admins: adminsTotal,
          onlinePatients: patientsOnline,
          onlineDoctors: doctorsOnline,
        },
        doctors: {
          total: doctorsTotal,
          profiles: doctorProfilesTotal,
          accounts: doctorAccountsTotal,
          verified: doctorsVerified,
          pending: doctorsPending,
          online: doctorsOnline,
          paused: doctorsPaused,
        },
        facilities: {
          total: facilitiesTotal,
          active: facilitiesActive,
          paused: facilitiesPaused,
        },
        patients: {
          total: patientsTotal,
          today: patientsToday,
          thisWeek: patientsWeek,
          online: patientsOnline,
        },
        activity: {
          consultations: consultationsTotal,
          consultationsToday,
          consultationsThisWeek: consultationsWeek,
          consultationsCompleted,
          consultationsInProgress,
          appointments: appointmentsTotal,
          appointmentsScheduled,
          appointmentsCompleted,
          payments: paymentsTotal,
          successfulPayments,
          pendingPayments,
          failedPayments,
          pendingPayouts: payoutsPending,
          paidPayouts: payoutsPaid,
          rejectedPayouts: payoutsRejected,
          referrals: specialtyReferrals + facilityReferrals,
          specialtyReferrals,
          facilityReferrals,
          prescriptions: prescriptionsTotal,
          labOrders: labOrdersTotal,
          vitalRequests: vitalRequestsTotal,
          auditLogs: auditCount,
        },
        finance: {
          paymentsByCurrency: paymentSummary.byCurrency,
          successfulPaymentsByCurrency: paymentSummary.successByCurrency,
          revenueNgn: revenueSummary,
        },
        recent: {
          auditLogs: recentAuditLogs || [],
          consultations: recentConsultations || [],
          payments: recentPayments || [],
        },
        generatedAt: now.toISOString(),
      },
    })
  })

  app.patch('/api/admin/payouts/:payoutId/status', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })

    const allowedStatuses = new Set(['pending', 'processing', 'paid', 'completed', 'rejected', 'failed'])
    const status = String(req.body?.status || '').trim().toLowerCase()
    if (!allowedStatuses.has(status)) return res.status(400).json({ error: 'Invalid payout status' })

    const { data: payout, error: fetchError } = await supabase
      .from('payouts')
      .select('*')
      .eq('id', req.params.payoutId)
      .maybeSingle()
    if (fetchError) return res.status(500).json({ error: fetchError.message })
    if (!payout) return res.status(404).json({ error: 'Payout request not found' })

    const previousStatus = String(payout.status || 'pending').toLowerCase()
    const shouldRefund = ['rejected', 'failed'].includes(status) && ['pending', 'processing'].includes(previousStatus)
    if (shouldRefund && payout.doctor_id) {
      await updateDoctorEarnings(String(payout.doctor_id), Number(payout.amount_tokens || 0))
    }

    const nowIso = new Date().toISOString()
    const updates = {
      status,
      provider_reference: req.body?.providerReference ? String(req.body.providerReference).trim() : payout.provider_reference || null,
      admin_note: req.body?.note ? String(req.body.note).trim() : payout.admin_note || null,
      paid_at: ['paid', 'completed'].includes(status) ? nowIso : payout.paid_at || null,
      updated_at: nowIso,
    }

    const update = await updateAdaptive(
      'payouts',
      updates,
      (query) => query.eq('id', req.params.payoutId),
    )
    if (update.error) {
      if (shouldRefund && payout.doctor_id) {
        await updateDoctorEarnings(String(payout.doctor_id), -Number(payout.amount_tokens || 0))
      }
      return res.status(500).json({ error: update.error.message })
    }

    await recordAuditLog(req, {
      action: 'payout.status.update',
      resourceType: 'payout',
      resourceId: req.params.payoutId,
      changes: { previousStatus, status, refundedTokens: shouldRefund ? Number(payout.amount_tokens || 0) : 0 },
    })

    res.json({
      payout: update.data || { ...payout, ...updates },
      message: shouldRefund
        ? `Payout marked ${status}. ${Number(payout.amount_tokens || 0)} tokens returned to the doctor.`
        : `Payout marked ${status}.`,
    })
  })

  // ---------- SETTINGS ----------

  app.get('/api/admin/doctors', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { data: authRows, error: authError } = await supabase.from('doctors_auth').select('*').order('created_at', { ascending: false })
    if (authError) return res.status(500).json({ error: authError.message })
    const { data: profiles, error: profileError } = await supabase.from('doctors').select('*')
    if (profileError) return res.status(500).json({ error: profileError.message })
    const profileById = new Map((profiles || []).map((item) => [String(item.id), item]))
    const doctors = (authRows || []).map((row) => {
      const profileId = String(row.id)
      return sanitizeDoctorForResponse({ ...profileById.get(profileId), ...row, id: profileId })
    })
    res.json({ doctors })
  })

  app.post('/api/admin/doctors', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const payload = normalizeDoctorPayload(req.body)
    if (!payload.email || !payload.password || !payload.name || !payload.specialty || !payload.location || !payload.licenseNumber || !payload.signatureDataUrl || !payload.passportDataUrl) {
      return res.status(400).json({ error: 'Email, password, name, specialty, country, license number, signature, and passport photo are required' })
    }
    const { data: existing } = await supabase.from('doctors_auth').select('id').eq('email', payload.email).maybeSingle()
    if (existing) return res.status(409).json({ error: 'A doctor already exists with this email' })

    const authRow = {
      email: payload.email,
      password: payload.password,
      name: payload.name,
      phone: payload.phone || null,
      specialty: payload.specialty,
      location: payload.location,
      license_number: payload.licenseNumber,
      signature_data_url: payload.signatureDataUrl || null,
      passport_data_url: payload.passportDataUrl || null,
      gender: payload.gender || null,
      profile_photo_url: payload.profilePhotoUrl || payload.passportDataUrl || null,
      verified: true,
      account_status: 'active',
      suspension_reason: null,
      created_at: new Date().toISOString(),
    }
    const { data: insertedAuthRow, error: authInsertError } = await insertOneReturningAdaptive('doctors_auth', authRow)
    if (authInsertError) return res.status(500).json({ error: authInsertError.message })
    const profileId = String(insertedAuthRow.id)

    const doctor = {
      id: profileId, name: payload.name, phone: payload.phone || null, specialty: payload.specialty, location: payload.location, languages: payload.languages,
      rating: 0, rating_count: 0, availability: 'Available upon request', verified: true, is_online: false,
      fee: payload.consultationFee, consultation_fee: payload.consultationFee,
      price: buildDoctorConsultationPrice(payload.specialty, payload.consultationFee),
      license_number: payload.licenseNumber, license_issuer: payload.licenseIssuer || null,
      license_expiry: payload.licenseExpiry || null, bank_code: payload.bankCode || null, bank_account: payload.bankAccount || null,
      currency: payload.currency || null, payout_method: payload.payoutMethod,
      mobile_money_operator: payload.mobileMoneyOperator || null, mobile_money_number: payload.mobileMoneyNumber || null,
      signature_data_url: payload.signatureDataUrl || null,
      passport_data_url: payload.passportDataUrl || null,
      gender: payload.gender || null,
      profile_photo_url: payload.profilePhotoUrl || payload.passportDataUrl || null,
      license_verified: true,
      account_status: 'active',
      suspension_reason: null,
      created_at: new Date().toISOString()
    }
    let { error: profileInsertError } = await insertAdaptive('doctors', doctor)
    if (profileInsertError) return res.status(500).json({ error: profileInsertError.message })
    const emailResult = await sendDoctorApprovalEmail(insertedAuthRow).catch((error) => ({ sent: false, reason: error.message }))
    await recordAuditLog(req, {
      action: 'doctor.admin.create',
      resourceType: 'doctor',
      resourceId: profileId,
      changes: { email: payload.email, specialty: payload.specialty },
    })
    res.status(201).json({ doctor: sanitizeDoctorForResponse({ ...doctor, ...insertedAuthRow, id: profileId }), email: emailResult, message: 'Doctor added and approved' })
  })

  app.delete('/api/admin/doctors/:doctorId', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    await supabase.from('doctors').delete().eq('id', String(req.params.doctorId))
    await supabase.from('doctors_auth').delete().eq('id', req.params.doctorId)
    await recordAuditLog(req, {
      action: 'doctor.delete',
      resourceType: 'doctor',
      resourceId: req.params.doctorId,
    })
    res.json({ message: 'Doctor deleted' })
  })

  app.patch('/api/admin/doctors/:doctorId', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const payload = normalizeDoctorPayload(req.body)
    if (!payload.name || !payload.specialty || !payload.location || !payload.licenseNumber) {
      return res.status(400).json({ error: 'Name, specialty, location, and license number are required' })
    }
    const authUpdates = {
      name: payload.name,
      phone: payload.phone || null,
      specialty: payload.specialty,
      location: payload.location,
      license_number: payload.licenseNumber,
    }
    if (payload.email) authUpdates.email = payload.email
    if (payload.password) authUpdates.password = payload.password
    if (payload.signatureDataUrl) authUpdates.signature_data_url = payload.signatureDataUrl
    if (payload.passportDataUrl) authUpdates.passport_data_url = payload.passportDataUrl
    if (payload.gender) authUpdates.gender = payload.gender
    if (payload.profilePhotoUrl) authUpdates.profile_photo_url = payload.profilePhotoUrl
    const profileUpdates = {
      name: payload.name,
      phone: payload.phone || null,
      specialty: payload.specialty,
      location: payload.location,
      languages: payload.languages,
      fee: payload.consultationFee,
      consultation_fee: payload.consultationFee,
      price: buildDoctorConsultationPrice(payload.specialty, payload.consultationFee),
      license_number: payload.licenseNumber,
      license_issuer: payload.licenseIssuer || null,
      license_expiry: payload.licenseExpiry || null,
      bank_code: payload.bankCode || null,
      bank_account: payload.bankAccount || null,
      currency: payload.currency || null,
      payout_method: payload.payoutMethod,
      mobile_money_operator: payload.mobileMoneyOperator || null,
      mobile_money_number: payload.mobileMoneyNumber || null,
      gender: payload.gender || null,
      profile_photo_url: payload.profilePhotoUrl || payload.passportDataUrl || null,
    }
    if (payload.signatureDataUrl) profileUpdates.signature_data_url = payload.signatureDataUrl
    if (payload.passportDataUrl) profileUpdates.passport_data_url = payload.passportDataUrl
    const { data: authRow, error: authError } = await updateAdaptive('doctors_auth', authUpdates, (query) => query.eq('id', req.params.doctorId))
    if (authError) return res.status(500).json({ error: authError.message })
    let { data: profile, error: profileError } = await updateAdaptive('doctors', profileUpdates, (query) => query.eq('id', String(req.params.doctorId)))
    if (profileError) return res.status(500).json({ error: profileError.message })
    await recordAuditLog(req, {
      action: 'doctor.update',
      resourceType: 'doctor',
      resourceId: req.params.doctorId,
      changes: { email: payload.email, specialty: payload.specialty },
    })
    res.json({ doctor: sanitizeDoctorForResponse({ ...profile, ...authRow, id: String(req.params.doctorId) }), message: 'Doctor updated' })
  })

  app.patch('/api/admin/doctors/:doctorId/verify', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const approvedAt = new Date().toISOString()
    const { data: authRow, error: authError } = await supabase
      .from('doctors_auth')
      .update({ verified: true })
      .eq('id', req.params.doctorId)
      .select('*')
      .maybeSingle()
    if (authError) return res.status(500).json({ error: authError.message })
    let { data: profile, error: profileError } = await supabase
      .from('doctors')
      .update({ verified: true, license_verified: true, is_online: false })
      .eq('id', String(req.params.doctorId))
      .select('*')
      .maybeSingle()
    if (profileError) return res.status(500).json({ error: profileError.message })
    if (authRow && !profile) {
      const createdProfile = {
        id: String(req.params.doctorId),
        email: authRow.email,
        name: authRow.name,
        specialty: authRow.specialty || 'General Practitioner',
        location: authRow.location || 'Nigeria',
        languages: ['English'],
        verified: true,
        license_verified: true,
        is_online: false,
        license_number: authRow.license_number,
        signature_data_url: authRow.signature_data_url || null,
        passport_data_url: authRow.passport_data_url || null,
        created_at: new Date().toISOString(),
      }
      const insert = await insertAdaptive('doctors', createdProfile)
      if (insert.error) return res.status(500).json({ error: insert.error.message })
      profile = createdProfile
    }
    if (!authRow && !profile) return res.status(404).json({ error: 'Doctor not found' })
    const doctor = sanitizeDoctorForResponse({ ...profile, ...authRow, id: String(req.params.doctorId), approved_at: approvedAt })
    const emailResult = await sendDoctorApprovalEmail(doctor).catch((error) => ({ sent: false, reason: error.message }))
    await recordAuditLog(req, {
      action: 'doctor.approve',
      resourceType: 'doctor',
      resourceId: req.params.doctorId,
    })
    res.json({ doctor, email: emailResult, message: 'Doctor approved and access granted' })
  })

  app.patch('/api/admin/doctors/:doctorId/account-status', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const status = String(req.body?.status || '').trim().toLowerCase()
    if (!['active', 'paused', 'stopped'].includes(status)) return res.status(400).json({ error: 'status must be active, paused, or stopped' })
    const reason = String(req.body?.reason || '').trim()
    const updates = {
      account_status: status,
      suspension_reason: status === 'active' ? null : reason || 'Account paused by platform admin pending review.',
      is_online: status === 'active' ? false : false,
    }
    const authUpdates = {
      account_status: status,
      suspension_reason: updates.suspension_reason,
    }
    const [{ data: profile, error: profileError }, { data: authRow, error: authError }] = await Promise.all([
      updateAdaptive('doctors', updates, (query) => query.eq('id', String(req.params.doctorId))),
      updateAdaptive('doctors_auth', authUpdates, (query) => query.eq('id', req.params.doctorId)),
    ])
    if (profileError && !isMissingColumnError(profileError)) return res.status(500).json({ error: profileError.message })
    if (authError && !isMissingColumnError(authError)) console.warn('doctors_auth status update skipped:', authError.message)
    if (!profile && !authRow) return res.status(404).json({ error: 'Doctor not found' })
    await recordAuditLog(req, {
      action: status === 'active' ? 'doctor.resume' : 'doctor.pause',
      resourceType: 'doctor',
      resourceId: req.params.doctorId,
      changes: { status, reason },
    })
    const doctorRecord = { ...profile, ...authRow, id: String(req.params.doctorId), account_status: status, suspension_reason: updates.suspension_reason }
    const emailDelivery = await sendUserNotificationEmail({
      userId: doctorRecord.id,
      userType: 'doctor',
      email: doctorRecord.email,
      name: doctorRecord.name,
      subject: status === 'active' ? 'Your GlobalDoc doctor account is active' : 'GlobalDoc doctor account status update',
      message: status === 'active'
        ? 'Your doctor account has been resumed. You can sign in and continue using the doctor portal.'
        : `Your doctor account is currently ${status}. Reason: ${updates.suspension_reason}`,
      actionUrl: `${getPublicAppUrl()}/doctor`,
      purpose: 'doctor_account_status',
      resourceType: 'doctor',
      resourceId: doctorRecord.id,
    })
    res.json({
      doctor: sanitizeDoctorForResponse(doctorRecord),
      emailDelivery,
      message: status === 'active' ? 'Doctor resumed.' : 'Doctor paused.',
    })
  })

  // ---------- ADMIN: REVIEWS ----------
  app.get('/api/admin/reviews', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { data: reviews, error } = await supabase.from('reviews').select('*, doctors(name, specialty)')
    if (error) return res.status(500).json({ error: error.message })
    const enriched = reviews.map(r => ({
      ...r,
      doctor_name: r.doctors?.name,
      doctor_specialty: r.doctors?.specialty
    }))
    res.json({ reviews: enriched, total: enriched.length })
  })

  app.patch('/api/admin/reviews/:reviewId/verify', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    await supabase.from('reviews').update({ verified: true }).eq('id', req.params.reviewId)
    res.json({ message: 'Review verified' })
  })

  app.patch('/api/admin/reviews/:reviewId/reject', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    await supabase.from('reviews').delete().eq('id', req.params.reviewId)
    res.json({ message: 'Review rejected' })
  })


  app.post('/api/admin/referrals', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    req.url = '/api/referrals/specialty/create'
    app.handle(req, res)
  })

  app.get('/api/admin/referrals', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { data } = await supabase.from('specialty_referrals').select('*').order('created_at', { ascending: false }).limit(500)
    res.json({ referrals: data || [] })
  })

  // ---------- ADMIN: FILES ----------
  app.post('/api/admin/files/upload', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const files = Array.isArray(req.body?.files) ? req.body.files : req.body?.file ? [req.body.file] : []
    if (files.length === 0) return res.status(400).json({ error: 'No files supplied. Send JSON with files: [{ name, mimeType, size, contentBase64 }].' })
    const now = new Date().toISOString()
    const rows = files.map((file) => ({
      id: generateId('afile'),
      name: String(file.name || file.fileName || 'Uploaded file').trim(),
      file_name: String(file.fileName || file.name || 'Uploaded file').trim(),
      file_type: String(file.fileType || file.type || file.mimeType || '').trim(),
      mime_type: String(file.mimeType || file.type || '').trim(),
      file_size: String(file.size || file.fileSize || ''),
      content_base64: String(file.contentBase64 || file.content_base64 || ''),
      url: file.url ? String(file.url) : null,
      uploaded_by: String(req.headers['x-admin-email'] || req.body?.uploadedBy || ''),
      uploaded_at: now,
      created_at: now,
      updated_at: now,
    })).filter((file) => file.content_base64 || file.url)
    if (rows.length === 0) return res.status(400).json({ error: 'Each file needs contentBase64 or url.' })
    const insert = await insertAdaptive('admin_files', rows)
    if (insert.error) return res.status(500).json({ error: insert.error.message })
    const responseFiles = rows.map((file) => ({
      id: file.id,
      name: file.name,
      size: file.file_size,
      type: file.mime_type || file.file_type,
      uploadedAt: file.uploaded_at,
      url: file.url,
    }))
    res.status(201).json({ files: responseFiles, message: 'Files uploaded' })
  })

  app.get('/api/admin/files', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { data, error } = await supabase
      .from('admin_files')
      .select('*')
      .order('uploaded_at', { ascending: false })
      .limit(300)
    if (error) return res.status(500).json({ error: error.message })
    const files = (data || []).map((file) => ({
      id: file.id,
      name: file.name || file.file_name,
      size: file.file_size,
      type: file.mime_type || file.file_type || '',
      uploadedAt: file.uploaded_at || file.created_at,
      url: file.url,
    }))
    res.json({ files, total: files.length })
  })

  app.delete('/api/admin/files/:fileId', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { error } = await supabase.from('admin_files').delete().eq('id', req.params.fileId)
    if (error) return res.status(500).json({ error: error.message })
    res.json({ message: 'File deleted' })
  })

  // ---------- ADMIN: PATIENTS ----------
  app.get('/api/admin/patients', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { data } = await supabase.from('patients').select('*')
    res.json({ patients: data || [], total: data?.length || 0 })
  })

  app.get('/api/admin/patients/:patientId', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const patient = await findPatientByIdentifier(req.params.patientId)
    if (!patient) return res.status(404).json({ error: 'Patient not found' })
    res.json({ patient: sanitizePatientForResponse(patient) })
  })

  // ---------- PATIENT RECORD AGGREGATION ----------

  app.patch('/api/admin/facilities/:facilityId', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { facilityId } = req.params
    const updates = {}
    ;['type', 'name', 'state', 'lga', 'address', 'phone', 'email'].forEach((key) => {
      if (req.body?.[key] !== undefined) updates[key] = String(req.body[key] || '').trim()
    })
    if (req.body?.pin !== undefined) {
      const pin = String(req.body.pin || '').trim()
      if (pin && !/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'Facility PIN must be 6 digits' })
      if (pin) updates.pin = pin
    }
    if (req.body?.referral_payout_ngn !== undefined) {
      updates.referral_payout_ngn = Math.max(0, Math.round(Number(req.body.referral_payout_ngn || 0)))
    }
    if (req.body?.is_active !== undefined) updates.is_active = Boolean(req.body.is_active)
    if (req.body?.suspension_reason !== undefined) {
      updates.suspension_reason = String(req.body.suspension_reason || '').trim() || null
    }
    if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'No facility changes supplied' })

    const { data, error } = await updateAdaptive('facilities', updates, (query) => query.eq('id', facilityId))
    if (error) return res.status(500).json({ error: error.message })
    if (!data) return res.status(404).json({ error: 'Facility not found' })
    await recordAuditLog(req, {
      action: 'facility.update',
      resourceType: 'facility',
      resourceId: facilityId,
      changes: updates,
    })
    const emailDelivery = updates.is_active !== undefined
      ? await sendUserNotificationEmail({
          userId: data.id,
          userType: 'facility',
          email: data.email,
          name: data.name,
          subject: updates.is_active ? 'Your GlobalDoc facility account is active' : 'GlobalDoc facility account status update',
          message: updates.is_active
            ? 'Your facility account is active and can use the facility portal.'
            : `Your facility account is currently paused. Reason: ${data.suspension_reason || 'Account review in progress.'}`,
          actionUrl: `${getPublicAppUrl()}/facility`,
          purpose: 'facility_account_status',
          resourceType: 'facility',
          resourceId: data.id,
        })
      : { sent: false, reason: 'No facility status change' }
    res.json({ facility: data, emailDelivery, message: 'Facility updated' })
  })


  app.post('/api/admin/facilities/:facilityId/fund', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { facilityId } = req.params
    const amountNgn = Math.max(0, Math.round(Number(req.body?.amount_ngn || 0)))
    if (amountNgn <= 0) return res.status(400).json({ error: 'amount_ngn must be > 0' })
    await creditFacilityWallet(facilityId, amountNgn, { reason: 'Admin funding', ref_type: 'admin_fund', ref_id: req.headers['x-admin-email'] })
    const wallet = await getOrCreateFacilityWallet(facilityId)
    await recordAuditLog(req, {
      action: 'facility.wallet.fund',
      resourceType: 'facility_wallet',
      resourceId: facilityId,
      changes: { amount_ngn: amountNgn, balance_ngn: wallet.balance_ngn },
    })
    res.json({ facilityId, balance_ngn: wallet.balance_ngn, message: 'Wallet funded' })
  })

  // ---------- CONSULTATIONS (NGN) ----------

}
