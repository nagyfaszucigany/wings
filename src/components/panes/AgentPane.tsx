import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  FormEvent,
  KeyboardEvent,
  RefObject,
  UIEvent,
} from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AGENT_SUGGESTIONS } from '../../lib/workspaceData';
import { hasOwnFile } from '../../lib/workspaceLogic';
import type {
  AgentFileEdit,
  ChatSession,
  WorkspaceFile,
} from '../../types/workspace';
import { AgentIcon, ICONS, SvgIcon } from '../Icons';

type AgentMode = 'Build' | 'Plan';

type ChatMessage = ChatSession['messages'][number];

type WorkspaceFiles = Record<string, WorkspaceFile>;

type FileEditHandler = (
  messageId: string,
  edit: AgentFileEdit,
  editIndex: number,
) => void;

interface AgentPaneProps {
  files: WorkspaceFiles;
  activeChat: ChatSession;
  allChatsCount: number;
  isSending: boolean;
  mode: AgentMode;
  fastMode: boolean;
  onModeChange: (mode: AgentMode) => void;
  onFastModeToggle: () => void;
  onSendMessage: (prompt: string) => Promise<boolean>;
  onCancelSend?: () => void;
  onNewChat: () => void;
  onOpenChatsDrawer: () => void;
  onApplyFileEdit: FileEditHandler;
  onUndoFileEdit?: FileEditHandler;
  onOpenFile?: (fileName: string) => void;
}

interface Draft {
  text: string;
  revision: number;
}

interface RequestInfo {
  chatId: string;
  mode: AgentMode;
  fastMode: boolean;
}

interface InFlightRequest {
  info: RequestInfo;
  cancelRequested: boolean;
}

interface SendingSnapshot {
  isSending: boolean;
  request: RequestInfo | null;
}

type HistoryView =
  | { kind: 'live' }
  | { kind: 'paused'; end: number }
  | { kind: 'history'; end: number };

type ScrollIntent = 'top' | 'bottom' | null;

interface MessageItemProps {
  message: ChatMessage;
  files: WorkspaceFiles;
  onApplyFileEdit: FileEditHandler;
  onUndoFileEdit?: FileEditHandler;
  onOpenFile?: (fileName: string) => void;
}

interface MessageHistoryProps {
  messages: ChatSession['messages'];
  files: WorkspaceFiles;
  busy: boolean;
  request: RequestInfo | null;
  error: string | null;
  onSuggestion: (prompt: string) => void;
  onDismissError: () => void;
  onApplyFileEdit: FileEditHandler;
  onUndoFileEdit?: FileEditHandler;
  onOpenFile?: (fileName: string) => void;
}

interface ComposerProps {
  draft: string;
  busy: boolean;
  mode: AgentMode;
  fastMode: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  onModeChange: (mode: AgentMode) => void;
  onFastModeToggle: () => void;
}

interface ModeSelectorProps {
  mode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
}

const MESSAGE_PAGE_SIZE = 50;

const SCROLL_BOTTOM_THRESHOLD = 48;

const AGENT_MODES = ['Build', 'Plan'] as const;

const EMPTY_DRAFT: Draft = {
  text: '',
  revision: 0,
};

const MARKDOWN_PLUGINS = [remarkGfm];

function combineClasses(
  ...classes: Array<string | null | undefined | false>
): string {
  return classes.filter(Boolean).join(' ');
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  if (typeof error === 'string' && error.trim()) {
    return error;
  }

  return 'The agent request failed. Please try again.';
}

function isNearBottom(element: HTMLElement): boolean {
  return (
    element.scrollHeight -
      element.scrollTop -
      element.clientHeight <=
    SCROLL_BOTTOM_THRESHOLD
  );
}

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ node: _node, className, ...props }) => (
    <h1
      {...props}
      className={combineClasses(
        'text-sm font-bold text-[var(--ide-text-primary)]',
        className,
      )}
    />
  ),

  h2: ({ node: _node, className, ...props }) => (
    <h2
      {...props}
      className={combineClasses(
        'text-[13px] font-semibold text-[var(--ide-text-primary)]',
        className,
      )}
    />
  ),

  h3: ({ node: _node, className, ...props }) => (
    <h3
      {...props}
      className={combineClasses(
        'text-xs font-semibold text-[var(--ide-text-primary)]',
        className,
      )}
    />
  ),

  h4: ({ node: _node, className, ...props }) => (
    <h4
      {...props}
      className={combineClasses(
        'text-xs font-semibold text-[var(--ide-text-primary)]',
        className,
      )}
    />
  ),

  h5: ({ node: _node, className, ...props }) => (
    <h5
      {...props}
      className={combineClasses(
        'text-xs font-medium text-[var(--ide-text-primary)]',
        className,
      )}
    />
  ),

  h6: ({ node: _node, className, ...props }) => (
    <h6
      {...props}
      className={combineClasses(
        'text-xs font-medium text-[var(--ide-text-secondary)]',
        className,
      )}
    />
  ),

  p: ({ node: _node, className, ...props }) => (
    <p
      {...props}
      className={combineClasses(
        'text-[13px] leading-relaxed',
        className,
      )}
    />
  ),

  ul: ({ node: _node, className, ...props }) => (
    <ul
      {...props}
      className={combineClasses(
        'list-disc space-y-1 pl-4 text-[13px] [&>li.task-list-item]:list-none',
        className,
      )}
    />
  ),

  ol: ({ node: _node, className, ...props }) => (
    <ol
      {...props}
      className={combineClasses(
        'list-decimal space-y-1 pl-4 text-[13px] [&>li.task-list-item]:list-none',
        className,
      )}
    />
  ),

  li: ({ node: _node, className, ...props }) => (
    <li
      {...props}
      className={combineClasses(
        'break-words [&>input[type=checkbox]]:mr-1.5',
        className,
      )}
    />
  ),

  pre: ({ node: _node, className, ...props }) => (
    <pre
      {...props}
      tabIndex={0}
      aria-label="Code block"
      className={combineClasses(
        'block max-w-full overflow-x-auto overscroll-x-contain whitespace-pre rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-editor)] p-2.5 font-mono text-[11px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)] [&_code]:whitespace-pre [&_code]:rounded-none [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit [&_code]:[overflow-wrap:normal]',
        className,
      )}
    />
  ),

  code: ({ node: _node, className, ...props }) => (
    <code
      {...props}
      className={combineClasses(
        'rounded bg-[var(--ide-bg-primary)] px-1 py-0.5 font-mono text-[11px] [overflow-wrap:anywhere]',
        className,
      )}
    />
  ),

  a: ({ node: _node, className, ...props }) => (
    <a
      {...props}
      target="_blank"
      rel="noopener noreferrer"
      className={combineClasses(
        'text-[var(--ide-accent)] underline hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)] [overflow-wrap:anywhere]',
        className,
      )}
    />
  ),

  table: ({ node: _node, className, ...props }) => (
    <div
      role="region"
      aria-label="Markdown table"
      tabIndex={0}
      className="max-w-full overflow-x-auto overscroll-x-contain rounded-lg border border-[var(--ide-border)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
    >
      <table
        {...props}
        className={combineClasses(
          'w-full border-collapse text-left text-xs',
          className,
        )}
      />
    </div>
  ),

  th: ({ node: _node, className, ...props }) => (
    <th
      {...props}
      className={combineClasses(
        'border-b border-r border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 py-2 font-semibold last:border-r-0',
        className,
      )}
    />
  ),

  td: ({ node: _node, className, ...props }) => (
    <td
      {...props}
      className={combineClasses(
        'border-b border-r border-[var(--ide-border)] px-2.5 py-2 align-top last:border-r-0',
        className,
      )}
    />
  ),

  blockquote: ({ node: _node, className, ...props }) => (
    <blockquote
      {...props}
      className={combineClasses(
        'border-l-2 border-[var(--ide-border)] pl-3 text-[var(--ide-text-secondary)]',
        className,
      )}
    />
  ),

  hr: ({ node: _node, className, ...props }) => (
    <hr
      {...props}
      className={combineClasses(
        'my-2 border-[var(--ide-border)]',
        className,
      )}
    />
  ),
};

const AssistantMarkdown = memo(function AssistantMarkdown({
  text,
}: {
  text: ChatMessage['text'];
}) {
  return (
    <div className="min-w-0 max-w-full space-y-2 break-words [overflow-wrap:anywhere] [&_img]:h-auto [&_img]:max-w-full">
      <ReactMarkdown
        remarkPlugins={MARKDOWN_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

const FileEditItem = memo(function FileEditItem({
  messageId,
  edit,
  editIndex,
  existsInWorkspace,
  onApplyFileEdit,
  onUndoFileEdit,
  onOpenFile,
}: {
  messageId: string;
  edit: AgentFileEdit;
  editIndex: number;
  existsInWorkspace: boolean;
  onApplyFileEdit: FileEditHandler;
  onUndoFileEdit?: FileEditHandler;
  onOpenFile?: (fileName: string) => void;
}) {
  const canOpenFile = existsInWorkspace && Boolean(onOpenFile);

  const canUndo =
    Boolean(edit.applied) &&
    edit.previousContent !== undefined &&
    Boolean(onUndoFileEdit);

  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 py-2">
      <div className="flex min-w-0 flex-1 basis-32 flex-wrap items-center gap-1.5">
        {canOpenFile && onOpenFile ? (
          <button
            type="button"
            onClick={() => onOpenFile(edit.fileName)}
            title={edit.fileName}
            className="min-w-0 max-w-full cursor-pointer break-all text-left font-mono text-xs font-medium text-[var(--ide-accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
          >
            {edit.fileName}
          </button>
        ) : (
          <span
            title={edit.fileName}
            className="min-w-0 max-w-full break-all font-mono text-xs font-medium text-[var(--ide-text-primary)]"
          >
            {edit.fileName}
          </span>
        )}

        {!existsInWorkspace && (
          <span className="shrink-0 text-[10px] text-[var(--ide-text-muted)]">
            (new file)
          </span>
        )}

        {edit.partial && (
          <span className="shrink-0 text-[10px] font-medium text-amber-500">
            (partial)
          </span>
        )}
      </div>

      <div className="ml-auto flex max-w-full flex-wrap items-center gap-1">
        {canUndo && onUndoFileEdit && (
          <button
            type="button"
            onClick={() => onUndoFileEdit(messageId, edit, editIndex)}
            aria-label={`Undo change to ${edit.fileName}`}
            className="h-7 cursor-pointer whitespace-nowrap rounded-md border border-[var(--ide-border)] px-2 text-xs font-medium text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
          >
            Undo
          </button>
        )}

        <button
          type="button"
          disabled={Boolean(edit.applied)}
          onClick={() => {
            if (!edit.applied) {
              onApplyFileEdit(messageId, edit, editIndex);
            }
          }}
          aria-label={
            edit.applied
              ? `Change applied to ${edit.fileName}`
              : `Apply change to ${edit.fileName}`
          }
          className={combineClasses(
            'h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]',
            edit.applied
              ? 'cursor-default bg-emerald-500/15 text-emerald-500'
              : 'cursor-pointer bg-[var(--ide-accent)] text-white hover:bg-[var(--ide-accent-hover)]',
          )}
        >
          {edit.applied ? 'Applied' : 'Apply change'}
        </button>
      </div>
    </div>
  );
});

const MessageItem = memo(function MessageItem({
  message,
  files,
  onApplyFileEdit,
  onUndoFileEdit,
  onOpenFile,
}: MessageItemProps) {
  const isUser = message.role === 'user';
  const isError = message.role === 'error';

  return (
    <article
      aria-label={
        isUser
          ? 'Your message'
          : isError
            ? 'Agent error'
            : 'Agent response'
      }
      className={combineClasses(
        'flex min-w-0 flex-col',
        isUser ? 'items-end' : 'items-start',
      )}
    >
      <div
        className={combineClasses(
          'min-w-0 max-w-[92%] rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed',
          isUser
            ? 'bg-[var(--ide-accent)] text-white'
            : isError
              ? 'border border-red-500/40 bg-red-500/10 text-red-400'
              : 'border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] text-[var(--ide-text-primary)]',
        )}
      >
        {message.role === 'assistant' ? (
          <AssistantMarkdown text={message.text} />
        ) : (
          <div
            role={isError ? 'alert' : undefined}
            className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          >
            {message.text}
          </div>
        )}

        {Boolean(message.fileEdits?.length) && (
          <div className="mt-3 min-w-0 space-y-2 border-t border-[var(--ide-border)] pt-2.5">
            {message.fileEdits?.map((edit, index) => (
              <FileEditItem
                key={`${message.id}-${index}-${edit.fileName}`}
                messageId={message.id}
                edit={edit}
                editIndex={index}
                existsInWorkspace={hasOwnFile(files, edit.fileName)}
                onApplyFileEdit={onApplyFileEdit}
                onUndoFileEdit={onUndoFileEdit}
                onOpenFile={onOpenFile}
              />
            ))}
          </div>
        )}
      </div>
    </article>
  );
});

const EmptyState = memo(function EmptyState({
  busy,
  onSuggestion,
}: {
  busy: boolean;
  onSuggestion: (prompt: string) => void;
}) {
  return (
    <div className="flex min-h-full min-w-0 flex-col justify-between gap-6">
      <div className="pt-2">
        <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)]">
          <AgentIcon size={22} />
        </div>

        <h2 className="text-lg font-semibold tracking-tight text-[var(--ide-text-primary)]">
          What do you want to build or inspect?
        </h2>

        <p className="mt-1 text-xs leading-relaxed text-[var(--ide-text-muted)]">
          Agent reads your workspace files and returns explanations or file
          updates you can apply with one click.
        </p>
      </div>

      <div className="space-y-2">
        <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--ide-text-muted)]">
          Suggestions
        </p>

        <div className="flex min-w-0 flex-col gap-2">
          {AGENT_SUGGESTIONS.map((row, rowIndex) => (
            <div
              key={rowIndex}
              className="flex min-w-0 flex-wrap gap-2"
            >
              {row.map((suggestion, suggestionIndex) => (
                <button
                  key={`${suggestionIndex}-${suggestion}`}
                  type="button"
                  disabled={busy}
                  onClick={() => onSuggestion(suggestion)}
                  className="max-w-full cursor-pointer break-words rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 py-2 text-left text-xs font-medium text-[var(--ide-text-secondary)] transition-colors hover:border-[var(--ide-accent)] hover:text-[var(--ide-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)] disabled:cursor-not-allowed disabled:opacity-50 [overflow-wrap:anywhere]"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

const RequestProgress = memo(function RequestProgress({
  request,
}: {
  request: RequestInfo;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="mx-3 mb-3 flex w-fit min-w-0 max-w-[calc(100%-1.5rem)] shrink-0 items-center gap-2.5 rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3.5 py-2.5 text-xs text-[var(--ide-text-secondary)]"
    >
      <span
        aria-hidden="true"
        className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[var(--ide-accent)] border-t-transparent motion-reduce:animate-none"
      />

      <span className="min-w-0 break-words">
        {request.mode === 'Plan'
          ? 'Agent is planning...'
          : `Agent is reviewing workspace (${request.fastMode ? 'Fast' : 'Deep'})...`}
      </span>
    </div>
  );
});

const RequestError = memo(function RequestError({
  error,
  onDismiss,
}: {
  error: string;
  onDismiss: () => void;
}) {
  return (
    <div className="mx-3 mb-3 flex min-w-0 shrink-0 items-start justify-between gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
      <div
        role="alert"
        className="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
      >
        {error}
      </div>

      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss agent error"
        className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-medium hover:bg-red-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400"
      >
        Dismiss
      </button>
    </div>
  );
});

const MessageHistory = memo(function MessageHistory({
  messages,
  files,
  busy,
  request,
  error,
  onSuggestion,
  onDismissError,
  onApplyFileEdit,
  onUndoFileEdit,
  onOpenFile,
}: MessageHistoryProps) {
  const [view, setView] = useState<HistoryView>({
    kind: 'live',
  });

  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const scrollIntentRef = useRef<ScrollIntent>('bottom');

  const messageCount = messages.length;

  const end =
    view.kind === 'live'
      ? messageCount
      : Math.min(Math.max(view.end, 0), messageCount);

  const start = Math.max(0, end - MESSAGE_PAGE_SIZE);

  const visibleMessages = messages.slice(start, end);

  const hasEarlierMessages = start > 0;
  const hasNewerMessages = end < messageCount;
  const newerMessageCount = messageCount - end;

  const scrollToBottom = useCallback(() => {
    const viewport = viewportRef.current;

    if (!viewport) {
      return;
    }

    viewport.scrollTop = Math.max(
      0,
      viewport.scrollHeight - viewport.clientHeight,
    );
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;

    if (!viewport) {
      return;
    }

    const intent = scrollIntentRef.current;

    if (intent !== null) {
      scrollIntentRef.current = null;

      if (intent === 'top') {
        viewport.scrollTop = 0;
      } else {
        scrollToBottom();
      }

      followingRef.current = isNearBottom(viewport);
      return;
    }

    if (view.kind === 'live' && followingRef.current) {
      scrollToBottom();
    }
  }, [
    messages,
    start,
    end,
    view.kind,
    request,
    error,
    scrollToBottom,
  ]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;

    if (!viewport || !content) {
      return;
    }

    const handleResize = () => {
      if (
        view.kind === 'live' &&
        followingRef.current &&
        scrollIntentRef.current === null
      ) {
        scrollToBottom();
      }
    };

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', handleResize);

      return () => {
        window.removeEventListener('resize', handleResize);
      };
    }

    const observer = new ResizeObserver(handleResize);

    observer.observe(viewport);
    observer.observe(content);

    return () => {
      observer.disconnect();
    };
  }, [view.kind, scrollToBottom]);

  useEffect(() => {
    if (messageCount === 0 && view.kind !== 'live') {
      followingRef.current = true;
      scrollIntentRef.current = 'bottom';
      setView({ kind: 'live' });
    }
  }, [messageCount, view.kind]);

  const handleScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      const viewport = event.currentTarget;
      const nearBottom = isNearBottom(viewport);

      followingRef.current = nearBottom;

      if (view.kind === 'live') {
        if (!nearBottom && messageCount > 0) {
          setView({
            kind: 'paused',
            end: messageCount,
          });
        }

        return;
      }

      if (
        view.kind === 'paused' &&
        nearBottom &&
        messageCount - end < MESSAGE_PAGE_SIZE
      ) {
        followingRef.current = true;
        scrollIntentRef.current = 'bottom';
        setView({ kind: 'live' });
      }
    },
    [view.kind, messageCount, end],
  );

  const showEarlierMessages = useCallback(() => {
    if (start <= 0) {
      return;
    }

    followingRef.current = false;
    scrollIntentRef.current = 'bottom';

    setView({
      kind: 'history',
      end: start,
    });
  }, [start]);

  const showNewerMessages = useCallback(() => {
    if (end >= messageCount) {
      return;
    }

    const nextEnd = Math.min(
      messageCount,
      end + MESSAGE_PAGE_SIZE,
    );

    followingRef.current = false;
    scrollIntentRef.current = 'top';

    setView({
      kind: 'history',
      end: nextEnd,
    });
  }, [end, messageCount]);

  const showLatestMessages = useCallback(() => {
    followingRef.current = true;

    if (view.kind === 'live') {
      scrollToBottom();
      return;
    }

    scrollIntentRef.current = 'bottom';
    setView({ kind: 'live' });
  }, [view.kind, scrollToBottom]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {(hasEarlierMessages || view.kind !== 'live') &&
        messageCount > 0 && (
          <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ide-border)] px-3 py-2">
            <span className="text-[10px] tabular-nums text-[var(--ide-text-muted)]">
              Messages {start + 1}–{end} of {messageCount}
            </span>

            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={!hasEarlierMessages}
                onClick={showEarlierMessages}
                className="cursor-pointer rounded-md border border-[var(--ide-border)] px-2 py-1 text-[10px] font-medium text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                Earlier
              </button>

              <button
                type="button"
                disabled={!hasNewerMessages}
                onClick={showNewerMessages}
                className="cursor-pointer rounded-md border border-[var(--ide-border)] px-2 py-1 text-[10px] font-medium text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                Newer
              </button>

              <button
                type="button"
                onClick={showLatestMessages}
                className="cursor-pointer rounded-md border border-[var(--ide-border)] px-2 py-1 text-[10px] font-medium text-[var(--ide-accent)] hover:bg-[var(--ide-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
              >
                Latest
                {newerMessageCount > 0
                  ? ` (${newerMessageCount})`
                  : ''}
              </button>
            </div>

            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="sr-only"
            >
              {newerMessageCount > 0
                ? `${newerMessageCount} newer ${newerMessageCount === 1 ? 'message is' : 'messages are'} available.`
                : ''}
            </span>
          </div>
        )}

      <div
        ref={viewportRef}
        onScroll={handleScroll}
        tabIndex={0}
        role="region"
        aria-label="Agent conversation"
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-4 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--ide-accent)]"
        style={{
          scrollBehavior: 'auto',
          overflowAnchor: 'none',
        }}
      >
        <div
          ref={contentRef}
          className="min-h-full min-w-0"
        >
          {messageCount === 0 ? (
            <EmptyState
              busy={busy}
              onSuggestion={onSuggestion}
            />
          ) : (
            <div
              role="log"
              aria-label="Chat messages"
              aria-live={view.kind === 'live' ? 'polite' : 'off'}
              aria-relevant="additions text"
              aria-atomic={false}
              className="min-w-0 space-y-4"
            >
              {visibleMessages.map((message) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  files={files}
                  onApplyFileEdit={onApplyFileEdit}
                  onUndoFileEdit={onUndoFileEdit}
                  onOpenFile={onOpenFile}
                />
              ))}
            </div>
          )}

          <div aria-hidden="true" className="h-px" />
        </div>
      </div>

      {request && <RequestProgress request={request} />}

      {error && (
        <RequestError
          error={error}
          onDismiss={onDismissError}
        />
      )}
    </div>
  );
});

const ModeSelector = memo(function ModeSelector({
  mode,
  onModeChange,
}: ModeSelectorProps) {
  const [open, setOpen] = useState(false);

  const popupId = useId();

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const buildRef = useRef<HTMLButtonElement>(null);
  const planRef = useRef<HTMLButtonElement>(null);

  const selectedModeRef = useRef(mode);

  useLayoutEffect(() => {
    selectedModeRef.current = mode;
  }, [mode]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);

    if (restoreFocus) {
      triggerRef.current?.focus({
        preventScroll: true,
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }

    const selectedButton =
      selectedModeRef.current === 'Build'
        ? buildRef.current
        : planRef.current;

    selectedButton?.focus({
      preventScroll: true,
    });
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const container = containerRef.current;

      if (
        container &&
        event.target instanceof Node &&
        !container.contains(event.target)
      ) {
        closeMenu(false);
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const container = containerRef.current;

      if (
        container &&
        event.target instanceof Node &&
        !container.contains(event.target)
      ) {
        closeMenu(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        closeMenu(true);
      }
    };

    document.addEventListener(
      'pointerdown',
      handlePointerDown,
      true,
    );

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener(
        'pointerdown',
        handlePointerDown,
        true,
      );

      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, closeMenu]);

  const handleOptionKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    option: AgentMode,
  ) => {
    let nextMode: AgentMode | null = null;

    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowLeft':
        nextMode = option === 'Build' ? 'Plan' : 'Build';
        break;

      case 'Home':
        nextMode = 'Build';
        break;

      case 'End':
        nextMode = 'Plan';
        break;

      default:
        return;
    }

    event.preventDefault();

    const nextButton =
      nextMode === 'Build' ? buildRef.current : planRef.current;

    nextButton?.focus({
      preventScroll: true,
    });
  };

  return (
    <div
      ref={containerRef}
      className="relative min-w-0 max-w-full"
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Agent mode: ${mode}`}
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        onClick={() => {
          if (open) {
            closeMenu(true);
          } else {
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          if (
            !open &&
            (event.key === 'ArrowDown' ||
              event.key === 'ArrowUp')
          ) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="flex h-8 max-w-full shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-xs font-medium text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
      >
        <span>{mode}</span>

        <SvgIcon
          d={ICONS.chevronDown}
          size={13}
          className="shrink-0 text-[var(--ide-text-muted)]"
        />
      </button>

      {open && (
        <div
          id={popupId}
          role="group"
          aria-label="Choose agent mode"
          className="menu-animate absolute bottom-full left-0 z-30 mb-1 w-44 max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-1 shadow-xl motion-reduce:animate-none"
        >
          {AGENT_MODES.map((option) => (
            <button
              ref={option === 'Build' ? buildRef : planRef}
              key={option}
              type="button"
              aria-pressed={mode === option}
              onKeyDown={(event) =>
                handleOptionKeyDown(event, option)
              }
              onClick={() => {
                if (mode !== option) {
                  onModeChange(option);
                }

                closeMenu(true);
              }}
              className={combineClasses(
                'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]',
                mode === option
                  ? 'bg-[var(--ide-surface-active)] font-semibold text-[var(--ide-text-primary)]'
                  : 'text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)]',
              )}
            >
              <span>{option}</span>

              {mode === option && (
                <SvgIcon
                  d={ICONS.check}
                  size={14}
                  className="shrink-0 text-[var(--ide-accent)]"
                />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

const Composer = memo(function Composer({
  draft,
  busy,
  mode,
  fastMode,
  textareaRef,
  onDraftChange,
  onSubmit,
  onCancel,
  onModeChange,
  onFastModeToggle,
}: ComposerProps) {
  const composingRef = useRef(false);

  const canSend = !busy && draft.trim().length > 0;
  const canCancel = busy && Boolean(onCancel);
  const actionDisabled = !canSend && !canCancel;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (canSend && !composingRef.current) {
      onSubmit();
    }
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      composingRef.current
    ) {
      return;
    }

    event.preventDefault();

    if (canSend) {
      event.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="min-w-0 shrink-0 border-t border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-3"
    >
      <div className="min-w-0 rounded-xl border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] p-2.5 transition-colors focus-within:border-[var(--ide-accent)]">
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(event) =>
            onDraftChange(event.currentTarget.value)
          }
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          placeholder={
            mode === 'Build'
              ? 'Ask Agent to edit files, fix bugs, or explain code...'
              : 'Ask Agent to outline an architecture or step-by-step plan...'
          }
          rows={2}
          aria-label="Prompt Agent"
          className="borderless-focus block max-h-32 min-h-10 w-full min-w-0 resize-none overflow-y-auto bg-transparent text-[13px] text-[var(--ide-text-primary)] placeholder:text-[var(--ide-text-muted)]"
        />

        <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            <ModeSelector
              mode={mode}
              onModeChange={onModeChange}
            />

            <button
              type="button"
              aria-pressed={fastMode}
              onClick={onFastModeToggle}
              className={combineClasses(
                'flex h-8 max-w-full shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]',
                fastMode
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-500'
                  : 'border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]',
              )}
            >
              <SvgIcon
                d={ICONS.bolt}
                size={13}
                className="shrink-0"
              />

              <span>Fast</span>
            </button>
          </div>

          <button
            type={canCancel ? 'button' : 'submit'}
            aria-disabled={actionDisabled}
            aria-label={
              canCancel
                ? 'Cancel agent request'
                : busy
                  ? 'Agent request in progress'
                  : 'Send message to Agent'
            }
            onClick={(event) => {
              if (actionDisabled) {
                event.preventDefault();
                return;
              }

              if (canCancel && onCancel) {
                event.preventDefault();
                onCancel();
              }
            }}
            className={combineClasses(
              'ml-auto flex h-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]',
              canCancel
                ? 'cursor-pointer bg-red-600 px-2.5 text-xs font-semibold text-white hover:bg-red-700'
                : canSend
                  ? 'w-8 cursor-pointer bg-[var(--ide-accent)] text-white hover:bg-[var(--ide-accent-hover)]'
                  : 'w-8 cursor-not-allowed bg-[var(--ide-bg-tertiary)] text-[var(--ide-text-muted)]',
            )}
          >
            {canCancel ? (
              <span>Stop</span>
            ) : busy ? (
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
              />
            ) : (
              <SvgIcon d={ICONS.arrowUp} size={16} />
            )}
          </button>
        </div>
      </div>
    </form>
  );
});

const AgentHeader = memo(function AgentHeader({
  title,
  allChatsCount,
  onNewChat,
  onOpenChatsDrawer,
}: {
  title: string;
  allChatsCount: number;
  onNewChat: () => void;
  onOpenChatsDrawer: () => void;
}) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ide-border)] px-3 py-2">
      <div className="flex min-w-0 flex-1 basis-24 items-center gap-2">
        <div className="shrink-0">
          <AgentIcon size={18} />
        </div>

        <span
          title={title}
          className="min-w-0 truncate text-sm font-semibold"
        >
          {title}
        </span>
      </div>

      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenChatsDrawer}
          aria-label={`Open chats, ${allChatsCount} ${allChatsCount === 1 ? 'chat' : 'chats'}`}
          className="flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 py-1 text-xs font-medium text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
        >
          <SvgIcon
            d={ICONS.history}
            size={14}
            className="shrink-0"
          />

          <span className="min-w-0 break-words">
            Chats ({allChatsCount})
          </span>
        </button>

        <button
          type="button"
          onClick={onNewChat}
          className="flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 py-1 text-xs font-medium text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ide-accent)]"
        >
          <SvgIcon
            d={ICONS.newChat}
            size={14}
            className="shrink-0"
          />

          <span className="min-w-0 break-words">
            New chat
          </span>
        </button>
      </div>
    </div>
  );
});

export function AgentPane({
  files,
  activeChat,
  allChatsCount,
  isSending,
  mode,
  fastMode,
  onModeChange,
  onFastModeToggle,
  onSendMessage,
  onCancelSend,
  onNewChat,
  onOpenChatsDrawer,
  onApplyFileEdit,
  onUndoFileEdit,
  onOpenFile,
}: AgentPaneProps) {
  const chatId = activeChat.id;

  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(
    () => new Map(),
  );

  const [requestErrors, setRequestErrors] = useState<
    ReadonlyMap<string, string>
  >(() => new Map());

  const [pendingRequest, setPendingRequest] =
    useState<RequestInfo | null>(null);

  const [sendingSnapshot, setSendingSnapshot] =
    useState<SendingSnapshot>(() => ({
      isSending,
      request: isSending
        ? {
            chatId,
            mode,
            fastMode,
          }
        : null,
    }));

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const inFlightRef = useRef<InFlightRequest | null>(null);

  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (sendingSnapshot.isSending !== isSending) {
    setSendingSnapshot({
      isSending,
      request: isSending
        ? pendingRequest ?? {
            chatId,
            mode,
            fastMode,
          }
        : null,
    });
  }

  const busy = isSending || pendingRequest !== null;

  const currentRequest =
    pendingRequest ??
    (isSending
      ? sendingSnapshot.request ?? {
          chatId,
          mode,
          fastMode,
        }
      : null);

  const visibleRequest =
    currentRequest?.chatId === chatId
      ? currentRequest
      : null;

  const activeDraft = drafts.get(chatId) ?? EMPTY_DRAFT;

  const activeError = requestErrors.get(chatId) ?? null;

  const setRequestError = useCallback(
    (targetChatId: string, error: string | null) => {
      if (!mountedRef.current) {
        return;
      }

      setRequestErrors((previous) => {
        if (error === null) {
          if (!previous.has(targetChatId)) {
            return previous;
          }

          const next = new Map(previous);
          next.delete(targetChatId);
          return next;
        }

        if (previous.get(targetChatId) === error) {
          return previous;
        }

        const next = new Map(previous);
        next.set(targetChatId, error);
        return next;
      });
    },
    [],
  );

  const handleDraftChange = useCallback(
    (value: string) => {
      setDrafts((previous) => {
        const current = previous.get(chatId) ?? EMPTY_DRAFT;

        if (current.text === value) {
          return previous;
        }

        const next = new Map(previous);

        next.set(chatId, {
          text: value,
          revision: current.revision + 1,
        });

        return next;
      });
    },
    [chatId],
  );

  const submitPrompt = useCallback(
    async (
      prompt: string,
      submittedDraftRevision: number | null,
    ): Promise<void> => {
      const trimmedPrompt = prompt.trim();

      if (
        !trimmedPrompt ||
        isSending ||
        inFlightRef.current !== null ||
        !mountedRef.current
      ) {
        return;
      }

      const request: InFlightRequest = {
        info: {
          chatId,
          mode,
          fastMode,
        },
        cancelRequested: false,
      };

      inFlightRef.current = request;

      setPendingRequest(request.info);
      setRequestError(chatId, null);

      try {
        const sent = await onSendMessage(trimmedPrompt);

        if (!mountedRef.current) {
          return;
        }

        if (sent) {
          if (submittedDraftRevision !== null) {
            setDrafts((previous) => {
              const current =
                previous.get(request.info.chatId) ??
                EMPTY_DRAFT;

              if (
                current.revision !== submittedDraftRevision ||
                current.text !== prompt
              ) {
                return previous;
              }

              const next = new Map(previous);

              next.set(request.info.chatId, {
                text: '',
                revision: current.revision + 1,
              });

              return next;
            });
          }
        } else if (!request.cancelRequested) {
          setRequestError(
            request.info.chatId,
            'The message could not be sent. Please try again.',
          );
        }
      } catch (error: unknown) {
        if (
          mountedRef.current &&
          !request.cancelRequested
        ) {
          setRequestError(
            request.info.chatId,
            getErrorMessage(error),
          );
        }
      } finally {
        if (inFlightRef.current === request) {
          inFlightRef.current = null;

          if (mountedRef.current) {
            setPendingRequest((current) =>
              current === request.info ? null : current,
            );
          }
        }
      }
    },
    [
      chatId,
      mode,
      fastMode,
      isSending,
      onSendMessage,
      setRequestError,
    ],
  );

  const handleComposerSubmit = useCallback(() => {
    void submitPrompt(
      activeDraft.text,
      activeDraft.revision,
    );
  }, [
    activeDraft.text,
    activeDraft.revision,
    submitPrompt,
  ]);

  const handleSuggestion = useCallback(
    (prompt: string) => {
      void submitPrompt(prompt, null);
    },
    [submitPrompt],
  );

  const handleDismissError = useCallback(() => {
    setRequestError(chatId, null);
  }, [chatId, setRequestError]);

  const handleCancel = useCallback(() => {
    if (!onCancelSend) {
      return;
    }

    const localRequest = inFlightRef.current;

    if (!isSending && !localRequest) {
      return;
    }

    if (localRequest?.cancelRequested) {
      return;
    }

    textareaRef.current?.focus({
      preventScroll: true,
    });

    if (localRequest) {
      localRequest.cancelRequested = true;
    }

    try {
      onCancelSend();
    } catch (error: unknown) {
      if (localRequest) {
        localRequest.cancelRequested = false;
      }

      setRequestError(
        localRequest?.info.chatId ??
          currentRequest?.chatId ??
          chatId,
        getErrorMessage(error),
      );
    }
  }, [
    onCancelSend,
    isSending,
    currentRequest,
    chatId,
    setRequestError,
  ]);

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-[var(--ide-bg-primary)] text-[var(--ide-text-primary)]">
      <AgentHeader
        title={activeChat.title}
        allChatsCount={allChatsCount}
        onNewChat={onNewChat}
        onOpenChatsDrawer={onOpenChatsDrawer}
      />

      <MessageHistory
        key={`history-${chatId}`}
        messages={activeChat.messages}
        files={files}
        busy={busy}
        request={visibleRequest}
        error={activeError}
        onSuggestion={handleSuggestion}
        onDismissError={handleDismissError}
        onApplyFileEdit={onApplyFileEdit}
        onUndoFileEdit={onUndoFileEdit}
        onOpenFile={onOpenFile}
      />

      <Composer
        key={`composer-${chatId}`}
        draft={activeDraft.text}
        busy={busy}
        mode={mode}
        fastMode={fastMode}
        textareaRef={textareaRef}
        onDraftChange={handleDraftChange}
        onSubmit={handleComposerSubmit}
        onCancel={onCancelSend ? handleCancel : undefined}
        onModeChange={onModeChange}
        onFastModeToggle={onFastModeToggle}
      />
    </div>
  );
}
