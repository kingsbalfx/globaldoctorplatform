// Patient token wallets, token purchase checkout and subscription checkout routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import axios from 'axios'
import crypto from 'crypto'

export function registerTokenRoutes(app, deps = {}) {
  const { buildKoraCustomerEmail, buildKoraCustomerName, buildKoraTokenCharge, deductPatientTokens, distributedRateLimit, extractKoraCheckoutUrl, getKoraErrorMessage, getPatientTokenBalance, getPublicAppUrl, getServerSettings, insertPaymentRecord, isPlatformAdminRequest, KORA_BASE_URL, KORA_HTTP_TIMEOUT_MS, KORA_SECRET_KEY, MAX_TOKEN_PURCHASE_USD, patientSessionIsValid, recordAuditLog, safeNumber, supabase, TOKEN_SUBSCRIPTION_PLANS } = deps


  app.get('/api/patients/:patientId/tokens', async (req, res) => {
    const patientId = String(req.params.patientId || '')
    if (!patientSessionIsValid(req, patientId)) return res.status(401).json({ error: 'A valid patient session is required' })
    try {
      const balance = await getPatientTokenBalance(patientId)
      return res.json({ tokens: balance })
    } catch (error) {
      return res.status(503).json({
        error: error.name === 'AbortError' ? 'Token balance service timed out. Please retry.' : error.message || 'Could not load token balance',
        tokens: null,
      })
    }
  })

  app.get('/api/patients/:patientId/tokens/history', async (req, res) => {
    const patientId = String(req.params.patientId || '')
    if (!patientSessionIsValid(req, patientId)) return res.status(401).json({ error: 'A valid patient session is required' })
    const { data, error, count } = await supabase
      .from('token_transactions')
      .select('id,transaction_type,amount,description,reference,created_at', { count: 'exact' })
      .eq('patient_id', patientId)
      .order('created_at', { ascending: false })
      .limit(500)
    if (error) return res.status(503).json({ error: 'Token history is temporarily unavailable' })
    return res.json({
      transactions: data || [],
      hasPurchasedBefore: Number(count || 0) > 0,
    })
  })

  app.post('/api/patients/:patientId/tokens/add', async (req, res) => {
    if (!await isPlatformAdminRequest(req)) return res.status(401).json({ error: 'Administrator authentication is required' })
    const amount = Number(req.body?.amount)
    const reason = String(req.body?.reason || '').trim()
    const creditId = String(req.headers['idempotency-key'] || '').trim()
    const adminId = String(req.headers['x-admin-email'] || '').trim().toLowerCase()
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000 || reason.length < 8 || reason.length > 500) {
      return res.status(400).json({ error: 'Enter a whole token amount from 1 to 1,000,000 and an audit reason of 8 to 500 characters' })
    }
    if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(creditId)) {
      return res.status(400).json({ error: 'A stable Idempotency-Key of 8 to 128 letters, numbers, dots, underscores, colons or hyphens is required' })
    }
    try {
      const { data, error } = await supabase.rpc('gd_admin_credit_patient_tokens', {
        p_credit_id: creditId,
        p_patient_id: String(req.params.patientId),
        p_amount: amount,
        p_admin_id: adminId,
        p_reason: reason,
      })
      if (error) throw error
      const credit = Array.isArray(data) ? data[0] : data
      if (!credit) throw new Error('Atomic administrator token credit returned no result')
      if (credit.message === 'admin_credit_idempotency_key_mismatch') {
        return res.status(409).json({ error: 'This Idempotency-Key was already used for a different token credit.' })
      }
      if (credit.message === 'patient_not_found') return res.status(404).json({ error: 'Patient profile not found' })
      if (credit.credited) {
        await recordAuditLog(req, {
          userId: adminId,
          userType: 'admin',
          action: 'patient.tokens.admin_credit',
          resourceType: 'patient',
          resourceId: req.params.patientId,
          changes: { amount, reason, creditId },
        })
      }
      return res.json({
        credited: Boolean(credit.credited),
        tokens: Number(credit.balance_after),
        message: credit.credited ? 'Administrator token credit recorded' : 'Administrator token credit was already recorded',
      })
    } catch (error) {
      return res.status(503).json({ error: error.message || 'Token credit could not be recorded' })
    }
  })

  app.post('/api/patients/:patientId/tokens/purchase/initialize', distributedRateLimit('token-checkout', 6, 3600), async (req, res) => {
    const patientId = String(req.params.patientId || '')
    if (!patientSessionIsValid(req, patientId)) return res.status(401).json({ error: 'A valid patient session is required' })
    const amountUSD = safeNumber(req.body?.amountUSD)
    const settings = await getServerSettings()
    if (amountUSD === null || !Number.isInteger(amountUSD)
      || amountUSD < settings.patientMinimumDepositUSD || amountUSD > MAX_TOKEN_PURCHASE_USD) {
      return res.status(400).json({
        error: `Token purchases must be whole USD amounts from ${settings.patientMinimumDepositUSD} to ${MAX_TOKEN_PURCHASE_USD}`,
      })
    }
    if (!KORA_SECRET_KEY) return res.status(503).json({ error: 'Token checkout is unavailable because Kora is not configured' })

    const { data: patientProfile, error: patientError } = await supabase
      .from('patients')
      .select('id,email,name')
      .eq('id', patientId)
      .maybeSingle()
    if (patientError) return res.status(503).json({ error: 'Patient payment profile could not be loaded' })
    if (!patientProfile?.id) return res.status(404).json({ error: 'Patient profile not found' })

    const purchaseCount = await supabase.from('token_transactions')
      .select('id', { count: 'exact', head: true })
      .eq('patient_id', patientId)
      .eq('transaction_type', 'purchase')
    if (purchaseCount.error) return res.status(503).json({ error: 'Token purchase pricing could not be verified' })
    const purchasedBefore = (purchaseCount.count || 0) > 0
    const rate = purchasedBefore ? settings.tokenPerUSDRepeatPurchase : settings.tokenPerUSDFirstPurchase
    const tokensExpected = Math.round(amountUSD * rate)
    if (!Number.isSafeInteger(tokensExpected) || tokensExpected <= 0) {
      return res.status(503).json({ error: 'Token purchase pricing is not configured correctly' })
    }

    let koraCharge
    try {
      koraCharge = buildKoraTokenCharge(amountUSD)
    } catch (error) {
      return res.status(503).json({ error: error.message })
    }
    const reference = `kora-token-${tokensExpected}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    const origin = getPublicAppUrl()
    const patientEmail = buildKoraCustomerEmail(patientProfile.email, patientId)
    const patientName = buildKoraCustomerName(patientProfile.name)
    const { error: paymentInsertError } = await insertPaymentRecord({
      id: reference,
      patient_id: patientId,
      doctor_id: 'system',
      amount: koraCharge.amount,
      currency: koraCharge.currency,
      type: 'token_purchase',
      status: 'pending',
      provider: 'kora',
      reference,
      description: `Token purchase: ${tokensExpected} tokens`,
      metadata: {
        purpose: 'token_purchase',
        patientId,
        tokensExpected,
        rate,
        amountUSD,
        koraAmount: koraCharge.amount,
        koraCurrency: koraCharge.currency,
        exchangeRate: koraCharge.exchangeRate,
      },
      created_at: new Date().toISOString(),
    })
    if (paymentInsertError) return res.status(500).json({ error: 'Could not create the token payment record' })

    try {
      const { data: response } = await axios.post(
        `${KORA_BASE_URL}/merchant/api/v1/charges/initialize`,
        {
          amount: koraCharge.amount,
          currency: koraCharge.currency,
          reference,
          redirect_url: `${origin}/payment-success?reference=${encodeURIComponent(reference)}`,
          notification_url: `${origin}/api/webhooks/kora`,
          narration: `GlobalDoc token purchase ${tokensExpected} tokens`,
          customer: { email: patientEmail, name: patientName },
          merchant_bears_cost: true,
        },
        { headers: { Authorization: `Bearer ${KORA_SECRET_KEY}` }, timeout: KORA_HTTP_TIMEOUT_MS },
      )
      const checkoutUrl = extractKoraCheckoutUrl(response)
      if (!checkoutUrl) {
        await supabase.from('payments').update({ status: 'failed' }).eq('id', reference)
        return res.status(502).json({ error: 'Kora did not return a checkout URL' })
      }
      return res.json({ reference, amountUSD, koraAmount: koraCharge.amount, currency: koraCharge.currency, tokensExpected, rate, checkout_url: checkoutUrl })
    } catch (error) {
      await supabase.from('payments').update({ status: 'failed' }).eq('id', reference)
      console.error('Kora token initialization failed:', getKoraErrorMessage(error))
      return res.status(502).json({ error: 'Kora could not initialize the token payment' })
    }
  })

  app.get('/api/patients/:patientId/tokens/purchase/initialize', (_req, res) => {
    return res.status(405).json({ error: 'Payment initialization requires POST' })
  })

  app.get('/api/patients/:patientId/subscription', async (req, res) => {
    const patientId = String(req.params.patientId || '')
    if (!patientSessionIsValid(req, patientId)) return res.status(401).json({ error: 'A valid patient session is required' })
    const now = new Date().toISOString()
    const { data, error } = await supabase
      .from('subscriptions')
      .select('id,patient_id,plan,amount_usd,tokens_included,status,started_at,created_at,expires_at')
      .eq('patient_id', patientId)
      .eq('status', 'active')
      .gt('expires_at', now)
      .order('expires_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) return res.status(503).json({ error: 'Subscription status is temporarily unavailable. Apply the token-payment migration.' })
    const subscription = data ? { ...data, expiresAt: data.expires_at } : null
    return res.json({ subscription })
  })

  app.post('/api/subscriptions', distributedRateLimit('subscription-checkout', 4, 3600), async (req, res) => {
    const patientId = String(req.body?.patientId || '')
    const planName = String(req.body?.plan || '')
    const plan = Object.hasOwn(TOKEN_SUBSCRIPTION_PLANS, planName) ? TOKEN_SUBSCRIPTION_PLANS[planName] : null
    if (!patientId || !plan) return res.status(400).json({ error: 'Choose a supported subscription plan' })
    if (!patientSessionIsValid(req, patientId)) return res.status(401).json({ error: 'A valid patient session is required' })
    if (!KORA_SECRET_KEY) return res.status(503).json({ error: 'Subscription checkout is unavailable because Kora is not configured' })

    const { data: patientProfile, error: patientError } = await supabase
      .from('patients')
      .select('id,email,name')
      .eq('id', patientId)
      .maybeSingle()
    if (patientError) return res.status(503).json({ error: 'Patient payment profile could not be loaded' })
    if (!patientProfile?.id) return res.status(404).json({ error: 'Patient profile not found' })

    const { data: existing, error: subscriptionError } = await supabase
      .from('subscriptions')
      .select('id')
      .eq('patient_id', patientId)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .limit(1)
      .maybeSingle()
    if (subscriptionError) return res.status(503).json({ error: 'Subscription records are unavailable. Apply the token-payment migration.' })
    if (existing) return res.status(409).json({ error: 'An active plan exists. You can renew after it expires.' })

    let koraCharge
    try {
      koraCharge = buildKoraTokenCharge(plan.priceUSD)
    } catch (error) {
      return res.status(503).json({ error: error.message })
    }
    const reference = `kora-sub-${plan.plan}-${plan.tokensIncluded}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    const origin = getPublicAppUrl()
    const patientEmail = buildKoraCustomerEmail(patientProfile.email, patientId)
    const patientName = buildKoraCustomerName(patientProfile.name)
    const { error: paymentInsertError } = await insertPaymentRecord({
      id: reference,
      patient_id: patientId,
      doctor_id: 'system',
      amount: koraCharge.amount,
      currency: koraCharge.currency,
      type: 'subscription',
      payment_type: 'subscription',
      status: 'pending',
      provider: 'kora',
      payment_provider: 'kora',
      reference,
      description: `GlobalDoc prepaid ${plan.plan} plan`,
      metadata: {
        purpose: 'subscription',
        patientId,
        plan: plan.plan,
        tokensIncluded: plan.tokensIncluded,
        amountUSD: plan.priceUSD,
        price: plan.priceUSD,
        durationDays: plan.durationDays,
        koraAmount: koraCharge.amount,
        koraCurrency: koraCharge.currency,
        exchangeRate: koraCharge.exchangeRate,
      },
      created_at: new Date().toISOString(),
    })
    if (paymentInsertError) return res.status(500).json({ error: 'Could not create the subscription payment record' })

    try {
      const { data: response } = await axios.post(
        `${KORA_BASE_URL}/merchant/api/v1/charges/initialize`,
        {
          amount: koraCharge.amount,
          currency: koraCharge.currency,
          reference,
          redirect_url: `${origin}/payment-success?reference=${encodeURIComponent(reference)}`,
          notification_url: `${origin}/api/webhooks/kora`,
          narration: `GlobalDoc prepaid ${plan.plan} plan: ${plan.tokensIncluded} tokens`,
          customer: { email: patientEmail, name: patientName },
          merchant_bears_cost: true,
        },
        { headers: { Authorization: `Bearer ${KORA_SECRET_KEY}` }, timeout: KORA_HTTP_TIMEOUT_MS },
      )
      const checkoutUrl = extractKoraCheckoutUrl(response)
      if (!checkoutUrl) {
        await supabase.from('payments').update({ status: 'failed' }).eq('id', reference)
        return res.status(502).json({ error: 'Kora did not return a checkout URL' })
      }
      return res.status(201).json({
        reference,
        plan: plan.plan,
        amountUSD: plan.priceUSD,
        koraAmount: koraCharge.amount,
        currency: koraCharge.currency,
        tokensExpected: plan.tokensIncluded,
        tokensIncluded: plan.tokensIncluded,
        durationDays: plan.durationDays,
        checkout_url: checkoutUrl,
      })
    } catch (error) {
      await supabase.from('payments').update({ status: 'failed' }).eq('id', reference)
      console.error('Kora subscription initialization failed:', getKoraErrorMessage(error))
      return res.status(502).json({ error: 'Kora could not initialize the subscription payment' })
    }
  })
  // ---------- DOCTOR PAYOUT DETAILS & WITHDRAWAL ----------

  app.get('/api/tokens/balance/:patientId', async (req, res) => {
    if (!patientSessionIsValid(req, String(req.params.patientId || ''))) return res.status(401).json({ error: 'A valid patient session is required.' })
    const balance = await getPatientTokenBalance(req.params.patientId)
    res.json({ balance, tokens: balance })
  })

  app.post('/api/tokens/deduct', async (req, res) => {
    const patientId = req.body?.patientId || req.body?.userId
    if (!patientId || !patientSessionIsValid(req, String(patientId))) return res.status(401).json({ error: 'A valid patient session is required.' })
    const amount = Math.max(0, Math.round(Number(req.body?.amount || 0)))
    if (!patientId || amount <= 0) return res.status(400).json({ error: 'patientId and valid amount required' })
    const ok = await deductPatientTokens(patientId, amount)
    if (!ok) return res.status(402).json({ error: 'Insufficient tokens' })
    const balance = await getPatientTokenBalance(patientId)
    res.json({ balance, tokens: balance, message: 'Tokens deducted' })
  })


}
