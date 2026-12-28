import React from 'react'
import { createRoot } from 'react-dom/client'
import { ChatWidget } from './ChatWidget.jsx'

/**
 * Mounts the React ChatWidget into any DOM element or selector.
 * Returns an unmount cleanup function for easy embedding inside host apps.
 *
 * @param {HTMLElement | string} target
 * @param {Record<string, unknown>} [props]
 * @returns {() => void}
 */
export function mountChatWidget(target, props = {}) {
  const container = typeof target === 'string' ? document.querySelector(target) : target
  if (!container) {
    throw new Error('ChatWidget mount target was not found.')
  }

  const root = createRoot(container)
  root.render(<ChatWidget {...props} />)
  return () => root.unmount()
}
