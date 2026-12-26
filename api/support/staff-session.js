import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

function getDb() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
}

function hash(value) {
  return createHash('sha256').update(String(value || '')).digest('hex')
}

function cookie(req) {
  const value = String(req.headers.cookie || '').split(';').map((item) => item.trim()).find((item) => item.startsWith('gd_support_session='))
  return value ? decodeURIComponent(value.slice('gd_support_session='.length)) : ''
}

async function readSession(db, req) {
  const token = cookie(req)
  if (!token) return null
  const { data } = await db.from('support_staff_sessions').select('id,staff_email,expires_at')
    .eq('token_hash', hash(token)).is('revoked_at', null).gt('expires_at', new Date().toISOString()).maybeSingle()
  return data || null
}

export default async function handler(req, res) {
  const db = getDb()
  if (!db) return res.status(500).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required for support staff sessions.' })

  if (req.method === 'GET') {
    const session = await readSession(db, req)
    if (!session) return res.status(401).json({ authenticated: false })
    return res.json({ authenticated: true, staff: { email: session.staff_email }, expiresAt: session.expires_at })
  }

  if (req.method === 'POST') {
    const token = String(req.body?.token || '').trim()
    if (!token || token.length < 32) return res.status(400).json({ error: 'A valid one-time access token is required.' })
    const tokenHash = hash(token)
    const now = new Date().toISOString()
    const { data: access, error } = await db.from('support_staff_access_tokens').select('*')
      .eq('token_hash', tokenHash).is('used_at', null).gt('expires_at', now).maybeSingle()
    if (error) return res.status(500).json({ error: error.message })
    if (!access) return res.status(401).json({ error: 'This access link is invalid, expired, or already used.' })

    const { data: consumed, error: consumeError } = await db.from('support_staff_access_tokens')
      .update({ used_at: now }).eq('id', access.id).is('used_at', null).select('id').maybeSingle()
    if (consumeError || !consumed) return res.status(409).json({ error: 'This access link has already been used.' })

    const sessionToken = randomBytes(32).toString('hex')
    const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()
    const { error: sessionError } = await db.from('support_staff_sessions').insert({
      id: `support-session-${randomBytes(8).toString('hex')}`,
      staff_email: access.staff_email,
      token_hash: hash(sessionToken),
      expires_at: expiresAt,
      created_at: now,
    })
    if (sessionError) return res.status(500).json({ error: sessionError.message })

    res.setHeader('Set-Cookie', `gd_support_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`)
    return res.json({ authenticated: true, staff: { email: access.staff_email }, expiresAt })
  }

  if (req.method === 'DELETE') {
    const sessionToken = cookie(req)
    if (sessionToken) {
      await db.from('support_staff_sessions').update({ revoked_at: new Date().toISOString() })
        .eq('token_hash', hash(sessionToken)).is('revoked_at', null)
    }
    res.setHeader('Set-Cookie', 'gd_support_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0')
    return res.json({ authenticated: false })
  }

  res.setHeader('Allow', 'GET, POST, DELETE')
  return res.status(405).json({ error: 'Method not allowed.' })
}
