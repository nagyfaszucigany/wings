# Workspace IDE

A single Python backend and a single self-contained HTML frontend.

- `main.py` — the execution server: sandbox lifecycle, filesystem API, Zig and
  Futhark compile pipelines, preview URL resolution, and the terminal/run
  WebSockets. It serves `index.html` at `/`.
- `index.html` — the built frontend: markup, styles and script in one file with
  no external requests. It talks to the API above, so every file, command and
  build happens inside the sandbox.
- `src/` — the TypeScript/React sources the frontend is built from. They are the
  source of truth; `index.html` is generated and must not be edited by hand.

## Run

```bash
pip install fastapi uvicorn e2b websockets starlette
export E2B_API_KEY=...          # required to create sandboxes
export WORKSPACE_TEMPLATE=e2bdev/nixos
python main.py                  # http://localhost:8000
```

## Build the frontend

```bash
npm install
npm run build                   # src/ -> dist/ -> index.html
```

Vite's root is `src/`, so the generated `index.html` in the repository root can
never be picked up as the build entry point. `npm run build` rewrites
`index.html` in place.
