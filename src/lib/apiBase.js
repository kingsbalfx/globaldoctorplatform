function normalizeApiBase(rawValue) {
  const value = String(rawValue || '').trim()
  if (!value) return ''

  try {
    const url = new URL(value.startsWith('http') ? value : `https://${value}`)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.origin
  } catch {
    return ''
  }
}

let apiBase = ''

if (typeof window !== 'undefined' && import.meta.env.PROD && window.location.origin) {
  apiBase = window.location.origin
} else {
  // Development stays on the current origin unless a local API origin is set.
  // Never silently send a local build to the production telehealth API.
  apiBase = normalizeApiBase(import.meta.env.VITE_API_BASE)
    || (typeof window !== 'undefined' ? window.location.origin : '')
}

export const API_BASE = String(apiBase || '').replace(/\/+$/, '')
