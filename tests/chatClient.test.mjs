import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ChatRequestError,
  MAX_MESSAGE_LENGTH,
  normalizeChatResponse,
  resolveChatConfig,
  sanitizeHistory,
  sendChatMessage,
  validateEndpoint,
} from '../src/lib/chatClient.js'

test('resolveChatConfig defaults to demo mode when no endpoint is set', () => {
  const cfg = resolveChatConfig({})
  assert.deepEqual(cfg, { mode: 'demo', endpoint: '' })
})

test('resolveChatConfig switches to live mode when a valid endpoint is provided', () => {
  const cfg = resolveChatConfig({ endpoint: 'https://api.example.com/chat' })
  assert.deepEqual(cfg, { mode: 'live', endpoint: 'https://api.example.com/chat' })
})

test('resolveChatConfig supports explicit demo override even when endpoint exists', () => {
  const cfg = resolveChatConfig({ endpoint: '/api/chat', mode: 'demo' })
  assert.deepEqual(cfg, { mode: 'demo', endpoint: '/api/chat' })
})

test('resolveChatConfig throws MISSING_ENDPOINT in live mode without endpoint', () => {
  assert.throws(
    () => resolveChatConfig({ mode: 'live', endpoint: '' }),
    (err) => err instanceof ChatRequestError && err.code === 'MISSING_ENDPOINT' && err.retryable === false
  )
})

test('validateEndpoint allows relative paths and rejects unsafe schemes', () => {
  assert.equal(validateEndpoint('/api/chat'), '/api/chat')
  assert.equal(validateEndpoint('https://example.com/chat'), 'https://example.com/chat')
  assert.throws(
    () => validateEndpoint('javascript:alert(1)'),
    (err) => err instanceof ChatRequestError && err.code === 'INVALID_ENDPOINT'
  )
  assert.throws(
    () => validateEndpoint('//evil.example.com/chat'),
    (err) => err instanceof ChatRequestError && err.code === 'INVALID_ENDPOINT'
  )
})

test('sanitizeHistory filters invalid items and keeps latest messages', () => {
  const cleaned = sanitizeHistory(
    [
      { role: 'system', content: 'should be ignored' },
      { role: 'user', content: '  first  ' },
      { role: 'assistant', content: '   ' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ],
    2
  )
  assert.deepEqual(cleaned, [
    { role: 'assistant', content: 'second' },
    { role: 'user', content: 'third' },
  ])
})

test('normalizeChatResponse accepts standard reply shapes and rejects empty payloads', () => {
  assert.deepEqual(normalizeChatResponse({ reply: 'Hi!', suggestions: ['Plan info', ''] }), {
    reply: 'Hi!',
    suggestions: ['Plan info'],
  })
  assert.deepEqual(normalizeChatResponse({ message: { content: 'Nested reply' } }), {
    reply: 'Nested reply',
  })
  assert.deepEqual(normalizeChatResponse({ text: 'Text reply' }), { reply: 'Text reply' })
  assert.throws(
    () => normalizeChatResponse({ reply: '   ' }),
    (err) => err instanceof ChatRequestError && err.code === 'INVALID_RESPONSE'
  )
})

test('sendChatMessage responds immediately in demo mode with Formhouse plan data', async () => {
  const result = await sendChatMessage({
    message: 'Compare membership plans',
    mode: 'demo',
    demoDelayMs: 0,
  })
  assert.equal(result.mode, 'demo')
  assert.match(result.reply, /₹1,500/)
  assert.match(result.reply, /₹4,000/)
  assert.match(result.reply, /₹12,000/)
  assert.ok(Array.isArray(result.suggestions) && result.suggestions.length > 0)
})

test('sendChatMessage triggers retryable error for simulate error prompt', async () => {
  await assert.rejects(
    () => sendChatMessage({ message: 'simulate error', mode: 'demo', demoDelayMs: 0 }),
    (err) => err instanceof ChatRequestError && err.code === 'DEMO_ERROR' && err.retryable === true
  )
})

test('sendChatMessage rejects empty or oversized messages', async () => {
  await assert.rejects(
    () => sendChatMessage({ message: '   ', mode: 'demo', demoDelayMs: 0 }),
    (err) => err instanceof ChatRequestError && err.code === 'EMPTY_MESSAGE'
  )
  await assert.rejects(
    () => sendChatMessage({ message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1), mode: 'demo', demoDelayMs: 0 }),
    (err) => err instanceof ChatRequestError && err.code === 'MESSAGE_TOO_LONG'
  )
})

test('sendChatMessage posts JSON contract to live backend endpoint', async () => {
  let capturedUrl = ''
  let capturedInit = null

  const mockFetch = async (url, init) => {
    capturedUrl = url
    capturedInit = init
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        reply: 'Strength Lab starts at 10:00 AM.',
        suggestions: ['Book a spot'],
      }),
    }
  }

  const res = await sendChatMessage({
    message: 'When is Strength Lab?',
    history: [{ role: 'user', content: 'Hi' }],
    endpoint: '/api/chat',
    headers: { 'X-Client-App': 'formhouse' },
    fetchImpl: mockFetch,
  })

  assert.equal(capturedUrl, '/api/chat')
  assert.equal(capturedInit.method, 'POST')
  assert.equal(capturedInit.headers['Content-Type'], 'application/json')
  assert.equal(capturedInit.headers['X-Client-App'], 'formhouse')

  const body = JSON.parse(capturedInit.body)
  assert.equal(body.message, 'When is Strength Lab?')
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Hi' }])
  assert.equal(body.context.source, 'formhouse-chat-widget')

  assert.deepEqual(res, {
    reply: 'Strength Lab starts at 10:00 AM.',
    suggestions: ['Book a spot'],
    mode: 'live',
  })
})

test('sendChatMessage blocks provider API key headers and secret prefixes in browser code', async () => {
  const mockFetch = async () => {
    throw new Error('fetch should not be called')
  }

  await assert.rejects(
    () =>
      sendChatMessage({
        message: 'Hello',
        endpoint: '/api/chat',
        headers: { 'x-openai-api-key': 'dummy' },
        fetchImpl: mockFetch,
      }),
    (err) => err instanceof ChatRequestError && err.code === 'FORBIDDEN_CLIENT_HEADER'
  )

  await assert.rejects(
    () =>
      sendChatMessage({
        message: 'Hello',
        endpoint: '/api/chat',
        headers: { Authorization: 'Bearer sk-1234567890' },
        fetchImpl: mockFetch,
      }),
    (err) => err instanceof ChatRequestError && err.code === 'FORBIDDEN_CLIENT_SECRET'
  )
})

test('sendChatMessage maps HTTP 429 and 500 to retryable errors and 401 to non-retryable', async () => {
  const makeFetch = (status, body) => async () => ({
    ok: false,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
  })

  await assert.rejects(
    () => sendChatMessage({ message: 'Hi', endpoint: '/api/chat', fetchImpl: makeFetch(429, {}) }),
    (err) => err instanceof ChatRequestError && err.code === 'RATE_LIMITED' && err.retryable === true
  )

  await assert.rejects(
    () => sendChatMessage({ message: 'Hi', endpoint: '/api/chat', fetchImpl: makeFetch(502, { error: 'Bad gateway' }) }),
    (err) => err instanceof ChatRequestError && err.code === 'SERVER_ERROR' && err.retryable === true
  )

  await assert.rejects(
    () => sendChatMessage({ message: 'Hi', endpoint: '/api/chat', fetchImpl: makeFetch(401, {}) }),
    (err) => err instanceof ChatRequestError && err.code === 'UNAUTHORIZED' && err.retryable === false
  )
})

test('sendChatMessage handles timeouts and external aborts cleanly', async () => {
  const slowFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    })

  await assert.rejects(
    () => sendChatMessage({ message: 'Hi', endpoint: '/api/chat', timeoutMs: 25, fetchImpl: slowFetch }),
    (err) => err instanceof ChatRequestError && err.code === 'TIMEOUT' && err.retryable === true
  )

  const controller = new AbortController()
  const pending = sendChatMessage({
    message: 'Hi',
    mode: 'demo',
    demoDelayMs: 200,
    signal: controller.signal,
  })
  controller.abort()

  await assert.rejects(
    () => pending,
    (err) => err instanceof ChatRequestError && err.code === 'ABORTED' && err.retryable === false
  )
})
