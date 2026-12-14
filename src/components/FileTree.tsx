import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FormEvent, KeyboardEvent, MouseEvent } from 'react';
import { FileTypeGlyph } from './FileIcons';
import { ICONS, SvgIcon } from './Icons';
import type { WorkspaceFile } from '../types/workspace';

interface FileTreeProps {
  files: Record<string, WorkspaceFile>;
  activeFileName: string;
  onSelectFile: (fileName: string) => void;
  onCreateFile: (fileName: string) => { ok: boolean; error?: string };
  onDuplicateFile: (fileName: string) => void;
  onDeleteFile: (fileName: string) => void;
  onBack?: () => void;
  searchQuery?: string;
  onSearchQueryChange?: (q: string) => void;
  compact?: boolean;
  revealNonce?: number;
}

interface FileRowProps {
  fileName: string;
  isActive: boolean;
  isMenuOpen: boolean;
  compact: boolean;
  menuId: string;
  onSelectFile: (fileName: string) => void;
  onToggleMenu: (
    fileName: string,
    anchor: HTMLButtonElement,
  ) => void;
  registerRow: (
    fileName: string,
    element: HTMLDivElement | null,
  ) => void;
}

interface OpenMenu {
  fileName: string;
  anchor: HTMLButtonElement;
}

interface MenuPosition {
  menu: OpenMenu;
  top: number;
  left: number;
}

interface RevealRequest {
  nonce: number;
  fileName: string;
  normalizedQuery: string;
}

interface IndexedFile {
  file: WorkspaceFile;
  normalizedName: string;
}

interface FilteredFiles {
  rootFiles: WorkspaceFile[];
  packagerFiles: WorkspaceFile[];
  matchCount: number;
  packagerMatchCount: number;
  revealOutsideFilter: boolean;
}

const MENU_VIEWPORT_MARGIN = 8;
const MENU_ANCHOR_GAP = 4;

const FileRow = memo(function FileRow({
  fileName,
  isActive,
  isMenuOpen,
  compact,
  menuId,
  onSelectFile,
  onToggleMenu,
  registerRow,
}: FileRowProps) {
  const setRowRef = useCallback(
    (element: HTMLDivElement | null) => {
      registerRow(fileName, element);
    },
    [fileName, registerRow],
  );

  const handleSelect = useCallback(() => {
    onSelectFile(fileName);
  }, [fileName, onSelectFile]);

  const handleMenuClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      onToggleMenu(fileName, event.currentTarget);
    },
    [fileName, onToggleMenu],
  );

  const rowPadding = compact ? 'h-9 px-2.5' : 'h-11 px-3';

  return (
    <div
      ref={setRowRef}
      className={`group relative flex items-center justify-between rounded-lg transition-colors ${rowPadding} ${
        isActive
          ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)]'
          : 'hover:bg-[var(--ide-surface-hover)] text-[var(--ide-text-secondary)]'
      }`}
    >
      <button
        type="button"
        onClick={handleSelect}
        aria-current={isActive ? 'true' : undefined}
        title={fileName}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
      >
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center"
        >
          <FileTypeGlyph
            fileName={fileName}
            size={compact ? 16 : 18}
          />
        </span>

        <span className="truncate text-[13px] font-medium">
          {fileName}
        </span>
      </button>

      <div className="relative flex shrink-0 items-center">
        <button
          type="button"
          aria-label={`File options for ${fileName}`}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          aria-controls={isMenuOpen ? menuId : undefined}
          onClick={handleMenuClick}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--ide-text-muted)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)]"
        >
          <span aria-hidden="true">
            <SvgIcon d={ICONS.moreVert} size={15} />
          </span>
        </button>
      </div>
    </div>
  );
});

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

export function FileTree({
  files,
  activeFileName,
  onSelectFile,
  onCreateFile,
  onDuplicateFile,
  onDeleteFile,
  onBack,
  searchQuery: externalQuery,
  onSearchQueryChange,
  compact = false,
  revealNonce = 0,
}: FileTreeProps) {
  const [internalQuery, setInternalQuery] = useState(
    () => externalQuery ?? '',
  );

  const [showNewFileInput, setShowNewFileInput] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [createError, setCreateError] = useState('');
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null);
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(
    null,
  );
  const [packagerExpanded, setPackagerExpanded] = useState(true);
  const [revealRequest, setRevealRequest] =
    useState<RevealRequest | null>(null);

  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const newFileButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLButtonElement | null>(null);
  const lastHandledRevealNonce = useRef<number | null>(null);
  const lastScrolledReveal = useRef<RevealRequest | null>(null);

  const menuId = useId();
  const packagerSectionId = useId();
  const createErrorId = useId();
  const createFormId = useId();

  const isControlledQuery =
    externalQuery !== undefined &&
    onSearchQueryChange !== undefined;

  const query = isControlledQuery
    ? externalQuery ?? ''
    : internalQuery;

  const normalizedQuery = useMemo(
    () => query.trim().toLowerCase(),
    [query],
  );

  const hasQuery = normalizedQuery.length > 0;

  useLayoutEffect(() => {
    if (externalQuery !== undefined) {
      setInternalQuery(externalQuery);
    }
  }, [externalQuery]);

  const setQuery = useCallback(
    (value: string) => {
      if (!isControlledQuery) {
        setInternalQuery(value);
      }

      onSearchQueryChange?.(value);
    },
    [isControlledQuery, onSearchQueryChange],
  );

  const allFiles = useMemo<IndexedFile[]>(
    () =>
      Object.values(files)
        .map((file) => ({
          file,
          normalizedName: file.name.toLowerCase(),
        }))
        .sort((a, b) => a.file.name.localeCompare(b.file.name)),
    [files],
  );

  const normalizedContents = useMemo(
    () =>
      hasQuery
        ? allFiles.map(({ file }) => file.content.toLowerCase())
        : [],
    [allFiles, hasQuery],
  );

  const activeRevealFileName =
    revealRequest !== null &&
    revealRequest.fileName === activeFileName &&
    revealRequest.normalizedQuery === normalizedQuery
      ? revealRequest.fileName
      : null;

  const {
    rootFiles,
    packagerFiles,
    matchCount,
    packagerMatchCount,
    revealOutsideFilter,
  } = useMemo<FilteredFiles>(() => {
    const root: WorkspaceFile[] = [];
    const packager: WorkspaceFile[] = [];

    let totalMatches = 0;
    let totalPackagerMatches = 0;
    let outsideFilter = false;

    for (let index = 0; index < allFiles.length; index += 1) {
      const indexedFile = allFiles[index];

      if (!indexedFile) {
        continue;
      }

      const { file, normalizedName } = indexedFile;

      const matches =
        !hasQuery ||
        normalizedName.includes(normalizedQuery) ||
        (normalizedContents[index] ?? '').includes(normalizedQuery);

      const isRevealed =
        activeRevealFileName !== null &&
        file.name === activeRevealFileName;

      if (matches) {
        totalMatches += 1;

        if (file.category === 'packager') {
          totalPackagerMatches += 1;
        }
      }

      if (!matches && !isRevealed) {
        continue;
      }

      if (!matches && isRevealed) {
        outsideFilter = true;
      }

      if (file.category === 'packager') {
        packager.push(file);
      } else {
        root.push(file);
      }
    }

    return {
      rootFiles: root,
      packagerFiles: packager,
      matchCount: totalMatches,
      packagerMatchCount: totalPackagerMatches,
      revealOutsideFilter: outsideFilter,
    };
  }, [
    allFiles,
    normalizedContents,
    normalizedQuery,
    hasQuery,
    activeRevealFileName,
  ]);

  const hasPackagerMatches = packagerMatchCount > 0;

  const registerRow = useCallback(
    (fileName: string, element: HTMLDivElement | null) => {
      if (element === null) {
        rowRefs.current.delete(fileName);
        return;
      }

      rowRefs.current.set(fileName, element);
    },
    [],
  );

  useLayoutEffect(() => {
    if (hasQuery && hasPackagerMatches) {
      setPackagerExpanded(true);
    }
  }, [normalizedQuery, hasQuery, hasPackagerMatches]);

  useLayoutEffect(() => {
    if (revealNonce === 0) {
      lastHandledRevealNonce.current = null;
      return;
    }

    if (
      !activeFileName ||
      lastHandledRevealNonce.current === revealNonce
    ) {
      return;
    }

    const target = allFiles.find(
      ({ file }) => file.name === activeFileName,
    );

    if (!target) {
      return;
    }

    lastHandledRevealNonce.current = revealNonce;

    setRevealRequest({
      nonce: revealNonce,
      fileName: activeFileName,
      normalizedQuery,
    });

    if (target.file.category === 'packager') {
      setPackagerExpanded(true);
    }
  }, [
    revealNonce,
    activeFileName,
    normalizedQuery,
    allFiles,
  ]);

  useLayoutEffect(() => {
    setRevealRequest((previous) => {
      if (
        previous !== null &&
        (
          previous.fileName !== activeFileName ||
          previous.normalizedQuery !== normalizedQuery
        )
      ) {
        return null;
      }

      return previous;
    });
  }, [activeFileName, normalizedQuery]);

  useLayoutEffect(() => {
    if (
      revealRequest === null ||
      revealRequest.fileName !== activeFileName ||
      revealRequest.normalizedQuery !== normalizedQuery ||
      lastScrolledReveal.current === revealRequest
    ) {
      return;
    }

    const target = rowRefs.current.get(revealRequest.fileName);

    if (!target?.isConnected) {
      return;
    }

    lastScrolledReveal.current = revealRequest;

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    target.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, [
    revealRequest,
    activeFileName,
    normalizedQuery,
    packagerExpanded,
    rootFiles,
    packagerFiles,
  ]);

  const closeMenu = useCallback(
    (restoreFocus = false) => {
      if (restoreFocus && openMenu !== null) {
        restoreFocusRef.current = openMenu.anchor;
      } else {
        restoreFocusRef.current = null;
      }

      setOpenMenu(null);
      setMenuPosition(null);
    },
    [openMenu],
  );

  const handleToggleMenu = useCallback(
    (fileName: string, anchor: HTMLButtonElement) => {
      if (
        openMenu?.fileName === fileName &&
        openMenu.anchor === anchor
      ) {
        closeMenu(true);
        return;
      }

      restoreFocusRef.current = null;
      setMenuPosition(null);
      setOpenMenu({ fileName, anchor });
    },
    [openMenu, closeMenu],
  );

  useLayoutEffect(() => {
    if (openMenu === null) {
      return;
    }

    const row = rowRefs.current.get(openMenu.fileName);

    if (
      !row?.isConnected ||
      !openMenu.anchor.isConnected ||
      !row.contains(openMenu.anchor)
    ) {
      closeMenu(true);
    }
  }, [
    openMenu,
    rootFiles,
    packagerFiles,
    packagerExpanded,
    closeMenu,
  ]);

  useLayoutEffect(() => {
    if (openMenu === null) {
      return;
    }

    const menuElement = menuRef.current;

    if (!menuElement || !openMenu.anchor.isConnected) {
      closeMenu(true);
      return;
    }

    const anchorRect = openMenu.anchor.getBoundingClientRect();
    const menuRect = menuElement.getBoundingClientRect();

    const viewportWidth =
      document.documentElement.clientWidth || window.innerWidth;

    const viewportHeight =
      document.documentElement.clientHeight || window.innerHeight;

    const availableBelow =
      viewportHeight -
      MENU_VIEWPORT_MARGIN -
      anchorRect.bottom -
      MENU_ANCHOR_GAP;

    const availableAbove =
      anchorRect.top -
      MENU_VIEWPORT_MARGIN -
      MENU_ANCHOR_GAP;

    const openUpward =
      menuRect.height > availableBelow &&
      availableAbove > availableBelow;

    const preferredTop = openUpward
      ? anchorRect.top - menuRect.height - MENU_ANCHOR_GAP
      : anchorRect.bottom + MENU_ANCHOR_GAP;

    const preferredLeft = anchorRect.right - menuRect.width;

    const top = clamp(
      preferredTop,
      MENU_VIEWPORT_MARGIN,
      viewportHeight - menuRect.height - MENU_VIEWPORT_MARGIN,
    );

    const left = clamp(
      preferredLeft,
      MENU_VIEWPORT_MARGIN,
      viewportWidth - menuRect.width - MENU_VIEWPORT_MARGIN,
    );

    setMenuPosition((previous) => {
      if (
        previous?.menu === openMenu &&
        previous.top === top &&
        previous.left === left
      ) {
        return previous;
      }

      return {
        menu: openMenu,
        top,
        left,
      };
    });
  }, [openMenu, closeMenu]);

  useLayoutEffect(() => {
    if (
      openMenu === null ||
      menuPosition?.menu !== openMenu
    ) {
      return;
    }

    const firstItem =
      menuRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      );

    firstItem?.focus({ preventScroll: true });
  }, [openMenu, menuPosition]);

  useLayoutEffect(() => {
    if (openMenu !== null || restoreFocusRef.current === null) {
      return;
    }

    const anchor = restoreFocusRef.current;
    restoreFocusRef.current = null;

    const focusedElement = document.activeElement;

    const shouldRestore =
      focusedElement === null ||
      focusedElement === document.body ||
      focusedElement === document.documentElement ||
      !focusedElement.isConnected;

    if (!shouldRestore) {
      return;
    }

    if (anchor.isConnected && !anchor.disabled) {
      anchor.focus({ preventScroll: true });

      if (document.activeElement === anchor) {
        return;
      }
    }

    searchInputRef.current?.focus({ preventScroll: true });
  }, [openMenu]);

  useEffect(() => {
    if (openMenu === null) {
      return;
    }

    const isInsideMenu = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      Boolean(menuRef.current?.contains(target));

    const isInsideAnchor = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      openMenu.anchor.contains(target);

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        isInsideMenu(event.target) ||
        isInsideAnchor(event.target)
      ) {
        return;
      }

      closeMenu(false);
    };

    const handleFocusChange = (event: FocusEvent) => {
      if (
        isInsideMenu(event.target) ||
        isInsideAnchor(event.target)
      ) {
        return;
      }

      closeMenu(false);
    };

    const handleDocumentKeyDown = (
      event: globalThis.KeyboardEvent,
    ) => {
      if (event.key !== 'Escape') {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    };

    const handleViewportChange = () => {
      closeMenu(true);
    };

    const handleScroll = (event: Event) => {
      if (isInsideMenu(event.target)) {
        return;
      }

      closeMenu(true);
    };

    const visualViewport = window.visualViewport;

    document.addEventListener(
      'pointerdown',
      handleOutsidePointerDown,
      true,
    );

    document.addEventListener(
      'focusin',
      handleFocusChange,
      true,
    );

    document.addEventListener(
      'keydown',
      handleDocumentKeyDown,
      true,
    );

    window.addEventListener('resize', handleViewportChange);

    window.addEventListener('scroll', handleScroll, {
      capture: true,
      passive: true,
    });

    visualViewport?.addEventListener(
      'resize',
      handleViewportChange,
    );

    visualViewport?.addEventListener(
      'scroll',
      handleViewportChange,
    );

    return () => {
      document.removeEventListener(
        'pointerdown',
        handleOutsidePointerDown,
        true,
      );

      document.removeEventListener(
        'focusin',
        handleFocusChange,
        true,
      );

      document.removeEventListener(
        'keydown',
        handleDocumentKeyDown,
        true,
      );

      window.removeEventListener(
        'resize',
        handleViewportChange,
      );

      window.removeEventListener(
        'scroll',
        handleScroll,
        true,
      );

      visualViewport?.removeEventListener(
        'resize',
        handleViewportChange,
      );

      visualViewport?.removeEventListener(
        'scroll',
        handleViewportChange,
      );
    };
  }, [openMenu, closeMenu]);

  const handleMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }

      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ),
      );

      if (items.length === 0) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const currentIndex = items.findIndex(
        (item) => item === document.activeElement,
      );

      let nextIndex: number;

      switch (event.key) {
        case 'Home':
          nextIndex = 0;
          break;

        case 'End':
          nextIndex = items.length - 1;
          break;

        case 'ArrowUp':
          nextIndex =
            currentIndex <= 0
              ? items.length - 1
              : currentIndex - 1;
          break;

        default:
          nextIndex =
            currentIndex < 0
              ? 0
              : (currentIndex + 1) % items.length;
      }

      items[nextIndex]?.focus({ preventScroll: true });
    },
    [],
  );

  const handleDuplicateFile = useCallback(() => {
    if (openMenu === null) {
      return;
    }

    const target = openMenu.fileName;
    const row = rowRefs.current.get(target);

    const isValid =
      Boolean(row?.isConnected) &&
      openMenu.anchor.isConnected &&
      Boolean(row?.contains(openMenu.anchor));

    closeMenu(true);

    if (isValid) {
      onDuplicateFile(target);
    }
  }, [openMenu, closeMenu, onDuplicateFile]);

  const handleDeleteFile = useCallback(() => {
    if (openMenu === null) {
      return;
    }

    const target = openMenu.fileName;
    const row = rowRefs.current.get(target);

    const isValid =
      Boolean(row?.isConnected) &&
      openMenu.anchor.isConnected &&
      Boolean(row?.contains(openMenu.anchor));

    closeMenu(true);

    if (isValid) {
      onDeleteFile(target);
    }
  }, [openMenu, closeMenu, onDeleteFile]);

  const handleCancelCreate = useCallback(() => {
    setShowNewFileInput(false);
    setNewFileName('');
    setCreateError('');

    newFileButtonRef.current?.focus({
      preventScroll: true,
    });
  }, []);

  const handleToggleCreate = useCallback(() => {
    if (showNewFileInput) {
      handleCancelCreate();
      return;
    }

    setNewFileName('');
    setCreateError('');
    setShowNewFileInput(true);
  }, [showNewFileInput, handleCancelCreate]);

  const handleCreateSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!newFileName.trim()) {
        setCreateError('Enter a file name.');

        newFileInputRef.current?.focus({
          preventScroll: true,
        });

        return;
      }

      let result: ReturnType<FileTreeProps['onCreateFile']>;

      try {
        result = onCreateFile(newFileName);
      } catch {
        setCreateError('Could not create file.');

        newFileInputRef.current?.focus({
          preventScroll: true,
        });

        return;
      }

      if (!result.ok) {
        setCreateError(
          result.error || 'Could not create file.',
        );

        newFileInputRef.current?.focus({
          preventScroll: true,
        });

        return;
      }

      setNewFileName('');
      setCreateError('');
      setShowNewFileInput(false);

      if (
        document.activeElement === newFileInputRef.current ||
        event.currentTarget.contains(document.activeElement)
      ) {
        newFileButtonRef.current?.focus({
          preventScroll: true,
        });
      }
    },
    [newFileName, onCreateFile],
  );

  const handleCreateKeyDown = useCallback(
    (event: KeyboardEvent<HTMLFormElement>) => {
      if (event.key !== 'Escape') {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      handleCancelCreate();
    },
    [handleCancelCreate],
  );

  const handleClearFilter = useCallback(() => {
    setQuery('');

    searchInputRef.current?.focus({
      preventScroll: true,
    });
  }, [setQuery]);

  const handleTogglePackager = useCallback(() => {
    setPackagerExpanded((previous) => !previous);
  }, []);

  const renderFileRow = useCallback(
    (file: WorkspaceFile) => (
      <FileRow
        key={file.name}
        fileName={file.name}
        isActive={activeFileName === file.name}
        isMenuOpen={openMenu?.fileName === file.name}
        compact={compact}
        menuId={menuId}
        onSelectFile={onSelectFile}
        onToggleMenu={handleToggleMenu}
        registerRow={registerRow}
      />
    ),
    [
      activeFileName,
      openMenu?.fileName,
      compact,
      menuId,
      onSelectFile,
      handleToggleMenu,
      registerRow,
    ],
  );

  const isMenuPositioned =
    openMenu !== null &&
    menuPosition?.menu === openMenu;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 select-none flex-col bg-[var(--ide-bg-primary)] text-[var(--ide-text-primary)]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ide-border)] px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back from Files"
              className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)]"
            >
              <span aria-hidden="true">
                <SvgIcon d={ICONS.chevronLeft} size={18} />
              </span>
            </button>
          )}

          <span aria-hidden="true" className="shrink-0">
            <SvgIcon
              d={ICONS.folder}
              size={17}
              className="text-[var(--ide-text-muted)]"
            />
          </span>

          <span className="truncate text-sm font-semibold">
            Files
          </span>

          <span className="text-xs tabular-nums text-[var(--ide-text-muted)]">
            ({allFiles.length})
          </span>
        </div>

        <button
          ref={newFileButtonRef}
          type="button"
          onClick={handleToggleCreate}
          aria-label="Create new file"
          aria-expanded={showNewFileInput}
          aria-controls={
            showNewFileInput ? createFormId : undefined
          }
          className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 text-xs font-medium text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)]"
        >
          <span aria-hidden="true">
            <SvgIcon d={ICONS.plus} size={14} />
          </span>

          New file
        </button>
      </div>

      {showNewFileInput && (
        <form
          id={createFormId}
          onSubmit={handleCreateSubmit}
          onKeyDown={handleCreateKeyDown}
          noValidate
          className="shrink-0 space-y-2 border-b border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={newFileInputRef}
              type="text"
              value={newFileName}
              onChange={(event) => {
                setNewFileName(event.target.value);
                setCreateError('');
              }}
              placeholder="e.g. app.ts or utils.py"
              autoFocus
              required
              aria-label="New file name"
              aria-invalid={Boolean(createError)}
              aria-describedby={
                createError ? createErrorId : undefined
              }
              className="h-9 min-w-[100px] flex-1 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs text-[var(--ide-text-primary)] placeholder:text-[var(--ide-text-muted)]"
            />

            <button
              type="submit"
              className="h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-[var(--ide-accent)] px-3 text-xs font-semibold text-white hover:bg-[var(--ide-accent-hover)]"
            >
              Create
            </button>

            <button
              type="button"
              onClick={handleCancelCreate}
              className="h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg border border-[var(--ide-border)] px-2.5 text-xs text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)]"
            >
              Cancel
            </button>
          </div>

          {createError && (
            <p
              id={createErrorId}
              role="alert"
              className="break-words text-xs text-red-500"
            >
              {createError}
            </p>
          )}
        </form>
      )}

      <div className="shrink-0 px-3 py-2">
        <div className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-2.5 transition-colors focus-within:border-[var(--ide-accent)]">
          <span aria-hidden="true" className="shrink-0">
            <SvgIcon
              d={ICONS.search}
              size={14}
              className="text-[var(--ide-text-muted)]"
            />
          </span>

          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            placeholder="Filter files or code..."
            aria-label="Filter files"
            className="borderless-focus min-w-0 flex-1 bg-transparent text-xs text-[var(--ide-text-primary)] placeholder:text-[var(--ide-text-muted)]"
          />

          {query.length > 0 && (
            <button
              type="button"
              aria-label="Clear file filter"
              onClick={handleClearFilter}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)]"
            >
              <span aria-hidden="true">
                <SvgIcon d={ICONS.close} size={14} />
              </span>
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {revealOutsideFilter && (
          <p
            role="status"
            className="px-2.5 py-2 text-xs text-[var(--ide-text-muted)]"
          >
            Active file shown outside the current filter.
          </p>
        )}

        {rootFiles.map(renderFileRow)}

        {packagerFiles.length > 0 && (
          <div className="mt-2 border-t border-[var(--ide-border-subtle)] pt-2">
            <button
              type="button"
              onClick={handleTogglePackager}
              aria-expanded={packagerExpanded}
              aria-controls={packagerSectionId}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--ide-text-muted)] hover:bg-[var(--ide-surface-hover)] hover:text-[var(--ide-text-primary)]"
            >
              <span aria-hidden="true" className="shrink-0">
                <SvgIcon
                  d={
                    packagerExpanded
                      ? ICONS.chevronDown
                      : ICONS.chevronRight
                  }
                  size={14}
                />
              </span>

              <span className="min-w-0 truncate">
                Packager files
              </span>

              <span className="shrink-0 tabular-nums">
                ({packagerFiles.length})
              </span>
            </button>

            <div
              id={packagerSectionId}
              hidden={!packagerExpanded}
              className="mt-0.5 space-y-0.5"
            >
              {packagerExpanded &&
                packagerFiles.map(renderFileRow)}
            </div>
          </div>
        )}

        {matchCount === 0 && !revealOutsideFilter && (
          <div
            role="status"
            className="break-words px-4 py-10 text-center text-xs text-[var(--ide-text-muted)]"
          >
            {allFiles.length === 0 && !hasQuery
              ? 'No files in this workspace yet. Click New file to create one.'
              : `No workspace files match \u201c${query}\u201d.`}
          </div>
        )}
      </div>

      {openMenu !== null && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label={`File options for ${openMenu.fileName}`}
          aria-orientation="vertical"
          onKeyDown={handleMenuKeyDown}
          onClick={(event) => event.stopPropagation()}
          style={{
            top: isMenuPositioned
              ? menuPosition.top
              : MENU_VIEWPORT_MARGIN,
            left: isMenuPositioned
              ? menuPosition.left
              : MENU_VIEWPORT_MARGIN,
            visibility: isMenuPositioned
              ? 'visible'
              : 'hidden',
            maxWidth: `calc(100vw - ${MENU_VIEWPORT_MARGIN * 2}px)`,
            maxHeight: `calc(100vh - ${MENU_VIEWPORT_MARGIN * 2}px)`,
          }}
          className="menu-animate fixed z-50 box-border w-40 overflow-y-auto rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={handleDuplicateFile}
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)] focus-visible:bg-[var(--ide-surface-hover)] focus-visible:outline-none"
          >
            <span aria-hidden="true" className="shrink-0">
              <SvgIcon
                d={ICONS.duplicate}
                size={14}
                className="text-[var(--ide-text-muted)]"
              />
            </span>

            <span className="min-w-0 break-words">
              Duplicate
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={handleDeleteFile}
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-red-500 hover:bg-red-500/10 focus-visible:bg-red-500/10 focus-visible:outline-none"
          >
            <span aria-hidden="true" className="shrink-0">
              <SvgIcon d={ICONS.trash} size={14} />
            </span>

            <span className="min-w-0 break-words">
              Delete file
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
