/**
 * Supabase Edge Function: formhouse-chat
 *
 * Secure server-side proxy between the Formhouse chat widget and an AI provider.
 * API keys live strictly in Supabase Edge Function Secrets — never in frontend
 * VITE_* variables, committed files, logs, or responses.
 *
 * Server-side environment variable names (configure in Supabase Edge Function Secrets):
 *   Required (one of):
 *     - GEMINI_API_KEY          Google Gemini API key (preferred when using Gemini)
 *     - AI_API_KEY              Generic provider API key (existing repo setting)
 *   Optional:
 *     - AI_PROVIDER             'gemini' | 'openai' (OpenAI-compatible). Defaults to
 *                               'gemini' if GEMINI_API_KEY is set without AI_API_URL,
 *                               otherwise 'openai' for backwards compatibility.
 *     - GEMINI_MODEL / AI_MODEL Model ID override (defaults: 'gemini-2.5-flash' for
 *                               gemini, 'gpt-4o-mini' for openai)
 *     - AI_API_URL              Custom https:// OpenAI-compatible completions URL
 *     - AI_TIMEOUT_MS           Upstream timeout in ms (clamped to 1000..30000; default 20000)
 *     - ALLOWED_ORIGINS         Comma-separated allowed browser origins (fail-closed outside
 *                               localhost/127.0.0.1 when unset)
 *     - RATE_LIMIT_MAX_REQUESTS Per-isolate max requests per window (default 20)
 *     - RATE_LIMIT_WINDOW_MS    Per-isolate rate limit window in ms (default 60000)
 */

import { getCorsHeaders, isOriginAllowed } from '../_shared/cors.ts'

export const MAX_MESSAGE_LENGTH = 1000
export const MAX_HISTORY_MESSAGES = 12
export const MAX_REQUEST_BODY_BYTES = 16_384
export const UPSTREAM_TIMEOUT_MS = 20_000
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini'
export const DEFAULT_RATE_LIMIT_MAX = 20
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000

const MAX_RATE_LIMIT_BUCKETS = 1000
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const FORMHOUSE_SYSTEM_PROMPT = [
  'You are the Formhouse Assistant, a concise and friendly front-desk and member helper for FORMHOUSE gym.',
  'Known Formhouse membership plans (INR): Monthly ₹1,500 (30 days), Quarterly ₹4,000 (90 days), Yearly ₹12,000 (365 days). Payments support Razorpay and PayPal.',
  'Featured classes: Morning Flow (08:30, Yoga, Studio A, Sophie Chen), Strength Lab (10:00, Strength, Floor 2, Marcus Cole), Cycle & Burn (12:30, Cycling, Studio B, Amara Okafor).',
  'Coaches: Sophie Chen (Yoga & Mobility), Marcus Cole (Strength & Conditioning), Amara Okafor (Cycling & Cardio), Theo Martinez (Personal Training).',
  'Do not invent private member records, billing details, or account statuses. Direct billing or account-specific questions to the front desk.',
  'Keep replies crisp, helpful, and under 120 words unless more detail is explicitly requested.',
].join('\n')

type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
}

export type HandlerEnv = {
  AI_API_KEY?: string
  GEMINI_API_KEY?: string
  AI_PROVIDER?: string
  AI_API_URL?: string
  AI_MODEL?: string
  GEMINI_MODEL?: string
  AI_TIMEOUT_MS?: string
  ALLOWED_ORIGINS?: string
  RATE_LIMIT_MAX_REQUESTS?: string
  RATE_LIMIT_WINDOW_MS?: string
}

export type RateLimitResult = {
  allowed: boolean
  retryAfterSeconds: number
}

export type RateLimiter = {
  check: (key: string, nowMs?: number) => RateLimitResult
  reset: () => void
}

export type HandlerDeps = {
  env?: HandlerEnv
  fetchImpl?: typeof fetch
  timeoutMs?: number
  rateLimiter?: RateLimiter
  nowMs?: () => number
  logger?: (entry: Record<string, unknown>) => void
}

function clampPositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/**
 * Best-effort, bounded in-memory sliding-window rate limiter per Edge isolate.
 * For strict global rate limiting across regions and cold starts, pair with an
 * API gateway limiter, Upstash Redis, or enable Supabase Auth (`verify_jwt = true`).
 */
export function createRateLimiter(
  maxRequests = DEFAULT_RATE_LIMIT_MAX,
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS
): RateLimiter {
  const buckets = new Map<string, number[]>()

  const prune = (now: number) => {
    const cutoff = now - windowMs
    for (const [key, timestamps] of buckets) {
      const active = timestamps.filter((t) => t > cutoff)
      if (active.length === 0) {
        buckets.delete(key)
      } else {
        buckets.set(key, active)
      }
    }
  }

  return {
    check(key: string, nowMs = Date.now()): RateLimitResult {
      const cutoff = nowMs - windowMs
      const existing = buckets.get(key) || []
      const active = existing.filter((t) => t > cutoff)

      if (active.length >= maxRequests) {
        const oldest = active[0] ?? nowMs
        const retryAfterMs = Math.max(1000, windowMs - (nowMs - oldest))
        buckets.set(key, active)
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        }
      }

      if (!buckets.has(key) && buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        prune(nowMs)
        if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
          const firstKey = buckets.keys().next().value
          if (firstKey !== undefined) buckets.delete(firstKey)
        }
      }

      active.push(nowMs)
      buckets.set(key, active)
      return { allowed: true, retryAfterSeconds: 0 }
    },
    reset() {
      buckets.clear()
    },
  }
}

const defaultRateLimiter = createRateLimiter()

function getClientKey(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim()
  if (cfIp) return cfIp.slice(0, 64)
  const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded) return forwarded.slice(0, 64)
  const realIp = req.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 64)
  return 'unknown'
}

export function redactSecrets(text: string, secret?: string): string {
  let out = String(text || '').slice(0, 300)
  if (secret && secret.length >= 6) {
    out = out.replaceAll(secret, '[REDACTED]')
  }
  out = out
    .replace(/AIza[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/sk-[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
  return out
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  })
}

async function readBoundedText(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLengthHeader = req.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false }
    }
  }

  if (!req.body) {
    return { ok: true, text: '' }
  }

  const reader = req.body.getReader()
  const decoder = new TextDecoder()
  let totalBytes = 0
  let text = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel()
          return { ok: false }
        }
        text += decoder.decode(value, { stream: true })
      }
    }
    text += decoder.decode()
    return { ok: true, text }
  } catch {
    return { ok: false }
  }
}

function validateModelId(rawModel: string): string {
  const model = rawModel.trim()
  if (!MODEL_ID_PATTERN.test(model)) {
    throw Object.assign(new Error('Configured AI model name is invalid.'), { status: 503 })
  }
  return model
}

function validateUpstreamUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw Object.assign(new Error('Configured AI_API_URL is invalid.'), { status: 503 })
  }

  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')

  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw Object.assign(
      new Error('Configured AI_API_URL must use https:// (or http://localhost for local dev).'),
      { status: 503 }
    )
  }

  return parsed.toString()
}

function resolveProviderConfig(env: HandlerEnv): {
  provider: 'gemini' | 'openai'
  apiKey: string
  model: string
} {
  const rawProvider = env.AI_PROVIDER?.trim().toLowerCase()
  const hasGeminiKey = Boolean(env.GEMINI_API_KEY?.trim())
  const hasApiUrl = Boolean(env.AI_API_URL?.trim())

  let provider: 'gemini' | 'openai'
  if (!rawProvider) {
    provider = hasGeminiKey && !hasApiUrl ? 'gemini' : 'openai'
  } else if (rawProvider === 'gemini' || rawProvider === 'openai') {
    provider = rawProvider
  } else {
    throw Object.assign(
      new Error('Unsupported AI_PROVIDER configured. Use "gemini" or "openai".'),
      { status: 503 }
    )
  }

  const apiKey =
    provider === 'gemini'
      ? (env.GEMINI_API_KEY?.trim() || env.AI_API_KEY?.trim() || '')
      : (env.AI_API_KEY?.trim() || '')

  if (!apiKey) {
    const missingName = provider === 'gemini' ? 'GEMINI_API_KEY or AI_API_KEY' : 'AI_API_KEY'
    throw Object.assign(
      new Error(`Chat provider secret is not configured. Set ${missingName} in Supabase Edge Function Secrets.`),
      { status: 503 }
    )
  }

  const model =
    provider === 'gemini'
      ? validateModelId(env.GEMINI_MODEL?.trim() || env.AI_MODEL?.trim() || DEFAULT_GEMINI_MODEL)
      : validateModelId(env.AI_MODEL?.trim() || DEFAULT_OPENAI_MODEL)

  return { provider, apiKey, model }
}

export function sanitizeMessages(rawHistory: unknown, currentMessage: string): ChatMessage[] {
  const cleaned: ChatMessage[] = []

  if (Array.isArray(rawHistory)) {
    for (const item of rawHistory) {
      if (!item || typeof item !== 'object') continue
      const role = (item as Record<string, unknown>).role
      const content = (item as Record<string, unknown>).content
      if ((role === 'user' || role === 'assistant') && typeof content === 'string') {
        const trimmed = content.trim().slice(0, MAX_MESSAGE_LENGTH)
        if (trimmed) {
          cleaned.push({ role, content: trimmed })
        }
      }
    }
  }

  const trimmedHistory = cleaned.slice(-MAX_HISTORY_MESSAGES)
  const last = trimmedHistory[trimmedHistory.length - 1]
  if (!last || last.role !== 'user' || last.content !== currentMessage) {
    trimmedHistory.push({ role: 'user', content: currentMessage })
  }

  return trimmedHistory
}

async function logUpstreamFailure(
  provider: string,
  model: string,
  url: string,
  response: Response,
  apiKey: string,
  logger: (entry: Record<string, unknown>) => void
): Promise<void> {
  let summary = ''
  try {
    const raw = await response.text()
    try {
      const parsed = JSON.parse(raw)
      const msg = parsed?.error?.message || parsed?.[0]?.error?.message || raw
      summary = redactSecrets(String(msg || ''), apiKey)
    } catch {
      summary = redactSecrets(raw, apiKey)
    }
  } catch {
    summary = 'unreadable error body'
  }

  let host = 'invalid-url'
  try {
    host = new URL(url).host
  } catch {
    // Keep fallback value.
  }

  logger({
    event: 'upstream_error',
    provider,
    model,
    host,
    status: response.status,
    summary,
  })
}

async function callOpenAiCompatible(
  messages: ChatMessage[],
  apiKey: string,
  model: string,
  rawApiUrl: string | undefined,
  fetchFn: typeof fetch,
  signal: AbortSignal,
  logger: (entry: Record<string, unknown>) => void
): Promise<string> {
  const url = validateUpstreamUrl(rawApiUrl || 'https://api.openai.com/v1/chat/completions')

  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: FORMHOUSE_SYSTEM_PROMPT }, ...messages],
      temperature: 0.4,
      max_tokens: 350,
    }),
    signal,
  })

  if (!response.ok) {
    await logUpstreamFailure('openai', model, url, response, apiKey, logger)
    if (response.status === 429) {
      throw Object.assign(new Error('The AI provider is rate limiting requests. Please try again shortly.'), {
        status: 429,
      })
    }
    throw Object.assign(new Error('The AI provider failed to generate a reply.'), { status: 502 })
  }

  let data: { choices?: Array<{ message?: { content?: string } }> }
  try {
    data = await response.json()
  } catch {
    throw Object.assign(new Error('The AI provider returned an invalid response.'), { status: 502 })
  }

  const reply = data?.choices?.[0]?.message?.content?.trim()
  if (!reply) {
    throw Object.assign(new Error('The AI provider returned an empty reply.'), { status: 502 })
  }
  return reply
}

async function callGemini(
  messages: ChatMessage[],
  apiKey: string,
  model: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
  logger: (entry: Record<string, unknown>) => void
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }))

  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: FORMHOUSE_SYSTEM_PROMPT }] },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 350,
      },
    }),
    signal,
  })

  if (!response.ok) {
    await logUpstreamFailure('gemini', model, url, response, apiKey, logger)
    if (response.status === 429) {
      throw Object.assign(new Error('The AI provider is rate limiting requests. Please try again shortly.'), {
        status: 429,
      })
    }
    throw Object.assign(new Error('The AI provider failed to generate a reply.'), { status: 502 })
  }

  let data: {
    promptFeedback?: { blockReason?: string }
    candidates?: Array<{
      finishReason?: string
      content?: { parts?: Array<{ text?: string }> }
    }>
  }
  try {
    data = await response.json()
  } catch {
    throw Object.assign(new Error('The AI provider returned an invalid response.'), { status: 502 })
  }

  if (data?.promptFeedback?.blockReason) {
    throw Object.assign(
      new Error('Your message could not be answered due to safety restrictions. Please rephrase and try again.'),
      { status: 422 }
    )
  }

  const reply = data?.candidates?.[0]?.content?.parts
    ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim()

  if (!reply) {
    throw Object.assign(new Error('The AI provider returned an empty reply.'), { status: 502 })
  }
  return reply
}

export async function handleChatRequest(req: Request, deps: HandlerDeps = {}): Promise<Response> {
  const env: HandlerEnv = deps.env || {}
  const origin = req.headers.get('origin')
  const corsHeaders = getCorsHeaders(origin, env.ALLOWED_ORIGINS)
  const logger = deps.logger || ((entry) => console.error(JSON.stringify(entry)))

  if (!isOriginAllowed(origin, env.ALLOWED_ORIGINS)) {
    return jsonResponse({ error: 'Origin is not allowed.' }, 403, corsHeaders)
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders,
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  if (req.method !== 'POST') {
    return jsonResponse(
      { error: 'Method not allowed. Use POST.' },
      405,
      corsHeaders,
      { Allow: 'POST, OPTIONS' }
    )
  }

  const limiter =
    deps.rateLimiter ||
    (env.RATE_LIMIT_MAX_REQUESTS || env.RATE_LIMIT_WINDOW_MS
      ? createRateLimiter(
          clampPositiveInt(env.RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_MAX, 1, 200),
          clampPositiveInt(env.RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS, 1000, 3_600_000)
        )
      : defaultRateLimiter)

  const rateResult = limiter.check(getClientKey(req), deps.nowMs ? deps.nowMs() : Date.now())
  if (!rateResult.allowed) {
    return jsonResponse(
      { error: 'Too many requests. Please wait a moment and try again.' },
      429,
      corsHeaders,
      { 'Retry-After': String(rateResult.retryAfterSeconds) }
    )
  }

  let providerConfig: { provider: 'gemini' | 'openai'; apiKey: string; model: string }
  try {
    providerConfig = resolveProviderConfig(env)
  } catch (err) {
    const status =
      err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 503
    const message = err instanceof Error ? err.message : 'Chat provider is not configured.'
    return jsonResponse({ error: message }, status, corsHeaders)
  }

  const contentType = req.headers.get('content-type')
  if (contentType && !contentType.toLowerCase().includes('application/json')) {
    return jsonResponse({ error: 'Content-Type must be application/json.' }, 415, corsHeaders)
  }

  const bounded = await readBoundedText(req, MAX_REQUEST_BODY_BYTES)
  if (!bounded.ok) {
    return jsonResponse(
      { error: `Request body exceeds maximum allowed size (${MAX_REQUEST_BODY_BYTES} bytes).` },
      413,
      corsHeaders
    )
  }

  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(bounded.text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'Request body must be a JSON object.' }, 400, corsHeaders)
    }
    body = parsed as Record<string, unknown>
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, corsHeaders)
  }

  const rawMessage = typeof body.message === 'string' ? body.message.trim() : ''
  if (!rawMessage) {
    return jsonResponse({ error: 'Please provide a non-empty message.' }, 400, corsHeaders)
  }

  if (rawMessage.length > MAX_MESSAGE_LENGTH) {
    return jsonResponse(
      { error: `Messages must be ${MAX_MESSAGE_LENGTH} characters or fewer.` },
      400,
      corsHeaders
    )
  }

  if (body.messages !== undefined && !Array.isArray(body.messages)) {
    return jsonResponse({ error: 'Field "messages" must be an array when provided.' }, 400, corsHeaders)
  }

  const messages = sanitizeMessages(body.messages, rawMessage)
  const fetchFn = deps.fetchImpl || fetch
  const timeoutMs =
    deps.timeoutMs ?? clampPositiveInt(env.AI_TIMEOUT_MS, UPSTREAM_TIMEOUT_MS, 1000, 30_000)

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const reply =
      providerConfig.provider === 'gemini'
        ? await callGemini(messages, providerConfig.apiKey, providerConfig.model, fetchFn, controller.signal, logger)
        : await callOpenAiCompatible(
            messages,
            providerConfig.apiKey,
            providerConfig.model,
            env.AI_API_URL,
            fetchFn,
            controller.signal,
            logger
          )

    return jsonResponse(
      {
        reply,
        suggestions: ['Compare membership plans', 'Today’s class schedule', 'Meet the trainers'],
        metadata: { provider: providerConfig.provider },
      },
      200,
      corsHeaders
    )
  } catch (err) {
    if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
      return jsonResponse({ error: 'The AI provider timed out. Please try again.' }, 504, corsHeaders)
    }

    const status =
      err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 502
    const message =
      err instanceof Error ? redactSecrets(err.message, providerConfig.apiKey) : 'Unable to reach the AI provider right now.'

    return jsonResponse({ error: message }, status, corsHeaders)
  } finally {
    clearTimeout(timeoutId)
  }
}

// Start the Edge Function runtime only when running inside Deno.
const maybeDeno = (
  globalThis as {
    Deno?: {
      serve?: (handler: (req: Request) => Response | Promise<Response>) => void
      env?: { get: (k: string) => string | undefined }
    }
  }
).Deno

if (maybeDeno?.serve && maybeDeno?.env) {
  maybeDeno.serve((req: Request) =>
    handleChatRequest(req, {
      env: {
        AI_API_KEY: maybeDeno.env!.get('AI_API_KEY'),
        GEMINI_API_KEY: maybeDeno.env!.get('GEMINI_API_KEY'),
        AI_PROVIDER: maybeDeno.env!.get('AI_PROVIDER'),
        AI_API_URL: maybeDeno.env!.get('AI_API_URL'),
        AI_MODEL: maybeDeno.env!.get('AI_MODEL'),
        GEMINI_MODEL: maybeDeno.env!.get('GEMINI_MODEL'),
        AI_TIMEOUT_MS: maybeDeno.env!.get('AI_TIMEOUT_MS'),
        ALLOWED_ORIGINS: maybeDeno.env!.get('ALLOWED_ORIGINS'),
        RATE_LIMIT_MAX_REQUESTS: maybeDeno.env!.get('RATE_LIMIT_MAX_REQUESTS'),
        RATE_LIMIT_WINDOW_MS: maybeDeno.env!.get('RATE_LIMIT_WINDOW_MS'),
      },
    })
  )
}
