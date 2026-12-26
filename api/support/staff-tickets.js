import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const BUCKET = process.env.SUPPORT_BUCKET || 'support-documents'

function getDb() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
}

function clean(value, max = 3000) {
  return String(value || '').replace(/[<>]/g, '').trim().slice(0, max)
}

function cookie(req) {
  const value = String(req.headers.cookie || '').split(';').map((item) => item.trim()).find((item) => item.startsWith('gd_support_session='))
  return value ? decodeURIComponent(value.slice('gd_support_session='.length)) : ''
}

async function staffEmail(db, req) {
  const token = cookie(req)
  if (!token) return ''
  const hash = createHash('sha256').update(token).digest('hex')
  const { data } = await db.from('support_staff_sessions').select('staff_email')
    .eq('token_hash', hash).is('revoked_at', null).gt('expires_at', new Date().toISOString()).maybeSingle()
  return String(data?.staff_email || '').trim().toLowerCase()
}

async function attachFiles(db, tickets) {
  const rows = Array.isArray(tickets) ? tickets : []
  if (!rows.length) return rows
  const ids = rows.map((ticket) => ticket.id)
  const { data: files, error } = await db.from('support_files').select('*').in('ticket_id', ids).order('created_at', { ascending: true })
  if (error) return rows.map((ticket) => ({ ...ticket, support_files: [], support_files_error: error.message }))
  const grouped = {}
  for (const file of files || []) {
    let fileUrl = null
    if (file.file_path) {
      const signed = await db.storage.from(file.storage_bucket || BUCKET).createSignedUrl(file.file_path, 15 * 60)
      if (!signed.error) fileUrl = signed.data?.signedUrl || null
    }
    if (!grouped[file.ticket_id]) grouped[file.ticket_id] = []
    grouped[file.ticket_id].push({ ...file, file_url: fileUrl })
  }
  return rows.map((ticket) => ({ ...ticket, support_files: grouped[ticket.id] || [] }))
}

export default async function handler(req, res) {
  const db = getDb()
  if (!db) return res.status(500).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required for support staff inbox.' })
  const email = await staffEmail(db, req)
  if (!email) return res.status(401).json({ error: 'Support staff login required.' })

  if (req.method === 'GET') {
    let query = db.from('support_tickets').select('*').eq('assigned_to', email).order('created_at', { ascending: false }).limit(100)
    if (req.query?.status && req.query.status !== 'all') query = query.eq('status', clean(req.query.status, 40))
    const { data, error } = await query
    if (error) return res.status(500).json({ error: error.message })
    return res.json({ tickets: await attachFiles(db, data || []), staffEmail: email })
  }

  if (req.method === 'PATCH') {
    const caseId = clean(req.body?.caseId, 120)
    if (!caseId) return res.status(400).json({ error: 'caseId is required.' })
    const updates = { updated_at: new Date().toISOString() }
    if (req.body?.status) updates.status = clean(req.body.status, 40)
    if (req.body?.notes !== undefined) updates.notes = clean(req.body.notes, 5000)
    const { data, error } = await db.from('support_tickets').update(updates)
      .eq('id', caseId).eq('assigned_to', email).select('*').maybeSingle()
    if (error) return res.status(500).json({ error: error.message })
    if (!data) return res.status(404).json({ error: 'The case is no longer assigned to your account.' })
    const [ticket] = await attachFiles(db, [data])
    return res.json({ ticket: ticket || data, message: 'Case updated.' })
  }

  res.setHeader('Allow', 'GET, PATCH')
  return res.status(405).json({ error: 'Method not allowed.' })
}
