import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileTypeGlyph } from './components/FileIcons';
import { FileTree } from './components/FileTree';
import { AgentIcon, ICONS, SvgIcon } from './components/Icons';
import {
  AppSwitcher,
  ChatsDrawer,
  CommandPalette,
  FloatingPipPreview,
  QuickActionDrawer,
  type PaletteItem,
} from './components/Overlays';
import { AgentPane } from './components/panes/AgentPane';
import { CodeEditorPane } from './components/panes/CodeEditorPane';
import {
  DeveloperPane,
  PreviewPane,
  PublishingPane,
  ReadmePane,
  SecretsPane,
  ShellPane,
  UserSettingsPane,
  WorkflowsPane,
} from './components/panes/WorkspacePanes';
import {
  DEFAULT_FILES,
  DEFAULT_SECRETS,
  DEFAULT_WORKFLOWS,
  PANE_DESCRIPTIONS,
  PANE_TITLES,
} from './lib/workspaceData';
import {
  ApiError,
  checkToolchain,
  clearStoredWorkspaceId,
  compileTarget,
  createWorkspace,
  deleteWorkspace,
  getHealth,
  getWorkspaceStatus,
  joinWorkspacePath,
  listFiles,
  makeDirectory,
  moveEntry,
  openTerminal,
  pauseWorkspace,
  readFile,
  readStoredWorkspaceId,
  relativeWorkspacePath,
  removeFile,
  resolvePreview,
  runCommandStream,
  storeWorkspaceId,
  writeFile,
  type RunSocket,
  type TerminalSocket,
} from './lib/serverApi';
import {
  MAX_AGENT_FILES,
  executeShellCommand,
  getFileCategory,
  getLanguageForFile,
  getOwnFile,
  hasOwnFile,
  isPreviewAssetFile,
  parseAgentFileEdits,
  prioritizeWorkspaceFilesForAgent,
  validateNewFileName,
  type ShellExecutionResult,
} from './lib/workspaceLogic';
import type {
  AgentFileEdit,
  AgentMessage,
  ChatSession,
  DeploymentRecord,
  OpenTab,
  PaneType,
  QuickActionId,
  SecretEntry,
  SshKeyRecord,
  UserSettingsState,
  WorkflowItem,
  WorkspaceFile,
} from './types/workspace';

const MAX_SYNC_FILE_BYTES = 512 * 1024;

const STORAGE_KEYS = {
  files: 'workspace_ide_files_v1',
  secrets: 'workspace_ide_secrets_v1',
  settings: 'workspace_ide_settings_v1',
  workflows: 'workspace_ide_workflows_v1',
  chats: 'workspace_ide_chats_v1',
  deployments: 'workspace_ide_deployments_v1',
  sshKeys: 'workspace_ide_ssh_keys_v1',
  tabs: 'workspace_ide_tabs_v1',
  activeTabId: 'workspace_ide_active_tab_v1',
};

const DEFAULT_SETTINGS: UserSettingsState = {
  agentPosition: 'leftSidebar',
  agentAudio: true,
  agentPush: false,
  autoPreview: true,
  forwardPorts: 'automatic',
  fontSize: 14,
  indentSize: 2,
  wordWrap: false,
  theme: 'Dark',
};

const DEFAULT_TABS: OpenTab[] = [
  { id: 'tab-agent', pane: 'agent', title: 'Agent', timestamp: 1 },
  { id: 'tab-preview', pane: 'preview', title: 'Preview', timestamp: 2 },
];

const VALID_PANES = new Set<PaneType>([
  'agent',
  'publishing',
  'preview',
  'secrets',
  'shell',
  'userSettings',
  'workflows',
  'readme',
  'codeEditor',
  'developer',
]);

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function readFilesStorage(
  key: string,
  fallback: Record<string, WorkspaceFile>,
): Record<string, WorkspaceFile> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return fallback;
    const clean: Record<string, WorkspaceFile> = {};
    for (const entryKey of Object.keys(parsed)) {
      if (entryKey === '__proto__' || entryKey === 'constructor' || entryKey === 'prototype') {
        continue;
      }
      const item = parsed[entryKey];
      if (!isPlainRecord(item)) continue;
      if (
        typeof item.name === 'string' &&
        typeof item.content === 'string' &&
        typeof item.language === 'string'
      ) {
        clean[entryKey] = {
          name: item.name,
          content: item.content,
          language: item.language,
          category: item.category === 'packager' ? 'packager' : 'root',
          modifiedAt: typeof item.modifiedAt === 'number' ? item.modifiedAt : Date.now(),
        };
      }
    }
    return Object.keys(clean).length > 0 ? clean : fallback;
  } catch {
    return fallback;
  }
}

function readArrayStorage<T>(
  key: string,
  fallback: T[],
  guard: (item: unknown) => item is T,
): T[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    return parsed.filter(guard);
  } catch {
    return fallback;
  }
}

function readSettingsStorage(key: string, fallback: UserSettingsState): UserSettingsState {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return fallback;
    const fontSize =
      typeof parsed.fontSize === 'number' && [12, 13, 14, 16].includes(parsed.fontSize)
        ? parsed.fontSize
        : fallback.fontSize;
    return {
      agentPosition:
        parsed.agentPosition === 'rightSidebar' || parsed.agentPosition === 'leftSidebar'
          ? parsed.agentPosition
          : fallback.agentPosition,
      agentAudio: typeof parsed.agentAudio === 'boolean' ? parsed.agentAudio : fallback.agentAudio,
      agentPush: typeof parsed.agentPush === 'boolean' ? parsed.agentPush : fallback.agentPush,
      autoPreview:
        typeof parsed.autoPreview === 'boolean' ? parsed.autoPreview : fallback.autoPreview,
      forwardPorts:
        typeof parsed.forwardPorts === 'string' ? parsed.forwardPorts : fallback.forwardPorts,
      fontSize,
      indentSize: parsed.indentSize === 2 || parsed.indentSize === 4 ? parsed.indentSize : fallback.indentSize,
      wordWrap: typeof parsed.wordWrap === 'boolean' ? parsed.wordWrap : fallback.wordWrap,
      theme: parsed.theme === 'Dark' || parsed.theme === 'Light' ? parsed.theme : fallback.theme,
    };
  } catch {
    return fallback;
  }
}

function readTabsStorage(
  key: string,
  files: Record<string, WorkspaceFile>,
  fallback: OpenTab[],
): OpenTab[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    const valid: OpenTab[] = [];
    for (const item of parsed) {
      if (!isPlainRecord(item)) continue;
      if (typeof item.id !== 'string' || typeof item.title !== 'string') continue;
      if (typeof item.pane !== 'string' || !VALID_PANES.has(item.pane as PaneType)) continue;
      const pane = item.pane as PaneType;
      const fileName = typeof item.fileName === 'string' ? item.fileName : undefined;
      if (pane === 'codeEditor' && (!fileName || !hasOwnFile(files, fileName))) {
        continue;
      }
      valid.push({
        id: item.id,
        pane,
        title: item.title,
        fileName,
        timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
      });
    }
    return valid.length > 0 ? valid : fallback;
  } catch {
    return fallback;
  }
}

function isSecretEntry(v: unknown): v is SecretEntry {
  return (
    isPlainRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.key === 'string' &&
    typeof v.value === 'string' &&
    typeof v.isConfig === 'boolean'
  );
}

function isWorkflowItem(v: unknown): v is WorkflowItem {
  return (
    isPlainRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.command === 'string' &&
    typeof v.description === 'string'
  );
}

function isChatSession(v: unknown): v is ChatSession {
  return (
    isPlainRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    Array.isArray(v.messages)
  );
}

function isDeploymentRecord(v: unknown): v is DeploymentRecord {
  return (
    isPlainRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.url === 'string' &&
    typeof v.publishedAt === 'number'
  );
}

function isSshKeyRecord(v: unknown): v is SshKeyRecord {
  return (
    isPlainRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.label === 'string' &&
    typeof v.publicKey === 'string' &&
    typeof v.privateKeyPem === 'string'
  );
}

function useDebouncedPersist<T>(
  key: string,
  value: T,
  onQuotaError: (msg: string) => void,
  delayMs = 350,
) {
  const latestRef = useRef(value);
  const mountedRef = useRef(false);
  latestRef.current = value;

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }

    const writeNow = () => {
      try {
        window.localStorage.setItem(key, JSON.stringify(latestRef.current));
      } catch (err) {
        const msg =
          err instanceof DOMException && err.name === 'QuotaExceededError'
            ? 'Browser storage quota exceeded; latest edits may not persist after reload.'
            : 'Unable to save workspace changes to browser storage.';
        onQuotaError(msg);
      }
    };

    const timer = window.setTimeout(writeNow, delayMs);
    const onUnload = () => {
      window.clearTimeout(timer);
      writeNow();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [key, value, delayMs, onQuotaError]);
}

function playNotificationChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
    osc.onended = () => {
      void ctx.close().catch(() => undefined);
    };
  } catch {
    // Ignore blocked Web Audio contexts
  }
}

let chatIdSequence = 0;

function createChatId(): string {
  const ts = Date.now();

  // Date.now() alone collides when two chats are created within the same
  // millisecond (e.g. StrictMode double-invocation or rapid clicks on
  // "New chat"), which produces duplicate React keys and lost sessions.
  chatIdSequence = (chatIdSequence + 1) % 100000;

  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);

  return `chat-${ts}-${chatIdSequence}-${random}`;
}

function createInitialChat(): ChatSession {
  const ts = Date.now();
  return {
    id: createChatId(),
    title: 'New Agent session',
    messages: [],
    createdAt: ts,
    updatedAt: ts,
  };
}

const TOOL_NAV_ITEMS: { pane: PaneType; label: string; icon: string }[] = [
  { pane: 'agent', label: 'Agent', icon: ICONS.aiSparkle },
  { pane: 'preview', label: 'Preview', icon: ICONS.monitor },
  { pane: 'shell', label: 'Shell', icon: ICONS.shell },
  { pane: 'secrets', label: 'Secrets', icon: ICONS.lock },
  { pane: 'workflows', label: 'Workflows', icon: ICONS.bolt },
  { pane: 'publishing', label: 'Publish', icon: ICONS.publish },
  { pane: 'developer', label: 'Developer', icon: ICONS.cube },
  { pane: 'readme', label: 'README', icon: ICONS.readme },
  { pane: 'userSettings', label: 'Settings', icon: ICONS.gear },
];

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  return isDesktop;
}

export default function App() {
  const isDesktop = useIsDesktop();
  const [storageWarning, setStorageWarning] = useState<string>('');
  const handleStorageError = useCallback((msg: string) => setStorageWarning(msg), []);

  /* ─── Execution Server Binding ─── */
  const [workspaceId, setWorkspaceId] = useState<string>(() => readStoredWorkspaceId() ?? '');
  const [serverState, setServerState] = useState<
    'unknown' | 'offline' | 'connecting' | 'ready' | 'paused' | 'error'
  >('unknown');
  const [serverError, setServerError] = useState<string>('');
  const [serverNotice, setServerNotice] = useState<string>('');
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const terminalSocketRef = useRef<TerminalSocket | null>(null);
  const runSocketRef = useRef<RunSocket | null>(null);

  const reportServerProblem = useCallback((error: unknown) => {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : 'The execution server rejected the request.';
    setServerError(message);
    setServerState('error');
    setServerNotice(`Execution server: ${message}`);
  }, []);

  /* ─── Core Persisted Workspace State ─── */
  const [files, setFiles] = useState<Record<string, WorkspaceFile>>(() =>
    readFilesStorage(STORAGE_KEYS.files, DEFAULT_FILES),
  );
  const [secrets, setSecrets] = useState<SecretEntry[]>(() =>
    readArrayStorage(STORAGE_KEYS.secrets, DEFAULT_SECRETS, isSecretEntry),
  );
  const [settings, setSettings] = useState<UserSettingsState>(() =>
    readSettingsStorage(STORAGE_KEYS.settings, DEFAULT_SETTINGS),
  );
  const [workflows, setWorkflows] = useState<WorkflowItem[]>(() =>
    readArrayStorage(STORAGE_KEYS.workflows, DEFAULT_WORKFLOWS, isWorkflowItem),
  );
  const [chats, setChats] = useState<ChatSession[]>(() => {
    const stored = readArrayStorage(STORAGE_KEYS.chats, [], isChatSession);

    // Repair duplicate ids persisted by older builds so React keys stay unique.
    const seen = new Set<string>();
    const deduped = stored.map((chat) => {
      if (!seen.has(chat.id)) {
        seen.add(chat.id);
        return chat;
      }

      const repaired = { ...chat, id: createChatId() };
      seen.add(repaired.id);
      return repaired;
    });

    return deduped.length > 0 ? deduped : [createInitialChat()];
  });
  const [deployments, setDeployments] = useState<DeploymentRecord[]>(() =>
    readArrayStorage(STORAGE_KEYS.deployments, [], isDeploymentRecord),
  );
  const [sshKeys, setSshKeys] = useState<SshKeyRecord[]>(() =>
    readArrayStorage(STORAGE_KEYS.sshKeys, [], isSshKeyRecord),
  );

  /* ─── Navigation, Tabs & View State ─── */
  const [tabs, setTabs] = useState<OpenTab[]>(() =>
    readTabsStorage(STORAGE_KEYS.tabs, files, DEFAULT_TABS),
  );
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEYS.activeTabId);
      const parsed = stored ? (JSON.parse(stored) as unknown) : null;
      if (typeof parsed === 'string' && tabs.some((t) => t.id === parsed)) {
        return parsed;
      }
    } catch {
      // Ignore invalid activeTabId
    }
    return tabs[0]?.id ?? 'tab-agent';
  });
  const [activeFileName, setActiveFileName] = useState<string>(() =>
    hasOwnFile(files, 'index.html') ? 'index.html' : (Object.keys(files)[0] ?? ''),
  );
  const [desktopSidebarTab, setDesktopSidebarTab] = useState<'files' | 'tools'>('files');
  const [desktopRightOpen, setDesktopRightOpen] = useState<boolean>(true);
  const [desktopRightTab, setDesktopRightTab] = useState<'preview' | 'shell'>('preview');
  const [revealNonce, setRevealNonce] = useState<number>(0);
  const tabButtonRefs = useRef<Record<string, HTMLDivElement | null>>({});

  /* ─── Runtime & Tool State ─── */
  const [isRunning, setIsRunning] = useState<boolean>(true);
  const [previewRevision, setPreviewRevision] = useState<number>(1);
  const [committedPreviewFiles, setCommittedPreviewFiles] =
    useState<Record<string, WorkspaceFile>>(files);
  const [pipActive, setPipActive] = useState<boolean>(false);
  const [shellLines, setShellLines] = useState<string[]>([
    'Workspace terminal ready. Type "help" for available commands.',
  ]);

  /* ─── Agent State ─── */
  const [activeChatId, setActiveChatId] = useState<string>(() => chats[0]?.id ?? '');
  const [agentMode, setAgentMode] = useState<'Build' | 'Plan'>('Build');
  const [fastMode, setFastMode] = useState<boolean>(false);
  const [sendingChatIds, setSendingChatIds] = useState<Record<string, boolean>>({});
  const abortControllersRef = useRef<Record<string, AbortController>>({});

  /* ─── Overlays & Mobile Drawers ─── */
  const [showFileDrawer, setShowFileDrawer] = useState<boolean>(false);
  const [showCommandPalette, setShowCommandPalette] = useState<boolean>(false);
  const [showAppSwitcher, setShowAppSwitcher] = useState<boolean>(false);
  const [showChatsDrawer, setShowChatsDrawer] = useState<boolean>(false);
  const [quickActionDrawer, setQuickActionDrawer] = useState<QuickActionId | null>(null);

  /* ─── Sandbox File Synchronization ─── */

  const adoptRemoteFiles = useCallback(
    async (id: string) => {
      const entries = await listFiles(id);
      const next: Record<string, WorkspaceFile> = {};
      const filesToRead = entries.filter(
        (entry) =>
          !entry.is_directory &&
          typeof entry.size === 'number' &&
          entry.size <= MAX_SYNC_FILE_BYTES,
      );

      await Promise.all(
        filesToRead.map(async (entry) => {
          const name = relativeWorkspacePath(entry.path);
          try {
            const file = await readFile(id, entry.path);
            next[name] = {
              name,
              content: file.content,
              language: getLanguageForFile(name),
              category: getFileCategory(name),
              modifiedAt: Date.now(),
            };
          } catch {
            // A file can disappear between listing and reading; skip it.
          }
        }),
      );

      setFiles(next);
      setActiveFileName((current) =>
        Object.prototype.hasOwnProperty.call(next, current)
          ? current
          : (Object.keys(next)[0] ?? ''),
      );
    },
    [],
  );

  const connectToServer = useCallback(
    async (existingId?: string) => {
      setServerState('connecting');
      setServerError('');

      try {
        const created = await createWorkspace(existingId ?? workspaceId ?? null);
        setWorkspaceId(created.workspace_id);
        storeWorkspaceId(created.workspace_id);
        setServerState('ready');
        setServerNotice(`Sandbox ready · ${created.workspace_id.slice(0, 8)}`);
        await adoptRemoteFiles(created.workspace_id);
      } catch (error) {
        reportServerProblem(error);
      }
    },
    [adoptRemoteFiles, reportServerProblem, workspaceId],
  );

  const pauseServer = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const result = await pauseWorkspace(workspaceId);
      setServerState(result.status === 'paused' ? 'paused' : 'ready');
      setServerNotice('Sandbox paused; memory and storage snapshotted.');
    } catch (error) {
      reportServerProblem(error);
    }
  }, [reportServerProblem, workspaceId]);

  const terminateServer = useCallback(async () => {
    if (!workspaceId) return;
    try {
      await deleteWorkspace(workspaceId);
    } catch (error) {
      reportServerProblem(error);
      return;
    }
    clearStoredWorkspaceId();
    setWorkspaceId('');
    setServerState('offline');
    setServerNotice('Sandbox terminated.');
  }, [reportServerProblem, workspaceId]);

  const refreshToolchain = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const result = await checkToolchain(workspaceId);
      setServerNotice(
        result.missing.length > 0
          ? `Missing tooling: ${result.missing.join(', ')}`
          : 'zig and futhark are available.',
      );
    } catch (error) {
      reportServerProblem(error);
    }
  }, [reportServerProblem, workspaceId]);

  useEffect(() => {
    let cancelled = false;

    getHealth()
      .then(() => {
        if (cancelled) return;
        setServerState((previous) => (previous === 'unknown' ? 'offline' : previous));
        const stored = readStoredWorkspaceId();
        if (stored) {
          getWorkspaceStatus(stored)
            .then(() => {
              if (!cancelled) void connectToServer(stored);
            })
            .catch(() => {
              if (!cancelled) clearStoredWorkspaceId();
            });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setServerState('offline');
          setServerNotice('Execution server is not reachable; running on local state.');
        }
      });

    return () => {
      cancelled = true;
    };
    // The health probe runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      terminalSocketRef.current?.close();
      runSocketRef.current?.close();
    },
    [],
  );

  /* ─── Persist to localStorage (debounced) ─── */
  useDebouncedPersist(STORAGE_KEYS.files, files, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.secrets, secrets, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.settings, settings, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.workflows, workflows, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.chats, chats, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.deployments, deployments, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.sshKeys, sshKeys, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.tabs, tabs, handleStorageError);
  useDebouncedPersist(STORAGE_KEYS.activeTabId, activeTabId, handleStorageError);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.theme === 'Dark');
  }, [settings.theme]);

  /* ─── Debounced Auto-Preview Commit ─── */
  const previewAssetSignature = useMemo(
    () =>
      Object.keys(files)
        .filter((name) => isPreviewAssetFile(name))
        .sort()
        .map((name) => `${name}:${files[name]?.modifiedAt ?? 0}`)
        .join('|'),
    [files],
  );
  const lastPreviewSignatureRef = useRef(previewAssetSignature);

  useEffect(() => {
    if (!settings.autoPreview || !isRunning) return;
    if (previewAssetSignature === lastPreviewSignatureRef.current) return;

    const timer = window.setTimeout(() => {
      lastPreviewSignatureRef.current = previewAssetSignature;
      setCommittedPreviewFiles(files);
      setPreviewRevision((r) => r + 1);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [files, isRunning, previewAssetSignature, settings.autoPreview]);

  /* ─── Scroll active desktop tab into view ─── */
  useEffect(() => {
    tabButtonRefs.current[activeTabId]?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
  }, [activeTabId]);

  /* ─── Preview iframe console listener ─── */
  useEffect(() => {
    const onMsg = (event: MessageEvent) => {
      const data = event.data as { source?: string; level?: string; text?: string } | null;
      if (data && data.source === 'workspace-preview' && typeof data.text === 'string') {
        const prefix =
          data.level === 'error'
            ? '[preview error]'
            : data.level === 'warn'
              ? '[preview warn]'
              : '[preview]';
        setShellLines((prev) => [...prev.slice(-140), `${prefix} ${data.text}`]);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  /* ─── Global Cmd/Ctrl+K shortcut ─── */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  );

  const fallbackChatRef = useRef<ChatSession | null>(null);
  if (!fallbackChatRef.current) {
    fallbackChatRef.current = createInitialChat();
  }

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? chats[0] ?? fallbackChatRef.current!,
    [chats, activeChatId],
  );

  const openFileNames = useMemo(
    () =>
      tabs
        .filter((t): t is OpenTab & { fileName: string } => t.pane === 'codeEditor' && Boolean(t.fileName))
        .map((t) => t.fileName),
    [tabs],
  );

  const shortcutHint = useMemo(() => {
    if (typeof navigator === 'undefined') return 'Ctrl K';
    const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
    return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘K' : 'Ctrl K';
  }, []);

  /* ─── Navigation Helpers ─── */
  const openPane = useCallback((pane: PaneType, fileName?: string) => {
    const id = pane === 'codeEditor' && fileName ? `tab-file-${fileName}` : `tab-${pane}`;
    const title = pane === 'codeEditor' && fileName ? fileName : PANE_TITLES[pane];
    if (pane === 'codeEditor' && fileName) {
      setActiveFileName(fileName);
    }
    setTabs((prev) => {
      if (prev.some((t) => t.id === id)) return prev;
      return [...prev, { id, pane, title, fileName, timestamp: Date.now() }];
    });
    setActiveTabId(id);
  }, []);

  const openFile = useCallback(
    (fileName: string) => {
      if (!hasOwnFile(files, fileName)) return;
      openPane('codeEditor', fileName);
      setShowFileDrawer(false);
    },
    [files, openPane],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      if (tabs.length <= 1) return;
      const closedIdx = tabs.findIndex((t) => t.id === tabId);
      if (closedIdx === -1) return;
      const remaining = tabs.filter((t) => t.id !== tabId);
      setTabs(remaining);
      if (activeTabId === tabId) {
        const next = remaining[Math.min(closedIdx, remaining.length - 1)] ?? remaining[0];
        if (next) {
          setActiveTabId(next.id);
          if (next.fileName) setActiveFileName(next.fileName);
        }
      }
    },
    [activeTabId, tabs],
  );

  /* ─── File Operations ─── */
  const handleFileContentChange = useCallback(
    (fileName: string, content: string) => {
      setFiles((prev) => {
        const existing = getOwnFile(prev, fileName);
        if (!existing) return prev;
        return {
          ...prev,
          [fileName]: { ...existing, content, modifiedAt: Date.now() },
        };
      });

      if (!workspaceId) return;
      writeFile(workspaceId, joinWorkspacePath(fileName), content).catch(reportServerProblem);
    },
    [reportServerProblem, workspaceId],
  );

  const handleCreateFile = useCallback(
    (rawName: string): { ok: boolean; error?: string } => {
      const validation = validateNewFileName(rawName, files);
      if (!validation.ok) {
        return validation;
      }
      const cleaned = validation.fileName;
      const newFile: WorkspaceFile = {
        name: cleaned,
        content: '',
        language: getLanguageForFile(cleaned),
        category: getFileCategory(cleaned),
        modifiedAt: Date.now(),
      };
      setFiles((prev) => ({ ...prev, [cleaned]: newFile }));
      openPane('codeEditor', cleaned);
      setShowFileDrawer(false);

      if (workspaceId) {
        writeFile(workspaceId, joinWorkspacePath(cleaned), '').catch(reportServerProblem);
      }

      return { ok: true };
    },
    [files, openPane, reportServerProblem, workspaceId],
  );

  const handleDuplicateFile = useCallback(
    (fileName: string) => {
      const src = getOwnFile(files, fileName);
      if (!src) return;
      const dotIdx = fileName.lastIndexOf('.');
      let copyName =
        dotIdx > 0
          ? `${fileName.slice(0, dotIdx)}.copy${fileName.slice(dotIdx)}`
          : `${fileName}.copy`;
      let n = 2;
      while (hasOwnFile(files, copyName)) {
        copyName =
          dotIdx > 0
            ? `${fileName.slice(0, dotIdx)}.copy${n}${fileName.slice(dotIdx)}`
            : `${fileName}.copy${n}`;
        n += 1;
      }
      setFiles((prev) => ({
        ...prev,
        [copyName]: {
          ...src,
          name: copyName,
          category: getFileCategory(copyName),
          modifiedAt: Date.now(),
        },
      }));
      openPane('codeEditor', copyName);

      if (workspaceId) {
        writeFile(workspaceId, joinWorkspacePath(copyName), src.content).catch(reportServerProblem);
      }
    },
    [files, openPane, reportServerProblem, workspaceId],
  );

  const handleDeleteFile = useCallback(
    (fileName: string) => {
      setFiles((prev) => {
        if (!hasOwnFile(prev, fileName)) return prev;
        const next = { ...prev };
        delete next[fileName];
        return next;
      });
      closeTab(`tab-file-${fileName}`);
      if (activeFileName === fileName) {
        const fallback = Object.keys(files).find((k) => k !== fileName) ?? '';
        setActiveFileName(fallback);
      }

      if (workspaceId) {
        removeFile(workspaceId, joinWorkspacePath(fileName)).catch(reportServerProblem);
      }
    },
    [activeFileName, closeTab, files, reportServerProblem, workspaceId],
  );

  /* ─── Shared Shell & Workflow Mutation Runner ─── */
  const applyShellResult = useCallback(
    (res: ShellExecutionResult) => {
      const mutations =
        res.fileMutations ?? (res.fileMutation ? [res.fileMutation] : []);
      if (mutations.length > 0) {
        const deletedNames: string[] = [];
        let nextFilesSnapshot: Record<string, WorkspaceFile> | null = null;
        setFiles((prev) => {
          const next = { ...prev };
          for (const mut of mutations) {
            if (mut.type === 'write') {
              next[mut.fileName] = {
                name: mut.fileName,
                content: mut.content ?? '',
                language: getLanguageForFile(mut.fileName),
                category: getFileCategory(mut.fileName),
                modifiedAt: Date.now(),
              };
            } else if (mut.type === 'append') {
              const existing = getOwnFile(next, mut.fileName);
              next[mut.fileName] = {
                name: mut.fileName,
                content: (existing?.content ?? '') + (mut.content ?? ''),
                language: existing?.language ?? getLanguageForFile(mut.fileName),
                category: existing?.category ?? getFileCategory(mut.fileName),
                modifiedAt: Date.now(),
              };
            } else if (mut.type === 'touch') {
              const existing = getOwnFile(next, mut.fileName);
              next[mut.fileName] = existing
                ? { ...existing, modifiedAt: Date.now() }
                : {
                    name: mut.fileName,
                    content: '',
                    language: getLanguageForFile(mut.fileName),
                    category: getFileCategory(mut.fileName),
                    modifiedAt: Date.now(),
                  };
            } else if (mut.type === 'delete') {
              if (hasOwnFile(next, mut.fileName)) {
                delete next[mut.fileName];
                deletedNames.push(mut.fileName);
              }
            }
          }
          nextFilesSnapshot = next;
          return next;
        });

        for (const deleted of deletedNames) {
          closeTab(`tab-file-${deleted}`);
        }
        if (deletedNames.includes(activeFileName)) {
          const remainingKeys = Object.keys(nextFilesSnapshot ?? files).filter(
            (k) => !deletedNames.includes(k),
          );
          setActiveFileName(remainingKeys[0] ?? '');
        }
      }

      if (res.runPreview) {
        setCommittedPreviewFiles(files);
        setIsRunning(true);
        setPreviewRevision((r) => r + 1);
      }
    },
    [activeFileName, closeTab, files],
  );

  /* ─── Shell Execution ─── */
  const handleRunShellCommand = useCallback(
    (rawCmd: string) => {
      const command = rawCmd.trim();
      if (!command) return;

      if (command === 'clear') {
        setShellLines(['Workspace terminal cleared.']);
        return;
      }

      // Without a sandbox the IDE falls back to the in-browser command set so
      // the pane still works offline.
      if (!workspaceId) {
        const res = executeShellCommand(command, { files, secrets });
        if (res.clear) {
          setShellLines(['Workspace terminal cleared.']);
          return;
        }
        applyShellResult(res);
        setShellLines((prev) => [...prev.slice(-140), `$ ${command}`, ...res.output]);
        return;
      }

      runSocketRef.current?.close();
      setShellLines((prev) => [...prev.slice(-140), `$ ${command}`]);

      const append = (line: string) =>
        setShellLines((prev) => [...prev.slice(-140), line]);

      runSocketRef.current = runCommandStream(workspaceId, command, {
        onStdout: (chunk) => append(chunk.replace(/\n$/, '')),
        onStderr: (chunk) => append(chunk.replace(/\n$/, '')),
        onExit: (code) => {
          if (code !== 0) append(`[exit ${code}]`);
          void adoptRemoteFiles(workspaceId).catch(reportServerProblem);
        },
        onError: (message) => {
          append(`[error] ${message}`);
          reportServerProblem(new Error(message));
        },
      });
    },
    [
      adoptRemoteFiles,
      applyShellResult,
      files,
      reportServerProblem,
      secrets,
      workspaceId,
    ],
  );

  /* ─── Secrets ─── */
  const handleSaveSecret = useCallback((key: string, value: string, isConfig: boolean) => {
    setSecrets((prev) => {
      const existing = prev.find((s) => s.key === key);
      if (existing) {
        return prev.map((s) =>
          s.id === existing.id ? { ...s, value, isConfig, updatedAt: Date.now() } : s,
        );
      }
      return [
        {
          id: `var-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          key,
          value,
          isConfig,
          updatedAt: Date.now(),
        },
        ...prev,
      ];
    });
  }, []);

  const handleDeleteSecret = useCallback((id: string) => {
    setSecrets((prev) => prev.filter((s) => s.id !== id));
  }, []);

  /* ─── Workflows ─── */
  const handleCreateWorkflow = useCallback(
    (name: string, command: string, description: string) => {
      setWorkflows((prev) => [
        {
          id: `wf-${Date.now()}`,
          name,
          command,
          description,
          lastStatus: 'idle',
        },
        ...prev,
      ]);
    },
    [],
  );

  const handleRunWorkflow = useCallback(
    (id: string) => {
      const target = workflows.find((w) => w.id === id);
      if (!target) return;

      const res = executeShellCommand(target.command, { files, secrets });
      applyShellResult(res);
      const outputText = res.output.join('\n') || 'Completed.';

      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === id
            ? {
                ...w,
                lastRunAt: Date.now(),
                lastStatus: res.isError ? 'error' : 'success',
                lastOutput: outputText,
              }
            : w,
        ),
      );
    },
    [applyShellResult, files, secrets, workflows],
  );

  /* ─── Agent Messaging ─── */
  const handleNewChat = useCallback(() => {
    const fresh = createInitialChat();
    setChats((prev) => [fresh, ...prev]);
    setActiveChatId(fresh.id);
    openPane('agent');
  }, [openPane]);

  const handleDeleteChat = useCallback(
    (id: string) => {
      if (chats.length <= 1) return;
      abortControllersRef.current[id]?.abort('cancelled');
      delete abortControllersRef.current[id];
      const next = chats.filter((c) => c.id !== id);
      if (next.length === 0) return;
      setChats(next);
      if (activeChatId === id && next[0]) {
        setActiveChatId(next[0].id);
      }
    },
    [activeChatId, chats],
  );

  const handleCancelAgentMessage = useCallback((chatId: string) => {
    const controller = abortControllersRef.current[chatId];
    if (controller) {
      controller.abort('cancelled');
    }
  }, []);

  const handleSendAgentMessage = useCallback(
    async (prompt: string): Promise<boolean> => {
      if (!activeChat || sendingChatIds[activeChat.id]) return false;
      const targetChatId = activeChat.id;
      const priorHistory = activeChat.messages
        .filter((m) => m.role !== 'error')
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text }));

      const userMsg: AgentMessage = {
        id: `msg-${Date.now()}-u`,
        role: 'user',
        text: prompt,
        timestamp: Date.now(),
      };

      const truncatedTitle = Array.from(prompt).slice(0, 36).join('');

      setChats((prev) =>
        prev.map((c) =>
          c.id === targetChatId
            ? {
                ...c,
                title: c.messages.length === 0 ? truncatedTitle : c.title,
                messages: [...c.messages, userMsg],
                updatedAt: Date.now(),
              }
            : c,
        ),
      );
      setSendingChatIds((prev) => ({ ...prev, [targetChatId]: true }));

      const controller = new AbortController();
      abortControllersRef.current[targetChatId] = controller;
      const timeoutId = window.setTimeout(() => controller.abort('timeout'), 45_000);

      try {
        const fileContext = prioritizeWorkspaceFilesForAgent(
          files,
          activeFileName,
          openFileNames,
          MAX_AGENT_FILES,
        );

        const res = await fetch('/api/agent/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            prompt,
            mode: agentMode.toLowerCase(),
            fastMode,
            history: priorHistory,
            files: fileContext,
          }),
        });

        const rawText = await res.text();
        let payload: { text?: string; error?: string } | null = null;
        try {
          payload = rawText ? (JSON.parse(rawText) as { text?: string; error?: string }) : null;
        } catch {
          payload = null;
        }

        if (!res.ok) {
          throw new Error(
            payload?.error || `Request failed (${res.status} ${res.statusText})`.trim(),
          );
        }
        if (!payload || typeof payload.text !== 'string' || !payload.text.trim()) {
          throw new Error(
            payload?.error || 'Agent returned an empty response. Please try again.',
          );
        }

        const parsed = parseAgentFileEdits(payload.text);
        const assistantMsg: AgentMessage = {
          id: `msg-${Date.now()}-a`,
          role: 'assistant',
          text: parsed.cleanText || 'Suggested workspace updates:',
          timestamp: Date.now(),
          fileEdits: parsed.edits.length > 0 ? parsed.edits : undefined,
        };

        setChats((prev) =>
          prev.map((c) =>
            c.id === targetChatId
              ? { ...c, messages: [...c.messages, assistantMsg], updatedAt: Date.now() }
              : c,
          ),
        );

        if (settings.agentAudio) {
          playNotificationChime();
        }
        if (
          settings.agentPush &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          try {
            new Notification('Agent finished', {
              body: assistantMsg.text.slice(0, 120),
            });
          } catch {
            // Ignore notification errors in restricted contexts
          }
        }
        return true;
      } catch (err) {
        const reason = controller.signal.reason;
        const message =
          reason === 'timeout'
            ? 'Agent request timed out after 45s. Please try again.'
            : reason === 'cancelled' || (err instanceof DOMException && err.name === 'AbortError')
              ? 'Request cancelled.'
              : err instanceof Error
                ? err.message
                : 'Unable to reach Agent service.';
        const errMsg: AgentMessage = {
          id: `msg-${Date.now()}-e`,
          role: 'error',
          text: message,
          timestamp: Date.now(),
        };
        setChats((prev) =>
          prev.map((c) =>
            c.id === targetChatId
              ? { ...c, messages: [...c.messages, errMsg], updatedAt: Date.now() }
              : c,
          ),
        );
        return false;
      } finally {
        window.clearTimeout(timeoutId);
        if (abortControllersRef.current[targetChatId] === controller) {
          delete abortControllersRef.current[targetChatId];
        }
        setSendingChatIds((prev) => {
          const next = { ...prev };
          delete next[targetChatId];
          return next;
        });
      }
    },
    [
      activeChat,
      activeFileName,
      agentMode,
      fastMode,
      files,
      openFileNames,
      sendingChatIds,
      settings.agentAudio,
      settings.agentPush,
    ],
  );

  const handleApplyAgentEdit = useCallback(
    (messageId: string, edit: AgentFileEdit, editIndex: number) => {
      const previousContent = getOwnFile(files, edit.fileName)?.content ?? '';
      const updatedFile: WorkspaceFile = {
        name: edit.fileName,
        content: edit.content,
        language: getLanguageForFile(edit.fileName),
        category: getFileCategory(edit.fileName),
        modifiedAt: Date.now(),
      };

      setFiles((prev) => ({
        ...prev,
        [edit.fileName]: updatedFile,
      }));

      setChats((prev) =>
        prev.map((c) => ({
          ...c,
          messages: c.messages.map((m) =>
            m.id === messageId && m.fileEdits
              ? {
                  ...m,
                  fileEdits: m.fileEdits.map((fe, idx) =>
                    idx === editIndex ? { ...fe, applied: true, previousContent } : fe,
                  ),
                }
              : m,
          ),
        })),
      );

      if (settings.autoPreview && isRunning && isPreviewAssetFile(edit.fileName)) {
        const nextSnapshot = { ...files, [edit.fileName]: updatedFile };
        setCommittedPreviewFiles(nextSnapshot);
        setPreviewRevision((r) => r + 1);
      }
    },
    [files, isRunning, settings.autoPreview],
  );

  const handleUndoAgentEdit = useCallback(
    (messageId: string, edit: AgentFileEdit, editIndex: number) => {
      if (typeof edit.previousContent !== 'string') return;
      const restoredContent = edit.previousContent;
      const existing = getOwnFile(files, edit.fileName);
      const restoredFile: WorkspaceFile = {
        name: edit.fileName,
        content: restoredContent,
        language: existing?.language ?? getLanguageForFile(edit.fileName),
        category: existing?.category ?? getFileCategory(edit.fileName),
        modifiedAt: Date.now(),
      };

      setFiles((prev) => ({
        ...prev,
        [edit.fileName]: restoredFile,
      }));

      setChats((prev) =>
        prev.map((c) => ({
          ...c,
          messages: c.messages.map((m) =>
            m.id === messageId && m.fileEdits
              ? {
                  ...m,
                  fileEdits: m.fileEdits.map((fe, idx) =>
                    idx === editIndex ? { ...fe, applied: false, previousContent: undefined } : fe,
                  ),
                }
              : m,
          ),
        })),
      );

      if (settings.autoPreview && isRunning && isPreviewAssetFile(edit.fileName)) {
        const nextSnapshot = { ...files, [edit.fileName]: restoredFile };
        setCommittedPreviewFiles(nextSnapshot);
        setPreviewRevision((r) => r + 1);
      }
    },
    [files, isRunning, settings.autoPreview],
  );

  /* ─── Quick Actions ─── */
  const handleQuickAction = useCallback(
    (id: QuickActionId) => {
      if (id === 'secrets') {
        openPane('secrets');
        return;
      }
      setQuickActionDrawer(id);
    },
    [openPane],
  );

  /* ─── Command Palette Items ─── */
  const paletteItems = useMemo<PaletteItem[]>(() => {
    const paneItems: PaletteItem[] = TOOL_NAV_ITEMS.map((item) => ({
      id: `cmd-pane-${item.pane}`,
      label: PANE_TITLES[item.pane],
      description: PANE_DESCRIPTIONS[item.pane],
      kind: 'pane',
      pane: item.pane,
    }));
    const fileItems: PaletteItem[] = Object.keys(files)
      .sort()
      .map((name) => ({
        id: `cmd-file-${name}`,
        label: name,
        description: `${files[name]?.language ?? 'Text'} file`,
        kind: 'file',
        pane: 'codeEditor',
        fileName: name,
      }));
    return [...paneItems, ...fileItems];
  }, [files]);

  const centerShowsPreview = isDesktop && activeTab?.pane === 'preview';

  /* ─── Shared Active Pane Renderer ─── */
  const renderPane = (
    pane: PaneType,
    fileTarget?: string,
    onBackMobile?: () => void,
    previewSuppressIframe = false,
  ) => {
    switch (pane) {
      case 'agent':
        return (
          <AgentPane
            files={files}
            activeChat={activeChat}
            allChatsCount={chats.length}
            isSending={Boolean(sendingChatIds[activeChat.id])}
            mode={agentMode}
            fastMode={fastMode}
            onModeChange={setAgentMode}
            onFastModeToggle={() => setFastMode((v) => !v)}
            onSendMessage={handleSendAgentMessage}
            onCancelSend={() => handleCancelAgentMessage(activeChat.id)}
            onNewChat={handleNewChat}
            onOpenChatsDrawer={() => setShowChatsDrawer(true)}
            onApplyFileEdit={handleApplyAgentEdit}
            onUndoFileEdit={handleUndoAgentEdit}
            onOpenFile={openFile}
          />
        );

      case 'codeEditor': {
        if (fileTarget && !hasOwnFile(files, fileTarget)) {
          return (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-xs font-medium text-[var(--ide-text-primary)]">
                File &quot;{fileTarget}&quot; no longer exists in the workspace.
              </p>
              <button
                type="button"
                onClick={() => closeTab(`tab-file-${fileTarget}`)}
                className="h-8 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 text-xs font-medium hover:bg-[var(--ide-surface-hover)] cursor-pointer"
              >
                Close tab
              </button>
            </div>
          );
        }
        const targetFile =
          (fileTarget ? getOwnFile(files, fileTarget) : undefined) ??
          getOwnFile(files, activeFileName) ??
          Object.values(files)[0];
        if (!targetFile) {
          return (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <p className="text-xs font-medium text-[var(--ide-text-secondary)]">
                This workspace is empty
              </p>
              <p className="text-xs text-[var(--ide-text-muted)]">
                Pick a file in the Files panel, or create one to start editing.
              </p>
            </div>
          );
        }
        return (
          <CodeEditorPane
            file={targetFile}
            settings={settings}
            onChangeContent={handleFileContentChange}
            onDuplicateFile={handleDuplicateFile}
            onDeleteFile={handleDeleteFile}
            onRevealInTree={() => {
              setDesktopSidebarTab('files');
              setRevealNonce((n) => n + 1);
              if (!isDesktop) setShowFileDrawer(true);
            }}
            onToggleWrap={() =>
              setSettings((prev) => ({ ...prev, wordWrap: !prev.wordWrap }))
            }
            onCloseTab={() => closeTab(`tab-file-${targetFile.name}`)}
            onBack={onBackMobile}
          />
        );
      }

      case 'preview':
        return (
          <PreviewPane
            files={committedPreviewFiles}
            isRunning={isRunning}
            previewRevision={previewRevision}
            pipActive={pipActive}
            suppressIframe={previewSuppressIframe}
            remoteUrl={previewUrl}
            onResolveRemote={(port) => {
              if (!workspaceId) return;
              resolvePreview(workspaceId, port)
                .then((resolved) => {
                  setPreviewUrl(resolved.url);
                  setServerNotice(`Preview live at ${resolved.url}`);
                })
                .catch(reportServerProblem);
            }}
            onToggleRun={() => {
              const next = !isRunning;
              setIsRunning(next);
              if (next) {
                setCommittedPreviewFiles(files);
                setPreviewRevision((r) => r + 1);
              }
            }}
            onRefreshPreview={() => {
              setCommittedPreviewFiles(files);
              setIsRunning(true);
              setPreviewRevision((r) => r + 1);
            }}
            onTogglePip={() => setPipActive((v) => !v)}
            onOpenEditor={openFile}
          />
        );

      case 'shell':
        return (
          <ShellPane
            lines={shellLines}
            interactive={Boolean(workspaceId)}
            onOpenTerminal={
              workspaceId
                ? () => {
                    terminalSocketRef.current?.close();
                    terminalSocketRef.current = openTerminal(
                      workspaceId,
                      (chunk) =>
                        setShellLines((prev) => {
                          const joined = `${prev[prev.length - 1] ?? ''}${chunk}`;
                          const pieces = joined.split('\n');
                          return [...prev.slice(0, -1), ...pieces].slice(-400);
                        }),
                      () => setShellLines((prev) => [...prev, '[terminal closed]']),
                    );
                    setShellLines((prev) => [...prev, '[interactive shell attached]']);
                  }
                : undefined
            }
            onTerminalInput={
              workspaceId ? (data) => terminalSocketRef.current?.send(data) : undefined
            }
            onExecute={handleRunShellCommand}
            onClear={() => setShellLines(['Workspace terminal cleared.'])}
          />
        );

      case 'secrets':
        return (
          <SecretsPane
            secrets={secrets}
            onSaveSecret={handleSaveSecret}
            onDeleteSecret={handleDeleteSecret}
          />
        );

      case 'workflows':
        return (
          <WorkflowsPane
            workflows={workflows}
            onCreateWorkflow={handleCreateWorkflow}
            onRunWorkflow={handleRunWorkflow}
          />
        );

      case 'publishing':
        return (
          <PublishingPane
            secrets={secrets}
            deployments={deployments}
            onPublish={(rec) => {
              setDeployments((prev) =>
                [
                  {
                    ...rec,
                    id: `dep-${Date.now()}`,
                    publishedAt: Date.now(),
                    status: 'Live' as const,
                  },
                  ...prev.map((d) =>
                    d.url === rec.url && d.status !== 'Superseded'
                      ? { ...d, status: 'Superseded' as const }
                      : d,
                  ),
                ].slice(0, 20),
              );
            }}
          />
        );

      case 'userSettings':
        return (
          <UserSettingsPane
            settings={settings}
            onUpdate={(k, v) => {
              setSettings((prev) => ({ ...prev, [k]: v }));
              if (
                k === 'agentPush' &&
                v === true &&
                typeof Notification !== 'undefined' &&
                Notification.permission === 'default'
              ) {
                void Notification.requestPermission().catch(() => undefined);
              }
            }}
          />
        );

      case 'developer':
        return (
          <DeveloperPane
            files={files}
            canCompile={Boolean(workspaceId)}
            onCompile={
              workspaceId
                ? (targetFile, backend) => compileTarget(workspaceId, targetFile, backend)
                : undefined
            }
            forwardPorts={settings.forwardPorts}
            sshKeys={sshKeys}
            onAddSshKey={(key) => setSshKeys((prev) => [key, ...prev])}
            onDeleteSshKey={(id) =>
              setSshKeys((prev) => prev.filter((k) => k.id !== id))
            }
            onOpenFile={openFile}
            onRunCommand={(cmd) => {
              handleRunShellCommand(cmd);
              if (isDesktop) {
                setDesktopRightOpen(true);
                setDesktopRightTab('shell');
              } else {
                openPane('shell');
              }
            }}
          />
        );

      case 'readme':
        return (
          <ReadmePane
            readmeContent={getOwnFile(files, 'README.md')?.content ?? '# README'}
            onEditReadme={() => openFile('README.md')}
          />
        );
    }
  };

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[var(--ide-bg-outer)] text-[var(--ide-text-primary)]">
      <a href="#main-workspace" className="skip-to-content">
        Skip to workspace
      </a>

      {/* ─────────────────────── TOP IDE BAR ─────────────────────── */}
      <header className="flex h-13 items-center justify-between gap-2 border-b border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 shrink-0">
        {/* Left: Files Drawer Toggle + Workspace Name */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setShowFileDrawer((v) => !v)}
            aria-label="Toggle workspace files"
            className="lg:hidden flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer shrink-0"
          >
            <SvgIcon d={ICONS.folder} size={17} />
          </button>

          <button
            type="button"
            onClick={() => openPane('agent')}
            className="flex items-center gap-2 min-w-0 cursor-pointer"
          >
            <AgentIcon size={20} />
            <span className="truncate text-sm font-semibold tracking-tight">
              Workspace IDE
            </span>
          </button>

          <span className="hidden sm:inline text-xs text-[var(--ide-text-muted)] truncate">
            · {Object.keys(files).length} files
          </span>

          <button
            type="button"
            onClick={() => void connectToServer()}
            disabled={serverState === 'connecting'}
            title={serverNotice || 'Create or resume the sandbox'}
            className="ml-1 flex h-8 items-center gap-1.5 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-[11px] font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                serverState === 'ready'
                  ? 'bg-emerald-500'
                  : serverState === 'paused'
                    ? 'bg-amber-500'
                    : serverState === 'connecting'
                      ? 'bg-sky-500'
                      : serverState === 'error'
                        ? 'bg-red-500'
                        : 'bg-[var(--ide-text-muted)]'
              }`}
            />
            {workspaceId
              ? `Sandbox ${serverState}`
              : serverState === 'connecting'
                ? 'Starting…'
                : 'Start sandbox'}
          </button>

          {workspaceId && (
            <>
              <button
                type="button"
                onClick={() => void refreshToolchain()}
                className="flex h-8 items-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-[11px] font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer whitespace-nowrap"
              >
                Toolchain
              </button>
              <button
                type="button"
                onClick={() => void pauseServer()}
                disabled={serverState === 'paused'}
                className="flex h-8 items-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-[11px] font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                Pause
              </button>
              <button
                type="button"
                onClick={() => void terminateServer()}
                className="flex h-8 items-center rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-[11px] font-medium text-red-400 hover:bg-red-500/20 cursor-pointer whitespace-nowrap"
              >
                Terminate
              </button>
            </>
          )}
        </div>

        {/* Center/Right: Command Search + Run/Stop + Right Pane Toggle + Theme */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowCommandPalette(true)}
            aria-label="Open Command Palette"
            className="flex h-9 items-center gap-2 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 text-xs text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer whitespace-nowrap"
          >
            <SvgIcon d={ICONS.search} size={14} />
            <span className="hidden sm:inline">Search files &amp; tools</span>
            <kbd className="hidden md:inline rounded border border-[var(--ide-border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ide-text-muted)]">
              {shortcutHint}
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !isRunning;
              setIsRunning(next);
              if (next) {
                setCommittedPreviewFiles(files);
                setPreviewRevision((r) => r + 1);
                if (isDesktop) {
                  setDesktopRightOpen(true);
                  setDesktopRightTab('preview');
                } else {
                  openPane('preview');
                }
              }
            }}
            className={`flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold text-white cursor-pointer whitespace-nowrap ${
              isRunning
                ? 'bg-red-600 hover:bg-red-700'
                : 'bg-[var(--ide-green)] hover:opacity-90'
            }`}
          >
            <SvgIcon d={isRunning ? ICONS.stopSquare : ICONS.playSmall} size={12} />
            <span>{isRunning ? 'Stop' : 'Run'}</span>
          </button>

          <button
            type="button"
            onClick={() => setDesktopRightOpen((v) => !v)}
            aria-label="Toggle right preview and console split"
            className="hidden lg:flex h-9 items-center gap-1.5 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-xs font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer whitespace-nowrap"
          >
            <SvgIcon d={ICONS.sidebarRight} size={15} />
            <span>{desktopRightOpen ? 'Hide Split' : 'Show Split'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setSettings((prev) => ({
                ...prev,
                theme: prev.theme === 'Dark' ? 'Light' : 'Dark',
              }))
            }
            aria-label={`Switch to ${settings.theme === 'Dark' ? 'Light' : 'Dark'} theme`}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer"
          >
            <SvgIcon d={settings.theme === 'Dark' ? ICONS.sun : ICONS.moon} size={16} />
          </button>
        </div>
      </header>

      {storageWarning && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-400 shrink-0"
        >
          <span>{storageWarning}</span>
          <button
            type="button"
            onClick={() => setStorageWarning('')}
            aria-label="Dismiss storage warning"
            className="rounded px-1.5 py-0.5 text-[11px] font-medium hover:bg-amber-500/20 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ─────────────────────── DESKTOP MULTI-COLUMN IDE (lg+) ─────────────────────── */}
      {isDesktop ? (
      <main
        id="main-workspace"
        className="flex flex-1 min-h-0 overflow-hidden"
      >
        {/* Left Sidebar (Files + Tools) */}
        <aside
          className={`flex w-56 xl:w-64 shrink-0 flex-col border-r border-[var(--ide-border)] bg-[var(--ide-bg-primary)] ${
            settings.agentPosition === 'rightSidebar' ? 'order-3 border-r-0 border-l' : 'order-1'
          }`}
        >
          <div className="flex border-b border-[var(--ide-border)] p-1.5 gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setDesktopSidebarTab('files')}
              className={`flex-1 h-8 rounded-lg text-xs font-semibold cursor-pointer ${
                desktopSidebarTab === 'files'
                  ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                  : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
              }`}
            >
              Files
            </button>
            <button
              type="button"
              onClick={() => setDesktopSidebarTab('tools')}
              className={`flex-1 h-8 rounded-lg text-xs font-semibold cursor-pointer ${
                desktopSidebarTab === 'tools'
                  ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                  : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
              }`}
            >
              Tools
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            {desktopSidebarTab === 'files' ? (
              <FileTree
                files={files}
                activeFileName={activeFileName}
                revealNonce={revealNonce}
                onSelectFile={openFile}
                onCreateFile={handleCreateFile}
                onDuplicateFile={handleDuplicateFile}
                onDeleteFile={handleDeleteFile}
                compact
              />
            ) : (
              <div className="h-full overflow-y-auto p-2 space-y-1">
                {TOOL_NAV_ITEMS.map((item) => {
                  const isActive = activeTab?.pane === item.pane;
                  return (
                    <button
                      key={item.pane}
                      type="button"
                      onClick={() => openPane(item.pane)}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-xs font-medium cursor-pointer ${
                        isActive
                          ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                          : 'text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        {item.pane === 'agent' ? (
                          <AgentIcon size={16} />
                        ) : (
                          <SvgIcon
                            d={item.icon}
                            size={16}
                            className="text-[var(--ide-text-muted)]"
                          />
                        )}
                        <span>{item.label}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>

        {/* Center Main Stage */}
        <section className="order-2 flex flex-1 min-w-0 flex-col bg-[var(--ide-bg-primary)]">
          {/* Open Tabs Strip */}
          <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--ide-border)] bg-[var(--ide-bg-tertiary)] px-2 py-1.5 shrink-0">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTab?.id;
              return (
                <div
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[tab.id] = el;
                  }}
                  className={`group flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shrink-0 ${
                    isActive
                      ? 'border-[var(--ide-border)] bg-[var(--ide-bg-primary)] text-[var(--ide-text-primary)]'
                      : 'border-transparent text-[var(--ide-text-muted)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTabId(tab.id);
                      if (tab.fileName) setActiveFileName(tab.fileName);
                    }}
                    className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    {tab.fileName ? (
                      <FileTypeGlyph fileName={tab.fileName} size={14} />
                    ) : tab.pane === 'agent' ? (
                      <AgentIcon size={14} />
                    ) : null}
                    <span>{tab.fileName ?? tab.title}</span>
                  </button>
                  {tabs.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Close ${tab.title}`}
                      onClick={() => closeTab(tab.id)}
                      className="flex h-5 w-5 items-center justify-center rounded text-[var(--ide-text-muted)] hover:text-red-500 cursor-pointer"
                    >
                      <SvgIcon d={ICONS.close} size={11} />
                    </button>
                  )}
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => setQuickActionDrawer('newTab')}
              aria-label="Open new tool tab"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ide-text-muted)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)] cursor-pointer shrink-0"
            >
              <SvgIcon d={ICONS.plus} size={14} />
            </button>
          </div>

          {/* Main Active Panes (kept mounted per open tab to preserve drafts and cursor state) */}
          <div className="flex-1 min-h-0 overflow-hidden">
            {tabs.map((tab) => {
              const isVisible = tab.id === activeTab?.id;
              return (
                <div
                  key={tab.id}
                  aria-hidden={!isVisible}
                  className={isVisible ? 'h-full w-full pane-enter' : 'hidden'}
                >
                  {renderPane(
                    tab.pane,
                    tab.fileName,
                    undefined,
                    tab.pane === 'preview' && !isVisible,
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Right Split Stage (Preview + Shell) */}
        {desktopRightOpen && (
          <aside
            className={`flex w-[360px] xl:w-[440px] shrink-0 flex-col border-l border-[var(--ide-border)] bg-[var(--ide-bg-primary)] ${
              settings.agentPosition === 'rightSidebar' ? 'order-1 border-l-0 border-r' : 'order-3'
            }`}
          >
            <div className="flex items-center justify-between border-b border-[var(--ide-border)] px-2 py-1.5 shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDesktopRightTab('preview')}
                  className={`h-8 rounded-lg px-3 text-xs font-semibold cursor-pointer ${
                    desktopRightTab === 'preview'
                      ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                      : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
                  }`}
                >
                  Preview
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopRightTab('shell')}
                  className={`h-8 rounded-lg px-3 text-xs font-semibold cursor-pointer ${
                    desktopRightTab === 'shell'
                      ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                      : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
                  }`}
                >
                  Shell &amp; Console
                </button>
              </div>
              <span className="pr-2 text-[11px] font-medium text-[var(--ide-text-muted)]">
                {isRunning ? 'Running' : 'Stopped'}
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-hidden">
              <div
                aria-hidden={desktopRightTab !== 'preview'}
                className={desktopRightTab === 'preview' ? 'h-full w-full' : 'hidden'}
              >
                {renderPane(
                  'preview',
                  undefined,
                  undefined,
                  centerShowsPreview || desktopRightTab !== 'preview',
                )}
              </div>
              <div
                aria-hidden={desktopRightTab !== 'shell'}
                className={desktopRightTab === 'shell' ? 'h-full w-full' : 'hidden'}
              >
                {renderPane('shell')}
              </div>
            </div>
          </aside>
        )}
      </main>
      ) : (
      <>
      {/* ─────────────────────── MOBILE / TABLET VIEW (< lg) ─────────────────────── */}
      <main
        id="main-workspace"
        className="flex flex-1 min-h-0 flex-col overflow-hidden bg-[var(--ide-bg-primary)]"
      >
        <div className="flex-1 min-h-0 overflow-hidden">
          {tabs.map((tab) => {
            const isVisible = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                aria-hidden={!isVisible}
                className={isVisible ? 'h-full w-full pane-enter' : 'hidden'}
              >
                {renderPane(
                  tab.pane,
                  tab.fileName,
                  () => openPane('agent'),
                  tab.pane === 'preview' && !isVisible,
                )}
              </div>
            );
          })}
        </div>
      </main>

      {/* Compact Mobile Bottom Dock (<= 64px, keeping header + dock <= 15% of 844px) */}
      <nav
        aria-label="Mobile workspace navigation"
        className="flex h-15 items-center justify-around border-t border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2 shrink-0"
      >
        <button
          type="button"
          onClick={() => openPane('agent')}
          className={`flex h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-medium cursor-pointer ${
            activeTab?.pane === 'agent'
              ? 'text-[var(--ide-accent)]'
              : 'text-[var(--ide-text-muted)]'
          }`}
        >
          <AgentIcon size={18} />
          <span>Agent</span>
        </button>

        <button
          type="button"
          onClick={() => openPane('codeEditor', activeFileName)}
          className={`flex h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-medium cursor-pointer ${
            activeTab?.pane === 'codeEditor'
              ? 'text-[var(--ide-accent)]'
              : 'text-[var(--ide-text-muted)]'
          }`}
        >
          <SvgIcon d={ICONS.codeAngleBrackets} size={18} />
          <span>Code</span>
        </button>

        <button
          type="button"
          onClick={() => openPane('preview')}
          className={`flex h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-medium cursor-pointer ${
            activeTab?.pane === 'preview'
              ? 'text-[var(--ide-accent)]'
              : 'text-[var(--ide-text-muted)]'
          }`}
        >
          <SvgIcon d={ICONS.monitor} size={18} />
          <span>Preview</span>
        </button>

        <button
          type="button"
          onClick={() => openPane('shell')}
          className={`flex h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-medium cursor-pointer ${
            activeTab?.pane === 'shell'
              ? 'text-[var(--ide-accent)]'
              : 'text-[var(--ide-text-muted)]'
          }`}
        >
          <SvgIcon d={ICONS.shell} size={18} />
          <span>Shell</span>
        </button>

        <button
          type="button"
          onClick={() => setShowAppSwitcher(true)}
          aria-label="Open workspace tabs and tools"
          className="flex h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-medium text-[var(--ide-text-muted)] cursor-pointer"
        >
          <SvgIcon d={ICONS.appSwitcher} size={18} />
          <span>Tabs ({tabs.length})</span>
        </button>
      </nav>
      </>
      )}

      {/* ─────────────────────── MOBILE FILE DRAWER ─────────────────────── */}
      {showFileDrawer && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden bg-black/60"
          onClick={() => setShowFileDrawer(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="h-full w-80 max-w-[85vw] border-r border-[var(--ide-border)] bg-[var(--ide-bg-primary)] shadow-2xl"
          >
            <FileTree
              files={files}
              activeFileName={activeFileName}
              revealNonce={revealNonce}
              onSelectFile={openFile}
              onCreateFile={handleCreateFile}
              onDuplicateFile={handleDuplicateFile}
              onDeleteFile={handleDeleteFile}
              onBack={() => setShowFileDrawer(false)}
            />
          </div>
        </div>
      )}

      {/* ─────────────────────── GLOBAL OVERLAYS ─────────────────────── */}
      <CommandPalette
        open={showCommandPalette}
        items={paletteItems}
        onClose={() => setShowCommandPalette(false)}
        onSelect={(item) => {
          if (item.kind === 'file' && item.fileName) openFile(item.fileName);
          else if (item.pane) openPane(item.pane);
        }}
      />

      <AppSwitcher
        open={showAppSwitcher}
        tabs={tabs}
        files={files}
        activeTabId={activeTab?.id ?? ''}
        onSelectTab={(tab) => {
          setActiveTabId(tab.id);
          if (tab.fileName) setActiveFileName(tab.fileName);
        }}
        onCloseTab={closeTab}
        onQuickAction={handleQuickAction}
        onOpenFiles={() => setShowFileDrawer(true)}
        onOpenSearch={() => setShowCommandPalette(true)}
        onClose={() => setShowAppSwitcher(false)}
      />

      <ChatsDrawer
        open={showChatsDrawer}
        chats={chats}
        activeChatId={activeChat.id}
        onSelectChat={setActiveChatId}
        onDeleteChat={handleDeleteChat}
        onNewChat={handleNewChat}
        onClose={() => setShowChatsDrawer(false)}
      />

      <QuickActionDrawer
        action={quickActionDrawer}
        onClose={() => setQuickActionDrawer(null)}
        onConfigureDatabase={() => {
          handleSaveSecret('DATABASE_URL', '', true);
          openPane('secrets');
        }}
        onConfigureAuth={() => {
          handleSaveSecret('AUTH_CALLBACK_URL', '', true);
          openPane('secrets');
        }}
        onOpenPane={(pane) => openPane(pane)}
        onOpenActiveEditor={() => openPane('codeEditor', activeFileName)}
      />

      <FloatingPipPreview
        visible={pipActive}
        isRunning={isRunning}
        files={committedPreviewFiles}
        revision={previewRevision}
        onExpand={() => {
          setPipActive(false);
          openPane('preview');
        }}
        onClose={() => setPipActive(false)}
      />
    </div>
  );
}
