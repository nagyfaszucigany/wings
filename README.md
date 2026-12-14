# Workspace IDE

Two files, no build step, no third-party frontend dependencies.

- `main.py` — the execution server: sandbox lifecycle, filesystem API, Zig and
  Futhark compile pipelines, preview URL resolution, and the terminal/run
  WebSockets. It also serves `index.html` at `/`.
- `index.html` — the whole frontend: markup, styles and script in one file. It
  talks to the API above, so every file, command and build happens inside the
  sandbox.

## Run

```bash
pip install fastapi uvicorn e2b websockets starlette
export E2B_API_KEY=...          # required to create sandboxes
export WORKSPACE_TEMPLATE=e2bdev/nixos
python main.py                  # http://localhost:8000
```

Open <http://localhost:8000> and press **Start sandbox**.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/workspaces` | Create a sandbox, or attach to an existing id |
| GET | `/api/workspaces/{id}` | Current status |
| POST | `/api/workspaces/{id}/pause` | Pause and snapshot |
| DELETE | `/api/workspaces/{id}` | Kill and forget |
| GET/POST/DELETE | `/api/workspaces/{id}/file` | Read, write, remove a file |
| GET | `/api/workspaces/{id}/files` | List a directory |
| POST | `/api/workspaces/{id}/directory` | Create a directory |
| POST | `/api/workspaces/{id}/move` | Move or rename |
| GET | `/api/workspaces/{id}/preview` | Public HTTPS URL for a port |
| POST | `/api/workspaces/{id}/compile` | Build and run Zig or Futhark |
| POST | `/api/workspaces/{id}/tools` | Re-check the toolchain |
| WS | `/ws/workspaces/{id}/terminal` | Interactive PTY |
| WS | `/ws/workspaces/{id}/run` | Stream a command's output |
