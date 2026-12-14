<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Workspace IDE

A responsive developer workspace IDE in the browser: an AI coding agent, multi-file
code editor, interactive shell, live web preview, secrets manager, and publishing
controls — all in one app.

Originally scaffolded with [AI Studio](https://ai.studio/apps/c9125d50-7cae-474d-ad9f-4528db90c010).

## Run Locally

**Prerequisites:** Node.js 20+

1. Install dependencies:

   ```bash
   npm install
   ```

2. Set `GEMINI_API_KEY` in `.env.local` to enable the AI agent:

   ```bash
   echo "GEMINI_API_KEY=your-key" > .env.local
   ```

   The rest of the IDE (editor, shell, preview, secrets, publishing) works
   without a key; only the Agent pane needs one.

3. Run the app:

   ```bash
   npm run dev
   ```

   This starts Express in development mode with Vite middleware on
   <http://localhost:3000>. `GET /api/health` reports whether the frontend and
   the Gemini agent are ready.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Dev server with Vite middleware (dev mode, HMR) |
| `npm run build` | Production frontend build into `dist/` |
| `npm start` | Serve the built `dist/` + API in production mode |
| `npm test` | Unit tests for workspace logic |
| `npm run test:render` | Headless smoke test that mounts the app and fails on console errors |
| `npm run lint` | TypeScript type check |

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | — | Enables the AI agent |
| `PORT` | `3000` | Listen port |
| `HOST` / `WORKSPACE_HOST` | all interfaces | Bind address |
| `WORKSPACE_DIST_DIR` | `dist` | Static build location |
| `DISABLE_HMR` | — | Set `true` to disable file watching |

## Project Layout

```
server.ts                     Express server: static/dev serving + /api/agent/chat
src/App.tsx                   App shell, state, persistence, layout
src/components/FileTree.tsx   Workspace file explorer
src/components/Overlays.tsx   Command palette, tab switcher, chat drawer
src/components/panes/         Agent, code editor, preview, shell, secrets, publishing
src/lib/workspaceLogic.ts     Pure workspace logic (parsing, shell, bundling, validation)
scripts/smoke-render.tsx      Headless render smoke test
```
