// Doctor contact details, payout details, withdrawals and earnings financials routes.
//
// Extracted from server/index.js so the Express entry point only wires domain modules together.
// Shared platform helpers are injected through the dependency object by server/index.js.
import { getRequestSessionProof, verifyActorSessionProof } from '../auth/actor-session-proof.js'

export function registerDoctorRoutes(app, deps = {}) {
  const { getServerSettings, insertAdaptive, KORA_SECRET_KEY, reconcileDoctorEarnings, sanitizeDoctorForResponse, sanitizeDoctorSession, supabase, updateAdaptive, updateDoctorEarnings } = deps

  app.patch('/api/doctors/:doctorId/contact-details', async (req, res) => {
    const doctorId = String(req.params.doctorId || '')
    if (!verifyActorSessionProof(getRequestSessionProof(req), 'doctor', doctorId)) {
      return res.status(401).json({ error: 'A valid doctor session is required.' })
    }
    const phone = String(req.body?.phone || '').trim()
    if (phone && !/^\+?[0-9\s().-]{7,24}$/.test(phone)) {
      return res.status(400).json({ error: 'Enter a valid international phone number.' })
    }
    const normalized = phone || null
    const { data, error } = await updateAdaptive('doctors', { phone: normalized, updated_at: new Date().toISOString() }, (query) => query.eq('id', doctorId))
    if (error) return res.status(503).json({ error: 'Doctor phone number could not be saved.' })
    await updateAdaptive('doctors_auth', { phone: normalized }, (query) => query.eq('id', doctorId))
    return res.json({ doctor: sanitizeDoctorSession({ ...data, id: doctorId, phone: normalized }), message: 'Doctor contact number updated.' })
  })

  app.patch('/api/doctors/:doctorId/payout-details', async (req, res) => {
    const { doctorId } = req.params
    const { payoutMethod, bankCode, bankAccount, currency, mobileMoneyOperator, mobileMoneyNumber } = req.body
    const updates = {}
    if (payoutMethod !== undefined) updates.payout_method = String(payoutMethod || 'bank_account')
    if (bankCode !== undefined) updates.bank_code = String(bankCode || '').trim()
    if (bankAccount !== undefined) updates.bank_account = String(bankAccount || '').trim()
    if (currency !== undefined) updates.currency = String(currency || '').trim().toUpperCase()
    if (mobileMoneyOperator !== undefined) updates.mobile_money_operator = String(mobileMoneyOperator || '').trim()
    if (mobileMoneyNumber !== undefined) updates.mobile_money_number = String(mobileMoneyNumber || '').trim()
    const update = await updateAdaptive('doctors', updates, (query) => query.eq('id', String(doctorId)))
    if (update.error) return res.status(500).json({ error: update.error.message })
    res.json({ message: 'Payout details updated', doctor: sanitizeDoctorForResponse(update.data) })
  })

  function normalizePayoutDetailsFromBody(body = {}) {
    const updates = {}
    const payoutMethod = body.payoutMethod ?? body.payout_method
    const bankCode = body.bankCode ?? body.bank_code
    const bankAccount = body.bankAccount ?? body.bank_account
    const currency = body.currency
    const mobileMoneyOperator = body.mobileMoneyOperator ?? body.mobile_money_operator
    const mobileMoneyNumber = body.mobileMoneyNumber ?? body.mobile_money_number

    if (payoutMethod !== undefined) updates.payout_method = String(payoutMethod || 'bank_account')
    if (bankCode !== undefined) updates.bank_code = String(bankCode || '').trim()
    if (bankAccount !== undefined) updates.bank_account = String(bankAccount || '').trim()
    if (currency !== undefined) updates.currency = String(currency || '').trim().toUpperCase()
    if (mobileMoneyOperator !== undefined) updates.mobile_money_operator = String(mobileMoneyOperator || '').trim()
    if (mobileMoneyNumber !== undefined) updates.mobile_money_number = String(mobileMoneyNumber || '').trim()
    return updates
  }

  function validateDoctorPayoutDetails(doctor = {}) {
    const method = doctor.payout_method || doctor.payoutMethod || 'bank_account'
    const currency = String(doctor.currency || '').trim()
    if (method === 'mobile_money') {
      if (!doctor.mobile_money_operator || !doctor.mobile_money_number) {
        return 'Add your mobile money operator and mobile money number before requesting withdrawal.'
      }
      return null
    }
    if (!doctor.bank_code || !doctor.bank_account) {
      return 'Add your bank code and bank account number before requesting withdrawal.'
    }
    if (!currency) return 'Select your payout currency before requesting withdrawal.'
    return null
  }

  app.post('/api/doctors/:doctorId/withdraw', async (req, res) => {
    const { doctorId } = req.params
    const { tokens: requestedTokens } = req.body
    const ledger = await reconcileDoctorEarnings(doctorId)
    if (!ledger?.doctor) return res.status(404).json({ error: 'Doctor not found' })
    const payoutUpdates = normalizePayoutDetailsFromBody(req.body?.payoutDetails || req.body)
    const doctorForPayout = { ...ledger.doctor, ...payoutUpdates }
    if (Object.keys(payoutUpdates).length > 0) {
      const update = await updateAdaptive('doctors', payoutUpdates, (query) => query.eq('id', String(doctorId)))
      if (update.error) return res.status(500).json({ error: update.error.message })
      if (update.data) Object.assign(doctorForPayout, update.data)
    }
    const payoutValidation = validateDoctorPayoutDetails(doctorForPayout)
    if (payoutValidation) return res.status(400).json({ error: payoutValidation })

    const available = Number(ledger.earningsTokens) || 0
    const settings = await getServerSettings()
    const minTokens = settings.doctorMinimumWithdrawalUSD * settings.tokenToUSD

    let tokensToWithdraw = requestedTokens === undefined || requestedTokens === null ? available : Math.max(0, Math.floor(Number(requestedTokens) || 0))
    if (tokensToWithdraw <= 0) return res.status(400).json({ error: 'Valid token amount required' })
    if (tokensToWithdraw > available) return res.status(400).json({ error: 'Requested tokens exceed available balance' })
    if (tokensToWithdraw < minTokens) return res.status(400).json({ error: `Minimum withdrawal is ${minTokens} tokens ($${settings.doctorMinimumWithdrawalUSD})` })

    const reference = `kora-wd-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const payoutInsert = await insertAdaptive('payouts', {
      id: reference,
      doctor_id: String(doctorId),
      amount_tokens: tokensToWithdraw,
      amount_usd: tokensToWithdraw / settings.tokenToUSD,
      status: 'pending',
      reference,
      payout_method: doctorForPayout.payout_method || 'bank_account',
      currency: doctorForPayout.currency || 'USD',
      destination: {
        bank_code: doctorForPayout.bank_code || null,
        bank_account: doctorForPayout.bank_account || null,
        mobile_money_operator: doctorForPayout.mobile_money_operator || null,
        mobile_money_number: doctorForPayout.mobile_money_number || null,
      },
      created_at: new Date().toISOString()
    })
    if (payoutInsert.error) return res.status(500).json({ error: payoutInsert.error.message })

    await updateDoctorEarnings(String(doctorId), -tokensToWithdraw)

    res.json({
      message: KORA_SECRET_KEY
        ? `Withdrawal request for ${tokensToWithdraw} tokens has been queued for payout review.`
        : `Withdrawal request for ${tokensToWithdraw} tokens has been queued. Add KORA_SECRET_KEY on the server to enable live Kora payout processing.`,
      reference,
      tokensDebited: tokensToWithdraw,
      remainingTokens: available - tokensToWithdraw,
      amountUsd: tokensToWithdraw / settings.tokenToUSD,
      amountUSD: tokensToWithdraw / settings.tokenToUSD,
    })
  })

  app.get('/api/doctors/:doctorId/financials', async (req, res) => {
    const { doctorId } = req.params
    let ledger
    try {
      ledger = await reconcileDoctorEarnings(doctorId)
    } catch (error) {
      return res.status(500).json({ error: error.message })
    }
    if (!ledger?.doctor) return res.status(404).json({ error: 'Doctor not found' })

    const { data: payouts } = await supabase
      .from('payouts')
      .select('*')
      .eq('doctor_id', String(ledger.doctor.id || doctorId))
      .order('created_at', { ascending: false })
      .limit(50)

    const settings = await getServerSettings()
    const earningsTokens = Number(ledger.earningsTokens) || 0
    res.json({
      doctor: sanitizeDoctorForResponse(ledger.doctor),
      earningsTokens,
      earnings_tokens: earningsTokens,
      estimatedUsd: earningsTokens / settings.tokenToUSD,
      earnedTokens: ledger.earnedTokens,
      paidOutTokens: ledger.paidOutTokens,
      consultationCount: ledger.consultations?.length || 0,
      completedConsultationCount: (ledger.consultations || []).filter((item) => item.status === 'completed').length,
      doctorNgn: ledger.doctorNgn,
      settings: {
        tokenToUSD: settings.tokenToUSD,
        doctorMinimumWithdrawalUSD: settings.doctorMinimumWithdrawalUSD,
        minimumWithdrawalTokens: settings.doctorMinimumWithdrawalUSD * settings.tokenToUSD,
      },
      consultations: ledger.consultations || [],
      revenueSplits: ledger.revenueSplits || [],
      payouts: payouts || [],
    })
  })


}
