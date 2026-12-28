/**
 * Provider-ready chat request client for the FORMHOUSE chat widget.
 *
 * SECURITY: Never put AI provider API keys (OpenAI, Anthropic, Gemini, etc.)
 * or Supabase service_role keys in frontend code. Configure `endpoint` to point
 * at your own authenticated/rate-limited backend proxy or Edge Function.
 */

export const CHAT_WIDGET_VERSION = '1.0.0'
export const DEFAULT_TIMEOUT_MS = 15000
export const MAX_MESSAGE_LENGTH = 1000
export const MAX_HISTORY_MESSAGES = 20

export const DEFAULT_GREETING =
  'Welcome to Formhouse. Ask me about membership plans, today’s classes, coaching team, or check-ins.'

export const DEFAULT_SUGGESTED_PROMPTS = [
  'Compare membership plans',
  'Today’s class schedule',
  'Meet the trainers',
  'Quick check-in help',
]

const FORBIDDEN_HEADER_NAMES = new Set([
  'x-api-key',
  'x-openai-api-key',
  'anthropic-api-key',
  'x-goog-api-key',
])

const PROVIDER_SECRET_PREFIXES = ['sk-', 'sk-ant-', 'AIza', 'xoxb-']

export class ChatRequestError extends Error {
  /**
   * @param {string} message User-safe error description.
   * @param {{ code?: string, status?: number | null, retryable?: boolean, cause?: unknown }} [options]
   */
  constructor(message, options = {}) {
    super(message)
    this.name = 'ChatRequestError'
    this.code = options.code || 'REQUEST_FAILED'
    this.status = typeof options.status === 'number' ? options.status : null
    this.retryable = Boolean(options.retryable)
    if (options.cause !== undefined) {
      this.cause = options.cause
    }
  }
}

/**
 * Safely reads Vite environment variable when bundled with Vite,
 * without throwing in plain browsers or Node.js.
 * @returns {string}
 */
export function getEnvChatEndpoint() {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && typeof import.meta.env.VITE_CHAT_API_URL === 'string') {
      return import.meta.env.VITE_CHAT_API_URL.trim()
    }
  } catch {
    // Ignore environments where import.meta.env is unavailable.
  }

  try {
    if (typeof globalThis !== 'undefined' && globalThis.__FORMHOUSE_CHAT_CONFIG__) {
      const configured = globalThis.__FORMHOUSE_CHAT_CONFIG__.endpoint
      if (typeof configured === 'string') return configured.trim()
    }
  } catch {
    // Ignore global access errors.
  }

  return ''
}

/**
 * Validates that an endpoint is a safe relative path or http(s) URL.
 * @param {string} endpoint
 * @returns {string}
 */
export function validateEndpoint(endpoint) {
  const trimmed = typeof endpoint === 'string' ? endpoint.trim() : ''
  if (!trimmed) return ''

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed
  }

  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ChatRequestError('The chat endpoint URL is invalid.', {
      code: 'INVALID_ENDPOINT',
      retryable: false,
    })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ChatRequestError('The chat endpoint must use http://, https://, or a relative path.', {
      code: 'INVALID_ENDPOINT',
      retryable: false,
    })
  }

  return trimmed
}

/**
 * Resolves the effective mode ('demo' | 'live') and endpoint.
 * @param {{ endpoint?: string, mode?: 'auto' | 'demo' | 'live' }} [options]
 * @returns {{ mode: 'demo' | 'live', endpoint: string }}
 */
export function resolveChatConfig(options = {}) {
  const requestedMode = options.mode || 'auto'
  const rawEndpoint =
    typeof options.endpoint === 'string' ? options.endpoint.trim() : getEnvChatEndpoint()

  if (requestedMode === 'demo') {
    return { mode: 'demo', endpoint: rawEndpoint }
  }

  const endpoint = validateEndpoint(rawEndpoint)

  if (requestedMode === 'live' && !endpoint) {
    throw new ChatRequestError(
      'No backend chat endpoint is configured. Set VITE_CHAT_API_URL or pass an endpoint prop.',
      { code: 'MISSING_ENDPOINT', retryable: false }
    )
  }

  if (!endpoint) {
    return { mode: 'demo', endpoint: '' }
  }

  return { mode: 'live', endpoint }
}

/**
 * Guards against accidentally forwarding provider API keys from browser code.
 * @param {Record<string, string>} [headers]
 * @returns {Record<string, string>}
 */
function sanitizeHeaders(headers = {}) {
  /** @type {Record<string, string>} */
  const safe = { 'Content-Type': 'application/json' }
  if (!headers || typeof headers !== 'object') return safe

  for (const [key, value] of Object.entries(headers)) {
    if (typeof value !== 'string') continue
    const lowerKey = key.toLowerCase().trim()

    if (FORBIDDEN_HEADER_NAMES.has(lowerKey)) {
      throw new ChatRequestError(
        `Header "${key}" is blocked in frontend code. Keep AI provider keys on your backend.`,
        { code: 'FORBIDDEN_CLIENT_HEADER', retryable: false }
      )
    }

    if (lowerKey === 'authorization') {
      const token = value.replace(/^Bearer\s+/i, '').trim()
      if (PROVIDER_SECRET_PREFIXES.some((prefix) => token.startsWith(prefix))) {
        throw new ChatRequestError(
          'Provider API keys must never be sent from the browser. Proxy requests through your backend.',
          { code: 'FORBIDDEN_CLIENT_SECRET', retryable: false }
        )
      }
    }

    safe[key] = value
  }

  return safe
}

/**
 * Normalizes conversation history before sending to a backend endpoint.
 * @param {Array<{ role?: string, content?: string }>} [history]
 * @param {number} [limit]
 * @returns {Array<{ role: 'user' | 'assistant', content: string }>}
 */
export function sanitizeHistory(history = [], limit = MAX_HISTORY_MESSAGES) {
  if (!Array.isArray(history)) return []

  return history
    .filter(
      (item) =>
        item &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.content === 'string' &&
        item.content.trim().length > 0
    )
    .slice(-Math.max(1, limit))
    .map((item) => ({
      role: /** @type {'user' | 'assistant'} */ (item.role),
      content: item.content.trim().slice(0, MAX_MESSAGE_LENGTH),
    }))
}

/**
 * Extracts a normalized assistant reply from common backend JSON shapes.
 * @param {unknown} payload
 * @returns {{ reply: string, suggestions?: string[], metadata?: Record<string, unknown> }}
 */
export function normalizeChatResponse(payload) {
  if (typeof payload === 'string' && payload.trim()) {
    return { reply: payload.trim() }
  }

  if (!payload || typeof payload !== 'object') {
    throw new ChatRequestError('Received an empty or invalid response from the chat service.', {
      code: 'INVALID_RESPONSE',
      retryable: true,
    })
  }

  const data = /** @type {Record<string, unknown>} */ (payload)
  let reply = ''

  if (typeof data.reply === 'string') {
    reply = data.reply
  } else if (typeof data.content === 'string') {
    reply = data.content
  } else if (typeof data.text === 'string') {
    reply = data.text
  } else if (typeof data.output === 'string') {
    reply = data.output
  } else if (typeof data.message === 'string') {
    reply = data.message
  } else if (
    data.message &&
    typeof data.message === 'object' &&
    typeof (/** @type {Record<string, unknown>} */ (data.message).content) === 'string'
  ) {
    reply = /** @type {string} */ ((/** @type {Record<string, unknown>} */ (data.message)).content)
  }

  reply = reply.trim()
  if (!reply) {
    throw new ChatRequestError('The chat service did not return a readable reply.', {
      code: 'INVALID_RESPONSE',
      retryable: true,
    })
  }

  const result = { reply }
  if (Array.isArray(data.suggestions)) {
    const cleanSuggestions = data.suggestions
      .filter((item) => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim())
      .slice(0, 4)
    if (cleanSuggestions.length > 0) {
      result.suggestions = cleanSuggestions
    }
  }

  if (data.metadata && typeof data.metadata === 'object') {
    result.metadata = /** @type {Record<string, unknown>} */ (data.metadata)
  }

  return result
}

/**
 * Generates deterministic, domain-grounded demo responses matching FORMHOUSE
 * and the documented Supabase gym plans.
 * @param {string} prompt
 * @returns {{ reply: string, suggestions: string[] }}
 */
export function buildDemoReply(prompt) {
  const query = prompt.toLowerCase()

  if (query.includes('simulate error') || query.includes('test error') || query.includes('trigger error')) {
    throw new ChatRequestError(
      'Demo error state triggered. Use Retry to send your message again or switch back to a normal prompt.',
      { code: 'DEMO_ERROR', status: 503, retryable: true }
    )
  }

  if (/(plan|price|pricing|cost|membership|quarter|year|month|pay|razorpay|paypal|inr|₹)/i.test(query)) {
    return {
      reply:
        'Formhouse membership plans (INR):\n' +
        '• Monthly — ₹1,500 for 30 days\n' +
        '• Quarterly — ₹4,000 for 90 days (save ₹500)\n' +
        '• Yearly — ₹12,000 for 365 days (save ₹6,000)\n\n' +
        'Payments can be recorded via Razorpay or PayPal when connected to Supabase.',
      suggestions: ['Today’s class schedule', 'Meet the trainers', 'Quick check-in help'],
    }
  }

  if (/(class|schedule|today|yoga|strength|cycle|cycling|book|studio)/i.test(query)) {
    return {
      reply:
        'Today’s featured classes at Formhouse:\n' +
        '• 08:30 — Morning Flow (Yoga · Studio A, Sophie Chen · 12/16 booked)\n' +
        '• 10:00 — Strength Lab (Strength · Floor 2, Marcus Cole · 8/12 booked)\n' +
        '• 12:30 — Cycle & Burn (Cycling · Studio B, Amara Okafor · 17/20 booked)\n\n' +
        'Open the Classes section to reserve a spot.',
      suggestions: ['Meet the trainers', 'Compare membership plans', 'Equipment status'],
    }
  }

  if (/(trainer|coach|staff|sophie|marcus|amara|theo|personal training)/i.test(query)) {
    return {
      reply:
        'Your Formhouse coaching team:\n' +
        '• Sophie Chen — Yoga & Mobility (18 sessions/week)\n' +
        '• Marcus Cole — Strength & Conditioning (24 sessions/week)\n' +
        '• Amara Okafor — Cycling & Cardio (21 sessions/week)\n' +
        '• Theo Martinez — Personal Training (16 sessions/week)',
      suggestions: ['Today’s class schedule', 'Compare membership plans', 'Quick check-in help'],
    }
  }

  if (/(check-?in|attend|visit|front desk|door|entry)/i.test(query)) {
    return {
      reply:
        'To check in a member quickly, select “Quick check-in” from the dashboard or pick a member in the Recent members table. ' +
        'You’ll see a confirmation toast as soon as the check-in is logged.',
      suggestions: ['Equipment status', 'Today’s class schedule', 'Compare membership plans'],
    }
  }

  if (/(equipment|treadmill|floor|maintenance|machine|facility)/i.test(query)) {
    return {
      reply:
        'Live floor snapshot (demo): floor usage is at 78%. Next scheduled maintenance is 2 treadmills tomorrow at 6:00 AM.',
      suggestions: ['Today’s class schedule', 'Quick check-in help', 'Meet the trainers'],
    }
  }

  if (/(api|backend|openai|anthropic|gemini|ai|secret|key|connect|endpoint|webhook|supabase)/i.test(query)) {
    return {
      reply:
        'This widget runs locally in demo mode with zero secrets in the browser. ' +
        'To enable live AI replies, set VITE_CHAT_API_URL (or pass the endpoint prop) to your own backend POST route that calls the AI provider securely server-side. See CHAT_WIDGET.md for the JSON contract.',
      suggestions: ['Compare membership plans', 'Today’s class schedule', 'Simulate error'],
    }
  }

  return {
    reply:
      `Demo mode received: “${prompt.trim()}”. I can answer quick questions about Formhouse plans, classes, trainers, check-ins, and equipment status — or connect me to your backend endpoint for full AI responses.`,
    suggestions: ['Compare membership plans', 'Today’s class schedule', 'Meet the trainers'],
  }
}

/**
 * Waits for `ms` milliseconds while honoring an AbortSignal.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function delayWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ChatRequestError('Request cancelled.', { code: 'ABORTED', retryable: false }))
      return
    }

    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)

    const onAbort = () => {
      cleanup()
      reject(new ChatRequestError('Request cancelled.', { code: 'ABORTED', retryable: false }))
    }

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Maps HTTP error statuses to safe, actionable user messages.
 * @param {number} status
 * @param {unknown} body
 * @returns {ChatRequestError}
 */
function createHttpError(status, body) {
  const serverMessage =
    body &&
    typeof body === 'object' &&
    typeof (/** @type {Record<string, unknown>} */ (body).error) === 'string'
      ? (/** @type {string} */ (/** @type {Record<string, unknown>} */ (body).error)).trim()
      : ''

  if (status === 401 || status === 403) {
    return new ChatRequestError('You are not authorized to access the chat service right now.', {
      code: 'UNAUTHORIZED',
      status,
      retryable: false,
    })
  }

  if (status === 429) {
    return new ChatRequestError('Too many messages sent. Please wait a moment and try again.', {
      code: 'RATE_LIMITED',
      status,
      retryable: true,
    })
  }

  if (status >= 500 || status === 408) {
    return new ChatRequestError(
      serverMessage || 'The chat service is temporarily unavailable. Please try again.',
      { code: 'SERVER_ERROR', status, retryable: true }
    )
  }

  return new ChatRequestError(serverMessage || `Request failed with status ${status}.`, {
    code: 'HTTP_ERROR',
    status,
    retryable: false,
  })
}

/**
 * Sends a chat message either via the local demo responder or via a POST request
 * to a secure backend proxy endpoint.
 *
 * @param {{
 *   message: string,
 *   history?: Array<{ role: 'user' | 'assistant', content: string }>,
 *   endpoint?: string,
 *   mode?: 'auto' | 'demo' | 'live',
 *   headers?: Record<string, string>,
 *   credentials?: RequestCredentials,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 *   context?: Record<string, unknown>,
 *   demoDelayMs?: number,
 * }} options
 * @returns {Promise<{
 *   reply: string,
 *   mode: 'demo' | 'live',
 *   suggestions?: string[],
 *   metadata?: Record<string, unknown>,
 * }>}
 */
export async function sendChatMessage(options) {
  const message = typeof options?.message === 'string' ? options.message.trim() : ''
  if (!message) {
    throw new ChatRequestError('Please enter a message before sending.', {
      code: 'EMPTY_MESSAGE',
      retryable: false,
    })
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new ChatRequestError(`Messages must be ${MAX_MESSAGE_LENGTH} characters or fewer.`, {
      code: 'MESSAGE_TOO_LONG',
      retryable: false,
    })
  }

  const { mode, endpoint } = resolveChatConfig({
    endpoint: options.endpoint,
    mode: options.mode,
  })

  if (mode === 'demo') {
    const delayMs = typeof options.demoDelayMs === 'number' ? options.demoDelayMs : 480
    if (delayMs > 0) {
      await delayWithAbort(delayMs, options.signal)
    }
    if (options.signal?.aborted) {
      throw new ChatRequestError('Request cancelled.', { code: 'ABORTED', retryable: false })
    }
    const demo = buildDemoReply(message)
    return {
      reply: demo.reply,
      mode: 'demo',
      suggestions: demo.suggestions,
      metadata: { demo: true },
    }
  }

  const fetchFn = options.fetchImpl || (typeof fetch === 'function' ? fetch : null)
  if (!fetchFn) {
    throw new ChatRequestError('Fetch is unavailable in this environment.', {
      code: 'FETCH_UNAVAILABLE',
      retryable: false,
    })
  }

  const headers = sanitizeHeaders(options.headers)
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS

  const controller = new AbortController()
  let timedOut = false

  const forwardAbort = () => controller.abort(options.signal?.reason)
  if (options.signal) {
    if (options.signal.aborted) {
      throw new ChatRequestError('Request cancelled.', { code: 'ABORTED', retryable: false })
    }
    options.signal.addEventListener('abort', forwardAbort, { once: true })
  }

  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const payload = {
      message,
      messages: sanitizeHistory(options.history),
      context: {
        source: 'formhouse-chat-widget',
        widgetVersion: CHAT_WIDGET_VERSION,
        ...(options.context && typeof options.context === 'object' ? options.context : {}),
      },
    }

    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      credentials: options.credentials || 'same-origin',
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    let body = null
    const contentType = response.headers?.get?.('content-type') || ''
    if (contentType.includes('application/json')) {
      try {
        body = await response.json()
      } catch {
        body = null
      }
    } else {
      try {
        const text = await response.text()
        body = text ? { reply: text } : null
      } catch {
        body = null
      }
    }

    if (!response.ok) {
      throw createHttpError(response.status, body)
    }

    const normalized = normalizeChatResponse(body)
    return {
      ...normalized,
      mode: 'live',
    }
  } catch (error) {
    if (error instanceof ChatRequestError) {
      throw error
    }

    if (timedOut) {
      throw new ChatRequestError('The request timed out. Please try again.', {
        code: 'TIMEOUT',
        retryable: true,
        cause: error,
      })
    }

    if (options.signal?.aborted || (error && typeof error === 'object' && error.name === 'AbortError')) {
      throw new ChatRequestError('Request cancelled.', {
        code: 'ABORTED',
        retryable: false,
        cause: error,
      })
    }

    throw new ChatRequestError('Unable to reach the chat service. Check your connection and try again.', {
      code: 'NETWORK_ERROR',
      retryable: true,
      cause: error,
    })
  } finally {
    clearTimeout(timeoutId)
    options.signal?.removeEventListener('abort', forwardAbort)
  }
}

/**
 * Generates a compact unique ID for chat messages.
 * @param {string} [prefix]
 * @returns {string}
 */
export function createMessageId(prefix = 'msg') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * Loads persisted chat messages safely (returns empty array on failure).
 * @param {string} [storageKey]
 * @returns {Array<{ id: string, role: 'user' | 'assistant', content: string, createdAt: string, mode?: 'demo' | 'live' }>}
 */
export function loadStoredMessages(storageKey) {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed
      .filter(
        (m) =>
          m &&
          typeof m.id === 'string' &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string' &&
          typeof m.createdAt === 'string'
      )
      .slice(-40)
  } catch {
    return []
  }
}

/**
 * Persists chat messages safely (silently ignores storage errors).
 * @param {string} [storageKey]
 * @param {Array<{ id: string, role: 'user' | 'assistant', content: string, createdAt: string, mode?: 'demo' | 'live' }>} [messages]
 */
export function saveStoredMessages(storageKey, messages = []) {
  if (!storageKey || typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(messages.slice(-40)))
  } catch {
    // Storage may be unavailable in private browsing or restricted iframes.
  }
}
