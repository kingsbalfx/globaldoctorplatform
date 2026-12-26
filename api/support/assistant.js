const MAX_MESSAGE = 2000
const MODEL = process.env.OPENAI_SUPPORT_MODEL || 'gpt-6.3-astra'

const CLINICAL_SIGNAL = /\b(symptom|pain|bleeding|pregnan|medicine|medication|prescription|diagnos|treatment|dose|dosage|lab result|test result|chest|breath|fever|vomit|suicid|overdose|emergency|sick|illness|disease|doctor advice)\b/i

function clean(value, max = MAX_MESSAGE) {
  return String(value || '').replace(/[<>]/g, '').trim().slice(0, max)
}

function safeHistory(value) {
  if (!Array.isArray(value)) return []
  return value.slice(-8).map((item) => ({
    role: item?.role === 'assistant' ? 'assistant' : 'user',
    content: clean(item?.text || item?.content, 1200),
  })).filter((item) => item.content)
}

function extractOutputText(payload) {
  if (typeof payload?.output_text === 'string' && payload.output_text.trim()) return payload.output_text.trim()
  const parts = []
  for (const item of payload?.output || []) {
    for (const content of item?.content || []) {
      if (content?.type === 'output_text' && content.text) parts.push(content.text)
    }
  }
  return parts.join('\n').trim()
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  const apiKey = String(process.env.OPENAI_API_KEY || '').trim()
  if (!apiKey) return res.status(503).json({
    configured: false,
    error: 'Support AI is not configured. Add OPENAI_API_KEY to the server environment.',
  })

  const body = req.body || {}
  const message = clean(body.message)
  if (!message) return res.status(400).json({ error: 'A message is required.' })
  if (CLINICAL_SIGNAL.test(message)) {
    return res.json({
      configured: true,
      escalated: true,
      answer: 'I can help with GlobalDoctorConnect accounts, bookings, payments, documents, and platform support. I cannot assess symptoms, interpret test results, recommend medicines, or provide medical decisions. Please contact your licensed clinician for clinical questions. For a possible emergency, contact local emergency services or go to the nearest emergency facility now.',
    })
  }

  const history = safeHistory(body.history)
  const portal = clean(body.portal, 60) || 'landing'
  const language = clean(body.language, 40) || 'English'
  const caseId = clean(body.caseId, 80)
  const input = [
    ...history,
    {
      role: 'user',
      content: [
        `Portal: ${portal}`,
        `Preferred language: ${language}`,
        caseId ? `Support case reference: ${caseId}` : '',
        `Current support question: ${message}`,
      ].filter(Boolean).join('\n'),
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
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        instructions,
        input,
        max_output_tokens: 420,
        store: false,
      }),
      signal: controller.signal,
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const messageText = payload?.error?.message || 'The support assistant could not generate a response.'
      return res.status(response.status === 429 ? 503 : 502).json({ error: messageText, configured: true })
    }
    const answer = extractOutputText(payload)
    if (!answer) return res.status(502).json({ error: 'The support assistant returned an empty response.' })
    return res.json({ configured: true, answer, model: MODEL })
  } catch (error) {
    return res.status(503).json({
      error: error.name === 'AbortError' ? 'The support assistant timed out. Please try again.' : 'The support assistant is temporarily unavailable.',
    })
  } finally {
    clearTimeout(timeout)
  }
}
