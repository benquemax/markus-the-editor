/**
 * AgentWidget Component
 *
 * Main container for the Markus AI agent interface.
 * Connects to an external opencode-voice server (default localhost:4680)
 * over HTTP + SSE. Agent/model/provider configuration lives in the
 * opencode-voice app, not here.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { Loader2, WifiOff } from 'lucide-react'
import { ConversationHeader } from './ConversationHeader'
import { onCommentToAgent } from '../../lib/commentAgentBridge'
import { ChatMessage } from './ChatMessage'
import { ChatInput } from './ChatInput'
import { ConversationDebugPanel } from './ConversationDebugPanel'
import { ThinkingWidget } from './ThinkingWidget'
import {
  createMarkusClient,
  defaultServerUrl,
  toMarkusMessages,
  MarkusClient,
  MarkusConnection,
  type SessionInfo,
  type MessageEvent
} from '../../lib/markus/client'
import type { MarkusConversation, MarkusToolCallRecord } from '../../lib/markus/types'

interface AgentWidgetProps {
  workspaceFolders: string[]
  openFiles: string[]
}

export function AgentWidget({ workspaceFolders }: AgentWidgetProps) {
  // Client and connection state
  const clientRef = useRef<MarkusClient | null>(null)
  const connectionRef = useRef<MarkusConnection | null>(null)
  const repoIdRef = useRef<string | null>(null)
  const [serverConnected, setServerConnected] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)

  // Conversation state
  const [sessionInfo, setSessionInfo] = useState<SessionInfo | null>(null)
  const [conversation, setConversation] = useState<MarkusConversation | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  // Streaming state
  const [streamingContent, setStreamingContent] = useState('')
  const [streamingToolCalls, setStreamingToolCalls] = useState<MarkusToolCallRecord[]>([])

  // Mode state
  const [planningMode, setPlanningMode] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Refs for scroll handling
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const isUserScrolledUp = useRef(false)

  // Refs to capture latest state for event handlers
  const streamingContentRef = useRef(streamingContent)
  const streamingToolCallsRef = useRef(streamingToolCalls)
  streamingContentRef.current = streamingContent
  streamingToolCallsRef.current = streamingToolCalls

  // Check if user has scrolled to the bottom
  const checkIfAtBottom = useCallback(() => {
    const container = messagesContainerRef.current
    if (!container) return true
    const threshold = 100
    return container.scrollHeight - container.scrollTop - container.clientHeight < threshold
  }, [])

  // Handle scroll events
  const handleScroll = useCallback(() => {
    isUserScrolledUp.current = !checkIfAtBottom()
  }, [checkIfAtBottom])

  // Scroll to bottom
  const scrollToBottom = useCallback(() => {
    if (!isUserScrolledUp.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [])

  // Initialize client and check server connection
  useEffect(() => {
    const initClient = async () => {
      const serverUrl = defaultServerUrl()
      const client = createMarkusClient(serverUrl)
      clientRef.current = client

      try {
        // Brief retry — the server is external and may be starting up
        let connected = false
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await client.health()
            connected = true
            break
          } catch {
            if (attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, 500))
            }
          }
        }

        if (!connected) {
          throw new Error(`Cannot connect to opencode-voice server at ${serverUrl}`)
        }

        setServerConnected(true)
        setServerError(null)
      } catch (err) {
        setServerConnected(false)
        setServerError(err instanceof Error ? err.message : 'Failed to connect to server')
      }
    }

    initClient()

    // Cleanup on unmount
    return () => {
      connectionRef.current?.disconnect()
    }
  }, [])

  // Create a session when the workspace changes
  useEffect(() => {
    if (!clientRef.current || !serverConnected || workspaceFolders.length === 0) return

    const initConversation = async () => {
      try {
        // opencode repos are single-path; the first workspace folder is the
        // project root in practice
        const repoId = await clientRef.current!.ensureRepo(workspaceFolders[0])
        repoIdRef.current = repoId
        const session = await clientRef.current!.createSession(repoId)
        setSessionInfo(session)
        setConversation({
          id: session.id,
          title: session.title || 'New Conversation',
          workspaceId: repoId,
          messages: [],
          createdAt: session.time?.created ?? Date.now(),
          updatedAt: session.time?.created ?? Date.now()
        })
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to create session')
      }
    }

    initConversation()
  }, [serverConnected, workspaceFolders])

  // Connect the event stream when the session is ready
  useEffect(() => {
    if (!sessionInfo || !clientRef.current || !repoIdRef.current) return

    const connectEvents = async () => {
      connectionRef.current?.disconnect()

      const connection = clientRef.current!.connect(repoIdRef.current!, sessionInfo.id)
      connectionRef.current = connection

      connection.onMessage(handleMessageEvent)
      connection.onConnection((event) => {
        if (event.type === 'disconnected') {
          console.log('[AgentWidget] Event stream disconnected:', event.reason)
        } else if (event.type === 'error') {
          setError(event.error)
        }
      })

      try {
        await connection.connect()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to connect event stream')
      }
    }

    connectEvents()

    return () => {
      connectionRef.current?.disconnect()
    }
  }, [sessionInfo])

  // Handle streaming events.
  // Refs are updated synchronously here (not just via React renders) so that
  // back-to-back events in the same tick (e.g. chunk + complete) see
  // the latest accumulated state without waiting for a React re-render.
  const handleMessageEvent = useCallback((event: MessageEvent) => {
    switch (event.type) {
      case 'chunk':
        streamingContentRef.current += event.content
        setStreamingContent(streamingContentRef.current)
        scrollToBottom()
        break

      case 'tool_started':
        setStreamingToolCalls(prev => {
          // Deduplicate by ID to prevent doubled tool calls
          const existingIds = new Set(prev.map(tc => tc.id))
          if (existingIds.has(event.toolCall.id)) return prev
          const updated = [...prev, {
            id: event.toolCall.id,
            name: event.toolCall.name,
            arguments: event.toolCall.arguments,
            status: 'executing' as const,
            startedAt: Date.now()
          }]
          streamingToolCallsRef.current = updated
          return updated
        })
        scrollToBottom()
        break

      case 'tool_complete':
        setStreamingToolCalls(prev => {
          const updated = prev.map(tc =>
            tc.id === event.toolCallId
              ? { ...tc, status: 'complete' as const, result: event.result }
              : tc
          )
          streamingToolCallsRef.current = updated
          return updated
        })
        break

      case 'complete': {
        setIsLoading(false)
        const finalContent = streamingContentRef.current
        const finalToolCalls = streamingToolCallsRef.current

        // Add assistant message to conversation
        if (finalContent.trim() || finalToolCalls.length > 0) {
          setConversation(prev => {
            if (!prev) return prev
            return {
              ...prev,
              messages: [
                ...prev.messages,
                {
                  id: crypto.randomUUID(),
                  role: 'assistant' as const,
                  content: finalContent,
                  timestamp: Date.now(),
                  status: 'complete' as const,
                  toolCalls: finalToolCalls
                }
              ],
              updatedAt: Date.now()
            }
          })
        }
        // Reset all streaming state and refs
        streamingContentRef.current = ''
        streamingToolCallsRef.current = []
        setStreamingContent('')
        setStreamingToolCalls([])
        isUserScrolledUp.current = false
        break
      }

      case 'error':
        setIsLoading(false)
        streamingContentRef.current = ''
        streamingToolCallsRef.current = []
        setStreamingContent('')
        setStreamingToolCalls([])
        isUserScrolledUp.current = false
        setError(event.message)
        break
    }
  }, [scrollToBottom])

  // Handle sending a message
  const handleSendMessage = useCallback(async (message: string) => {
    if (!connectionRef.current || !message.trim() || isLoading) return

    setError(null)
    setIsLoading(true)
    setStreamingContent('')

    // Add user message to conversation
    setConversation(prev => {
      if (!prev) return prev
      return {
        ...prev,
        messages: [
          ...prev.messages,
          {
            id: crypto.randomUUID(),
            role: 'user' as const,
            content: message.trim(),
            timestamp: Date.now(),
            status: 'complete' as const
          }
        ],
        updatedAt: Date.now()
      }
    })

    connectionRef.current.sendMessage(message.trim(), { planningMode })
  }, [isLoading, planningMode])

  // Handle creating a new conversation
  const handleNewConversation = useCallback(async () => {
    if (!clientRef.current || !repoIdRef.current) return

    try {
      const session = await clientRef.current.createSession(repoIdRef.current)
      setSessionInfo(session)
      setConversation({
        id: session.id,
        title: session.title || 'New Conversation',
        workspaceId: repoIdRef.current,
        messages: [],
        createdAt: session.time?.created ?? Date.now(),
        updatedAt: session.time?.created ?? Date.now()
      })
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create session')
    }
  }, [])

  // Load an existing session with its message history
  const handleLoadConversation = useCallback(async (sessionId: string) => {
    if (!clientRef.current || !repoIdRef.current) return

    try {
      const { session, messages } = await clientRef.current.getSessionWithMessages(
        repoIdRef.current,
        sessionId
      )
      setSessionInfo(session)
      setConversation({
        id: session.id,
        title: session.title || 'Conversation',
        workspaceId: repoIdRef.current,
        messages: toMarkusMessages(messages),
        createdAt: session.time?.created ?? Date.now(),
        updatedAt: session.time?.updated ?? Date.now()
      })
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load session')
    }
  }, [])

  // Handle canceling the current request
  const handleCancel = useCallback(() => {
    if (!connectionRef.current) return
    connectionRef.current.cancel()
    setIsLoading(false)
    setStreamingContent('')
  }, [])

  // Settings (models, agents, providers) live in the opencode-voice web UI
  const handleOpenSettings = useCallback(() => {
    window.open(`${defaultServerUrl()}/settings`, '_blank')
  }, [])

  // Listen for @markus mentions from the comment system
  useEffect(() => {
    return onCommentToAgent((payload) => {
      if (!connectionRef.current || isLoading) return
      const message = `> ${payload.highlightedText}\n\n${payload.commentText}`
      handleSendMessage(message)
    })
  }, [handleSendMessage, isLoading])

  // Show server connection error
  if (!serverConnected) {
    return (
      <div className="h-full flex flex-col bg-muted/20">
        <div className="flex items-center justify-between px-3 py-2 border-b border-border">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Markus
          </span>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <WifiOff className="w-12 h-12 text-amber-500 mb-4" />
          <h3 className="text-lg font-medium mb-2">Server Not Connected</h3>
          <p className="text-sm text-muted-foreground mb-4">
            {serverError || 'Cannot connect to the opencode-voice server'}
          </p>
          <p className="text-xs text-muted-foreground">
            Start the opencode-voice server (default http://localhost:4680), or set
            localStorage[&quot;markus.serverUrl&quot;] to its address and reload.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col bg-muted/20">
      {/* Header */}
      <ConversationHeader
        conversation={conversation}
        client={clientRef.current}
        repoId={repoIdRef.current}
        onNewConversation={handleNewConversation}
        onLoadConversation={handleLoadConversation}
        onOpenSettings={handleOpenSettings}
      />

      {/* Messages */}
      <div
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto p-3 space-y-3 thin-scrollbar"
      >
        {conversation?.messages
          .filter((message) => !(isLoading && message.status === 'streaming'))
          .filter((message) => !message.content.startsWith('[Tool Results]'))
          .filter((message) => !(message.role === 'assistant' && !message.content.trim() && (!message.toolCalls || message.toolCalls.length === 0)))
          .map((message) => (
            <ChatMessage
              key={message.id}
              message={message}
            />
          ))}

        {/* Current response streaming in */}
        {isLoading && streamingContent && (
          <ThinkingWidget
            key="current-thinking"
            streamingContent={streamingContent}
            isThinking={true}
          />
        )}

        {/* Live tool activity during streaming */}
        {isLoading && streamingToolCalls.length > 0 && (
          <div className="rounded border border-border/30 bg-muted/20 overflow-hidden text-xs">
            <div className="flex items-center gap-2 px-2 py-1.5 text-muted-foreground border-b border-border/20">
              <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
              <span className="font-medium">Running tools</span>
            </div>
            <div className="divide-y divide-border/20 max-h-36 overflow-y-auto">
              {streamingToolCalls.map(tc => {
                const args = (tc.arguments as Record<string, unknown>) || {}
                let summary = ''
                if (tc.name === 'bash') summary = String(args.command || '').slice(0, 55)
                else if (tc.name === 'read') summary = String(args.filePath || '').slice(0, 55)
                else if (tc.name === 'write' || tc.name === 'edit') summary = String(args.filePath || '').slice(0, 55)
                else if (tc.name === 'glob' || tc.name === 'grep') summary = String(args.pattern || '').slice(0, 55)
                else if (tc.name === 'task') summary = String(args.description || '').slice(0, 55)

                return (
                  <div key={tc.id} className="flex items-center gap-2 px-2 py-1 text-muted-foreground">
                    {tc.status === 'executing'
                      ? <Loader2 className="w-2.5 h-2.5 animate-spin flex-shrink-0 text-blue-400" />
                      : <div className="w-2.5 h-2.5 rounded-full bg-green-500/60 flex-shrink-0" />
                    }
                    <span className="font-medium flex-shrink-0">{tc.name}</span>
                    {summary && <span className="truncate text-muted-foreground/60 font-mono">{summary}</span>}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Error display */}
        {error && (
          <div className="p-3 bg-destructive/10 border border-destructive/20 rounded text-sm text-destructive">
            {error}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Debug panel */}
      <div className="px-3 py-1 border-t border-border/30 flex justify-end">
        <ConversationDebugPanel conversation={conversation} />
      </div>

      {/* Input */}
      <ChatInput
        onSend={handleSendMessage}
        onCancel={handleCancel}
        isLoading={isLoading}
        planningMode={planningMode}
        onPlanningModeChange={setPlanningMode}
      />
    </div>
  )
}
