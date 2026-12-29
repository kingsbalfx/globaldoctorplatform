// Kora checkout initialisation, payment verification and Kora webhook routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import axios from 'axios'
import { actorSessionFromRequest } from '../auth/actor-session-proof.js'

export function registerPaymentRoutes(app, deps = {}) {
  const { annotatePaymentFromKora, buildKoraCustomerEmail, buildKoraCustomerName, creditSubscriptionPayment, creditTokenPurchasePayment, distributedRateLimit, extractKoraCheckoutUrl, findPaymentByReference, getApiOrigin, getKoraErrorMessage, getKoraReferenceCandidates, getPaymentPurpose, insertPaymentRecord, isKoraChargeSuccessful, KORA_BASE_URL, KORA_CHARGE_CURRENCY, KORA_HTTP_TIMEOUT_MS, KORA_SECRET_KEY, queryKoraCharge, safeNumber, supabase, validateKoraChargeAgainstPayment } = deps

  app.post('/api/payments/kora/initialize', async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorType !== 'patient') return res.status(401).json({ error: 'A valid signed patient session is required.' })
    const { amount, currency, description } = req.body || {}
    const metadata = req.body?.metadata && typeof req.body.metadata === 'object' && !Array.isArray(req.body.metadata) ? req.body.metadata : {}
    if (metadata.patientId && String(metadata.patientId) !== actor.actorId) return res.status(403).json({ error: 'Payment patient does not match the signed session.' })
    const numericAmount = safeNumber(amount)
    if (numericAmount === null || numericAmount <= 0 || numericAmount > 10000000) return res.status(400).json({ error: 'Valid payment amount is required' })
    const chargeCurrency = String(currency || KORA_CHARGE_CURRENCY || 'NGN').trim().toUpperCase()
    if (!/^[A-Z]{3}$/.test(chargeCurrency)) return res.status(400).json({ error: 'A valid ISO currency code is required.' })

    const { data: patient, error: patientError } = await supabase.from('patients').select('id,email,name').eq('id', actor.actorId).maybeSingle()
    if (patientError) return res.status(503).json({ error: 'Patient payment profile could not be loaded.' })
    if (!patient) return res.status(404).json({ error: 'Patient not found.' })

    const reference = `kora-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
    const { error: paymentInsertError } = await insertPaymentRecord({
      id: reference, patient_id: patient.id, doctor_id: 'system', amount: numericAmount, currency: chargeCurrency, description: String(description || 'GlobalDoc payment').slice(0, 500),
      customer: { email: buildKoraCustomerEmail(patient.email, patient.id), name: buildKoraCustomerName(patient.name) }, metadata: { ...metadata, patientId: patient.id }, status: 'pending', provider: 'kora', reference, created_at: new Date().toISOString()
    })
    if (paymentInsertError) return res.status(500).json({ error: `Could not create payment record: ${paymentInsertError.message}` })

    if (!KORA_SECRET_KEY) {
      return res.status(503).json({
        error: 'Kora payment is not configured on the server. Add KORA_SECRET_KEY in production environment variables.',
        reference,
      })
    }

    try {
      const origin = getApiOrigin(req) || 'https://globaldoctorplatform.vercel.app'
      const { data: response } = await axios.post(
        `${KORA_BASE_URL}/merchant/api/v1/charges/initialize`,
        {
          amount: numericAmount,
          currency: chargeCurrency,
          reference,
          redirect_url: `${origin}/payment-success?reference=${encodeURIComponent(reference)}`,
          notification_url: `${origin}/api/webhooks/kora`,
          narration: description || 'GlobalDoc payment',
          customer: {
            email: buildKoraCustomerEmail(patient.email, patient.id),
            name: buildKoraCustomerName(patient.name),
          },
          metadata: metadata || {},
        },
        { headers: { Authorization: `Bearer ${KORA_SECRET_KEY}` }, timeout: KORA_HTTP_TIMEOUT_MS }
      )

      const checkoutUrl = extractKoraCheckoutUrl(response)
      if (!checkoutUrl) {
        return res.status(500).json({ error: 'Kora did not return a checkout URL', details: response })
      }

      return res.json({ reference, checkout_url: checkoutUrl, message: response?.message || 'Payment initialized' })
    } catch (error) {
      const koraError = error.response?.data || error.message
      console.error('Kora initialization error:', koraError)
      return res.status(500).json({
        error: 'Failed to initialize Kora payment',
        details: getKoraErrorMessage(error),
        provider: koraError,
        kora: { amount: numericAmount, currency: chargeCurrency },
      })
    }
  })

  app.post('/api/payments', (req, res) => {
    req.url = '/api/payments/kora/initialize'
    app.handle(req, res)
  })

  app.get('/api/payments/kora/verify/:reference', distributedRateLimit('payment-verify', 10, 60), async (req, res) => {
    const actor = actorSessionFromRequest(req)
    if (!actor || actor.actorType !== 'patient') return res.status(401).json({ error: 'A valid signed patient session is required.' })
    const { reference } = req.params
    try {
      let payment = await findPaymentByReference(reference)
      let charge = null

      if (!payment) {
        charge = await queryKoraCharge(reference)
        if (charge.ok) {
          payment = await findPaymentByReference(getKoraReferenceCandidates(reference, charge.payload))
        }
      }
      if (!payment) return res.status(404).json({ error: 'Payment not found', status: charge?.status || 'unknown' })
      if (String(payment.patient_id || '') !== actor.actorId) return res.status(404).json({ error: 'Payment not found.' })

      const paymentOwnerAuthenticated = true
      charge = await queryKoraCharge(payment.reference || payment.provider_reference || reference)
      if (!charge.ok) {
        return res.status(502).json({
          status: charge.status,
          credited: false,
          error: 'Could not verify payment with Kora',
          details: charge.error,
        })
      }

      if (!isKoraChargeSuccessful(charge.payload)) {
        await supabase.from('payments').update({ status: charge.status || 'pending' }).eq('id', payment.id)
        return res.json({
          status: charge.status || 'pending',
          credited: false,
          message: 'Payment is not successful yet.',
        })
      }

      const validation = validateKoraChargeAgainstPayment(charge.payload, payment)
      if (!validation.valid) {
        console.warn('Kora payment verification mismatch:', payment.id, validation.reason)
        return res.status(409).json({ status: 'mismatch', credited: false, error: validation.reason })
      }

      payment = await annotatePaymentFromKora(payment, charge.payload)

      if (getPaymentPurpose(payment) === 'token_purchase') {
        const result = await creditTokenPurchasePayment(payment, 'Kora')
        const { data: refreshedPayment } = await supabase.from('payments').select('*').eq('id', payment.id).maybeSingle()
        return res.json({
          status: 'success',
          credited: result.credited,
          ...(paymentOwnerAuthenticated ? {
            tokens: result.tokens,
            emailDelivery: result.emailDelivery,
            payment: refreshedPayment || payment,
          } : {}),
          message: result.reason,
        })
      }

      if (getPaymentPurpose(payment) === 'subscription') {
        const result = await creditSubscriptionPayment(payment, 'Kora')
        const { data: refreshedPayment } = await supabase.from('payments').select('*').eq('id', payment.id).maybeSingle()
        return res.json({
          status: 'success',
          credited: result.credited,
          ...(paymentOwnerAuthenticated ? {
            tokens: result.tokens,
            emailDelivery: result.emailDelivery,
            payment: refreshedPayment || payment,
          } : {}),
          message: result.reason,
        })
      }

      await supabase.from('payments').update({ status: 'success' }).eq('id', payment.id)
      return res.json({
        status: 'success',
        credited: false,
        ...(paymentOwnerAuthenticated ? { payment } : {}),
        message: 'Payment verified.',
      })
    } catch (error) {
      return res.status(503).json({
        status: 'unknown',
        credited: false,
        error: error.name === 'AbortError' ? 'Payment verification timed out. Please retry.' : error.message || 'Payment verification failed',
      })
    }
  })

  app.post('/api/webhooks/kora', async (req, res) => {
    const data = req.body?.data || {}
    const reference = data.reference || data.payment_reference

    if (!reference) return res.status(400).json({ error: 'Missing payment reference' })

    const { data: payment } = await supabase.from('payments').select('*').eq('reference', reference).maybeSingle()
    if (!payment) return res.status(404).json({ error: 'Payment not found' })

    const charge = await queryKoraCharge(String(payment.reference || reference))
    if (!charge.ok) return res.status(502).json({ error: 'Kora charge verification is temporarily unavailable' })
    if (!isKoraChargeSuccessful(charge.payload)) {
      await supabase.from('payments').update({ status: charge.status || 'pending' }).eq('id', payment.id)
      return res.json({ received: true, credited: false })
    }

    const validation = validateKoraChargeAgainstPayment(charge.payload, payment)
    if (!validation.valid) {
      console.warn('Kora webhook payment mismatch:', payment.id, validation.reason)
      return res.status(409).json({ error: validation.reason })
    }

    const annotatedPayment = await annotatePaymentFromKora(payment, charge.payload)

    if (getPaymentPurpose(annotatedPayment) === 'token_purchase') {
      const result = await creditTokenPurchasePayment(annotatedPayment, 'Kora webhook')
      return res.json({ received: true, credited: result.credited })
    }

    if (getPaymentPurpose(annotatedPayment) === 'subscription') {
      const result = await creditSubscriptionPayment(annotatedPayment, 'Kora webhook')
      return res.json({ received: true, credited: result.credited })
    }

    await supabase.from('payments').update({ status: 'success' }).eq('id', annotatedPayment.id)
    res.json({ received: true, credited: false })
  })

  // ---------- VIDEO TOKEN ----------

}
