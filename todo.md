# todo.md

Parking lot for ideas and plans, same convention as opencode-voice-app:
one bullet per idea, with enough context that the future reader can decide
whether it's still worth doing. Remove items when done or obsolete.

## Open

- **Fix "Server Not Connected": CSP still allowlists the old server ports.**
  - *What:* `index.html:6` has `connect-src 'self' http://localhost:3847
    ws://localhost:3847 http://localhost:3848 ws://localhost:3848` — the old
    embedded markus-server ports. The renderer's fetch/SSE to the
    opencode-voice server on 4680 is blocked by the browser itself. Fix is
    one line: replace the 3847/3848 entries with `http://localhost:4680`
    (SSE is plain http, no ws needed). Server side is confirmed fine: curl
    to /api/repos returns `[]` and the CORS hook was verified live.
  - *Where surfaced:* July 2026 first runtime test — diagnosed, parked on
    user request (one-line fix + re-test next session).

- **Runtime-verify the opencode-voice swap end-to-end.**
  - *What:* the agent swap (commit `c928fd5`) passes typecheck/tests/lint
    but hasn't been driven against a live server yet. Start opencode-voice
    with `ALLOWED_ORIGINS=http://localhost:5183,null`, run `npm run
    dev:full`, send a chat message, watch streaming/tools/cancel/history.
    The SSE event mapping mirrors opencode-voice's own consumer
    (`src/lib/client/messages.ts`), but the first real chat is the proof.
  - *Where surfaced:* July 2026 agent swap with Claude.

- **Embed opencode-voice into Markus so no separate server is needed.**
  - *What:* make opencode-voice an integral part of Markus (vendored via a
    branch/subtree or spawned from a bundled build) so launching Markus is
    enough — Electron main starts the adapter-node server + opencode as
    managed child processes and stops them on quit, like the old embedded
    markus-server did but wrapping the maintained opencode-voice instead.
    Keep binding on 0.0.0.0 so the phone PWA still works against the same
    instance Markus started.
  - *Why:* today the swap (commit `c928fd5`) requires manually running the
    opencode-voice server before Markus is usable — fine for development,
    wrong for an installed app.
  - *Watch out:* packaging (Node server inside electron-builder), port
    conflicts with an already-running instance (probe /api/repos and reuse
    it, like embeddedServer.ts used to), and the auth/CORS defaults from
    the opencode-voice todo.
  - *Where surfaced:* July 2026, first dev:full runtime test with Claude.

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

- **Auth for the opencode-voice server (moved concern).**
  - *What:* the embedded server is gone (agent swap), but its replacement —
    the opencode-voice server — is LAN-open with no auth, and its API
    drives file-editing agent tools. A bearer token or similar belongs in
    opencode-voice-app, not here; tracked in that repo's todo.
  - *Where surfaced:* July 2026 code review; rescoped after the agent swap.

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

