import { clean, db, getActorSession, jsonError, makeId, tryAudit } from '../_healthCore.js'

const CHANNELS = ['sms', 'whatsapp', 'email']
const CONSENT_VERSION = 'campaign-channels-v1'

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')
  const actor = getActorSession(req)
  if (!actor) return jsonError(res, 401, 'A valid patient or doctor session is required.')
  if (!['patient', 'doctor'].includes(actor.type)) return jsonError(res, 403, 'Only patients and doctors can manage their own campaign preferences.')

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('gd_campaign_channel_consents')
      .select('channel,consent_given,consent_version,updated_at,withdrawn_at')
      .eq('actor_type', actor.type).eq('actor_id', actor.id).in('channel', CHANNELS)
    if (error) return jsonError(res, 500, 'Campaign preferences could not be loaded.')
    const preferences = Object.fromEntries(CHANNELS.map((channel) => [channel, false]))
    for (const row of data || []) preferences[row.channel] = row.consent_given === true
    return res.json({ preferences, consentVersion: CONSENT_VERSION })
  }

  if (req.method !== 'POST' && req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, POST, PUT')
    return jsonError(res, 405, 'Method not allowed.')
  }

  const body = req.body || {}
  const channel = clean(body.channel, 24).toLowerCase()
  if (!CHANNELS.includes(channel)) return jsonError(res, 400, 'Choose SMS, WhatsApp, or email.')
  if (actor.type === 'doctor' && ['sms', 'whatsapp'].includes(channel)) {
    const { data: doctor, error: doctorError } = await supabase.from('doctors').select('id,phone').eq('id', actor.id).maybeSingle()
    if (doctorError) return jsonError(res, 503, 'Doctor contact details could not be checked.')
    if (!doctor?.phone) return jsonError(res, 409, 'Add a mobile phone number to your doctor profile before enabling SMS or WhatsApp.')
  }
  if (typeof body.consentGiven !== 'boolean') return jsonError(res, 400, 'consentGiven must be an explicit true or false value.')

  const now = new Date().toISOString()
  const row = {
    id: makeId('campconsent'),
    actor_type: actor.type,
    actor_id: actor.id,
    channel,
    consent_given: body.consentGiven,
    consent_version: CONSENT_VERSION,
    source: 'self_service_preferences',
    withdrawn_at: body.consentGiven ? null : now,
    updated_at: now,
    created_at: now,
    metadata: { affirmativeAction: body.consentGiven, source: 'patient_or_doctor_portal' },
  }
  const { data, error } = await supabase.from('gd_campaign_channel_consents')
    .upsert(row, { onConflict: 'actor_type,actor_id,channel' })
    .select('channel,consent_given,consent_version,updated_at,withdrawn_at').single()
  if (error) return jsonError(res, 500, 'Campaign preference could not be saved.')

  await tryAudit(supabase, {
    actorId: actor.id, actorType: actor.type,
    action: body.consentGiven ? 'campaign_channel_consent_given' : 'campaign_channel_consent_withdrawn',
    resourceType: 'gd_campaign_channel_consents',
    resourceId: actor.type + ':' + actor.id + ':' + channel,
    riskLevel: 'medium',
    metadata: { channel, consentGiven: body.consentGiven, consentVersion: CONSENT_VERSION },
  })
  return res.json({
    preference: data,
    message: body.consentGiven ? 'Channel consent saved.' : 'Channel consent withdrawn. Future campaign deliveries through this channel are disabled.',
  })
}
