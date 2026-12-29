// Consultation chat messages, consultation audio and doctor community routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.

export function registerChatRoutes(app, deps = {}) {
  const { actorBelongsToConsultation, findConsultationRoom, generateId, insertAdaptive, recordAuditLog, supabase } = deps


  async function authorizeChatRoom(req, roomId, patientId, doctorId, actorId, actorType) {
    if (!roomId || !patientId || !doctorId || !actorId || !['patient', 'doctor'].includes(actorType)) {
      return { status: 400, error: 'A consultation, patient, doctor and signed-in participant are required' }
    }
    const { room, error } = await findConsultationRoom(String(roomId))
    if (error) return { status: 503, error: 'Consultation access could not be verified' }
    if (!room) return { status: 404, error: 'Consultation not found' }
    if (String(room.patient_id || '') !== String(patientId) || String(room.doctor_id || '') !== String(doctorId)) {
      return { status: 403, error: 'The requested patient and doctor are not participants in this consultation' }
    }
    if (!actorBelongsToConsultation(req, room, actorId, actorType)) {
      return { status: 403, error: 'A valid consultation participant session is required' }
    }
    return { room, status: 200 }
  }

  const CHAT_AUDIO_BUCKET = String(process.env.CONSULTATION_AUDIO_BUCKET || 'consultation-audio').trim()
  const CHAT_AUDIO_MAX_BYTES = 4 * 1024 * 1024
  const CHAT_AUDIO_MIME_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav'])
  const CHAT_AUDIO_EXTENSIONS = {
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
  }

  async function ensurePrivateChatAudioBucket() {
    const current = await supabase.storage.getBucket(CHAT_AUDIO_BUCKET)
    if (!current.error && current.data?.public) throw new Error('Consultation audio bucket must be private')
    if (!current.error && current.data) return
    const created = await supabase.storage.createBucket(CHAT_AUDIO_BUCKET, {
      public: false,
      fileSizeLimit: CHAT_AUDIO_MAX_BYTES,
      allowedMimeTypes: [...CHAT_AUDIO_MIME_TYPES],
    })
    if (created.error && !/already exists|duplicate/i.test(created.error.message || '')) {
      throw new Error(`Consultation audio storage is unavailable: ${created.error.message}`)
    }
    const verified = await supabase.storage.getBucket(CHAT_AUDIO_BUCKET)
    if (verified.error || !verified.data || verified.data.public) throw new Error('Consultation audio bucket could not be verified as private')
  }

  app.post('/api/chat/messages', async (req, res) => {
    const { consultationId, patientId, doctorId, senderId, senderType, recipientId, recipientType, messageType, messageContent } = req.body || {}
    const access = await authorizeChatRoom(req, consultationId, patientId, doctorId, senderId, senderType)
    if (!access.room) return res.status(access.status).json({ error: access.error })
    const expectedRecipientId = senderType === 'patient' ? doctorId : patientId
    const expectedRecipientType = senderType === 'patient' ? 'doctor' : 'patient'
    if (String(recipientId || '') !== String(expectedRecipientId) || recipientType !== expectedRecipientType) {
      return res.status(403).json({ error: 'Chat recipient does not match the consultation participant' })
    }
    if (messageType !== 'text' || !String(messageContent || '').trim() || String(messageContent).length > 10000) {
      return res.status(400).json({ error: 'Text messages must contain 1 to 10000 characters' })
    }
    const message = {
      id: generateId('msg'),
      consultation_id: String(consultationId),
      sender_id: String(senderId),
      sender_type: senderType,
      recipient_id: String(recipientId),
      recipient_type: recipientType,
      message_type: 'text',
      message_content: String(messageContent).trim(),
      is_read: false,
      created_at: new Date().toISOString(),
    }
    const insert = await insertAdaptive('chat_messages', message)
    if (insert.error) return res.status(500).json({ error: insert.error.message })
    res.status(201).json({ chatMessage: message, message: 'Sent' })
  })

  app.post('/api/chat/audio', async (req, res) => {
    const { consultationId, patientId, doctorId, senderId, senderType, recipientId, recipientType, mimeType, audioBase64, durationSeconds } = req.body || {}
    const access = await authorizeChatRoom(req, consultationId, patientId, doctorId, senderId, senderType)
    if (!access.room) return res.status(access.status).json({ error: access.error })
    const expectedRecipientId = senderType === 'patient' ? doctorId : patientId
    const expectedRecipientType = senderType === 'patient' ? 'doctor' : 'patient'
    if (String(recipientId || '') !== String(expectedRecipientId) || recipientType !== expectedRecipientType) {
      return res.status(403).json({ error: 'Audio recipient does not match the consultation participant' })
    }
    const normalizedMimeType = String(mimeType || '').split(';')[0].trim().toLowerCase()
    if (!CHAT_AUDIO_MIME_TYPES.has(normalizedMimeType)) return res.status(415).json({ error: 'This audio format is not supported' })
    if (typeof audioBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(audioBase64)) {
      return res.status(400).json({ error: 'Audio data is invalid' })
    }
    const audioBuffer = Buffer.from(audioBase64, 'base64')
    const duration = Number(durationSeconds)
    if (!audioBuffer.length || audioBuffer.length > CHAT_AUDIO_MAX_BYTES) {
      return res.status(413).json({ error: 'Voice notes must be smaller than 4 MB' })
    }
    if (!Number.isFinite(duration) || duration <= 0 || duration > 180) {
      return res.status(400).json({ error: 'Voice notes must be between 1 second and 3 minutes' })
    }

    const messageId = generateId('audio')
    const safeRoomId = String(consultationId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120)
    const extension = CHAT_AUDIO_EXTENSIONS[normalizedMimeType]
    const attachmentPath = `${safeRoomId}/${messageId}.${extension}`
    try {
      await ensurePrivateChatAudioBucket()
      const upload = await supabase.storage.from(CHAT_AUDIO_BUCKET).upload(attachmentPath, audioBuffer, {
        contentType: normalizedMimeType,
        upsert: false,
      })
      if (upload.error) return res.status(502).json({ error: `Voice note upload failed: ${upload.error.message}` })
      const message = {
        id: messageId,
        consultation_id: String(consultationId),
        sender_id: String(senderId),
        sender_type: senderType,
        recipient_id: String(recipientId),
        recipient_type: recipientType,
        message_type: 'audio',
        message_content: 'Voice note',
        attachment_path: attachmentPath,
        attachment_mime_type: normalizedMimeType,
        attachment_size_bytes: audioBuffer.length,
        duration_seconds: Math.round(duration),
        is_read: false,
        created_at: new Date().toISOString(),
      }
      const insert = await supabase.from('chat_messages').insert(message).select('*').single()
      if (insert.error) {
        await supabase.storage.from(CHAT_AUDIO_BUCKET).remove([attachmentPath])
        return res.status(500).json({ error: insert.error.message, migrationRequired: 'Run server/consultation-chat-audio.sql' })
      }
      res.status(201).json({
        chatMessage: insert.data,
        message: 'Voice note sent',
      })
    } catch (error) {
      res.status(503).json({ error: error.message || 'Consultation audio storage is unavailable' })
    }
  })

  app.get('/api/chat/audio/:messageId', async (req, res) => {
    const { consultationId, patientId, doctorId, actorId, actorType } = req.query
    const access = await authorizeChatRoom(req, consultationId, patientId, doctorId, actorId, actorType)
    if (!access.room) return res.status(access.status).json({ error: access.error })
    const { data: message, error } = await supabase
      .from('chat_messages')
      .select('id, message_type, attachment_path')
      .eq('id', String(req.params.messageId))
      .eq('consultation_id', String(consultationId))
      .maybeSingle()
    if (error) return res.status(500).json({ error: 'Voice note could not be loaded' })
    if (!message || message.message_type !== 'audio' || !message.attachment_path) {
      return res.status(404).json({ error: 'Voice note not found in this consultation' })
    }
    const signed = await supabase.storage.from(CHAT_AUDIO_BUCKET).createSignedUrl(message.attachment_path, 15 * 60)
    if (signed.error || !signed.data?.signedUrl) return res.status(503).json({ error: 'Voice note playback is temporarily unavailable' })
    return res.json({ audioUrl: signed.data.signedUrl, expiresInSeconds: 15 * 60 })
  })

  app.get('/api/chat/messages', async (req, res) => {
    const { consultationId, patientId, doctorId, actorId, actorType } = req.query
    const access = await authorizeChatRoom(req, consultationId, patientId, doctorId, actorId, actorType)
    if (!access.room) return res.status(access.status).json({ error: access.error })
    let query = supabase.from('chat_messages').select('*').eq('consultation_id', String(consultationId))
    const { data, error } = await query.order('created_at', { ascending: false }).limit(100)
    if (error) return res.status(500).json({ error: error.message })
    res.json({ messages: (data || []).slice().reverse() })
  })


  app.get('/api/doctors/community/messages', async (_req, res) => {
    const { data } = await supabase.from('community_messages').select('*').order('created_at', { ascending: false }).limit(200)
    res.json({ messages: data || [] })
  })

  app.post('/api/doctors/community/messages', async (req, res) => {
    const { senderId, senderName, senderType, phone, message } = req.body
    if (!senderId || !senderName || !message) return res.status(400).json({ error: 'senderId, senderName, and message required' })
    const id = generateId('comm')
    const communityMessage = {
      id, sender_id: senderId, sender_name: senderName, sender_type: senderType || 'doctor',
      phone: phone || null, message, created_at: new Date().toISOString()
    }
    const { error } = await supabase.from('community_messages').insert(communityMessage)
    if (error) return res.status(500).json({ error: error.message })
    await recordAuditLog(req, {
      userId: senderId,
      userType: senderType || 'doctor',
      action: 'community.message.create',
      resourceType: 'community_message',
      resourceId: id,
      changes: { senderName, senderType: senderType || 'doctor' },
    })
    res.status(201).json({ communityMessage, message: 'Community message sent' })
  })

  // ---------- LEGACY REFERRAL SUPPORT ----------

}
