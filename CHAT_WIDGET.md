# Formhouse Chat Widget

A polished, embeddable chat widget styled to match **FORMHOUSE** (`#171918` / `#1c1f1d` surfaces and `#b8eb68` lime accent). It works immediately in **demo mode** and uses a provider-ready request function (`src/lib/chatClient.js`) that can be pointed at a secure backend proxy later.

## Files

- `src/lib/chatClient.js` — Provider-ready request client, endpoint resolver, response normalizer, `ChatRequestError`, safe `localStorage` helpers, and Formhouse-aware demo responder.
- `src/components/chat-widget/ChatWidget.jsx` — Idiomatic React 18 component for Vite / bundler apps.
- `src/components/chat-widget/ChatWidget.css` — Scoped `.fh-chat-*` styles with `--fh-chat-*` CSS custom properties, responsive desktop panel / mobile sheet, and `prefers-reduced-motion` support.
- `src/components/chat-widget/embed.jsx` — `mountChatWidget(target, props)` React DOM helper.
- `src/components/chat-widget/index.js` — Barrel exports for React apps.
- `src/components/chat-widget/embed-static.js` — Zero-build ES module bridge used by `index.html` (reuses the exact same `chatClient.js` and `ChatWidget.css`).
- `tests/chatClient.test.mjs` — Automated unit tests using Node’s built-in test runner.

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
node --test tests/chatClient.test.mjs
```
