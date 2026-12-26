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


async function handleStaffSession(supabase, req, res) {
  if (req.method === 'GET') {
    const session = await getStaffSession(supabase, req)
    if (!session) return res.status(401).json({ authenticated: false })
    return res.json({ authenticated: true, staff: { email: session.staff_email }, expiresAt: session.expires_at })
  }

  if (req.method === 'POST') {
    const token = String(req.body?.token || '').trim()
    if (!token || token.length < 32) return res.status(400).json({ error: 'A valid one-time access token is required.' })
    const tokenHash = hashToken(token)
    const now = new Date().toISOString()
    const { data: access, error } = await supabase.from('support_staff_access_tokens').select('*')
      .eq('token_hash', tokenHash).is('used_at', null).gt('expires_at', now).maybeSingle()
    if (error) return res.status(500).json({ error: error.message })
    if (!access) return res.status(401).json({ error: 'This access link is invalid, expired, or already used.' })

    const { data: consumed, error: consumeError } = await supabase.from('support_staff_access_tokens')
      .update({ used_at: now }).eq('id', access.id).is('used_at', null).select('id').maybeSingle()
    if (consumeError || !consumed) return res.status(409).json({ error: 'This access link has already been used.' })

    const sessionToken = randomBytes(32).toString('hex')
    const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()
    const { error: sessionError } = await supabase.from('support_staff_sessions').insert({
      id: `support-session-${randomBytes(8).toString('hex')}`,
      staff_email: access.staff_email,
      token_hash: hashToken(sessionToken),
      expires_at: expiresAt,
      created_at: now,
    })
    if (sessionError) return res.status(500).json({ error: sessionError.message })

    res.setHeader('Set-Cookie', `gd_support_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`)
    return res.json({ authenticated: true, staff: { email: access.staff_email }, expiresAt })
  }

  if (req.method === 'DELETE') {
    const sessionToken = cookieValue(req, 'gd_support_session')
    if (sessionToken) {
      await supabase.from('support_staff_sessions').update({ revoked_at: new Date().toISOString() })
        .eq('token_hash', hashToken(sessionToken)).is('revoked_at', null)
    }
    res.setHeader('Set-Cookie', 'gd_support_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0')
    return res.json({ authenticated: false })
  }

  res.setHeader('Allow', 'GET, POST, DELETE')
  return res.status(405).json({ error: 'Method not allowed.' })
}

async function handleStaffTickets(supabase, req, res) {
  const session = await getStaffSession(supabase, req)
  const email = String(session?.staff_email || '').trim().toLowerCase()
  if (!email) return res.status(401).json({ error: 'Support staff login required.' })

  if (req.method === 'GET') {
    let query = supabase.from('support_tickets').select('*').eq('assigned_to', email).order('created_at', { ascending: false }).limit(100)
    if (req.query?.status && req.query.status !== 'all') query = query.eq('status', String(req.query.status).trim())
    const { data, error } = await query
    if (error) return res.status(500).json({ error: error.message })
    return res.json({ tickets: await attachFiles(supabase, data || [], 15 * 60), staffEmail: email })
  }

  if (req.method === 'PATCH') {
    const caseId = String(req.body?.caseId || '').trim()
    if (!caseId) return res.status(400).json({ error: 'caseId is required.' })
    const updates = { updated_at: new Date().toISOString() }
    if (req.body?.status) updates.status = String(req.body.status).trim()
    if (req.body?.notes !== undefined) updates.notes = String(req.body.notes || '').trim().slice(0, 5000)
    const { data, error } = await supabase.from('support_tickets').update(updates)
      .eq('id', caseId).eq('assigned_to', email).select('*').maybeSingle()
    if (error) return res.status(500).json({ error: error.message })
    if (!data) return res.status(404).json({ error: 'The case is no longer assigned to your account.' })
    const [ticket] = await attachFiles(supabase, [data])
    return res.json({ ticket: ticket || data, message: 'Case updated.' })
  }

  res.setHeader('Allow', 'GET, PATCH')
  return res.status(405).json({ error: 'Method not allowed.' })
}

const SUPPORT_AI_MODEL = process.env.OPENAI_SUPPORT_MODEL || 'gpt-6.3-astra'
const SUPPORT_CLINICAL_SIGNAL = /\\b(symptom|pain|bleeding|pregnan|medicine|medication|prescription|diagnos|treatment|dose|dosage|lab result|test result|chest|breath|fever|vomit|suicid|overdose|emergency|sick|illness|disease|doctor advice)\\b/i

function supportAiText(value, max = 2000) {
  return String(value || '').replace(/[<>]/g, '').trim().slice(0, max)
}

function supportAiHistory(value) {
  if (!Array.isArray(value)) return []
  return value.slice(-8).map((item) => ({
    role: item?.role === 'assistant' ? 'assistant' : 'user',
    content: supportAiText(item?.text || item?.content, 1200),
  })).filter((item) => item.content)
}

function supportAiOutputText(payload) {
  if (typeof payload?.output_text === 'string' && payload.output_text.trim()) return payload.output_text.trim()
  const parts = []
  for (const item of payload?.output || []) {
    for (const content of item?.content || []) {
      if (content?.type === 'output_text' && content.text) parts.push(content.text)
    }
  }
  return parts.join('\\n').trim()
}

async function handleSupportAssistant(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const apiKey = String(process.env.OPENAI_API_KEY || '').trim()
  if (!apiKey) return res.status(503).json({ configured: false, error: 'Support AI is not configured. Add OPENAI_API_KEY to the server environment.' })
  const body = req.body || {}
  const message = supportAiText(body.message)
  if (!message) return res.status(400).json({ error: 'A message is required.' })
  if (SUPPORT_CLINICAL_SIGNAL.test(message)) {
    return res.json({
      configured: true,
      escalated: true,
      answer: 'I can help with GlobalDoctorConnect accounts, bookings, payments, documents, and platform support. I cannot assess symptoms, interpret test results, recommend medicines, or provide medical decisions. Please contact your licensed clinician for clinical questions. For a possible emergency, contact local emergency services or go to the nearest emergency facility now.',
    })
  }
  const history = supportAiHistory(body.history)
  const portal = supportAiText(body.portal, 60) || 'landing'
  const language = supportAiText(body.language, 40) || 'English'
  const caseId = supportAiText(body.caseId, 80)
  const input = [
    ...history,
    {
      role: 'user',
      content: [
        `Portal: ${portal}`,
        `Preferred language: ${language}`,
        caseId ? `Support case reference: ${caseId}` : '',
        `Current support question: ${message}`,
      ].filter(Boolean).join('\\n'),
    },
  ]
  const instructions = [
    'You are the GlobalDoctorConnect platform support assistant.',
    'Help users only with platform navigation, account access, bookings, appointment logistics, payments, invoices, file uploads, support requests, and explaining non-clinical platform workflows.',
    'Be concise, warm, accurate, and ask one focused follow-up question when necessary.',
    'Respond in the requested language when practical. If you cannot reliably use the requested language, say so and continue in clear English.',
    'Never diagnose, assess symptoms, interpret test results, recommend medicines or doses, prescribe, or give treatment instructions.',
    'Never claim that a support ticket was assigned, resolved, refunded, or sent unless the platform confirms it.',
    'For clinical questions, direct the user to a licensed clinician. For possible emergencies, advise contacting local emergency services or attending the nearest emergency facility immediately.',
    'Do not request passwords, one-time codes, payment card numbers, or unnecessary personal or health information.',
    'Do not invent platform features, availability, provider details, payments, or status.',
  ].join(' ')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 18000)
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: SUPPORT_AI_MODEL, instructions, input, max_output_tokens: 420, store: false }),
      signal: controller.signal,
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const messageText = payload?.error?.message || 'The support assistant could not generate a response.'
      return res.status(response.status === 429 ? 503 : 502).json({ error: messageText, configured: true })
    }
    const answer = supportAiOutputText(payload)
    if (!answer) return res.status(502).json({ error: 'The support assistant returned an empty response.' })
    return res.json({ configured: true, answer, model: SUPPORT_AI_MODEL })
  } catch (error) {
    return res.status(503).json({ error: error.name === 'AbortError' ? 'The support assistant timed out. Please try again.' : 'The support assistant is temporarily unavailable.' })
  } finally {
    clearTimeout(timeout)
  }
}

export default async function handler(req, res) {
  const module = String(req.query?.module || '')
  if (module === 'assistant') return handleSupportAssistant(req, res)
  const supabase = getSupabaseClient()
  if (!supabase) return res.status(500).json({ error: 'Supabase is not configured.' })

  if (module === 'staff-session') return handleStaffSession(supabase, req, res)
  if (module === 'staff-tickets') return handleStaffTickets(supabase, req, res)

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
