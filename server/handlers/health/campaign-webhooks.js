import crypto from 'node:crypto'
import { db, jsonError } from '../_healthCore.js'
import { normalizeNigerianPhone } from './campaign-delivery-core.js'

function secretMatches(req) {
  const expected = String(process.env.TERMII_WEBHOOK_SECRET || process.env.CAMPAIGN_WEBHOOK_SECRET || '').trim()
  if (!expected) return false
  const received = String(req.headers?.['x-termii-webhook-secret'] || req.headers?.['x-webhook-secret'] || req.headers?.authorization?.replace(/^Bearer\s+/i, '') || '').trim()
  const left = Buffer.from(received)
  const right = Buffer.from(expected)
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right)
}

function deliveryStatus(body) {
  const value = String(body?.status || body?.delivery_status || body?.data?.status || body?.data?.delivery_status || '').trim().toLowerCase()
  if (['delivered', 'delivery_success', 'success'].includes(value)) return 'delivered'
  if (['failed', 'undelivered', 'rejected', 'expired', 'delivery_failed'].includes(value)) return 'failed'
  if (['sent', 'accepted', 'queued', 'submitted'].includes(value)) return 'sent'
  return ''
}

export async function deliveryReceiptHandler(req, res) {
  if (!secretMatches(req)) return jsonError(res, 401, 'A valid messaging provider webhook secret is required.')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return jsonError(res, 405, 'Method not allowed.')
  }
  const supabase = db()
  if (!supabase) return jsonError(res, 503, 'Supabase is not configured.')
  const payload = req.body || {}
  const providerMessageId = String(payload.message_id || payload.messageId || payload.id || payload.data?.message_id || payload.data?.id || '').trim().slice(0, 180)
  const status = deliveryStatus(payload)
  if (!providerMessageId || !status) return jsonError(res, 400, 'A provider message id and recognized delivery status are required.')

  const { data: row, error: lookupError } = await supabase.from('gd_campaign_deliveries')
    .select('id,status,attempts,max_attempts').eq('provider_message_id', providerMessageId).maybeSingle()
  if (lookupError) return jsonError(res, 503, 'Delivery receipt could not be matched.')
  if (!row) return jsonError(res, 404, 'Delivery receipt does not match a campaign message.')

  const now = new Date().toISOString()
  const updates = { provider_status: status, receipt_at: now, updated_at: now }
  if (status === 'delivered') {
    updates.status = 'delivered'
    updates.delivered_at = now
    updates.next_attempt_at = null
  } else if (status === 'failed' && row.status !== 'delivered' && row.status !== 'queued') {
    const attempts = Number(row.attempts || 0)
    const maxAttempts = Number(row.max_attempts || 5)
    if (attempts < maxAttempts) {
      updates.status = 'queued'
      updates.next_attempt_at = new Date(Date.now() + Math.min(6 * 60 * 60, 60 * (2 ** Math.max(0, attempts - 1))) * 1000).toISOString()
      updates.last_error_code = 'provider_delivery_failed'
    } else {
      updates.status = 'failed'
      updates.next_attempt_at = null
      updates.last_error_code = 'provider_delivery_failed_max_attempts'
    }
  }
  const { error: updateError } = await supabase.from('gd_campaign_deliveries').update(updates).eq('id', row.id)
  if (updateError) return jsonError(res, 503, 'Delivery receipt could not be persisted.')
  return res.json({ received: true, deliveryId: row.id, status: updates.status || row.status })
}

function phoneVariants(rawPhone) {
  const normalized = normalizeNigerianPhone(rawPhone)
  if (!normalized) return []
  return [...new Set([normalized, `+${normalized}`, `0${normalized.slice(3)}`])]
}

function contactHash(channel, phone) {
  const secret = String(process.env.GD_SUPPRESSION_HASH_SECRET || process.env.JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!secret) throw new Error('Campaign suppression hashing secret is missing.')
  return crypto.createHmac('sha256', secret).update(`${channel}:${phone.toLowerCase()}`).digest('hex')
}

function inboundFields(body) {
  const phone = body?.phone_number || body?.msisdn || body?.from || body?.sender || body?.data?.phone_number || body?.data?.msisdn || body?.data?.from || ''
  const keyword = body?.keyword || body?.text || body?.message || body?.body || body?.data?.text || body?.data?.message || ''
  const channelText = String(body?.channel || body?.data?.channel || body?.type || '').toLowerCase()
  return { phone, keyword: String(keyword).trim().split(/\s+/)[0].toUpperCase(), channelText }
}

export async function campaignOptOutHandler(req, res) {
  if (!secretMatches(req)) return jsonError(res, 401, 'A valid messaging provider webhook secret is required.')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return jsonError(res, 405, 'Method not allowed.')
  }
  const supabase = db()
  if (!supabase) return jsonError(res, 503, 'Supabase is not configured.')
  const { phone, keyword, channelText } = inboundFields(req.body || {})
  const variants = phoneVariants(phone)
  if (!variants.length) return jsonError(res, 400, 'A valid mobile number is required.')
  if (!['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'START', 'UNSTOP'].includes(keyword)) {
    return res.json({ received: true, processed: false, message: 'No recognized opt-out keyword was received.' })
  }
  const channels = channelText.includes('whatsapp') ? ['whatsapp'] : channelText.includes('sms') ? ['sms'] : ['sms', 'whatsapp']
  const normalized = normalizeNigerianPhone(phone)
  const hashes = channels.map((channel) => ({ channel, recipient_hash: contactHash(channel, normalized) }))
  const suppress = ['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(keyword)

  const [patients, doctors] = await Promise.all([
    supabase.from('patients').select('id').in('phone', variants),
    supabase.from('doctors').select('id').in('phone', variants),
  ])
  if (patients.error || doctors.error) return jsonError(res, 503, 'Opt-out preferences could not be synchronized.')
  const actorRows = [
    ['patient', (patients.data || []).map((item) => item.id)],
    ['doctor', (doctors.data || []).map((item) => item.id)],
  ]
  if (suppress) {
    for (const [actorType, actorIds] of actorRows) {
      if (!actorIds.length) continue
      const { error } = await supabase.from('gd_campaign_channel_consents').update({
        consent_given: false, withdrawn_at: new Date().toISOString(), source: 'provider_stop_keyword', updated_at: new Date().toISOString(),
      }).eq('actor_type', actorType).in('actor_id', actorIds).in('channel', channels)
      if (error) return jsonError(res, 503, 'The opt-out was saved, but preference synchronization needs retry.')
    }
    const { error: suppressionError } = await supabase.from('gd_campaign_suppressions').upsert(
      hashes.map((row) => ({ ...row, source: 'provider_keyword', keyword, suppressed_at: new Date().toISOString() })),
      { onConflict: 'channel,recipient_hash' },
    )
    if (suppressionError) return jsonError(res, 503, 'The contact preferences were withdrawn, but suppression persistence needs retry.')
  } else {
    const { error: removalError } = await supabase.from('gd_campaign_suppressions').delete().in('recipient_hash', hashes.map((row) => row.recipient_hash))
    if (removalError) return jsonError(res, 503, 'The start keyword could not be processed.')
  }
  return res.json({ received: true, processed: true, suppressed: suppress, channels })
}
