import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import handler from '../server/handlers/support/tickets.js'
const clinicalApi = readFileSync(new URL('../server/handlers/support/tickets.js', import.meta.url), 'utf8')
const billingSql = readFileSync(new URL('../server/HEALTH_AI_REGISTERED_TOKENS.sql', import.meta.url), 'utf8')


function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    payload: null,
    status(code) {
      this.statusCode = code
      return this
    },
    setHeader(name, value) {
      this.headers[name] = value
    },
    json(payload) {
      this.payload = payload
      return this
    },
  }
}

async function runHealthAssistant(message, method = 'POST', ip = '192.0.2.1') {
  const req = {
    method,
    query: { module: 'health-assistant' },
    headers: { 'x-vercel-forwarded-for': ip },
    body: { message, history: [], language: 'English' },
  }
  const res = createResponse()
  await handler(req, res)
  return res
}

async function runClinicalAssistant(body, method = 'POST') {
  const req = {
    method,
    query: { module: 'clinical-assistant' },
    headers: {},
    body,
  }
  const res = createResponse()
  await handler(req, res)
  return res
}

async function withOpenAIKeyUnset(action) {
  const previous = process.env.OPENAI_API_KEY
  delete process.env.OPENAI_API_KEY
  try {
    return await action()
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous
  }
}

test('current severe chest pain is escalated before OpenAI configuration is checked', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant('I am having crushing chest pain right now')
    assert.equal(res.statusCode, 200)
    assert.equal(res.payload.urgent, true)
    assert.match(res.payload.answer, /emergency department immediately/i)
  })
})

test('personal self-harm statement receives immediate safety guidance', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant('I want to die')
    assert.equal(res.statusCode, 200)
    assert.equal(res.payload.urgent, true)
    assert.match(res.payload.answer, /immediate safety matters/i)
  })
})

test('ordinary health questions fail closed when the OpenAI key is missing', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant('What are common causes of a mild headache?')
    assert.equal(res.statusCode, 503)
    assert.equal(res.payload.configured, false)
    assert.match(res.payload.error, /temporarily unavailable/i)
  })
})

test('negated chest pain is not treated as a current emergency', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant("I don't have chest pain; I have a mild headache")
    assert.equal(res.statusCode, 503)
    assert.notEqual(res.payload.urgent, true)
  })
})

test('historical chest pain is not escalated as a current emergency', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant('I had chest pain five years ago, but I do not have it now')
    assert.equal(res.statusCode, 503)
    assert.notEqual(res.payload.urgent, true)
  })
})

test('expanded negative phrasing is not treated as current chest pain', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant('I do not have any chest pain; I only have a mild headache', 'POST', '192.0.2.19')
    assert.equal(res.statusCode, 503)
    assert.notEqual(res.payload.urgent, true)
  })
})

test('a patient denying self-harm intent is not incorrectly escalated', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant("I do not want to hurt myself", 'POST', '192.0.2.20')
    assert.equal(res.statusCode, 503)
    assert.notEqual(res.payload.urgent, true)
  })
})


test('health assistant throttles repeated requests from one observed IP', async () => {
  await withOpenAIKeyUnset(async () => {
    for (let index = 0; index < 12; index += 1) {
      const res = await runHealthAssistant('Explain what a mild headache can mean', 'POST', '203.0.113.250')
      assert.equal(res.statusCode, 503)
    }
    const limited = await runHealthAssistant('One more health question', 'POST', '203.0.113.250')
    assert.equal(limited.statusCode, 429)
    assert.equal(limited.headers['Retry-After'], '60')
  })
})

test('health assistant accepts POST requests only', async () => {
  await withOpenAIKeyUnset(async () => {
    const res = await runHealthAssistant('Hello', 'GET')
    assert.equal(res.statusCode, 405)
    assert.equal(res.headers.Allow, 'POST')
  })
})

test('patient UI keeps free health guidance separate from registered paid clinical AI', () => {
  const assistant = readFileSync(new URL('../src/components/ai/HumanoidAssistant.jsx', import.meta.url), 'utf8')
  assert.match(assistant, /const healthChat = portal === 'patient' && assistantMode === 'health'/)
  assert.match(assistant, /const clinicalChat = \['patient', 'doctor'\]\.includes\(portal\) && assistantMode === 'clinical'/)
  assert.match(assistant, /readClinicalActor\(portal\)/)
  assert.match(assistant, /'gd_patient_session' : 'gd_doctor_session'/)
  assert.match(assistant, /assistantIdentityReady \? messages\.slice/)
  assert.match(assistant, /history: \(assistantIdentityReady \? messages : \[\]\)/)
  assert.match(assistant, /initialAssistantMode/)
  assert.match(assistant, /setAssistantMode\(initialAssistantMode\(portal\)\)/)
  assert.match(assistant, /moduleName = clinicalChat \? 'clinical-assistant' : healthChat \? 'health-assistant' : 'assistant'/)
  assert.match(assistant, /0\.10 token per completed query/)
  assert.match(assistant, /SupportIntakeForm onSubmitted=\{handleCaseSubmitted\}/)
})

test('clinical AI rejects missing or forged patient/doctor session proofs before querying Supabase', async () => {
  const missing = await runClinicalAssistant({ actorType: 'patient', actorId: 'patient-123', message: 'Assess these symptoms' })
  assert.equal(missing.statusCode, 401)
  assert.match(missing.payload.error, /registered patient or doctor account/i)

  const forged = await runClinicalAssistant({
    actorType: 'doctor',
    actorId: 'doctor-123',
    sessionProof: 'forged.payload',
    message: 'Prepare a prescription draft',
  })
  assert.equal(forged.statusCode, 401)
})

test('clinical AI endpoint is POST-only', async () => {
  const res = await runClinicalAssistant({}, 'GET')
  assert.equal(res.statusCode, 405)
  assert.equal(res.headers.Allow, 'POST')
})

test('clinical AI bills exactly 0.10 token and requires the server-side atomic billing function', () => {
  assert.match(clinicalApi, /const CLINICAL_AI_QUERY_COST = 0\.10/)
  assert.match(clinicalApi, /gd_charge_health_ai_tokens/)
  assert.match(clinicalApi, /createHmac/)
  assert.match(clinicalApi, /timingSafeEqual/)
  assert.match(clinicalApi, /store: false/)
  assert.match(clinicalApi, /must never prescribe/)
  assert.match(billingSql, /ALTER COLUMN tokens TYPE NUMERIC\(14,2\)/)
  assert.match(billingSql, /ALTER COLUMN balance TYPE NUMERIC\(14,2\)/)
  assert.match(billingSql, /FOR UPDATE/)
  assert.match(billingSql, /GRANT EXECUTE ON FUNCTION .* TO service_role/)
  assert.match(billingSql, /ENABLE ROW LEVEL SECURITY/)
  assert.match(billingSql, /FROM authenticated/)
})

test('doctor clinical AI only drafts prescription wording for clinician review', () => {
  assert.match(clinicalApi, /DRAFT FOR DOCTOR REVIEW/)
  assert.match(clinicalApi, /prescribingEnabled: false/)
  assert.match(clinicalApi, /the licensed doctor must independently verify/i)
})

test('patient Health AI rejects a missing signed-in patient session with a clear sign-in response', async () => {
  const req = {
    method: 'POST',
    query: { module: 'health-assistant' },
    headers: { 'x-vercel-forwarded-for': '192.0.2.77' },
    body: {
      message: 'What does this medicine do?',
      portal: 'patient',
      actorType: 'patient',
      actorId: 'patient-123',
      sessionProof: '',
    },
  }
  const res = createResponse()
  await handler(req, res)
  assert.equal(res.statusCode, 401)
  assert.match(res.payload.error, /sign in to your patient account/i)
})

test('patient-facing assistant answers simple greetings locally and explains the Health AI access requirement', () => {
  const assistant = readFileSync(new URL('../src/components/ai/HumanoidAssistant.jsx', import.meta.url), 'utf8')
  assert.match(assistant, /isSimpleHealthGreeting\(cleanValue\)/)
  assert.match(assistant, /A greeting is not a clinical request/)
  assert.match(assistant, /enable Medical Data Processing and AI Assistance/)
  assert.match(assistant, /I could not connect to the Health AI service/)
  assert.match(assistant, /Sign in to your patient account before asking Health AI/)
})

test('Health AI logs safe upstream diagnostics and explains authentication, quota and model failures', () => {
  assert.match(clinicalApi, /OpenAI request rejected/)
  assert.match(clinicalApi, /OpenAI request failed/)
  assert.match(clinicalApi, /The OpenAI project has reached a usage or rate limit/)
  assert.match(clinicalApi, /OPENAI_HEALTH_MODEL/)
  assert.match(clinicalApi, /OPENAI_API_KEY is valid/)
})
