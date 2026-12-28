import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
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
import './ChatWidget.css'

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

function BrandMarkIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 12h14M7.5 8v8M16.5 8v8M4 10v4M20 10v4"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChatBubbleIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M21 12a8.5 8.5 0 0 1-12.5 7.5L3 21l1.5-5.2A8.5 8.5 0 1 1 21 12Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M18 6 6 18M6 6l12 12"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 6h18M8 6V4h8v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="m5 12 14-7-4 14-3.5-5.5L5 12Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function createGreetingMessage(greeting) {
  return {
    id: 'welcome',
    role: 'assistant',
    content: greeting,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Embeddable-style React chat widget for FORMHOUSE.
 * Works immediately in demo mode when no backend endpoint is configured,
 * and sends POST requests through `sendChatMessage` when `endpoint` or
 * `VITE_CHAT_API_URL` is provided. Never pass AI provider secrets from the client.
 */
export function ChatWidget({
  endpoint,
  mode = 'auto',
  title = 'Formhouse Assistant',
  subtitle = 'Front desk & member help',
  launcherLabel = 'Ask Formhouse',
  greeting = DEFAULT_GREETING,
  suggestedPrompts = DEFAULT_SUGGESTED_PROMPTS,
  placeholder = 'Ask about plans, classes, trainers…',
  position = 'bottom-right',
  defaultOpen = false,
  storageKey = 'formhouse_chat_widget_v1',
  headers,
  credentials = 'same-origin',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  context,
  onSend,
  onError,
  className = '',
}) {
  const reactId = useId().replace(/:/g, '')
  const panelId = `fh-chat-panel-${reactId}`
  const titleId = `fh-chat-title-${reactId}`
  const subtitleId = `fh-chat-subtitle-${reactId}`
  const inputId = `fh-chat-input-${reactId}`

  const resolvedConfig = useMemo(() => {
    try {
      return { ...resolveChatConfig({ endpoint, mode }), configError: null }
    } catch (err) {
      return {
        mode: 'live',
        endpoint: endpoint || '',
        configError: err instanceof Error ? err.message : 'Invalid chat configuration.',
      }
    }
  }, [endpoint, mode])

  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [messages, setMessages] = useState(() => {
    const stored = loadStoredMessages(storageKey)
    return stored.length > 0 ? stored : [createGreetingMessage(greeting)]
  })
  const [inputValue, setInputValue] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [errorState, setErrorState] = useState(() =>
    resolvedConfig.configError
      ? { message: resolvedConfig.configError, retryText: null, retryable: false }
      : null
  )
  const [dynamicSuggestions, setDynamicSuggestions] = useState(suggestedPrompts)

  const launcherRef = useRef(null)
  const inputRef = useRef(null)
  const messagesEndRef = useRef(null)
  const abortControllerRef = useRef(null)
  const wasOpenRef = useRef(defaultOpen)

  const hasUserMessages = messages.some((m) => m.role === 'user')
  const isDemoMode = resolvedConfig.mode === 'demo'

  useEffect(() => {
    if (resolvedConfig.configError) {
      setErrorState({
        message: resolvedConfig.configError,
        retryText: null,
        retryable: false,
      })
    }
  }, [resolvedConfig.configError])

  useEffect(() => {
    if (storageKey) {
      saveStoredMessages(storageKey, messages)
    }
  }, [messages, storageKey])

  useEffect(() => {
    if (isOpen) {
      const frame = requestAnimationFrame(() => {
        inputRef.current?.focus()
      })
      wasOpenRef.current = true
      return () => cancelAnimationFrame(frame)
    }

    if (wasOpenRef.current) {
      launcherRef.current?.focus()
      wasOpenRef.current = false
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [isOpen, messages, isLoading])

  useEffect(() => {
    if (!isOpen) return undefined
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setIsOpen(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isOpen])

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort()
    }
  }, [])

  const autoResizeInput = useCallback((el) => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`
  }, [])

  const handleSubmitMessage = useCallback(
    async (rawText, { skipAppendUser = false } = {}) => {
      const text = rawText.trim()
      if (!text || isLoading) return

      setErrorState(null)

      const historySnapshot = messages
      if (!skipAppendUser) {
        const userMessage = {
          id: createMessageId('user'),
          role: 'user',
          content: text,
          createdAt: new Date().toISOString(),
        }
        setMessages((prev) => [...prev, userMessage])
        setInputValue('')
        if (inputRef.current) {
          inputRef.current.style.height = 'auto'
        }
      }

      abortControllerRef.current?.abort()
      const controller = new AbortController()
      abortControllerRef.current = controller
      setIsLoading(true)

      try {
        const result = onSend
          ? await onSend({
              message: text,
              history: historySnapshot,
              signal: controller.signal,
            })
          : await sendChatMessage({
              message: text,
              history: historySnapshot,
              endpoint,
              mode,
              headers,
              credentials,
              timeoutMs,
              context,
              signal: controller.signal,
            })

        const replyText =
          typeof result === 'string' ? result : result && typeof result.reply === 'string' ? result.reply : ''

        if (!replyText.trim()) {
          throw new ChatRequestError('No reply text was returned.', {
            code: 'INVALID_RESPONSE',
            retryable: true,
          })
        }

        const assistantMessage = {
          id: createMessageId('assistant'),
          role: 'assistant',
          content: replyText.trim(),
          createdAt: new Date().toISOString(),
          mode: typeof result === 'object' && result?.mode ? result.mode : resolvedConfig.mode,
        }

        setMessages((prev) => [...prev, assistantMessage])
        if (typeof result === 'object' && Array.isArray(result?.suggestions) && result.suggestions.length > 0) {
          setDynamicSuggestions(result.suggestions)
        }
      } catch (err) {
        if (err instanceof ChatRequestError && err.code === 'ABORTED') {
          return
        }

        const safeMessage =
          err instanceof ChatRequestError
            ? err.message
            : 'Something went wrong while sending your message. Please try again.'
        const retryable = err instanceof ChatRequestError ? err.retryable : true

        setErrorState({
          message: safeMessage,
          retryText: retryable ? text : null,
          retryable,
        })
        onError?.(err)
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null
          setIsLoading(false)
        }
      }
    },
    [
      context,
      credentials,
      endpoint,
      headers,
      isLoading,
      messages,
      mode,
      onError,
      onSend,
      resolvedConfig.mode,
      timeoutMs,
    ]
  )

  const handleFormSubmit = (event) => {
    event.preventDefault()
    void handleSubmitMessage(inputValue)
  }

  const handleInputKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void handleSubmitMessage(inputValue)
    }
  }

  const handleCancelRequest = () => {
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    setIsLoading(false)
  }

  const handleClearConversation = () => {
    handleCancelRequest()
    setErrorState(null)
    setDynamicSuggestions(suggestedPrompts)
    setMessages([createGreetingMessage(greeting)])
    inputRef.current?.focus()
  }

  const rootClassName = [
    'fh-chat-widget',
    position === 'bottom-left' ? 'fh-chat-widget--bottom-left' : '',
    isOpen ? 'fh-chat-widget--open' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const promptsToShow = hasUserMessages ? [] : dynamicSuggestions.length > 0 ? dynamicSuggestions : suggestedPrompts

  return (
    <div className={rootClassName} data-mode={resolvedConfig.mode}>
      {isOpen && (
        <section
          id={panelId}
          className="fh-chat-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          aria-describedby={subtitleId}
        >
          <header className="fh-chat-header">
            <div className="fh-chat-brand">
              <span className="fh-chat-brand-mark" aria-hidden="true">
                <BrandMarkIcon />
              </span>
              <div className="fh-chat-brand-text">
                <div className="fh-chat-title-row">
                  <h2 id={titleId} className="fh-chat-title">
                    {title}
                  </h2>
                  <span
                    className={`fh-chat-badge${isDemoMode ? '' : ' fh-chat-badge--live'}`}
                    title={isDemoMode ? 'Using local demo responses' : 'Connected to configured backend endpoint'}
                  >
                    {isDemoMode ? 'Demo' : 'Live'}
                  </span>
                </div>
                <p id={subtitleId} className="fh-chat-subtitle">
                  {subtitle}
                </p>
              </div>
            </div>

            <div className="fh-chat-header-actions">
              <button
                type="button"
                className="fh-chat-icon-btn"
                onClick={handleClearConversation}
                disabled={!hasUserMessages && !isLoading}
                aria-label="Clear conversation"
                title="Clear conversation"
              >
                <TrashIcon />
              </button>
              <button
                type="button"
                className="fh-chat-icon-btn"
                onClick={() => setIsOpen(false)}
                aria-label="Close chat"
                title="Close chat (Esc)"
              >
                <CloseIcon />
              </button>
            </div>
          </header>

          <div
            className="fh-chat-messages"
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label="Chat messages"
          >
            {messages.map((message) => (
              <div key={message.id} className={`fh-chat-msg fh-chat-msg--${message.role}`}>
                <div className="fh-chat-bubble">{message.content}</div>
                <span className="fh-chat-meta">
                  {message.role === 'assistant' ? 'Assistant' : 'You'}
                  {formatTime(message.createdAt) ? ` · ${formatTime(message.createdAt)}` : ''}
                </span>
              </div>
            ))}

            {promptsToShow.length > 0 && (
              <div className="fh-chat-prompts" role="group" aria-label="Suggested prompts">
                <span className="fh-chat-prompts-label">Suggested prompts</span>
                <div className="fh-chat-prompts-list">
                  {promptsToShow.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="fh-chat-prompt-btn"
                      onClick={() => void handleSubmitMessage(prompt)}
                      disabled={isLoading}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isLoading && (
              <div className="fh-chat-msg fh-chat-msg--assistant">
                <div className="fh-chat-typing-row">
                  <div className="fh-chat-typing" role="status" aria-label="Assistant is typing">
                    <span className="fh-chat-dot" aria-hidden="true" />
                    <span className="fh-chat-dot" aria-hidden="true" />
                    <span className="fh-chat-dot" aria-hidden="true" />
                    <span className="fh-chat-sr-only">Assistant is typing…</span>
                  </div>
                  <button
                    type="button"
                    className="fh-chat-inline-btn fh-chat-inline-btn--ghost"
                    onClick={handleCancelRequest}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {errorState && (
            <div className="fh-chat-error" role="alert">
              <span>{errorState.message}</span>
              <div className="fh-chat-error-actions">
                {errorState.retryable && errorState.retryText && (
                  <button
                    type="button"
                    className="fh-chat-inline-btn fh-chat-inline-btn--retry"
                    onClick={() => void handleSubmitMessage(errorState.retryText, { skipAppendUser: true })}
                    disabled={isLoading}
                  >
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  className="fh-chat-inline-btn fh-chat-inline-btn--ghost"
                  onClick={() => setErrorState(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <div className="fh-chat-composer-wrap">
            <form className="fh-chat-composer" onSubmit={handleFormSubmit}>
              <label htmlFor={inputId} className="fh-chat-sr-only">
                Message the Formhouse assistant
              </label>
              <textarea
                id={inputId}
                ref={inputRef}
                className="fh-chat-input"
                rows={1}
                value={inputValue}
                maxLength={MAX_MESSAGE_LENGTH}
                placeholder={placeholder}
                onChange={(event) => {
                  setInputValue(event.target.value)
                  autoResizeInput(event.target)
                }}
                onKeyDown={handleInputKeyDown}
                aria-busy={isLoading}
              />
              <button
                type="submit"
                className="fh-chat-send-btn"
                disabled={isLoading || !inputValue.trim()}
                aria-label="Send message"
                title="Send message (Enter)"
              >
                <SendIcon />
              </button>
            </form>

            <div className="fh-chat-footer-note">
              <span>
                {isDemoMode
                  ? 'Demo replies run locally. Connect a backend URL for live AI.'
                  : 'Connected via your configured backend endpoint.'}
              </span>
              {inputValue.length >= MAX_MESSAGE_LENGTH - 200 && (
                <span className="fh-chat-char-count">
                  {inputValue.length}/{MAX_MESSAGE_LENGTH}
                </span>
              )}
            </div>
          </div>
        </section>
      )}

      <button
        ref={launcherRef}
        type="button"
        className="fh-chat-launcher"
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label={isOpen ? 'Close Formhouse chat' : `Open ${launcherLabel}`}
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <span className="fh-chat-launcher-icon" aria-hidden="true">
          {isOpen ? <CloseIcon /> : <ChatBubbleIcon />}
          {!isOpen && <span className="fh-chat-launcher-dot" />}
        </span>
        <span className="fh-chat-launcher-label">{isOpen ? 'Close' : launcherLabel}</span>
      </button>
    </div>
  )
}

export default ChatWidget
