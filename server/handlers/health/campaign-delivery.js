import crypto from 'node:crypto'
import nodemailer from 'nodemailer'
import { clean, db, getPlatformAdminFromRequest, jsonError, makeId, tryAudit } from '../_healthCore.js'

const ALLOWED_CHANNELS = ['sms', 'whatsapp', 'email']
const MAX_BATCH = 25

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())
}
function normalizeNigerianPhone(value) {
  let phone = String(value || '').replace(/[^\d+]/g, '')
  if (phone.startsWith('+')) phone = phone.slice(1)
  if (phone.startsWith('0')) phone = '234' + phone.slice(1)
  if (!phone.startsWith('234') || phone.length < 13 || phone.length > 14) return ''
  return phone
}
function safeProviderId(payload) {
  return String(payload?.message_id || payload?.messageId || payload?.id || payload?.data?.message_id || '').slice(0, 180)
}
function htmlEscape(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}
function termiiConfig() {
  return {
    baseUrl: String(process.env.TERMII_BASE_URL || '').trim().replace(/\/+$/, ''),
    apiKey: String(process.env.TERMII_API_KEY || '').trim(),
    smsSender: String(process.env.TERMII_SMS_SENDER_ID || '').trim(),
    whatsappDeviceId: String(process.env.TERMII_WHATSAPP_DEVICE_ID || '').trim(),
    whatsappTemplateId: String(process.env.TERMII_WHATSAPP_TEMPLATE_ID || '').trim(),
    whatsappVariable: String(process.env.TERMII_WHATSAPP_TEMPLATE_VARIABLE || '1').trim(),
  }
}
function missingProviderConfig(channels) {
  const missing = []
  const termii = termiiConfig()
  if (channels.some((channel) => ['sms', 'whatsapp'].includes(channel))) {
    if (!termii.baseUrl) missing.push('TERMII_BASE_URL')
    if (!termii.apiKey) missing.push('TERMII_API_KEY')
  }
  if (channels.includes('sms') && !termii.smsSender) missing.push('TERMII_SMS_SENDER_ID')
  if (channels.includes('whatsapp')) {
    if (!termii.whatsappDeviceId) missing.push('TERMII_WHATSAPP_DEVICE_ID')
    if (!termii.whatsappTemplateId) missing.push('TERMII_WHATSAPP_TEMPLATE_ID')
  }
  if (channels.includes('email') && (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS || !process.env.SMTP_FROM)) {
    missing.push('SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM')
  }
  return [...new Set(missing)]
}
async function postTermii(path, body) {
  const config = termiiConfig()
  const response = await fetch(config.baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: config.apiKey, ...body }),
    signal: AbortSignal.timeout(6500),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || payload?.code === 'error' || payload?.status === false) {
    const error = new Error('Messaging provider rejected the request.')
    error.status = response.status || 502
    error.providerCode = clean(payload?.code || payload?.error || 'provider_rejected', 80)
    throw error
  }
  return payload
}
async function sendSms(destination, subject, message) {
  const config = termiiConfig()
  return postTermii('/api/sms/send', {
    to: destination, from: config.smsSender, sms: subject + '\n\n' + message, type: 'plain', channel: 'generic',
  })
}
async function sendWhatsApp(destination, subject, message) {
  const config = termiiConfig()
  return postTermii('/api/send/template', {
    phone_number: destination, device_id: config.whatsappDeviceId, template_id: config.whatsappTemplateId,
    data: { [config.whatsappVariable]: subject + '\n\n' + message },
  })
}
async function sendEmail(destination, subject, message) {
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 6500,
  })
  const fromName = clean(process.env.SMTP_FROM_NAME || 'GlobalDoc', 100)
  const result = await transporter.sendMail({
    from: '"' + fromName + '" <' + process.env.SMTP_FROM + '>',
    to: destination, subject, text: message,
    html: '<main><h2>' + htmlEscape(subject) + '</h2><p>' + htmlEscape(message).replace(/\n/g, '<br>') + '</p><p>GlobalDoc</p></main>',
  })
  return { message_id: result.messageId || '' }
}
async function fetchRecipients(supabase, consentRows) {
  const patientIds = [...new Set(consentRows.filter((row) => row.actor_type === 'patient').map((row) => row.actor_id))]
  const doctorIds = [...new Set(consentRows.filter((row) => row.actor_type === 'doctor').map((row) => row.actor_id))]
  const [patients, doctors] = await Promise.all([
    patientIds.length ? supabase.from('patients').select('id,name,email,phone').in('id', patientIds) : Promise.resolve({ data: [], error: null }),
    doctorIds.length ? supabase.from('doctors').select('id,name,email').in('id', doctorIds) : Promise.resolve({ data: [], error: null }),
  ])
  if (patients.error || doctors.error) throw new Error('Recipient records could not be loaded.')
  const index = new Map()
  for (const row of patients.data || []) index.set('patient:' + row.id, row)
  for (const row of doctors.data || []) index.set('doctor:' + row.id, row)
  return index
}

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')
  const admin = await getPlatformAdminFromRequest(supabase, req)
  if (!admin) return jsonError(res, 403, 'Only an authenticated platform administrator can dispatch campaigns.')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return jsonError(res, 405, 'Method not allowed.')
  }

  const campaignId = clean(req.body?.campaignId, 180)
  if (!campaignId) return jsonError(res, 400, 'campaignId is required.')
  const { data: campaign, error: campaignError } = await supabase.from('gd_health_campaigns')
    .select('id,title,message,status,target_audience,scheduled_at,metadata').eq('id', campaignId).maybeSingle()
  if (campaignError) return jsonError(res, 500, 'Campaign could not be loaded.')
  if (!campaign) return jsonError(res, 404, 'Campaign not found.')
  if (campaign.status !== 'active') return jsonError(res, 409, 'Publish the campaign before dispatching external messages.')
  if (campaign.scheduled_at && new Date(campaign.scheduled_at).getTime() > Date.now()) {
    return jsonError(res, 409, 'This campaign is scheduled for a future date and cannot be sent yet.')
  }

  const configuredChannels = Array.isArray(campaign.metadata?.deliveryChannels)
    ? campaign.metadata.deliveryChannels
    : String(campaign.metadata?.deliveryChannels || '').split(',')
  const requestedChannels = Array.isArray(req.body?.channels) ? req.body.channels : configuredChannels
  const channels = [...new Set(requestedChannels.map((value) => clean(value, 24).toLowerCase()).filter((value) => ALLOWED_CHANNELS.includes(value)))]
  if (!channels.length) return jsonError(res, 400, 'Select at least one configured external delivery channel.')
  const missing = missingProviderConfig(channels)
  if (missing.length) return jsonError(res, 503, 'Campaign delivery is not configured for every selected channel.', { missingConfiguration: missing })

  const audience = String(campaign.target_audience || 'general_public').toLowerCase()
  const actorTypes = audience === 'patients' ? ['patient'] : audience === 'doctors' ? ['doctor'] : ['patient', 'doctor']
  const { data: consentRows, error: consentError } = await supabase.from('gd_campaign_channel_consents')
    .select('actor_type,actor_id,channel,consent_given')
    .in('actor_type', actorTypes).in('channel', channels).eq('consent_given', true).is('withdrawn_at', null).limit(5000)
  if (consentError) return jsonError(res, 500, 'Campaign consent records could not be loaded.')
  const recipientRows = consentRows || []
  if (!recipientRows.length) return res.json({ campaignId, queued: 0, sent: 0, failed: 0, skipped: 0, pending: 0, message: 'No recipients have opted in to the selected channels.' })

  let recipientIndex
  try { recipientIndex = await fetchRecipients(supabase, recipientRows) } catch {
    return jsonError(res, 500, 'Campaign recipient profiles could not be loaded.')
  }

  const now = new Date().toISOString()
  const toInsert = recipientRows.map((consent) => {
    const recipient = recipientIndex.get(consent.actor_type + ':' + consent.actor_id)
    const destination = consent.channel === 'email'
      ? (validEmail(recipient?.email) ? String(recipient.email).trim().toLowerCase() : '')
      : consent.actor_type === 'patient' ? normalizeNigerianPhone(recipient?.phone) : ''
    const destinationHash = destination ? crypto.createHash('sha256').update(consent.channel + ':' + destination.toLowerCase()).digest('hex') : null
    const idempotencyKey = crypto.createHash('sha256').update(campaignId + ':' + consent.actor_type + ':' + consent.actor_id + ':' + consent.channel).digest('hex')
    return {
      id: makeId('delivery'), campaign_id: campaignId, actor_type: consent.actor_type, actor_id: consent.actor_id,
      channel: consent.channel, recipient_hash: destinationHash, idempotency_key: idempotencyKey,
      status: destination ? 'queued' : 'skipped', attempts: 0,
      last_error_code: destination ? null : 'destination_unavailable', created_at: now, updated_at: now,
    }
  })

  const { error: insertError } = await supabase.from('gd_campaign_deliveries')
    .upsert(toInsert, { onConflict: 'campaign_id,actor_type,actor_id,channel', ignoreDuplicates: true })
  if (insertError) return jsonError(res, 500, 'Campaign delivery queue could not be created.')

  const { data: queueRows, error: queueError } = await supabase.from('gd_campaign_deliveries')
    .select('id,actor_type,actor_id,channel,status,attempts').eq('campaign_id', campaignId).eq('status', 'queued')
    .in('channel', channels).order('created_at', { ascending: true }).limit(MAX_BATCH)
  if (queueError) return jsonError(res, 500, 'Campaign delivery queue could not be read.')

  const counters = { sent: 0, failed: 0, claimed: 0, skipped: toInsert.filter((row) => row.status === 'skipped').length }
  const recipientByKey = new Map()
  for (const consent of recipientRows) {
    const recipient = recipientIndex.get(consent.actor_type + ':' + consent.actor_id)
    recipientByKey.set(consent.actor_type + ':' + consent.actor_id + ':' + consent.channel,
      consent.channel === 'email' ? recipient?.email : consent.actor_type === 'patient' ? recipient?.phone : '')
  }

  await Promise.all((queueRows || []).map(async (row) => {
    const { data: currentConsent } = await supabase.from('gd_campaign_channel_consents')
      .select('consent_given,withdrawn_at').eq('actor_type', row.actor_type).eq('actor_id', row.actor_id).eq('channel', row.channel).maybeSingle()
    if (!currentConsent?.consent_given || currentConsent.withdrawn_at) {
      await supabase.from('gd_campaign_deliveries').update({
        status: 'skipped', last_error_code: 'consent_withdrawn', updated_at: new Date().toISOString(),
      }).eq('id', row.id).eq('status', 'queued')
      counters.skipped += 1
      return
    }

    const { data: claimed, error: claimError } = await supabase.rpc('gd_claim_campaign_delivery', { p_delivery_id: row.id })
    const claimRow = Array.isArray(claimed) ? claimed[0] : claimed
    if (claimError || !claimRow) return
    counters.claimed += 1

    const destinationRaw = recipientByKey.get(row.actor_type + ':' + row.actor_id + ':' + row.channel)
    const destination = row.channel === 'email' ? String(destinationRaw || '').trim().toLowerCase() : normalizeNigerianPhone(destinationRaw)
    try {
      let providerPayload
      if (row.channel === 'sms') providerPayload = await sendSms(destination, campaign.title, campaign.message)
      else if (row.channel === 'whatsapp') providerPayload = await sendWhatsApp(destination, campaign.title, campaign.message)
      else providerPayload = await sendEmail(destination, campaign.title, campaign.message)

      await supabase.from('gd_campaign_deliveries').update({
        status: 'sent', provider_message_id: safeProviderId(providerPayload) || null,
        last_error_code: null, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', row.id).eq('status', 'sending')
      counters.sent += 1
    } catch (error) {
      await supabase.from('gd_campaign_deliveries').update({
        status: 'failed', last_error_code: clean(error?.providerCode || error?.code || ('http_' + (error?.status || 0)), 80) || 'provider_error',
        updated_at: new Date().toISOString(),
      }).eq('id', row.id).eq('status', 'sending')
      counters.failed += 1
    }
  }))

  const { count: pendingCount } = await supabase.from('gd_campaign_deliveries')
    .select('id', { count: 'exact', head: true }).eq('campaign_id', campaignId).eq('status', 'queued').in('channel', channels)
  await tryAudit(supabase, {
    actorId: admin.id, actorType: 'admin', action: 'population_campaign_dispatch_attempted',
    resourceType: 'gd_health_campaigns', resourceId: campaignId,
    riskLevel: counters.failed ? 'high' : 'medium',
    metadata: { channels, claimed: counters.claimed, sent: counters.sent, failed: counters.failed, skipped: counters.skipped, pending: pendingCount || 0 },
  })
  return res.json({
    campaignId, ...counters, pending: pendingCount || 0, batchLimit: MAX_BATCH,
    message: pendingCount > 0
      ? 'This batch was processed. Dispatch again to continue the remaining queue.'
      : 'Dispatch batch completed. Sent means accepted by the provider, not confirmed delivered.',
  })
}
