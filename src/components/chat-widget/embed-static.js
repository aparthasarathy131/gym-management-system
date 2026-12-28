/**
 * Zero-build browser runtime bridge for the static Sider export (index.html).
 * Reuses the exact same `src/lib/chatClient.js` and `ChatWidget.css` as the
 * React component (`ChatWidget.jsx`) so `npx serve .` renders the live widget
 * immediately in demo mode without needing a build step.
 *
 * Exposes `window.FormhouseChatWidget.mount(target, options)` for embedding.
 */

import {
  ChatRequestError,
  DEFAULT_GREETING,
  DEFAULT_SUGGESTED_PROMPTS,
  DEFAULT_TIMEOUT_MS,
  MAX_MESSAGE_LENGTH,
  createMessageId,
  loadStoredMessages,
  resolveChatConfig,
  saveStoredMessages,
  sendChatMessage,
} from '../../lib/chatClient.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

function createSvg(width, height, pathD, strokeWidth = 2) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')

  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', pathD)
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', String(strokeWidth))
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  return svg
}

const brandIcon = () => createSvg(18, 18, 'M5 12h14M7.5 8v8M16.5 8v8M4 10v4M20 10v4', 2.4)
const chatIcon = () =>
  createSvg(19, 19, 'M21 12a8.5 8.5 0 0 1-12.5 7.5L3 21l1.5-5.2A8.5 8.5 0 1 1 21 12Z', 2)
const closeIcon = () => createSvg(18, 18, 'M18 6 6 18M6 6l12 12', 2.1)
const trashIcon = () =>
  createSvg(16, 16, 'M3 6h18M8 6V4h8v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 1.9)
const sendIcon = () => createSvg(16, 16, 'm5 12 14-7-4 14-3.5-5.5L5 12Z', 2)

function formatTime(isoString) {
  try {
    return new Date(isoString).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
}

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag)
  if (className) node.className = className
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'text') {
      node.textContent = String(value)
    } else if (value === true) {
      node.setAttribute(key, '')
    } else {
      node.setAttribute(key, String(value))
    }
  }
  return node
}

function createGreeting(greeting) {
  return {
    id: 'welcome',
    role: 'assistant',
    content: greeting,
    createdAt: new Date().toISOString(),
  }
}

let instanceCounter = 0

/**
 * Mounts the chat widget into `target`. Returns an unmount function.
 * @param {HTMLElement | string} target
 * @param {Record<string, unknown>} [options]
 * @returns {() => void}
 */
export function mountStaticChatWidget(target, options = {}) {
  const container = typeof target === 'string' ? document.querySelector(target) : target
  if (!container) {
    throw new Error('Chat widget mount target was not found.')
  }

  const opts = {
    endpoint: typeof options.endpoint === 'string' ? options.endpoint : undefined,
    mode: typeof options.mode === 'string' ? options.mode : 'auto',
    title: typeof options.title === 'string' ? options.title : 'Formhouse Assistant',
    subtitle: typeof options.subtitle === 'string' ? options.subtitle : 'Front desk & member help',
    launcherLabel: typeof options.launcherLabel === 'string' ? options.launcherLabel : 'Ask Formhouse',
    greeting: typeof options.greeting === 'string' ? options.greeting : DEFAULT_GREETING,
    suggestedPrompts: Array.isArray(options.suggestedPrompts)
      ? options.suggestedPrompts
      : DEFAULT_SUGGESTED_PROMPTS,
    placeholder:
      typeof options.placeholder === 'string'
        ? options.placeholder
        : 'Ask about plans, classes, trainers…',
    position: options.position === 'bottom-left' ? 'bottom-left' : 'bottom-right',
    defaultOpen: Boolean(options.defaultOpen),
    storageKey:
      options.storageKey === null
        ? ''
        : typeof options.storageKey === 'string'
          ? options.storageKey
          : 'formhouse_chat_widget_v1',
    headers: options.headers && typeof options.headers === 'object' ? options.headers : undefined,
    credentials: typeof options.credentials === 'string' ? options.credentials : 'same-origin',
    timeoutMs: typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_TIMEOUT_MS,
    context: options.context && typeof options.context === 'object' ? options.context : undefined,
  }

  let resolvedConfig
  let initialConfigError = null
  try {
    resolvedConfig = resolveChatConfig({ endpoint: opts.endpoint, mode: opts.mode })
  } catch (err) {
    resolvedConfig = { mode: 'live', endpoint: opts.endpoint || '' }
    initialConfigError = err instanceof Error ? err.message : 'Invalid chat configuration.'
  }

  const idSuffix = `static-${++instanceCounter}`
  const panelId = `fh-chat-panel-${idSuffix}`
  const titleId = `fh-chat-title-${idSuffix}`
  const subtitleId = `fh-chat-subtitle-${idSuffix}`
  const inputId = `fh-chat-input-${idSuffix}`

  const stored = loadStoredMessages(opts.storageKey)
  const state = {
    isOpen: opts.defaultOpen,
    wasOpen: opts.defaultOpen,
    messages: stored.length > 0 ? stored : [createGreeting(opts.greeting)],
    inputValue: '',
    isLoading: false,
    error: initialConfigError
      ? { message: initialConfigError, retryText: null, retryable: false }
      : null,
    suggestions: [...opts.suggestedPrompts],
  }

  /** @type {AbortController | null} */
  let activeController = null

  const root = el('div', 'fh-chat-widget', { 'data-mode': resolvedConfig.mode })
  if (opts.position === 'bottom-left') {
    root.classList.add('fh-chat-widget--bottom-left')
  }

  // Persistent panel & sub-elements so focus stays intact while typing.
  const panel = el('section', 'fh-chat-panel', {
    id: panelId,
    role: 'dialog',
    'aria-modal': 'false',
    'aria-labelledby': titleId,
    'aria-describedby': subtitleId,
  })
  panel.hidden = !state.isOpen

  // Header
  const header = el('header', 'fh-chat-header')
  const brand = el('div', 'fh-chat-brand')
  const brandMark = el('span', 'fh-chat-brand-mark', { 'aria-hidden': 'true' })
  brandMark.appendChild(brandIcon())
  const brandText = el('div', 'fh-chat-brand-text')
  const titleRow = el('div', 'fh-chat-title-row')
  titleRow.appendChild(el('h2', 'fh-chat-title', { id: titleId, text: opts.title }))
  const isDemoMode = resolvedConfig.mode === 'demo'
  titleRow.appendChild(
    el('span', `fh-chat-badge${isDemoMode ? '' : ' fh-chat-badge--live'}`, {
      title: isDemoMode ? 'Using local demo responses' : 'Connected to configured backend endpoint',
      text: isDemoMode ? 'Demo' : 'Live',
    })
  )
  brandText.append(
    titleRow,
    el('p', 'fh-chat-subtitle', { id: subtitleId, text: opts.subtitle })
  )
  brand.append(brandMark, brandText)

  const headerActions = el('div', 'fh-chat-header-actions')
  const clearBtn = el('button', 'fh-chat-icon-btn', {
    type: 'button',
    'aria-label': 'Clear conversation',
    title: 'Clear conversation',
  })
  clearBtn.appendChild(trashIcon())

  const closeBtn = el('button', 'fh-chat-icon-btn', {
    type: 'button',
    'aria-label': 'Close chat',
    title: 'Close chat (Esc)',
  })
  closeBtn.appendChild(closeIcon())
  headerActions.append(clearBtn, closeBtn)
  header.append(brand, headerActions)

  // Messages log
  const messagesEl = el('div', 'fh-chat-messages', {
    role: 'log',
    'aria-live': 'polite',
    'aria-relevant': 'additions text',
    'aria-label': 'Chat messages',
  })

  // Error banner
  const errorBox = el('div', 'fh-chat-error', { role: 'alert' })
  errorBox.hidden = true
  const errorText = el('span')
  const errorActions = el('div', 'fh-chat-error-actions')
  const retryBtn = el('button', 'fh-chat-inline-btn fh-chat-inline-btn--retry', {
    type: 'button',
    text: 'Retry',
  })
  const dismissBtn = el('button', 'fh-chat-inline-btn fh-chat-inline-btn--ghost', {
    type: 'button',
    text: 'Dismiss',
  })
  errorActions.append(retryBtn, dismissBtn)
  errorBox.append(errorText, errorActions)

  // Composer
  const composerWrap = el('div', 'fh-chat-composer-wrap')
  const form = el('form', 'fh-chat-composer')
  const label = el('label', 'fh-chat-sr-only', {
    for: inputId,
    text: 'Message the Formhouse assistant',
  })
  const textarea = el('textarea', 'fh-chat-input', {
    id: inputId,
    rows: '1',
    maxlength: String(MAX_MESSAGE_LENGTH),
    placeholder: opts.placeholder,
  })
  const sendBtn = el('button', 'fh-chat-send-btn', {
    type: 'submit',
    'aria-label': 'Send message',
    title: 'Send message (Enter)',
  })
  sendBtn.appendChild(sendIcon())
  form.append(label, textarea, sendBtn)

  const footerNote = el('div', 'fh-chat-footer-note')
  footerNote.appendChild(
    el('span', '', {
      text: isDemoMode
        ? 'Demo replies run locally. Connect a backend URL for live AI.'
        : 'Connected via your configured backend endpoint.',
    })
  )
  const charCount = el('span', 'fh-chat-char-count')
  charCount.hidden = true
  footerNote.appendChild(charCount)
  composerWrap.append(form, footerNote)

  panel.append(header, messagesEl, errorBox, composerWrap)

  // Launcher
  const launcher = el('button', 'fh-chat-launcher', {
    type: 'button',
    'aria-controls': panelId,
  })
  const launcherIconWrap = el('span', 'fh-chat-launcher-icon', { 'aria-hidden': 'true' })
  const launcherLabelEl = el('span', 'fh-chat-launcher-label')
  launcher.append(launcherIconWrap, launcherLabelEl)

  root.append(panel, launcher)
  container.appendChild(root)

  function autoResize() {
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 108)}px`
  }

  function persist() {
    if (opts.storageKey) {
      saveStoredMessages(opts.storageKey, state.messages)
    }
  }

  function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight
  }

  function updateControls() {
    const hasUserMessages = state.messages.some((m) => m.role === 'user')
    clearBtn.disabled = !hasUserMessages && !state.isLoading
    sendBtn.disabled = state.isLoading || !textarea.value.trim()
    textarea.setAttribute('aria-busy', String(state.isLoading))

    const len = textarea.value.length
    if (len >= MAX_MESSAGE_LENGTH - 200) {
      charCount.textContent = `${len}/${MAX_MESSAGE_LENGTH}`
      charCount.hidden = false
    } else {
      charCount.hidden = true
    }
  }

  function renderLauncher() {
    root.classList.toggle('fh-chat-widget--open', state.isOpen)
    panel.hidden = !state.isOpen
    launcher.setAttribute('aria-expanded', String(state.isOpen))
    launcher.setAttribute(
      'aria-label',
      state.isOpen ? 'Close Formhouse chat' : `Open ${opts.launcherLabel}`
    )
    launcherIconWrap.replaceChildren(state.isOpen ? closeIcon() : chatIcon())
    if (!state.isOpen) {
      launcherIconWrap.appendChild(el('span', 'fh-chat-launcher-dot'))
    }
    launcherLabelEl.textContent = state.isOpen ? 'Close' : opts.launcherLabel
  }

  function renderMessages() {
    const frag = document.createDocumentFragment()
    const hasUserMessages = state.messages.some((m) => m.role === 'user')

    for (const msg of state.messages) {
      const wrap = el('div', `fh-chat-msg fh-chat-msg--${msg.role}`)
      wrap.appendChild(el('div', 'fh-chat-bubble', { text: msg.content }))
      const time = formatTime(msg.createdAt)
      wrap.appendChild(
        el('span', 'fh-chat-meta', {
          text: `${msg.role === 'assistant' ? 'Assistant' : 'You'}${time ? ` · ${time}` : ''}`,
        })
      )
      frag.appendChild(wrap)
    }

    const prompts = hasUserMessages ? [] : state.suggestions.length > 0 ? state.suggestions : opts.suggestedPrompts
    if (prompts.length > 0) {
      const promptWrap = el('div', 'fh-chat-prompts', {
        role: 'group',
        'aria-label': 'Suggested prompts',
      })
      promptWrap.appendChild(el('span', 'fh-chat-prompts-label', { text: 'Suggested prompts' }))
      const list = el('div', 'fh-chat-prompts-list')
      for (const prompt of prompts) {
        const btn = el('button', 'fh-chat-prompt-btn', {
          type: 'button',
          text: prompt,
          disabled: state.isLoading,
        })
        btn.addEventListener('click', () => void submitMessage(prompt))
        list.appendChild(btn)
      }
      promptWrap.appendChild(list)
      frag.appendChild(promptWrap)
    }

    if (state.isLoading) {
      const msgWrap = el('div', 'fh-chat-msg fh-chat-msg--assistant')
      const typingRow = el('div', 'fh-chat-typing-row')
      const typing = el('div', 'fh-chat-typing', {
        role: 'status',
        'aria-label': 'Assistant is typing',
      })
      typing.append(
        el('span', 'fh-chat-dot', { 'aria-hidden': 'true' }),
        el('span', 'fh-chat-dot', { 'aria-hidden': 'true' }),
        el('span', 'fh-chat-dot', { 'aria-hidden': 'true' }),
        el('span', 'fh-chat-sr-only', { text: 'Assistant is typing…' })
      )
      const cancelBtn = el('button', 'fh-chat-inline-btn fh-chat-inline-btn--ghost', {
        type: 'button',
        text: 'Cancel',
      })
      cancelBtn.addEventListener('click', cancelRequest)
      typingRow.append(typing, cancelBtn)
      msgWrap.appendChild(typingRow)
      frag.appendChild(msgWrap)
    }

    messagesEl.replaceChildren(frag)
    if (state.isOpen) {
      scrollToBottom()
    }
  }

  function renderError() {
    if (!state.error) {
      errorBox.hidden = true
      return
    }
    errorText.textContent = state.error.message
    retryBtn.hidden = !(state.error.retryable && state.error.retryText)
    retryBtn.disabled = state.isLoading
    errorBox.hidden = false
  }

  function setOpen(nextOpen) {
    state.isOpen = nextOpen
    renderLauncher()
    if (nextOpen) {
      state.wasOpen = true
      scrollToBottom()
      requestAnimationFrame(() => textarea.focus())
    } else if (state.wasOpen) {
      state.wasOpen = false
      launcher.focus()
    }
  }

  function cancelRequest() {
    if (activeController) {
      activeController.abort()
      activeController = null
    }
    state.isLoading = false
    renderMessages()
    renderError()
    updateControls()
  }

  async function submitMessage(rawText, skipAppendUser = false) {
    const text = String(rawText || '').trim()
    if (!text || state.isLoading) return

    state.error = null
    renderError()

    const historySnapshot = [...state.messages]
    if (!skipAppendUser) {
      state.messages.push({
        id: createMessageId('user'),
        role: 'user',
        content: text,
        createdAt: new Date().toISOString(),
      })
      persist()
      textarea.value = ''
      autoResize()
    }

    activeController?.abort()
    const controller = new AbortController()
    activeController = controller
    state.isLoading = true
    renderMessages()
    updateControls()

    try {
      const result = await sendChatMessage({
        message: text,
        history: historySnapshot,
        endpoint: opts.endpoint,
        mode: opts.mode,
        headers: opts.headers,
        credentials: opts.credentials,
        timeoutMs: opts.timeoutMs,
        context: opts.context,
        signal: controller.signal,
      })

      state.messages.push({
        id: createMessageId('assistant'),
        role: 'assistant',
        content: result.reply,
        createdAt: new Date().toISOString(),
        mode: result.mode,
      })
      persist()

      if (Array.isArray(result.suggestions) && result.suggestions.length > 0) {
        state.suggestions = result.suggestions
      }
    } catch (err) {
      if (err instanceof ChatRequestError && err.code === 'ABORTED') {
        return
      }
      state.error = {
        message:
          err instanceof ChatRequestError
            ? err.message
            : 'Something went wrong while sending your message. Please try again.',
        retryText: err instanceof ChatRequestError && err.retryable ? text : null,
        retryable: err instanceof ChatRequestError ? err.retryable : true,
      }
    } finally {
      if (activeController === controller) {
        activeController = null
        state.isLoading = false
        renderMessages()
        renderError()
        updateControls()
      }
    }
  }

  const onLauncherClick = () => setOpen(!state.isOpen)
  const onCloseClick = () => setOpen(false)
  const onClearClick = () => {
    cancelRequest()
    state.error = null
    state.suggestions = [...opts.suggestedPrompts]
    state.messages = [createGreeting(opts.greeting)]
    persist()
    renderMessages()
    renderError()
    updateControls()
    textarea.focus()
  }
  const onRetryClick = () => {
    if (state.error?.retryText) {
      void submitMessage(state.error.retryText, true)
    }
  }
  const onDismissClick = () => {
    state.error = null
    renderError()
  }
  const onFormSubmit = (event) => {
    event.preventDefault()
    void submitMessage(textarea.value)
  }
  const onInput = () => {
    autoResize()
    updateControls()
  }
  const onInputKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submitMessage(textarea.value)
    }
  }
  const onDocumentKeyDown = (event) => {
    if (state.isOpen && event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    }
  }

  launcher.addEventListener('click', onLauncherClick)
  closeBtn.addEventListener('click', onCloseClick)
  clearBtn.addEventListener('click', onClearClick)
  retryBtn.addEventListener('click', onRetryClick)
  dismissBtn.addEventListener('click', onDismissClick)
  form.addEventListener('submit', onFormSubmit)
  textarea.addEventListener('input', onInput)
  textarea.addEventListener('keydown', onInputKeyDown)
  document.addEventListener('keydown', onDocumentKeyDown)

  renderLauncher()
  renderMessages()
  renderError()
  updateControls()

  if (state.isOpen) {
    requestAnimationFrame(() => textarea.focus())
  }

  return () => {
    activeController?.abort()
    document.removeEventListener('keydown', onDocumentKeyDown)
    root.remove()
  }
}

if (typeof window !== 'undefined') {
  window.FormhouseChatWidget = {
    mount: mountStaticChatWidget,
  }

  const autoMount = () => {
    const target = document.getElementById('chat-widget-root')
    if (target && !target.dataset.fhChatMounted) {
      target.dataset.fhChatMounted = 'true'
      const config = window.__FORMHOUSE_CHAT_CONFIG__ || {}
      mountStaticChatWidget(target, config)
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoMount, { once: true })
  } else {
    autoMount()
  }
}
