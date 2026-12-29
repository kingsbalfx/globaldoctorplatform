import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readServerSource } from './serverSource.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const media = read('../src/components/VideoChatPanel.jsx')
const chat = read('../src/components/ChatPanel.jsx')
const patient = read('../src/pages/PatientDashboard.jsx')
const server = readServerSource()
const migration = read('../server/consultation-chat-audio.sql')
const rateLimitMigration = read('../server/platform-rate-limit.sql')
const apiBase = read('../src/lib/apiBase.js')
const apiFetch = read('../src/lib/apiFetch.js')
const operationsRedirect = read('../public/operations-os.html')

test('consultation call state survives patient tab changes and media recovery restarts ICE', () => {
  assert.match(patient, /activeConsultationId && \(/)
  assert.match(patient, /className=\{activeTab === 'video' \? 'space-y-6' : 'hidden'\}/)
  assert.match(media, /peer\?\.restartIce\?\./)
  assert.match(media, /createOffer\(\{ iceRestart: true \}\)/)
  assert.match(media, /visibilitychange/)
  assert.match(media, /addEventListener\('online', resumeNetwork\)/)
  assert.match(media, /globaldoc:consultation-voice-action/)
})

test('consultation chat supports audio-only live calls and bounded voice-note recording', () => {
  assert.match(media, /audioOnlyModeRef\.current \? \{\} : \{ video:/)
  assert.match(media, /mediaMode: audioOnlyModeRef\.current \? 'audio' : 'video'/)
  assert.match(chat, /new MediaRecorder/)
  assert.match(chat, /readBlobAsBase64/)
  assert.match(chat, /MAX_RECORDING_SECONDS = 180/)
  assert.match(chat, /Send voice note/)
  assert.match(chat, /loadVoiceNote/)
  assert.match(chat, /Play voice note/)
  assert.match(chat, /globaldoc:consultation-voice-state/)
})

test('audio storage and chat/signaling endpoints are private and actor-bound', () => {
  assert.match(server, /authorizeChatRoom\(req, consultationId, patientId, doctorId, senderId, senderType\)/)
  assert.match(server, /ensurePrivateChatAudioBucket/)
  assert.match(server, /public: false/)
  assert.match(server, /createSignedUrl\(message\.attachment_path, 15 \* 60\)/)
  assert.match(server, /app\.get\('\/api\/chat\/audio\/:messageId'/)
  assert.match(server, /actorBelongsToConsultation\(req, room, senderId, senderType\)/)
  assert.doesNotMatch(server, /videoSignalSeq/)
  assert.match(migration, /ALTER TABLE public\.chat_messages ENABLE ROW LEVEL SECURITY/)
  assert.match(migration, /ALTER COLUMN seq SET DEFAULT nextval\('public\.video_signals_seq'\)/)
  assert.match(migration, /REVOKE ALL PRIVILEGES ON TABLE public\.video_signals FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /public = FALSE/)
})

test('local frontend requests do not silently fall back to the production API', () => {
  assert.doesNotMatch(apiBase, /globaldoctorplatform\.vercel\.app/)
  assert.doesNotMatch(apiFetch, /PRODUCTION_ORIGIN/)
  assert.match(apiBase, /VITE_API_BASE/)
})

test('the unprotected legacy Operations OS page routes into the authenticated facility portal', () => {
  assert.match(operationsRedirect, /location\.replace\('\/facility'\)/)
  assert.doesNotMatch(operationsRedirect, /api\/operations\/hospital/)
})

test('consultation and assistant endpoints use a shared service-only rate limiter', () => {
  assert.match(server, /distributedRateLimit\('support'/)
  assert.match(server, /distributedRateLimit\('chat-audio'/)
  assert.match(server, /distributedRateLimit\('video-signal'/)
  assert.match(rateLimitMigration, /CREATE OR REPLACE FUNCTION public\.gd_consume_api_rate_limit/)
  assert.match(rateLimitMigration, /GRANT EXECUTE ON FUNCTION public\.gd_consume_api_rate_limit[\s\S]*TO service_role/)
  assert.match(server, /missingRequired/)
})

test('production diagnostics and scheduled reminder processing are access-controlled', () => {
  assert.match(server, /if \(process\.env\.NODE_ENV === 'production'\) return res\.status\(404\)/)
  assert.match(server, /app\.get\('\/api\/notifications\/process-email-reminders', requireCronAuthorization/)
  assert.match(server, /crypto\.timingSafeEqual\(expectedBuffer, providedBuffer\)/)
})
