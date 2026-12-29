export function registerVideoSignalRoutes(app, { supabase, generateId, findConsultationRoom, actorBelongsToConsultation, withTimeout }) {
  app.post('/api/video-signal', async (req, res) => {
    const { roomId, senderId, senderType, type, payload } = req.body || {}
    const allowedSignalTypes = new Set(['join_request', 'join_accept', 'ready', 'offer', 'answer', 'ice'])
    if (!roomId || !senderId || !senderType || !allowedSignalTypes.has(String(type)) || !payload) {
      return res.status(400).json({ error: 'roomId, senderId, type, and payload are required.' })
    }
    try {
      if (JSON.stringify(payload).length > 64000) return res.status(413).json({ error: 'Consultation signal is too large.' })
    } catch {
      return res.status(400).json({ error: 'Consultation signal payload is invalid.' })
    }
    const { room, error: roomError } = await findConsultationRoom(String(roomId))
    if (roomError) return res.status(503).json({ error: 'Consultation access could not be verified.' })
    if (!actorBelongsToConsultation(req, room, senderId, senderType)) {
      return res.status(403).json({ error: 'A valid consultation participant session is required.' })
    }
    const message = {
      id: generateId('sig'), room_id: String(roomId), sender_id: String(senderId),
      sender_type: String(senderType), type: String(type), payload,
      created_at: new Date().toISOString(),
    }
    const insert = await withTimeout(supabase.from('video_signals').insert(message).select('*').single(), 4000, {
      error: new Error('video signal insert timeout'),
    })
    if (insert.error) return res.status(503).json({ error: 'Consultation signaling is temporarily unavailable.' })
    return res.status(201).json({ signal: insert.data, message: 'Signal sent.' })
  })

  app.get('/api/video-signal', async (req, res) => {
    const roomId = String(req.query.roomId || '').trim()
    const senderId = String(req.query.senderId || '').trim()
    const senderType = String(req.query.senderType || '').trim()
    const type = String(req.query.type || '').trim()
    const since = Math.max(0, Number(req.query.since || 0))
    if (!roomId || !senderId || !senderType || !Number.isFinite(since)) {
      return res.status(400).json({ error: 'roomId, senderId and senderType are required.' })
    }
    const { room, error: roomError } = await findConsultationRoom(roomId)
    if (roomError) return res.status(503).json({ error: 'Consultation access could not be verified.' })
    if (!actorBelongsToConsultation(req, room, senderId, senderType)) {
      return res.status(403).json({ error: 'A valid consultation participant session is required.' })
    }
    let query = supabase.from('video_signals').select('*').eq('room_id', roomId)
      .neq('sender_id', senderId).gt('seq', since).order('seq', { ascending: true }).limit(100)
    if (type) query = query.eq('type', type)
    const { data, error } = await withTimeout(query, 4000, { data: null, error: new Error('video signal query timeout') })
    if (error) return res.status(503).json({ error: 'Consultation signaling is temporarily unavailable.' })
    return res.json({ signals: (data || []).sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0)).slice(-100) })
  })
}
