/**
 * Vite Dev-Server Middleware for DeepSeek Harness (DSH) ACP
 *
 * Exposes `/api/dsh/*` HTTP + Server-Sent Events (SSE) endpoints inside Vite's
 * dev server (`npm run dev:web` and `npm run dev`) backed by the exact same
 * `CollaboratorService` (`dsh --profile acp`) that Electron uses.
 *
 * This lets developers run, test, and iterate on the full Markus Collaborator
 * and Verifier Subagent workflow directly inside the web browser.
 */

import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import type { Plugin } from 'vite'
import { CollaboratorService } from './collaboratorService'
import type { CollaboratorTurnRequest, DshSettings, DshStreamEvent } from './types'

/**
 * Resolves a browser-supplied workspace path to an existing local directory.
 * Virtual browser paths (e.g. `/workspace` or `/local/...`) fall back to the
 * host project directory so `dsh --profile acp` always runs in a valid cwd.
 */
function resolveRealCwd(cwd?: string): string {
  if (cwd && !cwd.startsWith('/workspace') && !cwd.startsWith('/local/') && fs.existsSync(cwd)) {
    return cwd
  }
  return process.cwd()
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  return (raw ? JSON.parse(raw) : {}) as T
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(data))
}

export function dshDevMiddlewarePlugin(): Plugin {
  let service: CollaboratorService | null = null

  const getService = () => {
    if (!service) {
      service = new CollaboratorService()
    }
    return service
  }

  return {
    name: 'markus-dsh-dev-middleware',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || ''
        if (!url.startsWith('/api/dsh/')) {
          return next()
        }

        const svc = getService()
        const pathname = url.split('?')[0]

        try {
          // Server-Sent Events stream for live collaborator + verifier updates
          if (pathname === '/api/dsh/events' && req.method === 'GET') {
            res.statusCode = 200
            res.setHeader('Content-Type', 'text/event-stream')
            res.setHeader('Cache-Control', 'no-cache')
            res.setHeader('Connection', 'keep-alive')
            res.flushHeaders?.()

            const writeEvent = (event: DshStreamEvent) => {
              res.write(`data: ${JSON.stringify(event)}\n\n`)
            }

            // Send initial status immediately on connect
            writeEvent({ type: 'status', status: svc.getStatus() })
            const unsub = svc.subscribe(writeEvent)

            req.on('close', () => {
              unsub()
            })
            return
          }

          if (pathname === '/api/dsh/status' && req.method === 'GET') {
            return sendJson(res, 200, svc.getStatus())
          }

          if (pathname === '/api/dsh/settings' && req.method === 'GET') {
            return sendJson(res, 200, svc.getSettings())
          }

          if (pathname === '/api/dsh/settings' && req.method === 'POST') {
            const patch = await readJsonBody<Partial<DshSettings>>(req)
            return sendJson(res, 200, svc.updateSettings(patch))
          }

          if (pathname === '/api/dsh/mcp/discover' && req.method === 'GET') {
            return sendJson(res, 200, svc.discoverMcpServers())
          }

          if (pathname === '/api/dsh/runtime' && req.method === 'GET') {
            return sendJson(res, 200, svc.getRuntimeInfo())
          }

          if (pathname === '/api/dsh/runtime/install-bundled' && req.method === 'POST') {
            const result = await svc.installBundledDsh()
            return sendJson(res, 200, result)
          }

          if (pathname === '/api/dsh/connect' && req.method === 'POST') {
            const body = await readJsonBody<{ cwd?: string }>(req)
            const status = await svc.connect(resolveRealCwd(body.cwd))
            return sendJson(res, 200, status)
          }

          if (pathname === '/api/dsh/session/new' && req.method === 'POST') {
            const body = await readJsonBody<{ cwd?: string }>(req)
            const status = await svc.newSession(resolveRealCwd(body.cwd))
            return sendJson(res, 200, status)
          }

          if (pathname === '/api/dsh/session/config' && req.method === 'POST') {
            const body = await readJsonBody<{ configId: string; value: string }>(req)
            const configOptions = await svc.setConfigOption(body.configId, body.value)
            return sendJson(res, 200, { success: true, configOptions })
          }

          if (pathname === '/api/dsh/prompt' && req.method === 'POST') {
            const body = await readJsonBody<CollaboratorTurnRequest>(req)
            const reqWithCwd: CollaboratorTurnRequest = {
              ...body,
              cwd: resolveRealCwd(body.cwd)
            }
            void svc.runTurn(reqWithCwd)
            return sendJson(res, 200, { success: true })
          }

          if (pathname === '/api/dsh/verify' && req.method === 'POST') {
            const body = await readJsonBody<{
              cwd?: string
              activeFilePath?: string | null
              comments?: CollaboratorTurnRequest['comments']
            }>(req)
            void svc.verifyWorkspaceNow({ ...body, cwd: resolveRealCwd(body.cwd) })
            return sendJson(res, 200, { success: true })
          }

          if (pathname === '/api/dsh/cancel' && req.method === 'POST') {
            svc.cancel()
            return sendJson(res, 200, { success: true })
          }

          if (pathname === '/api/dsh/permission' && req.method === 'POST') {
            const body = await readJsonBody<{
              requestId: string
              optionId: 'allow-once' | 'reject-once' | 'cancel'
            }>(req)
            svc.resolvePermission(body.requestId, body.optionId)
            return sendJson(res, 200, { success: true })
          }

          return sendJson(res, 404, { error: 'Not found' })
        } catch (err) {
          return sendJson(res, 500, {
            success: false,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      })

      server.httpServer?.once('close', () => {
        void service?.disconnect()
        service = null
      })
    }
  }
}
