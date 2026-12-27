import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Bot, CalendarDays, FileText, Languages, MessageCircle, Mic, MicOff, Minus, Send, ShieldCheck, Sparkles, Video, X } from 'lucide-react'
import SupportIntakeForm from '../support/SupportIntakeForm'

const portalProfiles = {
  landing: {
    title: 'GlobalDoc AI Guide',
    badge: 'Platform guide',
    greeting: 'Hello 👋 I am your GlobalDoc AI guide. Submit a quick request first, then I can help with directions, booking flow, uploads, video, and support.',
    quickActions: ['How does it work?', 'Find a provider', 'Patient portal', 'Provider portal'],
  },
  patient: {
    title: 'GlobalDoc Health AI',
    badge: 'Health guidance',
    greeting: 'Hello 👋 I am GlobalDoc Health AI. Tell me what symptom or medicine you want to understand. I can explain general health information, help you judge how urgently to seek care, and suggest the type of clinician who may help. I cannot diagnose or prescribe. For a possible emergency, seek emergency care now.',
    quickActions: ['Describe my symptoms', 'Explain a medicine', 'Do I need a doctor?', 'Which specialist may help?'],
  },
  doctor: {
    title: 'Provider AI Guide',
    badge: 'Workspace guide',
    greeting: 'Hello 👋 Submit a support request first, then I can help you move around the provider workspace and organize your daily flow.',
    quickActions: ['Provider dashboard', 'Follow-up flow', 'Messages', 'Support issue'],
  },
  facility: {
    title: 'Facility AI Guide',
    badge: 'Facility support',
    greeting: 'Hello 👋 Submit a support request first, then I can help with facility navigation, team coordination, and support links.',
    quickActions: ['Facility portal', 'Team flow', 'Provider matching', 'Contact support'],
  },
  'platform-admin': {
    title: 'Admin AI Guide',
    badge: 'Operations',
    greeting: 'Hello admin 👋 I can help explain operations, user flows, checks, and support workflows.',
    quickActions: ['Admin portal', 'Support issue', 'User checks', 'Booking problem'],
  },
}

const routeActions = [
  { label: 'Patient Portal', href: '/patient', keywords: ['patient', 'patient portal', 'book', 'appointment', 'visit', 'files', 'video'] },
  { label: 'Provider Portal', href: '/doctor', keywords: ['doctor', 'provider', 'provider portal', 'doctor portal'] },
  { label: 'Facility Portal', href: '/facility', keywords: ['facility', 'hospital', 'clinic'] },
  { label: 'Platform Admin', href: '/platform-admin', keywords: ['admin', 'platform admin'] },
  { label: 'Support Dashboard', href: '/platform-admin/support', keywords: ['support dashboard', 'tickets', 'cases'] },
  { label: 'Track Request', href: '/request-tracker', keywords: ['track', 'tracking', 'request id', 'case id', 'status'] },
  { label: 'Search Providers', href: '/#search', keywords: ['find', 'search', 'provider', 'specialist'] },
  { label: 'Directory', href: '/#directory', keywords: ['directory', 'available', 'list', 'browse'] },
  { label: 'How It Works', href: '/#how-it-works', keywords: ['how', 'work', 'explain', 'walkthrough', 'guide'] },
  { label: 'Contact Support', href: '/contact', keywords: ['contact', 'support', 'help', 'email', 'complaint'] },
]

const languageLabels = {
  en: 'English',
  ha: 'Hausa',
  yo: 'Yoruba',
  ig: 'Igbo',
  ar: 'Arabic',
  fr: 'French',
}

function getPortalProfile(portal) {
  return portalProfiles[portal] || portalProfiles.landing
}

function findRoutes(text) {
  const lower = String(text || '').toLowerCase()
  return routeActions.filter((route) => route.keywords.some((keyword) => lower.includes(keyword))).slice(0, 3)
}

function humanReply(text) {
  const lower = String(text || '').trim().toLowerCase()
  if (!lower) return null
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|salam|assalamu alaikum)\b/.test(lower)) return 'Hello 👋 I am doing great and ready to help. Tell me what you want to do, and I will guide you there.'
  if (lower.includes('how are you') || lower.includes('how far') || lower.includes('are you okay')) return 'I am doing well, thank you 😊 What would you like to do today?'
  if (lower.includes('thank')) return 'You are welcome. I am here whenever you need help.'
  if (lower.includes('who are you') || lower.includes('your name')) return 'I am the GlobalDoc AI Guide — your assistant for navigation, communication, and platform direction.'
  if (lower.includes('what can you do') || lower.includes('help me')) return 'I can answer simple questions, show useful links, and direct users to patient, provider, facility, admin, directory, walkthrough, tracker, or support pages.'
  return null
}

function isSimpleHealthGreeting(value) {
  return /^(hi|hello|hey|good morning|good afternoon|good evening|salam|assalamu alaikum)(?:\\s+there)?[!.? ]*$/i.test(String(value || '').trim())
}

function buildResponse(input, portal, supportCase) {
  const text = String(input || '').trim().toLowerCase()
  const routes = findRoutes(text)
  const caseNote = supportCase?.caseId ? ` Your Request ID is ${supportCase.caseId}. Keep it safe and use it whenever you contact support.` : ''
  const friendly = humanReply(text)
  if (friendly) return { text: `${friendly}${caseNote}`, routes: routes.length ? routes : [{ label: 'Patient Portal', href: '/patient' }, { label: 'Track Request', href: '/request-tracker' }] }
  if (!text) return { text: 'Please type what you need help with.', routes: [] }
  if (text.includes('track') || text.includes('status') || text.includes('request id') || text.includes('case id')) return { text: `Use the tracker page and enter your Request ID.${caseNote}`, routes: [{ label: 'Track Request', href: '/request-tracker' }] }
  if (text.includes('how') && (text.includes('work') || text.includes('platform'))) return { text: `GlobalDoc Connect brings patients, providers, facilities, and admins into one connected platform. Open the walkthrough for the full summary.${caseNote}`, routes: [{ label: 'How It Works', href: '/#how-it-works' }] }
  if (text.includes('book') || text.includes('appointment') || text.includes('visit')) return { text: `To book, go to the patient portal or use the search area to choose a provider.${caseNote}`, routes: [{ label: 'Search Providers', href: '/#search' }, { label: 'Patient Portal', href: '/patient' }] }
  if (text.includes('video') || text.includes('call')) return { text: `For video, open the patient portal and go to the video area after your booking is ready.${caseNote}`, routes: [{ label: 'Patient Portal', href: '/patient' }] }
  if (text.includes('upload') || text.includes('file') || text.includes('record') || text.includes('document')) return { text: `Your uploaded files are attached to your support request. To upload more platform files, open the patient portal and use the files section.${caseNote}`, routes: [{ label: 'Patient Portal', href: '/patient' }] }
  if (text.includes('language') || text.includes('translate')) return { text: 'Use the language selector inside this assistant to choose your preferred language. Full automatic translation depends on the app translation setup.', routes: [] }
  if (text.includes('agent') || text.includes('human')) return { text: `Your request is available to the support team inside the Patient Support dashboard.${caseNote}`, routes: [{ label: 'Track Request', href: '/request-tracker' }, { label: 'Contact Support', href: '/contact' }] }
  if (routes.length > 0) return { text: 'I found the direction you may need. Use one of these buttons.', routes }
  if (portal === 'doctor') return { text: `I can guide you around the provider workspace.${caseNote}`, routes: [{ label: 'Provider Dashboard', href: '/doctor/dashboard' }] }
  if (portal === 'facility') return { text: `I can guide you around the facility portal.${caseNote}`, routes: [{ label: 'Facility Portal', href: '/facility' }] }
  if (portal === 'platform-admin') return { text: 'I can guide you around admin operations.', routes: [{ label: 'Platform Admin', href: '/platform-admin' }, { label: 'Support Dashboard', href: '/platform-admin/support' }] }
  return { text: `Tell me where you want to go, or choose a direction below.${caseNote}`, routes: [{ label: 'Patient Portal', href: '/patient' }, { label: 'Track Request', href: '/request-tracker' }, { label: 'Contact Support', href: '/contact' }] }
}

function speak(text, language = 'en') {
  if (typeof window === 'undefined' || !window.speechSynthesis) return
  window.speechSynthesis.cancel()
  const locales = { en: 'en-NG', ha: 'ha-NG', yo: 'yo-NG', ig: 'ig-NG', ar: 'ar-SA', fr: 'fr-FR' }
  const locale = locales[language] || 'en-US'
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = locale
  utterance.rate = 0.95
  utterance.pitch = 1
  const availableVoice = window.speechSynthesis.getVoices().find((voice) => voice.lang?.toLowerCase().startsWith(locale.slice(0, 2).toLowerCase()))
  if (availableVoice) utterance.voice = availableVoice
  window.speechSynthesis.speak(utterance)
}

function initialAssistantMode(portal) {
  if (typeof window !== 'undefined') {
    const requested = new URLSearchParams(window.location.search).get('assistant')
    if (requested === 'clinical' && ['patient', 'doctor'].includes(portal)) return 'clinical'
  }
  return portal === 'patient' ? 'health' : 'support'
}

function getDismissedKey(portal) {
  return `gd_ai_assistant_dismissed_${portal || 'landing'}`
}

function navigateTo(href) {
  if (typeof window === 'undefined' || !href) return
  window.location.href = href
}

function readClinicalActor(portal) {
  if (typeof window === 'undefined' || !['patient', 'doctor'].includes(portal)) return null
  try {
    const storageKey = portal === 'patient' ? 'gd_patient_session' : 'gd_doctor_session'
    const session = JSON.parse(window.localStorage.getItem(storageKey) || 'null')
    if (!session?.id || !session?.session_proof) return null
    return {
      actorType: portal,
      actorId: String(session.id),
      sessionProof: String(session.session_proof),
    }
  } catch {
    return null
  }
}

function HumanoidAssistant({ portal = 'landing', docked = true }) {
  const profile = getPortalProfile(portal)
  const dismissedKey = getDismissedKey(portal)
  const [panelState, setPanelState] = useState(() => {
    if (!docked) return 'expanded'
    try {
      return window.sessionStorage.getItem(dismissedKey) === '1' ? 'closed' : 'minimized'
    } catch {
      return 'minimized'
    }
  })
  const [supportCase, setSupportCase] = useState(null)
  const [assistantMode, setAssistantMode] = useState(() => initialAssistantMode(portal))
  const [assistantIdentityKey, setAssistantIdentityKey] = useState(() => {
    const actor = readClinicalActor(portal)
    return portal + ':' + (actor?.actorId || 'signed-out')
  })
  const currentAssistantIdentityKey = (() => {
    const actor = readClinicalActor(portal)
    return portal + ':' + (actor?.actorId || 'signed-out')
  })()
  const assistantIdentityReady = assistantIdentityKey === currentAssistantIdentityKey
  const [input, setInput] = useState('')
  const [recordPatientId, setRecordPatientId] = useState('')
  const [recordSavingId, setRecordSavingId] = useState('')
  const [mode, setMode] = useState('idle')
  const [voiceEnabled, setVoiceEnabled] = useState(false)
  const [assistantLanguage, setAssistantLanguage] = useState('en')
  const [caseCopied, setCaseCopied] = useState(false)
  const [clinicalAccess, setClinicalAccess] = useState({ loading: false, eligible: false, balance: 0, error: '' })
  const [messages, setMessages] = useState([{
    role: 'assistant',
    text: portal === 'patient' ? 'I am GlobalDoc Health AI. You can ask me about symptoms, general health concerns, medicines, side effects, and which type of clinician may be appropriate. I will ask focused questions when needed and explain when to seek urgent care.' : profile.greeting,
    routes: [],
  }])
  const recognitionRef = useRef(null)
  const visibleMessages = useMemo(
    () => assistantIdentityReady ? messages.slice(-8) : [],
    [messages, assistantIdentityReady]
  )
  const healthChat = portal === 'patient' && assistantMode === 'health'
  const clinicalChat = ['patient', 'doctor'].includes(portal) && assistantMode === 'clinical'
  const clinicalCost = 0.10
  const clinicalCanSubmit = clinicalAccess.eligible && clinicalAccess.balance >= clinicalCost
  const chatUnlocked = assistantIdentityReady && (healthChat || (clinicalChat && clinicalAccess.eligible) || Boolean(supportCase?.caseId) || portal === 'platform-admin')
  const canSend = assistantIdentityReady && (healthChat || (clinicalChat && clinicalCanSubmit) || Boolean(supportCase?.caseId) || portal === 'platform-admin')

  useEffect(() => {
    if (assistantIdentityReady) return
    setAssistantIdentityKey(currentAssistantIdentityKey)
    setSupportCase(null)
    setInput('')
    setRecordPatientId('')
    setRecordSavingId('')
    setAssistantMode(initialAssistantMode(portal))
    setClinicalAccess({ loading: false, eligible: false, balance: 0, error: '' })
    setMessages([{ role: 'assistant', text: profile.greeting, routes: [] }])
  }, [assistantIdentityReady, currentAssistantIdentityKey, assistantMode, portal, profile.greeting])

  useEffect(() => {
    if (!clinicalChat) return undefined
    let active = true
    const actor = readClinicalActor(portal)
    if (!actor) {
      setClinicalAccess({
        loading: false,
        eligible: false,
        balance: 0,
        error: 'Sign in to your registered account to unlock Advanced Clinical AI. Each completed query costs 0.10 token.',
      })
      return undefined
    }

    setClinicalAccess((current) => ({ ...current, loading: true, error: '' }))
    fetch('/api/support/tickets?module=clinical-assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...actor, action: 'balance' }),
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'Clinical AI access could not be verified.')
        if (!active) return
        setClinicalAccess({
          loading: false,
          eligible: Boolean(data.eligible),
          balance: Number(data.balance || 0),
          error: '',
        })
      })
      .catch((error) => {
        if (!active) return
        setClinicalAccess({ loading: false, eligible: false, balance: 0, error: error.message || 'Clinical AI access could not be verified.' })
      })

    return () => { active = false }
  }, [clinicalChat, portal, currentAssistantIdentityKey])

  const copyRequestId = async () => {
    if (!supportCase?.caseId) return
    try {
      await navigator.clipboard.writeText(supportCase.caseId)
      setCaseCopied(true)
      window.setTimeout(() => setCaseCopied(false), 1800)
    } catch {
      setCaseCopied(false)
    }
  }

  const switchAssistantMode = (nextMode) => {
    if (nextMode === assistantMode) return
    setAssistantMode(nextMode)
    setInput('')
    setMessages([{
      role: 'assistant',
      text: nextMode === 'health'
        ? 'I am GlobalDoc Health AI. Describe the symptom or medicine question you have. I will provide general information, explain warning signs, and help you identify the appropriate level of care.'
        : nextMode === 'clinical'
          ? portal === 'doctor'
            ? 'Advanced Clinical Decision Support is available to active doctors whose professional licence has been verified. Each completed query costs 0.10 token from your accumulated doctor balance. Any medicine content is an unsigned draft for your review.'
            : 'Advanced Clinical AI is available to registered patients with a token balance. Each completed query costs 0.10 token. It can help organise symptoms and care options, but it does not issue a diagnosis or prescription.'
          : supportCase?.caseId
            ? 'Platform support chat is active. Tell me what is not working and I will guide you.'
            : 'For account, booking, payment, document, or platform support, submit the support request form below first. You can still use Health & medicines without opening a support case.',
      routes: [],
    }])
  }

  const handleCaseSubmitted = (submittedCase) => {
    setSupportCase(submittedCase)
    setMessages((prev) => [
      ...prev,
      {
        role: 'assistant',
        text: `Thank you ${submittedCase.fullName || ''}. Your request has been submitted. IMPORTANT: copy and keep your Request ID: ${submittedCase.caseId}. Use it to track your request or when talking with support.`,
        routes: [{ label: 'Track Request', href: '/request-tracker' }, { label: 'Patient Portal', href: '/patient' }, { label: 'Contact Support', href: '/contact' }],
      },
    ])
  }

  const sendMessage = async (value = input) => {
    const cleanValue = String(value || '').trim()
    if (!cleanValue || mode === 'thinking') return
    if (!canSend) {
      const lockMessage = clinicalChat
        ? clinicalAccess.error || (clinicalAccess.eligible
          ? 'Your balance is below 0.10 token. Add tokens before submitting another clinical AI query.'
          : 'Sign in to a registered account. Doctor access also requires a verified professional licence.')
        : 'Please submit the support request form first. You only need a valid email, your name, request details, and optional documents.'
      setMessages((prev) => [...prev, { role: 'assistant', text: lockMessage, routes: clinicalChat ? [] : [{ label: 'Track Request', href: '/request-tracker' }] }])
      return
    }

    // A greeting is not a clinical request and should not require login, consent or an API call.
    if (healthChat && isSimpleHealthGreeting(cleanValue)) {
      const greeting = 'Hello 👋 I am GlobalDoc Health AI. I can explain general health topics, medicines, warning signs and care options. To discuss your own symptoms or health records, sign in to your patient account and enable Medical Data Processing and AI Assistance in Health Passport. I cannot diagnose or prescribe.'
      setInput('')
      setMessages((previous) => [
        ...previous,
        { role: 'user', text: cleanValue },
        { role: 'assistant', text: greeting, routes: [{ label: 'Open Patient Portal', href: '/patient' }] },
      ])
      if (voiceEnabled) speak(greeting, assistantLanguage)
      return
    }

    setMode('thinking')
    setMessages((prev) => [...prev, { role: 'user', text: cleanValue }])
    setInput('')
    let answer = (healthChat || clinicalChat) ? { text: '', routes: [] } : buildResponse(cleanValue, portal, supportCase)
    let recordPayload = null
    const sessionActor = readClinicalActor(portal)
    const clinicalActor = clinicalChat ? sessionActor : null
    const requestActor = (clinicalChat || healthChat) ? sessionActor : null
    try {
      if (clinicalChat && !clinicalActor) throw new Error('Sign in with your registered patient or doctor account to use Advanced Clinical AI.')
      if (healthChat && portal === 'patient' && !requestActor) throw new Error('Sign in to your patient account before using Health AI.')
      const moduleName = clinicalChat ? 'clinical-assistant' : healthChat ? 'health-assistant' : 'assistant'
      const response = await fetch('/api/support/tickets?module=' + moduleName, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: cleanValue,
          portal,
          language: languageLabels[assistantLanguage] || 'English',
          caseId: supportCase?.caseId || '',
          history: (assistantIdentityReady ? messages : []).slice(-6).map((item) => ({ role: item.role, text: item.text })),
          ...(requestActor || {}),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (response.ok && data.answer) {
        const specialistMentioned = /\b(specialist|general practitioner|cardiolog|dermatolog|psychiatr|pediatric|oncolog|orthop|neurolog|urolog|gynaecolog|obstetric|ophthalmolog|doctor|clinician)\b/i.test(data.answer)
        const routes = (healthChat || clinicalChat)
          ? (portal === 'patient' && specialistMentioned ? [{ label: 'Find a specialist', href: '/#search' }] : [])
          : findRoutes(cleanValue + ' ' + data.answer)
        const usageNote = clinicalChat
          ? '\n\nUsage: 0.10 token deducted. Remaining balance: ' + Number(data.balance || 0).toFixed(2) + ' tokens.'
          : ''
        answer = { text: data.answer + usageNote, routes }
        if ((healthChat || clinicalChat) && sessionActor) {
          recordPayload = {
            workflowType: portal === 'doctor' ? 'clinical_advisory' : 'health_intake',
            sourceText: cleanValue,
            summaryText: data.answer,
            languageName: languageLabels[assistantLanguage] || 'English',
          }
        }
        if (clinicalChat) {
          setClinicalAccess({ loading: false, eligible: true, balance: Number(data.balance || 0), error: '' })
        }
      } else {
        if (clinicalChat && Number.isFinite(Number(data.balance))) {
          setClinicalAccess((current) => ({ ...current, balance: Number(data.balance) }))
        }
        answer = clinicalChat
          ? { text: data.error || 'Advanced Clinical AI could not complete this request. No tokens were deducted.', routes: [] }
          : healthChat
            ? { text: data.error || 'The health guidance service is temporarily unavailable. I cannot safely assess symptoms or medicine questions right now. For urgent or worsening symptoms, contact local emergency services or attend the nearest emergency department. For non-urgent questions, speak with a licensed clinician or pharmacist.', routes: [] }
            : { ...answer, text: `${answer.text} (Basic navigation mode is active because the AI service is not available.)` }
      }
    } catch (error) {
      if (healthChat) {
        const message = String(error?.message || '')
        const missingPatientSession = /sign in to your patient account/i.test(message)
        answer = {
          text: missingPatientSession
            ? 'Sign in to your patient account before asking Health AI about personal symptoms or medicines. After signing in, open Health Passport and enable Medical Data Processing and AI Assistance.'
            : 'I could not connect to the Health AI service. Check your internet connection and try again. If the problem continues, contact GlobalDoc support so the server logs can be checked.',
          routes: missingPatientSession ? [{ label: 'Open Patient Portal', href: '/patient' }] : [{ label: 'Contact Support', href: '/contact' }],
        }
      } else {
        answer = clinicalChat
          ? { text: error.message || 'Advanced Clinical AI is unavailable. No tokens were deducted.', routes: [] }
          : { ...answer, text: `${answer.text} (Basic navigation mode is active because the AI service is not available.)` }
      }
    }
    const recordSaveId = recordPayload ? `${Date.now()}-${messages.length}` : null
    setMessages((prev) => [...prev, { role: 'assistant', text: answer.text, routes: answer.routes || [], savePayload: recordPayload, recordSaveId, saved: false }])
    setMode('idle')
    if (voiceEnabled) speak(answer.text, assistantLanguage)
  }

  const saveAssistantRecord = async (payload, recordSaveId) => {
    if (!payload || !recordSaveId || recordSavingId) return
    const actor = readClinicalActor(portal)
    if (!actor) {
      setMessages((previous) => previous.map((item) => item.recordSaveId === recordSaveId ? { ...item, saveError: 'Your signed-in session could not be verified. Sign in again.' } : item))
      return
    }
    const patientId = portal === 'patient' ? actor.actorId : recordPatientId.trim()
    if (!patientId) {
      setMessages((previous) => previous.map((item) => item.recordSaveId === recordSaveId ? { ...item, saveError: 'Enter the linked patient ID above before saving this clinical advisory.' } : item))
      return
    }

    setRecordSavingId(recordSaveId)
    try {
      const response = await fetch('/api/health/ai-records', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-actor-type': actor.actorType,
          'x-actor-id': actor.actorId,
          'x-session-proof': actor.sessionProof,
        },
        body: JSON.stringify({
          workflowType: payload.workflowType,
          patientId,
          sourceText: payload.sourceText,
          summaryText: payload.summaryText,
          languageName: payload.languageName,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'The AI response could not be saved to the Health Passport.')
      setMessages((previous) => previous.map((item) => item.recordSaveId === recordSaveId
        ? { ...item, saved: true, saveError: '', saveConfirmation: data.message || 'Saved to the Health Passport.' }
        : item))
    } catch (error) {
      setMessages((previous) => previous.map((item) => item.recordSaveId === recordSaveId
        ? { ...item, saveError: error.message || 'The AI response could not be saved.' }
        : item))
    } finally {
      setRecordSavingId('')
    }
  }

  const startVoiceInput = () => {
    if (!canSend) {
      const lockMessage = clinicalChat
        ? clinicalAccess.error || (clinicalAccess.eligible ? 'Your balance is below 0.10 token. Add tokens before using voice queries.' : 'Sign in to your registered account to unlock Advanced Clinical AI.')
        : 'Submit the request form first, then voice chat will be available.'
      setMessages((prev) => [...prev, { role: 'assistant', text: lockMessage, routes: [] }])
      return
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRecognition) {
      setMessages((prev) => [...prev, { role: 'assistant', text: 'Voice input is not supported in this browser. You can still type your request here.', routes: [] }])
      return
    }
    const recognition = new SpeechRecognition()
    const locales = { en: 'en-NG', ha: 'ha-NG', yo: 'yo-NG', ig: 'ig-NG', ar: 'ar-SA', fr: 'fr-FR' }
    recognition.lang = locales[assistantLanguage] || 'en-US'
    recognition.interimResults = false
    recognition.maxAlternatives = 1
    recognition.onstart = () => setMode('listening')
    recognition.onerror = (event) => {
      setMode('idle')
      const message = event.error === 'not-allowed'
        ? 'Microphone permission was denied. Allow microphone access in your browser settings.'
        : `Voice input stopped: ${event.error || 'browser error'}.`
      setMessages((prev) => [...prev, { role: 'assistant', text: message, routes: [] }])
    }
    recognition.onend = () => {
      setMode((current) => current === 'listening' ? 'idle' : current)
      recognitionRef.current = null
    }
    recognition.onresult = (event) => { void sendMessage(event.results?.[0]?.[0]?.transcript || '') }
    recognitionRef.current = recognition
    try {
      recognition.start()
    } catch (error) {
      setMode('idle')
      setMessages((prev) => [...prev, { role: 'assistant', text: error.message || 'Voice input could not start.', routes: [] }])
    }
  }

  const minimizeAssistant = () => {
    recognitionRef.current?.stop?.()
    setMode('idle')
    setPanelState('minimized')
  }

  const cancelAssistant = () => {
    recognitionRef.current?.stop?.()
    setMode('idle')
    try {
      window.sessionStorage.setItem(dismissedKey, '1')
    } catch {
      // ignore
    }
    setPanelState('closed')
  }

  const cards = clinicalChat
    ? [
      { icon: ShieldCheck, label: 'Clinical decision support', body: portal === 'doctor' ? 'Review differential diagnoses, red flags, and investigations.' : 'Organise symptoms and understand urgency and next steps.' },
      { icon: FileText, label: 'Medication safety', body: portal === 'doctor' ? 'Prepare unsigned drafts; verify every medicine independently.' : 'Review medicine questions without receiving a prescription.' },
      { icon: CalendarDays, label: 'Care navigation', body: 'Identify the appropriate clinician or specialist.' },
      { icon: MessageCircle, label: 'Usage metering', body: '0.10 token is charged for each completed query.' },
    ]
    : healthChat
      ? [
        { icon: MessageCircle, label: 'Symptom guidance', body: 'Understand common causes and when symptoms need care.' },
        { icon: ShieldCheck, label: 'Safety first', body: 'Recognise warning signs and when to seek urgent help.' },
        { icon: FileText, label: 'Medicine information', body: 'Learn general uses, side effects, and medicine precautions.' },
        { icon: CalendarDays, label: 'Specialist direction', body: 'Find the type of clinician who may be appropriate.' },
      ]
      : [
        { icon: MessageCircle, label: 'Request first', body: 'Collects email, request details, and documents before chat.' },
        { icon: CalendarDays, label: 'Route guide', body: 'Takes users to the right page.' },
        { icon: Video, label: 'Video help', body: 'Guides users to video areas.' },
        { icon: ShieldCheck, label: 'Track request', body: 'You can track an existing request anytime.' },
      ]
  const quickActions = clinicalChat
    ? portal === 'doctor'
      ? ['Review this clinical case', 'List differential diagnoses', 'What investigations should I consider?', 'Prepare an unsigned prescription draft']
      : ['Assess my symptoms', 'Explain this test result', 'How urgent is this?', 'Which specialist may help?']
    : healthChat
      ? ['I have a symptom', 'What does this medicine do?', 'Could this be urgent?', 'Which specialist should I see?']
      : portal === 'patient'
        ? ['Book a visit', 'Upload files', 'Start video', 'Contact support']
        : profile.quickActions

  if (panelState === 'closed') return null

  return (
    <div className={docked ? 'fixed bottom-5 right-5 z-40 w-[calc(100vw-2.5rem)] max-w-lg' : 'w-full'}>
      {panelState === 'minimized' && docked && (
        <div className="ml-auto flex w-fit items-center gap-2 rounded-full bg-white p-1 shadow-2xl shadow-slate-900/25 ring-1 ring-slate-200">
          <button type="button" onClick={() => setPanelState('expanded')} className="flex items-center gap-3 rounded-full bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:-translate-y-0.5 hover:bg-brand-700" aria-label="Open GlobalDoc AI guide">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15"><Bot className="h-4 w-4" /></span>
            Need help?
            <Sparkles className="h-4 w-4" />
          </button>
          <button type="button" onClick={cancelAssistant} className="flex h-10 w-10 items-center justify-center rounded-full text-slate-500 hover:bg-red-50 hover:text-red-600" aria-label="Cancel AI assistant" title="Cancel assistant"><X className="h-5 w-5" /></button>
        </div>
      )}

      {panelState === 'expanded' && (
        <section className="overflow-hidden rounded-[2rem] border border-white/70 bg-white shadow-2xl shadow-slate-900/20 transition-all duration-200 ease-out">
          <div className="bg-gradient-to-br from-slate-950 via-brand-800 to-brand-600 p-5 text-white">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-brand-50"><Sparkles className="h-3.5 w-3.5" /> {clinicalChat ? 'Advanced clinical support' : healthChat ? 'Health guidance' : portal === 'patient' ? 'Platform help' : profile.badge}</p>
                <h2 className="mt-3 text-xl font-bold">{clinicalChat ? 'Advanced Clinical AI' : healthChat ? profile.title : portal === 'patient' ? 'Patient Platform Support' : profile.title}</h2>
                <p className="mt-2 text-sm leading-6 text-brand-50/90">{clinicalChat ? 'Registered-account access · 0.10 token per completed query.' : healthChat ? 'Ask about symptoms, general health concerns, medicines, and care options. Personal health questions require patient sign-in and active AI consent.' : chatUnlocked ? 'Chat is active. Your Request ID stays visible below.' : 'Submit a new request, or track an existing request anytime.'}</p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={minimizeAssistant} className="flex h-9 items-center gap-1 rounded-full bg-white/10 px-3 text-sm font-semibold text-white hover:bg-white/20" aria-label="Minimize AI assistant" title="Minimize"><Minus className="h-4 w-4" /> Minimize</button>
                <button type="button" onClick={cancelAssistant} className="flex h-9 items-center gap-1 rounded-full bg-white px-3 text-sm font-semibold text-red-600 hover:bg-red-50" aria-label="Cancel AI assistant" title="Cancel assistant"><X className="h-4 w-4" /> Cancel</button>
              </div>
            </div>
            <div className="relative mx-auto mt-3 flex h-24 w-24 items-center justify-center">
              <div className={`absolute inset-0 rounded-full bg-brand-300/30 ${mode !== 'idle' ? 'animate-ping' : ''}`} />
              <div className="absolute inset-2 rounded-full bg-gradient-to-br from-brand-100 via-white to-slate-100 shadow-inner" />
              <div className="relative flex h-16 w-16 items-center justify-center rounded-[1.5rem] border border-white bg-gradient-to-br from-brand-700 to-slate-900 text-white shadow-xl shadow-brand-700/30"><Bot className="h-8 w-8" /></div>
              <div className={`absolute bottom-2 right-2 h-5 w-5 rounded-full border-2 border-white ${mode === 'listening' ? 'bg-emerald-500' : mode === 'thinking' ? 'bg-amber-400' : chatUnlocked ? 'bg-emerald-500' : 'bg-brand-500'}`} />
            </div>
          </div>

          <div className="max-h-[68vh] overflow-y-auto p-5">
            {['patient', 'doctor'].includes(portal) && (
              <div className={`grid gap-2 ${portal === 'patient' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                {portal === 'patient' && (
                  <button type="button" onClick={() => switchAssistantMode('health')} className={`rounded-xl px-2 py-3 text-xs font-bold transition ${healthChat ? 'bg-brand-700 text-white shadow-md' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>Health & medicines</button>
                )}
                <button type="button" onClick={() => switchAssistantMode('clinical')} className={`rounded-xl px-2 py-3 text-xs font-bold transition ${clinicalChat ? 'bg-brand-700 text-white shadow-md' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>Advanced Clinical AI · 0.10</button>
                <button type="button" onClick={() => switchAssistantMode('support')} className={`rounded-xl px-2 py-3 text-xs font-bold transition ${assistantMode === 'support' ? 'bg-brand-700 text-white shadow-md' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>Platform support</button>
              </div>
            )}
            {healthChat && (
              <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                General health information and care navigation only. This AI does not diagnose, prescribe, or replace a clinician. Do not use this chat for emergencies.
              </div>
            )}
            {clinicalChat && (
              <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                {portal === 'doctor'
                  ? 'Clinical decision support for licence-verified doctors only. Any prescription wording is an unsigned draft. The doctor must verify all information and make the final decision.'
                  : 'For registered patients only. This tool gives decision-support information, not a confirmed diagnosis or prescription. Seek emergency care for urgent warning signs.'}
                <p className="mt-2 font-bold">Price: 0.10 token per completed query.</p>
              </div>
            )}
            {clinicalChat && portal === 'doctor' && (
              <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-3">
                <label className="block text-xs font-bold text-slate-700">Patient ID for saving AI advisory to the clinical record
                  <input value={recordPatientId} onChange={(event) => setRecordPatientId(event.target.value)} placeholder="Enter a patient already linked to your doctor account" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-brand-400" />
                </label>
                <p className="mt-2 text-[11px] leading-5 text-slate-500">The server verifies the doctor–patient relationship before saving. Do not use an unrelated patient ID.</p>
              </div>
            )}
            {clinicalChat && (
              <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                {clinicalAccess.loading
                  ? 'Checking your registered account and token balance…'
                  : clinicalAccess.eligible
                    ? `Available balance: ${clinicalAccess.balance.toFixed(2)} tokens.`
                    : clinicalAccess.error || 'Sign in to a registered account. Doctors must have a verified, active professional licence.'}
                {clinicalAccess.eligible && clinicalAccess.balance < clinicalCost && (
                  <p className="mt-2 font-bold text-amber-700">Insufficient balance. Add tokens before submitting another query.</p>
                )}
              </div>
            )}
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {cards.map((card) => {
                const Icon = card.icon
                return <div key={card.label} className="rounded-2xl border border-slate-200 bg-slate-50 p-3"><Icon className="h-4 w-4 text-brand-700" /><p className="mt-2 text-xs font-bold text-slate-900">{card.label}</p><p className="mt-1 text-xs text-slate-600">{card.body}</p></div>
              })}
            </div>

            {!supportCase?.caseId && assistantMode === 'support' && (
              <div className="mt-4 rounded-[1.5rem] border border-brand-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-4">
                <p className="text-sm font-bold text-slate-900">Already submitted a request?</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">You do not need to submit another request. Open the tracker anytime and enter your Request ID or email address.</p>
                <button type="button" onClick={() => navigateTo('/request-tracker')} className="mt-3 w-full rounded-2xl bg-brand-700 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-brand-700/20 hover:bg-brand-600">Track existing request</button>
              </div>
            )}

            {!chatUnlocked && assistantMode === 'support' && <div className="mt-4"><SupportIntakeForm onSubmitted={handleCaseSubmitted} /></div>}

            {chatUnlocked && supportCase?.caseId && (
              <div className="mt-4 rounded-[1.5rem] border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
                <p className="text-xs font-black uppercase tracking-[0.18em] text-emerald-700">Important: copy and keep safe</p>
                <p className="mt-2 text-sm font-semibold">Your Request ID is:</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="rounded-xl bg-emerald-900 px-4 py-2 text-lg font-black tracking-wide text-white">{supportCase.caseId}</code>
                  <button type="button" onClick={copyRequestId} className="rounded-full bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-600">{caseCopied ? 'Copied' : 'Copy ID'}</button>
                </div>
                <p className="mt-3 text-xs leading-5 text-emerald-800">You need this ID to track the request or when speaking with support.</p>
                <button type="button" onClick={() => navigateTo('/request-tracker')} className="mt-3 w-full rounded-2xl bg-brand-700 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-brand-700/20 hover:bg-brand-600">Track request</button>
              </div>
            )}

            {chatUnlocked && (
              <>
                <div className="mt-4 space-y-3">
                  {visibleMessages.map((message, index) => (
                    <div key={`${message.role}-${index}`} className={`rounded-2xl px-4 py-3 text-sm leading-6 ${message.role === 'assistant' ? 'bg-slate-100 text-slate-700' : 'ml-8 bg-brand-700 text-white'}`}>
                      <p className="whitespace-pre-wrap">{message.text}</p>
                      {message.role === 'assistant' && message.savePayload && (
                        <div className="mt-3">
                          {message.saved ? (
                            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">{message.saveConfirmation || 'Saved to the Health Passport.'}</p>
                          ) : (
                            <button type="button" onClick={() => void saveAssistantRecord(message.savePayload, message.recordSaveId)} disabled={recordSavingId === message.recordSaveId || (portal === 'doctor' && !recordPatientId.trim())} className="rounded-xl bg-brand-700 px-3 py-2 text-xs font-bold text-white hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-40">
                              {recordSavingId === message.recordSaveId ? 'Saving to record…' : portal === 'doctor' ? 'Save advisory to patient record' : 'Save to my Health Passport'}
                            </button>
                          )}
                          {message.saveError && <p role="alert" className="mt-2 text-xs font-semibold text-red-700">{message.saveError}</p>}
                        </div>
                      )}
                      {message.role === 'assistant' && Array.isArray(message.routes) && message.routes.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {message.routes.map((route) => <button key={`${route.href}-${route.label}`} type="button" onClick={() => navigateTo(route.href)} className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-2 text-xs font-bold text-brand-700 shadow-sm ring-1 ring-brand-100 hover:bg-brand-50">{route.label}<ArrowRight className="h-3.5 w-3.5" /></button>)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  {quickActions.map((action) => <button key={action} type="button" onClick={() => sendMessage(action)} className="rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-brand-300 hover:text-brand-700">{action}</button>)}
                </div>
              </>
            )}
          </div>

          <form onSubmit={(event) => { event.preventDefault(); sendMessage() }} className="border-t border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 rounded-full bg-white px-3 py-2 shadow-sm">
                <Languages className="h-4 w-4 text-slate-500" />
                <select value={assistantLanguage} onChange={(event) => setAssistantLanguage(event.target.value)} className="bg-transparent text-xs font-semibold text-slate-700 outline-none" title="Assistant language">
                  {Object.entries(languageLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <button type="button" onClick={() => setVoiceEnabled((value) => !value)} disabled={!canSend} className={`rounded-full px-3 py-2 text-xs font-bold ${voiceEnabled ? 'bg-brand-700 text-white' : 'bg-white text-slate-600'} shadow-sm disabled:opacity-40`} title="Toggle spoken replies">{voiceEnabled ? 'Voice on' : 'Voice off'}</button>
              <button type="button" onClick={mode === 'listening' ? () => recognitionRef.current?.stop?.() : startVoiceInput} disabled={!canSend} className={`rounded-full p-3 ${mode === 'listening' ? 'bg-red-600 text-white' : 'bg-white text-slate-600'} shadow-sm disabled:opacity-40`} title="Voice input">{mode === 'listening' ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}</button>
              <div className="flex min-w-0 flex-1 items-start gap-2 rounded-2xl bg-white px-4 py-2 shadow-sm"><MessageCircle className="mt-1 h-4 w-4 shrink-0 text-slate-400" /><textarea rows={2} disabled={!canSend} value={input} onChange={(event) => setInput(event.target.value)} placeholder={canSend ? (clinicalChat ? (portal === 'doctor' ? 'Enter clinical case, history, findings, tests, and medicines...' : 'Describe your health concern or test result...') : healthChat ? 'Describe your symptom or ask about a medicine...' : 'Ask about bookings, account, files, or support...') : clinicalChat ? 'Sign in and hold at least 0.10 token to continue' : 'Submit a support request to unlock chat'} aria-label={clinicalChat ? 'Describe your clinical case' : healthChat ? 'Describe your health question' : 'Describe your support question'} className="max-h-32 min-h-10 min-w-0 flex-1 resize-y bg-transparent text-sm leading-6 outline-none disabled:cursor-not-allowed" /></div>
              <button type="submit" disabled={!canSend} className="rounded-full bg-brand-700 p-3 text-white shadow-lg shadow-brand-700/20 hover:bg-brand-600 disabled:bg-slate-300"><Send className="h-4 w-4" /></button>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-start gap-2 text-xs leading-5 text-slate-500"><FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {clinicalChat ? `0.10 token/query · Balance: ${clinicalAccess.balance.toFixed(2)} · ${portal === 'doctor' ? 'Unsigned drafts only' : 'No prescriptions'}` : healthChat ? 'General health guidance only — not a diagnosis or prescription.' : supportCase?.caseId ? `Active Request ID: ${supportCase.caseId}` : 'Support request is required before chat.'}</p>
              <button type="button" onClick={cancelAssistant} className="text-xs font-bold text-red-600 hover:text-red-700">Cancel assistant</button>
            </div>
          </form>
        </section>
      )}
    </div>
  )
}

export default HumanoidAssistant
