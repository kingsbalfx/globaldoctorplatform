import { useState, useEffect } from 'react'
import { apiFetch, readApiJson } from '../lib/apiFetch'
import { useError } from '../components/ErrorHandler'

function TokenManager({ patient, onTokensUpdated }) {
  const { addError } = useError()
  const [tokens, setTokens] = useState(0)
  const [subscription, setSubscription] = useState(null)
  const [showPurchase, setShowPurchase] = useState(false)
  const [purchaseUSD, setPurchaseUSD] = useState(10)
  const [minimumPurchaseUSD, setMinimumPurchaseUSD] = useState(10)
  const [purchaseRates, setPurchaseRates] = useState({ first: 10, repeat: 7.5 })
  const [subscriptionPlans, setSubscriptionPlans] = useState({
    monthly: { priceUSD: 50, tokensIncluded: 500, durationDays: 30 },
    yearly: { priceUSD: 500, tokensIncluded: 6000, durationDays: 365 },
  })
  const [loading, setLoading] = useState(false)
  const [hasPurchasedBefore, setHasPurchasedBefore] = useState(false)
  const [pendingPurchase, setPendingPurchase] = useState(null)

  useEffect(() => {
    if (patient) {
      fetchTokenBalance()
      fetchSubscription()
      fetchSettings()
    }
  }, [patient])

  const fetchSettings = async () => {
    try {
      const response = await apiFetch(`/api/settings`)
      if (response.ok) {
        const data = await readApiJson(response)
        const settings = data.settings || {}
        setMinimumPurchaseUSD(Number(settings.patientMinimumDepositUSD) || 10)
        setPurchaseUSD((current) => Math.max(Number(current) || 0, Number(settings.patientMinimumDepositUSD) || 10))
        setPurchaseRates({
          first: Number(settings.tokenPerUSDFirstPurchase) || 10,
          repeat: Number(settings.tokenPerUSDRepeatPurchase) || 7.5,
        })
        if (data.subscriptionPlans?.monthly && data.subscriptionPlans?.yearly) {
          setSubscriptionPlans(data.subscriptionPlans)
        }
      }
    } catch (error) {
      console.error('Failed to fetch settings:', error)
    }
  }

  const fetchTokenBalance = async () => {
    try {
      const response = await apiFetch(`/api/patients/${patient.id}/tokens`, {
        headers: { 'x-session-proof': patient.session_proof || '' },
      })
      if (response.ok) {
        const data = await readApiJson(response)
        setTokens(data.tokens || 0)
        const historyRes = await apiFetch(`/api/patients/${patient.id}/tokens/history`, {
          headers: { 'x-session-proof': patient.session_proof || '' },
        }).catch(() => null)
        if (historyRes?.ok) {
          const historyData = await readApiJson(historyRes)
          setHasPurchasedBefore(historyData.hasPurchasedBefore ?? (historyData.transactions || []).some(t => (t.transaction_type || t.type) === 'purchase'))
        }
        onTokensUpdated?.(data.tokens || 0)
      }
    } catch (error) {
      console.error('Failed to fetch tokens:', error)
    }
  }

  const fetchSubscription = async () => {
    try {
      const response = await apiFetch(`/api/patients/${patient.id}/subscription`, {
        headers: { 'x-session-proof': patient.session_proof || '' },
      })
      if (response.ok) {
        const data = await readApiJson(response)
        setSubscription(data.subscription)
      }
    } catch (error) {
      console.error('Failed to fetch subscription:', error)
    }
  }

  const handlePurchaseTokens = async () => {
    setLoading(true)
    try {
      const amountUSD = Number(purchaseUSD)
      if (!Number.isInteger(amountUSD) || amountUSD < minimumPurchaseUSD || amountUSD > 10000) {
        throw new Error(`Enter a whole USD amount from $${minimumPurchaseUSD} to $10,000.`)
      }
      const response = await apiFetch(`/api/patients/${patient.id}/tokens/purchase/initialize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-proof': patient.session_proof || '' },
        body: JSON.stringify({
          amountUSD,
          email: patient.email,
          name: patient.name,
        }),
      })

      if (!response.ok) {
        const error = await readApiJson(response)
        const details = typeof error.details === 'string'
          ? error.details
          : error.details?.message || error.details?.error || error.details?.data?.message || ''
        throw new Error([error.error || 'Payment initialization failed', details].filter(Boolean).join(': '))
      }

      const result = await readApiJson(response)
      const checkoutUrl = String(result.checkout_url || '')
      const checkoutHost = checkoutUrl ? new URL(checkoutUrl, window.location.origin).host : ''
      const isApiUrl = checkoutUrl.includes('/api/')

      setPendingPurchase({
        reference: result.reference,
        tokensExpected: result.tokensExpected,
        amountUSD: result.amountUSD,
        koraAmount: result.koraAmount,
        currency: result.currency,
        checkoutUrl: isApiUrl ? '' : checkoutUrl,
      })

      if (checkoutUrl && !isApiUrl && checkoutHost) window.location.assign(checkoutUrl)
    } catch (error) {
      addError('Payment failed: ' + error.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  const confirmPurchase = async () => {
    if (!pendingPurchase?.reference) return
    try {
      setLoading(true)
      const response = await apiFetch(`/api/payments/kora/verify/${encodeURIComponent(pendingPurchase.reference)}`, {
        headers: { 'x-actor-type': 'patient', 'x-actor-id': patient.id, 'x-session-proof': patient.session_proof || '' },
      })
      const data = await readApiJson(response)
      if (!response.ok) throw new Error(data.error || 'Failed to verify payment')

      if (data.status !== 'success') {
        addError(`Payment status: ${data.status || 'pending'}. Please retry in a moment.`, 'warning')
        return
      }

      await fetchTokenBalance()
      await fetchSubscription()
      setPendingPurchase(null)
      setShowPurchase(false)
      addError('Tokens credited successfully.', 'success')
    } catch (error) {
      addError(error.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  const handleSubscribe = async (plan) => {
    setLoading(true)
    try {
      const subscriptionData = {
        plan,
        patientId: patient.id,
      }

      const response = await apiFetch(`/api/subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-proof': patient.session_proof || '' },
        body: JSON.stringify(subscriptionData),
      })

      if (!response.ok) {
        const error = await readApiJson(response)
        const details = typeof error.details === 'string'
          ? error.details
          : error.details?.message || error.details?.error || error.details?.data?.message || ''
        throw new Error([error.error || 'Subscription payment failed', details].filter(Boolean).join(': '))
      }

      const result = await readApiJson(response)
      const checkoutUrl = String(result.checkout_url || '')
      const checkoutHost = checkoutUrl ? new URL(checkoutUrl, window.location.origin).host : ''
      const isApiUrl = checkoutUrl.includes('/api/')

      setPendingPurchase({
        reference: result.reference,
        plan,
        tokensExpected: result.tokensExpected || result.tokensIncluded || subscriptionPlans[plan]?.tokensIncluded,
        amountUSD: result.amountUSD,
        koraAmount: result.koraAmount,
        currency: result.currency,
        checkoutUrl: isApiUrl ? '' : checkoutUrl,
      })
      setShowPurchase(true)
      addError(`Kora checkout opened for ${plan}. Tokens will be credited after payment verification.`, 'success')
      if (checkoutUrl && !isApiUrl && checkoutHost) window.location.assign(checkoutUrl)
    } catch (error) {
      addError('Subscription failed: ' + error.message, 'error')
    } finally {
      setLoading(false)
    }
  }

  const getTokenStatus = () => {
    if (tokens >= 500) return { status: 'excellent', color: 'text-green-600', bg: 'bg-green-100' }
    if (tokens >= 200) return { status: 'good', color: 'text-blue-600', bg: 'bg-blue-100' }
    if (tokens >= 50) return { status: 'low', color: 'text-yellow-600', bg: 'bg-yellow-100' }
    return { status: 'critical', color: 'text-red-600', bg: 'bg-red-100' }
  }

  const tokenStatus = getTokenStatus()
  const purchasePresets = [...new Set([
    minimumPurchaseUSD,
    Math.max(minimumPurchaseUSD, 20),
    Math.max(minimumPurchaseUSD, 50),
  ].filter((amount) => Number.isInteger(amount) && amount <= 10000))]

  return (
    <div className="bg-white rounded-3xl shadow-xl p-6">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-semibold text-slate-900">Token Balance</h2>
        <button
          type="button"
          onClick={() => setShowPurchase(true)}
          className="bg-brand-700 text-white px-4 py-2 rounded-2xl text-sm font-semibold hover:bg-brand-600 transition"
        >
          Buy Tokens
        </button>
      </div>

      <div className="text-center mb-6">
        <div className={`inline-flex items-center px-4 py-2 rounded-2xl ${tokenStatus.bg}`}>
          <span className={`text-2xl font-bold ${tokenStatus.color}`}>{Number(tokens || 0).toFixed(2)}</span>
          <span className={`ml-2 text-sm font-medium ${tokenStatus.color}`}>tokens</span>
        </div>
        <p className="text-sm text-slate-600 mt-2 capitalize">{tokenStatus.status} balance</p>
      </div>

      {subscription && (
        <div className="bg-slate-50 rounded-2xl p-4 mb-6">
          <h3 className="font-semibold text-slate-900 mb-2">Active Prepaid Plan</h3>
          <div className="flex justify-between items-center">
            <span className="text-slate-600 capitalize">{subscription.plan} Plan</span>
            <span className="text-sm text-slate-500">
              Expires: {new Date(subscription.expiresAt).toLocaleDateString()}
            </span>
          </div>
        </div>
      )}

      <div className="space-y-4">
        <h3 className="font-semibold text-slate-900">Prepaid Plans</h3>
        <div className="grid md:grid-cols-3 gap-4">
          <div className="border border-slate-200 rounded-2xl p-4 hover:border-brand-300 transition">
            <h4 className="font-semibold text-slate-900">Pay-per-Use</h4>
            <p className="text-sm text-slate-600 mt-1">One-time token purchase. Minimum ${minimumPurchaseUSD}; maximum $10,000.</p>
            <input
              type="number"
              min={minimumPurchaseUSD}
              max="10000"
              step="1"
              value={purchaseUSD}
              onChange={(event) => setPurchaseUSD(event.target.value)}
              className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-500"
            />
            <p className="text-lg font-bold text-brand-700 mt-2">
              ${Number(purchaseUSD) || minimumPurchaseUSD} · approximately {Math.round((Number(purchaseUSD) || minimumPurchaseUSD) * (hasPurchasedBefore ? purchaseRates.repeat : purchaseRates.first))} tokens
            </p>
            <button
              type="button"
              onClick={handlePurchaseTokens}
              disabled={loading}
              className="w-full mt-3 bg-slate-100 text-slate-700 py-2 px-4 rounded-2xl text-sm font-semibold hover:bg-slate-200 transition disabled:opacity-50"
            >
              Buy tokens
            </button>
          </div>

          <div className="border border-slate-200 rounded-2xl p-4 hover:border-brand-300 transition">
            <h4 className="font-semibold text-slate-900">Monthly</h4>
            <p className="text-sm text-slate-600 mt-1">{subscriptionPlans.monthly.tokensIncluded} tokens for {subscriptionPlans.monthly.durationDays} days. One-time payment; renew manually.</p>
            <p className="text-lg font-bold text-brand-700 mt-2">${subscriptionPlans.monthly.priceUSD}</p>
            <button
              type="button"
              onClick={() => handleSubscribe('monthly')}
              disabled={loading || Boolean(subscription)}
              className="w-full mt-3 bg-brand-700 text-white py-2 px-4 rounded-2xl text-sm font-semibold hover:bg-brand-600 transition disabled:opacity-50"
            >
              {subscription ? 'Plan active' : 'Buy monthly plan'}
            </button>
          </div>

          <div className="border border-slate-200 rounded-2xl p-4 hover:border-brand-300 transition">
            <h4 className="font-semibold text-slate-900">Yearly</h4>
            <p className="text-sm text-slate-600 mt-1">{subscriptionPlans.yearly.tokensIncluded} tokens for {subscriptionPlans.yearly.durationDays} days. One-time payment; renew manually.</p>
            <p className="text-lg font-bold text-brand-700 mt-2">${subscriptionPlans.yearly.priceUSD}</p>
            <button
              type="button"
              onClick={() => handleSubscribe('yearly')}
              disabled={loading || Boolean(subscription)}
              className="w-full mt-3 bg-green-600 text-white py-2 px-4 rounded-2xl text-sm font-semibold hover:bg-green-700 transition disabled:opacity-50"
            >
              {subscription ? 'Plan active' : 'Buy yearly plan'}
            </button>
          </div>
        </div>
      </div>

      {showPurchase && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md">
            <h3 className="text-xl font-semibold text-slate-900 mb-4">{pendingPurchase?.plan ? 'Prepaid plan payment' : 'Buy Tokens'}</h3>

            <div className="space-y-4">
              {pendingPurchase ? (
                <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200">
                  <p className="text-sm text-slate-700 font-semibold">Payment started</p>
                  <p className="text-xs text-slate-500 mt-1">Reference: {pendingPurchase.reference}</p>
                  <p className="text-xs text-slate-500 mt-1">Expected tokens: {pendingPurchase.tokensExpected}</p>
                  {Number.isFinite(Number(pendingPurchase.amountUSD)) && (
                    <p className="text-xs text-slate-700 mt-2 font-semibold">
                      ${Number(pendingPurchase.amountUSD).toFixed(2)} USD
                      {pendingPurchase.currency && Number.isFinite(Number(pendingPurchase.koraAmount))
                        ? ` · ${Number(pendingPurchase.koraAmount).toLocaleString()} ${pendingPurchase.currency}`
                        : ''}
                    </p>
                  )}
                  <div className="flex gap-3 mt-4">
                    <button
                      type="button"
                      onClick={() => pendingPurchase.checkoutUrl && window.open(pendingPurchase.checkoutUrl, '_blank', 'noopener,noreferrer')}
                      className="flex-1 bg-slate-100 text-slate-700 py-3 px-4 rounded-2xl font-semibold hover:bg-slate-200 transition"
                    >
                      Open Checkout
                    </button>
                    <button
                      type="button"
                      onClick={confirmPurchase}
                      disabled={loading}
                      className="flex-1 bg-brand-700 text-white py-3 px-4 rounded-2xl font-semibold hover:bg-brand-600 transition disabled:opacity-50"
                    >
                      {loading ? 'Checking...' : 'I have paid'}
                    </button>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-3">
                    Tokens are credited after payment verification.
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">
                      Select Deposit Amount (USD)
                    </label>
                    <div className="grid grid-cols-3 gap-3">
                      {purchasePresets.map(usd => (
                        <button
                          type="button"
                          key={usd}
                          onClick={() => setPurchaseUSD(usd)}
                          className={`p-3 rounded-2xl text-sm font-medium transition ${
                            purchaseUSD === usd
                              ? 'bg-brand-700 text-white'
                              : 'bg-slate-100 text-slate-900 hover:bg-slate-200'
                          }`}
                        >
                          ${usd}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min={minimumPurchaseUSD}
                      step="1"
                      value={purchaseUSD}
                      onChange={(event) => setPurchaseUSD(event.target.value)}
                      className="mt-3 w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm outline-none focus:border-brand-500"
                      placeholder={`Enter an amount from $${minimumPurchaseUSD} to $10,000`}
                    />
                  </div>

                  <div className="bg-slate-50 rounded-2xl p-4">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-600">You will receive:</span>
                      <span className="font-semibold text-slate-900">
                        {Math.round(Math.max(minimumPurchaseUSD, Number(purchaseUSD) || minimumPurchaseUSD) * (hasPurchasedBefore ? purchaseRates.repeat : purchaseRates.first))} tokens
                      </span>
                    </div>
                    <div className="flex justify-between items-center mt-2">
                      <span className="text-slate-600">Price:</span>
                      <span className="font-semibold text-brand-700">${Math.max(minimumPurchaseUSD, Number(purchaseUSD) || minimumPurchaseUSD).toFixed(2)}</span>
                    </div>
                    <p className="text-[10px] text-slate-400 mt-2 italic">
                      {hasPurchasedBefore ? `Repurchase rate: $1 = ${purchaseRates.repeat} tokens` : `First-time rate: $1 = ${purchaseRates.first} tokens`}
                    </p>
                  </div>

                  <div className="flex space-x-3">
                    <button
                      type="button"
                      onClick={() => {
                        setPendingPurchase(null)
                        setShowPurchase(false)
                      }}
                      className="flex-1 bg-slate-100 text-slate-700 py-3 px-4 rounded-2xl font-semibold hover:bg-slate-200 transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handlePurchaseTokens}
                      disabled={loading}
                      className="flex-1 bg-brand-700 text-white py-3 px-4 rounded-2xl font-semibold hover:bg-brand-600 transition disabled:opacity-50"
                    >
                      {loading ? 'Processing...' : 'Pay with Kora'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default TokenManager
