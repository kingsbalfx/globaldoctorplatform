import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, PhoneCall, Send, Square, Trash2 } from 'lucide-react'
import { apiFetch, readApiJson } from '../lib/apiFetch'
import { useError } from './ErrorHandler'

const MAX_RECORDING_SECONDS = 180

function mergeMessages(current, incoming) {
  const byId = new Map(current.map((message) => [String(message.id), message]))
  incoming.forEach((message) => {
    if (message?.id != null) byId.set(String(message.id), message)
  })
  return Array.from(byId.values()).sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
}

function messagesMatch(left, right) {
  if (left.length !== right.length) return false
  return left.every((message, index) => {
    const other = right[index]
    return String(message.id) === String(other?.id)
      && message.message_content === other?.message_content
      && message.message_type === other?.message_type
      && message.is_read === other?.is_read
  })
}

function readBlobAsBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not prepare the voice note for upload'))
    reader.onload = () => {
      const value = String(reader.result || '')
      const separator = value.indexOf(',')
      if (separator < 0) return reject(new Error('Recorded audio could not be encoded'))
      resolve(value.slice(separator + 1))
    }
    reader.readAsDataURL(blob)
  })
}

function chooseRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return ''
  return [
    'audio/webm;codecs=opus',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/webm',
    'audio/ogg',
  ].find((type) => MediaRecorder.isTypeSupported?.(type)) || ''
}

function ChatPanel({ consultationId, userId, userType, sessionProof = '', recipientId, recipientType, patientId, doctorId }) {
  const { addError } = useError()
  const [messages, setMessages] = useState([])
  const [audioUrls, setAudioUrls] = useState({})
  const [draft, setDraft] = useState('')
  const [initialLoading, setInitialLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [recording, setRecording] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [recordedAudio, setRecordedAudio] = useState(null)
  const [voiceState, setVoiceState] = useState('ready')
  const messageViewportRef = useRef(null)
  const requestInFlightRef = useRef(false)
  const stickToBottomRef = useRef(true)
  const forceScrollRef = useRef(true)
  const recorderRef = useRef(null)
  const recordingStreamRef = useRef(null)
  const recordingChunksRef = useRef([])
  const recordingStartedAtRef = useRef(0)
  const recordingTimerRef = useRef(null)
  const recordedAudioRef = useRef(null)
  const conversationKey = consultationId || `${patientId || ''}:${doctorId || ''}`
  const canLoad = Boolean(consultationId && patientId && doctorId && userId && sessionProof)

  const releaseRecordedAudio = useCallback(() => {
    const current = recordedAudioRef.current
    if (current?.url) URL.revokeObjectURL(current.url)
    recordedAudioRef.current = null
    setRecordedAudio(null)
  }, [])

  const loadMessages = useCallback(async ({ initial = false } = {}) => {
    if (!canLoad || requestInFlightRef.current) return
    requestInFlightRef.current = true
    if (initial) setInitialLoading(true)
    try {
      const params = new URLSearchParams({
        consultationId: String(consultationId),
        patientId: String(patientId),
        doctorId: String(doctorId),
        actorId: String(userId),
        actorType: String(userType),
      })
      const response = await apiFetch(`/api/chat/messages?${params.toString()}`, {
        headers: { 'x-session-proof': sessionProof },
      })
      const data = await readApiJson(response)
      if (!response.ok) throw new Error(data.error || 'Failed to load chat messages')
      const incoming = Array.isArray(data.messages) ? data.messages : []
      setMessages((current) => {
        const merged = mergeMessages(current, incoming)
        return messagesMatch(current, merged) ? current : merged
      })
    } catch (error) {
      console.error('Failed to load chat messages', error)
    } finally {
      requestInFlightRef.current = false
      if (initial) setInitialLoading(false)
    }
  }, [canLoad, consultationId, patientId, doctorId, userId, userType, sessionProof])

  useEffect(() => {
    setMessages([])
    setAudioUrls({})
    setDraft('')
    setInitialLoading(canLoad)
    stickToBottomRef.current = true
    forceScrollRef.current = true
    if (!canLoad) return undefined
    void loadMessages({ initial: true })
    const interval = window.setInterval(() => void loadMessages(), 5000)
    return () => window.clearInterval(interval)
  }, [conversationKey, canLoad, loadMessages])

  useEffect(() => {
    const viewport = messageViewportRef.current
    if (!viewport || (!forceScrollRef.current && !stickToBottomRef.current)) return
    const frame = window.requestAnimationFrame(() => {
      viewport.scrollTop = viewport.scrollHeight
      forceScrollRef.current = false
    })
    return () => window.cancelAnimationFrame(frame)
  }, [messages.length])

  useEffect(() => () => {
    window.clearInterval(recordingTimerRef.current)
    recorderRef.current?.stop?.()
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop())
    if (recordedAudioRef.current?.url) URL.revokeObjectURL(recordedAudioRef.current.url)
  }, [])

  useEffect(() => {
    const handleVoiceState = (event) => {
      if (String(event.detail?.roomId || '') !== String(consultationId || '')) return
      setVoiceState(String(event.detail?.state || 'ready'))
    }
    window.addEventListener('globaldoc:consultation-voice-state', handleVoiceState)
    return () => window.removeEventListener('globaldoc:consultation-voice-state', handleVoiceState)
  }, [consultationId])

  const handleScroll = () => {
    const viewport = messageViewportRef.current
    if (!viewport) return
    stickToBottomRef.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 72
  }

  const handleSend = async (event) => {
    event.preventDefault()
    const messageContent = draft.trim()
    if (!messageContent || !recipientId || sending) return

    setSending(true)
    try {
      const response = await apiFetch('/api/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-proof': sessionProof },
        body: JSON.stringify({
          consultationId,
          patientId,
          doctorId,
          senderId: userId,
          senderType: userType,
          recipientId,
          recipientType,
          messageType: 'text',
          messageContent,
        }),
      })
      const data = await readApiJson(response)
      if (!response.ok) throw new Error(data.error || 'Failed to send message')

      setDraft('')
      forceScrollRef.current = true
      if (data.chatMessage) setMessages((current) => mergeMessages(current, [data.chatMessage]))
      else void loadMessages()
    } catch (error) {
      addError(error.message, 'error')
    } finally {
      setSending(false)
    }
  }

  const stopRecording = () => {
    window.clearInterval(recordingTimerRef.current)
    recordingTimerRef.current = null
    if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
  }

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      addError('This browser does not support voice-note recording.', 'warning')
      return
    }
    releaseRecordedAudio()
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      const mimeType = chooseRecorderMimeType()
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorderRef.current = recorder
      recordingStreamRef.current = stream
      recordingChunksRef.current = []
      recordingStartedAtRef.current = Date.now()
      recorder.ondataavailable = (event) => {
        if (event.data?.size) recordingChunksRef.current.push(event.data)
      }
      recorder.onerror = () => {
        addError('The voice note stopped because the recorder reported an error.', 'error')
        stopRecording()
      }
      recorder.onstop = () => {
        const duration = Math.max(1, Math.ceil((Date.now() - recordingStartedAtRef.current) / 1000))
        const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || mimeType || 'audio/webm' })
        recordingStreamRef.current?.getTracks().forEach((track) => track.stop())
        recordingStreamRef.current = null
        recorderRef.current = null
        setRecording(false)
        setRecordingSeconds(0)
        if (!blob.size) return
        if (blob.size > 4 * 1024 * 1024) {
          addError('This voice note is larger than 4 MB. Record a shorter note and try again.', 'warning')
          return
        }
        const next = { blob, url: URL.createObjectURL(blob), mimeType: blob.type || mimeType || 'audio/webm', duration }
        recordedAudioRef.current = next
        setRecordedAudio(next)
      }
      recorder.start(500)
      setRecording(true)
      setRecordingSeconds(0)
      recordingTimerRef.current = window.setInterval(() => {
        const seconds = Math.ceil((Date.now() - recordingStartedAtRef.current) / 1000)
        setRecordingSeconds(seconds)
        if (seconds >= MAX_RECORDING_SECONDS) stopRecording()
      }, 500)
    } catch (error) {
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop())
      recordingStreamRef.current = null
      addError(error.message || 'Could not access the microphone.', 'error')
    }
  }

  const sendVoiceNote = async () => {
    const audio = recordedAudioRef.current
    if (!audio || !recipientId || sending) return
    setSending(true)
    try {
      const audioBase64 = await readBlobAsBase64(audio.blob)
      const normalizedMimeType = audio.mimeType.split(';')[0].toLowerCase()
      const response = await apiFetch('/api/chat/audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-proof': sessionProof },
        body: JSON.stringify({
          consultationId,
          patientId,
          doctorId,
          senderId: userId,
          senderType: userType,
          recipientId,
          recipientType,
          mimeType: normalizedMimeType,
          durationSeconds: audio.duration,
          audioBase64,
        }),
      })
      const data = await readApiJson(response)
      if (!response.ok) throw new Error(data.error || 'Failed to send voice note')
      forceScrollRef.current = true
      if (data.chatMessage) setMessages((current) => mergeMessages(current, [data.chatMessage]))
      releaseRecordedAudio()
    } catch (error) {
      addError(error.message, 'error')
    } finally {
      setSending(false)
    }
  }

  const requestVoiceCall = () => {
    if (!consultationId) return
    window.dispatchEvent(new CustomEvent('globaldoc:consultation-voice-action', {
      detail: { roomId: String(consultationId), action: userType === 'patient' ? 'start' : 'accept' },
    }))
  }

  const loadVoiceNote = async (message) => {
    if (audioUrls[message.id] || !message.attachment_path) return
    const params = new URLSearchParams({
      consultationId: String(consultationId),
      patientId: String(patientId),
      doctorId: String(doctorId),
      actorId: String(userId),
      actorType: String(userType),
    })
    try {
      const response = await apiFetch(`/api/chat/audio/${encodeURIComponent(message.id)}?${params.toString()}`, {
        headers: { 'x-session-proof': sessionProof },
      })
      const data = await readApiJson(response)
      if (!response.ok || !data.audioUrl) throw new Error(data.error || 'Could not open this voice note')
      setAudioUrls((current) => ({ ...current, [message.id]: data.audioUrl }))
    } catch (error) {
      addError(error.message, 'error')
    }
  }

  const runVoiceAction = (action) => {
    window.dispatchEvent(new CustomEvent('globaldoc:consultation-voice-action', {
      detail: { roomId: String(consultationId), action },
    }))
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-white p-5 shadow-lg shadow-slate-200/40">
        <h2 className="text-xl font-semibold text-slate-900">Doctor-Patient Chat</h2>
        <p className="text-sm text-slate-500">Messages and voice notes are scoped to this consultation.</p>
      </div>

      {!canLoad ? (
        <div className="rounded-2xl bg-white p-6 text-slate-600 shadow-lg shadow-slate-200/40">
          Select an active appointment or consultation and sign in again to open secure chat.
        </div>
      ) : (
        <>
          <section className="rounded-2xl border border-violet-200 bg-violet-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-violet-950">Live audio chat</h3>
                <p className="mt-1 text-sm text-violet-800">{voiceState === 'connected' ? 'Voice call connected.' : voiceState === 'reconnecting' ? 'Reconnecting the voice call…' : voiceState === 'closed' ? 'Voice call ended.' : 'Start a microphone-only call in this consultation room.'}</p>
              </div>
              {voiceState !== 'connected' && voiceState !== 'reconnecting' ? (
                <button type="button" onClick={requestVoiceCall} className="inline-flex items-center gap-2 rounded-full bg-violet-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-800">
                  <PhoneCall className="h-4 w-4" aria-hidden="true" />
                  {userType === 'patient' ? 'Start voice call' : 'Accept voice call'}
                </button>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => runVoiceAction('toggle-mic')} className="rounded-full bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Mute / unmute</button>
                  <button type="button" onClick={() => runVoiceAction('toggle-speaker')} className="rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 ring-1 ring-violet-200">Speaker</button>
                  <button type="button" onClick={() => runVoiceAction('end')} className="rounded-full bg-red-700 px-4 py-2.5 text-sm font-semibold text-white">End voice call</button>
                </div>
              )}
            </div>
          </section>

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-lg shadow-slate-200/40">
            <div ref={messageViewportRef} onScroll={handleScroll} className="h-[420px] overflow-y-auto overscroll-contain bg-slate-100 p-4">
              {initialLoading && messages.length === 0 ? (
                <p className="text-sm text-slate-600">Loading chat...</p>
              ) : messages.length === 0 ? (
                <p className="text-sm text-slate-600">No messages yet. Send the first message to start.</p>
              ) : (
                <div className="space-y-3">
                  {messages.map((message) => {
                    const isMine = String(message.sender_id) === String(userId)
                    return (
                      <div key={message.id} className={`w-fit max-w-[85%] rounded-2xl px-4 py-3 shadow-sm ${isMine ? 'ml-auto bg-brand-700 text-white' : 'mr-auto bg-white text-slate-900'}`}>
                        {message.message_type === 'audio' ? (
                          <div className="min-w-52">
                            {audioUrls[message.id] ? (
                              <audio
                                controls
                                preload="none"
                                src={audioUrls[message.id]}
                                className="max-w-full"
                                aria-label="Consultation voice note"
                                onError={() => setAudioUrls((current) => {
                                  const next = { ...current }
                                  delete next[message.id]
                                  return next
                                })}
                              />
                            ) : (
                              <button type="button" onClick={() => void loadVoiceNote(message)} className="rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white">
                                Play voice note
                              </button>
                            )}
                            <p className="mt-2 text-xs">Voice note · {Number(message.duration_seconds || 0)} sec</p>
                          </div>
                        ) : (
                          <p className="whitespace-pre-wrap break-words text-sm leading-6">{message.message_content}</p>
                        )}
                        <div className={`mt-2 flex items-center justify-between gap-4 text-[10px] ${isMine ? 'text-white/70' : 'text-slate-500'}`}>
                          <span>{isMine ? 'You' : message.sender_type === 'doctor' ? 'Doctor' : 'Patient'}</span>
                          <span>{new Date(message.created_at).toLocaleString()}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <form onSubmit={handleSend} className="flex items-end gap-3 border-t border-slate-200 bg-white p-4">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={2}
                className="max-h-28 min-h-[52px] flex-1 resize-none rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none focus:border-brand-500"
                placeholder="Type your message here..."
              />
              <button type="button" onClick={recording ? stopRecording : startRecording} disabled={sending} className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-50 ${recording ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'}`} aria-label={recording ? 'Stop recording voice note' : 'Record voice note'}>
                {recording ? <Square className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-5 w-5" aria-hidden="true" />}
              </button>
              <button type="submit" disabled={sending || !draft.trim()} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-brand-700 text-white hover:bg-brand-600 disabled:opacity-50" aria-label="Send message">
                <Send className="h-5 w-5" aria-hidden="true" />
              </button>
            </form>
            {recording && <p className="border-t border-red-100 bg-red-50 px-4 py-2 text-sm font-semibold text-red-800">Recording · {recordingSeconds}s / {MAX_RECORDING_SECONDS}s</p>}
            {recordedAudio && (
              <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 bg-slate-50 p-4">
                <audio controls preload="metadata" src={recordedAudio.url} className="min-w-48 flex-1" aria-label="Preview voice note" />
                <button type="button" onClick={releaseRecordedAudio} disabled={sending} className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 ring-1 ring-slate-200 disabled:opacity-50">
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Discard
                </button>
                <button type="button" onClick={sendVoiceNote} disabled={sending} className="rounded-full bg-brand-700 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">
                  {sending ? 'Sending…' : 'Send voice note'}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export default ChatPanel
