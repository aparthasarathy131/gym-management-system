import test from 'node:test'
import assert from 'node:assert/strict'
import { getCorsHeaders, isOriginAllowed } from '../supabase/functions/_shared/cors.ts'
import { handleChatRequest, sanitizeMessages } from '../supabase/functions/formhouse-chat/index.ts'

test('CORS allows configured origins and localhost dev fallback only', () => {
  assert.equal(isOriginAllowed('https://gym.example.com', 'https://gym.example.com'), true)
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

test('handleChatRequest handles OPTIONS preflight and rejects disallowed origins', async () => {
  const preflight = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', {
      method: 'OPTIONS',
      headers: { origin: 'https://gym.example.com' },
    }),
    { env: { ALLOWED_ORIGINS: 'https://gym.example.com' } }
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://gym.example.com')

  const blocked = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', {
      method: 'POST',
      headers: { origin: 'https://evil.example.com' },
    }),
    { env: { ALLOWED_ORIGINS: 'https://gym.example.com', AI_API_KEY: 'test-key' } }
  )
  assert.equal(blocked.status, 403)
})

test('handleChatRequest returns 503 when AI_API_KEY secret is missing', async () => {
  const res = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Hi' }),
    }),
    { env: {} }
  )
  assert.equal(res.status, 503)
  const json = await res.json()
  assert.match(json.error, /AI_API_KEY/)
})

test('handleChatRequest validates method and message body', async () => {
  const getRes = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', { method: 'GET' }),
    { env: { AI_API_KEY: 'test-key' } }
  )
  assert.equal(getRes.status, 405)

  const emptyRes = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '   ' }),
    }),
    { env: { AI_API_KEY: 'test-key' } }
  )
  assert.equal(emptyRes.status, 400)
})

test('handleChatRequest proxies OpenAI-compatible requests with server-side secret', async () => {
  let capturedUrl = ''
  let capturedAuth = ''
  let capturedBody = null

  const res = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://gym.example.com',
      },
      body: JSON.stringify({
        message: 'What plans do you offer?',
        messages: [{ role: 'assistant', content: 'Welcome!' }],
      }),
    }),
    {
      env: {
        AI_API_KEY: 'server-only-key',
        AI_MODEL: 'gpt-4o-mini',
        ALLOWED_ORIGINS: 'https://gym.example.com',
      },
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

test('handleChatRequest supports Gemini provider using x-goog-api-key header', async () => {
  let capturedHeader = ''
  let capturedUrl = ''

  const res = await handleChatRequest(
    new Request('https://example.supabase.co/functions/v1/formhouse-chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Who teaches yoga?' }),
    }),
    {
      env: {
        AI_PROVIDER: 'gemini',
        AI_API_KEY: 'gemini-server-key',
      },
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
    }
  )

  assert.equal(res.status, 200)
  assert.match(capturedUrl, /generativelanguage\.googleapis\.com/)
  assert.equal(capturedHeader, 'gemini-server-key')
  const json = await res.json()
  assert.match(json.reply, /Sophie Chen/)
  assert.equal(json.metadata.provider, 'gemini')
})
