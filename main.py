import asyncio
import json
import os
import re
import shlex
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

import uvicorn
from e2b import Sandbox
from e2b.sandbox.filesystem.filesystem import EntryInfo
from e2b.sandbox.commands.command_handle import PtySize
from e2b.sandbox_sync.commands.command_handle import CommandExitException, CommandHandle
from fastapi import Body, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from starlette.websockets import WebSocketState

WORKSPACE_TEMPLATE = os.environ.get("WORKSPACE_TEMPLATE", "e2bdev/nixos")
FALLBACK_TEMPLATE = "base"
WORKSPACE_ROOT = "/home/user/workspace"
DEFAULT_TIMEOUT_SECONDS = 3600
DEFAULT_PTY_COLUMNS = 80
DEFAULT_PTY_ROWS = 24
DEFAULT_PREVIEW_PORT = 3000
DEFAULT_FUTHARK_BACKEND = "multicore"
COMMAND_TIMEOUT_SECONDS = 600.0
PTY_TIMEOUT_SECONDS = 0.0
SNAPSHOT_LIFECYCLE: Dict[str, Any] = {"on_timeout": "pause", "auto_resume": True}
PACKAGE_INSTALL_TIMEOUT_SECONDS = 1800.0
TOOL_REPAIRABLE_STATUSES = {"ready", "paused", "running"}
WEB_ROOT = os.path.dirname(os.path.abspath(__file__))
INDEX_FILE_NAME = "index.html"
FUTHARK_BACKENDS = {"c", "multicore"}
ZIG_SOURCE_SUFFIXES = (".zig",)
FUTHARK_SOURCE_SUFFIXES = (".fut",)
NAME_PATTERN = re.compile(r"^[A-Za-z0-9._+-]+$")
PACKAGE_SPECS = {
    "zig": ["nixpkgs.zig"],
    "futhark": ["nixpkgs.futhark"],
}
PACKAGE_ATTRS = {
    "zig": ["nixpkgs.zig", "zig"],
    "futhark": ["nixpkgs.futhark", "futhark"],
}
PROFILE_SCRIPT_LINES = (
    "mkdir -p /home/user",
    "cat > /home/user/.profile <<'WORKSPACE_PROFILE'",
    'export PATH="$HOME/.nix-profile/bin:$PATH"',
    'export NIX_PATH="nixpkgs=https://github.com/NixOS/nixpkgs/archive/nixos-unstable.tar.gz"',
    "cd /home/user/workspace 2>/dev/null || true",
    "WORKSPACE_PROFILE",
)
SHELL_PROFILE_EXPORTS = "\n".join(PROFILE_SCRIPT_LINES)


class WorkspaceRequestError(RuntimeError):
    def __init__(self, message: str = "The workspace request failed.") -> None:
        super().__init__(message)


class WorkspaceCreationError(WorkspaceRequestError):
    def __init__(self, message: str = "The sandbox could not be created.") -> None:
        super().__init__(message)


class WorkspaceNotFoundError(WorkspaceRequestError):
    def __init__(self, message: str = "The requested workspace is not registered.") -> None:
        super().__init__(message)


class WorkspaceGoneError(WorkspaceRequestError):
    def __init__(self, message: str = "The sandbox is no longer available.") -> None:
        super().__init__(message)


class InvalidPathError(WorkspaceRequestError):
    def __init__(self, message: str = "The filesystem path is not valid.") -> None:
        super().__init__(message)


class CompilationError(WorkspaceRequestError):
    def __init__(self, message: str = "The compilation request is not valid.") -> None:
        super().__init__(message)


class TerminalSession:
    def __init__(
        self,
        pty_id: str,
        pid: int,
        handle: CommandHandle,
        handle_rpc: Any,
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        self.pty_id = pty_id
        self.pid = pid
        self.handle = handle
        self.handle_rpc = handle_rpc
        self.loop = loop
        self.closed = False
        self.reader: Optional[asyncio.Task] = None

    def write(self, data: str) -> None:
        if self.closed:
            raise WorkspaceGoneError("The terminal session is already closed.")
        self.handle.send_stdin(data)

    def resize(self, columns: int, rows: int) -> None:
        if self.closed:
            raise WorkspaceGoneError("The terminal session is already closed.")
        self.handle_rpc.resize(
            self.pid,
            PtySize(rows=rows, cols=columns),
        )

    def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        try:
            self.handle.kill()
        except Exception:
            pass


@dataclass
class WorkspaceSession:
    workspace_id: str
    sandbox: Sandbox
    template_id: str
    status: str
    created_at: float
    root_path: str = WORKSPACE_ROOT
    active_ptys: Dict[str, TerminalSession] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class WorkspaceRegistry:
    def __init__(self) -> None:
        self._sessions: Dict[str, WorkspaceSession] = {}
        self._mutex = asyncio.Lock()

    def get(self, workspace_id: str) -> WorkspaceSession:
        session = self._sessions.get(workspace_id)
        if session is None:
            raise WorkspaceNotFoundError("The requested workspace is not registered.")
        return session

    def has(self, workspace_id: str) -> bool:
        return workspace_id in self._sessions

    def list_ids(self) -> List[str]:
        return list(self._sessions.keys())

    async def add(self, session: WorkspaceSession) -> WorkspaceSession:
        async with self._mutex:
            self._sessions[session.workspace_id] = session
        return session

    async def discard(self, workspace_id: str) -> Optional[WorkspaceSession]:
        async with self._mutex:
            return self._sessions.pop(workspace_id, None)

    async def shutdown(self) -> List[str]:
        async with self._mutex:
            sessions = list(self._sessions.values())
            self._sessions.clear()
        terminated: List[str] = []
        for session in sessions:
            for terminal in list(session.active_ptys.values()):
                terminal.close()
            session.active_ptys.clear()
            try:
                await asyncio.to_thread(session.sandbox.kill)
                terminated.append(session.workspace_id)
            except Exception:
                continue
        return terminated


class WorkspaceCreateRequest(BaseModel):
    workspace_id: Optional[str] = None
    template: Optional[str] = None


class FileWriteRequest(BaseModel):
    path: str
    content: str


class DirectoryCreateRequest(BaseModel):
    path: str


class MoveRequest(BaseModel):
    source: str
    destination: str


class CompileRequest(BaseModel):
    target_file: str
    backend_type: Optional[str] = None


class RunRequest(BaseModel):
    command: str


def resolve_workspace_path(raw_path: str) -> str:
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise InvalidPathError("A filesystem path is required.")
    if "\x00" in raw_path:
        raise InvalidPathError("A filesystem path cannot contain a NUL character.")
    candidate = raw_path.strip()
    if not candidate.startswith("/"):
        candidate = f"{WORKSPACE_ROOT}/{candidate.lstrip('./')}"
    return os.path.normpath(candidate)


def resolve_target_path(raw_path: str) -> str:
    trimmed = raw_path.strip()
    if not trimmed:
        raise InvalidPathError("A target file is required.")
    absolute = os.path.normpath(trimmed)
    relative = os.path.normpath(f"{WORKSPACE_ROOT}/{trimmed.lstrip('./')}")
    if trimmed.startswith("/"):
        return absolute
    return absolute if absolute.startswith(WORKSPACE_ROOT) else relative


def entry_to_payload(entry: EntryInfo) -> Dict[str, Any]:
    entry_type = getattr(entry, "type", None)
    is_directory = str(entry_type) == "FileType.DIR" or getattr(entry_type, "value", None) == "dir"
    size_value = getattr(entry, "size", None)
    return {
        "name": getattr(entry, "name", ""),
        "path": getattr(entry, "path", ""),
        "is_directory": bool(is_directory),
        "size": None if is_directory or size_value is None else int(size_value),
    }


def describe_exception(error: BaseException) -> str:
    message = str(error).strip()
    if message:
        return message
    return error.__class__.__name__


def http_error_for(error: BaseException) -> HTTPException:
    if isinstance(error, InvalidPathError):
        return HTTPException(status_code=400, detail=str(error))
    if isinstance(error, WorkspaceNotFoundError):
        return HTTPException(status_code=404, detail=str(error))
    if isinstance(error, WorkspaceCreationError):
        return HTTPException(status_code=502, detail=str(error))
    if isinstance(error, WorkspaceGoneError):
        return HTTPException(status_code=410, detail=str(error))
    if isinstance(error, CompilationError):
        return HTTPException(status_code=422, detail=str(error))
    return HTTPException(status_code=500, detail=describe_exception(error))


def template_candidates(requested: Optional[str]) -> List[str]:
    candidates: List[str] = []
    for candidate in (requested, WORKSPACE_TEMPLATE, FALLBACK_TEMPLATE):
        if candidate and candidate not in candidates:
            candidates.append(candidate)
    return candidates


def create_sandbox(template: str) -> Sandbox:
    return Sandbox.create(
        template=template,
        timeout=DEFAULT_TIMEOUT_SECONDS,
        lifecycle=SNAPSHOT_LIFECYCLE,
        metadata={"workspace": "workspace"},
    )


def connect_sandbox(sandbox_id: str) -> Sandbox:
    return Sandbox.connect(
        sandbox_id,
        timeout=DEFAULT_TIMEOUT_SECONDS,
        on_resume="restore",
    )


def provision_workspace_root(sandbox: Sandbox) -> None:
    for directory in ("/home/user", WORKSPACE_ROOT):
        try:
            sandbox.files.make_dir(directory)
        except Exception:
            continue


def tool_available(sandbox: Sandbox, tool: str) -> bool:
    result = sandbox.commands.run(
        f"command -v {shlex.quote(tool)}",
        cwd="/home/user",
        timeout=60,
    )
    return result.exit_code == 0 and bool((result.stdout or "").strip())


def install_package(sandbox: Sandbox, tool: str) -> bool:
    attempt_commands = [
        f"nix-env -iA {' '.join(PACKAGE_ATTRS[tool])}",
        f"nix profile add {' '.join(PACKAGE_SPECS[tool])}",
        f"nix-env -iA {' '.join(PACKAGE_SPECS[tool])}",
    ]
    for command in attempt_commands:
        try:
            sandbox.commands.run(
                command,
                cwd="/home/user",
                timeout=PACKAGE_INSTALL_TIMEOUT_SECONDS,
            )
        except Exception:
            continue
        if tool_available(sandbox, tool):
            return True
    return False


def ensure_toolchain(sandbox: Sandbox) -> List[str]:
    missing: List[str] = []
    for tool in ("zig", "futhark"):
        try:
            present = tool_available(sandbox, tool)
        except Exception:
            present = False
        if not present:
            installed = install_package(sandbox, tool)
            if not installed:
                missing.append(tool)
    try:
        sandbox.commands.run(SHELL_PROFILE_EXPORTS, cwd="/home/user", timeout=120)
    except Exception:
        pass
    return missing


def configure_terminal_profile(sandbox: Sandbox) -> None:
    try:
        sandbox.commands.run(SHELL_PROFILE_EXPORTS, cwd="/home/user", timeout=120)
    except Exception:
        return


def refresh_status(session: WorkspaceSession) -> str:
    try:
        running = session.sandbox.is_running()
    except Exception:
        running = session.status == "running"
    if running:
        if session.status in {"paused", "terminated"}:
            session.status = "running"
    elif session.status not in {"terminated"}:
        session.status = "paused"
    return session.status


def resume_if_needed(session: WorkspaceSession) -> str:
    status = refresh_status(session)
    if status == "paused":
        try:
            session.sandbox = connect_sandbox(session.sandbox.sandbox_id)
            session.status = "running"
        except Exception as error:
            raise WorkspaceGoneError(
                f"The sandbox could not be resumed: {describe_exception(error)}"
            )
    return session.status


def await_session(session: WorkspaceSession, action: Callable[[], Any]) -> Any:
    return action()


async def run_in_sandbox(session: WorkspaceSession, action: Callable[[Any], Any]) -> Any:
    def execute() -> Any:
        resume_if_needed(session)
        return action(session.sandbox)

    try:
        return await asyncio.to_thread(execute)
    except WorkspaceRequestError as error:
        raise http_error_for(error)
    except Exception as error:
        raise http_error_for(WorkspaceGoneError(describe_exception(error)))


async def initialize_workspace(
    workspace_id: str,
    template: Optional[str],
) -> WorkspaceSession:
    loop = asyncio.get_running_loop()

    def bootstrap() -> Tuple[Sandbox, str]:
        last_error: Optional[BaseException] = None
        for candidate in template_candidates(template):
            try:
                sandbox = create_sandbox(candidate)
            except Exception as error:
                last_error = error
                continue
            try:
                provision_workspace_root(sandbox)
                configure_terminal_profile(sandbox)
                ensure_toolchain(sandbox)
            except Exception as error:
                last_error = error
                try:
                    sandbox.kill()
                except Exception:
                    pass
                continue
            return sandbox, candidate
        raise WorkspaceCreationError(
            "The sandbox could not be created: "
            + describe_exception(last_error or RuntimeError("unknown error"))
        )

    sandbox, resolved_template = await asyncio.to_thread(bootstrap)
    session = WorkspaceSession(
        workspace_id=workspace_id,
        sandbox=sandbox,
        template_id=resolved_template,
        status="ready",
        created_at=time.time(),
        root_path=WORKSPACE_ROOT,
    )
    return session


async def attach_workspace(
    workspace_id: str,
    template: Optional[str],
) -> WorkspaceSession:
    def bootstrap() -> Sandbox:
        sandbox = connect_sandbox(workspace_id)
        provision_workspace_root(sandbox)
        configure_terminal_profile(sandbox)
        return sandbox

    try:
        sandbox = await asyncio.to_thread(bootstrap)
    except Exception as error:
        raise http_error_for(
            WorkspaceCreationError(
                "The sandbox could not be connected: " + describe_exception(error)
            )
        )
    return WorkspaceSession(
        workspace_id=workspace_id,
        sandbox=sandbox,
        template_id=template or WORKSPACE_TEMPLATE,
        status="ready",
        created_at=time.time(),
        root_path=WORKSPACE_ROOT,
    )


async def ensure_session(workspace_id: str) -> WorkspaceSession:
    session = registry.get(workspace_id)
    if session.status == "terminated":
        raise WorkspaceGoneError("The workspace has been terminated.")
    await asyncio.to_thread(resume_if_needed, session)
    return session


async def websocket_send(websocket: WebSocket, payload: Dict[str, Any]) -> None:
    if websocket.application_state != WebSocketState.CONNECTED:
        return
    try:
        await websocket.send_text(json.dumps(payload))
    except Exception:
        return


async def websocket_error(websocket: WebSocket, message: str) -> None:
    await websocket_send(websocket, {"type": "error", "data": message})


def parse_client_message(raw: str) -> Optional[Dict[str, Any]]:
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict):
        return None
    return payload


def coerce_dimension(value: Any, fallback: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return fallback
    if parsed < 1:
        return fallback
    return min(parsed, 1000)


async def close_registry() -> None:
    await registry.shutdown()


async def workspace_exception_handler(request: Any, error: WorkspaceRequestError) -> JSONResponse:
    status_code = 500
    if isinstance(error, InvalidPathError):
        status_code = 400
    elif isinstance(error, WorkspaceNotFoundError):
        status_code = 404
    elif isinstance(error, WorkspaceCreationError):
        status_code = 502
    elif isinstance(error, WorkspaceGoneError):
        status_code = 410
    elif isinstance(error, CompilationError):
        status_code = 422
    return JSONResponse(status_code=status_code, content={"detail": str(error)})


app = FastAPI(title="Workspace Execution Server")
app.add_exception_handler(WorkspaceRequestError, workspace_exception_handler)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
registry = WorkspaceRegistry()


@app.get("/api/health")
async def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "workspaces": len(registry.list_ids()),
        "root_path": WORKSPACE_ROOT,
        "template": WORKSPACE_TEMPLATE,
    }


@app.get("/api/workspaces")
async def list_workspaces() -> List[Dict[str, Any]]:
    payload: List[Dict[str, Any]] = []
    for workspace_id in registry.list_ids():
        session = registry.get(workspace_id)
        payload.append(
            {
                "workspace_id": session.workspace_id,
                "status": session.status,
                "template_id": session.template_id,
                "created_at": session.created_at,
                "active_terminals": len(session.active_ptys),
            }
        )
    return payload


@app.post("/api/workspaces")
async def create_workspace(payload: Optional[WorkspaceCreateRequest] = Body(default=None)) -> Dict[str, Any]:
    request = payload or WorkspaceCreateRequest()
    if request.workspace_id:
        existing = registry.get(request.workspace_id) if registry.has(request.workspace_id) else None
        if existing is not None and existing.status != "terminated":
            try:
                await asyncio.to_thread(resume_if_needed, existing)
            except WorkspaceRequestError as error:
                raise http_error_for(error)
            existing.status = "ready"
            return {
                "workspace_id": existing.workspace_id,
                "status": existing.status,
                "root_path": existing.root_path,
            }
        session = await attach_workspace(request.workspace_id, request.template)
    else:
        session = await initialize_workspace(str(uuid.uuid4()), request.template)
    await registry.add(session)
    session.status = "ready"
    return {
        "workspace_id": session.workspace_id,
        "status": session.status,
        "root_path": session.root_path,
    }


@app.get("/api/workspaces/{workspace_id}")
async def get_workspace(workspace_id: str) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    status = await asyncio.to_thread(refresh_status, session)
    return {"workspace_id": workspace_id, "status": status}


@app.post("/api/workspaces/{workspace_id}/pause")
async def pause_workspace(workspace_id: str) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    if session.status == "terminated":
        raise http_error_for(WorkspaceGoneError("The workspace has been terminated."))

    def pause() -> None:
        session.sandbox.pause()

    try:
        await asyncio.to_thread(pause)
    except Exception as error:
        raise http_error_for(WorkspaceGoneError(describe_exception(error)))
    session.status = "paused"
    for terminal in list(session.active_ptys.values()):
        terminal.close()
    session.active_ptys.clear()
    return {"status": session.status}


@app.delete("/api/workspaces/{workspace_id}")
async def delete_workspace(workspace_id: str) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    for terminal in list(session.active_ptys.values()):
        terminal.close()
    session.active_ptys.clear()

    def terminate() -> None:
        session.sandbox.kill()

    try:
        await asyncio.to_thread(terminate)
    except Exception:
        pass
    session.status = "terminated"
    await registry.discard(workspace_id)
    return {"status": "terminated"}


@app.get("/api/workspaces/{workspace_id}/files")
async def list_files(
    workspace_id: str,
    path: str = Query(default=WORKSPACE_ROOT),
) -> List[Dict[str, Any]]:
    session = registry.get(workspace_id)
    resolved = resolve_workspace_path(path)
    entries = await run_in_sandbox(
        session,
        lambda sandbox: sandbox.files.list(resolved, depth=1),
    )
    return [entry_to_payload(entry) for entry in entries]


@app.get("/api/workspaces/{workspace_id}/file")
async def read_file(
    workspace_id: str,
    path: str = Query(...),
) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    resolved = resolve_workspace_path(path)
    content = await run_in_sandbox(
        session,
        lambda sandbox: sandbox.files.read(resolved, format="text"),
    )
    return {"path": resolved, "content": content}


@app.post("/api/workspaces/{workspace_id}/file")
async def write_file(workspace_id: str, payload: FileWriteRequest) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    resolved = resolve_workspace_path(payload.path)
    parent = os.path.dirname(resolved)

    def write(sandbox: Sandbox) -> None:
        if parent and parent != "/":
            try:
                sandbox.files.make_dir(parent)
            except Exception:
                pass
        sandbox.files.write(resolved, payload.content)

    await run_in_sandbox(session, write)
    return {"success": True, "path": resolved}


@app.delete("/api/workspaces/{workspace_id}/file")
async def delete_file(
    workspace_id: str,
    path: str = Query(...),
) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    resolved = resolve_workspace_path(path)
    if resolved in {"/", WORKSPACE_ROOT}:
        raise http_error_for(InvalidPathError("The workspace root cannot be removed."))
    await run_in_sandbox(session, lambda sandbox: sandbox.files.remove(resolved))
    return {"success": True}


@app.post("/api/workspaces/{workspace_id}/directory")
async def create_directory(workspace_id: str, payload: DirectoryCreateRequest) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    resolved = resolve_workspace_path(payload.path)
    await run_in_sandbox(session, lambda sandbox: sandbox.files.make_dir(resolved))
    return {"success": True}


@app.post("/api/workspaces/{workspace_id}/move")
async def move_entry(workspace_id: str, payload: MoveRequest) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    source = resolve_workspace_path(payload.source)
    destination = resolve_workspace_path(payload.destination)
    if not NAME_PATTERN.match(os.path.basename(destination)):
        raise http_error_for(InvalidPathError("The destination name is not valid."))
    command = f"mv {shlex.quote(source)} {shlex.quote(destination)}"

    def move(sandbox: Sandbox) -> None:
        result = sandbox.commands.run(command, cwd=WORKSPACE_ROOT, timeout=120)
        if result.exit_code != 0:
            raise WorkspaceRequestError((result.stderr or "The move failed.").strip())

    await run_in_sandbox(session, move)
    return {"success": True}


@app.get("/api/workspaces/{workspace_id}/preview")
async def preview_url(
    workspace_id: str,
    port: int = Query(default=DEFAULT_PREVIEW_PORT),
) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    if port < 1 or port > 65535:
        raise http_error_for(InvalidPathError("A TCP port must be between 1 and 65535."))
    host = await run_in_sandbox(session, lambda sandbox: sandbox.get_host(port))
    return {"port": port, "url": f"https://{host}"}


def build_compile_command(
    sandbox: Sandbox,
    target_file: str,
    backend_type: str,
) -> str:
    normalized = target_file.strip()
    if normalized.endswith(ZIG_SOURCE_SUFFIXES):
        build_script = os.path.join(os.path.dirname(normalized) or ".", "build.zig")
        has_build = sandbox.files.exists(
            build_script if build_script.startswith("/") else f"{WORKSPACE_ROOT}/{build_script}"
        )
        if has_build:
            return "zig build run"
        if normalized.endswith("build.zig"):
            return "zig build -Doptimize=Debug --summary all"
        quoted = shlex.quote(normalized)
        return f"zig build-exe {quoted} -femit-bin=program.zig && ./program.zig"
    if normalized.endswith(FUTHARK_SOURCE_SUFFIXES):
        quoted = shlex.quote(normalized)
        return f"futhark {backend_type} {quoted} -o program && ./program"
    if normalized.endswith(".sh"):
        return f"bash {shlex.quote(normalized)}"
    raise CompilationError(
        "Only Zig and Futhark sources can be compiled; provide a .zig or .fut file."
    )


@app.post("/api/workspaces/{workspace_id}/compile")
async def compile_target(workspace_id: str, payload: CompileRequest) -> Dict[str, Any]:
    session = registry.get(workspace_id)
    backend = (payload.backend_type or DEFAULT_FUTHARK_BACKEND).strip().lower()
    if backend not in FUTHARK_BACKENDS:
        raise http_error_for(
            CompilationError("The backend must be either 'c' or 'multicore'.")
        )
    target = payload.target_file.strip()
    if not target:
        raise http_error_for(InvalidPathError("A target file is required."))
    relative_target = os.path.normpath(target).lstrip("/")

    def compile_and_run(sandbox: Sandbox) -> Dict[str, Any]:
        absolute_target = resolve_target_path(target)
        if not sandbox.files.exists(absolute_target):
            raise CompilationError("The target file does not exist in the workspace.")
        command = build_compile_command(sandbox, relative_target, backend)
        try:
            result = sandbox.commands.run(
                command,
                cwd=WORKSPACE_ROOT,
                background=False,
                timeout=COMMAND_TIMEOUT_SECONDS,
            )
        except CommandExitException as error:
            return {
                "stdout": error.stdout or "",
                "stderr": error.stderr or "",
                "exit_code": int(error.exit_code),
            }
        return {
            "stdout": result.stdout or "",
            "stderr": result.stderr or "",
            "exit_code": int(result.exit_code),
        }

    try:
        return await run_in_sandbox(session, compile_and_run)
    except HTTPException:
        raise
    except WorkspaceRequestError as error:
        raise http_error_for(error)


@app.websocket("/ws/workspaces/{workspace_id}/terminal")
async def terminal_socket(websocket: WebSocket, workspace_id: str) -> None:
    await websocket.accept()
    if not registry.has(workspace_id):
        await websocket_error(websocket, "The requested workspace is not registered.")
        await websocket.close(code=4404)
        return

    session = registry.get(workspace_id)
    loop = asyncio.get_running_loop()
    size = PtySize(rows=DEFAULT_PTY_ROWS, cols=DEFAULT_PTY_COLUMNS)

    def forward(chunk: bytes) -> None:
        if not chunk:
            return
        text = chunk.decode("utf-8", errors="replace")
        asyncio.run_coroutine_threadsafe(
            websocket_send(websocket, {"type": "output", "data": text}),
            loop,
        )

    def open_terminal() -> CommandHandle:
        resume_if_needed(session)
        return session.sandbox.pty.create(
            size,
            cwd=WORKSPACE_ROOT,
            timeout=PTY_TIMEOUT_SECONDS,
        )

    try:
        handle = await asyncio.to_thread(open_terminal)
    except WorkspaceRequestError as error:
        await websocket_error(websocket, str(error))
        await websocket.close(code=4404)
        return
    except Exception as error:
        await websocket_error(websocket, describe_exception(error))
        await websocket.close(code=4500)
        return

    pty_id = str(uuid.uuid4())
    terminal = TerminalSession(
        pty_id=pty_id,
        pid=handle.pid,
        handle=handle,
        handle_rpc=session.sandbox.pty,
        loop=loop,
    )
    session.active_ptys[pty_id] = terminal

    def pump() -> None:
        try:
            handle.wait(on_pty=forward)
        except Exception:
            pass
        finally:
            session.active_ptys.pop(pty_id, None)
            asyncio.run_coroutine_threadsafe(
                websocket_send(websocket, {"type": "exit", "code": 0}),
                loop,
            )

    terminal.reader = asyncio.create_task(asyncio.to_thread(pump))
    await websocket_send(websocket, {"type": "ready", "data": pty_id})

    try:
        while True:
            parsed = parse_client_message(await websocket.receive_text())
            if parsed is None:
                await websocket_error(websocket, "Invalid terminal message payload.")
                continue
            message_type = parsed.get("type")
            if message_type == "input":
                data = parsed.get("data")
                if not isinstance(data, str):
                    await websocket_error(websocket, "Field 'data' must be a string.")
                    continue
                try:
                    terminal.write(data)
                except Exception as error:
                    await websocket_error(websocket, describe_exception(error))
                    break
            elif message_type == "resize":
                columns = coerce_dimension(parsed.get("cols"), DEFAULT_PTY_COLUMNS)
                rows = coerce_dimension(parsed.get("rows"), DEFAULT_PTY_ROWS)
                size = PtySize(rows=rows, cols=columns)
                try:
                    terminal.resize(columns, rows)
                except Exception as error:
                    await websocket_error(websocket, describe_exception(error))
                    break
            else:
                await websocket_error(websocket, "Unsupported terminal message type.")
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        terminal.close()
        session.active_ptys.pop(pty_id, None)
        if terminal.reader is not None:
            terminal.reader.cancel()


@app.websocket("/ws/workspaces/{workspace_id}/run")
async def run_socket(websocket: WebSocket, workspace_id: str) -> None:
    await websocket.accept()
    if not registry.has(workspace_id):
        await websocket_error(websocket, "The requested workspace is not registered.")
        await websocket.close(code=4404)
        return
    session = registry.get(workspace_id)
    loop = asyncio.get_running_loop()
    queue: "asyncio.Queue[Dict[str, Any]]" = asyncio.Queue()
    active_handle: Dict[str, Optional[CommandHandle]] = {"handle": None}

    def emit(payload: Dict[str, Any]) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, payload)

    def stdout_callback(chunk: str) -> None:
        if chunk:
            emit({"type": "stdout", "data": chunk})

    def stderr_callback(chunk: str) -> None:
        if chunk:
            emit({"type": "stderr", "data": chunk})

    def execute(command: str) -> None:
        try:
            resume_if_needed(session)
            handle = session.sandbox.commands.run(
                command,
                cwd=WORKSPACE_ROOT,
                background=True,
                stdin=True,
                timeout=COMMAND_TIMEOUT_SECONDS,
                on_stdout=stdout_callback,
                on_stderr=stderr_callback,
                retain_output=False,
            )
            active_handle["handle"] = handle
            try:
                result = handle.wait()
                exit_code = int(result.exit_code)
            except CommandExitException as error:
                exit_code = int(error.exit_code)
            except Exception as error:
                emit({"type": "stderr", "data": describe_exception(error) + "\n"})
                exit_code = 1
            emit({"type": "exit", "code": exit_code})
        except WorkspaceRequestError as error:
            emit({"type": "stderr", "data": str(error) + "\n"})
            emit({"type": "exit", "code": 1})
        finally:
            active_handle["handle"] = None

    async def drain() -> None:
        while True:
            payload = await queue.get()
            await websocket_send(websocket, payload)
            if payload.get("type") == "exit":
                return

    worker: Optional[asyncio.Task] = None
    drainer: Optional[asyncio.Task] = None

    try:
        while True:
            message = await websocket.receive_text()
            parsed = parse_client_message(message)
            if parsed is None:
                await websocket_error(websocket, "Invalid run message payload.")
                continue
            command = parsed.get("command")
            if not isinstance(command, str) or not command.strip():
                await websocket_error(websocket, "Field 'command' must be a nonempty string.")
                continue
            if worker is not None and not worker.done():
                await websocket_error(websocket, "A command is already running.")
                continue
            worker = asyncio.create_task(asyncio.to_thread(execute, command))
            drainer = asyncio.create_task(drain())
            await asyncio.gather(worker, drainer, return_exceptions=True)
            worker = None
            drainer = None
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        handle = active_handle.get("handle")
        if handle is not None:
            try:
                handle.kill()
            except Exception:
                pass
        for task in (worker, drainer):
            if task is not None and not task.done():
                task.cancel()


@app.post("/api/workspaces/{workspace_id}/tools")
async def ensure_workspace_tools(workspace_id: str) -> Dict[str, Any]:
    session = registry.get(workspace_id)

    def repair(sandbox: Sandbox) -> List[str]:
        provision_workspace_root(sandbox)
        return ensure_toolchain(sandbox)

    missing = await run_in_sandbox(session, repair)
    session.status = "ready" if session.status not in TOOL_REPAIRABLE_STATUSES else session.status
    return {"missing": missing, "status": session.status}


@app.get("/")
async def serve_index() -> Any:
    index_path = os.path.join(WEB_ROOT, INDEX_FILE_NAME)
    if os.path.isfile(index_path):
        return FileResponse(index_path)
    return JSONResponse(
        {
            "service": "workspace-execution-server",
            "frontend": "not found",
            "root_path": WORKSPACE_ROOT,
        }
    )


@app.on_event("shutdown")
async def shutdown_event() -> None:
    await close_registry()


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
