/**
 * Client for the execution server in main.py.
 *
 * The IDE keeps its optimistic local state for instant feedback; every
 * mutation is mirrored to the sandbox so the workspace on disk is the source
 * of truth when the tab reloads.
 */

const WORKSPACE_ROOT = '/home/user/workspace';
const WORKSPACE_STORAGE_KEY = 'workspace_ide_sandbox_v1';

export interface RemoteEntry {
  name: string;
  path: string;
  is_directory: boolean;
  size: number | null;
}

export interface CompileResult {
  stdout: string;
  stderr: string;
  exit_code: number;
}

export interface ServerHealth {
  status: string;
  workspaces: number;
  root_path: string;
  template: string;
}

export interface RunHandlers {
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onExit?: (code: number) => void;
  onError?: (message: string) => void;
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function toQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }

  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const init: RequestInit = {
    method,
    headers: { Accept: 'application/json' },
  };

  if (body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }

  let response: Response;

  try {
    response = await fetch(`${path}${toQuery(params)}`, init);
  } catch (error) {
    throw new ApiError(
      `Cannot reach the execution server. ${error instanceof Error ? error.message : ''}`.trim(),
      0,
    );
  }

  const raw = await response.text();
  let parsed: unknown = null;

  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw;
    }
  }

  if (!response.ok) {
    const detail =
      parsed && typeof parsed === 'object' && 'detail' in parsed
        ? String((parsed as { detail: unknown }).detail)
        : typeof parsed === 'string' && parsed
          ? parsed
          : response.statusText;

    throw new ApiError(detail || `Request failed (${response.status})`, response.status);
  }

  return parsed as T;
}

export function readStoredWorkspaceId(): string | null {
  try {
    return window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeWorkspaceId(workspaceId: string): void {
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspaceId);
  } catch {
    // Storage may be unavailable; the in-memory id still works for this session.
  }
}

export function clearStoredWorkspaceId(): void {
  try {
    window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    // Ignore unavailable storage.
  }
}

export function joinWorkspacePath(name: string): string {
  return `${WORKSPACE_ROOT}/${name.replace(/^\/+/, '')}`;
}

export function relativeWorkspacePath(absolutePath: string): string {
  const prefix = `${WORKSPACE_ROOT}/`;
  return absolutePath.startsWith(prefix) ? absolutePath.slice(prefix.length) : absolutePath;
}

export function isWorkspacePath(absolutePath: string): boolean {
  return absolutePath === WORKSPACE_ROOT || absolutePath.startsWith(`${WORKSPACE_ROOT}/`);
}

export function getHealth(): Promise<ServerHealth> {
  return request<ServerHealth>('GET', '/api/health');
}

export function createWorkspace(existingId?: string | null): Promise<{
  workspace_id: string;
  status: string;
  root_path: string;
}> {
  return request('POST', '/api/workspaces', existingId ? { workspace_id: existingId } : {});
}

export function getWorkspaceStatus(workspaceId: string): Promise<{
  workspace_id: string;
  status: string;
}> {
  return request('GET', `/api/workspaces/${workspaceId}`);
}

export function pauseWorkspace(workspaceId: string): Promise<{ status: string }> {
  return request('POST', `/api/workspaces/${workspaceId}/pause`);
}

export function deleteWorkspace(workspaceId: string): Promise<{ status: string }> {
  return request('DELETE', `/api/workspaces/${workspaceId}`);
}

export function checkToolchain(workspaceId: string): Promise<{
  missing: string[];
  status: string;
}> {
  return request('POST', `/api/workspaces/${workspaceId}/tools`);
}

export function listFiles(
  workspaceId: string,
  path: string = WORKSPACE_ROOT,
): Promise<RemoteEntry[]> {
  return request<RemoteEntry[]>(
    'GET',
    `/api/workspaces/${workspaceId}/files`,
    undefined,
    { path },
  );
}

export function readFile(
  workspaceId: string,
  path: string,
): Promise<{ path: string; content: string }> {
  return request('GET', `/api/workspaces/${workspaceId}/file`, undefined, { path });
}

export function writeFile(
  workspaceId: string,
  path: string,
  content: string,
): Promise<{ success: boolean; path: string }> {
  return request('POST', `/api/workspaces/${workspaceId}/file`, { path, content });
}

export function removeFile(
  workspaceId: string,
  path: string,
): Promise<{ success: boolean }> {
  return request('DELETE', `/api/workspaces/${workspaceId}/file`, undefined, { path });
}

export function makeDirectory(
  workspaceId: string,
  path: string,
): Promise<{ success: boolean }> {
  return request('POST', `/api/workspaces/${workspaceId}/directory`, { path });
}

export function moveEntry(
  workspaceId: string,
  source: string,
  destination: string,
): Promise<{ success: boolean }> {
  return request('POST', `/api/workspaces/${workspaceId}/move`, { source, destination });
}

export function resolvePreview(
  workspaceId: string,
  port: number,
): Promise<{ port: number; url: string }> {
  return request('GET', `/api/workspaces/${workspaceId}/preview`, undefined, { port });
}

export function compileTarget(
  workspaceId: string,
  targetFile: string,
  backendType: 'c' | 'multicore',
): Promise<CompileResult> {
  return request<CompileResult>('POST', `/api/workspaces/${workspaceId}/compile`, {
    target_file: targetFile,
    backend_type: backendType,
  });
}

function socketUrl(path: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}${path}`;
}

export interface RunSocket {
  close: () => void;
}

export function runCommandStream(
  workspaceId: string,
  command: string,
  handlers: RunHandlers,
): RunSocket {
  const socket = new WebSocket(socketUrl(`/ws/workspaces/${workspaceId}/run`));
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  };

  socket.addEventListener('open', () => {
    socket.send(JSON.stringify({ command }));
  });

  socket.addEventListener('message', (event) => {
    let payload: { type?: string; data?: string; code?: number } | null = null;

    try {
      payload = JSON.parse(String(event.data));
    } catch {
      return;
    }

    if (!payload) return;

    if (payload.type === 'stdout') {
      handlers.onStdout?.(payload.data ?? '');
    } else if (payload.type === 'stderr') {
      handlers.onStderr?.(payload.data ?? '');
    } else if (payload.type === 'exit') {
      handlers.onExit?.(typeof payload.code === 'number' ? payload.code : 0);
      close();
    } else if (payload.type === 'error') {
      handlers.onError?.(payload.data ?? 'The command failed.');
    }
  });

  socket.addEventListener('error', () => {
    handlers.onError?.('The command stream could not be opened.');
  });

  return { close };
}

export interface TerminalSocket {
  send: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

export function openTerminal(
  workspaceId: string,
  onOutput: (chunk: string) => void,
  onClose: () => void,
): TerminalSocket {
  const socket = new WebSocket(socketUrl(`/ws/workspaces/${workspaceId}/terminal`));
  let ready = false;
  const pending: string[] = [];

  socket.addEventListener('open', () => {
    ready = true;
    for (const entry of pending.splice(0)) socket.send(entry);
  });

  socket.addEventListener('message', (event) => {
    let payload: { type?: string; data?: string } | null = null;

    try {
      payload = JSON.parse(String(event.data));
    } catch {
      return;
    }

    if (!payload) return;

    if (payload.type === 'output') {
      onOutput(payload.data ?? '');
    } else if (payload.type === 'exit') {
      onClose();
    }
  });

  const sendRaw = (payload: Record<string, unknown>) => {
    const encoded = JSON.stringify(payload);
    if (ready) socket.send(encoded);
    else pending.push(encoded);
  };

  return {
    send: (data: string) => sendRaw({ type: 'input', data }),
    resize: (cols: number, rows: number) => sendRaw({ type: 'resize', cols, rows }),
    close: () => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    },
  };
}
