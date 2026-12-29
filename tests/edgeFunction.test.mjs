import test from 'node:test'
import assert from 'node:assert/strict'
import { getCorsHeaders, isOriginAllowed } from '../supabase/functions/_shared/cors.ts'
import {
  MAX_MESSAGE_LENGTH,
  MAX_REQUEST_BODY_BYTES,
  createRateLimiter,
  handleChatRequest,
  redactSecrets,
  sanitizeMessages,
} from '../supabase/functions/formhouse-chat/index.ts'

const FUNCTION_URL = 'https://example.supabase.co/functions/v1/formhouse-chat'

function makeRequest(body, headers = {}, method = 'POST') {
  return new Request(FUNCTION_URL, {
    method,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  })
}

test('CORS allows configured origins (case-insensitive) and localhost dev fallback only', () => {
  assert.equal(isOriginAllowed('https://gym.example.com', 'https://gym.example.com'), true)
  assert.equal(isOriginAllowed('HTTPS://GYM.EXAMPLE.COM/', 'https://gym.example.com'), true)
  assert.equal(isOriginAllowed('https://evil.example.com', 'https://gym.example.com'), false)
  assert.equal(isOriginAllowed('http://127.0.0.1:4173', undefined), true)
  assert.equal(isOriginAllowed('https://untrusted.example.com', undefined), false)

  const headers = getCorsHeaders('https://gym.example.com', 'https://gym.example.com')
  assert.equal(headers['Access-Control-Allow-Origin'], 'https://gym.example.com')
})

test('sanitizeMessages filters roles and appends current user message once', () => {
  const result = sanitizeMessages(
    [
      { role: 'system', content: 'ignored' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
    ],
    'Compare plans'
  )
  assert.deepEqual(result, [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello!' },
    { role: 'user', content: 'Compare plans' },
  ])

  const deduped = sanitizeMessages([{ role: 'user', content: 'Compare plans' }], 'Compare plans')
  assert.equal(deduped.length, 1)
})

test('redactSecrets strips raw key values and common provider key patterns', () => {
  const secret = 'AIzaSyFakeSecretValueForTesting123456'
  const out = redactSecrets(`Bad key ${secret} and Bearer tok_secret123 and sk-1234567890abcdef`, secret)
  assert.equal(out.includes(secret), false)
  assert.equal(out.includes('tok_secret123'), false)
  assert.equal(out.includes('sk-1234567890abcdef'), false)
})

test('handleChatRequest handles OPTIONS preflight and rejects disallowed origins', async () => {
  const preflight = await handleChatRequest(
    makeRequest(undefined, { origin: 'https://gym.example.com' }, 'OPTIONS'),
    { env: { ALLOWED_ORIGINS: 'https://gym.example.com' }, rateLimiter: createRateLimiter(10, 60_000) }
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://gym.example.com')
  assert.equal(preflight.headers.get('X-Content-Type-Options'), 'nosniff')

  const blocked = await handleChatRequest(
    makeRequest({ message: 'Hi' }, { origin: 'https://evil.example.com' }),
    {
      env: { ALLOWED_ORIGINS: 'https://gym.example.com', AI_API_KEY: 'test-key' },
      rateLimiter: createRateLimiter(10, 60_000),
    }
  )
  assert.equal(blocked.status, 403)
})

test('handleChatRequest enforces method guard and security headers', async () => {
  const getRes = await handleChatRequest(makeRequest(undefined, {}, 'GET'), {
    env: { AI_API_KEY: 'test-key' },
    rateLimiter: createRateLimiter(10, 60_000),
  })
  assert.equal(getRes.status, 405)
  assert.equal(getRes.headers.get('Allow'), 'POST, OPTIONS')
  assert.equal(getRes.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(getRes.headers.get('Cache-Control'), 'no-store')
})

test('handleChatRequest enforces per-client rate limiting with Retry-After', async () => {
  const limiter = createRateLimiter(2, 60_000)
  const deps = {
    env: { GEMINI_API_KEY: 'gemini-server-key' },
    rateLimiter: limiter,
    nowMs: () => 1_000_000,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello!' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      ),
  }

  const r1 = await handleChatRequest(makeRequest({ message: 'One' }, { 'cf-connecting-ip': '203.0.113.10' }), deps)
  const r2 = await handleChatRequest(makeRequest({ message: 'Two' }, { 'cf-connecting-ip': '203.0.113.10' }), deps)
  const r3 = await handleChatRequest(makeRequest({ message: 'Three' }, { 'cf-connecting-ip': '203.0.113.10' }), deps)

  assert.equal(r1.status, 200)
  assert.equal(r2.status, 200)
  assert.equal(r3.status, 429)
  assert.ok(Number(r3.headers.get('Retry-After')) >= 1)
})

test('handleChatRequest returns 503 when provider secret or config is missing or invalid', async () => {
  const missingKey = await handleChatRequest(makeRequest({ message: 'Hi' }), {
    env: {},
    rateLimiter: createRateLimiter(10, 60_000),
  })
  assert.equal(missingKey.status, 503)
  assert.match((await missingKey.json()).error, /AI_API_KEY/)

  const badProvider = await handleChatRequest(makeRequest({ message: 'Hi' }), {
    env: { AI_PROVIDER: 'unknown', AI_API_KEY: 'test-key' },
    rateLimiter: createRateLimiter(10, 60_000),
  })
  assert.equal(badProvider.status, 503)

  const badModel = await handleChatRequest(makeRequest({ message: 'Hi' }), {
    env: { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', AI_MODEL: '../evil/model' },
    rateLimiter: createRateLimiter(10, 60_000),
  })
  assert.equal(badModel.status, 503)

  const badUrl = await handleChatRequest(makeRequest({ message: 'Hi' }), {
    env: { AI_PROVIDER: 'openai', AI_API_KEY: 'test-key', AI_API_URL: 'http://insecure.example.com/v1/chat' },
    rateLimiter: createRateLimiter(10, 60_000),
    fetchImpl: async () => {
      throw new Error('fetch should not be called for invalid AI_API_URL')
    },
  })
  assert.equal(badUrl.status, 503)
})

test('handleChatRequest enforces Content-Type, body size limit, and payload validation', async () => {
  const deps = {
    env: { GEMINI_API_KEY: 'test-key' },
    rateLimiter: createRateLimiter(10, 60_000),
  }

  const wrongType = await handleChatRequest(
    new Request(FUNCTION_URL, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    }),
    deps
  )
  assert.equal(wrongType.status, 415)

  const oversized = await handleChatRequest(
    makeRequest({ message: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 100) }),
    deps
  )
  assert.equal(oversized.status, 413)

  const badJson = await handleChatRequest(makeRequest('{invalid'), deps)
  assert.equal(badJson.status, 400)

  const emptyMessage = await handleChatRequest(makeRequest({ message: '   ' }), deps)
  assert.equal(emptyMessage.status, 400)

  const tooLongMessage = await handleChatRequest(
    makeRequest({ message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1) }),
    deps
  )
  assert.equal(tooLongMessage.status, 400)

  const badMessagesField = await handleChatRequest(
    makeRequest({ message: 'Hi', messages: 'not-an-array' }),
    deps
  )
  assert.equal(badMessagesField.status, 400)
})

test('handleChatRequest supports Gemini via GEMINI_API_KEY/AI_API_KEY and configurable model', async () => {
  let capturedHeader = ''
  let capturedUrl = ''

  const res = await handleChatRequest(makeRequest({ message: 'Who teaches yoga?' }), {
    env: {
      GEMINI_API_KEY: 'gemini-server-key',
      GEMINI_MODEL: 'custom-gemini-model',
    },
    rateLimiter: createRateLimiter(10, 60_000),
    fetchImpl: async (url, init) => {
      capturedUrl = String(url)
      capturedHeader = init.headers['x-goog-api-key']
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Sophie Chen leads Morning Flow yoga.' }] } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
  })

  assert.equal(res.status, 200)
  assert.match(capturedUrl, /generativelanguage\.googleapis\.com\/v1beta\/models\/custom-gemini-model:generateContent$/)
  assert.equal(capturedHeader, 'gemini-server-key')
  const json = await res.json()
  assert.match(json.reply, /Sophie Chen/)
  assert.equal(json.metadata.provider, 'gemini')
})

test('handleChatRequest preserves OpenAI-compatible path when AI_API_KEY is set without GEMINI_API_KEY', async () => {
  let capturedUrl = ''
  let capturedAuth = ''
  let capturedBody = null

  const res = await handleChatRequest(
    makeRequest(
      {
        message: 'What plans do you offer?',
        messages: [{ role: 'assistant', content: 'Welcome!' }],
      },
      { origin: 'https://gym.example.com' }
    ),
    {
      env: {
        AI_API_KEY: 'server-only-key',
        AI_MODEL: 'gpt-4o-mini',
        ALLOWED_ORIGINS: 'https://gym.example.com',
      },
      rateLimiter: createRateLimiter(10, 60_000),
      fetchImpl: async (url, init) => {
        capturedUrl = String(url)
        capturedAuth = init.headers.Authorization
        capturedBody = JSON.parse(init.body)
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Monthly ₹1,500, Quarterly ₹4,000, Yearly ₹12,000.' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      },
    }
  )

  assert.equal(res.status, 200)
  assert.equal(capturedUrl, 'https://api.openai.com/v1/chat/completions')
  assert.equal(capturedAuth, 'Bearer server-only-key')
  assert.equal(capturedBody.model, 'gpt-4o-mini')
  assert.equal(capturedBody.messages[0].role, 'system')
  const json = await res.json()
  assert.match(json.reply, /₹1,500/)
  assert.equal(json.metadata.provider, 'openai')
})

test('handleChatRequest handles Gemini safety blocks, timeouts, and redacts leaked secrets from logs', async () => {
  const secret = 'AIzaSyTestSecretKeyNeverLog999999'
  const logs = []

  const blockedRes = await handleChatRequest(makeRequest({ message: 'Blocked prompt' }), {
    env: { AI_PROVIDER: 'gemini', AI_API_KEY: secret },
    rateLimiter: createRateLimiter(10, 60_000),
    fetchImpl: async () =>
      new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  })
  assert.equal(blockedRes.status, 422)

  const upstreamErrRes = await handleChatRequest(makeRequest({ message: 'Hello' }), {
    env: { AI_PROVIDER: 'gemini', AI_API_KEY: secret },
    rateLimiter: createRateLimiter(10, 60_000),
    logger: (entry) => logs.push(entry),
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { message: `Invalid key ${secret}` } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
  })
  assert.equal(upstreamErrRes.status, 502)
  assert.equal(JSON.stringify(await upstreamErrRes.json()).includes(secret), false)
  assert.equal(logs.length, 1)
  assert.equal(JSON.stringify(logs[0]).includes(secret), false)

  const timeoutRes = await handleChatRequest(makeRequest({ message: 'Slow' }), {
    env: { AI_PROVIDER: 'gemini', AI_API_KEY: secret },
    rateLimiter: createRateLimiter(10, 60_000),
    timeoutMs: 20,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      }),
  })
  assert.equal(timeoutRes.status, 504)
})
