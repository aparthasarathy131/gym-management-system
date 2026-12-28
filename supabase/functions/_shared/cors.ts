/**
 * Reusable CORS helper for Supabase Edge Functions.
 * Configure ALLOWED_ORIGINS as a comma-separated secret, e.g.:
 *   supabase secrets set ALLOWED_ORIGINS="https://gym-management-system.vercel.app,http://localhost:4173"
 */

const DEFAULT_ALLOW_METHODS = 'POST, OPTIONS'
const DEFAULT_ALLOW_HEADERS = 'authorization, x-client-info, apikey, content-type, x-client-app'

export function parseAllowedOrigins(raw: string | undefined | null): string[] {
  if (!raw || typeof raw !== 'string') return []
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean)
}

export function getCorsHeaders(
  requestOrigin: string | null,
  allowedOriginsRaw?: string | null
): Record<string, string> {
  const allowed = parseAllowedOrigins(allowedOriginsRaw)
  const normalizedOrigin = requestOrigin ? requestOrigin.trim().replace(/\/+$/, '') : ''

  let allowOrigin = ''
  if (allowed.includes('*')) {
    allowOrigin = '*'
  } else if (normalizedOrigin && allowed.includes(normalizedOrigin)) {
    allowOrigin = normalizedOrigin
  } else if (allowed.length === 0 && normalizedOrigin) {
    // Development fallback only when ALLOWED_ORIGINS is not configured.
    // Set ALLOWED_ORIGINS in production so only trusted origins are accepted.
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalizedOrigin)) {
      allowOrigin = normalizedOrigin
    }
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': DEFAULT_ALLOW_METHODS,
    'Access-Control-Allow-Headers': DEFAULT_ALLOW_HEADERS,
    Vary: 'Origin',
  }

  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin
  }

  return headers
}

export function isOriginAllowed(
  requestOrigin: string | null,
  allowedOriginsRaw?: string | null
): boolean {
  if (!requestOrigin) return true // Non-browser clients (curl, server-to-server)
  const headers = getCorsHeaders(requestOrigin, allowedOriginsRaw)
  return Boolean(headers['Access-Control-Allow-Origin'])
}
