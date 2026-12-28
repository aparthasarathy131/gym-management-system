/**
 * Supabase Edge Function: formhouse-chat
 *
 * Secure server-side proxy between the Formhouse chat widget and an AI provider.
 * Provider API keys live strictly in Supabase Edge Function Secrets — never in
 * frontend code or committed files.
 *
 * Supported secrets (`supabase secrets set KEY=value`):
 *   - AI_API_KEY      (required) Provider API key (OpenAI, OpenRouter, Groq, Gemini, etc.)
 *   - AI_PROVIDER     (optional) 'openai' (default, OpenAI-compatible) | 'gemini'
 *   - AI_API_URL      (optional) Custom OpenAI-compatible chat completions URL
 *   - AI_MODEL        (optional) Model ID (default: 'gpt-4o-mini' for openai, 'gemini-2.5-flash' for gemini)
 *   - ALLOWED_ORIGINS (recommended) Comma-separated allowed browser origins
 */

import { getCorsHeaders, isOriginAllowed } from '../_shared/cors.ts'

export const MAX_MESSAGE_LENGTH = 1000
export const MAX_HISTORY_MESSAGES = 12
export const UPSTREAM_TIMEOUT_MS = 20000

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
  AI_PROVIDER?: string
  AI_API_URL?: string
  AI_MODEL?: string
  ALLOWED_ORIGINS?: string
}

export type HandlerDeps = {
  env?: HandlerEnv
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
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

async function callOpenAiCompatible(
  messages: ChatMessage[],
  env: HandlerEnv,
  fetchFn: typeof fetch,
  signal: AbortSignal
): Promise<string> {
  const url = (env.AI_API_URL || 'https://api.openai.com/v1/chat/completions').trim()
  const model = (env.AI_MODEL || 'gpt-4o-mini').trim()

  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.AI_API_KEY}`,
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
    if (response.status === 429) {
      throw Object.assign(new Error('The AI provider is rate limiting requests. Please try again shortly.'), {
        status: 429,
      })
    }
    throw Object.assign(new Error('The AI provider failed to generate a reply.'), { status: 502 })
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>
  }
  const reply = data?.choices?.[0]?.message?.content?.trim()
  if (!reply) {
    throw Object.assign(new Error('The AI provider returned an empty reply.'), { status: 502 })
  }
  return reply
}

async function callGemini(
  messages: ChatMessage[],
  env: HandlerEnv,
  fetchFn: typeof fetch,
  signal: AbortSignal
): Promise<string> {
  const model = (env.AI_MODEL || 'gemini-2.5-flash').trim()
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }))

  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.AI_API_KEY || '',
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
    if (response.status === 429) {
      throw Object.assign(new Error('The AI provider is rate limiting requests. Please try again shortly.'), {
        status: 429,
      })
    }
    throw Object.assign(new Error('The AI provider failed to generate a reply.'), { status: 502 })
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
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

  if (!isOriginAllowed(origin, env.ALLOWED_ORIGINS)) {
    return jsonResponse({ error: 'Origin is not allowed.' }, 403, corsHeaders)
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed. Use POST.' }, 405, corsHeaders)
  }

  const apiKey = env.AI_API_KEY?.trim()
  if (!apiKey) {
    return jsonResponse(
      { error: 'Chat provider secret is not configured. Set AI_API_KEY in Supabase Edge Function Secrets.' },
      503,
      corsHeaders
    )
  }

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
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

  const messages = sanitizeMessages(body.messages, rawMessage)
  const provider = (env.AI_PROVIDER || 'openai').trim().toLowerCase()
  const fetchFn = deps.fetchImpl || fetch
  const timeoutMs = deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const reply =
      provider === 'gemini'
        ? await callGemini(messages, { ...env, AI_API_KEY: apiKey }, fetchFn, controller.signal)
        : await callOpenAiCompatible(messages, { ...env, AI_API_KEY: apiKey }, fetchFn, controller.signal)

    return jsonResponse(
      {
        reply,
        suggestions: ['Compare membership plans', 'Today’s class schedule', 'Meet the trainers'],
        metadata: { provider },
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
      err instanceof Error ? err.message : 'Unable to reach the AI provider right now.'

    return jsonResponse({ error: message }, status, corsHeaders)
  } finally {
    clearTimeout(timeoutId)
  }
}

// Start the Edge Function runtime only when running inside Deno.
const maybeDeno = (globalThis as { Deno?: { serve?: Function; env?: { get: (k: string) => string | undefined } } }).Deno
if (maybeDeno?.serve && maybeDeno?.env) {
  maybeDeno.serve((req: Request) =>
    handleChatRequest(req, {
      env: {
        AI_API_KEY: maybeDeno.env!.get('AI_API_KEY'),
        AI_PROVIDER: maybeDeno.env!.get('AI_PROVIDER'),
        AI_API_URL: maybeDeno.env!.get('AI_API_URL'),
        AI_MODEL: maybeDeno.env!.get('AI_MODEL'),
        ALLOWED_ORIGINS: maybeDeno.env!.get('ALLOWED_ORIGINS'),
      },
    })
  )
}
