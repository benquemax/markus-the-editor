# todo.md

Parking lot for ideas and plans, same convention as opencode-voice-app:
one bullet per idea, with enough context that the future reader can decide
whether it's still worth doing. Remove items when done or obsolete.

## Open

- **Replace all three agent stacks with opencode-voice-app.**
  - *What:* delete `electron/markus/` agent code (legacy `multiAgent.ts` +
    `agents/*`, `thoughtLoop/`, and `agency/`, ~15k lines) and make Markus a
    client of the opencode-voice-app server (`~/Git/opencode-voice-app`,
    prod port 4680), which already wraps opencode, sessions, repos, MCP
    management, and STT/TTS. Markus's renderer already speaks HTTP+WS to a
    local server, so this is a backend swap, not a rearchitecture.
  - *Why:* three coexisting agent generations are the biggest maintenance
    burden in the repo; opencode-voice is the maintained implementation and
    one shared backend gives desktop and phone the same session list.
  - *First bite:* wire the chat UI to opencode-voice's session API and
    delete `multiAgent.ts` first — oldest stack, nothing depends on it.
  - *Where surfaced:* July 2026 refresh planning with Claude.

- **Mobile via opencode-voice PWA first; Capacitor only if a native-only
  need appears.**
  - *What:* the phone story is opencode-voice-app, which is already a PWA
    (`@vite-pwa/sveltekit`) — serve over HTTPS, Add to Home Screen. If
    app-store distribution, background audio / lock-screen push-to-talk,
    push notifications, or wake lock become needed, add Capacitor: either
    a thin shell (`server.url` → hosted instance; trivial, Android/sideload
    friendly, Apple review dislikes it) or an `adapter-static` frontend
    build with `/api` pointed at the hosted server (CORS/auth needed,
    offline shell, native plugins).
  - *Why:* the SvelteKit app is adapter-node full-stack — its server routes
    can't run inside Capacitor's WebView, so the server stays on a host
    either way. Markus itself stays desktop-only: node-pty terminal, local
    git and FS don't translate to mobile (that's the code-server journey).
  - *Where surfaced:* July 2026 mobile planning with Claude.

- **Upgrade Electron 31 → current.**
  - *What:* bump Electron (31.7.7 today) and ride the same mechanical pass
    for React 19, Vite, vitest 3, eslint 9 flat config, electron-builder.
  - *Why:* Electron 31 went EOL ~Jan 2025; Chromium 126 is ~2 years of
    missed security patches. The single most important refresh item.
  - *Where surfaced:* July 2026 code review.

- **Add a per-launch bearer token to the embedded server.**
  - *What:* generate a token in the main process, require it on the
    Express+WS API, hand it to the renderer via `markus:getServerUrl`.
  - *Why:* the localhost server (`server.ts:55-80`) has permissive CORS and
    no auth, and its API drives file-editing agent tools — any local
    process can use it. Still applies (as CORS/auth) after the
    opencode-voice swap.
  - *Where surfaced:* July 2026 code review.

- **Fix vcat PDF rendering in packaged builds.**
  - *What:* delete `findNodeBinary()` in
    `electron/terminal/vcat/vcatPath.ts` and spawn `process.execPath` with
    `ELECTRON_RUN_AS_NODE=1`; add `pdfjs-dist` to `asarUnpack` (or esbuild-
    bundle `vcat-render.mjs`).
  - *Why:* packaged apps put `vcat-render.mjs` in `resources/vcat/` while
    `pdfjs-dist` stays inside `app.asar`, unresolvable by the system node
    that `findNodeBinary()` hunts for — PDF rendering almost certainly
    fails when packaged even though dev works.
  - *Where surfaced:* July 2026 code review.

- **Delete `@xterm/addon-webgl` from package.json.**
  - *What:* remove the dependency.
  - *Why:* deliberately never loaded (transparency conflict, comment at
    `TerminalInstance.tsx:73-76`) — dead weight.
  - *Where surfaced:* July 2026 code review.

- **Delete the legacy `markus:*` IPC conversation path.**
  - *What:* remove `electron/markus/handlers.ts` and `transport/ipc.ts`;
    the renderer only uses them for conversation list/delete
    (`ConversationHeader.tsx:32,56`) — move those two calls to HTTP.
  - *Why:* one transport (HTTP+WS) instead of two; mostly subsumed by the
    opencode-voice swap but worth doing even before it.
  - *Where surfaced:* July 2026 code review.
