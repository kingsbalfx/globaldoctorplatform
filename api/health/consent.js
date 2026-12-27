import { clean, db, jsonError, makeId, tryAudit, authorizePatientAccess } from '../_healthCore.js'

const CONSENT_TYPES = ['telehealth_consultation', 'medical_data_processing', 'ai_assistance', 'file_sharing', 'emergency_contact']

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')

  if (req.method === 'GET') {
    const patientId = clean(req.query?.patientId, 160)
    if (!patientId) return jsonError(res, 400, 'patientId is required.')
    const access = await authorizePatientAccess(supabase, req, patientId, { patientOnly: true })
    if (!access.ok) return jsonError(res, access.status, access.error)
    const { data, error } = await supabase
      .from('patient_consents')
      .select('*')
      .eq('patient_id', patientId)
      .order('created_at', { ascending: false })
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run server/phase1-health-os.sql in Supabase.' })
    return res.json({ consents: data || [] })
  }

  if (req.method === 'POST') {
    const body = req.body || {}
    const patientId = clean(body.patientId, 160)
    if (!patientId) return jsonError(res, 400, 'patientId is required.')
    const access = await authorizePatientAccess(supabase, req, patientId, { patientOnly: true })
    if (!access.ok) return jsonError(res, access.status, access.error)
    const source = clean(body.source, 80) || 'health_os'
    const actorType = access.actor.type
    const actorId = access.actor.id
    const consentVersion = clean(body.consentVersion, 80) || 'phase1-v1'
    const submitted = Array.isArray(body.consents) ? body.consents : []
    const rows = submitted
      .map((item) => ({ type: clean(item.type || item.consent_type, 80), given: item.given === true || item.consent_given === true }))
      .filter((item) => CONSENT_TYPES.includes(item.type))
      .map((item) => ({
        id: makeId('consent'),
        patient_id: patientId,
        consent_type: item.type,
        consent_given: item.given,
        consent_version: consentVersion,
        source,
        actor_type: actorType,
        actor_id: actorId,
        ip_address: String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim() || null,
        user_agent: String(req.headers['user-agent'] || ''),
        metadata: body.metadata || {},
        created_at: new Date().toISOString(),
      }))

    if (rows.length === 0) return jsonError(res, 400, 'At least one valid consent is required.')
    const { data: previousRows, error: previousError } = await supabase.from('patient_consents')
      .select('consent_type,consent_given,created_at')
      .eq('patient_id', patientId)
      .order('created_at', { ascending: false })
      .limit(100)
    if (previousError) return jsonError(res, 500, previousError.message, { migrationRequired: 'Run server/phase1-health-os.sql in Supabase.' })
    const previouslyGranted = new Set()
    const seenConsentTypes = new Set()
    for (const previous of previousRows || []) {
      if (seenConsentTypes.has(previous.consent_type)) continue
      seenConsentTypes.add(previous.consent_type)
      if (previous.consent_given) previouslyGranted.add(previous.consent_type)
    }

    const historyRows = rows.map((row) => ({
      id: makeId('consent-history'),
      patient_id: patientId,
      patient_code: clean(body.patientCode, 160) || null,
      consent_type: row.consent_type,
      consent_status: row.consent_given ? 'given' : previouslyGranted.has(row.consent_type) ? 'withdrawn' : 'not_given',
      version: row.consent_version,
      source: row.source,
      actor_id: row.actor_id,
      actor_type: row.actor_type,
      notes: null,
      metadata: row.metadata,
      created_at: row.created_at,
    }))
    const { data: bundle, error } = await supabase.rpc('gd_record_patient_consents', {
      p_consents: rows,
      p_consent_history: historyRows,
    })
    if (error) return jsonError(res, 500, error.message, { migrationRequired: 'Run the latest server/phase1-to-phase5-hardening.sql migration.' })

    await tryAudit(supabase, {
      actorId,
      actorType,
      action: 'patient_consent_recorded',
      resourceType: 'patient_consents',
      resourceId: patientId,
      riskLevel: 'medium',
      metadata: { consentTypes: rows.map((row) => row.consent_type), source },
    })
    return res.status(201).json({ consents: bundle?.consents || rows, consentHistory: bundle?.consentHistory || historyRows, message: 'Consent and consent history recorded atomically.' })
  }

  res.setHeader('Allow', 'GET, POST')
  return jsonError(res, 405, 'Method not allowed.')
}
