import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import axios from 'axios'
import crypto from 'crypto'
import nodemailer from 'nodemailer'
import { createClient } from '@supabase/supabase-js'
import { calculateConsultationSplitNgn } from '../src/lib/ngPricing.js'
import { getFairConsultationTokens, isGeneralPractitioner } from '../src/lib/consultationPricing.js'
import healthPassportHandler from './handlers/health/passport.js'
import healthConsentHandler from './handlers/health/consent.js'
import healthCarePlanHandler from './handlers/health/care-plan.js'
import healthNotesHandler from './handlers/health/notes.js'
import healthTriageHandler from './handlers/health/triage.js'
import clinicalSafetyHandler from './handlers/clinical/medication-orders.js'
import clinicalMedicationSafetyHandler from './handlers/clinical/medication-safety.js'
import campaignConsentHandler from './handlers/health/campaign-consent.js'
import campaignDeliveryHandler from './handlers/health/campaign-delivery.js'
import campaignDeliveryWorkerHandler from './handlers/health/campaign-delivery-worker.js'
import { campaignOptOutHandler, deliveryReceiptHandler as campaignDeliveryReceiptHandler } from './handlers/health/campaign-webhooks.js'
import populationHealthHandler from './handlers/health/population.js'
import aiRecordsHandler from './handlers/health/ai-records.js'
import supportTicketsHandler from './handlers/support/tickets.js'
import clinicalNotesHandler from './handlers/clinical/notes.js'
import supportCreateHandler from './handlers/support/create.js'
import supportIntakeHandler from './handlers/support/intake.js'
import supportMessagesHandler from './handlers/support/messages.js'
import { createActorSessionProof, getRequestSessionProof, verifyActorSessionProof } from './auth/actor-session-proof.js'
import { registerConsultationVitalsRoutes } from './routes/consultation-vitals.js'
import { registerFacilityPhcRoutes } from './routes/facility-phc.js'
import { registerVideoSignalRoutes } from './routes/video-signal.js'
import { registerSystemRoutes } from './routes/system.js'
import { registerAccountRoutes } from './routes/accounts.js'
import { registerTokenRoutes } from './routes/tokens.js'
import { registerDoctorRoutes } from './routes/doctors.js'
import { registerAdminRoutes } from './routes/admin.js'
import { registerMarketplaceRoutes } from './routes/marketplace.js'
import { registerChatRoutes } from './routes/chat.js'
import { registerClinicalRecordRoutes } from './routes/clinical.js'
import { registerReferralRoutes } from './routes/referrals.js'
import { registerFacilityRoutes } from './routes/facility.js'
import { registerConsultationRoutes } from './routes/consultations.js'
import { registerLabRoutes } from './routes/labs.js'
import { registerPaymentRoutes } from './routes/payments.js'
import { doctorHasPatientRelationship } from './handlers/_healthCore.js'

dotenv.config()

const app = express()
const allowedCorsOrigins = new Set([
  'https://globaldoctorplatform.vercel.app',
  ...String(process.env.APP_BASE_URL || '').split(',').map((origin) => origin.trim()).filter(Boolean),
  ...String(process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
])
app.use(cors({
  credentials: true,
  origin(origin, callback) {
    if (!origin || allowedCorsOrigins.has(origin)) return callback(null, true)
    if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
      return callback(null, true)
    }
    return callback(new Error('Origin is not allowed by CORS'))
  },
}))
app.use(express.json({ limit: '8mb' }))
app.use(express.urlencoded({ extended: true, limit: '8mb' }))

// ---------- Connected Health OS, Clinical Safety, Population Health and AI APIs ----------
// These handlers are mounted here because Vercel rewrites /api/* to this Express entry point.
app.all('/api/health/passport', healthPassportHandler)
app.all('/api/health/consent', healthConsentHandler)
app.all('/api/health/care-plan', healthCarePlanHandler)
app.all('/api/health/notes', healthNotesHandler)
app.all('/api/health/triage', healthTriageHandler)
app.all('/api/clinical/medication-orders', clinicalSafetyHandler)
app.all('/api/clinical/medication-safety', clinicalMedicationSafetyHandler)
app.all('/api/health/population', populationHealthHandler)
app.all('/api/health/campaign-consent', campaignConsentHandler)
app.all('/api/health/campaign-delivery', campaignDeliveryHandler)
app.all('/api/health/campaign-delivery-worker', campaignDeliveryWorkerHandler)
app.all('/api/health/campaign-delivery-receipt', campaignDeliveryReceiptHandler)
app.all('/api/health/campaign-opt-out', campaignOptOutHandler)
app.all('/api/health/ai-records', aiRecordsHandler)
app.all('/api/support/tickets', distributedRateLimit('support', 60, 60, (req) => {
  const moduleName = String(req.query?.module || '').toLowerCase()
  return ['health-assistant', 'clinical-assistant', 'assistant'].includes(moduleName)
    ? { limit: 12, windowSeconds: 60 }
    : { limit: 60, windowSeconds: 60 }
}), supportTicketsHandler)
app.all('/api/clinical/notes', clinicalNotesHandler)
app.all('/api/support/create', supportCreateHandler)
app.all('/api/support/intake', supportIntakeHandler)
app.all('/api/support/messages', supportMessagesHandler)

const AGORA_APP_ID = process.env.AGORA_APP_ID
const AGORA_APP_CERTIFICATE = process.env.AGORA_APP_CERTIFICATE
const VIDEO_TURN_URLS = String(process.env.VIDEO_TURN_URLS || process.env.TURN_URLS || '').split(',').map((item) => item.trim()).filter(Boolean)
const VIDEO_TURN_USERNAME = String(process.env.VIDEO_TURN_USERNAME || process.env.TURN_USERNAME || '').trim()
const VIDEO_TURN_CREDENTIAL = String(process.env.VIDEO_TURN_CREDENTIAL || process.env.TURN_CREDENTIAL || process.env.TURN_PASSWORD || '').trim()
const VIDEO_TURN_SHARED_SECRET = String(process.env.VIDEO_TURN_SHARED_SECRET || '').trim()

// ---------- Supabase serverâ€‘side client ----------
const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const SUPABASE_HTTP_TIMEOUT_MS = Math.max(3000, Number(process.env.SUPABASE_HTTP_TIMEOUT_MS || 7000))
const KORA_HTTP_TIMEOUT_MS = Math.max(3000, Number(process.env.KORA_HTTP_TIMEOUT_MS || 6500))

function timeoutFetch(url, options = {}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SUPABASE_HTTP_TIMEOUT_MS)
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true })
  }
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timeout))
}
if (!supabaseUrl || !supabaseServiceKey) {
  console.error('âŒ FATAL: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment variables.')
}
const supabase = createClient(supabaseUrl, supabaseServiceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: timeoutFetch },
})

app.use('/api/chat/messages', distributedRateLimit('chat', 60, 60))
app.use('/api/chat/audio', distributedRateLimit('chat-audio', 60, 60, (req) => ({
  limit: req.method === 'POST' ? 8 : 60,
  windowSeconds: 60,
})))
app.use('/api/video-signal', distributedRateLimit('video-signal', 360, 60, (req) => ({
  limit: req.method === 'POST' ? 120 : 360,
  windowSeconds: 60,
})))
app.use('/api/video/ice-servers', distributedRateLimit('video-ice-config', 60, 60))

function distributedRateLimit(scope, defaultLimit, defaultWindowSeconds, resolvePolicy = null) {
  return async (req, res, next) => {
    try {
      const policy = resolvePolicy?.(req) || { limit: defaultLimit, windowSeconds: defaultWindowSeconds }
      const forwardedFor = req.headers?.['x-vercel-forwarded-for'] || req.headers?.['x-forwarded-for'] || ''
      const observedIp = String(forwardedFor).split(',')[0].trim() || req.socket?.remoteAddress || 'unknown'
      const actor = req.body?.senderId || req.query?.senderId || req.query?.userId || req.query?.actorId || req.body?.actorId || ''
      const identity = crypto.createHash('sha256').update(`${observedIp}:${actor}`).digest('hex')
      const { data, error } = await supabase.rpc('gd_consume_api_rate_limit', {
        p_bucket_key: `${scope}:${identity}`,
        p_limit: policy.limit,
        p_window_seconds: policy.windowSeconds,
      })
      if (error || typeof data !== 'boolean') {
        console.error('Shared API rate limiter unavailable:', error?.message || 'invalid RPC response')
        return res.status(503).json({ error: 'Request protection is temporarily unavailable.' })
      }
      if (!data) return res.status(429).json({ error: 'Too many requests. Please try again shortly.' })
      return next()
    } catch (error) {
      console.error('Shared API rate limiter failed:', error.message)
      return res.status(503).json({ error: 'Request protection is temporarily unavailable.' })
    }
  }
}

const KORA_SECRET_KEY = String(process.env.KORA_SECRET_KEY || '').trim()
const KORA_BASE_URL = String(process.env.KORA_BASE_URL || 'https://api.korapay.com').trim().replace(/\/+$/, '')
const KORA_CHARGE_CURRENCY = String(process.env.KORA_CHARGE_CURRENCY || 'NGN').trim().toUpperCase()
const KORA_USD_EXCHANGE_RATE = Number(process.env.KORA_USD_EXCHANGE_RATE)
const TOKEN_SUBSCRIPTION_PLANS = Object.freeze({
  monthly: Object.freeze({ plan: 'monthly', priceUSD: 50, tokensIncluded: 500, durationDays: 30 }),
  yearly: Object.freeze({ plan: 'yearly', priceUSD: 500, tokensIncluded: 6000, durationDays: 365 }),
})
const CONSULTATION_PROOF_TTL_MS = Math.max(60 * 60 * 1000, Number(process.env.CONSULTATION_PROOF_TTL_MS || 7 * 24 * 60 * 60 * 1000))
const CONSULTATION_SIGNING_SECRET = String(process.env.JWT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
if (!CONSULTATION_SIGNING_SECRET) {
  console.warn('JWT_SECRET is not configured. Secure patient/doctor session proofs cannot be issued.')
}

// ---------- STARTUP DIAGNOSTICS ----------
if (process.env.NODE_ENV !== 'production' || process.env.RUN_STARTUP_DIAGNOSTICS === 'true') void (async () => {
  console.log('ðŸ” Running startup diagnostics...')
  
  // Test Supabase connection
  const { data: adminCount, error: dbError } = await supabase.from('admins').select('*', { count: 'exact', head: true })
  if (dbError) {
    console.error('âŒ Cannot reach Supabase:', dbError.message)
  } else {
    console.log('âœ… Supabase connection OK')
  }

  // Check check_password function
  const { error: fnError } = await supabase.rpc('check_password', { pass: 'test', hashed: 'test' })
  if (fnError) {
    // Do not call every RPC failure a missing function: permission, schema-cache,
    // connection and transient API errors have different remediation paths.
    console.error('âŒ check_password RPC diagnostic failed:', {
      code: fnError.code || null,
      message: fnError.message || 'No error message returned',
      details: fnError.details || null,
      hint: fnError.hint || null,
    })
  } else {
    console.log('âœ… check_password function exists')
  }
})()

// ---------- ID generator ----------
const generateId = (prefix) => `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`

function createConsultationProof(consultationId, actorType, actorId) {
  if (!CONSULTATION_SIGNING_SECRET || !consultationId || !actorType || !actorId) return ''
  const payload = Buffer.from(JSON.stringify({
    consultationId: String(consultationId),
    actorType: String(actorType),
    actorId: String(actorId),
    expiresAt: Date.now() + CONSULTATION_PROOF_TTL_MS,
  })).toString('base64url')
  const signature = crypto.createHmac('sha256', CONSULTATION_SIGNING_SECRET).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

function verifyConsultationProof(proof, consultationId, actorType, actorId) {
  if (!CONSULTATION_SIGNING_SECRET || !proof) return false
  const [payload, signature] = String(proof).split('.')
  if (!payload || !signature) return false
  const expected = crypto.createHmac('sha256', CONSULTATION_SIGNING_SECRET).update(payload).digest('base64url')
  const providedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(providedBuffer, expectedBuffer)) return false
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return parsed.expiresAt > Date.now()
      && String(parsed.consultationId) === String(consultationId)
      && String(parsed.actorType) === String(actorType)
      && String(parsed.actorId) === String(actorId)
  } catch {
    return false
  }
}

function generateReadablePatientId(kind = 'HRN') {
  const code = String(kind || 'HRN').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'HRN'
  const stamp = Date.now().toString().slice(-6)
  const random = crypto.randomBytes(2).toString('hex').toUpperCase()
  return `PID-${code}-${stamp}${random}`
}

function hasFacilitySessionProof(req, facilityId) {
  return String(req.headers?.['x-actor-type'] || '') === 'facility'
    && String(req.headers?.['x-actor-id'] || '') === String(facilityId || '')
    && verifyActorSessionProof(getRequestSessionProof(req), 'facility', facilityId)
}

async function authorizePatientRecordActor(req, patientId) {
  const actorType = String(req.headers?.['x-actor-type'] || '')
  const actorId = String(req.headers?.['x-actor-id'] || '')
  if (!['patient', 'doctor', 'facility'].includes(actorType)
    || !verifyActorSessionProof(getRequestSessionProof(req), actorType, actorId)) {
    return { ok: false, status: 401, error: 'A valid signed session is required.' }
  }
  if (actorType === 'patient') {
    return actorId === String(patientId) ? { ok: true, actorType, actorId } : { ok: false, status: 403, error: 'Patients can only access their own records.' }
  }
  if (actorType === 'doctor') {
    const related = await doctorHasPatientRelationship(supabase, actorId, patientId)
    return related ? { ok: true, actorType, actorId } : { ok: false, status: 403, error: 'This patient is not linked to your clinical records.' }
  }
  const { data: patient, error } = await supabase.from('patients').select('facility_id').eq('id', String(patientId)).maybeSingle()
  if (error) return { ok: false, status: 503, error: 'Facility patient access could not be verified.' }
  return patient && String(patient.facility_id || '') === actorId
    ? { ok: true, actorType, actorId }
    : { ok: false, status: 403, error: 'This patient is not linked to your facility.' }
}

function getPatientIdPrefixForFacilityType(type) {
  if (String(type || '').toLowerCase() === 'phc') return 'PHC'
  if (String(type || '').toLowerCase() === 'private_clinic') return 'CLC'
  return 'FAC'
}

function buildVideoIceServers(actorId = '') {
  const iceServers = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ]
  if (VIDEO_TURN_URLS.length > 0 && VIDEO_TURN_SHARED_SECRET && actorId) {
    const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60
    const username = `${expiresAt}:${String(actorId).slice(0, 120)}`
    const credential = crypto.createHmac('sha1', VIDEO_TURN_SHARED_SECRET).update(username).digest('base64')
    iceServers.push({ urls: VIDEO_TURN_URLS, username, credential })
  } else if (VIDEO_TURN_URLS.length > 0 && VIDEO_TURN_USERNAME && VIDEO_TURN_CREDENTIAL) {
    iceServers.push({
      urls: VIDEO_TURN_URLS,
      username: VIDEO_TURN_USERNAME,
      credential: VIDEO_TURN_CREDENTIAL,
    })
  }
  return iceServers
}

function withTimeout(promise, ms, fallbackValue) {
  return Promise.race([
    promise,
    new Promise((resolve) => {
      setTimeout(() => resolve(fallbackValue), ms)
    }),
  ])
}

// ---------- Utility helpers ----------
function safeNumber(value) {
  const parsed = typeof value === 'string' ? Number(value) : value
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeSpecialtyKey(value = '') {
  const normalized = String(value || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '')
  const aliases = {
    gynaecologist: 'gynaecology',
    gynaecology: 'gynaecology',
    gynecologist: 'gynaecology',
    gynecology: 'gynaecology',
    obstetricsandgynecology: 'gynaecology',
    obstetricsgynecology: 'gynaecology',
    obstetricsandgyn: 'gynaecology',
    obstetricsgyn: 'gynaecology',
    obgyn: 'gynaecology',
    generalpractice: 'generalpractitioner',
    gp: 'generalpractitioner',
  }
  return aliases[normalized] || normalized
}

function specialtyMatches(value, expected) {
  if (!expected) return true
  return normalizeSpecialtyKey(value) === normalizeSpecialtyKey(expected)
}

function normalizeAppBaseUrl(rawValue) {
  const value = String(rawValue || '').trim().replace(/\/+$/, '')
  if (!value) return ''
  if (value.includes('localhost') || value.includes('127.0.0.1')) return ''
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.origin
  } catch { return '' }
}

function getApiOrigin(req) {
  const configured = process.env.APP_BASE_URL || process.env.VITE_APP_BASE || process.env.VITE_API_BASE || process.env.VERCEL_URL
  const normalized = normalizeAppBaseUrl(configured)
  if (normalized) return normalized
  const proto = (req.headers['x-forwarded-proto'] || 'http').toString().split(',')[0].trim()
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim()
  if (!host) return ''
  return `${proto}://${host}`
}

function getPublicAppUrl() {
  return normalizeAppBaseUrl(process.env.APP_BASE_URL || process.env.VITE_PUBLIC_APP_URL || process.env.VITE_APP_BASE || process.env.VERCEL_URL)
    || 'https://globaldoctorplatform.vercel.app'
}

function extractKoraCheckoutUrl(payload) {
  return payload?.data?.checkout_url
    || payload?.data?.checkoutUrl
    || payload?.checkout_url
    || payload?.checkoutUrl
    || payload?.data?.payment_url
    || payload?.payment_url
    || ''
}

function getKoraUsdExchangeRate() {
  if (!Number.isFinite(KORA_USD_EXCHANGE_RATE) || KORA_USD_EXCHANGE_RATE <= 0 || KORA_USD_EXCHANGE_RATE > 1000000) {
    throw new Error('KORA_USD_EXCHANGE_RATE must be set to the current NGN per USD rate before token conversion can run')
  }
  return KORA_USD_EXCHANGE_RATE
}

function buildKoraTokenCharge(amountUSD) {
  const currency = KORA_CHARGE_CURRENCY || 'NGN'
  if (!['NGN', 'USD'].includes(currency)) {
    throw new Error('KORA_CHARGE_CURRENCY must be NGN or USD for token and subscription checkout')
  }
  const normalizedAmountUSD = Number(amountUSD)
  if (!Number.isFinite(normalizedAmountUSD) || normalizedAmountUSD <= 0 || !Number.isInteger(normalizedAmountUSD)) {
    throw new Error('The USD charge amount must be a positive whole number')
  }
  const exchangeRate = getKoraUsdExchangeRate()
  const amount = currency === 'USD'
    ? normalizedAmountUSD
    : Math.round(normalizedAmountUSD * exchangeRate)
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('The converted Kora charge amount is outside the supported safe range')
  }
  return { amount, currency, exchangeRate }
}

function moneyInMinorUnits(value) {
  const amount = Number(value)
  return Number.isFinite(amount) ? Math.round(amount * 100) : null
}

function validateKoraChargeAgainstPayment(payload, payment) {
  const data = payload?.data || {}
  const providerReference = String(data.reference || data.payment_reference || '').trim()
  const expectedReference = String(payment?.reference || '').trim()
  const expectedCurrency = String(payment?.currency || '').trim().toUpperCase()
  const chargeAmount = moneyInMinorUnits(data.amount)
  const paidAmount = data.amount_paid === undefined || data.amount_paid === null
    ? chargeAmount
    : moneyInMinorUnits(data.amount_paid)
  const expectedAmount = moneyInMinorUnits(payment?.amount)

  if (!providerReference || providerReference !== expectedReference) {
    return { valid: false, reason: 'Kora reference does not match the pending payment.' }
  }
  if (!expectedCurrency || String(data.currency || '').trim().toUpperCase() !== expectedCurrency) {
    return { valid: false, reason: 'Kora payment currency does not match the pending payment.' }
  }
  if (expectedAmount === null || chargeAmount === null || chargeAmount !== expectedAmount || paidAmount !== expectedAmount) {
    return { valid: false, reason: 'Kora paid amount does not match the expected checkout amount.' }
  }
  return { valid: true, reason: '' }
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())
}

function buildKoraCustomerEmail(email, patientId) {
  const normalized = String(email || '').trim().toLowerCase()
  if (isValidEmail(normalized)) return normalized
  const safeId = String(patientId || 'patient').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40) || 'patient'
  return `no-reply+${safeId}@globaldoctorplatform.vercel.app`
}

function buildKoraCustomerName(name) {
  const normalized = String(name || '').trim().replace(/\s+/g, ' ')
  return normalized || 'GlobalDoc Patient'
}

function getKoraErrorMessage(error) {
  const data = error?.response?.data
  if (!data) return error?.message || 'Unknown Kora error'
  const fieldErrors = data.data && typeof data.data === 'object' ? JSON.stringify(data.data) : ''
  return [data.message || data.error || data.data?.message, fieldErrors].filter(Boolean).join(': ') || JSON.stringify(data)
}

function normalizeKoraStatus(payload) {
  const data = payload?.data || {}
  const nestedStatus = data.status || data.transaction_status || data.payment_status || data.charge_status
  if (nestedStatus) return String(nestedStatus).trim().toLowerCase()
  if (payload?.status === true || payload?.success === true || data.success === true) return 'success'
  if (payload?.status === false || payload?.success === false || data.success === false) return 'failed'
  return String(payload?.transaction_status || payload?.payment_status || payload?.charge_status || payload?.status || '').trim().toLowerCase()
}

function normalizePaymentMethodName(value) {
  const method = String(value || '').trim().toLowerCase().replace(/[_-]+/g, ' ')
  if (!method) return ''
  if (method.includes('card')) return 'card'
  if (method.includes('bank transfer') || method.includes('transfer')) return 'bank_transfer'
  if (method.includes('bank') || method.includes('deposit')) return 'bank_deposit'
  if (method.includes('ussd')) return 'ussd'
  if (method.includes('mobile') || method.includes('wallet')) return 'mobile_money'
  return method.replace(/\s+/g, '_')
}

function extractKoraPaymentMethod(payload) {
  const data = payload?.data || {}
  const methodCandidate =
    data.payment_method ||
    data.paymentMethod ||
    data.channel ||
    data.payment_channel ||
    data.payment_type ||
    data.paymentType ||
    data.authorization?.channel ||
    data.source?.type ||
    payload?.payment_method ||
    payload?.paymentMethod ||
    payload?.channel ||
    payload?.payment_channel
  const bankCandidate = data.bank?.name || data.bank_name || data.transfer?.bank_name || data.bank || ''
  const bankName = typeof bankCandidate === 'string' ? bankCandidate : bankCandidate?.name || ''
  const cardBrand = data.card?.brand || data.authorization?.card_type || data.authorization?.brand || ''
  const paymentMethod = normalizePaymentMethodName(methodCandidate) || (cardBrand ? 'card' : bankName ? 'bank_transfer' : 'unknown')
  return {
    paymentMethod,
    rawMethod: methodCandidate || '',
    bankName,
    cardBrand: String(cardBrand || ''),
  }
}

function getKoraProviderReference(payload, fallback = '') {
  const data = payload?.data || {}
  return String(
    data.transaction_reference ||
    data.transaction_id ||
    data.payment_reference ||
    data.reference ||
    data.id ||
    payload?.transaction_reference ||
    payload?.payment_reference ||
    payload?.reference ||
    fallback ||
    ''
  ).trim()
}

function isKoraChargeSuccessful(payload) {
  return ['success', 'successful', 'completed', 'paid', 'succeeded', 'approved', 'captured'].includes(normalizeKoraStatus(payload))
}

const doctorOnlineWindowSeconds = Number(process.env.DOCTOR_ONLINE_WINDOW_SECONDS || 300)
const DOCTOR_ONLINE_WINDOW_MS = Math.max(60, Number.isFinite(doctorOnlineWindowSeconds) ? doctorOnlineWindowSeconds : 300) * 1000
const patientOnlineWindowSeconds = Number(process.env.PATIENT_ONLINE_WINDOW_SECONDS || 180)
const PATIENT_ONLINE_WINDOW_MS = Math.max(60, Number.isFinite(patientOnlineWindowSeconds) ? patientOnlineWindowSeconds : 180) * 1000

function isDoctorRecentlyOnline(doctor = {}) {
  const nested = doctor.doctors || {}
  const rawOnline = Boolean(doctor.isOnline || doctor.is_online || nested.is_online)
  if (!rawOnline) return false
  const rawSeenAt = doctor.last_seen_at || nested.last_seen_at
  if (!rawSeenAt) return false
  const seenAt = new Date(rawSeenAt).getTime()
  return Number.isFinite(seenAt) && Date.now() - seenAt <= DOCTOR_ONLINE_WINDOW_MS
}

function isPatientRecentlyOnline(patient = {}) {
  if (!patient.is_online) return false
  const rawSeenAt = patient.last_seen_at || patient.updated_at
  if (!rawSeenAt) return false
  const seenAt = new Date(rawSeenAt).getTime()
  return Number.isFinite(seenAt) && Date.now() - seenAt <= PATIENT_ONLINE_WINDOW_MS
}

async function queryKoraCharge(reference) {
  if (!KORA_SECRET_KEY) {
    return { ok: false, status: 'pending', payload: null, error: 'KORA_SECRET_KEY is not configured' }
  }

  try {
    const { data } = await axios.get(
      `${KORA_BASE_URL}/merchant/api/v1/charges/${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${KORA_SECRET_KEY}` }, timeout: KORA_HTTP_TIMEOUT_MS }
    )
    return { ok: true, status: normalizeKoraStatus(data), payload: data }
  } catch (error) {
    return {
      ok: false,
      status: 'unknown',
      payload: error.response?.data || null,
      error: error.response?.data?.message || error.message,
    }
  }
}

function getKoraReferenceCandidates(reference, payload) {
  const data = payload?.data || {}
  return [
    reference,
    data.payment_reference,
    data.reference,
    data.transaction_reference,
    payload?.payment_reference,
    payload?.reference,
    payload?.transaction_reference,
  ].filter(Boolean).map((value) => String(value).trim()).filter(Boolean)
}

async function findPaymentByReference(referenceOrReferences) {
  const values = Array.isArray(referenceOrReferences) ? referenceOrReferences : [referenceOrReferences]
  const candidates = [...new Set(values.filter(Boolean).map((value) => String(value).trim()).filter(Boolean))]
  if (candidates.length === 0) return null
  const clauses = candidates.flatMap((candidate) => [
    `reference.eq.${candidate}`,
    `provider_reference.eq.${candidate}`,
    `id.eq.${candidate}`,
  ])
  const { data, error } = await supabase.from('payments').select('*').or(clauses.join(',')).limit(1)
  if (error) return null
  return (data || [])[0] || null
}

async function annotatePaymentFromKora(payment, payload) {
  if (!payment?.id || !payload) return payment
  const data = payload?.data || {}
  const method = extractKoraPaymentMethod(payload)
  const metadata = parsePaymentMetadata(payment)
  const providerReference = getKoraProviderReference(payload, payment.provider_reference || payment.reference || payment.id)
  const providerTransactionId = String(data.transaction_reference || data.transaction_id || data.id || payload?.transaction_reference || '').trim() || null
  const updates = {
    provider_reference: providerReference || payment.provider_reference || payment.reference || payment.id,
    provider_transaction_id: providerTransactionId,
    payment_method: method.paymentMethod,
    metadata: {
      ...metadata,
      koraPaymentMethod: method.paymentMethod,
      koraPaymentMethodRaw: method.rawMethod || null,
      koraBankName: method.bankName || null,
      koraCardBrand: method.cardBrand || null,
      koraStatus: normalizeKoraStatus(payload) || null,
    },
  }
  const result = await updateAdaptive('payments', updates, (query) => query.eq('id', payment.id), { select: '*', maybeSingle: true })
  if (result.error) {
    console.warn('Payment Kora annotation skipped:', result.error.message)
    return { ...payment, ...updates }
  }
  return result.data || { ...payment, ...updates }
}

function parsePaymentMetadata(payment) {
  if (!payment) return {}
  const reference = String(payment.reference || payment.provider_reference || payment.id || '')
  const tokenMatch = reference.match(/^kora-token-(\d+)-(\d+)-/)
  const legacyMatch = reference.match(/^kora-token-(\d+)-/)
  const inferred = {
    patientId: payment.patient_id || '',
    tokensExpected: tokenMatch
      ? Number(tokenMatch[1])
      : null,
    koraAmount: payment.amount,
    koraCurrency: payment.currency,
    createdMs: tokenMatch ? Number(tokenMatch[2]) : legacyMatch ? Number(legacyMatch[1]) : null,
  }
  if (!payment.metadata) {
    return inferred
  }
  if (typeof payment.metadata === 'string') {
    try {
      return { ...inferred, ...JSON.parse(payment.metadata) }
    } catch {
      return inferred
    }
  }
  return { ...inferred, ...payment.metadata }
}

function getPaymentPurpose(payment) {
  const metadata = parsePaymentMetadata(payment)
  const reference = String(payment?.reference || payment?.provider_reference || payment?.id || '').toLowerCase()
  if (reference.startsWith('kora-token-')) return 'token_purchase'
  if (reference.startsWith('kora-sub-')) return 'subscription'

  const explicitPurpose = String(
    payment?.type || payment?.payment_type || metadata.purpose || metadata.paymentType || ''
  ).trim().toLowerCase()
  if (explicitPurpose) return explicitPurpose

  if (metadata.plan || metadata.tokensIncluded) return 'subscription'
  return ''
}

async function creditTokenPurchasePayment(payment, source = 'kora') {
  if (!payment) return { credited: false, tokens: null, reason: 'Payment not found' }
  const metadata = parsePaymentMetadata(payment)
  const patientId = payment.patient_id || metadata.patientId
  const tokensExpected = Number(metadata.tokensExpected || 0)
  const amountUSD = Number(metadata.amountUSD || 0)
  const paymentReference = payment.reference || payment.provider_reference || payment.id || ''
  if (!patientId || !Number.isInteger(tokensExpected) || tokensExpected <= 0
    || !Number.isInteger(amountUSD) || amountUSD <= 0 || !payment.id || !paymentReference) {
    return { credited: false, tokens: null, reason: 'Payment metadata is incomplete' }
  }

  const result = await supabase.rpc('gd_credit_verified_token_payment', {
    p_payment_id: String(payment.id),
    p_patient_id: String(patientId),
    p_payment_reference: String(paymentReference),
    p_payment_type: 'token_purchase',
    p_tokens: tokensExpected,
    p_amount_usd: amountUSD,
    p_plan: null,
    p_duration_days: 0,
  })
  if (result.error) throw result.error
  const credit = Array.isArray(result.data) ? result.data[0] : result.data
  if (!credit) throw new Error('Atomic token payment credit returned no result')
  const tokens = Number(credit.balance_after)
  if (!credit.credited) {
    return { credited: false, tokens: Number.isFinite(tokens) ? tokens : null, reason: credit.message || 'Payment was already processed' }
  }

  const patient = await findPatientByIdentifier(patientId)
  const emailDelivery = await sendUserNotificationEmail({
    userId: patient?.id || patientId,
    userType: 'patient',
    email: patient?.email,
    name: patient?.name,
    subject: 'GlobalDoc token purchase receipt',
    message: `Your payment was verified and ${tokensExpected} tokens were added. Your new balance is ${tokens} tokens.`,
    actionUrl: `${getPublicAppUrl()}/patient`,
    purpose: 'token_purchase_receipt',
    resourceType: 'payment',
    resourceId: payment.id,
  })
  return { credited: true, tokens, emailDelivery, reason: 'Tokens credited' }
}

async function creditSubscriptionPayment(payment, source = 'kora') {
  if (!payment) return { credited: false, tokens: null, reason: 'Payment not found' }
  const metadata = parsePaymentMetadata(payment)
  const patientId = payment.patient_id || metadata.patientId
  const plan = TOKEN_SUBSCRIPTION_PLANS[String(metadata.plan || '')]
  const tokensIncluded = Number(metadata.tokensIncluded || 0)
  const amountUSD = Number(metadata.amountUSD || 0)
  const paymentReference = payment.reference || payment.provider_reference || payment.id || ''
  if (!patientId || !payment.id || !paymentReference || !plan
    || tokensIncluded !== plan.tokensIncluded || amountUSD !== plan.priceUSD) {
    return { credited: false, tokens: null, reason: 'Subscription payment metadata is incomplete' }
  }

  const result = await supabase.rpc('gd_credit_verified_token_payment', {
    p_payment_id: String(payment.id),
    p_patient_id: String(patientId),
    p_payment_reference: String(paymentReference),
    p_payment_type: 'subscription',
    p_tokens: tokensIncluded,
    p_amount_usd: amountUSD,
    p_plan: plan.plan,
    p_duration_days: plan.durationDays,
  })
  if (result.error) throw result.error
  const credit = Array.isArray(result.data) ? result.data[0] : result.data
  if (!credit) throw new Error('Atomic subscription payment credit returned no result')
  const tokens = Number(credit.balance_after)
  if (!credit.credited) {
    return { credited: false, tokens: Number.isFinite(tokens) ? tokens : null, reason: credit.message || 'Subscription payment was already processed' }
  }

  const patient = await findPatientByIdentifier(patientId)
  const emailDelivery = await sendUserNotificationEmail({
    userId: patient?.id || patientId,
    userType: 'patient',
    email: patient?.email,
    name: patient?.name,
    subject: 'GlobalDoc subscription activated',
    message: `Your ${plan.plan} prepaid plan was activated and ${tokensIncluded} tokens were added. Your new balance is ${tokens} tokens.`,
    actionUrl: `${getPublicAppUrl()}/patient`,
    purpose: 'subscription_receipt',
    resourceType: 'payment',
    resourceId: payment.id,
  })
  return { credited: true, tokens, emailDelivery, reason: `Prepaid ${plan.plan} subscription activated and tokens credited` }
}

async function insertPaymentRecord(row) {
  const normalizedRow = {
    ...row,
    doctor_id: await resolvePaymentDoctorId(row.doctor_id),
  }
  const { error } = await supabase.from('payments').insert(normalizedRow)
  if (!error) return { error: null, mode: 'full' }
  if (!isMissingColumnError(error)) return { error, mode: 'full' }

  const fallback = {
    id: normalizedRow.id,
    patient_id: normalizedRow.patient_id,
    doctor_id: normalizedRow.doctor_id,
    amount: normalizedRow.amount,
    currency: normalizedRow.currency || 'NGN',
    type: normalizedRow.type || normalizedRow.payment_type || 'token_purchase',
    status: normalizedRow.status || 'pending',
    provider: normalizedRow.provider || normalizedRow.payment_provider || 'kora',
    reference: normalizedRow.reference || normalizedRow.provider_reference || normalizedRow.id,
    provider_reference: normalizedRow.reference || normalizedRow.provider_reference || normalizedRow.id,
    created_at: normalizedRow.created_at || new Date().toISOString(),
  }

  let candidate = { ...fallback }
  let lastError = null
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const retry = await supabase.from('payments').insert(candidate)
    if (!retry.error) return { error: null, mode: 'adaptive' }
    lastError = retry.error
    if (!isMissingColumnError(retry.error)) break
    const missingColumn = getMissingColumnName(retry.error)
    if (!missingColumn || !(missingColumn in candidate)) break
    const { [missingColumn]: _removed, ...nextCandidate } = candidate
    candidate = nextCandidate
  }
  return { error: lastError || error, mode: 'adaptive' }
}

async function insertAdaptive(table, rowOrRows) {
  const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows]
  let candidate = rows.map((row) => ({ ...row }))
  let lastError = null

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { error } = await supabase.from(table).insert(Array.isArray(rowOrRows) ? candidate : candidate[0])
    if (!error) return { error: null }
    lastError = error
    if (!isMissingColumnError(error)) break
    const missingColumn = getMissingColumnName(error)
    if (!missingColumn || !candidate.some((row) => missingColumn in row)) break
    candidate = candidate.map((row) => {
      const { [missingColumn]: _removed, ...nextRow } = row
      return nextRow
    })
  }

  return { error: lastError }
}

async function updateAdaptive(table, updates, applyFilter, options = {}) {
  let candidate = { ...updates }
  let lastError = null
  const select = options.select === undefined ? '*' : options.select
  const maybeSingle = options.maybeSingle !== false

  for (let attempt = 0; attempt < 12; attempt += 1) {
    let query = applyFilter(supabase.from(table).update(candidate))
    if (select) query = query.select(select)
    if (maybeSingle) query = query.maybeSingle()
    const { data, error } = await query
    if (!error) return { data, error: null }
    lastError = error
    if (!isMissingColumnError(error)) break
    const missingColumn = getMissingColumnName(error)
    if (!missingColumn || !(missingColumn in candidate)) break
    const { [missingColumn]: _removed, ...nextCandidate } = candidate
    candidate = nextCandidate
  }

  return { data: null, error: lastError }
}

async function insertOneReturningAdaptive(table, row) {
  let candidate = { ...row }
  let lastError = null
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { data, error } = await supabase.from(table).insert(candidate).select('*').maybeSingle()
    if (!error) return { data, error: null }
    lastError = error
    if (!isMissingColumnError(error)) break
    const missingColumn = getMissingColumnName(error)
    if (!missingColumn || !(missingColumn in candidate)) break
    const { [missingColumn]: _removed, ...nextCandidate } = candidate
    candidate = nextCandidate
  }
  return { data: null, error: lastError }
}

function isIntegerSyntaxError(error) {
  const text = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`.toLowerCase()
  return text.includes('22p02') || text.includes('invalid input syntax for type integer')
}

async function upsertByConflictAdaptive(table, rowOrRows, conflictColumns) {
  const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows]
  const columns = Array.isArray(conflictColumns) ? conflictColumns : [conflictColumns]
  const result = await supabase.from(table).upsert(rows, { onConflict: columns.join(',') })
  if (!result.error || !isMissingConflictConstraintError(result.error)) return result

  for (const row of rows) {
    let updateQuery = supabase.from(table).update(row)
    for (const column of columns) updateQuery = updateQuery.eq(column, row[column])
    const update = await updateQuery.select(columns.join(',')).limit(1)
    if (update.error) return update
    if (!update.data?.length) {
      const insert = await insertAdaptive(table, row)
      if (insert.error) return insert
    }
  }
  return { error: null }
}

async function insertVitalParameterAdaptive(vital) {
  const attempts = [
    vital,
    Object.fromEntries(Object.entries(vital).filter(([key]) => key !== 'id')),
    Object.fromEntries(Object.entries(vital).filter(([key]) => key !== 'id' && key !== 'request_id')),
  ]
  let lastError = null

  for (const attempt of attempts) {
    const insert = await insertAdaptive('vital_parameters', attempt)
    if (!insert.error) return { error: null, row: attempt }
    lastError = insert.error
    if (!isIntegerSyntaxError(insert.error)) break
  }

  return { error: lastError, row: null }
}

async function resolvePaymentDoctorId(value) {
  const requested = String(value || '').trim()
  if (requested && requested !== 'system') return requested
  const { data } = await supabase.from('doctors').select('id').limit(1).maybeSingle()
  return data?.id ? String(data.id) : requested || 'system'
}

function isMissingColumnError(error) {
  const text = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`.toLowerCase()
  return text.includes('schema cache') || text.includes('column')
}

function isMissingConflictConstraintError(error) {
  const text = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`.toLowerCase()
  return text.includes('no unique or exclusion constraint matching the on conflict specification')
}

function getMissingColumnName(error) {
  const text = `${error?.message || ''} ${error?.details || ''}`
  const quoted = text.match(/'([^']+)'\s+column/i)
  if (quoted?.[1]) return quoted[1]
  const named = text.match(/column\s+"?([a-zA-Z0-9_]+)"?\s+(?:does not exist|of)/i)
  return named?.[1] || ''
}

function withoutOptionalDoctorPayoutColumns(row) {
  const {
    bank_code,
    bank_account,
    currency,
    payout_method,
    mobile_money_operator,
    mobile_money_number,
    license_issuer,
    license_expiry,
    gender,
    profile_photo_url,
    ...safeRow
  } = row
  return safeRow
}

function sanitizePatientForResponse(patient) {
  if (!patient) return null
  const { password, portal_pin, ...rest } = patient
  const gender = patient.gender || patient.sex || ''
  const profilePhotoUrl = patient.profilePhotoUrl || patient.profile_photo_url || patient.avatar_url || ''
  return {
    ...rest,
    gender,
    sex: gender,
    profilePhotoUrl,
    profile_photo_url: profilePhotoUrl,
  }
}

function sanitizePatientSession(patient) {
  const sanitized = sanitizePatientForResponse(patient)
  return sanitized ? { ...sanitized, session_proof: createActorSessionProof('patient', sanitized.id) } : null
}

function sanitizeDoctorForResponse(doctor) {
  if (!doctor) return null
  const { password, doctors, phone, ...rest } = doctor
  const isOnline = isDoctorRecentlyOnline(doctor)
  const earningsTokens = Number(doctor.earningsTokens ?? doctor.earnings_tokens ?? doctors?.earnings_tokens ?? 0) || 0
  const gender = doctor.gender || doctor.sex || doctors?.gender || ''
  const profilePhotoUrl = doctor.profilePhotoUrl || doctor.profile_photo_url || doctors?.profile_photo_url || doctor.passportDataUrl || doctor.passport_data_url || doctors?.passport_data_url || ''
  const accountStatus = doctor.accountStatus || doctor.account_status || doctors?.account_status || 'active'
  const suspensionReason = doctor.suspensionReason || doctor.suspension_reason || doctors?.suspension_reason || ''
  const specialty = doctor.specialty || doctors?.specialty || 'General Practitioner'
  const basicConsultationTokens = getFairConsultationTokens({ ...doctors, ...doctor, specialty }, 'basic')
  const premiumConsultationTokens = getFairConsultationTokens({ ...doctors, ...doctor, specialty }, 'premium')
  return {
    ...rest,
    specialty,
    fee: basicConsultationTokens,
    consultation_fee: basicConsultationTokens,
    price: { basic: basicConsultationTokens, premium: premiumConsultationTokens },
    earningsTokens,
    earnings_tokens: earningsTokens,
    gender,
    sex: gender,
    profilePhotoUrl,
    profile_photo_url: profilePhotoUrl,
    bankCode: doctor.bankCode ?? doctor.bank_code ?? doctors?.bank_code ?? '',
    bankAccount: doctor.bankAccount ?? doctor.bank_account ?? doctors?.bank_account ?? '',
    payoutMethod: doctor.payoutMethod ?? doctor.payout_method ?? doctors?.payout_method ?? 'bank_account',
    mobileMoneyOperator: doctor.mobileMoneyOperator ?? doctor.mobile_money_operator ?? doctors?.mobile_money_operator ?? '',
    mobileMoneyNumber: doctor.mobileMoneyNumber ?? doctor.mobile_money_number ?? doctors?.mobile_money_number ?? '',
    currency: doctor.currency ?? doctors?.currency ?? '',
    isOnline,
    is_online: isOnline,
    accountStatus,
    account_status: accountStatus,
    suspensionReason,
    suspension_reason: suspensionReason,
    verified: Boolean(doctor.verified || doctors?.verified),
    license_verified: Boolean(doctor.license_verified || doctors?.license_verified),
    approval_status: (doctor.verified || doctors?.verified) ? 'approved' : 'pending_review',
  }
}

function sanitizeDoctorSession(doctor) {
  const sanitized = sanitizeDoctorForResponse(doctor)
  const phone = String(doctor?.phone ?? doctor?.doctors?.phone ?? '').trim()
  return sanitized ? { ...sanitized, phone, session_proof: createActorSessionProof('doctor', sanitized.id) } : null
}

async function findPatientByIdentifier(identifier) {
  const raw = String(identifier || '').trim()
  if (!raw) return null
  const compact = raw.replace(/\s+/g, '')
  const normalized = compact.toUpperCase()
  const normalizedLoose = normalized.replace(/[^A-Z0-9-]/g, '')
  const noHyphen = normalizedLoose.replace(/-/g, '')

  const exact = await supabase.from('patients').select('*').eq('id', compact).maybeSingle()
  if (exact.data) return exact.data

  if (normalized !== compact) {
    const upper = await supabase.from('patients').select('*').eq('id', normalized).maybeSingle()
    if (upper.data) return upper.data
  }

  if (normalizedLoose && normalizedLoose !== compact && normalizedLoose !== normalized) {
    const loose = await supabase.from('patients').select('*').eq('id', normalizedLoose).maybeSingle()
    if (loose.data) return loose.data
  }

  if (noHyphen && noHyphen !== normalizedLoose) {
    const { data: candidates } = await supabase
      .from('patients')
      .select('*')
      .ilike('id', `%${noHyphen.slice(-8)}%`)
      .order('created_at', { ascending: false })
      .limit(20)
    const matched = (candidates || []).find((row) => String(row.id || '').toUpperCase().replace(/-/g, '') === noHyphen)
    if (matched) return matched
  }

  const fuzzy = await supabase.from('patients').select('*').ilike('id', `%${normalizedLoose || compact}%`).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (fuzzy.data) return fuzzy.data

  if (/^\d{6}$/.test(compact)) {
    const byPin = await supabase.from('patients').select('*').eq('portal_pin', compact).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (byPin.data) return byPin.data
  }

  return null
}

function normalizeDoctorPayload(body = {}) {
  const specialty = String(body.specialty || 'General Practitioner').trim()
  const requestedFee = safeNumber(body.consultation_fee ?? body.fee)
  const consultationFee = isGeneralPractitioner(specialty)
    ? Math.max(1, Math.min(20, requestedFee || 20))
    : Math.max(40, requestedFee || 40)
  return {
    email: String(body.email || '').trim().toLowerCase(),
    password: String(body.password || '').trim(),
    name: String(body.name || '').trim(),
    phone: String(body.phone || '').trim(),
    specialty,
    location: String(body.location || '').trim(),
    languages: Array.isArray(body.languages)
      ? body.languages.filter(Boolean)
      : String(body.languages || 'English').split(',').map((item) => item.trim()).filter(Boolean),
    consultationFee,
    licenseNumber: String(body.licenseNumber || body.license_number || '').trim(),
    licenseIssuer: String(body.licenseIssuer || body.license_issuer || '').trim(),
    licenseExpiry: body.licenseExpiry || body.license_expiry || null,
    gender: String(body.gender || body.sex || '').trim(),
    profilePhotoUrl: String(body.profilePhotoUrl || body.profile_photo_url || '').trim(),
    signatureDataUrl: String(body.signatureDataUrl || body.signature_data_url || '').trim(),
    passportDataUrl: String(body.passportDataUrl || body.passport_data_url || '').trim(),
    bankCode: String(body.bankCode || body.bank_code || '').trim(),
    bankAccount: String(body.bankAccount || body.bank_account || '').trim(),
    currency: String(body.currency || '').trim(),
    payoutMethod: String(body.payoutMethod || body.payout_method || 'bank_account').trim(),
    mobileMoneyOperator: String(body.mobileMoneyOperator || body.mobile_money_operator || '').trim(),
    mobileMoneyNumber: String(body.mobileMoneyNumber || body.mobile_money_number || '').trim(),
  }
}

function buildDoctorConsultationPrice(specialty, consultationFee) {
  const basic = getFairConsultationTokens({ specialty, fee: consultationFee }, 'basic')
  return isGeneralPractitioner(specialty)
    ? { basic, premium: basic }
    : { basic, premium: Math.max(60, basic) }
}

function normalizeEnvSecret(value) {
  const trimmed = String(value || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (trimmed.length >= 2 && (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
    || (trimmed.startsWith('`') && trimmed.endsWith('`'))
  )) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function getSmtpSettings() {
  const host = normalizeEnvSecret(process.env.SMTP_HOST || process.env.EMAIL_HOST || 'smtp.gmail.com').toLowerCase()
  const isGmailSmtp = String(host).toLowerCase().includes('gmail.com')
  const user = normalizeEnvSecret(process.env.SMTP_USER || process.env.EMAIL_USER || process.env.MAIL_USER || process.env.GMAIL_USER || '').toLowerCase()
  const passwordCandidates = [
    ['SMTP_PASS', process.env.SMTP_PASS],
    ['SMTP_PASSWORD', process.env.SMTP_PASSWORD],
    ['SMTP_APP_PASSWORD', process.env.SMTP_APP_PASSWORD],
    ['GMAIL_APP_PASSWORD', process.env.GMAIL_APP_PASSWORD],
    ['GMAIL_APP_PASS', process.env.GMAIL_APP_PASS],
    ['EMAIL_PASS', process.env.EMAIL_PASS],
    ['MAIL_PASS', process.env.MAIL_PASS],
  ].map(([source, value]) => {
    const normalized = normalizeEnvSecret(value)
    return {
      source,
      pass: isGmailSmtp ? normalized.replace(/\s+/g, '') : normalized,
    }
  }).filter((candidate) => candidate.pass && !/^replace[_ -]?me$/i.test(candidate.pass))
  const selectedPassword = isGmailSmtp
    ? passwordCandidates.find((candidate) => /^[a-z0-9]{16}$/i.test(candidate.pass)) || passwordCandidates[0]
    : passwordCandidates[0]
  const pass = selectedPassword?.pass || ''
  const oauthClientId = normalizeEnvSecret(process.env.GMAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '')
  const oauthClientSecret = normalizeEnvSecret(process.env.GMAIL_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '')
  const oauthRefreshToken = normalizeEnvSecret(process.env.GMAIL_REFRESH_TOKEN || process.env.GOOGLE_REFRESH_TOKEN || '')
  const oauthConfigured = Boolean(isGmailSmtp && user && oauthClientId && oauthClientSecret && oauthRefreshToken)
  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || 587)
  const secure = process.env.SMTP_SECURE !== undefined
    ? String(process.env.SMTP_SECURE).toLowerCase() === 'true'
    : port === 465
  const from = normalizeEnvSecret(process.env.SMTP_FROM || process.env.EMAIL_FROM || user).toLowerCase()
  const fromName = normalizeEnvSecret(process.env.SMTP_FROM_NAME || 'GlobalDoc Connect')
  const warnings = []
  const gmailAppPasswordFormat = !isGmailSmtp || /^[a-z0-9]{16}$/i.test(pass)
  const authMode = isGmailSmtp && !gmailAppPasswordFormat && oauthConfigured ? 'oauth2' : 'password'
  if (isGmailSmtp && pass && !gmailAppPasswordFormat) {
    warnings.push('The configured Gmail password is not a 16-letter App Password. A Google OAuth client ID, normal account password, or API key cannot authenticate SMTP.')
  }
  if (isGmailSmtp && user && !/@gmail\.com$/i.test(user) && !/@googlemail\.com$/i.test(user)) {
    warnings.push('SMTP_USER is not a Gmail address. For Google Workspace, confirm SMTP access is enabled for the account.')
  }
  if (isGmailSmtp && from && user && from !== user) {
    warnings.push('SMTP_FROM differs from SMTP_USER. Gmail may replace or reject an unverified sender address.')
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    warnings.push('NODE_TLS_REJECT_UNAUTHORIZED=0 disables TLS certificate verification. Remove it from production environment variables.')
  }
  return {
    user,
    pass,
    host,
    port,
    secure,
    from,
    fromName,
    warnings,
    credentialSource: selectedPassword?.source || '',
    passwordLength: pass.length,
    gmailAppPasswordFormat,
    isGmailSmtp,
    oauthClientId,
    oauthClientSecret,
    oauthRefreshToken,
    oauthConfigured,
    authMode,
  }
}

function describeSmtpError(error) {
  const message = String(error?.message || error || 'SMTP send failed')
  const code = error?.code ? ` (${error.code})` : ''
  const command = error?.command ? ` during ${error.command}` : ''
  if (/Invalid login|Username and Password not accepted|535/i.test(message)) {
    return `Gmail rejected the SMTP login${code}. Use a fresh 16-letter Gmail App Password for the exact SMTP_USER account; Google OAuth client IDs and normal Gmail passwords do not work for SMTP.`
  }
  if (/self signed|certificate|tls/i.test(message)) {
    return `SMTP TLS/certificate error${code}: ${message}`
  }
  if (/timeout|timed out|ETIMEDOUT|ESOCKET/i.test(message)) {
    return `SMTP connection timed out${code}. Check SMTP_HOST, SMTP_PORT, SMTP_SECURE, and network access.`
  }
  return `${message}${code}${command}`
}

async function recordEmailDelivery({ to, subject, purpose, resourceType, resourceId, userId, userType, result }) {
  const row = {
    id: generateId('email'),
    recipient_email: String(to || '').trim().toLowerCase(),
    subject: String(subject || '').trim(),
    purpose: String(purpose || 'notification').trim(),
    resource_type: resourceType || null,
    resource_id: resourceId || null,
    user_id: userId || null,
    user_type: userType || null,
    status: result?.sent ? 'sent' : 'failed',
    provider_message_id: result?.messageId || null,
    provider_response: result?.response || null,
    failure_reason: result?.sent ? null : result?.reason || 'Email was not sent',
    created_at: new Date().toISOString(),
  }
  await insertAdaptive('email_delivery_logs', row).catch(() => null)
  return result
}

async function sendSmtpEmail({ to, subject, text, html, purpose, resourceType, resourceId, userId, userType }) {
  const settings = getSmtpSettings()
  const configured = Boolean(settings.user && to && (
    settings.authMode === 'oauth2' ? settings.oauthConfigured : settings.pass
  ))
  if (!configured) {
    return recordEmailDelivery({ to, subject, purpose, resourceType, resourceId, userId, userType, result: {
      sent: false,
      reason: 'SMTP credentials or recipient email missing',
      configured: false,
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      authMode: settings.authMode,
      credentialSource: settings.credentialSource,
      passwordLength: settings.passwordLength,
      gmailAppPasswordFormat: settings.gmailAppPasswordFormat,
      warnings: settings.warnings,
    } })
  }
  if (settings.isGmailSmtp && settings.authMode === 'password' && !settings.gmailAppPasswordFormat) {
    return recordEmailDelivery({ to, subject, purpose, resourceType, resourceId, userId, userType, result: {
      sent: false,
      reason: `The selected ${settings.credentialSource || 'SMTP password'} is ${settings.passwordLength} characters after normalization. Gmail SMTP requires a separate 16-character App Password; an App ID, OAuth Client ID, API key, or normal account password will be rejected.`,
      configured: true,
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      authMode: settings.authMode,
      credentialSource: settings.credentialSource,
      passwordLength: settings.passwordLength,
      gmailAppPasswordFormat: false,
      warnings: settings.warnings,
    } })
  }

  const auth = settings.authMode === 'oauth2'
    ? {
        type: 'OAuth2',
        user: settings.user,
        clientId: settings.oauthClientId,
        clientSecret: settings.oauthClientSecret,
        refreshToken: settings.oauthRefreshToken,
      }
    : { user: settings.user, pass: settings.pass }
  const transporter = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
    tls: { servername: settings.host },
  })

  try {
    await transporter.verify()
    const info = await transporter.sendMail({
      from: `"${settings.fromName}" <${settings.from}>`,
      to,
      subject,
      text,
      html,
    })
    const rejected = Array.isArray(info.rejected) ? info.rejected : []
    if (rejected.length > 0) {
      return recordEmailDelivery({ to, subject, purpose, resourceType, resourceId, userId, userType, result: { sent: false, reason: `SMTP rejected: ${rejected.join(', ')}`, messageId: info.messageId || null, accepted: info.accepted || [] } })
    }
    return recordEmailDelivery({ to, subject, purpose, resourceType, resourceId, userId, userType, result: { sent: true, messageId: info.messageId || null, accepted: info.accepted || [], response: info.response || null, warnings: settings.warnings } })
  } catch (error) {
    return recordEmailDelivery({ to, subject, purpose, resourceType, resourceId, userId, userType, result: {
      sent: false,
      reason: describeSmtpError(error),
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      configured: true,
      authMode: settings.authMode,
      credentialSource: settings.credentialSource,
      passwordLength: settings.passwordLength,
      gmailAppPasswordFormat: settings.gmailAppPasswordFormat,
      warnings: settings.warnings,
    } })
  }
}

async function sendUserNotificationEmail({ userId, userType, email, name, subject, message, actionUrl, purpose, resourceType, resourceId }) {
  let recipient = String(email || '').trim().toLowerCase()
  let recipientName = String(name || '').trim()
  if (!recipient && userId) {
    const table = userType === 'doctor' ? 'doctors_auth' : 'patients'
    const lookup = await supabase.from(table).select('email,name').eq('id', userId).maybeSingle()
    recipient = String(lookup.data?.email || '').trim().toLowerCase()
    recipientName = recipientName || String(lookup.data?.name || '').trim()
    if (!recipient && userType === 'doctor') {
      const profile = await supabase.from('doctors').select('email,name').eq('id', userId).maybeSingle()
      recipient = String(profile.data?.email || '').trim().toLowerCase()
      recipientName = recipientName || String(profile.data?.name || '').trim()
    }
  }
  if (!recipient) return { sent: false, reason: 'Recipient email missing' }
  const safeMessage = String(message || '').trim()
  const link = actionUrl ? `\n\nOpen GlobalDoc: ${actionUrl}` : ''
  return sendSmtpEmail({
    to: recipient,
    subject,
    text: `Hello ${recipientName || 'GlobalDoc user'},\n\n${safeMessage}${link}\n\nGlobalDoc Connect`,
    html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#0f172a"><h2 style="color:#0f766e">${subject}</h2><p>Hello ${recipientName || 'GlobalDoc user'},</p><p>${safeMessage}</p>${actionUrl ? `<p><a href="${actionUrl}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#0f766e;color:#fff;text-decoration:none">Open GlobalDoc</a></p>` : ''}<p style="color:#64748b">GlobalDoc Connect</p></div>`,
    purpose,
    resourceType,
    resourceId,
    userId,
    userType,
  })
}

async function sendDoctorApprovalEmail(doctor) {
  if (!doctor?.email) return { sent: false, reason: 'Doctor email missing' }
  const appUrl = normalizeAppBaseUrl(process.env.APP_BASE_URL || process.env.VITE_PUBLIC_APP_URL || process.env.VITE_API_BASE) || 'https://globaldoctorplatform.vercel.app'
  return sendSmtpEmail({
    to: doctor.email,
    subject: 'Your GlobalDoc Connect doctor account has been approved',
    text: [
      `Hello Dr. ${doctor.name || ''},`,
      '',
      'Your doctor account has been reviewed and approved.',
      `You can now sign in at ${appUrl}/doctor`,
      '',
      'GlobalDoc Connect',
    ].join('\n'),
  })
}

async function isPlatformAdminRequest(req) {
  const email = (req.headers['x-admin-email'] || '').trim()
  const password = (req.headers['x-admin-password'] || '').trim()
  if (!email || !password) return false
  const { data: admin } = await supabase.from('admins').select('*').eq('email', email).maybeSingle()
  if (!admin) return false
  const { data: ok, error } = await supabase.rpc('check_password', { pass: password, hashed: admin.password })
  if (error) return false
  return ok === true
}

async function getServerSettings() {
  const { data } = await supabase.from('server_settings').select('*')
  const settings = {}
  for (const row of data || []) {
    settings[row.key] = row.value
  }
  return {
    minimumSubscriptionUSD: Math.min(10000, Math.max(1, Math.ceil(Number(settings.patientMinimumDepositUSD || settings.minimumSubscriptionUSD) || 10))),
    patientMinimumDepositUSD: Math.min(10000, Math.max(1, Math.ceil(Number(settings.patientMinimumDepositUSD || settings.minimumSubscriptionUSD) || 10))),
    tokenPerUSDFirstPurchase: Number(settings.tokenPerUSDFirstPurchase) || 10,
    tokenPerUSDRepeatPurchase: Number(settings.tokenPerUSDRepeatPurchase) || 7.5,
    tokenToUSD: Number(settings.tokenToUSD) || 10,
    doctorMinimumWithdrawalUSD: Number(settings.doctorMinimumWithdrawalUSD) || 5,
    platformPaused: String(settings.platformPaused || 'false').toLowerCase() === 'true',
    platformPauseMessage: settings.platformPauseMessage || 'We are sorry, GlobalDoc is currently under review or update. Please try again shortly.',
  }
}

async function getPlatformPauseStatus() {
  const settings = await getServerSettings()
  return {
    paused: Boolean(settings.platformPaused),
    message: settings.platformPauseMessage,
  }
}

async function blockIfPlatformPaused(req, res) {
  const path = String(req.path || req.originalUrl || '')
  if (
    path === '/api/doctors/login' ||
    path === '/api/config' ||
    path === '/api/settings' ||
    path.startsWith('/api/admin/')
  ) {
    return false
  }
  if (await isPlatformAdminRequest(req)) return false
  const status = await getPlatformPauseStatus()
  if (!status.paused) return false
  res.status(503).json({
    error: status.message,
    platformPaused: true,
    message: status.message,
  })
  return true
}

async function getPatientTokenBalance(patientId) {
  const [walletResult, patientResult, ledgerResult] = await Promise.all([
    supabase.from('patient_tokens').select('balance').eq('patient_id', patientId).maybeSingle(),
    supabase.from('patients').select('tokens').eq('id', patientId).maybeSingle(),
    supabase.from('token_transactions').select('amount').eq('patient_id', patientId).limit(1000),
  ])
  const walletBalance = Number(walletResult.data?.balance)
  const patientBalance = Number(patientResult.data?.tokens)
  const validBalances = [walletBalance, patientBalance].filter(Number.isFinite)
  const ledgerRows = Array.isArray(ledgerResult.data) ? ledgerResult.data : []
  const ledgerBalance = ledgerRows.reduce((sum, transaction) => sum + (Number(transaction.amount) || 0), 0)
  const ledgerAvailable = !ledgerResult.error && ledgerRows.length > 0
  const reconciledBalance = ledgerAvailable
    ? Math.max(0, Math.round(ledgerBalance * 100) / 100)
    : validBalances.length > 0 ? Math.max(0, Math.round(Math.max(...validBalances) * 100) / 100) : 0

  if (patientResult.data && (!Number.isFinite(walletBalance) || walletBalance !== reconciledBalance)) {
    void upsertPatientTokenBalance(patientId, reconciledBalance)
      .then(({ error }) => {
        if (error) console.warn('Patient token wallet repair skipped:', error.message)
      })
      .catch((error) => console.warn('Patient token wallet repair skipped:', error.message))
  }
  if (patientResult.data && (!Number.isFinite(patientBalance) || patientBalance !== reconciledBalance)) {
    void supabase.from('patients').update({ tokens: reconciledBalance }).eq('id', patientId)
      .then((update) => {
        if (update.error && !isMissingColumnError(update.error)) console.warn('Patient token mirror repair skipped:', update.error.message)
      })
      .catch((error) => console.warn('Patient token mirror repair skipped:', error.message))
  }
  return reconciledBalance
}

async function upsertPatientTokenBalance(patientId, balance) {
  const normalizedBalance = Math.max(0, Math.round((Number(balance) || 0) * 100) / 100)
  const row = {
    patient_id: patientId,
    balance: normalizedBalance,
    updated_at: new Date().toISOString(),
  }
  let result = await supabase.from('patient_tokens').upsert(row, { onConflict: 'patient_id' })
  if (!result.error) return { error: null, balance: normalizedBalance, mode: 'full' }

  if (isMissingColumnError(result.error) && getMissingColumnName(result.error) === 'updated_at') {
    const { updated_at: _updatedAt, ...fallbackRow } = row
    result = await supabase.from('patient_tokens').upsert(fallbackRow, { onConflict: 'patient_id' })
    if (!result.error) return { error: null, balance: normalizedBalance, mode: 'without_updated_at' }
  }

  if (isMissingConflictConstraintError(result.error)) {
    const withoutUpdatedAt = isMissingColumnError(result.error)
    const candidate = withoutUpdatedAt
      ? { patient_id: patientId, balance: normalizedBalance }
      : row
    let update = await supabase
      .from('patient_tokens')
      .update(candidate)
      .eq('patient_id', patientId)
      .select('patient_id')
      .limit(1)
    if (update.error && isMissingColumnError(update.error) && 'updated_at' in candidate) {
      update = await supabase
        .from('patient_tokens')
        .update({ balance: normalizedBalance })
        .eq('patient_id', patientId)
        .select('patient_id')
        .limit(1)
    }
    if (!update.error && update.data?.length) {
      return { error: null, balance: normalizedBalance, mode: 'update_without_constraint' }
    }
    const insert = await insertAdaptive('patient_tokens', candidate)
    if (!insert.error) return { error: null, balance: normalizedBalance, mode: 'insert_without_constraint' }
    return { error: update.error || insert.error, balance: normalizedBalance, mode: 'failed_without_constraint' }
  }

  return { error: result.error, balance: normalizedBalance, mode: 'failed' }
}

async function hasTokenCreditForPayment(patientId, paymentReference) {
  const reference = String(paymentReference || '').trim()
  if (!patientId || !reference) return false

  const byReference = await supabase
    .from('token_transactions')
    .select('id')
    .eq('patient_id', patientId)
    .eq('transaction_type', 'purchase')
    .eq('reference', reference)
    .limit(1)
  if (!byReference.error) return Boolean(byReference.data?.length)
  if (!isMissingColumnError(byReference.error)) {
    console.warn('Token credit reference check skipped:', byReference.error.message)
    return false
  }

  const { data, error } = await supabase
    .from('token_transactions')
    .select('id')
    .eq('patient_id', patientId)
    .eq('transaction_type', 'purchase')
    .ilike('description', `%${reference}%`)
    .limit(1)
  if (error) {
    console.warn('Token credit idempotency check skipped:', error.message)
    return false
  }
  return Boolean(data?.length)
}

async function ensurePatientTokenLedgerBaseline(patientId, currentBalance) {
  const balance = Math.max(0, Math.round((Number(currentBalance) || 0) * 100) / 100)
  if (!patientId || balance <= 0) return
  const existing = await supabase
    .from('token_transactions')
    .select('id')
    .eq('patient_id', patientId)
    .limit(1)
  if (existing.error || existing.data?.length) return

  const baseline = await insertAdaptive('token_transactions', {
    id: generateId('txn'),
    patient_id: patientId,
    transaction_type: 'opening_balance',
    amount: balance,
    description: 'Legacy wallet opening balance',
    reference: `opening-balance-${patientId}`,
    metadata: { source: 'automatic_ledger_repair' },
    created_at: new Date().toISOString(),
  })
  if (baseline.error && String(baseline.error.code || '') !== '23505') throw baseline.error
}

async function deductPatientTokens(patientId, amount, description = '', options = {}) {
  const tokens = Math.max(0, Math.round((Number(amount) || 0) * 100) / 100)
  const suppliedBalance = Number(options.currentBalance)
  const current = Number.isFinite(suppliedBalance) ? suppliedBalance : await getPatientTokenBalance(patientId)
  if (current < tokens) return false
  await ensurePatientTokenLedgerBaseline(patientId, current)
  const newBalance = current - tokens
  const [walletUpdate, patientUpdate] = await Promise.all([
    upsertPatientTokenBalance(patientId, newBalance),
    supabase.from('patients').update({ tokens: newBalance }).eq('id', patientId),
  ])
  if (walletUpdate.error) throw walletUpdate.error
  if (patientUpdate.error && !isMissingColumnError(patientUpdate.error)) throw patientUpdate.error
  const transaction = await insertAdaptive('token_transactions', {
    id: generateId('txn'),
    patient_id: patientId,
    transaction_type: 'use',
    amount: -tokens,
    description: description || `Deducted ${tokens} tokens`,
    created_at: new Date().toISOString()
  })
  if (transaction.error) throw transaction.error
  return true
}

async function creditPatientTokens(patientId, amount, description = 'Token credit', options = {}) {
  const suppliedBalance = Number(options.currentBalance)
  const current = Number.isFinite(suppliedBalance) ? suppliedBalance : await getPatientTokenBalance(patientId)
  const tokenAmount = Math.max(0, Math.round(Number(amount) || 0))
  await ensurePatientTokenLedgerBaseline(patientId, current)
  const newBalance = current + tokenAmount
  const [walletUpdate, patientUpdate] = await Promise.all([
    upsertPatientTokenBalance(patientId, newBalance),
    supabase.from('patients').update({ tokens: newBalance }).eq('id', patientId),
  ])
  if (walletUpdate.error) throw walletUpdate.error
  if (patientUpdate.error && !isMissingColumnError(patientUpdate.error)) throw patientUpdate.error
  if (!options.skipTransaction) {
    const transaction = await insertAdaptive('token_transactions', {
      id: generateId('txn'),
      patient_id: patientId,
      transaction_type: options.transactionType || 'purchase',
      amount: tokenAmount,
      description,
      reference: options.reference || null,
      metadata: options.metadata || null,
      created_at: new Date().toISOString()
    })
    if (transaction.error) throw transaction.error
  }
  return newBalance
}

function calculateDirectConsultationProration({ consultation = {}, reservedTokens = 0, requestedDurationMin }) {
  const plannedMinutes = Math.max(1, Math.round(Number(consultation.duration_min || 15) || 15))
  const tokensReserved = Math.max(0, Math.round(Number(reservedTokens) || 0))
  let actualMinutes = Number(requestedDurationMin)
  if (!Number.isFinite(actualMinutes)) {
    const createdAt = new Date(consultation.created_at || Date.now()).getTime()
    actualMinutes = Number.isFinite(createdAt) ? (Date.now() - createdAt) / 60000 : plannedMinutes
  }
  const billableMinutes = Math.min(plannedMinutes, Math.max(0, Math.ceil(actualMinutes)))
  const finalTokens = tokensReserved > 0
    ? Math.min(tokensReserved, Math.ceil((tokensReserved * billableMinutes) / plannedMinutes))
    : 0
  return {
    plannedMinutes,
    billableMinutes,
    reservedTokens: tokensReserved,
    finalTokens,
    refundTokens: Math.max(0, tokensReserved - finalTokens),
    ratio: tokensReserved > 0 ? finalTokens / tokensReserved : billableMinutes / plannedMinutes,
  }
}

function prorateDirectHomeSplit(split = {}, ratio = 1, durationMin = 15) {
  const boundedRatio = Math.min(1, Math.max(0, Number(ratio) || 0))
  const total = Math.round((Number(split.total_ngn) || 0) * boundedRatio)
  const doctor = Math.round((Number(split.doctor_ngn) || 0) * boundedRatio)
  const facility = Math.round((Number(split.facility_ngn) || 0) * boundedRatio)
  const dataFee = Math.round((Number(split.data_fee_ngn) || 0) * boundedRatio)
  const platform = Math.max(0, total - doctor - facility - dataFee)
  return {
    ...split,
    durationMin: Math.max(0, Math.round(Number(durationMin) || 0)),
    duration_min: Math.max(0, Math.round(Number(durationMin) || 0)),
    blocks: Math.max(1, Number(split.blocks) || 1),
    total_ngn: total,
    patient_copay_ngn: total,
    doctor_ngn: doctor,
    facility_ngn: facility,
    platform_ngn: platform,
    data_fee_ngn: dataFee,
    facility_topup_ngn: 0,
  }
}
async function getDoctorProfile(id) {
  const profileResult = await supabase.from('doctors').select('*').eq('id', id).maybeSingle()
  if (profileResult.data) return profileResult.data

  const authResult = await supabase.from('doctors_auth').select('*').eq('id', id).maybeSingle()
  if (!authResult.data?.email) return authResult.data || null
  const byEmail = await supabase.from('doctors').select('*').eq('email', authResult.data.email).maybeSingle()
  return byEmail.data ? { ...authResult.data, ...byEmail.data, id: byEmail.data.id } : authResult.data
}

async function updateDoctorEarnings(doctorId, tokens) {
  const { data: doctor } = await supabase.from('doctors').select('earnings_tokens').eq('id', doctorId).maybeSingle()
  const current = Number(doctor?.earnings_tokens) || 0
  const updated = Math.max(0, current + Number(tokens || 0))
  await supabase.from('doctors').update({ earnings_tokens: updated }).eq('id', doctorId)
  return updated
}

async function convertNgnToDoctorTokens(amountNgn) {
  const amount = Math.max(0, Number(amountNgn) || 0)
  if (amount <= 0) return 0
  const settings = await getServerSettings()
  const tokens = (amount / getKoraUsdExchangeRate()) * settings.tokenToUSD
  return Math.max(1, Math.round(tokens))
}

async function convertNgnToPatientTokens(amountNgn) {
  const amount = Math.max(0, Number(amountNgn) || 0)
  if (amount <= 0) return 0
  const settings = await getServerSettings()
  const tokens = (amount / getKoraUsdExchangeRate()) * settings.tokenToUSD
  return Math.max(1, Math.ceil(tokens))
}

async function chargePatientTokensForNgn({ patientId, amountNgn, description }) {
  const tokens = await convertNgnToPatientTokens(amountNgn)
  if (tokens <= 0) return { ok: true, tokens: 0, balance: await getPatientTokenBalance(patientId) }
  const balance = await getPatientTokenBalance(patientId)
  if (balance < tokens) return { ok: false, tokens, balance }
  const ok = await deductPatientTokens(patientId, tokens, description)
  if (!ok) return { ok: false, tokens, balance }
  return { ok: true, tokens, balance: balance - tokens }
}

async function reconcileDoctorEarnings(doctorId) {
  const doctor = await getDoctorProfile(doctorId)
  if (!doctor) return null
  const resolvedDoctorId = String(doctor.id || doctorId)

  const { data: consultations, error: consultError } = await supabase
    .from('consultations_ng')
    .select('*')
    .eq('doctor_id', resolvedDoctorId)
    .order('created_at', { ascending: false })
    .limit(1000)
  if (consultError) throw consultError

  const consultationIds = (consultations || []).map((item) => item.id).filter(Boolean)
  let splits = []
  if (consultationIds.length) {
    const splitResult = await supabase.from('revenue_splits_ng').select('*').in('consultation_id', consultationIds)
    if (splitResult.error) throw splitResult.error
    splits = splitResult.data || []
  }

  const splitByConsultation = new Map()
  for (const split of splits) {
    if (!splitByConsultation.has(split.consultation_id)) splitByConsultation.set(split.consultation_id, split)
  }

  let doctorNgn = 0
  for (const consultation of consultations || []) {
    const recordedSplit = splitByConsultation.get(consultation.id)
    if (recordedSplit) {
      doctorNgn += Number(recordedSplit.doctor_ngn) || 0
      continue
    }
    if (consultation.status !== 'completed' && consultation.channel !== 'direct_home') continue
    const computedSplit = consultation.channel === 'direct_home'
      ? calculateConsultationSplitNgn({
          channel: consultation.channel,
          track: consultation.track,
          durationMin: consultation.duration_min,
        })
      : calculateFacilitySpecialtySplit({
          channel: consultation.channel,
          doctor,
          durationMin: consultation.duration_min,
        })
    doctorNgn += Number(computedSplit.doctor_ngn) || 0
  }

  const { data: payouts } = await supabase.from('payouts').select('*').eq('doctor_id', resolvedDoctorId)
  const paidOutTokens = (payouts || []).reduce((sum, payout) => {
    const status = String(payout.status || 'pending').toLowerCase()
    if (['rejected', 'failed', 'cancelled', 'canceled'].includes(status)) return sum
    return sum + (Number(payout.amount_tokens ?? payout.tokens) || 0)
  }, 0)

  const earnedTokens = await convertNgnToDoctorTokens(doctorNgn)
  const healthAiUsageResult = await supabase.from('health_ai_token_transactions')
    .select('amount')
    .eq('actor_type', 'doctor')
    .eq('actor_id', resolvedDoctorId)
    .eq('transaction_type', 'usage')
  const healthAiUsageTokens = healthAiUsageResult.error
    ? 0
    : (healthAiUsageResult.data || []).reduce((sum, item) => sum + Math.max(0, -(Number(item.amount) || 0)), 0)
  const expectedBalance = Math.max(0, Math.round((earnedTokens - paidOutTokens - healthAiUsageTokens) * 100) / 100)
  const currentBalance = Number(doctor.earnings_tokens) || 0
  const reconciledBalance = Math.max(currentBalance, expectedBalance)
  if (reconciledBalance !== currentBalance) {
    await supabase.from('doctors').update({ earnings_tokens: reconciledBalance }).eq('id', resolvedDoctorId)
  }

  return {
    doctor: { ...doctor, earnings_tokens: reconciledBalance },
    consultations: consultations || [],
    revenueSplits: splits,
    doctorNgn,
    earnedTokens,
    paidOutTokens,
    earningsTokens: reconciledBalance,
  }
}

function getFacilityConsultationUnitNgn(doctor = {}) {
  const specialty = String(doctor.specialty || '').toLowerCase()
  if (!specialty || specialty.includes('general')) return 500
  if (['cardiology', 'neurology', 'oncology', 'orthopedics', 'obstetrics', 'gyn', 'urology', 'nephrology'].some((item) => specialty.includes(item))) {
    return 1500
  }
  return 1000
}

function calculateFacilitySpecialtySplit({ channel, doctor, durationMin }) {
  const blocks = Math.max(1, Math.ceil((Number(durationMin) || 15) / 15))
  if (channel === 'facility_phc') {
    const total = 500 * blocks
    return {
      channel,
      track: doctor?.specialty || 'phc_consultation',
      durationMin: Math.max(1, Math.round(Number(durationMin) || 15)),
      blocks,
      total_ngn: total,
      patient_copay_ngn: 0,
      facility_topup_ngn: total,
      doctor_ngn: total,
      facility_ngn: 0,
      platform_ngn: 0,
      data_fee_ngn: 0,
    }
  }
  const unit = getFacilityConsultationUnitNgn(doctor)
  const total = unit * blocks
  const doctorShare = Math.round(total * 0.5)
  const facilityShare = Math.round(total * 0.25)
  const dataFee = Math.round(total * 0.05)
  const platformShare = total - doctorShare - facilityShare - dataFee

  return {
    channel,
    track: doctor?.specialty || 'facility_specialty',
    durationMin: Math.max(1, Math.round(Number(durationMin) || 15)),
    blocks,
    total_ngn: total,
    patient_copay_ngn: 0,
    facility_topup_ngn: 0,
    doctor_ngn: doctorShare,
    facility_ngn: facilityShare,
    platform_ngn: platformShare,
    data_fee_ngn: dataFee,
  }
}

function normalizeSplitForAvailableFacility(split, facilityId) {
  if (facilityId || !split?.facility_ngn) return split
  return {
    ...split,
    platform_ngn: (Number(split.platform_ngn) || 0) + (Number(split.facility_ngn) || 0),
    facility_ngn: 0,
  }
}

async function recordConsultationFinancials({
  consultationId,
  patientId,
  doctorId,
  facilityId,
  split,
  source,
  chargePatient = true,
  debitFacilityTopup = false,
}) {
  const normalizedSplit = normalizeSplitForAvailableFacility(split, facilityId)
  const { data: existingSplit } = await supabase
    .from('revenue_splits_ng')
    .select('*')
    .eq('consultation_id', consultationId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (existingSplit) return { ok: true, split: existingSplit, tokensCharged: 0, existing: true }

  if (debitFacilityTopup && facilityId && normalizedSplit.facility_topup_ngn > 0) {
    const wallet = await getOrCreateFacilityWallet(facilityId)
    if ((Number(wallet?.balance_ngn) || 0) < normalizedSplit.facility_topup_ngn) {
      return {
        ok: false,
        error: 'PHC wallet insufficient balance for topup',
        balance_ngn: Number(wallet?.balance_ngn) || 0,
        required_ngn: normalizedSplit.facility_topup_ngn,
      }
    }
  }

  let tokensCharged = 0
  const patientChargeNgn = Number(normalizedSplit.patient_copay_ngn ?? normalizedSplit.total_ngn ?? 0)
  let requiredPatientTokens = 0
  if (chargePatient && patientId && patientChargeNgn > 0) {
    requiredPatientTokens = await convertNgnToPatientTokens(patientChargeNgn)
    const balance = await getPatientTokenBalance(patientId)
    if (balance < requiredPatientTokens) {
      return {
        ok: false,
        error: `Insufficient tokens. Required ${requiredPatientTokens} tokens for this referral/consultation.`,
        requiredTokens: requiredPatientTokens,
        balanceTokens: balance,
      }
    }
    const charge = await chargePatientTokensForNgn({
      patientId,
      amountNgn: patientChargeNgn,
      description: `${source || 'Consultation'} charge: ${patientChargeNgn} NGN equivalent`,
    })
    if (!charge.ok) {
      return {
        ok: false,
        error: `Insufficient tokens. Required ${charge.tokens} tokens for this referral/consultation.`,
        requiredTokens: charge.tokens,
        balanceTokens: charge.balance,
      }
    }
    tokensCharged = charge.tokens
  }

  if (debitFacilityTopup && facilityId && normalizedSplit.facility_topup_ngn > 0) {
    const debitResult = await debitFacilityWallet(facilityId, normalizedSplit.facility_topup_ngn, {
      reason: 'PHC consult topup funding',
      ref_type: 'consultation',
      ref_id: consultationId,
    })
    if (!debitResult.ok) {
      if (tokensCharged > 0 && patientId) await creditPatientTokens(patientId, tokensCharged, 'Automatic refund: facility top-up could not be completed')
      return {
        ok: false,
        error: 'PHC wallet insufficient balance for topup',
        balance_ngn: debitResult.balance_ngn,
        required_ngn: debitResult.required_ngn,
      }
    }
  }

  if (facilityId && normalizedSplit.facility_ngn > 0) {
    await creditFacilityWallet(facilityId, normalizedSplit.facility_ngn, {
      reason: source === 'specialty_referral' ? 'Facility share from specialty referral consultation' : 'Facility share from consultation',
      ref_type: 'consultation',
      ref_id: consultationId,
    })
  }

  if (doctorId && normalizedSplit.doctor_ngn > 0) {
    await updateDoctorEarnings(doctorId, await convertNgnToDoctorTokens(normalizedSplit.doctor_ngn))
  }

  await updatePlatformBalance(normalizedSplit.platform_ngn || 0, normalizedSplit.data_fee_ngn || 0)

  const revenueSplit = {
    id: generateId('rsng'),
    consultation_id: consultationId,
    channel: normalizedSplit.channel,
    track: normalizedSplit.track,
    total_ngn: normalizedSplit.total_ngn,
    doctor_ngn: normalizedSplit.doctor_ngn,
    platform_ngn: normalizedSplit.platform_ngn,
    facility_ngn: normalizedSplit.facility_ngn || 0,
    data_fee_ngn: normalizedSplit.data_fee_ngn || 0,
    patient_copay_ngn: normalizedSplit.patient_copay_ngn || 0,
    facility_topup_ngn: normalizedSplit.facility_topup_ngn || 0,
    created_at: new Date().toISOString(),
  }
  await insertAdaptive('revenue_splits_ng', revenueSplit)
  const consultationUpdates = {
    total_ngn: normalizedSplit.total_ngn,
    blocks: normalizedSplit.blocks,
    duration_min: normalizedSplit.durationMin,
  }
  if (chargePatient || tokensCharged > 0) consultationUpdates.patient_tokens_charged = tokensCharged
  await updateAdaptive('consultations_ng', consultationUpdates, (query) => query.eq('id', consultationId), { select: null, maybeSingle: false })

  return { ok: true, split: revenueSplit, tokensCharged, existing: false }
}

async function getFacilityById(facilityId) {
  const { data } = await supabase.from('facilities').select('*').eq('id', facilityId).maybeSingle()
  return data
}

async function getOrCreateFacilityWallet(facilityId) {
  let { data: wallet } = await supabase.from('facility_wallets').select('*').eq('facility_id', facilityId).maybeSingle()
  if (!wallet) {
    wallet = { facility_id: facilityId, balance_ngn: 0, updated_at: new Date().toISOString() }
    await supabase.from('facility_wallets').insert(wallet)
  }
  return wallet
}

async function recordFacilityWalletTx({ facilityId, direction, amountNgn, reason, ref_type, ref_id, meta }) {
  const amount = Math.max(0, Math.round(Number(amountNgn) || 0))
  await insertAdaptive('facility_wallet_tx', {
    id: generateId('fwtx'),
    facility_id: facilityId,
    direction,
    amount_ngn: amount,
    reason: reason || null,
    ref_type: ref_type || null,
    ref_id: ref_id || null,
    meta: meta || null,
    created_at: new Date().toISOString()
  })
}

async function creditFacilityWallet(facilityId, amountNgn, details = {}) {
  const wallet = await getOrCreateFacilityWallet(facilityId)
  const amount = Math.max(0, Math.round(Number(amountNgn) || 0))
  const newBalance = wallet.balance_ngn + amount
  await supabase.from('facility_wallets').update({ balance_ngn: newBalance, updated_at: new Date().toISOString() }).eq('facility_id', facilityId)
  await recordFacilityWalletTx({ facilityId, direction: 'credit', amountNgn: amount, ...details })
  return newBalance
}

async function debitFacilityWallet(facilityId, amountNgn, details = {}) {
  const wallet = await getOrCreateFacilityWallet(facilityId)
  const amount = Math.max(0, Math.round(Number(amountNgn) || 0))
  if (wallet.balance_ngn < amount) {
    return { ok: false, balance_ngn: wallet.balance_ngn, required_ngn: amount }
  }
  const newBalance = wallet.balance_ngn - amount
  await supabase.from('facility_wallets').update({ balance_ngn: newBalance, updated_at: new Date().toISOString() }).eq('facility_id', facilityId)
  await recordFacilityWalletTx({ facilityId, direction: 'debit', amountNgn: amount, ...details })
  return { ok: true, balance_ngn: newBalance }
}

async function getPlatformBalances() {
  const { data } = await supabase.from('platform_balances').select('*').eq('id', 1).maybeSingle()
  return {
    platformBalanceNgn: data?.platform_balance_ngn || 0,
    dataFundBalanceNgn: data?.data_fund_balance_ngn || 0,
  }
}

async function updatePlatformBalance(platformDelta, dataDelta) {
  const current = await getPlatformBalances()
  const result = await upsertByConflictAdaptive('platform_balances', {
    id: 1,
    platform_balance_ngn: Math.max(0, current.platformBalanceNgn + (platformDelta || 0)),
    data_fund_balance_ngn: Math.max(0, current.dataFundBalanceNgn + (dataDelta || 0))
  }, 'id')
  if (result.error) throw result.error
}

async function recordAuditLog(req, entry = {}) {
  try {
    await supabase.from('audit_logs').insert({
      id: generateId('audit'),
      user_id: entry.userId || req.headers['x-admin-email'] || entry.senderId || 'system',
      user_type: entry.userType || (req.headers['x-admin-email'] ? 'admin' : 'system'),
      action: entry.action || 'unknown',
      resource_type: entry.resourceType || 'system',
      resource_id: entry.resourceId || null,
      ip_address: req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() || req.ip || null,
      user_agent: req.headers['user-agent'] || null,
      changes: entry.changes || null,
      created_at: new Date().toISOString(),
    })
  } catch (error) {
    console.warn('Audit log write failed:', error.message)
  }
}
const MAX_TOKEN_PURCHASE_USD = 10000

function patientSessionIsValid(req, patientId) {
  return verifyActorSessionProof(getRequestSessionProof(req), 'patient', patientId)
}
function requireCronAuthorization(req, res, next) {
  const expected = String(process.env.CRON_SECRET || '').trim()
  const provided = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
  if (!expected) return res.status(503).json({ error: 'Scheduled reminder processing is not configured' })
  const expectedBuffer = Buffer.from(expected)
  const providedBuffer = Buffer.from(provided)
  if (expectedBuffer.length !== providedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
    return res.status(401).json({ error: 'A valid scheduler credential is required' })
  }
  return next()
}

async function findConsultationRoom(roomId) {
  const consultationResult = await withTimeout(
    supabase.from('consultations_ng').select('id,patient_id,doctor_id,facility_id,status').eq('id', roomId).maybeSingle(),
    4000,
    { data: null, error: new Error('Consultation lookup timed out') }
  )
  if (consultationResult.error) return { room: null, error: consultationResult.error }
  if (consultationResult.data) return { room: consultationResult.data, error: null }

  const appointmentResult = await withTimeout(
    supabase.from('appointments').select('id,patient_id,doctor_id,status').eq('id', roomId).maybeSingle(),
    4000,
    { data: null, error: new Error('Appointment lookup timed out') }
  )
  return { room: appointmentResult.data || null, error: appointmentResult.error || null }
}

function actorBelongsToConsultation(req, room, actorId, actorType) {
  if (!room || !actorId || !verifyActorSessionProof(getRequestSessionProof(req), actorType, actorId)) return false
  if (actorType === 'patient') return String(room.patient_id || '') === String(actorId)
  if (actorType === 'doctor') return String(room.doctor_id || '') === String(actorId)
  if (actorType === 'facility') return String(room.facility_id || '') === String(actorId)
  return false
}
async function buildPatientRecordSnapshot(patientId) {
  const patient = await findPatientByIdentifier(patientId)
  if (!patient) return null
  const resolvedPatientId = patient.id
  const safeRows = async (query, fallback = []) => {
    const result = await withTimeout(query, 1800, { data: fallback, error: new Error('snapshot query timeout') })
    if (result.error) return fallback
    return result.data || fallback
  }
  const [files, appointments, consultations, labOrders, facilityReferrals, specialtyReferrals, vitals, vitalRequests, reviews, prescriptions, clinicalNotes] = await Promise.all([
    safeRows(supabase.from('patient_files').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('appointments').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('consultations_ng').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('lab_orders').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('facility_referrals').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('specialty_referrals').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('vital_parameters').select('*').eq('patient_id', resolvedPatientId).order('measured_at', { ascending: false }).limit(20)),
    safeRows(supabase.from('vital_parameter_requests').select('*').eq('patient_id', resolvedPatientId).order('requested_at', { ascending: false }).limit(20)),
    safeRows(supabase.from('reviews').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('prescriptions').select('*').eq('patient_id', resolvedPatientId).order('issued_at', { ascending: false }).limit(10)),
    safeRows(supabase.from('patient_clinical_notes').select('*').eq('patient_id', resolvedPatientId).order('created_at', { ascending: false }).limit(10)),
  ])
  const labOrderIds = labOrders.map((order) => order.id).filter(Boolean)
  const labPayments = labOrderIds.length
    ? await safeRows(supabase.from('lab_payments').select('*').in('order_id', labOrderIds).limit(20))
    : []
  return {
    patient: sanitizePatientForResponse(patient),
    files,
    appointments,
    consultations_ng: consultations,
    labs: { orders: labOrders, payments: labPayments },
    referrals: { specialty: specialtyReferrals, facility: facilityReferrals },
    vitals,
    vital_requests: vitalRequests,
    reviews,
    prescriptions,
    clinical_notes: clinicalNotes,
  }
}
// ---------- Domain route modules ----------
// Each module receives the shared platform helpers it needs through the dependency object.
registerSystemRoutes(app, {
  actorBelongsToConsultation,
  AGORA_APP_CERTIFICATE,
  AGORA_APP_ID,
  buildVideoIceServers,
  DOCTOR_ONLINE_WINDOW_MS,
  findConsultationRoom,
  generateId,
  getApiOrigin,
  getDoctorProfile,
  getPlatformPauseStatus,
  getServerSettings,
  getSmtpSettings,
  isMissingColumnError,
  isPlatformAdminRequest,
  KORA_CHARGE_CURRENCY,
  KORA_SECRET_KEY,
  KORA_USD_EXCHANGE_RATE,
  MAX_TOKEN_PURCHASE_USD,
  recordAuditLog,
  sanitizeDoctorForResponse,
  sanitizePatientForResponse,
  sendSmtpEmail,
  supabase,
  supabaseServiceKey,
  supabaseUrl,
  TOKEN_SUBSCRIPTION_PLANS,
  updateAdaptive,
  upsertByConflictAdaptive,
  VIDEO_TURN_CREDENTIAL,
  VIDEO_TURN_SHARED_SECRET,
  VIDEO_TURN_URLS,
  VIDEO_TURN_USERNAME,
})
registerAccountRoutes(app, {
  blockIfPlatformPaused,
  buildDoctorConsultationPrice,
  findPatientByIdentifier,
  generateId,
  generateReadablePatientId,
  getApiOrigin,
  getOrCreateFacilityWallet,
  getPatientIdPrefixForFacilityType,
  getPatientTokenBalance,
  getPublicAppUrl,
  hasFacilitySessionProof,
  insertAdaptive,
  insertOneReturningAdaptive,
  normalizeDoctorPayload,
  recordAuditLog,
  sanitizeDoctorForResponse,
  sanitizeDoctorSession,
  sanitizePatientForResponse,
  sanitizePatientSession,
  sendSmtpEmail,
  sendUserNotificationEmail,
  supabase,
  updateAdaptive,
  upsertPatientTokenBalance,
})
registerTokenRoutes(app, {
  buildKoraCustomerEmail,
  buildKoraCustomerName,
  buildKoraTokenCharge,
  deductPatientTokens,
  distributedRateLimit,
  extractKoraCheckoutUrl,
  getKoraErrorMessage,
  getPatientTokenBalance,
  getPublicAppUrl,
  getServerSettings,
  insertPaymentRecord,
  isPlatformAdminRequest,
  KORA_BASE_URL,
  KORA_HTTP_TIMEOUT_MS,
  KORA_SECRET_KEY,
  MAX_TOKEN_PURCHASE_USD,
  patientSessionIsValid,
  recordAuditLog,
  safeNumber,
  supabase,
  TOKEN_SUBSCRIPTION_PLANS,
})
registerDoctorRoutes(app, {
  getServerSettings,
  insertAdaptive,
  KORA_SECRET_KEY,
  reconcileDoctorEarnings,
  sanitizeDoctorForResponse,
  sanitizeDoctorSession,
  supabase,
  updateAdaptive,
  updateDoctorEarnings,
})
registerAdminRoutes(app, {
  buildDoctorConsultationPrice,
  creditFacilityWallet,
  DOCTOR_ONLINE_WINDOW_MS,
  findPatientByIdentifier,
  generateId,
  getOrCreateFacilityWallet,
  getPublicAppUrl,
  insertAdaptive,
  insertOneReturningAdaptive,
  isMissingColumnError,
  isPlatformAdminRequest,
  normalizeDoctorPayload,
  recordAuditLog,
  sanitizeDoctorForResponse,
  sanitizePatientForResponse,
  sendDoctorApprovalEmail,
  sendUserNotificationEmail,
  supabase,
  updateAdaptive,
  updateDoctorEarnings,
})
registerMarketplaceRoutes(app, {
  createConsultationProof,
  creditPatientTokens,
  deductPatientTokens,
  findPatientByIdentifier,
  generateId,
  getDoctorProfile,
  getPatientTokenBalance,
  getPublicAppUrl,
  insertAdaptive,
  isMissingColumnError,
  isMissingConflictConstraintError,
  isPlatformAdminRequest,
  patientSessionIsValid,
  requireCronAuthorization,
  sanitizeDoctorForResponse,
  sendUserNotificationEmail,
  specialtyMatches,
  supabase,
  updateAdaptive,
  verifyConsultationProof,
})
registerChatRoutes(app, {
  actorBelongsToConsultation,
  findConsultationRoom,
  generateId,
  insertAdaptive,
  recordAuditLog,
  supabase,
})
registerClinicalRecordRoutes(app, {
  authorizePatientRecordActor,
  findConsultationRoom,
  findPatientByIdentifier,
  generateId,
  getPublicAppUrl,
  insertAdaptive,
  sanitizePatientForResponse,
  sendUserNotificationEmail,
  supabase,
})
registerVideoSignalRoutes(app, { supabase, generateId, findConsultationRoom, actorBelongsToConsultation, withTimeout })
registerReferralRoutes(app, {
  buildPatientRecordSnapshot,
  calculateFacilitySpecialtySplit,
  chargePatientTokensForNgn,
  creditFacilityWallet,
  findPatientByIdentifier,
  generateId,
  getDoctorProfile,
  getFacilityById,
  getOrCreateFacilityWallet,
  getPlatformBalances,
  getPublicAppUrl,
  hasFacilitySessionProof,
  insertAdaptive,
  isDoctorRecentlyOnline,
  isMissingColumnError,
  isPatientRecentlyOnline,
  recordConsultationFinancials,
  sanitizeDoctorForResponse,
  sanitizePatientForResponse,
  sendUserNotificationEmail,
  specialtyMatches,
  supabase,
  updateAdaptive,
  updatePlatformBalance,
  withTimeout,
})
registerFacilityRoutes(app, {
  createConsultationProof,
  findPatientByIdentifier,
  generateId,
  getFacilityById,
  hasFacilitySessionProof,
  isPatientRecentlyOnline,
  isPlatformAdminRequest,
  PATIENT_ONLINE_WINDOW_MS,
  recordAuditLog,
  sanitizePatientForResponse,
  supabase,
  updateAdaptive,
})
registerConsultationRoutes(app, {
  calculateDirectConsultationProration,
  calculateFacilitySpecialtySplit,
  convertNgnToDoctorTokens,
  createConsultationProof,
  creditFacilityWallet,
  creditPatientTokens,
  debitFacilityWallet,
  deductPatientTokens,
  findPatientByIdentifier,
  generateId,
  getDoctorProfile,
  getFacilityById,
  getPatientTokenBalance,
  getPlatformBalances,
  getPublicAppUrl,
  hasFacilitySessionProof,
  insertAdaptive,
  prorateDirectHomeSplit,
  recordConsultationFinancials,
  sendUserNotificationEmail,
  supabase,
  updateAdaptive,
  updateDoctorEarnings,
  updatePlatformBalance,
  verifyConsultationProof,
  withTimeout,
})
registerLabRoutes(app, {
  creditFacilityWallet,
  findConsultationRoom,
  findPatientByIdentifier,
  generateId,
  getFacilityById,
  getPublicAppUrl,
  insertAdaptive,
  sendUserNotificationEmail,
  supabase,
  updatePlatformBalance,
})
registerPaymentRoutes(app, {
  annotatePaymentFromKora,
  buildKoraCustomerEmail,
  buildKoraCustomerName,
  creditSubscriptionPayment,
  creditTokenPurchasePayment,
  distributedRateLimit,
  extractKoraCheckoutUrl,
  findPaymentByReference,
  getApiOrigin,
  getKoraErrorMessage,
  getKoraReferenceCandidates,
  getPaymentPurpose,
  insertPaymentRecord,
  isKoraChargeSuccessful,
  KORA_BASE_URL,
  KORA_CHARGE_CURRENCY,
  KORA_HTTP_TIMEOUT_MS,
  KORA_SECRET_KEY,
  queryKoraCharge,
  safeNumber,
  supabase,
  validateKoraChargeAgainstPayment,
})

registerConsultationVitalsRoutes(app, {
  supabase,
  generateId,
  insertAdaptive,
  findPatientByIdentifier,
  getDoctorProfile,
  sendUserNotificationEmail,
  getPublicAppUrl,
})
registerFacilityPhcRoutes(app, { supabase, generateId })
// ---------- EXPORT ----------
const port = process.env.PORT || 4000
export default app

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`Server listening on http://localhost:${port}`)
  })
}
