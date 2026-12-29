import crypto from 'node:crypto'
import { db, jsonError } from '../_healthCore.js'
import { dispatchCampaignBatch } from './campaign-delivery-core.js'

function cronAuthorized(req) {
  const expected = String(process.env.CRON_SECRET || '').trim()
  if (!expected) return false
  const received = String(req.headers?.authorization?.replace(/^Bearer\s+/i, '') || req.headers?.['x-cron-secret'] || '').trim()
  const left = Buffer.from(received)
  const right = Buffer.from(expected)
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right)
}

export default async function campaignDeliveryWorker(req, res) {
  if (!cronAuthorized(req)) return jsonError(res, 401, 'A valid scheduler credential is required.')
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST')
    return jsonError(res, 405, 'Method not allowed.')
  }
  const supabase = db()
  if (!supabase) return jsonError(res, 503, 'Supabase is not configured.')
  const { data: campaigns, error } = await supabase.from('gd_health_campaigns')
    .select('id,scheduled_at,metadata').eq('status', 'active').order('scheduled_at', { ascending: true, nullsFirst: true }).limit(100)
  if (error) return jsonError(res, 503, 'Scheduled campaign queue could not be read.')
  const now = Date.now()
  const due = (campaigns || []).filter((campaign) => !campaign.scheduled_at || new Date(campaign.scheduled_at).getTime() <= now).slice(0, 4)
  const results = []
  for (const campaign of due) {
    const configured = Array.isArray(campaign.metadata?.deliveryChannels)
      ? campaign.metadata.deliveryChannels : String(campaign.metadata?.deliveryChannels || '').split(',')
    try {
      const result = await dispatchCampaignBatch(supabase, campaign.id, configured, { id: 'scheduled-campaign-worker', type: 'cron' })
      results.push({ campaignId: campaign.id, status: result.status, sent: result.body?.sent || 0, failed: result.body?.failed || 0, pending: result.body?.pending || 0 })
    } catch (dispatchError) {
      console.error('Scheduled campaign dispatch failed:', { campaignId: campaign.id, message: dispatchError.message })
      results.push({ campaignId: campaign.id, status: 503, error: 'Dispatch failed.' })
    }
  }
  return res.json({ processedCampaigns: results.length, results, message: 'Scheduled campaign batch finished.' })
}
