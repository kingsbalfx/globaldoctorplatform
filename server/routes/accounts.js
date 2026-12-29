// Doctor, patient and facility authentication, registration and password recovery routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import crypto from 'crypto'
import { createActorSessionProof } from '../auth/actor-session-proof.js'
import { isGeneralPractitioner } from '../../src/lib/consultationPricing.js'

export function registerAccountRoutes(app, deps = {}) {
  const { blockIfPlatformPaused, buildDoctorConsultationPrice, findPatientByIdentifier, generateId, generateReadablePatientId, getApiOrigin, getOrCreateFacilityWallet, getPatientIdPrefixForFacilityType, getPatientTokenBalance, getPublicAppUrl, hasFacilitySessionProof, insertAdaptive, insertOneReturningAdaptive, normalizeDoctorPayload, recordAuditLog, sanitizeDoctorForResponse, sanitizeDoctorSession, sanitizePatientForResponse, sanitizePatientSession, sendSmtpEmail, sendUserNotificationEmail, supabase, updateAdaptive, upsertPatientTokenBalance } = deps

  app.post('/api/doctors/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' })

    try {
      // Admin check
      const { data: admin, error: adminError } = await supabase.from('admins').select('*').eq('email', email).maybeSingle()
      if (adminError) return res.status(500).json({ error: 'Database error (admins): ' + adminError.message })

      if (admin) {
        const { data: ok, error: rpcError } = await supabase.rpc('check_password', { pass: password, hashed: admin.password })
        if (rpcError) return res.status(500).json({ error: 'check_password function error: ' + rpcError.message })
        if (ok) {
          return res.json({ admin: { email: admin.email, name: admin.name, role: 'admin' }, message: 'Admin login successful' })
        }
      }

      if (await blockIfPlatformPaused(req, res)) return

      // Doctor check
      const { data: doctor, error: docError } = await supabase.from('doctors_auth').select('*').eq('email', email).maybeSingle()
      if (docError) return res.status(500).json({ error: 'Database error (doctors_auth): ' + docError.message })
      if (!doctor) return res.status(401).json({ error: 'Invalid credentials' })
      const { data: passwordOk, error: passwordError } = await supabase.rpc('check_password', { pass: password, hashed: doctor.password || '' })
      if (passwordError) return res.status(500).json({ error: 'check_password function error: ' + passwordError.message })
      if (!passwordOk) return res.status(401).json({ error: 'Invalid credentials' })
      if (!doctor.verified) {
        return res.status(403).json({
          error: 'Your doctor account is pending platform admin approval. You will receive an email when access is granted.',
          pendingApproval: true,
        })
      }

      const { data: profile } = await supabase.from('doctors').select('*').eq('id', String(doctor.id)).maybeSingle()
      const accountStatus = profile?.account_status || doctor.account_status || 'active'
      if (accountStatus === 'paused' || accountStatus === 'stopped') {
        return res.status(403).json({
          error: profile?.suspension_reason || doctor.suspension_reason || 'Your doctor account is paused by platform admin. Please answer the query or update your profile before access is restored.',
          doctor: sanitizeDoctorForResponse({ ...profile, ...doctor, id: String(doctor.id), is_online: false }),
          accountPaused: true,
        })
      }
      const onlineAt = new Date().toISOString()
      await supabase.from('doctors').update({ is_online: true, verified: true, license_verified: true, last_seen_at: onlineAt, updated_at: onlineAt }).eq('id', String(doctor.id))
      res.json({ doctor: sanitizeDoctorSession({ ...profile, ...doctor, id: String(doctor.id), verified: true, license_verified: true, is_online: true, last_seen_at: onlineAt, updated_at: onlineAt }), message: 'Login successful' })
    } catch (e) {
      res.status(500).json({ error: e.message })
    }
  })

  // ---------- DOCTOR REGISTRATION ----------
  app.post('/api/doctors/register', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const payload = normalizeDoctorPayload(req.body)
    if (!payload.email || !payload.name || !payload.specialty || !payload.location || !payload.licenseNumber || !payload.signatureDataUrl || !payload.passportDataUrl) {
      return res.status(400).json({ error: 'Email, name, specialty, country, license number, signature, and passport photo are required' })
    }

    const { data: existing } = await supabase.from('doctors_auth').select('id').eq('email', payload.email).maybeSingle()
    if (existing) return res.status(409).json({ error: 'Doctor already exists' })

    const newDoctor = {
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
      account_status: 'active',
      suspension_reason: null,
      verified: false, created_at: new Date().toISOString()
    }
    const { data: authRow, error: authInsertError } = await insertOneReturningAdaptive('doctors_auth', newDoctor)
    if (authInsertError) return res.status(500).json({ error: authInsertError.message })

    const profileId = String(authRow.id)

    const profile = {
      id: profileId, name: payload.name, phone: payload.phone || null, specialty: payload.specialty, location: payload.location,
      languages: ['English'], rating: 0, rating_count: 0,
      availability: 'Available upon request', verified: false, is_online: false,
      fee: payload.consultationFee,
      consultation_fee: payload.consultationFee,
      price: buildDoctorConsultationPrice(payload.specialty, payload.consultationFee),
      license_verified: false,
      license_number: payload.licenseNumber,
      license_issuer: payload.licenseIssuer || null,
      license_expiry: payload.licenseExpiry || null,
      bank_code: payload.bankCode || null,
      bank_account: payload.bankAccount || null,
      currency: payload.currency || null,
      payout_method: payload.payoutMethod,
      mobile_money_operator: payload.mobileMoneyOperator || null,
      mobile_money_number: payload.mobileMoneyNumber || null,
      signature_data_url: payload.signatureDataUrl || null,
      passport_data_url: payload.passportDataUrl || null,
      gender: payload.gender || null,
      profile_photo_url: payload.profilePhotoUrl || payload.passportDataUrl || null,
      account_status: 'active',
      suspension_reason: null,
      created_at: new Date().toISOString()
    }
    const { error: profileInsertError } = await insertAdaptive('doctors', profile)
    if (profileInsertError) return res.status(500).json({ error: profileInsertError.message })

    res.status(201).json({
      doctor: sanitizeDoctorForResponse({ ...profile, ...authRow }),
      pendingApproval: true,
      message: 'Registration submitted. A platform admin must review and approve your account before you can sign in.'
    })
  })

  // ---------- OAUTH BRIDGE ----------
  app.post('/api/auth/oauth/bridge', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const {
      email,
      name,
      role,
      dateOfBirth,
      phone,
      country,
      language,
      gender,
      profilePhotoUrl,
      specialty,
      location,
      licenseNumber,
    } = req.body
    if (!email || !role) return res.status(400).json({ error: 'email and role required' })

    try {
      if (role === 'patient') {
        const patientEmail = email.toLowerCase()
        const patientProfile = {
          email: patientEmail,
          password: '',
          name: name || patientEmail.split('@')[0],
          date_of_birth: dateOfBirth || null,
          phone: phone || '',
          country: country || 'NG',
          language: language || 'English',
          gender: gender || req.body.sex || '',
          profile_photo_url: profilePhotoUrl || req.body.profile_photo_url || '',
          is_online: true,
          last_seen_at: new Date().toISOString(),
        }
        let { data: patient, error: patientLookupError } = await supabase.from('patients').select('*').eq('email', patientEmail).maybeSingle()
        if (patientLookupError) return res.status(500).json({ error: 'Failed to load patient: ' + patientLookupError.message })
        if (!patient) {
          const id = generateReadablePatientId('HRN')
        const newPatient = {
            id,
            ...patientProfile,
            tokens: 0,
            created_at: new Date().toISOString(),
            last_seen_at: new Date().toISOString(),
          }
          const { error: insertErr } = await insertAdaptive('patients', newPatient)
          if (insertErr) return res.status(500).json({ error: 'Failed to create patient: ' + insertErr.message })
          await upsertPatientTokenBalance(id, 0)
          await recordAuditLog(req, {
            userId: id,
            userType: 'patient',
            action: 'patient.oauth.create',
            resourceType: 'patient',
            resourceId: id,
            changes: { email: patientEmail },
          })
          return res.json({ patient: sanitizePatientSession(newPatient), message: 'Patient session ready' })
        }
        const { data: updatedPatient, error: updateErr } = await updateAdaptive('patients', patientProfile, (query) => query.eq('id', patient.id))
        if (updateErr) return res.status(500).json({ error: 'Failed to update patient: ' + updateErr.message })
        await getPatientTokenBalance(patient.id)
        await recordAuditLog(req, {
          userId: patient.id,
          userType: 'patient',
          action: 'patient.oauth.login',
          resourceType: 'patient',
          resourceId: patient.id,
          changes: { email: patientEmail },
        })
        return res.json({ patient: sanitizePatientSession(updatedPatient || patient), message: 'Patient session ready' })
      }

      // Doctor
      const doctorEmail = email.toLowerCase()
      const signatureDataUrl = req.body.signatureDataUrl || req.body.signature_data_url || ''
      const passportDataUrl = req.body.passportDataUrl || req.body.passport_data_url || ''
      const doctorGender = req.body.gender || req.body.sex || ''
      const doctorProfilePhotoUrl = req.body.profilePhotoUrl || req.body.profile_photo_url || passportDataUrl || ''
      const hasDoctorProfileDetails = Boolean(specialty && location && licenseNumber && signatureDataUrl && passportDataUrl)
      const doctorProfile = {
        email: doctorEmail,
        password: '',
        name: name || doctorEmail.split('@')[0],
        phone: String(phone || '').trim() || null,
        specialty: specialty || 'General Practitioner',
        location: location || country || 'Nigeria',
        license_number: licenseNumber || 'PENDING',
        license_issuer: req.body.licenseIssuer || req.body.license_issuer || null,
        license_expiry: req.body.licenseExpiry || req.body.license_expiry || null,
        signature_data_url: signatureDataUrl || null,
        passport_data_url: passportDataUrl || null,
        gender: doctorGender || null,
        profile_photo_url: doctorProfilePhotoUrl || null,
      }
      let { data: doctor, error: doctorLookupError } = await supabase.from('doctors_auth').select('*').eq('email', doctorEmail).maybeSingle()
      if (doctorLookupError) return res.status(500).json({ error: 'Failed to load doctor: ' + doctorLookupError.message })
      if (!doctor) {
        if (!hasDoctorProfileDetails) {
          return res.status(428).json({
            profileRequired: true,
            message: 'Complete your doctor profile before submitting for admin approval.',
          })
        }
        const newDoc = { ...doctorProfile, verified: false, created_at: new Date().toISOString() }
        newDoc.account_status = 'active'
        newDoc.suspension_reason = null
        const { data: insertedDoctor, error: insertDocErr } = await insertOneReturningAdaptive('doctors_auth', newDoc)
        if (insertDocErr) return res.status(500).json({ error: 'Failed to create doctor auth: ' + insertDocErr.message })
        const profileId = String(insertedDoctor.id)

        const { error: insertProfErr } = await insertAdaptive('doctors', {
          id: profileId,
          name: insertedDoctor.name,
          phone: doctorProfile.phone,
          specialty: insertedDoctor.specialty,
          location: insertedDoctor.location,
          languages: ['English'],
          rating: 0,
          rating_count: 0,
          is_online: false,
          fee: isGeneralPractitioner(specialty) ? 20 : 40,
          price: isGeneralPractitioner(specialty) ? { basic: 20, premium: 20 } : { basic: 40, premium: 60 },
          license_verified: false,
          license_number: insertedDoctor.license_number,
          license_issuer: doctorProfile.license_issuer,
          license_expiry: doctorProfile.license_expiry,
          signature_data_url: insertedDoctor.signature_data_url || null,
          passport_data_url: insertedDoctor.passport_data_url || null,
          gender: doctorProfile.gender || null,
          profile_photo_url: doctorProfile.profile_photo_url || insertedDoctor.passport_data_url || null,
          account_status: 'active',
          suspension_reason: null,
          created_at: new Date().toISOString()
        })
        if (insertProfErr) return res.status(500).json({ error: 'Failed to create doctor profile: ' + insertProfErr.message })

        return res.status(403).json({
          doctor: sanitizeDoctorForResponse({ ...insertedDoctor, id: profileId }),
          pendingApproval: true,
          message: 'Doctor profile submitted. A platform admin must approve your account before dashboard access is enabled.'
        })
      } else {
        const profileId = String(doctor.id)
        const { data: profile } = await supabase.from('doctors').select('*').eq('id', profileId).maybeSingle()
        const accountStatus = profile?.account_status || doctor.account_status || 'active'
        if (accountStatus === 'paused' || accountStatus === 'stopped') {
          return res.status(403).json({
            doctor: sanitizeDoctorForResponse({ ...profile, ...doctor, id: profileId, is_online: false }),
            accountPaused: true,
            message: profile?.suspension_reason || doctor.suspension_reason || 'Your doctor account is paused by platform admin. Please answer the query or update your profile before access is restored.',
            error: profile?.suspension_reason || doctor.suspension_reason || 'Your doctor account is paused by platform admin.',
          })
        }
        if (!hasDoctorProfileDetails) {
          if (!doctor.verified) {
            return res.status(403).json({
              doctor: sanitizeDoctorForResponse({ ...profile, ...doctor, id: profileId }),
              pendingApproval: true,
              message: 'Your doctor account is waiting for platform admin approval.',
            })
          }
          const onlineAt = new Date().toISOString()
          if (profile) await supabase.from('doctors').update({ is_online: true, verified: true, license_verified: true, last_seen_at: onlineAt, updated_at: onlineAt }).eq('id', profileId)
          return res.json({
            doctor: sanitizeDoctorSession({ ...profile, ...doctor, id: profileId, verified: true, license_verified: true, is_online: true, last_seen_at: onlineAt, updated_at: onlineAt }),
            message: 'Doctor session ready',
          })
        }
        if (phone) {
          await updateAdaptive('doctors_auth', { phone: String(phone).trim() }, (query) => query.eq('id', profileId))
          await updateAdaptive('doctors', { phone: String(phone).trim() }, (query) => query.eq('id', profileId))
        }
        const doctorAuthUpdates = { ...doctorProfile }
        delete doctorAuthUpdates.password
        const { data: updatedDoctor, error: updateDocErr } = await updateAdaptive('doctors_auth', doctorAuthUpdates, (query) => query.eq('id', doctor.id))
        if (updateDocErr) return res.status(500).json({ error: 'Failed to update doctor auth: ' + updateDocErr.message })
        const { data: existingDoctorProfile } = await supabase.from('doctors').select('id').eq('id', profileId).maybeSingle()
        if (existingDoctorProfile) {
          await updateAdaptive('doctors', {
            name: doctorProfile.name,
            phone: doctorProfile.phone,
            specialty: doctorProfile.specialty,
            location: doctorProfile.location,
            is_online: doctor.verified ? true : false,
            updated_at: new Date().toISOString(),
            license_number: doctorProfile.license_number,
            license_issuer: doctorProfile.license_issuer,
            license_expiry: doctorProfile.license_expiry,
            signature_data_url: doctorProfile.signature_data_url,
            passport_data_url: doctorProfile.passport_data_url,
            gender: doctorProfile.gender || null,
            profile_photo_url: doctorProfile.profile_photo_url || doctorProfile.passport_data_url || null,
          }, (query) => query.eq('id', profileId), { select: null, maybeSingle: false })
        } else {
          await insertAdaptive('doctors', {
            id: profileId,
            name: doctorProfile.name,
            phone: doctorProfile.phone,
            specialty: doctorProfile.specialty,
            location: doctorProfile.location,
            languages: ['English'],
            rating: 0,
            rating_count: 0,
            is_online: false,
            fee: isGeneralPractitioner(specialty) ? 20 : 40,
            price: isGeneralPractitioner(specialty) ? { basic: 20, premium: 20 } : { basic: 40, premium: 60 },
            license_verified: false,
            license_number: doctorProfile.license_number,
            license_issuer: doctorProfile.license_issuer,
            license_expiry: doctorProfile.license_expiry,
            signature_data_url: doctorProfile.signature_data_url,
            passport_data_url: doctorProfile.passport_data_url,
            gender: doctorProfile.gender || null,
            profile_photo_url: doctorProfile.profile_photo_url || doctorProfile.passport_data_url || null,
            account_status: 'active',
            suspension_reason: null,
            created_at: new Date().toISOString(),
          })
        }
        const doc = updatedDoctor || doctor
        if (!doc.verified) {
          return res.status(403).json({
            doctor: sanitizeDoctorForResponse(doc),
            pendingApproval: true,
            message: 'Doctor profile updated and is waiting for platform admin approval.'
          })
        }
        const onlineAt = new Date().toISOString()
        await updateAdaptive('doctors', {
          is_online: true,
          verified: true,
          license_verified: true,
          last_seen_at: onlineAt,
          updated_at: onlineAt,
        }, (query) => query.eq('id', profileId), { select: null, maybeSingle: false })
        return res.json({
          doctor: sanitizeDoctorSession({
            ...profile,
            ...doc,
            id: profileId,
            verified: true,
            license_verified: true,
            is_online: true,
            last_seen_at: onlineAt,
            updated_at: onlineAt,
          }),
          message: 'Doctor session ready',
        })
      }
    } catch (e) {
      res.status(500).json({ error: e.message })
    }
  })

  // ---------- PATIENT AUTH (email) â€“ lowercased ----------
  app.post('/api/patients/register', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const email = String(req.body.email || '').trim().toLowerCase()
    const password = String(req.body.password || '')
    const name = String(req.body.name || '')
    const dateOfBirth = req.body.dateOfBirth || ''
    const phone = String(req.body.phone || '')
    const country = String(req.body.country || '')
    const language = String(req.body.language || 'English')
    const gender = String(req.body.gender || req.body.sex || '').trim()
    const profilePhotoUrl = String(req.body.profilePhotoUrl || req.body.profile_photo_url || '').trim()

    if (!email || !password || !name || !dateOfBirth || !phone || !country) {
      return res.status(400).json({ error: 'All required fields must be provided' })
    }

    const { data: existing } = await supabase.from('patients').select('*').eq('email', email).maybeSingle()
    if (existing) {
      const updatedPatient = {
        ...existing,
        email,
        password,
        name,
        date_of_birth: dateOfBirth,
        phone,
        country,
        language: language || existing.language || 'English',
        gender,
        profile_photo_url: profilePhotoUrl,
        is_online: true,
        last_seen_at: new Date().toISOString(),
      }
      const { data: savedPatient, error: updateError } = await updateAdaptive('patients', {
          password,
          name,
          date_of_birth: dateOfBirth,
          phone,
          country,
          language: updatedPatient.language,
          gender,
          profile_photo_url: profilePhotoUrl,
          is_online: true,
          last_seen_at: new Date().toISOString(),
        }, (query) => query.eq('id', existing.id))
      if (updateError) return res.status(500).json({ error: updateError.message })
      const { data: existingTokenRow } = await supabase
        .from('patient_tokens')
        .select('patient_id')
        .eq('patient_id', existing.id)
        .maybeSingle()
      if (!existingTokenRow) {
        await upsertPatientTokenBalance(existing.id, Number(existing.tokens || 0))
      }
      await recordAuditLog(req, {
        userId: existing.id,
        userType: 'patient',
        action: 'patient.profile.update',
        resourceType: 'patient',
        resourceId: existing.id,
        changes: { email, source: 'email' },
      })
      return res.status(200).json({
        patient: sanitizePatientSession(savedPatient || updatedPatient),
        message: 'Patient profile updated and signed in',
      })
    }

    const id = generateReadablePatientId('HRN')
    const newPatient = {
      id, email, password, name, date_of_birth: dateOfBirth,
      phone, country, language: language || 'English',
      gender, profile_photo_url: profilePhotoUrl,
      tokens: 0, is_online: true, last_seen_at: new Date().toISOString(), created_at: new Date().toISOString()
    }
    const { error: patientInsertError } = await insertAdaptive('patients', newPatient)
    if (patientInsertError) return res.status(500).json({ error: patientInsertError.message })
    await upsertPatientTokenBalance(id, 0)
    await recordAuditLog(req, {
      userId: id,
      userType: 'patient',
      action: 'patient.register',
      resourceType: 'patient',
      resourceId: id,
      changes: { email, source: 'email' },
    })

    res.status(201).json({ patient: sanitizePatientSession(newPatient), message: 'Registration successful' })
  })

  app.post('/api/patients/login', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const emailOrPatientId = String(req.body.email || req.body.patientId || '').trim()
    const email = emailOrPatientId.toLowerCase()
    const password = String(req.body.password || '')

    if (!emailOrPatientId || !password) return res.status(400).json({ error: 'Email/PID and password/PIN are required' })

    let patient = null
    if (/^\d{6}$/.test(password) || emailOrPatientId.toUpperCase().startsWith('PID-')) {
      const byIdentifier = await findPatientByIdentifier(emailOrPatientId)
      if (byIdentifier?.portal_pin === password) patient = byIdentifier
    }

    if (!patient && email.includes('@')) {
      const { data: patientByEmail } = await supabase.from('patients').select('*').eq('email', email).maybeSingle()
      if (patientByEmail) {
        const { data: passwordOk, error: passwordError } = await supabase.rpc('check_password', { pass: password, hashed: patientByEmail.password || '' })
        if (passwordError) return res.status(500).json({ error: 'check_password function error: ' + passwordError.message })
        if (passwordOk) patient = patientByEmail
      }
    }

    if (!patient) return res.status(401).json({ error: 'Invalid credentials. Facility-created patients should use their PID and 6-digit PIN.' })

    await updateAdaptive('patients', { is_online: true, last_seen_at: new Date().toISOString() }, (query) => query.eq('id', patient.id), { select: null, maybeSingle: false })
    await recordAuditLog(req, {
      userId: patient.id,
      userType: 'patient',
      action: 'patient.login',
      resourceType: 'patient',
      resourceId: patient.id,
    })
    res.json({ patient: sanitizePatientSession(patient), message: 'Login successful' })
  })

  // ---------- FACILITY PATIENT AUTH ----------
  app.post('/api/patients/facility/register', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const facilityId = String(req.body?.facilityId || '').trim()
    const fullName = String(req.body?.name || '').trim()
    const patientPin = String(req.body?.patientPin || req.body?.portalPin || '').trim()
    const phone = String(req.body?.phone || '').trim()
    const gender = String(req.body?.gender || req.body?.sex || '').trim()
    const profilePhotoUrl = String(req.body?.profilePhotoUrl || req.body?.profile_photo_url || '').trim()

    if (!facilityId || !fullName || !/^\d{6}$/.test(patientPin)) {
      return res.status(400).json({ error: 'Facility ID, patient name, and 6-digit patient PIN required' })
    }
    if (!hasFacilitySessionProof(req, facilityId)) return res.status(401).json({ error: 'A valid signed facility session is required.' })

    const { data: facility, error: facilityError } = await supabase.from('facilities').select('*').eq('id', facilityId).maybeSingle()
    if (facilityError) return res.status(503).json({ error: 'Facility access could not be verified.' })
    if (!facility) return res.status(401).json({ error: 'Invalid facility credentials' })

    const { data: existing } = await supabase.from('patients').select('id').eq('facility_id', facilityId).eq('portal_pin', patientPin).eq('name', fullName).maybeSingle()
    if (existing) return res.status(409).json({ error: 'Patient already exists with this name and PIN' })

    const id = generateReadablePatientId(getPatientIdPrefixForFacilityType(facility.type))
    const newPatient = {
      id, email: null, password: patientPin, portal_pin: patientPin,
      name: fullName, date_of_birth: null, phone, country: 'NG', language: 'English',
      gender, profile_photo_url: profilePhotoUrl,
      tokens: 0, is_online: false, registered_via: 'facility', facility_id: facilityId,
      facility_type: facility.type, created_at: new Date().toISOString()
    }
    const { error: insertError } = await insertAdaptive('patients', newPatient)
    const { data: savedPatient } = insertError ? { data: null } : await supabase.from('patients').select('*').eq('id', id).maybeSingle()
    if (insertError) return res.status(500).json({ error: insertError.message })

    const { error: tokenError } = await upsertPatientTokenBalance(id, 0)
    if (tokenError) console.error('Failed to create patient token row:', tokenError.message)

    await recordAuditLog(req, {
      userId: facilityId,
      userType: 'facility',
      action: 'facility.patient.register',
      resourceType: 'patient',
      resourceId: id,
      changes: { facilityId, patientName: fullName },
    })

    res.status(201).json({
      patient: sanitizePatientForResponse(savedPatient || newPatient),
      login: { patientId: id, pin: patientPin },
      message: 'Patient registered via facility'
    })
  })

  app.post('/api/patients/facility/login', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const patientId = String(req.body?.patientId || '').trim()
    const fullName = String(req.body?.name || req.body?.fullName || '').trim()
    const patientPin = String(req.body?.pin || '').trim()

    if (!/^\d{6}$/.test(patientPin)) return res.status(400).json({ error: 'PIN must be a 6-digit number' })

    let patient = null
    if (patientId) {
      const found = await findPatientByIdentifier(patientId)
      if (found?.portal_pin === patientPin) patient = found
    } else {
      let query = supabase
        .from('patients')
        .select('*')
        .eq('portal_pin', patientPin)
        .order('created_at', { ascending: false })
        .limit(10)
      if (fullName) query = query.ilike('name', `%${fullName.replace(/[%_]/g, '')}%`)
      const { data } = await query
      patient = (data || [])[0] || null
    }
    if (!patient) return res.status(401).json({ error: 'Invalid credentials' })

    await updateAdaptive('patients', { is_online: true, last_seen_at: new Date().toISOString() }, (query) => query.eq('id', patient.id), { select: null, maybeSingle: false })
    res.json({ patient: sanitizePatientSession(patient), message: 'Login successful' })
  })

  // ---------- TOKENS AND PREPAID SUBSCRIPTION PLANS ----------

  app.post('/api/facilities/auth', async (req, res) => {
    if (await blockIfPlatformPaused(req, res)) return
    const { facilityId, pin } = req.body
    const { data: facility } = await supabase.from('facilities').select('*').eq('id', facilityId).eq('pin', pin).maybeSingle()
    if (!facility) return res.status(401).json({ error: 'Invalid credentials' })
    if (facility.is_active === false) {
      return res.status(403).json({
        error: facility.suspension_reason || 'This facility account is paused by platform admin pending review.',
        facilityPaused: true,
      })
    }
    const wallet = await getOrCreateFacilityWallet(facilityId)
    const { data: tx } = await supabase.from('facility_wallet_tx').select('*').eq('facility_id', facilityId).order('created_at', { ascending: false }).limit(20)
    res.json({
      facility: { ...facility, pin: undefined, session_proof: createActorSessionProof('facility', facility.id) },
      wallet,
      transactions: tx || [],
    })
  })



  // ---------- FORGOT / RESET PASSWORD ----------
  app.post('/api/auth/forgot-password', async (req, res) => {
    const normalizedEmail = String(req.body?.email || '').trim().toLowerCase()
    const userType = String(req.body?.userType || '').trim().toLowerCase()
    if (!normalizedEmail || !['patient', 'doctor'].includes(userType)) return res.status(400).json({ error: 'A valid email and user type are required.' })

    const table = userType === 'patient' ? 'patients' : 'doctors_auth'

    // Check if user exists
    const { data: user, error: lookupError } = await supabase.from(table).select('id,email,name').eq('email', normalizedEmail).limit(1).maybeSingle()
    if (lookupError) return res.status(503).json({ error: 'Unable to verify the account right now. Please try again shortly.' })
    if (!user) {
      // Do not reveal whether the email exists â€“ simply return ok
      return res.json({ delivered: false, message: 'If that email is registered, a reset link will be sent.' })
    }

    // Generate a secure token
    const token = crypto.randomBytes(32).toString('hex')
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString() // 1 hour

    // Store the token
    await supabase.from('password_reset_tokens').update({ used: true }).eq('user_email', normalizedEmail).eq('user_type', userType).eq('used', false)
    const resetTokenRow = {
      id: generateId('pwrst'),
      user_email: normalizedEmail,
      user_type: userType,
      token,
      expires_at: expiresAt,
      used: false,
      created_at: new Date().toISOString()
    }
    let resetTokenInsert = await insertAdaptive('password_reset_tokens', resetTokenRow)
    if (resetTokenInsert.error && /invalid input syntax for type integer/i.test(resetTokenInsert.error.message || '')) {
      const legacyResetTokenRow = { ...resetTokenRow, id: crypto.randomInt(100000000, 2147483647) }
      resetTokenInsert = await insertAdaptive('password_reset_tokens', legacyResetTokenRow)
    }
    if (resetTokenInsert.error) {
      console.error('Password reset token storage failed:', resetTokenInsert.error.message)
      return res.status(503).json({ error: 'Unable to create a password reset link right now. Please try again shortly.' })
    }

    // Send email
    const origin = getApiOrigin(req) || 'https://globaldoctorplatform.vercel.app'
    const resetUrl = `${origin}/reset-password?token=${encodeURIComponent(token)}&userType=${encodeURIComponent(userType)}`

    const emailResult = await sendSmtpEmail({
      to: normalizedEmail,
      subject: 'Reset your GlobalDoc password',
      text: `Hello ${user.name || 'GlobalDoc user'},\n\nUse this secure link to reset your password:\n${resetUrl}\n\nThis link expires in 1 hour. If you did not request this, you can ignore this email.\n\nGlobalDoc Connect`,
      html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#0f172a"><h2 style="color:#0f766e">Reset your GlobalDoc password</h2><p>Hello ${user.name || 'GlobalDoc user'},</p><p>Use the secure button below to reset your password. This link expires in 1 hour.</p><p><a href="${resetUrl}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#0f766e;color:#fff;text-decoration:none">Reset password</a></p><p>If you did not request this, you can safely ignore this email.</p><p style="color:#64748b">GlobalDoc Connect</p></div>`,
      purpose: 'password_reset',
      resourceType: 'password_reset_token',
      resourceId: token.slice(0, 12),
      userId: user.id,
      userType,
    }).catch((error) => ({ sent: false, reason: error.message }))
    if (!emailResult.sent) {
      console.error('Password reset email failed:', emailResult.reason || 'SMTP not configured')
      await supabase.from('password_reset_tokens').update({ used: true }).eq('token', token)
      return res.status(503).json({ error: emailResult.reason || 'Unable to send the reset email right now. Please try again shortly.' })
    }

    res.json({ delivered: true, message: 'Password reset email sent. Check your inbox and spam folder.' })
  })

  app.post('/api/auth/reset-password', async (req, res) => {
    const { token, newPassword, userType } = req.body
    if (!token || !newPassword || !userType) return res.status(400).json({ error: 'token, newPassword, and userType required' })

    // Find a valid token
    const { data: resetEntry, error: resetLookupError } = await supabase.from('password_reset_tokens')
      .select('*')
      .eq('token', token)
      .eq('used', false)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle()

    if (resetLookupError) return res.status(503).json({ error: 'Unable to validate the reset link right now. Please try again shortly.' })
    if (!resetEntry) return res.status(400).json({ error: 'Invalid or expired reset token.' })
    if (String(resetEntry.user_type) !== String(userType)) return res.status(400).json({ error: 'Invalid reset link user type.' })

    // Update the password
    const table = userType === 'patient' ? 'patients' : 'doctors_auth'
    const { error: updateError } = await supabase.from(table)
      .update({ password: newPassword })
      .eq('email', resetEntry.user_email)

    if (updateError) return res.status(500).json({ error: updateError.message })

    // Mark token as used
    await supabase.from('password_reset_tokens').update({ used: true }).eq('id', resetEntry.id)

    const { data: user } = await supabase.from(table).select('id,email,name').eq('email', resetEntry.user_email).limit(1).maybeSingle()
    const emailDelivery = await sendUserNotificationEmail({
      userId: user?.id,
      userType,
      email: resetEntry.user_email,
      name: user?.name,
      subject: 'Your GlobalDoc password was changed',
      message: 'Your password was changed successfully. If you did not make this change, contact GlobalDoc support immediately.',
      actionUrl: `${getPublicAppUrl()}/${userType === 'doctor' ? 'doctor' : 'patient'}`,
      purpose: 'password_changed',
      resourceType: userType,
      resourceId: user?.id,
    })

    res.json({ emailDelivery, message: 'Password has been reset. You can now log in.' })
  })


}
