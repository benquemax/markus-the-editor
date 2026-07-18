/**
 * Markus Client Library
 *
 * Client for connecting to the opencode-voice server.
 */

export {
  MarkusClient,
  MarkusConnection,
  createMarkusClient,
  defaultServerUrl,
  toMarkusMessages,
  type SessionInfo,
  type RepoInfo,
  type OpencodeMessage,
  type OpencodePart,
  type MessageOptions,
  type ToolCallInfo,
  type ToolCallResult,
  type ConnectionEvent,
  type MessageEvent,
  type EventHandler
} from './client'
