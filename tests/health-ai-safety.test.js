import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import handler from '../api/support/tickets.js'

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

test('patient UI exposes health chat without a support ticket and keeps platform support separate', () => {
  const assistant = readFileSync(new URL('../src/components/ai/HumanoidAssistant.jsx', import.meta.url), 'utf8')
  assert.match(assistant, /const healthChat = portal === 'patient' && assistantMode === 'health'/)
  assert.match(assistant, /const chatUnlocked = healthChat \|\| Boolean\(supportCase\?\.caseId\)/)
  assert.match(assistant, /moduleName = healthChat \? 'health-assistant' : 'assistant'/)
  assert.match(assistant, /SupportIntakeForm onSubmitted=\{handleCaseSubmitted\}/)
})
