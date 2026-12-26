import { randomBytes, createHash } from 'node:crypto'
import nodemailer from 'nodemailer'
import { createClient } from '@supabase/supabase-js'

const SUPPORT_BUCKET = process.env.SUPPORT_BUCKET || 'support-documents'

function getSupabaseClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())
}

function smtpSettings() {
  const user = process.env.SMTP_USER || process.env.EMAIL_USER || process.env.MAIL_USER || process.env.GMAIL_USER || ''
  const pass = process.env.SMTP_PASS || process.env.SMTP_PASSWORD || process.env.EMAIL_PASS || process.env.MAIL_PASS || process.env.GMAIL_APP_PASSWORD || ''
  const host = process.env.SMTP_HOST || process.env.EMAIL_HOST || 'smtp.gmail.com'
  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || 587)
  const secure = process.env.SMTP_SECURE !== undefined ? String(process.env.SMTP_SECURE).toLowerCase() === 'true' : port === 465
  return { user, pass, host, port, secure, from: process.env.SMTP_FROM || process.env.EMAIL_FROM || user }
}

function cookieValue(req, name) {
  const cookie = String(req.headers.cookie || '')
  const match = cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith(name + '='))
  return match ? decodeURIComponent(match.slice(name.length + 1)) : ''
}

function hashToken(value) {
  return createHash('sha256').update(String(value || '')).digest('hex')
}

async function isPlatformAdminRequest(supabase, req) {
  const email = String(req.headers['x-admin-email'] || '').trim().toLowerCase()
  const password = String(req.headers['x-admin-password'] || '').trim()
  if (!email || !password) return false
  const { data: admin, error: adminError } = await supabase.from('admins').select('email,password').eq('email', email).maybeSingle()
  if (adminError || !admin?.password) return false
  const { data: valid, error } = await supabase.rpc('check_password', { pass: password, hashed: admin.password })
  return !error && valid === true
}

async function attachFiles(supabase, tickets, signedUrlSeconds = 60 * 15) {
  const rows = Array.isArray(tickets) ? tickets : []
  if (rows.length === 0) return rows

  const ids = rows.map((ticket) => ticket.id).filter(Boolean)
  if (ids.length === 0) return rows.map((ticket) => ({ ...ticket, support_files: [] }))

  const { data: files, error } = await supabase
    .from('support_files')
    .select('*')
    .in('ticket_id', ids)
    .order('created_at', { ascending: true })

  if (error) return rows.map((ticket) => ({ ...ticket, support_files: [], support_files_error: error.message }))

  const enhancedFiles = []
  for (const file of files || []) {
    let fileUrl = null
    const bucket = file.storage_bucket || SUPPORT_BUCKET
    if (file.file_path) {
      const signed = await supabase.storage.from(bucket).createSignedUrl(file.file_path, signedUrlSeconds)
      if (!signed.error && signed.data?.signedUrl) fileUrl = signed.data.signedUrl
    } else if (file.file_url) {
      fileUrl = file.file_url
    }
    enhancedFiles.push({ ...file, file_url: fileUrl })
  }

  const grouped = enhancedFiles.reduce((acc, file) => {
    if (!acc[file.ticket_id]) acc[file.ticket_id] = []
    acc[file.ticket_id].push(file)
    return acc
  }, {})

  return rows.map((ticket) => ({ ...ticket, support_files: grouped[ticket.id] || [] }))
}

async function createStaffAccessLink(supabase, ticket, staffEmail) {
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const { error } = await supabase.from('support_staff_access_tokens').insert({
    id: `staff-access-${randomBytes(8).toString('hex')}`,
    ticket_id: ticket.id,
    staff_email: staffEmail,
    token_hash: hashToken(token),
    expires_at: expiresAt,
    used_at: null,
    created_at: new Date().toISOString(),
  })
  if (error) return { sent: false, reason: error.message }

  const smtp = smtpSettings()
  if (!smtp.user || !smtp.pass) {
    await supabase.from('support_staff_access_tokens').delete().eq('token_hash', hashToken(token))
    return { sent: false, reason: 'SMTP credentials are not configured.' }
  }

  const appBase = String(process.env.APP_BASE_URL || process.env.VITE_PUBLIC_APP_URL || 'https://globaldoctorplatform.vercel.app').replace(/\/+$/, '')
  const accessUrl = `${appBase}/support/staff?token=${encodeURIComponent(token)}`
  try {
    const transporter = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: { user: smtp.user, pass: smtp.pass } })
    await transporter.sendMail({
      from: `"GlobalDoctorConnect Support" <${smtp.from}>`,
      to: staffEmail,
      subject: `Support case assigned: ${ticket.id}`,
      text: [
        'A GlobalDoctorConnect support case has been assigned to you.',
        `Case ID: ${ticket.id}`,
        `Subject: ${ticket.subject || 'Support request'}`,
        '',
        'Open your secure, single-use staff access link:',
        accessUrl,
        '',
        'This link expires in 24 hours and can be used once. Do not forward it.',
      ].join('\n'),
      html: `<p>A GlobalDoctorConnect support case has been assigned to you.</p><p><strong>Case ID:</strong> ${ticket.id}<br><strong>Subject:</strong> ${String(ticket.subject || 'Support request').replace(/[<>]/g, '')}</p><p><a href="${accessUrl}">Open secure support case</a></p><p>This link expires in 24 hours and can be used once. Do not forward it.</p>`,
    })
    return { sent: true, expiresAt }
  } catch (error) {
    await supabase.from('support_staff_access_tokens').delete().eq('token_hash', hashToken(token))
    return { sent: false, reason: error.message || 'Assignment email could not be sent.' }
  }
}

async function getStaffSession(supabase, req) {
  const token = cookieValue(req, 'gd_support_session')
  if (!token) return null
  const { data, error } = await supabase
    .from('support_staff_sessions')
    .select('*')
    .eq('token_hash', hashToken(token))
    .is('revoked_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error || !data?.staff_email) return null
  return data
}

export default async function handler(req, res) {
  const supabase = getSupabaseClient()
  if (!supabase) return res.status(500).json({ error: 'Supabase is not configured.' })

  if (req.method === 'GET') {
    const { caseId, email, status, assignedTo, mine } = req.query || {}
    const staffMode = mine === '1'
    const adminMode = staffMode ? false : await isPlatformAdminRequest(supabase, req)

    if (staffMode) {
      const staffSession = await getStaffSession(supabase, req)
      if (!staffSession) return res.status(401).json({ error: 'A valid support staff session is required.' })
      let query = supabase.from('support_tickets').select('*').eq('assigned_to', staffSession.staff_email).order('created_at', { ascending: false })
      if (status && status !== 'all') query = query.eq('status', String(status).trim())
      const { data, error } = await query.limit(100)
      if (error) return res.status(500).json({ error: error.message })
      return res.json({ tickets: await attachFiles(supabase, data || [], 15 * 60), staffEmail: staffSession.staff_email })
    }

    if (!adminMode) {
      const normalizedEmail = String(email || '').trim().toLowerCase()
      const normalizedCaseId = String(caseId || '').trim()
      if (!normalizedCaseId || !isValidEmail(normalizedEmail)) {
        return res.status(400).json({ error: 'For privacy, public tracking requires both your Request ID and the email address used when submitting it.' })
      }
      const { data, error } = await supabase.from('support_tickets').select('*')
        .eq('id', normalizedCaseId).eq('email', normalizedEmail).limit(1)
      if (error) return res.status(500).json({ error: error.message })
      const tickets = await attachFiles(supabase, data || [], 15 * 60)
      const publicTickets = tickets.map(({ notes: _notes, assigned_to: _assignedTo, agent_email: _agentEmail, ...ticket }) => ticket)
      return res.json({ tickets: publicTickets })
    }

    let query = supabase.from('support_tickets').select('*').order('created_at', { ascending: false })
    if (caseId) query = query.eq('id', String(caseId).trim())
    if (email) {
      if (!isValidEmail(email)) return res.status(400).json({ error: 'Valid email required.' })
      query = query.eq('email', String(email).trim().toLowerCase())
    }
    if (status && status !== 'all') query = query.eq('status', String(status).trim())
    if (assignedTo) {
      if (!isValidEmail(assignedTo)) return res.status(400).json({ error: 'assignedTo must be a staff email.' })
      query = query.eq('assigned_to', String(assignedTo).trim().toLowerCase())
    }
    const { data, error } = await query.limit(100)
    if (error) return res.status(500).json({ error: error.message })
    return res.json({ tickets: await attachFiles(supabase, data || [], 60 * 60) })
  }

  if (req.method === 'PATCH') {
    if (!(await isPlatformAdminRequest(supabase, req))) return res.status(401).json({ error: 'Platform administrator authentication is required.' })
    const { caseId, status, notes, assignedTo } = req.body || {}
    if (!caseId) return res.status(400).json({ error: 'caseId is required.' })
    const { data: existing, error: existingError } = await supabase.from('support_tickets').select('*').eq('id', String(caseId).trim()).maybeSingle()
    if (existingError) return res.status(500).json({ error: existingError.message })
    if (!existing) return res.status(404).json({ error: 'Support request not found.' })

    const updates = { updated_at: new Date().toISOString() }
    if (status) updates.status = String(status).trim()
    if (notes !== undefined) updates.notes = String(notes || '').trim()

    let nextAssignee = existing.assigned_to || ''
    if (assignedTo !== undefined) {
      nextAssignee = String(assignedTo || '').trim().toLowerCase()
      if (nextAssignee && !isValidEmail(nextAssignee)) {
        return res.status(400).json({ error: 'Assign the case using the staff member’s email address.' })
      }
      updates.assigned_to = nextAssignee || null
      if (nextAssignee) updates.status = status || 'assigned'
    }

    const { data, error } = await supabase
      .from('support_tickets')
      .update(updates)
      .eq('id', String(caseId).trim())
      .select('*')
      .maybeSingle()

    if (error) return res.status(500).json({ error: error.message })
    let assignmentEmail = null

    if (assignedTo !== undefined && nextAssignee && nextAssignee !== String(existing.assigned_to || '').trim().toLowerCase()) {
      assignmentEmail = await createStaffAccessLink(supabase, data || existing, nextAssignee)
      await supabase.from('support_notifications').insert({
        id: `${caseId}-assigned-${randomBytes(5).toString('hex')}`,
        ticket_id: caseId,
        notification_type: 'assigned_to_staff',
        recipient_email: nextAssignee,
        is_read: false,
        created_at: new Date().toISOString(),
      }).then(() => null, () => null)
    }

    const [ticket] = await attachFiles(supabase, data ? [data] : [])
    return res.json({
      ticket: ticket || data,
      assignmentEmail,
      message: assignmentEmail?.sent ? 'Ticket updated and secure assignment email sent.' : 'Ticket updated.',
    })
  }

  res.setHeader('Allow', 'GET, PATCH')
  return res.status(405).json({ error: 'Method not allowed' })
}
