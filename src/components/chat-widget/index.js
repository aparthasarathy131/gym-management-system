export { ChatWidget, default } from './ChatWidget.jsx'
export { mountChatWidget } from './embed.jsx'
export {
  CHAT_WIDGET_VERSION,
  ChatRequestError,
  DEFAULT_GREETING,
  DEFAULT_SUGGESTED_PROMPTS,
  DEFAULT_TIMEOUT_MS,
  MAX_MESSAGE_LENGTH,
  resolveChatConfig,
  sendChatMessage,
} from '../../lib/chatClient.js'
