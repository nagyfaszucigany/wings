import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  bundleWebPreviewHtml,
  computeWorkspaceMetrics,
  encodeOpenSshEd25519PublicKey,
  encodePkcs8PrivateKeyPem,
  getNixConfigFileNames,
  normalizeAndValidatePublishDomain,
  validateEnvVarKey,
} from '../../lib/workspaceLogic';
import type {
  DeploymentRecord,
  SecretEntry,
  SshKeyRecord,
  UserSettingsState,
  WorkflowItem,
  WorkspaceFile,
} from '../../types/workspace';
import { ICONS, NixFlakeIcon, SvgIcon } from '../Icons';
import { Toggle } from '../Toggle';

/* ─────────────────────────── PREVIEW PANE ─────────────────────────── */

interface PreviewPaneProps {
  files: Record<string, WorkspaceFile>;
  isRunning: boolean;
  previewRevision: number;
  pipActive: boolean;
  suppressIframe?: boolean;
  remoteUrl?: string;
  onResolveRemote?: (port: number) => void;
  onToggleRun: () => void;
  onRefreshPreview: () => void;
  onTogglePip: () => void;
  onOpenEditor: (fileName: string) => void;
}

export function PreviewPane({
  files,
  isRunning,
  previewRevision,
  pipActive,
  suppressIframe = false,
  remoteUrl = '',
  onResolveRemote,
  onToggleRun,
  onRefreshPreview,
  onTogglePip,
  onOpenEditor,
}: PreviewPaneProps) {
  const [port, setPort] = useState<string>('3000');
  const bundledHtml = useMemo(
    () => (isRunning && !suppressIframe ? bundleWebPreviewHtml(files) : ''),
    [files, isRunning, suppressIframe],
  );
  const usesRemote = Boolean(remoteUrl);

  return (
    <div className="flex h-full w-full flex-col bg-[var(--ide-bg-primary)] text-[var(--ide-text-primary)]">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--ide-border)] px-3 py-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <SvgIcon d={ICONS.monitor} size={16} className="text-[var(--ide-text-muted)] shrink-0" />
          <span className="truncate text-xs font-medium text-[var(--ide-text-secondary)] font-mono">
            {usesRemote ? `Sandbox · ${remoteUrl}` : 'Preview · index.html'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRefreshPreview}
            aria-label="Reload preview"
            className="flex h-8 items-center gap-1 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-xs font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer whitespace-nowrap"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={onTogglePip}
            aria-pressed={pipActive}
            className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
              pipActive
                ? 'border-[var(--ide-accent)] bg-[var(--ide-surface-active)] text-[var(--ide-accent)]'
                : 'border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)]'
            }`}
          >
            PiP
          </button>
          <button
            type="button"
            onClick={onToggleRun}
            className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white cursor-pointer whitespace-nowrap ${
              isRunning
                ? 'bg-red-600 hover:bg-red-700'
                : 'bg-[var(--ide-green)] hover:opacity-90'
            }`}
          >
            <SvgIcon d={isRunning ? ICONS.stopSquare : ICONS.playSmall} size={12} />
            <span>{isRunning ? 'Stop' : 'Run'}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      {isRunning ? (
        suppressIframe ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)]">
              <SvgIcon d={ICONS.monitor} size={24} className="text-emerald-500" />
            </div>
            <h3 className="text-sm font-semibold text-[var(--ide-text-primary)]">
              Preview is running in another panel
            </h3>
            <p className="mt-1 max-w-xs text-xs leading-relaxed text-[var(--ide-text-muted)]">
              The active Preview tab is displaying the live frame so scripts and console output do not execute twice.
            </p>
          </div>
        ) : usesRemote ? (
          <div className="flex-1 min-h-0 bg-white">
            <iframe
              key={remoteUrl + previewRevision}
              title="Sandbox App Preview"
              src={remoteUrl}
              className="h-full w-full border-0"
            />
          </div>
        ) : onResolveRemote ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <p className="mb-3 max-w-xs text-xs leading-relaxed text-[var(--ide-text-muted)]">
              Resolve the public HTTPS endpoint for a port running in the sandbox.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(event) => setPort(event.target.value)}
                aria-label="Sandbox port"
                className="h-9 w-24 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => onResolveRemote(Number(port) || 3000)}
                className="flex h-9 items-center rounded-lg bg-[var(--ide-accent)] px-4 text-xs font-semibold text-white hover:opacity-90 cursor-pointer whitespace-nowrap"
              >
                Open sandbox preview
              </button>
            </div>
            <button
              type="button"
              onClick={onToggleRun}
              className="mt-4 flex h-9 items-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 text-xs font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer whitespace-nowrap"
            >
              Use local bundle instead
            </button>
          </div>
        ) : (
          <div className="flex-1 min-h-0 bg-white">
            <iframe
              key={previewRevision}
              title="Live App Preview"
              sandbox="allow-scripts allow-forms allow-modals allow-same-origin"
              srcDoc={bundledHtml}
              className="h-full w-full border-0"
            />
          </div>
        )
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)]">
            <SvgIcon d={ICONS.monitor} size={24} className="text-[var(--ide-text-muted)]" />
          </div>
          <h3 className="text-sm font-semibold text-[var(--ide-text-primary)]">
            Preview is stopped
          </h3>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-[var(--ide-text-muted)]">
            Press Run to bundle index.html, styles.css, and script.js into the live preview frame.
          </p>
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleRun}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-[var(--ide-green)] px-4 text-xs font-semibold text-white hover:opacity-90 cursor-pointer whitespace-nowrap"
            >
              <SvgIcon d={ICONS.playSmall} size={12} />
              <span>Run preview</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenEditor('index.html')}
              className="flex h-9 items-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 text-xs font-medium text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer whitespace-nowrap"
            >
              Edit index.html
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── SECRETS PANE ─────────────────────────── */

interface SecretsPaneProps {
  secrets: SecretEntry[];
  onSaveSecret: (key: string, value: string, isConfig: boolean) => void;
  onDeleteSecret: (id: string) => void;
}

export function SecretsPane({ secrets, onSaveSecret, onDeleteSecret }: SecretsPaneProps) {
  const [keyInput, setKeyInput] = useState('');
  const [valInput, setValInput] = useState('');
  const [isConfig, setIsConfig] = useState(false);
  const [error, setError] = useState('');
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState('');
  const [copyError, setCopyError] = useState('');

  const keyInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const activeIds = new Set(secrets.map((s) => s.id));
    setRevealedIds((prev) => {
      const prevKeys = Object.keys(prev);
      if (prevKeys.every((id) => activeIds.has(id))) return prev;
      const next: Record<string, boolean> = {};
      for (const id of prevKeys) {
        if (activeIds.has(id) && prev[id]) {
          next[id] = true;
        }
      }
      return next;
    });
  }, [secrets]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const result = validateEnvVarKey(keyInput);
    if (!result.ok) {
      setError(result.error);
      keyInputRef.current?.focus();
      return;
    }
    // Preserve exact value including meaningful leading/trailing whitespace and allow empty strings
    onSaveSecret(result.key, valInput, isConfig);
    setKeyInput('');
    setValInput('');
    setError('');
  };

  const handleCopy = async (item: SecretEntry) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyError('');

    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopiedId(null);
      const msg = `Unable to copy ${item.key}: clipboard access is unavailable.`;
      setCopyError(msg);
      setCopyAnnouncement(msg);
      return;
    }

    try {
      await navigator.clipboard.writeText(item.value);
      setCopiedId(item.id);
      setCopyAnnouncement(`Copied ${item.key} to clipboard.`);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null);
        setCopyAnnouncement('');
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      setCopiedId(null);
      const msg = `Unable to copy ${item.key}: clipboard permission denied.`;
      setCopyError(msg);
      setCopyAnnouncement(msg);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[var(--ide-bg-primary)] p-4 text-[var(--ide-text-primary)] space-y-5">
      <div>
        <h2 className="text-base font-semibold">Secrets &amp; Environment Configs</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--ide-text-muted)]">
          Variables stored here are persisted locally for your workspace environment and shell.
        </p>
      </div>

      {/* Add Form */}
      <form
        onSubmit={handleAdd}
        noValidate
        className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3.5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold">
            Add {isConfig ? 'Configuration Variable' : 'Secret'}
          </span>
          <div
            role="group"
            aria-label="Variable type"
            className="flex items-center gap-1 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-0.5"
          >
            <button
              type="button"
              aria-pressed={!isConfig}
              onClick={() => setIsConfig(false)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                !isConfig
                  ? 'bg-[var(--ide-accent)] text-white'
                  : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
              }`}
            >
              Secret
            </button>
            <button
              type="button"
              aria-pressed={isConfig}
              onClick={() => setIsConfig(true)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                isConfig
                  ? 'bg-[var(--ide-accent)] text-white'
                  : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
              }`}
            >
              Config
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label htmlFor="secret-key-input" className="block text-[11px] font-medium text-[var(--ide-text-secondary)] mb-1">
              Variable Key
            </label>
            <input
              ref={keyInputRef}
              id="secret-key-input"
              type="text"
              value={keyInput}
              onChange={(e) => {
                setKeyInput(e.target.value);
                setError('');
              }}
              placeholder="KEY_NAME"
              required
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'secret-form-error' : undefined}
              className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs text-[var(--ide-text-primary)] placeholder:text-[var(--ide-text-muted)]"
            />
          </div>
          <div>
            <label htmlFor="secret-value-input" className="block text-[11px] font-medium text-[var(--ide-text-secondary)] mb-1">
              Variable Value
            </label>
            <input
              id="secret-value-input"
              type={isConfig ? 'text' : 'password'}
              value={valInput}
              onChange={(e) => {
                setValInput(e.target.value);
                setError('');
              }}
              placeholder={isConfig ? 'Value (can be empty)' : 'Secret value'}
              className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs text-[var(--ide-text-primary)] placeholder:text-[var(--ide-text-muted)]"
            />
          </div>
        </div>

        {error && (
          <p id="secret-form-error" role="alert" className="text-xs text-red-500">
            {error}
          </p>
        )}

        <button
          type="submit"
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--ide-accent)] px-3 text-xs font-semibold text-white hover:bg-[var(--ide-accent-hover)] cursor-pointer whitespace-nowrap"
        >
          <SvgIcon d={ICONS.plus} size={14} />
          <span>Save {isConfig ? 'Config' : 'Secret'}</span>
        </button>
      </form>

      {/* Screen-reader clipboard status & visible error if copy failed */}
      <div role="status" aria-live="polite" className="sr-only">
        {copyAnnouncement}
      </div>
      {copyError && (
        <p role="alert" className="text-xs text-red-500">
          {copyError}
        </p>
      )}

      {/* Entries List */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ide-text-muted)]">
          Stored Variables ({secrets.length})
        </h3>
        {secrets.map((item) => {
          const isRevealed = item.isConfig || !!revealedIds[item.id];
          const isCopied = copiedId === item.id;
          return (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-mono text-xs font-semibold text-[var(--ide-text-primary)]">
                    {item.key}
                  </span>
                  <span className="text-[11px] text-[var(--ide-text-muted)]">
                    · {item.isConfig ? 'Config' : 'Secret'}
                  </span>
                </div>
                <p className="mt-0.5 truncate font-mono text-xs text-[var(--ide-text-secondary)]">
                  {isRevealed ? (
                    item.value === '' ? (
                      <span className="italic text-[var(--ide-text-muted)]">(empty)</span>
                    ) : (
                      item.value
                    )
                  ) : (
                    '••••••••••••••••'
                  )}
                </p>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {!item.isConfig && (
                  <button
                    type="button"
                    aria-label={isRevealed ? `Hide ${item.key}` : `Reveal ${item.key}`}
                    aria-pressed={isRevealed}
                    onClick={() =>
                      setRevealedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ide-text-muted)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)] cursor-pointer"
                  >
                    <SvgIcon d={isRevealed ? ICONS.eyeOff : ICONS.eye} size={15} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={isCopied ? `Copied ${item.key}` : `Copy ${item.key}`}
                  onClick={() => void handleCopy(item)}
                  className="flex h-8 items-center justify-center rounded-lg px-2 text-xs text-[var(--ide-text-muted)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)] cursor-pointer"
                >
                  {isCopied ? (
                    <span className="text-emerald-500 font-medium">Copied</span>
                  ) : (
                    <SvgIcon d={ICONS.copy} size={14} />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${item.key}`}
                  onClick={() => onDeleteSecret(item.id)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ide-text-muted)] hover:bg-red-500/10 hover:text-red-500 cursor-pointer"
                >
                  <SvgIcon d={ICONS.trash} size={14} />
                </button>
              </div>
            </div>
          );
        })}
        {secrets.length === 0 && (
          <p className="rounded-xl border border-dashed border-[var(--ide-border)] p-4 text-center text-xs text-[var(--ide-text-muted)]">
            No secrets or configuration variables added yet.
          </p>
        )}
      </div>
    </div>
  );
}

/* ─────────────────────────── SHELL PANE ─────────────────────────── */

interface ShellPaneProps {
  lines: string[];
  interactive?: boolean;
  onOpenTerminal?: () => void;
  onTerminalInput?: (data: string) => void;
  onExecute: (cmd: string) => void;
  onClear: () => void;
}

export function ShellPane({
  lines,
  interactive = false,
  onOpenTerminal,
  onTerminalInput,
  onExecute,
  onClear,
}: ShellPaneProps) {
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histCursor, setHistCursor] = useState(-1);

  const draftRef = useRef<string>('');
  const outputRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottomRef = useRef<boolean>(true);

  useEffect(() => {
    const el = outputRef.current;
    if (!el || !shouldStickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [lines]);

  const handleOutputScroll = () => {
    const el = outputRef.current;
    if (!el) return;
    shouldStickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (interactive && onTerminalInput) {
      shouldStickToBottomRef.current = true;
      onTerminalInput(`${command}\n`);
      setCommand('');
      return;
    }

    const trimmed = command.trim();
    if (!trimmed) return;
    shouldStickToBottomRef.current = true;
    setHistory((prev) => (prev[0] === trimmed ? prev : [trimmed, ...prev].slice(0, 50)));
    setHistCursor(-1);
    draftRef.current = '';
    setCommand('');
    onExecute(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      if (histCursor === -1) {
        draftRef.current = command;
      }
      const next = Math.min(histCursor + 1, history.length - 1);
      setHistCursor(next);
      setCommand(history[next] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histCursor <= -1) {
        return;
      }
      const next = histCursor - 1;
      if (next < 0) {
        setHistCursor(-1);
        setCommand(draftRef.current);
      } else {
        setHistCursor(next);
        setCommand(history[next] ?? '');
      }
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#0d1117] text-[#e6edf3]">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2 shrink-0">
        <div className="flex items-center gap-2">
          <SvgIcon d={ICONS.shell} size={14} className="text-emerald-400" />
          <span className="font-mono text-xs font-semibold">workspace:~$</span>
        </div>

        <div className="flex items-center gap-1.5">
          {onOpenTerminal && (
            <button
              type="button"
              onClick={onOpenTerminal}
              title="Attach an interactive pseudo-terminal in the sandbox"
              className="h-7 rounded-md border border-emerald-400/40 bg-emerald-400/10 px-2 text-xs font-medium text-emerald-300 hover:bg-emerald-400/20 cursor-pointer whitespace-nowrap"
            >
              Attach shell
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              shouldStickToBottomRef.current = true;
              onExecute('help');
            }}
            className="h-7 rounded-md border border-white/10 px-2 text-xs text-white/80 hover:bg-white/10 hover:text-white cursor-pointer whitespace-nowrap"
          >
            Help
          </button>
          <button
            type="button"
            onClick={() => {
              shouldStickToBottomRef.current = true;
              onClear();
            }}
            aria-label="Clear terminal output"
            className="flex h-7 items-center gap-1 rounded-md border border-white/10 px-2 text-xs text-white/80 hover:bg-white/10 hover:text-white cursor-pointer whitespace-nowrap"
          >
            <SvgIcon d={ICONS.trash} size={12} />
            <span>Clear</span>
          </button>
        </div>
      </div>

      <div
        ref={outputRef}
        onScroll={handleOutputScroll}
        className="flex-1 overflow-y-auto p-3 font-mono text-xs leading-relaxed space-y-1"
      >
        {lines.map((line, i) => (
          <div key={i} className="whitespace-pre-wrap break-all">
            {line}
          </div>
        ))}
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-white/10 bg-[#11161d] px-3 py-2 shrink-0"
      >
        <span className="font-mono text-xs font-semibold text-emerald-400 shrink-0">$</span>
        <input
          type="text"
          value={command}
          onChange={(e) => {
            const val = e.target.value;
            setCommand(val);
            setHistCursor(-1);
            draftRef.current = val;
          }}
          onKeyDown={handleKeyDown}
          placeholder="Type a command (ls, cat README.md, grep, run, help)..."
          aria-label="Terminal command input"
          className="borderless-focus flex-1 bg-transparent font-mono text-xs text-white placeholder:text-[#94a3b8]"
        />
        <button
          type="submit"
          className="h-7 rounded-md bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20 cursor-pointer whitespace-nowrap shrink-0"
        >
          Run
        </button>
      </form>
    </div>
  );
}

/* ─────────────────────────── PUBLISHING PANE ─────────────────────────── */

interface PublishingPaneProps {
  secrets: SecretEntry[];
  deployments: DeploymentRecord[];
  onPublish: (record: Omit<DeploymentRecord, 'id' | 'publishedAt'>) => void;
}

export function PublishingPane({
  secrets,
  deployments,
  onPublish,
}: PublishingPaneProps) {
  const [domain, setDomain] = useState('workspace-starter.app');
  const [domainError, setDomainError] = useState('');
  const [access, setAccess] = useState<'Public' | 'Private'>('Public');
  const [deploymentType, setDeploymentType] =
    useState<'Autoscale' | 'Reserved VM' | 'Static'>('Autoscale');
  const [buildCommand, setBuildCommand] = useState('npm run build');
  const [runCommand, setRunCommand] = useState('npm start');
  const [portConfig, setPortConfig] = useState('3000 -> 80');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [publishNotice, setPublishNotice] = useState('');

  const domainInputRef = useRef<HTMLInputElement>(null);

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = normalizeAndValidatePublishDomain(domain);
    if (!validation.ok) {
      setDomainError(validation.error);
      setPublishNotice('');
      domainInputRef.current?.focus();
      return;
    }

    setDomainError('');
    setDomain(validation.host);
    onPublish({
      url: validation.url,
      access,
      deploymentType,
      buildCommand,
      runCommand,
      portMapping: portConfig.trim() || '3000 -> 80',
      status: 'Live',
    });
    setPublishNotice(`Published snapshot to ${validation.url}`);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[var(--ide-bg-primary)] p-4 text-[var(--ide-text-primary)] space-y-5">
      <div>
        <h2 className="text-base font-semibold">Publish Workspace App</h2>
        <p className="mt-1 text-xs text-[var(--ide-text-muted)]">
          Configure domain visibility, build commands, and publish a snapshot of your workspace.
        </p>
      </div>

      <form
        onSubmit={handlePublish}
        noValidate
        className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-4"
      >
        <div>
          <label
            htmlFor="publish-domain"
            className="block text-xs font-medium text-[var(--ide-text-secondary)] mb-1"
          >
            Primary Domain
          </label>
          <input
            ref={domainInputRef}
            id="publish-domain"
            type="text"
            value={domain}
            onChange={(e) => {
              setDomain(e.target.value);
              setDomainError('');
            }}
            required
            aria-invalid={Boolean(domainError)}
            aria-describedby={domainError ? 'publish-domain-error' : undefined}
            className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 font-mono text-xs text-[var(--ide-text-primary)]"
          />
          {domainError && (
            <p id="publish-domain-error" role="alert" className="mt-1.5 text-xs text-red-500">
              {domainError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <p id="publish-access-label" className="text-xs font-medium">
              App Access
            </p>
            <p className="text-[11px] text-[var(--ide-text-muted)]">
              Control who can reach the published endpoint.
            </p>
          </div>
          <div
            role="group"
            aria-labelledby="publish-access-label"
            className="flex items-center gap-1 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-0.5"
          >
            {(['Public', 'Private'] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                aria-pressed={access === opt}
                onClick={() => setAccess(opt)}
                className={`rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                  access === opt
                    ? 'bg-[var(--ide-accent)] text-white'
                    : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          aria-expanded={showAdvanced}
          aria-controls="publish-advanced-settings"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 py-2 text-xs font-medium text-[var(--ide-text-secondary)] hover:text-[var(--ide-text-primary)] cursor-pointer"
        >
          <span>Adjust build &amp; runtime settings</span>
          <SvgIcon d={showAdvanced ? ICONS.chevronUp : ICONS.chevronDown} size={14} />
        </button>

        {showAdvanced && (
          <div
            id="publish-advanced-settings"
            className="space-y-3 border-t border-[var(--ide-border-subtle)] pt-3"
          >
            <div>
              <span id="publish-deployment-type-label" className="block text-xs font-medium mb-1">
                Deployment Type
              </span>
              <div
                role="group"
                aria-labelledby="publish-deployment-type-label"
                className="grid grid-cols-3 gap-1.5"
              >
                {(['Autoscale', 'Reserved VM', 'Static'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={deploymentType === t}
                    onClick={() => setDeploymentType(t)}
                    className={`h-8 rounded-lg border text-xs font-medium cursor-pointer ${
                      deploymentType === t
                        ? 'border-[var(--ide-accent)] bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                        : 'border-[var(--ide-border)] bg-[var(--ide-bg-primary)] text-[var(--ide-text-secondary)]'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="publish-build-cmd" className="block text-xs font-medium mb-1">
                  Build command
                </label>
                <input
                  id="publish-build-cmd"
                  type="text"
                  value={buildCommand}
                  onChange={(e) => setBuildCommand(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="publish-run-cmd" className="block text-xs font-medium mb-1">
                  Run command
                </label>
                <input
                  id="publish-run-cmd"
                  type="text"
                  value={runCommand}
                  onChange={(e) => setRunCommand(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
                />
              </div>
            </div>

            <div>
              <label htmlFor="publish-port-mapping" className="block text-xs font-medium mb-1">
                Port mapping
              </label>
              <input
                id="publish-port-mapping"
                type="text"
                value={portConfig}
                onChange={(e) => setPortConfig(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
              />
            </div>

            <div className="rounded-lg border border-[var(--ide-border-subtle)] bg-[var(--ide-bg-primary)] p-2.5">
              <p className="text-[11px] font-medium text-[var(--ide-text-muted)]">
                Synced workspace variables ({secrets.length}):{' '}
                <span className="font-mono text-[var(--ide-text-secondary)]">
                  {secrets.map((s) => s.key).join(', ') || 'None'}
                </span>
              </p>
            </div>
          </div>
        )}

        <button
          type="submit"
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[var(--ide-accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--ide-accent-hover)] cursor-pointer whitespace-nowrap"
        >
          <SvgIcon d={ICONS.publish} size={15} />
          <span>Publish deployment</span>
        </button>

        {publishNotice && (
          <p role="status" className="text-xs font-medium text-emerald-500">
            {publishNotice}
          </p>
        )}
      </form>

      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ide-text-muted)]">
          Recent Deployments ({deployments.length})
        </h3>
        {deployments.map((d) => {
          const statusLabel = d.status ?? 'Live';
          return (
            <div
              key={d.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <p className="truncate font-mono text-xs font-semibold text-[var(--ide-accent)]">
                  {d.url}
                </p>
                <p className="text-[11px] text-[var(--ide-text-muted)]">
                  {d.deploymentType} · {d.access}
                  {d.portMapping ? ` · ${d.portMapping}` : ''} ·{' '}
                  {new Date(d.publishedAt).toLocaleString()}
                </p>
              </div>
              <span
                className={`text-xs font-medium shrink-0 ${
                  statusLabel === 'Live'
                    ? 'text-emerald-500'
                    : 'text-[var(--ide-text-muted)]'
                }`}
              >
                {statusLabel}
              </span>
            </div>
          );
        })}
        {deployments.length === 0 && (
          <p className="text-xs text-[var(--ide-text-muted)]">No deployments published yet.</p>
        )}
      </div>
    </div>
  );
}

/* ─────────────────────────── WORKFLOWS PANE ─────────────────────────── */

interface WorkflowsPaneProps {
  workflows: WorkflowItem[];
  onCreateWorkflow: (name: string, command: string, description: string) => void;
  onRunWorkflow: (id: string) => void;
}

export function WorkflowsPane({
  workflows,
  onCreateWorkflow,
  onRunWorkflow,
}: WorkflowsPaneProps) {
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<{
    field: 'name' | 'command';
    message: string;
  } | null>(null);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const commandInputRef = useRef<HTMLInputElement>(null);

  const filtered = workflows.filter(
    (w) =>
      w.name.toLowerCase().includes(search.toLowerCase()) ||
      w.command.toLowerCase().includes(search.toLowerCase()),
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError({ field: 'name', message: 'Enter a workflow name.' });
      nameInputRef.current?.focus();
      return;
    }
    if (!command.trim()) {
      setFormError({ field: 'command', message: 'Enter a shell command to run.' });
      commandInputRef.current?.focus();
      return;
    }

    onCreateWorkflow(
      name.trim(),
      command.trim(),
      description.trim() || `Runs "${command.trim()}"`,
    );
    setName('');
    setCommand('');
    setDescription('');
    setFormError(null);
    setShowNew(false);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[var(--ide-bg-primary)] p-4 text-[var(--ide-text-primary)] space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Workflows</h2>
          <p className="text-xs text-[var(--ide-text-muted)]">
            Automate preview runs and shell tasks.
          </p>
        </div>
        <button
          type="button"
          aria-expanded={showNew}
          aria-controls="new-workflow-form"
          onClick={() => {
            setShowNew((v) => !v);
            setFormError(null);
          }}
          className="flex h-9 items-center gap-1.5 rounded-lg bg-[var(--ide-accent)] px-3 text-xs font-semibold text-white hover:bg-[var(--ide-accent-hover)] cursor-pointer whitespace-nowrap shrink-0"
        >
          <SvgIcon d={ICONS.plus} size={14} />
          <span>New workflow</span>
        </button>
      </div>

      {showNew && (
        <form
          id="new-workflow-form"
          onSubmit={handleSubmit}
          noValidate
          className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3.5 space-y-2.5"
        >
          <div>
            <label htmlFor="wf-name" className="block text-[11px] font-medium text-[var(--ide-text-secondary)] mb-1">
              Workflow name
            </label>
            <input
              ref={nameInputRef}
              id="wf-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (formError?.field === 'name') setFormError(null);
              }}
              placeholder="Workflow name (e.g. Check HTML)"
              required
              aria-invalid={formError?.field === 'name'}
              aria-describedby={formError?.field === 'name' ? 'workflow-form-error' : undefined}
              className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="wf-command" className="block text-[11px] font-medium text-[var(--ide-text-secondary)] mb-1">
              Command
            </label>
            <input
              ref={commandInputRef}
              id="wf-command"
              type="text"
              value={command}
              onChange={(e) => {
                setCommand(e.target.value);
                if (formError?.field === 'command') setFormError(null);
              }}
              placeholder="Command (e.g. ls -l, grep TODO, run)"
              required
              aria-invalid={formError?.field === 'command'}
              aria-describedby={formError?.field === 'command' ? 'workflow-form-error' : undefined}
              className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="wf-description" className="block text-[11px] font-medium text-[var(--ide-text-secondary)] mb-1">
              Description (optional)
            </label>
            <input
              id="wf-description"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short description (optional)"
              className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs"
            />
          </div>

          {formError && (
            <p id="workflow-form-error" role="alert" className="text-xs text-red-500">
              {formError.message}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowNew(false);
                setFormError(null);
              }}
              className="h-8 rounded-lg border border-[var(--ide-border)] px-3 text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-8 rounded-lg bg-[var(--ide-accent)] px-3 text-xs font-semibold text-white cursor-pointer"
            >
              Save workflow
            </button>
          </div>
        </form>
      )}

      <div className="flex items-center gap-2 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 h-9 focus-within:border-[var(--ide-accent)]">
        <SvgIcon d={ICONS.search} size={14} className="text-[var(--ide-text-muted)]" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search workflows..."
          aria-label="Search workflows"
          className="borderless-focus w-full bg-transparent text-xs"
        />
      </div>

      <div className="space-y-2.5">
        {filtered.map((wf) => {
          const status = wf.lastStatus ?? 'idle';
          const statusBadge =
            status === 'success'
              ? { label: 'Success', cls: 'text-emerald-500 bg-emerald-500/10' }
              : status === 'error'
                ? { label: 'Error', cls: 'text-red-500 bg-red-500/10' }
                : status === 'running'
                  ? { label: 'Running', cls: 'text-amber-500 bg-amber-500/10' }
                  : null;
          return (
            <div
              key={wf.id}
              className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-sm font-semibold">{wf.name}</p>
                    {statusBadge && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold shrink-0 ${statusBadge.cls}`}
                      >
                        {statusBadge.label}
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-xs text-[var(--ide-text-muted)]">$ {wf.command}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onRunWorkflow(wf.id)}
                  className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--ide-green)] px-3 text-xs font-semibold text-white hover:opacity-90 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <SvgIcon d={ICONS.playSmall} size={11} />
                  <span>Run</span>
                </button>
              </div>
              <p className="text-xs text-[var(--ide-text-secondary)]">{wf.description}</p>
              {wf.lastOutput && (
                <pre className="overflow-x-auto rounded-lg border border-[var(--ide-border-subtle)] bg-[var(--ide-bg-editor)] p-2 font-mono text-[11px] text-[var(--ide-text-secondary)]">
                  {wf.lastOutput}
                </pre>
              )}
            </div>
          );
        })}
        {workflows.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--ide-border)] p-4 text-center text-xs text-[var(--ide-text-muted)]">
            No workflows yet. Create a workflow to automate commands.
          </p>
        ) : filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--ide-border)] p-4 text-center text-xs text-[var(--ide-text-muted)]">
            No workflows match &quot;{search}&quot;.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/* ─────────────────────────── USER SETTINGS PANE ─────────────────────────── */

interface UserSettingsPaneProps {
  settings: UserSettingsState;
  onUpdate: <K extends keyof UserSettingsState>(key: K, val: UserSettingsState[K]) => void;
}

export function UserSettingsPane({ settings, onUpdate }: UserSettingsPaneProps) {
  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[var(--ide-bg-primary)] p-4 text-[var(--ide-text-primary)] space-y-5">
      <div>
        <h2 className="text-base font-semibold">Workspace &amp; Editor Settings</h2>
        <p className="mt-1 text-xs text-[var(--ide-text-muted)]">
          Changes apply immediately and persist across reloads.
        </p>
      </div>

      {/* Appearance */}
      <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ide-text-muted)]">
          Appearance &amp; Layout
        </h3>

        <div className="flex items-center justify-between gap-3">
          <div>
            <p id="settings-theme-label" className="text-xs font-semibold">
              Theme
            </p>
            <p className="text-[11px] text-[var(--ide-text-muted)]">
              Switch workspace surface contrast.
            </p>
          </div>
          <div
            role="group"
            aria-labelledby="settings-theme-label"
            className="flex items-center gap-1 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-0.5"
          >
            {(['Dark', 'Light'] as const).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={settings.theme === t}
                onClick={() => onUpdate('theme', t)}
                className={`flex items-center gap-1 rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                  settings.theme === t
                    ? 'bg-[var(--ide-accent)] text-white'
                    : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
                }`}
              >
                <SvgIcon d={t === 'Dark' ? ICONS.moon : ICONS.sun} size={13} />
                <span>{t}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--ide-border-subtle)] pt-3">
          <div>
            <p id="settings-dock-label" className="text-xs font-semibold">
              Sidebar &amp; Split Position (Desktop)
            </p>
            <p className="text-[11px] text-[var(--ide-text-muted)]">
              Choose left or right dock placement on wide screens.
            </p>
          </div>
          <div
            role="group"
            aria-labelledby="settings-dock-label"
            className="flex items-center gap-1 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-0.5"
          >
            {(
              [
                { id: 'leftSidebar', label: 'Left', icon: ICONS.sidebarLeft },
                { id: 'rightSidebar', label: 'Right', icon: ICONS.sidebarRight },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={settings.agentPosition === opt.id}
                onClick={() => onUpdate('agentPosition', opt.id)}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  settings.agentPosition === opt.id
                    ? 'bg-[var(--ide-accent)] text-white'
                    : 'text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]'
                }`}
              >
                <SvgIcon d={opt.icon} size={13} />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Code Editor */}
      <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ide-text-muted)]">
          Code Editor
        </h3>

        <div className="flex items-center justify-between gap-3">
          <span id="settings-fontsize-label" className="text-xs font-semibold">
            Font size
          </span>
          <div role="group" aria-labelledby="settings-fontsize-label" className="flex items-center gap-1">
            {[12, 13, 14, 16].map((sz) => (
              <button
                key={sz}
                type="button"
                aria-pressed={settings.fontSize === sz}
                onClick={() => onUpdate('fontSize', sz)}
                className={`h-8 rounded-lg border px-2.5 text-xs font-medium tabular-nums cursor-pointer ${
                  settings.fontSize === sz
                    ? 'border-[var(--ide-accent)] bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                    : 'border-[var(--ide-border)] bg-[var(--ide-bg-primary)] text-[var(--ide-text-muted)]'
                }`}
              >
                {sz}px
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--ide-border-subtle)] pt-3">
          <span id="settings-indent-label" className="text-xs font-semibold">
            Indent size
          </span>
          <div role="group" aria-labelledby="settings-indent-label" className="flex items-center gap-1">
            {[2, 4].map((spaces) => (
              <button
                key={spaces}
                type="button"
                aria-pressed={settings.indentSize === spaces}
                onClick={() => onUpdate('indentSize', spaces)}
                className={`h-8 rounded-lg border px-2.5 text-xs font-medium tabular-nums cursor-pointer ${
                  settings.indentSize === spaces
                    ? 'border-[var(--ide-accent)] bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
                    : 'border-[var(--ide-border)] bg-[var(--ide-bg-primary)] text-[var(--ide-text-muted)]'
                }`}
              >
                {spaces} spaces
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ide-border-subtle)] pt-3">
          <span className="text-xs font-semibold">Word wrap</span>
          <Toggle
            isOn={settings.wordWrap}
            onToggle={() => onUpdate('wordWrap', !settings.wordWrap)}
            ariaLabel="Word wrap"
          />
        </div>
      </div>

      {/* Preview & Agent */}
      <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ide-text-muted)]">
          Runtime &amp; Notifications
        </h3>

        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold">Automatic preview</p>
            <p className="text-[11px] text-[var(--ide-text-muted)]">
              Auto-refresh live preview when HTML, CSS, or JS changes.
            </p>
          </div>
          <Toggle
            isOn={settings.autoPreview}
            onToggle={() => onUpdate('autoPreview', !settings.autoPreview)}
            ariaLabel="Automatic preview"
          />
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ide-border-subtle)] pt-3">
          <span className="text-xs font-semibold">Agent audio notification</span>
          <Toggle
            isOn={settings.agentAudio}
            onToggle={() => onUpdate('agentAudio', !settings.agentAudio)}
            ariaLabel="Agent audio notification"
          />
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ide-border-subtle)] pt-3">
          <span className="text-xs font-semibold">Agent push notification</span>
          <Toggle
            isOn={settings.agentPush}
            onToggle={() => onUpdate('agentPush', !settings.agentPush)}
            ariaLabel="Agent push notification"
          />
        </div>

        <div className="border-t border-[var(--ide-border-subtle)] pt-3">
          <label htmlFor="settings-forward-ports" className="block text-xs font-semibold mb-1">
            Forward opened ports
          </label>
          <input
            id="settings-forward-ports"
            type="text"
            value={settings.forwardPorts}
            onChange={(e) => onUpdate('forwardPorts', e.target.value)}
            className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
          />
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────── DEVELOPER PANE ─────────────────────────── */

type DevSection = 'overview' | 'build' | 'networking' | 'nix' | 'ssh';

const DEV_TABS: { id: DevSection; label: string; icon: string }[] = [
  { id: 'overview', label: 'Resources', icon: ICONS.cube },
  { id: 'build', label: 'Build', icon: ICONS.bolt },
  { id: 'networking', label: 'Networking', icon: ICONS.networking },
  { id: 'nix', label: 'System (Nix)', icon: ICONS.cube },
  { id: 'ssh', label: 'SSH Keys', icon: ICONS.key },
];

interface DeveloperPaneProps {
  files: Record<string, WorkspaceFile>;
  forwardPorts: string;
  sshKeys: SshKeyRecord[];
  onAddSshKey: (key: SshKeyRecord) => void;
  onDeleteSshKey: (id: string) => void;
  onOpenFile: (fileName: string) => void;
  onRunCommand: (cmd: string) => void;
  canCompile?: boolean;
  onCompile?: (
    targetFile: string,
    backend: 'c' | 'multicore',
  ) => Promise<{ stdout: string; stderr: string; exit_code: number }>;
}

export function DeveloperPane({
  files,
  forwardPorts,
  sshKeys,
  onAddSshKey,
  onDeleteSshKey,
  onOpenFile,
  onRunCommand,
  canCompile = false,
  onCompile,
}: DeveloperPaneProps) {
  const [section, setSection] = useState<DevSection>('overview');
  const [sshKeyName, setSshKeyName] = useState('workspace-ed25519');
  const [sshError, setSshError] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);
  const [sshStatusMsg, setSshStatusMsg] = useState('');
  const [buildTarget, setBuildTarget] = useState('main.zig');
  const [buildBackend, setBuildBackend] = useState<'c' | 'multicore'>('multicore');
  const [buildOutput, setBuildOutput] = useState('');
  const [isBuilding, setIsBuilding] = useState(false);

  const handleCompile = useCallback(async () => {
    if (!onCompile) return;
    const target = buildTarget.trim();
    if (!target) return;
    setIsBuilding(true);
    setBuildOutput(`compiling ${target}…`);
    try {
      const result = await onCompile(target, buildBackend);
      const combined = [result.stdout, result.stderr].filter(Boolean).join('\n');
      setBuildOutput(`${combined}\n[exit ${result.exit_code}]`.trim());
    } catch (error) {
      setBuildOutput(error instanceof Error ? error.message : 'The build failed.');
    } finally {
      setIsBuilding(false);
    }
  }, [buildBackend, buildTarget, onCompile]);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const metrics = useMemo(() => computeWorkspaceMetrics(files), [files]);
  const nixFiles = useMemo(() => getNixConfigFileNames(files), [files]);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = DEV_TABS.findIndex((t) => t.id === section);
    if (idx === -1) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = DEV_TABS[(idx + 1) % DEV_TABS.length];
      if (next) setSection(next.id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = DEV_TABS[(idx - 1 + DEV_TABS.length) % DEV_TABS.length];
      if (prev) setSection(prev.id);
    }
  };

  const handleGenerateKey = async () => {
    setSshError('');
    setSshStatusMsg('');
    if (typeof window === 'undefined' || !window.crypto?.subtle) {
      setSshError('Web Crypto API is unavailable in this environment.');
      return;
    }

    setIsGenerating(true);
    try {
      const kp = (await window.crypto.subtle.generateKey(
        { name: 'Ed25519' },
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair;

      const rawPubBuffer = await window.crypto.subtle.exportKey('raw', kp.publicKey);
      const pkcs8PrivBuffer = await window.crypto.subtle.exportKey('pkcs8', kp.privateKey);

      const label = sshKeyName.trim() || 'workspace-ed25519';
      const publicKey = encodeOpenSshEd25519PublicKey(new Uint8Array(rawPubBuffer), label);
      const privateKeyPem = encodePkcs8PrivateKeyPem(new Uint8Array(pkcs8PrivBuffer));

      const record: SshKeyRecord = {
        id: `ssh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label,
        publicKey,
        privateKeyPem,
        createdAt: Date.now(),
      };
      onAddSshKey(record);
      setSshStatusMsg(`Generated Ed25519 SSH key pair "${label}".`);
    } catch {
      setSshError('Ed25519 key generation is not supported in this browser.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCopyPublicKey = async (record: SshKeyRecord) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setSshError('');
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setSshError('Clipboard access is unavailable.');
      return;
    }
    try {
      await navigator.clipboard.writeText(record.publicKey);
      setCopiedKeyId(record.id);
      setSshStatusMsg(`Copied public key for ${record.label}.`);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKeyId(null);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      setSshError('Unable to copy public key to clipboard.');
    }
  };

  const handleDownloadPrivateKey = (record: SshKeyRecord) => {
    const safeSlug = record.label.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'id_ed25519';
    const blob = new Blob([record.privateKeyPem + '\n'], { type: 'application/x-pem-file' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeSlug}.pem`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setSshStatusMsg(`Downloaded private key PEM for ${record.label}.`);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[var(--ide-bg-primary)] p-4 text-[var(--ide-text-primary)] space-y-4">
      <div>
        <h2 className="text-base font-semibold">Developer Tools &amp; Environment</h2>
        <p className="mt-1 text-xs text-[var(--ide-text-muted)]">
          Inspect workspace metrics, network ports, Nix environment, and SSH access.
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Developer sections"
        onKeyDown={handleTabKeyDown}
        className="grid grid-cols-2 gap-2 sm:grid-cols-4"
      >
        {DEV_TABS.map((tab) => {
          const isSelected = section === tab.id;
          return (
            <button
              key={tab.id}
              id={`dev-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`dev-panel-${tab.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setSection(tab.id)}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                isSelected
                  ? 'border-[var(--ide-accent)] bg-[var(--ide-surface-active)]'
                  : 'border-[var(--ide-border)] bg-[var(--ide-bg-secondary)]'
              }`}
            >
              {tab.id === 'nix' ? (
                <NixFlakeIcon size={14} />
              ) : (
                <SvgIcon d={tab.icon} size={14} />
              )}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`dev-panel-${section}`}
        aria-labelledby={`dev-tab-${section}`}
      >
        {section === 'build' && (
          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--ide-text-primary)]">
                Compile &amp; run
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ide-text-muted)]">
                Builds run in the sandbox with the Zig compiler or the Futhark
                optimizing compiler. Zig targets execute through
                <code className="mx-1 font-mono">zig build-exe</code>; Futhark
                sources can target the sequential or the multicore CPU backend.
              </p>
            </div>

            {canCompile ? (
              <>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto]">
                  <input
                    type="text"
                    value={buildTarget}
                    onChange={(event) => setBuildTarget(event.target.value)}
                    aria-label="Target file"
                    placeholder="main.zig or program.fut"
                    className="h-9 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 font-mono text-xs"
                  />
                  <select
                    value={buildBackend}
                    onChange={(event) =>
                      setBuildBackend(event.target.value === 'c' ? 'c' : 'multicore')
                    }
                    aria-label="Futhark backend"
                    className="h-9 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2 text-xs"
                  >
                    <option value="multicore">multicore</option>
                    <option value="c">c</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleCompile()}
                    disabled={isBuilding}
                    className="h-9 rounded-lg bg-[var(--ide-accent)] px-3 text-xs font-semibold text-white hover:opacity-90 cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    {isBuilding ? 'Building…' : 'Compile'}
                  </button>
                </div>
                <pre className="max-h-64 overflow-auto rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-3 font-mono text-[11px] leading-relaxed text-[var(--ide-text-secondary)] whitespace-pre-wrap">
                  {buildOutput || 'No build yet.'}
                </pre>
              </>
            ) : (
              <p className="rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-3 text-xs leading-relaxed text-[var(--ide-text-muted)]">
                Start a sandbox to compile Zig and Futhark sources.
              </p>
            )}
          </div>
        )}

        {section === 'overview' && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3.5">
              <p className="text-[11px] uppercase text-[var(--ide-text-muted)]">Workspace Files</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{metrics.fileCount}</p>
            </div>
            <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3.5">
              <p className="text-[11px] uppercase text-[var(--ide-text-muted)]">Total Lines</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{metrics.totalLines}</p>
            </div>
            <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3.5">
              <p className="text-[11px] uppercase text-[var(--ide-text-muted)]">Source Size</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">
                {metrics.formattedSize}
              </p>
            </div>
          </div>
        )}

        {section === 'networking' && (
          <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-2">
            <p className="text-xs font-semibold">Active Port Mapping</p>
            <p className="font-mono text-xs text-[var(--ide-text-secondary)]">
              Port 3000 &rarr; http://localhost:3000 (Mode: {forwardPorts})
            </p>
            <button
              type="button"
              onClick={() => onRunCommand('env')}
              className="mt-2 h-8 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 text-xs font-medium cursor-pointer"
            >
              Print env in Shell
            </button>
          </div>
        )}

        {section === 'nix' && (
          <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-2.5">
            <p className="text-xs font-semibold">Packager &amp; Runtime Files</p>
            {nixFiles.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {nixFiles.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => onOpenFile(name)}
                    className="h-8 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 font-mono text-xs hover:border-[var(--ide-accent)] cursor-pointer"
                  >
                    {name}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[var(--ide-text-muted)]">
                No Nix or container configuration files (flake.nix, replit.nix, Dockerfile) found.
              </p>
            )}
          </div>
        )}

        {section === 'ssh' && (
          <div className="rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-4 space-y-3">
            <div>
              <p className="text-xs font-semibold">SSH Keys (Ed25519)</p>
              <p className="mt-0.5 text-[11px] text-[var(--ide-text-muted)]">
                Generate cryptographic Ed25519 key pairs via Web Crypto and export your private key PEM.
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label htmlFor="dev-ssh-label" className="block text-[11px] font-medium text-[var(--ide-text-secondary)] mb-1">
                  Key label
                </label>
                <input
                  id="dev-ssh-label"
                  type="text"
                  value={sshKeyName}
                  onChange={(e) => setSshKeyName(e.target.value)}
                  placeholder="workspace-ed25519"
                  className="h-9 w-full rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs"
                />
              </div>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void handleGenerateKey()}
                className="h-9 rounded-lg bg-[var(--ide-accent)] px-3 text-xs font-semibold text-white hover:bg-[var(--ide-accent-hover)] disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                {isGenerating ? 'Generating...' : 'Generate key'}
              </button>
            </div>

            <div role="status" aria-live="polite" className="sr-only">
              {sshStatusMsg}
            </div>
            {sshError && (
              <p role="alert" className="text-xs text-red-500">
                {sshError}
              </p>
            )}

            <div className="space-y-2">
              {sshKeys.map((k) => {
                const isCopied = copiedKeyId === k.id;
                return (
                  <div
                    key={k.id}
                    className="rounded-lg border border-[var(--ide-border-subtle)] bg-[var(--ide-bg-primary)] p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ide-text-primary)]">
                        {k.label}
                      </span>
                      <span className="text-[11px] text-[var(--ide-text-muted)]">
                        {new Date(k.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="truncate font-mono text-[11px] text-[var(--ide-text-secondary)]">
                      {k.publicKey}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyPublicKey(k)}
                        aria-label={isCopied ? `Copied public key ${k.label}` : `Copy public key ${k.label}`}
                        className="h-7 rounded-md border border-[var(--ide-border)] px-2.5 text-[11px] font-medium hover:bg-[var(--ide-surface-hover)] cursor-pointer"
                      >
                        {isCopied ? 'Copied' : 'Copy public key'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadPrivateKey(k)}
                        className="h-7 rounded-md border border-[var(--ide-border)] px-2.5 text-[11px] font-medium hover:bg-[var(--ide-surface-hover)] cursor-pointer"
                      >
                        Download private PEM
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete SSH key ${k.label}`}
                        onClick={() => onDeleteSshKey(k.id)}
                        className="h-7 rounded-md border border-[var(--ide-border)] px-2.5 text-[11px] font-medium text-red-400 hover:bg-red-500/10 cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}

              {sshKeys.length === 0 && (
                <p className="rounded-lg border border-dashed border-[var(--ide-border)] p-3 text-center text-xs text-[var(--ide-text-muted)]">
                  No SSH keys generated yet. Click Generate key to create a real Ed25519 key pair.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─────────────────────────── README PANE ─────────────────────────── */

interface ReadmePaneProps {
  readmeContent: string;
  onEditReadme: () => void;
}

export function ReadmePane({ readmeContent, onEditReadme }: ReadmePaneProps) {
  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[var(--ide-bg-primary)] p-4 text-[var(--ide-text-primary)] space-y-4">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--ide-border)] pb-3">
        <div className="flex items-center gap-2">
          <SvgIcon d={ICONS.readme} size={18} className="text-[var(--ide-text-muted)]" />
          <span className="font-mono text-sm font-semibold">README.md</span>
        </div>
        <button
          type="button"
          onClick={onEditReadme}
          className="h-8 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 text-xs font-medium hover:bg-[var(--ide-surface-hover)] cursor-pointer whitespace-nowrap"
        >
          Edit in Code Editor
        </button>
      </div>

      <article className="space-y-3 text-xs leading-relaxed text-[var(--ide-text-secondary)]">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => (
              <h1 className="text-xl font-bold tracking-tight text-[var(--ide-text-primary)]">
                {children}
              </h1>
            ),
            h2: ({ children }) => (
              <h2 className="pt-2 text-base font-semibold text-[var(--ide-text-primary)]">
                {children}
              </h2>
            ),
            h3: ({ children }) => (
              <h3 className="pt-1.5 text-sm font-semibold text-[var(--ide-text-primary)]">
                {children}
              </h3>
            ),
            h4: ({ children }) => (
              <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide text-[var(--ide-text-primary)]">
                {children}
              </h4>
            ),
            h5: ({ children }) => (
              <h5 className="text-xs font-semibold text-[var(--ide-text-primary)]">
                {children}
              </h5>
            ),
            h6: ({ children }) => (
              <h6 className="text-xs font-medium text-[var(--ide-text-muted)]">
                {children}
              </h6>
            ),
            p: ({ children }) => (
              <p className="text-xs leading-relaxed text-[var(--ide-text-secondary)]">
                {children}
              </p>
            ),
            ul: ({ children }) => (
              <ul className="list-disc pl-5 space-y-1 text-xs text-[var(--ide-text-secondary)]">
                {children}
              </ul>
            ),
            ol: ({ children }) => (
              <ol className="list-decimal pl-5 space-y-1 text-xs text-[var(--ide-text-secondary)]">
                {children}
              </ol>
            ),
            li: ({ children }) => <li className="leading-relaxed">{children}</li>,
            blockquote: ({ children }) => (
              <blockquote className="border-l-2 border-[var(--ide-accent)] pl-3 italic text-[var(--ide-text-muted)]">
                {children}
              </blockquote>
            ),
            hr: () => <hr className="border-[var(--ide-border)] my-3" />,
            a: ({ href, children }) => (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--ide-accent)] underline hover:opacity-80"
              >
                {children}
              </a>
            ),
            pre: ({ children }) => (
              <pre className="overflow-x-auto rounded-lg border border-[var(--ide-border-subtle)] bg-[var(--ide-bg-editor)] p-3 font-mono text-[11px] text-[var(--ide-text-primary)] [&_code]:bg-transparent [&_code]:p-0 [&_code]:rounded-none">
                {children}
              </pre>
            ),
            img: ({ src, alt }) => (
              <img
                src={src}
                alt={alt ?? ''}
                className="max-w-full rounded-lg border border-[var(--ide-border)]"
              />
            ),
            code: ({ className, children, ...props }) => {
              const isBlock = Boolean(className?.includes('language-'));
              if (isBlock) {
                return (
                  <code className={`font-mono text-[11px] ${className ?? ''}`} {...props}>
                    {children}
                  </code>
                );
              }
              return (
                <code
                  className="rounded bg-[var(--ide-bg-secondary)] px-1 py-0.5 font-mono text-[11px] text-[var(--ide-text-primary)]"
                  {...props}
                >
                  {children}
                </code>
              );
            },
            table: ({ children }) => (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse border border-[var(--ide-border)] text-left text-xs">
                  {children}
                </table>
              </div>
            ),
            th: ({ children }) => (
              <th className="border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 py-1.5 font-semibold text-[var(--ide-text-primary)]">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="border border-[var(--ide-border)] px-2.5 py-1.5">
                {children}
              </td>
            ),
          }}
        >
          {readmeContent}
        </ReactMarkdown>
      </article>
    </div>
  );
}
