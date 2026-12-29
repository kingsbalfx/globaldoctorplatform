// System, configuration, presence, announcements and video token routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import pkg from 'agora-access-token'
const { RtcTokenBuilder, RtcRole } = pkg
import { actorSessionFromRequest, getRequestSessionProof, verifyActorSessionProof } from '../auth/actor-session-proof.js'

export function registerSystemRoutes(app, deps = {}) {
  const { actorBelongsToConsultation, AGORA_APP_CERTIFICATE, AGORA_APP_ID, buildVideoIceServers, DOCTOR_ONLINE_WINDOW_MS, findConsultationRoom, generateId, getApiOrigin, getDoctorProfile, getPlatformPauseStatus, getServerSettings, getSmtpSettings, isMissingColumnError, isPlatformAdminRequest, KORA_CHARGE_CURRENCY, KORA_SECRET_KEY, KORA_USD_EXCHANGE_RATE, MAX_TOKEN_PURCHASE_USD, recordAuditLog, sanitizeDoctorForResponse, sanitizePatientForResponse, sendSmtpEmail, supabase, supabaseServiceKey, supabaseUrl, TOKEN_SUBSCRIPTION_PLANS, updateAdaptive, upsertByConflictAdaptive, VIDEO_TURN_CREDENTIAL, VIDEO_TURN_SHARED_SECRET, VIDEO_TURN_URLS, VIDEO_TURN_USERNAME } = deps


  // ---------- HEALTH ----------
  app.get('/api/health', async (_req, res) => {
    const requiredMigrationGroups = [
      { name: 'core-full-repair', ids: ['core-full-repair'] },
      { name: 'phase1-5-schema', ids: ['phase1-5-consolidated', 'phase1-5-hardening'] },
      { name: 'consultation-chat-audio', ids: ['consultation-chat-audio'] },
      { name: 'phase3-phc-workflows', ids: ['phase3-phc-workflows'] },
      { name: 'consultation-vitals-phase3', ids: ['consultation-vitals-phase3'] },
      { name: 'platform-shared-rate-limits', ids: ['platform-shared-rate-limits'] },
      { name: 'token-payment-atomic', ids: ['token-payment-atomic'] },
      { name: 'phase6-campaign-medication-safety', ids: ['phase6-campaign-medication-safety'] },
    ]
    const optionalMigrations = [
      'health-ai-token-billing',
    ]
    const { data, error } = await supabase
      .from('gd_schema_migrations')
      .select('migration_id, applied_at')
    if (error) {
      return res.status(503).json({
        status: 'degraded',
        database: 'unavailable-or-untracked',
        migrationLedger: false,
        missingRequired: requiredMigrationGroups.map((group) => group.name),
      })
    }
    const applied = new Map((data || []).map((row) => [row.migration_id, row.applied_at]))
    const missingRequired = requiredMigrationGroups
      .filter((group) => !group.ids.some((id) => applied.has(id)))
      .map((group) => group.name)
    const missingOptional = optionalMigrations.filter((id) => !applied.has(id))
    const status = missingRequired.length ? 'degraded' : 'ok'
    return res.status(missingRequired.length ? 503 : 200).json({
      status,
      migrationLedger: true,
      applied: Object.fromEntries(applied),
      missingRequired,
      missingOptional,
    })
  })

  // ---------- DEBUG ----------
  app.get('/api/debug', async (req, res) => {
    if (process.env.NODE_ENV === 'production') return res.status(404).json({ error: 'Not found' })
    const tables = ['admins', 'doctors_auth', 'doctors', 'patients', 'patient_tokens', 'facilities', 'consultations_ng']
    const results = {}
    for (const table of tables) {
      const { data, error } = await supabase.from(table).select('*', { count: 'exact', head: true })
      results[table] = error ? `âŒ ${error.message}` : `âœ… ${data?.count ?? 0} rows`
    }
    const { error: fnError } = await supabase.rpc('check_password', { pass: 'x', hashed: 'x' })
    res.json({
      supabase_url: supabaseUrl,
      service_role_configured: Boolean(supabaseServiceKey),
      tables: results,
      check_password: fnError ? 'MISSING' : 'OK',
      env: { KORA: Boolean(KORA_SECRET_KEY), AGORA: Boolean(AGORA_APP_ID) }
    })
  })

  // ---------- CONFIG ----------
  app.get('/api/config', async (req, res) => {
    const platform = await getPlatformPauseStatus()
    res.json({
      status: 'ok',
      origin: getApiOrigin(req),
      platform,
      configured: {
        kora: Boolean(KORA_SECRET_KEY),
        agora: Boolean(AGORA_APP_ID && AGORA_APP_CERTIFICATE),
        turn: VIDEO_TURN_URLS.length > 0 && Boolean(VIDEO_TURN_SHARED_SECRET || (VIDEO_TURN_USERNAME && VIDEO_TURN_CREDENTIAL)),
        smtp: Boolean((process.env.SMTP_USER || process.env.EMAIL_USER || process.env.GMAIL_USER) && (
          process.env.SMTP_PASS
          || process.env.SMTP_PASSWORD
          || process.env.EMAIL_PASS
          || process.env.GMAIL_APP_PASSWORD
          || (process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN)
        )),
        adminEnv: Boolean(process.env.ADMIN_EMAIL || process.env.ADMIN_PASSWORD),
      },
    })
  })

  app.get('/api/video/ice-servers', async (req, res) => {
    const roomId = String(req.query.roomId || '').trim()
    const actorId = String(req.query.userId || '').trim()
    const actorType = String(req.query.userType || '').trim()
    if (!roomId || !actorId || !actorType) return res.status(400).json({ error: 'Consultation and participant identity are required' })
    const { room, error } = await findConsultationRoom(roomId)
    if (error) return res.status(503).json({ error: 'Consultation access could not be verified' })
    if (!actorBelongsToConsultation(req, room, actorId, actorType)) {
      return res.status(403).json({ error: 'A valid consultation participant session is required' })
    }
    const turnConfigured = VIDEO_TURN_URLS.length > 0 && Boolean(
      (VIDEO_TURN_SHARED_SECRET && actorId) || (VIDEO_TURN_USERNAME && VIDEO_TURN_CREDENTIAL)
    )
    res.json({ iceServers: buildVideoIceServers(actorId), turnConfigured })
  })

  // ---------- ADMIN LOGIN ----------

  app.get('/api/settings', async (_req, res) => {
    res.json({
      settings: await getServerSettings(),
      subscriptionPlans: TOKEN_SUBSCRIPTION_PLANS,
      payment: { currency: KORA_CHARGE_CURRENCY, usdExchangeRate: KORA_USD_EXCHANGE_RATE },
    })
  })

  app.patch('/api/admin/settings', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const updates = []
    const requestedMinimum = req.body?.patientMinimumDepositUSD ?? req.body?.minimumSubscriptionUSD
    if (requestedMinimum !== undefined) {
      const patientMinimumDepositUSD = Number(requestedMinimum)
      if (!Number.isInteger(patientMinimumDepositUSD) || patientMinimumDepositUSD < 1 || patientMinimumDepositUSD > MAX_TOKEN_PURCHASE_USD) {
        return res.status(400).json({ error: 'Minimum token purchase must be a whole USD amount from $1 to $10,000' })
      }
      updates.push({ key: 'patientMinimumDepositUSD', value: String(patientMinimumDepositUSD) })
    }
    if (req.body?.platformPaused !== undefined) {
      updates.push({ key: 'platformPaused', value: Boolean(req.body.platformPaused) ? 'true' : 'false' })
    }
    if (req.body?.platformPauseMessage !== undefined) {
      updates.push({
        key: 'platformPauseMessage',
        value: String(req.body.platformPauseMessage || '').trim() || 'We are sorry, GlobalDoc is currently under review or update. Please try again shortly.',
      })
    }
    if (updates.length === 0) return res.status(400).json({ error: 'No settings supplied' })
    const settingsUpdate = await upsertByConflictAdaptive('server_settings', updates, 'key')
    if (settingsUpdate.error) return res.status(500).json({ error: settingsUpdate.error.message })
    await recordAuditLog(req, {
      action: 'settings.update',
      resourceType: 'server_settings',
      resourceId: 'platform',
      changes: Object.fromEntries(updates.map((item) => [item.key, item.value])),
    })
    res.json({ settings: await getServerSettings(), message: 'Updated' })
  })

  app.post('/api/admin/smtp/test', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const to = String(req.body?.to || req.headers['x-admin-email'] || '').trim()
    if (!to) return res.status(400).json({ error: 'Recipient email is required' })
    const settings = getSmtpSettings()
    const smtp = {
      configured: Boolean(settings.user && (settings.pass || settings.oauthConfigured)),
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      from: settings.from,
      user: settings.user ? `${settings.user.slice(0, 3)}***${settings.user.slice(-8)}` : '',
      credentialSource: settings.credentialSource,
      passwordLength: settings.passwordLength,
      gmailAppPasswordFormat: settings.gmailAppPasswordFormat,
      oauthConfigured: settings.oauthConfigured,
      authMode: settings.authMode,
      warnings: settings.warnings,
    }
    try {
      const email = await sendSmtpEmail({
        to,
        subject: 'GlobalDoc SMTP test',
        text: `This is a GlobalDoc SMTP test sent at ${new Date().toISOString()}.`,
      })
      res.json({ email, smtp })
    } catch (error) {
      res.status(500).json({ error: error.message, smtp })
    }
  })

  app.get('/api/admin/email-deliveries', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    let query = supabase.from('email_delivery_logs').select('*').order('created_at', { ascending: false }).limit(200)
    if (req.query.status) query = query.eq('status', String(req.query.status))
    if (req.query.purpose) query = query.eq('purpose', String(req.query.purpose))
    const { data, error } = await query
    if (error) return res.status(500).json({ error: error.message })
    res.json({ deliveries: data || [] })
  })

  // ---------- ONLINE STATUS ----------
  app.get('/api/online/status', async (_req, res) => {
    const activeSince = new Date(Date.now() - DOCTOR_ONLINE_WINDOW_MS).toISOString()
    const doctorResult = await supabase.from('doctors').select('*').eq('is_online', true).gte('last_seen_at', activeSince)
    const { data: patients } = await supabase.from('patients').select('*').eq('is_online', true)
    const { data: emergency } = await supabase.from('emergency_requests').select('*').eq('status', 'pending')
    const doctors = doctorResult.error && isMissingColumnError(doctorResult.error) ? [] : doctorResult.data || []
    res.json({ doctors: doctors.map(sanitizeDoctorForResponse), patients: patients || [], emergencyRequests: emergency || [] })
  })

  app.patch('/api/doctors/:doctorId/status', async (req, res) => {
    if (!verifyActorSessionProof(getRequestSessionProof(req), 'doctor', req.params.doctorId)) {
      return res.status(403).json({ error: 'A valid doctor session is required to update online status' })
    }
    const doctor = await getDoctorProfile(req.params.doctorId)
    if ((doctor?.account_status === 'paused' || doctor?.account_status === 'stopped') && Boolean(req.body.isOnline)) {
      return res.status(403).json({ error: doctor.suspension_reason || 'Doctor account is paused by platform admin.' })
    }
    const isOnline = Boolean(req.body.isOnline)
    const seenAt = new Date().toISOString()
    const resolvedDoctorId = doctor?.id || req.params.doctorId
    const statusUpdates = { is_online: isOnline, updated_at: seenAt, last_seen_at: seenAt }
    const [update] = await Promise.all([
      updateAdaptive(
        'doctors',
        statusUpdates,
        (query) => query.eq('id', resolvedDoctorId),
        { select: '*', maybeSingle: true }
      ),
      updateAdaptive(
        'doctors_auth',
        statusUpdates,
        (query) => query.eq('id', req.params.doctorId),
        { select: null, maybeSingle: false }
      ).catch(() => ({ error: null })),
    ])
    if (update.error) return res.status(500).json({ error: update.error.message })
    res.json({ message: 'Status updated', doctor: sanitizeDoctorForResponse(update.data || { ...doctor, is_online: isOnline, last_seen_at: seenAt, updated_at: seenAt }) })
  })

  app.patch('/api/patients/:patientId/status', async (req, res) => {
    if (!verifyActorSessionProof(getRequestSessionProof(req), 'patient', req.params.patientId)) {
      return res.status(403).json({ error: 'A valid patient session is required to update online status' })
    }
    const isOnline = Boolean(req.body.isOnline)
    const seenAt = new Date().toISOString()
    const update = await updateAdaptive(
      'patients',
      { is_online: isOnline, last_seen_at: seenAt, updated_at: seenAt },
      (query) => query.eq('id', req.params.patientId),
      { select: '*', maybeSingle: true }
    )
    if (update.error) return res.status(500).json({ error: update.error.message })
    res.json({ message: 'Status updated', patient: sanitizePatientForResponse(update.data || { id: req.params.patientId, is_online: isOnline, last_seen_at: seenAt }) })
  })

  // ---------- DOCTOR LIST ----------

  app.get('/api/specialties', (_req, res) => {
    res.json({
      specialties: [
        'General Practitioner',
        'Cardiology',
        'Dermatology',
        'Psychiatry',
        'Pediatrics',
        'Oncology',
        'Neurology',
        'Urology',
        'Gynaecologist',
        'Orthopedics',
        'Obstetrics & Gynecology',
        'Ophthalmology',
      ],
    })
  })


  app.get('/api/announcements', async (req, res) => {
    const audience = String(req.query.audience || '').trim().toLowerCase()
    const now = new Date().toISOString()
    let query = supabase.from('announcements').select('*').eq('is_active', true)
      .or(`expires_at.is.null, expires_at.gt.${now}`)
    if (audience && audience !== 'all') {
      const audiences = audience === 'landing' ? ['landing', 'public', 'all'] : [audience, 'all']
      query = query.in('audience', audiences)
    }
    query = query.order('created_at', { ascending: false })
    const { data } = await query
    res.json({ announcements: data || [] })
  })

  app.post('/api/admin/announcements', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { title, message, audience, severity, expires_at } = req.body
    if (!title || !message || !audience) return res.status(400).json({ error: 'title, message, audience required' })
    const id = generateId('ann')
    await supabase.from('announcements').insert({
      id, audience, severity: severity || 'info', title, message,
      is_active: true, created_at: new Date().toISOString(), expires_at: expires_at || null
    })
    await recordAuditLog(req, {
      action: 'announcement.create',
      resourceType: 'announcement',
      resourceId: id,
      changes: { audience, severity: severity || 'info', title },
    })
    res.status(201).json({ announcement: { id, audience, severity, title, message }, message: 'Announcement published' })
  })

  app.delete('/api/admin/announcements/:announcementId', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    await supabase.from('announcements').delete().eq('id', req.params.announcementId)
    await recordAuditLog(req, {
      action: 'announcement.delete',
      resourceType: 'announcement',
      resourceId: req.params.announcementId,
    })
    res.json({ message: 'Announcement deleted' })
  })

  // ---------- AUDIT LOGS ----------
  app.get('/api/admin/audit-logs', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
    const { data } = await supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(500)
    res.json({ auditLogs: data || [] })
  })

  // ---------- PAYMENTS / WEBHOOKS ----------

  app.get('/api/video/token', async (req, res) => {
    const channelName = String(req.query.channelName || '').trim()
    if (!channelName) return res.status(400).json({ error: 'channelName required' })
    const actor = actorSessionFromRequest(req)
    if (!actor) return res.status(401).json({ error: 'A valid signed consultation participant session is required.' })
    const { room, error } = await findConsultationRoom(channelName)
    if (error) return res.status(503).json({ error: 'Consultation access could not be verified.' })
    if (!room || !actorBelongsToConsultation(req, room, actor.actorId, actor.actorType)) return res.status(403).json({ error: 'This account is not a participant in the consultation.' })
    if (!['active', 'in_progress'].includes(String(room.status || '').toLowerCase())) return res.status(409).json({ error: 'Video tokens are only available for active consultations.' })
    if (!AGORA_APP_ID || !AGORA_APP_CERTIFICATE) return res.status(500).json({ error: 'Video SDK not configured' })
    const token = RtcTokenBuilder.buildTokenWithUid(AGORA_APP_ID, AGORA_APP_CERTIFICATE, channelName, 0, RtcRole.PUBLISHER, Math.floor(Date.now() / 1000) + 3600)
    res.json({ token, appId: AGORA_APP_ID })
  })


}
