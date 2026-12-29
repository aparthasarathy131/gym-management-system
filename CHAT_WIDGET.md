# Formhouse Chat Widget

A polished, embeddable chat widget styled to match **FORMHOUSE** (`#171918` / `#1c1f1d` surfaces and `#b8eb68` lime accent). It works immediately in **demo mode** and uses a provider-ready request function (`src/lib/chatClient.js`) that can be pointed at a secure backend proxy later.

## Files

- `src/lib/chatClient.js` — Provider-ready request client, endpoint resolver, response normalizer, `ChatRequestError`, safe `localStorage` helpers, and Formhouse-aware demo responder.
- `src/components/chat-widget/ChatWidget.jsx` — Idiomatic React 18 component for Vite / bundler apps.
- `src/components/chat-widget/ChatWidget.css` — Scoped `.fh-chat-*` styles with `--fh-chat-*` CSS custom properties, responsive desktop panel / mobile sheet, and `prefers-reduced-motion` support.
- `src/components/chat-widget/embed.jsx` — `mountChatWidget(target, props)` React DOM helper.
- `src/components/chat-widget/index.js` — Barrel exports for React apps.
- `src/components/chat-widget/embed-static.js` — Zero-build ES module bridge used by `index.html` (reuses the exact same `chatClient.js` and `ChatWidget.css`).
- `supabase/functions/formhouse-chat/index.ts` — Supabase Edge Function proxy with Gemini and OpenAI-compatible support, validation, bounded payload size, timeout handling, per-isolate rate limiting, and redacted error logging.
- `supabase/functions/_shared/cors.ts` — Reusable CORS allowlist helper for Edge Functions.
- `supabase/config.toml` — Edge Function configuration (`verify_jwt = false` for public widget; flip to `true` once Auth login is added).
- `supabase/.env.example` — Template listing server-side secret/config variable names only (no secret values).
- `tests/chatClient.test.mjs` — Automated client unit tests using Node’s built-in test runner.
- `tests/edgeFunction.test.mjs` — Automated Edge Function handler and CORS unit tests.

## Run Immediately (Demo Mode)

Serve the repository root with any static server:

```bash
npx serve .
```

The widget mounts into `<div id="chat-widget-root"></div>` in `index.html` and responds locally with Formhouse membership, class schedule, trainer, check-in, and equipment answers. Send `simulate error` to preview the error banner and Retry flow.

## Integrate Into a React / Vite App

```jsx
import { ChatWidget } from './src/components/chat-widget'

export function App() {
  return (
    <>
      {/* Your app */}
      <ChatWidget
        endpoint={import.meta.env.VITE_CHAT_API_URL}
        position="bottom-right"
      />
    </>
  )
}
```

Or mount into any DOM node:

```js
import { mountChatWidget } from './src/components/chat-widget'

const unmount = mountChatWidget('#chat-widget-root', {
  endpoint: '/api/chat',
  title: 'Formhouse Assistant',
})
```

### Static Page Configuration

For `index.html` (before loading `embed-static.js`), optionally set:

```html
<script>
  window.__FORMHOUSE_CHAT_CONFIG__ = {
    endpoint: 'https://your-backend.example.com/api/chat',
    position: 'bottom-right',
  }
</script>
```

## Key Props / Options

| Option | Default | Description |
| --- | --- | --- |
| `endpoint` | `VITE_CHAT_API_URL` or `''` | Relative path or `http(s)` URL for your backend chat route. Empty = demo mode. |
| `mode` | `'auto'` | `'auto'` (live if endpoint set, else demo), `'demo'`, or `'live'`. |
| `position` | `'bottom-right'` | `'bottom-right'` or `'bottom-left'`. |
| `title` | `'Formhouse Assistant'` | Header heading text. |
| `subtitle` | `'Front desk & member help'` | Header description text. |
| `suggestedPrompts` | 4 Formhouse prompts | Clickable quick-start prompts shown before the first user message. |
| `storageKey` | `'formhouse_chat_widget_v1'` | `localStorage` key for conversation history (`null` / `''` disables persistence). |
| `timeoutMs` | `15000` | Request timeout before showing a retryable timeout error. |
| `headers` | `undefined` | Optional non-secret app headers (provider key headers are blocked). |
| `credentials` | `'same-origin'` | `fetch` credentials mode. |

## Backend API Contract

When live mode is active, the widget sends:

```http
POST <endpoint>
Content-Type: application/json
```

```json
{
  "message": "Compare membership plans",
  "messages": [
    { "role": "assistant", "content": "Welcome to Formhouse..." },
    { "role": "user", "content": "Compare membership plans" }
  ],
  "context": {
    "source": "formhouse-chat-widget",
    "widgetVersion": "1.0.0"
  }
}
```

Return JSON containing `reply` (also accepts `content`, `text`, `output`, or `message`):

```json
{
  "reply": "Monthly is ₹1,500 for 30 days, Quarterly is ₹4,000 for 90 days, and Yearly is ₹12,000 for 365 days.",
  "suggestions": ["Today’s class schedule", "Meet the trainers"]
}
```

## Supabase Edge Function Wiring (Google Gemini / OpenAI-Compatible)

Based on `SUPABASE.md` (`https://rxnmzicurxfhpxdnrkbs.supabase.co`) and `supabase/config.toml` (`[functions.formhouse-chat]`), `index.html` is pre-wired to:

```html
<script>
  window.__FORMHOUSE_CHAT_CONFIG__ = window.__FORMHOUSE_CHAT_CONFIG__ || {
    endpoint: 'https://rxnmzicurxfhpxdnrkbs.supabase.co/functions/v1/formhouse-chat',
    timeoutMs: 25000,
  }
</script>
```

No API keys are placed in `index.html` or any `VITE_*` frontend variable. To force local demo mode in a static page, define `window.__FORMHOUSE_CHAT_CONFIG__ = { mode: 'demo' }` before loading `embed-static.js`.

### Required Server-Side Environment Variables (Edge Function Secrets)

See `supabase/.env.example` for the full template. Configure values directly in **Supabase Dashboard → Edge Functions → Secrets** (or via `supabase secrets set --env-file supabase/.env --project-ref rxnmzicurxfhpxdnrkbs`) — never paste secret values into chat or commit `.env` files:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` or `AI_API_KEY` | Yes | Server-side provider API key (`GEMINI_API_KEY` is preferred for Gemini; `AI_API_KEY` works for existing setups). |
| `AI_PROVIDER` | Recommended | `gemini` or `openai` (OpenAI-compatible). Defaults to `gemini` if `GEMINI_API_KEY` is set without `AI_API_URL`, otherwise `openai`. |
| `GEMINI_MODEL` or `AI_MODEL` | Recommended | Configurable model ID enabled for your API key (validated against safe characters). Code defaults are `gemini-2.5-flash` / `gpt-4o-mini` if unset. |
| `AI_API_URL` | Optional | Custom `https://` OpenAI-compatible completions URL (ignored in native `gemini` mode). |
| `ALLOWED_ORIGINS` | Required in prod | Comma-separated allowed browser origins (e.g., your production and preview app origins). Outside `localhost` / `127.0.0.1`, requests fail closed (`403`) when unset. |
| `AI_TIMEOUT_MS` | Optional | Upstream timeout in milliseconds (clamped `1000..30000`, default `20000`). |
| `RATE_LIMIT_MAX_REQUESTS` | Optional | Per-isolate requests per window (default `20`). |
| `RATE_LIMIT_WINDOW_MS` | Optional | Per-isolate rate limit window in ms (default `60000`). |

### Abuse Protections & Auth Note

- Strict CORS origin allowlist (fail-closed outside localhost when `ALLOWED_ORIGINS` is unset).
- `POST` + `OPTIONS` only (`405` with `Allow` header), `application/json` required (`415`), bounded `16 KB` raw body (`413`), `1000`-char message limit, `12`-message history cap, and `'user' | 'assistant'` role filtering.
- Bounded per-isolate sliding-window rate limiter (`429` with `Retry-After`). Because Edge Function isolates are stateless and scale horizontally, pair with gateway/Upstash rate limiting or flip `verify_jwt = true` in `supabase/config.toml` once member Auth sign-in is enabled.
- Structured upstream error logs redact raw keys and key prefixes (`AIza...`, `sk-...`, `Bearer ...`) and never log user prompts or return raw provider error bodies.

### Deploy Command (when ready)

```bash
supabase link --project-ref rxnmzicurxfhpxdnrkbs
supabase secrets set --env-file supabase/.env --project-ref rxnmzicurxfhpxdnrkbs
supabase functions deploy formhouse-chat
```

*(Repo code and tests verify the handler locally; confirm deployment status and live provider connectivity separately after deploying and setting secrets in Supabase.)*

## Security Guidelines

- **Never put AI provider secrets** (OpenAI, Anthropic, Gemini, etc.) or Supabase `service_role` keys in frontend code, `VITE_*` variables, or widget headers.
- Terminate provider calls in a server route or Edge Function that validates input, enforces authentication/rate limits, and reads API keys from server-side environment variables.
- `chatClient.js` validates endpoint protocols (`http:`, `https:`, or relative `/`) and blocks common provider API key headers and key prefixes in browser requests.

## Theming

Override CSS custom properties on `.fh-chat-widget`:

```css
.fh-chat-widget {
  --fh-chat-accent: #b8eb68;
  --fh-chat-bg: #1c1f1d;
  --fh-chat-surface: #222623;
  --fh-chat-border: #2f3530;
  --fh-chat-text: #eceee9;
  --fh-chat-z-index: 45;
}
```

## Verification

Run the unit tests with Node (zero extra dependencies):

```bash
node --test tests/chatClient.test.mjs tests/edgeFunction.test.mjs
```
