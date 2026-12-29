import crypto from 'node:crypto'
import nodemailer from 'nodemailer'
import { clean, db, getPlatformAdminFromRequest, jsonError, makeId, tryAudit } from '../_healthCore.js'

const ALLOWED_CHANNELS = ['sms', 'whatsapp', 'email']
const MAX_BATCH = 25
const MAX_ATTEMPTS = 5

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())
}

export function normalizeNigerianPhone(value) {
  let phone = String(value || '').replace(/[^\d+]/g, '')
  if (phone.startsWith('+')) phone = phone.slice(1)
  if (phone.startsWith('0')) phone = '234' + phone.slice(1)
  if (!phone.startsWith('234') || phone.length < 13 || phone.length > 14) return ''
  return phone
}

function suppressionHash(channel, destination) {
  const secret = String(process.env.GD_SUPPRESSION_HASH_SECRET || process.env.JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!secret) throw new Error('GD_SUPPRESSION_HASH_SECRET or JWT_SECRET is required for campaign suppression.')
  return crypto.createHmac('sha256', secret).update(`${channel}:${String(destination).toLowerCase()}`).digest('hex')
}

function safeProviderId(payload) {
  return String(payload?.message_id || payload?.messageId || payload?.id || payload?.data?.message_id || payload?.data?.id || '').slice(0, 180)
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
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: config.apiKey, ...body }), signal: AbortSignal.timeout(6500),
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
  return postTermii('/api/sms/send', { to: destination, from: config.smsSender, sms: `${subject}\n\n${message}`, type: 'plain', channel: 'generic' })
}

async function sendWhatsApp(destination, subject, message) {
  const config = termiiConfig()
  return postTermii('/api/send/template', {
    phone_number: destination, device_id: config.whatsappDeviceId, template_id: config.whatsappTemplateId,
    data: { [config.whatsappVariable]: `${subject}\n\n${message}` },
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
    from: `"${fromName}" <${process.env.SMTP_FROM}>`, to: destination, subject, text: message,
    html: `<main><h2>${htmlEscape(subject)}</h2><p>${htmlEscape(message).replace(/\n/g, '<br>')}</p><p>GlobalDoc</p></main>`,
  })
  return { message_id: result.messageId || '' }
}

async function fetchRecipients(supabase, consentRows) {
  const patientIds = [...new Set(consentRows.filter((row) => row.actor_type === 'patient').map((row) => row.actor_id))]
  const doctorIds = [...new Set(consentRows.filter((row) => row.actor_type === 'doctor').map((row) => row.actor_id))]
  const [patients, doctors] = await Promise.all([
    patientIds.length ? supabase.from('patients').select('id,name,email,phone').in('id', patientIds) : Promise.resolve({ data: [], error: null }),
    doctorIds.length ? supabase.from('doctors').select('id,name,email,phone').in('id', doctorIds) : Promise.resolve({ data: [], error: null }),
  ])
  if (patients.error || doctors.error) throw new Error('Recipient records could not be loaded.')
  const index = new Map()
  for (const row of patients.data || []) index.set(`patient:${row.id}`, row)
  for (const row of doctors.data || []) index.set(`doctor:${row.id}`, row)
  return index
}

function destinationFor(consent, recipient) {
  if (consent.channel === 'email') return validEmail(recipient?.email) ? String(recipient.email).trim().toLowerCase() : ''
  return normalizeNigerianPhone(recipient?.phone)
}

function nextRetryAt(attempt) {
  const delaySeconds = Math.min(6 * 60 * 60, 60 * (2 ** Math.max(0, attempt - 1)))
  return new Date(Date.now() + delaySeconds * 1000).toISOString()
}

async function readSuppressedHashes(supabase, rows) {
  const hashes = [...new Set(rows.map((row) => row.recipient_hash).filter(Boolean))]
  if (!hashes.length) return new Set()
  const { data, error } = await supabase.from('gd_campaign_suppressions')
    .select('channel,recipient_hash').in('recipient_hash', hashes)
  if (error) throw new Error('Campaign suppression records could not be checked.')
  return new Set((data || []).map((row) => `${row.channel}:${row.recipient_hash}`))
}

export async function dispatchCampaignBatch(supabase, campaignId, channelOverride, actor) {
  const { data: campaign, error: campaignError } = await supabase.from('gd_health_campaigns')
    .select('id,title,message,status,target_audience,scheduled_at,metadata').eq('id', campaignId).maybeSingle()
  if (campaignError) return { status: 500, body: { error: 'Campaign could not be loaded.' } }
  if (!campaign) return { status: 404, body: { error: 'Campaign not found.' } }
  if (campaign.status !== 'active') return { status: 409, body: { error: 'Publish the campaign before dispatching external messages.' } }
  if (campaign.scheduled_at && new Date(campaign.scheduled_at).getTime() > Date.now()) {
    return { status: 409, body: { error: 'This campaign is scheduled for a future date and cannot be sent yet.' } }
  }

  const configuredChannels = Array.isArray(campaign.metadata?.deliveryChannels)
    ? campaign.metadata.deliveryChannels : String(campaign.metadata?.deliveryChannels || '').split(',')
  const requested = Array.isArray(channelOverride) ? channelOverride : configuredChannels
  const channels = [...new Set(requested.map((value) => clean(value, 24).toLowerCase()).filter((value) => ALLOWED_CHANNELS.includes(value)))]
  if (!channels.length) return { status: 400, body: { error: 'Select at least one configured external delivery channel.' } }
  const missing = missingProviderConfig(channels)
  if (missing.length) return { status: 503, body: { error: 'Campaign delivery is not configured for every selected channel.', missingConfiguration: missing } }

  const audience = String(campaign.target_audience || 'general_public').toLowerCase()
  const actorTypes = audience === 'patients' ? ['patient'] : audience === 'doctors' ? ['doctor'] : ['patient', 'doctor']
  const { data: consentRows, error: consentError } = await supabase.from('gd_campaign_channel_consents')
    .select('actor_type,actor_id,channel,consent_given').in('actor_type', actorTypes).in('channel', channels)
    .eq('consent_given', true).is('withdrawn_at', null).limit(5000)
  if (consentError) return { status: 500, body: { error: 'Campaign consent records could not be loaded.' } }
  if (!consentRows?.length) return { status: 200, body: { campaignId, queued: 0, sent: 0, failed: 0, skipped: 0, pending: 0, message: 'No recipients have opted in to the selected channels.' } }

  let recipients
  try { recipients = await fetchRecipients(supabase, consentRows) } catch {
    return { status: 500, body: { error: 'Campaign recipient profiles could not be loaded.' } }
  }
  let queueRows = consentRows.map((consent) => {
    const destination = destinationFor(consent, recipients.get(`${consent.actor_type}:${consent.actor_id}`))
    const destinationHash = destination ? suppressionHash(consent.channel, destination) : null
    const idempotencyKey = crypto.createHash('sha256').update(`${campaignId}:${consent.actor_type}:${consent.actor_id}:${consent.channel}`).digest('hex')
    return {
      id: makeId('delivery'), campaign_id: campaignId, actor_type: consent.actor_type, actor_id: consent.actor_id,
      channel: consent.channel, recipient_hash: destinationHash, idempotency_key: idempotencyKey,
      status: destination ? 'queued' : 'skipped', attempts: 0, max_attempts: MAX_ATTEMPTS,
      next_attempt_at: null, last_error_code: destination ? null : 'destination_unavailable',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }
  })
  let suppressed
  try { suppressed = await readSuppressedHashes(supabase, queueRows) } catch {
    return { status: 503, body: { error: 'Campaign suppression checks are unavailable; no messages were sent.' } }
  }
  queueRows = queueRows.map((row) => suppressed.has(`${row.channel}:${row.recipient_hash}`)
    ? { ...row, status: 'skipped', last_error_code: 'recipient_suppressed' } : row)

  const { error: insertError } = await supabase.from('gd_campaign_deliveries')
    .upsert(queueRows, { onConflict: 'campaign_id,actor_type,actor_id,channel', ignoreDuplicates: true })
  if (insertError) return { status: 500, body: { error: 'Campaign delivery queue could not be created.' } }
  const { data: rows, error: queueError } = await supabase.from('gd_campaign_deliveries')
    .select('id,actor_type,actor_id,channel,recipient_hash,status,attempts,max_attempts,next_attempt_at')
    .eq('campaign_id', campaignId).eq('status', 'queued').in('channel', channels)
    .or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`)
    .order('created_at', { ascending: true }).limit(MAX_BATCH)
  if (queueError) return { status: 500, body: { error: 'Campaign delivery queue could not be read.' } }

  const counters = { sent: 0, failed: 0, claimed: 0, skipped: queueRows.filter((row) => row.status === 'skipped').length, retryScheduled: 0 }
  const recipientByKey = new Map()
  for (const consent of consentRows) {
    recipientByKey.set(`${consent.actor_type}:${consent.actor_id}:${consent.channel}`,
      destinationFor(consent, recipients.get(`${consent.actor_type}:${consent.actor_id}`)))
  }

  await Promise.all((rows || []).map(async (row) => {
    const { data: currentConsent, error: currentConsentError } = await supabase.from('gd_campaign_channel_consents')
      .select('consent_given,withdrawn_at').eq('actor_type', row.actor_type).eq('actor_id', row.actor_id).eq('channel', row.channel).maybeSingle()
    if (currentConsentError) return
    if (!currentConsent?.consent_given || currentConsent.withdrawn_at) {
      await supabase.from('gd_campaign_deliveries').update({ status: 'skipped', last_error_code: 'consent_withdrawn', updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'queued')
      counters.skipped += 1
      return
    }
    if (row.recipient_hash) {
      const { data: suppression, error: suppressionError } = await supabase.from('gd_campaign_suppressions')
        .select('recipient_hash').eq('channel', row.channel).eq('recipient_hash', row.recipient_hash).maybeSingle()
      if (suppressionError) return
      if (suppression) {
        await supabase.from('gd_campaign_deliveries').update({ status: 'skipped', last_error_code: 'recipient_suppressed', updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'queued')
        counters.skipped += 1
        return
      }
    }

    const { data: claimed, error: claimError } = await supabase.rpc('gd_claim_campaign_delivery', { p_delivery_id: row.id })
    const claimRow = Array.isArray(claimed) ? claimed[0] : claimed
    if (claimError || !claimRow) return
    counters.claimed += 1
    const destination = recipientByKey.get(`${row.actor_type}:${row.actor_id}:${row.channel}`) || ''
    try {
      let payload
      if (row.channel === 'sms') payload = await sendSms(destination, campaign.title, campaign.message)
      else if (row.channel === 'whatsapp') payload = await sendWhatsApp(destination, campaign.title, campaign.message)
      else payload = await sendEmail(destination, campaign.title, campaign.message)
      const { error: sentError } = await supabase.from('gd_campaign_deliveries').update({
        status: 'sent', provider_message_id: safeProviderId(payload) || null, provider_status: 'accepted',
        last_error_code: null, next_attempt_at: null, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', row.id).eq('status', 'sending')
      if (sentError) throw new Error('delivery_state_update_failed')
      counters.sent += 1
    } catch (error) {
      const attempts = Number(claimRow.attempts || 1)
      const canRetry = attempts < Number(claimRow.max_attempts || MAX_ATTEMPTS)
      const update = {
        status: canRetry ? 'queued' : 'failed',
        next_attempt_at: canRetry ? nextRetryAt(attempts) : null,
        last_error_code: clean(error?.providerCode || error?.code || `http_${error?.status || 0}`, 80) || 'provider_error',
        provider_status: 'send_failed', updated_at: new Date().toISOString(),
      }
      await supabase.from('gd_campaign_deliveries').update(update).eq('id', row.id).eq('status', 'sending')
      counters.failed += 1
      if (canRetry) counters.retryScheduled += 1
    }
  }))

  const { count: pendingCount } = await supabase.from('gd_campaign_deliveries')
    .select('id', { count: 'exact', head: true }).eq('campaign_id', campaignId).eq('status', 'queued').in('channel', channels)
  await tryAudit(supabase, {
    actorId: actor.id, actorType: actor.type,
    action: actor.type === 'cron' ? 'population_campaign_retry_batch' : 'population_campaign_dispatch_attempted',
    resourceType: 'gd_health_campaigns', resourceId: campaignId,
    riskLevel: counters.failed ? 'high' : 'medium',
    metadata: { channels, claimed: counters.claimed, sent: counters.sent, failed: counters.failed, skipped: counters.skipped, retryScheduled: counters.retryScheduled, pending: pendingCount || 0 },
  })
  return {
    status: 200,
    body: {
      campaignId, ...counters, pending: pendingCount || 0, batchLimit: MAX_BATCH,
      message: pendingCount > 0 ? 'Batch processed. Remaining messages are queued for scheduled retry or the next dispatch.' : 'Dispatch batch completed. Provider acceptance is not a delivery receipt.',
    },
  }
}

export default async function handler(req, res) {
  const supabase = db()
  if (!supabase) return jsonError(res, 500, 'Supabase is not configured.')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return jsonError(res, 405, 'Method not allowed.')
  }
  const admin = await getPlatformAdminFromRequest(supabase, req)
  if (!admin) return jsonError(res, 403, 'Only an authenticated platform administrator can dispatch campaigns.')
  const campaignId = clean(req.body?.campaignId, 180)
  if (!campaignId) return jsonError(res, 400, 'campaignId is required.')
  try {
    const result = await dispatchCampaignBatch(supabase, campaignId, req.body?.channels, { id: admin.id, type: 'admin' })
    return res.status(result.status).json(result.body)
  } catch (error) {
    console.error('Campaign batch failed:', error.message)
    return jsonError(res, 503, 'Campaign delivery could not be completed safely.')
  }
}
