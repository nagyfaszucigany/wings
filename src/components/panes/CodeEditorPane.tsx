import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  ChangeEvent,
  CompositionEvent,
  KeyboardEvent,
  ReactNode,
} from 'react';
import { computeCursorPosition } from '../../lib/workspaceLogic';
import type {
  UserSettingsState,
  WorkspaceFile,
} from '../../types/workspace';
import { FileTypeGlyph } from '../FileIcons';
import { ICONS, SvgIcon } from '../Icons';

interface CodeEditorPaneProps {
  file: WorkspaceFile;
  settings: UserSettingsState;
  onChangeContent: (fileName: string, newContent: string) => void;
  onDuplicateFile: (fileName: string) => void;
  onDeleteFile: (fileName: string) => void;
  onRevealInTree: () => void;
  onToggleWrap: () => void;
  onCloseTab: () => void;
  onBack?: () => void;
}

interface EditorSessionProps extends CodeEditorPaneProps {
  showFind: boolean;
  findQuery: string;
  onShowFindChange: (value: boolean) => void;
  onFindQueryChange: (value: string) => void;
}

type SelectionDirection = 'forward' | 'backward' | 'none';

type EditKind =
  | 'insert'
  | 'deleteBackward'
  | 'deleteForward'
  | null;

interface EditorSelection {
  start: number;
  end: number;
  direction: SelectionDirection;
}

interface EditorView extends EditorSelection {
  scrollTop: number;
  scrollLeft: number;
}

interface CursorState extends EditorSelection {
  line: number;
  col: number;
}

interface TextPatch {
  start: number;
  removed: string;
  inserted: string;
}

interface SnapshotMetadata {
  lineCount: number;
  view: EditorView;
}

interface Snapshot extends SnapshotMetadata {
  id: number;
}

interface HistoryEntry {
  patch: TextPatch;
  before: SnapshotMetadata;
  after: Snapshot;
  kind: EditKind;
}

interface EditorHistory {
  raw: string;
  text: string;
  lineCount: number;
  base: Snapshot;
  entries: HistoryEntry[];
  index: number;
}

interface SelectionHint {
  start: number;
  end: number;
}

interface NativeInputState {
  inputType: string;
  view: EditorView;
}

interface CompositionState {
  base: EditorHistory;
  before: EditorView;
  ending: boolean;
}

interface PendingView {
  raw: string;
  view: EditorView;
  focus: boolean;
  revealCaret: boolean;
}

interface Match {
  start: number;
  end: number;
}

interface SearchResult {
  text: string;
  query: string;
  matches: MatchCollection;
  error: string | null;
}

interface MatchRectangle {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface MatchGeometry {
  text: string;
  start: number;
  end: number;
  width: number;
  fontSize: number;
  indentSize: number;
  wordWrap: boolean;
  rectangles: MatchRectangle[];
}

interface Viewport {
  width: number;
  height: number;
}

interface Notice {
  text: string;
  isError: boolean;
}

interface ScrollConfiguration {
  lineHeight: number;
  lineCount: number;
  virtualized: boolean;
}

interface IndentationEdit {
  start: number;
  removedLength: number;
  insertedLength: number;
}

const MAX_HISTORY_ENTRIES = 49;
const HISTORY_COALESCE_INTERVAL = 600;
const GUTTER_VIRTUALIZATION_THRESHOLD = 400;
const GUTTER_OVERSCAN = 15;
const EDITOR_PADDING = 12;
const DEFAULT_FONT_SIZE = 14;
const DEFAULT_INDENT_SIZE = 2;
const SEARCH_CHUNK_SIZE = 65_536;
const MATCH_STORAGE_SIZE = 8_192;
const SEARCH_TIME_BUDGET = 8;
const NOTICE_DURATION = 2_000;

const INITIAL_VIEW: EditorView = {
  start: 0,
  end: 0,
  direction: 'none',
  scrollTop: 0,
  scrollLeft: 0,
};

const MIRROR_PROPERTIES = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-stretch',
  'font-variant',
  'font-variant-ligatures',
  'font-feature-settings',
  'font-variation-settings',
  'font-kerning',
  'font-optical-sizing',
  'letter-spacing',
  'word-spacing',
  'line-height',
  'text-transform',
  'text-indent',
  'text-align',
  'text-align-last',
  'direction',
  'writing-mode',
  'unicode-bidi',
  'tab-size',
  'white-space',
  'overflow-wrap',
  'word-break',
  'line-break',
  'hyphens',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
] as const;

class MatchCollection {
  private readonly chunks: Uint32Array[] = [];

  private matchCount = 0;

  get length(): number {
    return this.matchCount;
  }

  append(start: number, end: number): void {
    const matchesPerChunk = MATCH_STORAGE_SIZE / 2;
    const chunkIndex = Math.floor(
      this.matchCount / matchesPerChunk,
    );
    const offset =
      (this.matchCount % matchesPerChunk) * 2;

    let chunk = this.chunks[chunkIndex];

    if (!chunk) {
      chunk = new Uint32Array(MATCH_STORAGE_SIZE);
      this.chunks.push(chunk);
    }

    chunk[offset] = start;
    chunk[offset + 1] = end;
    this.matchCount += 1;
  }

  get(index: number): Match | undefined {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= this.matchCount
    ) {
      return undefined;
    }

    const matchesPerChunk = MATCH_STORAGE_SIZE / 2;
    const chunkIndex = Math.floor(index / matchesPerChunk);
    const offset = (index % matchesPerChunk) * 2;
    const chunk = this.chunks[chunkIndex];

    if (!chunk) {
      return undefined;
    }

    return {
      start: chunk[offset]!,
      end: chunk[offset + 1]!,
    };
  }

  lowerBound(position: number): number {
    let low = 0;
    let high = this.matchCount;

    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      const match = this.get(middle);

      if (match && match.start < position) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return low;
  }

  indexOfSelection(start: number, end: number): number {
    if (start === end) {
      return -1;
    }

    const index = this.lowerBound(start);
    const match = this.get(index);

    return match?.start === start && match.end === end
      ? index
      : -1;
  }
}

function clamp(
  value: number,
  minimum: number,
  maximum: number,
): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function sanitizeFontSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_FONT_SIZE;
  }

  return clamp(value, 1, 256);
}

function sanitizeIndentSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_INDENT_SIZE;
  }

  return clamp(Math.floor(value), 1, 64);
}

function normalizeLineEndings(text: string): string {
  return text.includes('\r')
    ? text.replace(/\r\n?/g, '\n')
    : text;
}

function countNewlines(text: string): number {
  let count = 0;
  let position = text.indexOf('\n');

  while (position !== -1) {
    count += 1;
    position = text.indexOf('\n', position + 1);
  }

  return count;
}

function countLines(text: string): number {
  return countNewlines(text) + 1;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getMonotonicTime(): number {
  return performance.now();
}

function getLineStart(text: string, offset: number): number {
  if (offset <= 0) {
    return 0;
  }

  return text.lastIndexOf('\n', offset - 1) + 1;
}

function readEditorView(
  element: HTMLTextAreaElement | null,
  fallback: EditorView = INITIAL_VIEW,
): EditorView {
  if (!element) {
    return { ...fallback };
  }

  return {
    start: element.selectionStart,
    end: element.selectionEnd,
    direction: element.selectionDirection ?? 'none',
    scrollTop: element.scrollTop,
    scrollLeft: element.scrollLeft,
  };
}

function clampEditorView(
  view: EditorView,
  length: number,
): EditorView {
  const start = clamp(view.start, 0, length);
  const end = clamp(view.end, start, length);

  return {
    start,
    end,
    direction:
      start === end ? 'none' : view.direction,
    scrollTop: Number.isFinite(view.scrollTop)
      ? Math.max(0, view.scrollTop)
      : 0,
    scrollLeft: Number.isFinite(view.scrollLeft)
      ? view.scrollLeft
      : 0,
  };
}

function sameSelection(
  first: EditorSelection,
  second: EditorSelection,
): boolean {
  return (
    first.start === second.start &&
    first.end === second.end &&
    first.direction === second.direction
  );
}

function createInitialHistory(raw: string): EditorHistory {
  const text = normalizeLineEndings(raw);
  const lineCount = countLines(text);

  return {
    raw,
    text,
    lineCount,
    base: {
      id: 0,
      lineCount,
      view: { ...INITIAL_VIEW },
    },
    entries: [],
    index: 0,
  };
}

function createTextPatch(
  before: string,
  after: string,
  hint?: SelectionHint,
): TextPatch {
  if (before === after) {
    return {
      start: 0,
      removed: '',
      inserted: '',
    };
  }

  if (hint) {
    const start = clamp(hint.start, 0, before.length);
    const end = clamp(hint.end, start, before.length);
    const insertedLength =
      after.length - before.length + end - start;

    if (
      insertedLength >= 0 &&
      start + insertedLength <= after.length &&
      before.slice(0, start) === after.slice(0, start) &&
      before.slice(end) ===
        after.slice(start + insertedLength)
    ) {
      return {
        start,
        removed: before.slice(start, end),
        inserted: after.slice(
          start,
          start + insertedLength,
        ),
      };
    }
  }

  const sharedLength = Math.min(before.length, after.length);
  let start = 0;

  while (
    start < sharedLength &&
    before.charCodeAt(start) === after.charCodeAt(start)
  ) {
    start += 1;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;

  while (
    beforeEnd > start &&
    afterEnd > start &&
    before.charCodeAt(beforeEnd - 1) ===
      after.charCodeAt(afterEnd - 1)
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  return {
    start,
    removed: before.slice(start, beforeEnd),
    inserted: after.slice(start, afterEnd),
  };
}

function deriveInputPatch(
  before: string,
  after: string,
  view: EditorView,
  inputType: string,
): TextPatch {
  let start = clamp(view.start, 0, before.length);
  let end = clamp(view.end, start, before.length);

  const removedLength = before.length - after.length;

  if (start === end && removedLength > 0) {
    if (inputType.endsWith('Backward')) {
      start = Math.max(0, start - removedLength);
    } else if (inputType.endsWith('Forward')) {
      end = Math.min(
        before.length,
        end + removedLength,
      );
    }
  }

  return createTextPatch(before, after, {
    start,
    end,
  });
}

function applyPatch(
  text: string,
  patch: TextPatch,
): string {
  return (
    text.slice(0, patch.start) +
    patch.inserted +
    text.slice(patch.start + patch.removed.length)
  );
}

function reversePatch(
  text: string,
  patch: TextPatch,
): string {
  return (
    text.slice(0, patch.start) +
    patch.removed +
    text.slice(patch.start + patch.inserted.length)
  );
}

function getRawOffsets(
  raw: string,
  normalizedStart: number,
  normalizedEnd: number,
): {
  start: number;
  end: number;
} {
  let start = normalizedStart;
  let end = normalizedEnd;

  let position = raw.indexOf('\r\n');

  while (position !== -1 && position < end) {
    if (position < start) {
      start += 1;
    }

    end += 1;
    position = raw.indexOf('\r\n', position + 2);
  }

  return { start, end };
}

function getPreferredLineEnding(
  raw: string,
  position: number,
): string {
  for (let index = position - 1; index >= 0; index -= 1) {
    const character = raw.charCodeAt(index);

    if (character === 10) {
      return index > 0 && raw.charCodeAt(index - 1) === 13
        ? '\r\n'
        : '\n';
    }

    if (character === 13) {
      return raw.charCodeAt(index + 1) === 10
        ? '\r\n'
        : '\r';
    }
  }

  for (let index = position; index < raw.length; index += 1) {
    const character = raw.charCodeAt(index);

    if (character === 13) {
      return raw.charCodeAt(index + 1) === 10
        ? '\r\n'
        : '\r';
    }

    if (character === 10) {
      return '\n';
    }
  }

  return '\n';
}

function encodeInsertedText(
  inserted: string,
  removedRaw: string,
  fallbackEnding: string,
): string {
  if (!inserted.includes('\n')) {
    return inserted;
  }

  const existingEndings = /\r\n|\r|\n/g;
  const parts: string[] = [];
  let previousCharacter = '';
  let offset = 0;

  const append = (value: string): void => {
    if (!value) {
      return;
    }

    if (
      previousCharacter === '\r' &&
      value.startsWith('\n')
    ) {
      parts.push('\n');
    }

    parts.push(value);
    previousCharacter = value.charAt(value.length - 1);
  };

  let newline = inserted.indexOf('\n');

  while (newline !== -1) {
    append(inserted.slice(offset, newline));

    const originalEnding =
      existingEndings.exec(removedRaw)?.[0];

    append(originalEnding ?? fallbackEnding);

    offset = newline + 1;
    newline = inserted.indexOf('\n', offset);
  }

  append(inserted.slice(offset));

  return parts.join('');
}

function createRawPatch(
  raw: string,
  normalizedPatch: TextPatch,
): TextPatch {
  if (!raw.includes('\r')) {
    return normalizedPatch;
  }

  const offsets = getRawOffsets(
    raw,
    normalizedPatch.start,
    normalizedPatch.start +
      normalizedPatch.removed.length,
  );

  const removed = raw.slice(offsets.start, offsets.end);

  let inserted = normalizedPatch.inserted;

  if (inserted.includes('\n')) {
    inserted = encodeInsertedText(
      inserted,
      removed,
      getPreferredLineEnding(raw, offsets.start),
    );
  }

  const previousCharacter =
    offsets.start > 0
      ? raw.charAt(offsets.start - 1)
      : '';

  const followingCharacter = raw.charAt(offsets.end);

  if (inserted.length === 0) {
    if (
      previousCharacter === '\r' &&
      followingCharacter === '\n'
    ) {
      inserted = '\n';
    }
  } else {
    if (
      previousCharacter === '\r' &&
      inserted.startsWith('\n')
    ) {
      inserted = '\n' + inserted;
    }

    if (
      inserted.endsWith('\r') &&
      followingCharacter === '\n'
    ) {
      inserted += '\n';
    }
  }

  return {
    start: offsets.start,
    removed,
    inserted,
  };
}

function mapOffsetThroughPatch(
  offset: number,
  patch: TextPatch,
): number {
  const removedEnd = patch.start + patch.removed.length;

  if (offset < patch.start) {
    return offset;
  }

  if (offset >= removedEnd) {
    return (
      offset +
      patch.inserted.length -
      patch.removed.length
    );
  }

  return (
    patch.start +
    Math.min(
      offset - patch.start,
      patch.inserted.length,
    )
  );
}

function mapViewThroughPatch(
  view: EditorView,
  patch: TextPatch,
  nextLength: number,
): EditorView {
  return clampEditorView(
    {
      ...view,
      start: mapOffsetThroughPatch(view.start, patch),
      end: mapOffsetThroughPatch(view.end, patch),
    },
    nextLength,
  );
}

function getEditKind(
  patch: TextPatch,
  inputType: string,
  before: EditorView,
  after: EditorView,
): EditKind {
  if (
    before.start !== before.end ||
    after.start !== after.end ||
    patch.inserted.includes('\n') ||
    patch.removed.includes('\n')
  ) {
    return null;
  }

  if (
    inputType === 'insertText' &&
    patch.removed.length === 0 &&
    patch.inserted.length > 0 &&
    Array.from(patch.inserted).length === 1 &&
    patch.start === before.start &&
    after.start ===
      before.start + patch.inserted.length
  ) {
    return 'insert';
  }

  if (
    inputType === 'deleteContentBackward' &&
    patch.inserted.length === 0 &&
    patch.removed.length > 0 &&
    patch.start + patch.removed.length === before.start &&
    after.start === patch.start
  ) {
    return 'deleteBackward';
  }

  if (
    inputType === 'deleteContentForward' &&
    patch.inserted.length === 0 &&
    patch.removed.length > 0 &&
    patch.start === before.start &&
    after.start === before.start
  ) {
    return 'deleteForward';
  }

  return null;
}

function mergeHistoryPatches(
  previous: TextPatch,
  next: TextPatch,
  kind: EditKind,
  currentRaw: string,
  nextRaw: string,
): TextPatch {
  if (
    kind === 'insert' &&
    previous.removed.length === 0 &&
    next.removed.length === 0 &&
    next.start ===
      previous.start + previous.inserted.length
  ) {
    return {
      start: previous.start,
      removed: '',
      inserted: previous.inserted + next.inserted,
    };
  }

  if (
    kind === 'deleteBackward' &&
    previous.inserted.length === 0 &&
    next.inserted.length === 0 &&
    next.start + next.removed.length === previous.start
  ) {
    return {
      start: next.start,
      removed: next.removed + previous.removed,
      inserted: '',
    };
  }

  if (
    kind === 'deleteForward' &&
    previous.inserted.length === 0 &&
    next.inserted.length === 0 &&
    next.start === previous.start
  ) {
    return {
      start: previous.start,
      removed: previous.removed + next.removed,
      inserted: '',
    };
  }

  return createTextPatch(
    reversePatch(currentRaw, previous),
    nextRaw,
  );
}

function getUnindentLength(
  line: string,
  indentSize: number,
): number {
  let offset = 0;
  let columns = 0;

  while (offset < line.length && columns < indentSize) {
    const character = line.charAt(offset);

    if (character === ' ') {
      columns += 1;
    } else if (character === '\t') {
      columns += indentSize - (columns % indentSize);
    } else {
      break;
    }

    offset += 1;
  }

  return offset;
}

function mapIndentationOffset(
  offset: number,
  edits: IndentationEdit[],
): number {
  let delta = 0;

  for (const edit of edits) {
    if (offset < edit.start) {
      break;
    }

    const removedEnd = edit.start + edit.removedLength;

    if (offset < removedEnd) {
      return (
        edit.start +
        delta +
        Math.min(
          offset - edit.start,
          edit.insertedLength,
        )
      );
    }

    delta += edit.insertedLength - edit.removedLength;
  }

  return offset + delta;
}

function adjustUnicodeBoundary(
  text: string,
  offset: number,
): number {
  if (offset <= 0 || offset >= text.length) {
    return clamp(offset, 0, text.length);
  }

  const previous = text.charCodeAt(offset - 1);
  const current = text.charCodeAt(offset);

  if (
    previous >= 0xd800 &&
    previous <= 0xdbff &&
    current >= 0xdc00 &&
    current <= 0xdfff
  ) {
    return offset + 1;
  }

  return offset;
}

function isComposingKeyboardEvent(
  event: KeyboardEvent<HTMLElement>,
): boolean {
  return (
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229 ||
    event.key === 'Process'
  );
}

function isCompositionInputType(inputType: string): boolean {
  return (
    inputType === 'insertCompositionText' ||
    inputType === 'deleteCompositionText' ||
    inputType === 'insertFromComposition' ||
    inputType === 'deleteByComposition'
  );
}

function measureTextRange(
  element: HTMLTextAreaElement,
  text: string,
  start: number,
  end: number,
): MatchRectangle[] {
  if (element.clientWidth <= 0) {
    return [];
  }

  const ownerDocument = element.ownerDocument;
  const ownerWindow = ownerDocument.defaultView;

  if (!ownerWindow || !ownerDocument.body) {
    return [];
  }

  const computed = ownerWindow.getComputedStyle(element);
  const mirror = ownerDocument.createElement('div');

  mirror.setAttribute('aria-hidden', 'true');

  Object.assign(mirror.style, {
    position: 'fixed',
    display: 'block',
    left: '0',
    top: '0',
    width: `${element.clientWidth}px`,
    minWidth: '0',
    maxWidth: 'none',
    height: 'auto',
    minHeight: '0',
    maxHeight: 'none',
    boxSizing: 'border-box',
    margin: '0',
    border: '0',
    visibility: 'hidden',
    pointerEvents: 'none',
    overflow: 'visible',
    zIndex: '-1',
  });

  for (const property of MIRROR_PROPERTIES) {
    mirror.style.setProperty(
      property,
      computed.getPropertyValue(property),
    );
  }

  if (element.wrap === 'off') {
    mirror.style.whiteSpace = 'pre';
    mirror.style.overflowWrap = 'normal';
  } else {
    mirror.style.whiteSpace = 'pre-wrap';

    if (computed.overflowWrap === 'normal') {
      mirror.style.overflowWrap = 'break-word';
    }
  }

  const textNode = ownerDocument.createTextNode(
    text + '\u200b',
  );

  mirror.appendChild(textNode);
  ownerDocument.body.appendChild(mirror);

  try {
    const range = ownerDocument.createRange();
    const safeStart = clamp(start, 0, text.length);
    const safeEnd = clamp(end, safeStart, text.length);

    range.setStart(textNode, safeStart);
    range.setEnd(textNode, safeEnd);

    const origin = mirror.getBoundingClientRect();
    const rectangles = Array.from(range.getClientRects());

    if (rectangles.length === 0) {
      const fallback = range.getBoundingClientRect();

      if (fallback.height > 0) {
        rectangles.push(fallback);
      }
    }

    return rectangles
      .filter((rectangle) => rectangle.height > 0)
      .map((rectangle) => ({
        left: rectangle.left - origin.left,
        top: rectangle.top - origin.top,
        width: Math.max(rectangle.width, 2),
        height: rectangle.height,
      }));
  } finally {
    mirror.remove();
  }
}

function scrollRectangleIntoView(
  element: HTMLTextAreaElement,
  rectangle: MatchRectangle,
  centerVertically: boolean,
): void {
  const viewportHeight = element.clientHeight;
  const viewportWidth = element.clientWidth;

  if (viewportHeight <= 0 || viewportWidth <= 0) {
    return;
  }

  const verticalMargin = Math.min(
    EDITOR_PADDING,
    viewportHeight / 4,
  );

  const horizontalMargin = Math.min(
    EDITOR_PADDING,
    viewportWidth / 4,
  );

  let nextTop = element.scrollTop;
  let nextLeft = element.scrollLeft;

  const top = rectangle.top;
  const bottom = rectangle.top + rectangle.height;
  const left = rectangle.left;
  const right = rectangle.left + rectangle.width;

  if (centerVertically) {
    nextTop = top - viewportHeight / 3;
  } else if (
    top <
    element.scrollTop + verticalMargin
  ) {
    nextTop = top - verticalMargin;
  } else if (
    bottom >
    element.scrollTop +
      viewportHeight -
      verticalMargin
  ) {
    nextTop =
      bottom - viewportHeight + verticalMargin;
  }

  if (
    rectangle.width >
    viewportWidth - horizontalMargin * 2
  ) {
    nextLeft = left - horizontalMargin;
  } else if (
    left <
    element.scrollLeft + horizontalMargin
  ) {
    nextLeft = left - horizontalMargin;
  } else if (
    right >
    element.scrollLeft +
      viewportWidth -
      horizontalMargin
  ) {
    nextLeft =
      right - viewportWidth + horizontalMargin;
  }

  element.scrollTop = Math.max(0, nextTop);
  element.scrollLeft = nextLeft;
}

function useFileSearch(
  text: string,
  query: string,
  enabled: boolean,
): SearchResult | null {
  const [result, setResult] =
    useState<SearchResult | null>(null);

  useEffect(() => {
    if (!enabled || !query) {
      setResult(null);
      return;
    }

    let cancelled = false;
    let timer: number | null = null;
    let position = 0;

    const matches = new MatchCollection();
    const chunkSize = Math.max(
      SEARCH_CHUNK_SIZE,
      query.length,
    );

    let expression: RegExp;

    try {
      expression = new RegExp(
        escapeRegExp(query),
        'giu',
      );
    } catch {
      setResult({
        text,
        query,
        matches,
        error: 'Unable to search for this query',
      });

      return;
    }

    const finish = (error: string | null): void => {
      if (!cancelled) {
        setResult({
          text,
          query,
          matches,
          error,
        });
      }
    };

    const scan = (): void => {
      timer = null;

      if (cancelled) {
        return;
      }

      const deadline =
        getMonotonicTime() + SEARCH_TIME_BUDGET;

      try {
        do {
          if (position >= text.length) {
            finish(null);
            return;
          }

          const boundary = adjustUnicodeBoundary(
            text,
            Math.min(
              text.length,
              position + chunkSize,
            ),
          );

          const windowEnd = adjustUnicodeBoundary(
            text,
            Math.min(
              text.length,
              boundary + query.length + 2,
            ),
          );

          const searchWindow = text.slice(
            position,
            windowEnd,
          );

          expression.lastIndex = 0;

          let nextPosition = boundary;
          let match: RegExpExecArray | null;

          while (
            (match = expression.exec(searchWindow)) !== null
          ) {
            const start = position + match.index;
            const end = start + match[0].length;

            if (start >= boundary) {
              break;
            }

            matches.append(start, end);
            nextPosition = Math.max(nextPosition, end);
          }

          position = adjustUnicodeBoundary(
            text,
            nextPosition,
          );
        } while (
          position < text.length &&
          getMonotonicTime() < deadline
        );

        if (position >= text.length) {
          finish(null);
        } else if (!cancelled) {
          timer = window.setTimeout(scan, 0);
        }
      } catch {
        finish('Unable to complete the search');
      }
    };

    timer = window.setTimeout(scan, 0);

    return () => {
      cancelled = true;

      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [text, query, enabled]);

  if (
    !enabled ||
    !query ||
    result?.text !== text ||
    result.query !== query
  ) {
    return null;
  }

  return result;
}

export function CodeEditorPane(
  props: CodeEditorPaneProps,
) {
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');

  return (
    <CodeEditorSession
      key={props.file.name}
      {...props}
      showFind={showFind}
      findQuery={findQuery}
      onShowFindChange={setShowFind}
      onFindQueryChange={setFindQuery}
    />
  );
}

function CodeEditorSession({
  file,
  settings,
  onChangeContent,
  onDuplicateFile,
  onDeleteFile,
  onRevealInTree,
  onToggleWrap,
  onCloseTab,
  onBack,
  showFind,
  findQuery,
  onShowFindChange,
  onFindQueryChange,
}: EditorSessionProps) {
  const [history, setHistory] = useState<EditorHistory>(
    () => createInitialHistory(file.content),
  );

  const [cursor, setCursor] = useState<CursorState>({
    start: 0,
    end: 0,
    direction: 'none',
    line: 1,
    col: 1,
  });

  const [viewport, setViewport] = useState<Viewport>({
    width: 0,
    height: 0,
  });

  const [firstVisibleLine, setFirstVisibleLine] =
    useState(0);

  const [showMenu, setShowMenu] = useState(false);

  const [
    showHistoryPopover,
    setShowHistoryPopover,
  ] = useState(false);

  const [copiedNotice, setCopiedNotice] =
    useState<Notice | null>(null);

  const [isComposing, setIsComposing] =
    useState(false);

  const [highlight, setHighlight] =
    useState<MatchGeometry | null>(null);

  const textareaRef =
    useRef<HTMLTextAreaElement>(null);

  const editorBodyRef =
    useRef<HTMLDivElement>(null);

  const findInputRef =
    useRef<HTMLInputElement>(null);

  const menuContainerRef =
    useRef<HTMLDivElement>(null);

  const historyContainerRef =
    useRef<HTMLDivElement>(null);

  const menuTriggerRef =
    useRef<HTMLButtonElement>(null);

  const historyTriggerRef =
    useRef<HTMLButtonElement>(null);

  const menuPanelRef =
    useRef<HTMLDivElement>(null);

  const historyPanelRef =
    useRef<HTMLDivElement>(null);

  const historyRef = useRef(history);

  const observedContentRef = useRef(file.content);

  const nextSnapshotIdRef = useRef(1);

  const lastEditAtRef = useRef<number | null>(null);

  const lastViewRef = useRef<EditorView>({
    ...INITIAL_VIEW,
  });

  const cursorCacheRef = useRef<{
    text: string;
    offset: number;
    line: number;
    col: number;
  } | null>(null);

  const cursorStateRef = useRef(cursor);

  const firstVisibleLineRef = useRef(0);

  const pendingViewRef =
    useRef<PendingView | null>(null);

  const nativeInputRef =
    useRef<NativeInputState | null>(null);

  const compositionRef =
    useRef<CompositionState | null>(null);

  const compositionTimerRef =
    useRef<number | null>(null);

  const nativeBeforeInputHandlerRef = useRef<
    ((event: InputEvent) => void) | null
  >(null);

  const mountedRef = useRef(false);

  const noticeTimerRef = useRef<number | null>(null);

  const noticeOperationRef = useRef(0);

  const geometryCacheRef =
    useRef<MatchGeometry | null>(null);

  const fontSize = sanitizeFontSize(settings.fontSize);

  const indentSize = sanitizeIndentSize(
    settings.indentSize,
  );

  const lineHeight = fontSize * 1.6;

  const wordWrap = Boolean(settings.wordWrap);

  const virtualized =
    !wordWrap &&
    history.lineCount >
      GUTTER_VIRTUALIZATION_THRESHOLD;

  const scrollConfigurationRef =
    useRef<ScrollConfiguration>({
      lineHeight,
      lineCount: history.lineCount,
      virtualized,
    });

  const findBarId = useId();
  const menuId = useId();
  const historyPopoverId = useId();

  const text = history.text;

  const searchResult = useFileSearch(
    text,
    findQuery,
    showFind && !isComposing,
  );

  const matches = searchResult?.error
    ? null
    : searchResult?.matches ?? null;

  const findCount = matches?.length ?? 0;

  const activeMatchIndex =
    matches?.indexOfSelection(
      cursor.start,
      cursor.end,
    ) ?? -1;

  const activeMatch =
    activeMatchIndex >= 0
      ? matches?.get(activeMatchIndex) ?? null
      : null;

  const activeMatchStart = activeMatch?.start ?? -1;
  const activeMatchEnd = activeMatch?.end ?? -1;

  const searching =
    showFind &&
    findQuery.length > 0 &&
    searchResult === null &&
    !isComposing;

  const canUndo =
    !isComposing && history.index > 0;

  const canRedo =
    !isComposing &&
    history.index < history.entries.length;

  const publishHistory = useCallback(
    (nextHistory: EditorHistory) => {
      historyRef.current = nextHistory;
      setHistory(nextHistory);
    },
    [],
  );

  const synchronizeCursor = useCallback(() => {
    const element = textareaRef.current;

    if (!element) {
      return;
    }

    const view = readEditorView(element);
    lastViewRef.current = view;

    const caretOffset =
      view.direction === 'backward'
        ? view.start
        : view.end;

    const cached = cursorCacheRef.current;

    let position: {
      line: number;
      col: number;
    };

    if (
      cached?.text === element.value &&
      cached.offset === caretOffset
    ) {
      position = cached;
    } else {
      position = computeCursorPosition(
        element.value,
        caretOffset,
      );

      cursorCacheRef.current = {
        text: element.value,
        offset: caretOffset,
        line: position.line,
        col: position.col,
      };
    }

    const previous = cursorStateRef.current;

    if (
      sameSelection(previous, view) &&
      previous.line === position.line &&
      previous.col === position.col
    ) {
      return;
    }

    const next: CursorState = {
      start: view.start,
      end: view.end,
      direction: view.direction,
      line: position.line,
      col: position.col,
    };

    cursorStateRef.current = next;
    setCursor(next);
  }, []);

  const synchronizeScroll = useCallback(() => {
    const element = textareaRef.current;
    const body = editorBodyRef.current;

    if (!element || !body) {
      return;
    }

    const top = element.scrollTop;
    const left = element.scrollLeft;

    body.style.setProperty(
      '--editor-scroll-top',
      `${top}px`,
    );

    body.style.setProperty(
      '--editor-scroll-left',
      `${left}px`,
    );

    const previousView = lastViewRef.current;

    if (
      previousView.scrollTop !== top ||
      previousView.scrollLeft !== left
    ) {
      lastViewRef.current = {
        ...previousView,
        scrollTop: top,
        scrollLeft: left,
      };
    }

    const configuration =
      scrollConfigurationRef.current;

    const nextFirstVisible = configuration.virtualized
      ? clamp(
          Math.floor(top / configuration.lineHeight),
          0,
          Math.max(0, configuration.lineCount - 1),
        )
      : 0;

    if (
      firstVisibleLineRef.current !== nextFirstVisible
    ) {
      firstVisibleLineRef.current = nextFirstVisible;
      setFirstVisibleLine(nextFirstVisible);
    }
  }, []);

  const measureViewport = useCallback(() => {
    const element = textareaRef.current;

    if (!element) {
      return;
    }

    const width = element.clientWidth;
    const height = element.clientHeight;

    setViewport((previous) =>
      previous.width === width &&
      previous.height === height
        ? previous
        : { width, height },
    );

    synchronizeScroll();
  }, [synchronizeScroll]);

  const applyEditorView = useCallback(
    (
      view: EditorView,
      focus: boolean,
      revealCaret: boolean,
    ) => {
      const element = textareaRef.current;

      if (!element) {
        return;
      }

      const safeView = clampEditorView(
        view,
        element.value.length,
      );

      if (focus) {
        element.focus({ preventScroll: true });
      }

      element.setSelectionRange(
        safeView.start,
        safeView.end,
        safeView.direction,
      );

      element.scrollTop = safeView.scrollTop;
      element.scrollLeft = safeView.scrollLeft;

      if (revealCaret) {
        const caret =
          safeView.direction === 'backward'
            ? safeView.start
            : safeView.end;

        const rectangles = measureTextRange(
          element,
          element.value,
          caret,
          caret,
        );

        const rectangle = rectangles[0];

        if (rectangle) {
          scrollRectangleIntoView(
            element,
            rectangle,
            false,
          );
        }
      }

      synchronizeScroll();
      synchronizeCursor();
    },
    [synchronizeCursor, synchronizeScroll],
  );

  const clearCompositionTimer = useCallback(() => {
    if (compositionTimerRef.current !== null) {
      window.clearTimeout(compositionTimerRef.current);
      compositionTimerRef.current = null;
    }
  }, []);

  const commitHistory = useCallback(
    ({
      previous,
      nextRaw,
      nextText,
      nextLineCount,
      patch,
      before,
      after,
      kind,
      notifyParent,
    }: {
      previous: EditorHistory;
      nextRaw: string;
      nextText: string;
      nextLineCount: number;
      patch: TextPatch;
      before: EditorView;
      after: EditorView;
      kind: EditKind;
      notifyParent: boolean;
    }): boolean => {
      if (nextRaw === previous.raw) {
        return false;
      }

      const now = getMonotonicTime();
      const lastEditAt = lastEditAtRef.current;

      let entries = previous.entries.slice(
        0,
        previous.index,
      );

      let base = previous.base;

      const lastEntry = entries[entries.length - 1];

      const canCoalesce =
        kind !== null &&
        lastEntry !== undefined &&
        lastEntry.kind === kind &&
        previous.index === previous.entries.length &&
        lastEditAt !== null &&
        now >= lastEditAt &&
        now - lastEditAt <
          HISTORY_COALESCE_INTERVAL &&
        sameSelection(lastEntry.after.view, before);

      if (canCoalesce && lastEntry) {
        const mergedPatch = mergeHistoryPatches(
          lastEntry.patch,
          patch,
          kind,
          previous.raw,
          nextRaw,
        );

        entries[entries.length - 1] = {
          patch: mergedPatch,
          before: lastEntry.before,
          after: {
            id: lastEntry.after.id,
            lineCount: nextLineCount,
            view: clampEditorView(
              after,
              nextText.length,
            ),
          },
          kind,
        };
      } else {
        entries.push({
          patch,
          before: {
            lineCount: previous.lineCount,
            view: clampEditorView(
              before,
              previous.text.length,
            ),
          },
          after: {
            id: nextSnapshotIdRef.current++,
            lineCount: nextLineCount,
            view: clampEditorView(
              after,
              nextText.length,
            ),
          },
          kind,
        });
      }

      if (entries.length > MAX_HISTORY_ENTRIES) {
        const overflow =
          entries.length - MAX_HISTORY_ENTRIES;

        const finalDiscardedEntry =
          entries[overflow - 1];

        if (finalDiscardedEntry) {
          base = finalDiscardedEntry.after;
        }

        entries = entries.slice(overflow);
      }

      lastEditAtRef.current =
        kind === null ? null : now;

      publishHistory({
        raw: nextRaw,
        text: nextText,
        lineCount: nextLineCount,
        base,
        entries,
        index: entries.length,
      });

      if (notifyParent) {
        onChangeContent(file.name, nextRaw);
      }

      return true;
    },
    [
      file.name,
      onChangeContent,
      publishHistory,
    ],
  );

  const updateCompositionText = useCallback(
    (
      nextText: string,
      before: EditorView,
      inputType: string,
    ): void => {
      const previous = historyRef.current;

      if (nextText === previous.text) {
        return;
      }

      const normalizedPatch = deriveInputPatch(
        previous.text,
        nextText,
        before,
        inputType,
      );

      const rawPatch = createRawPatch(
        previous.raw,
        normalizedPatch,
      );

      const nextRaw = applyPatch(
        previous.raw,
        rawPatch,
      );

      const nextLineCount =
        previous.lineCount +
        countNewlines(normalizedPatch.inserted) -
        countNewlines(normalizedPatch.removed);

      publishHistory({
        ...previous,
        raw: nextRaw,
        text: nextText,
        lineCount: nextLineCount,
      });
    },
    [publishHistory],
  );

  const finishComposition = useCallback(
    (element?: HTMLTextAreaElement | null) => {
      const composition = compositionRef.current;

      clearCompositionTimer();

      if (!composition) {
        return;
      }

      const editor = element ?? textareaRef.current;

      if (
        editor &&
        editor.value !== historyRef.current.text
      ) {
        updateCompositionText(
          editor.value,
          lastViewRef.current,
          'insertFromComposition',
        );
      }

      const current = historyRef.current;
      const after = readEditorView(
        editor,
        lastViewRef.current,
      );

      compositionRef.current = null;
      nativeInputRef.current = null;
      lastEditAtRef.current = null;

      setIsComposing(false);

      if (current.raw === composition.base.raw) {
        if (current !== composition.base) {
          publishHistory(composition.base);
        }

        synchronizeCursor();
        return;
      }

      commitHistory({
        previous: composition.base,
        nextRaw: current.raw,
        nextText: current.text,
        nextLineCount: current.lineCount,
        patch: createTextPatch(
          composition.base.raw,
          current.raw,
        ),
        before: composition.before,
        after,
        kind: null,
        notifyParent: true,
      });

      synchronizeCursor();
    },
    [
      clearCompositionTimer,
      commitHistory,
      publishHistory,
      synchronizeCursor,
      updateCompositionText,
    ],
  );

  const commitEditorText = useCallback(
    (
      nextText: string,
      before: EditorView,
      after: EditorView,
      options: {
        inputType?: string;
        patch?: TextPatch;
        forceNewEntry?: boolean;
        restoreView?: boolean;
        revealCaret?: boolean;
      } = {},
    ): boolean => {
      const previous = historyRef.current;

      if (nextText === previous.text) {
        return false;
      }

      const normalizedPatch =
        options.patch ??
        deriveInputPatch(
          previous.text,
          nextText,
          before,
          options.inputType ?? '',
        );

      const rawPatch = createRawPatch(
        previous.raw,
        normalizedPatch,
      );

      const nextRaw = applyPatch(
        previous.raw,
        rawPatch,
      );

      const nextLineCount =
        previous.lineCount +
        countNewlines(normalizedPatch.inserted) -
        countNewlines(normalizedPatch.removed);

      const kind = options.forceNewEntry
        ? null
        : getEditKind(
            normalizedPatch,
            options.inputType ?? '',
            before,
            after,
          );

      if (options.restoreView) {
        pendingViewRef.current = {
          raw: nextRaw,
          view: clampEditorView(
            after,
            nextText.length,
          ),
          focus: false,
          revealCaret:
            options.revealCaret ?? false,
        };
      }

      const committed = commitHistory({
        previous,
        nextRaw,
        nextText,
        nextLineCount,
        patch: rawPatch,
        before,
        after,
        kind,
        notifyParent: true,
      });

      if (!committed) {
        pendingViewRef.current = null;
      }

      return committed;
    },
    [commitHistory],
  );

  const navigateHistory = useCallback(
    (
      requestedIndex: number,
      focusEditor = true,
    ): boolean => {
      if (compositionRef.current) {
        if (compositionRef.current.ending) {
          finishComposition(textareaRef.current);
        } else {
          return false;
        }
      }

      const previous = historyRef.current;

      const target = clamp(
        Math.trunc(requestedIndex),
        0,
        previous.entries.length,
      );

      if (target === previous.index) {
        if (focusEditor) {
          textareaRef.current?.focus({
            preventScroll: true,
          });
        }

        return false;
      }

      let nextRaw = previous.raw;
      let nextView: EditorView = lastViewRef.current;
      let nextLineCount = previous.lineCount;

      if (target < previous.index) {
        for (
          let index = previous.index - 1;
          index >= target;
          index -= 1
        ) {
          const entry = previous.entries[index];

          if (!entry) {
            return false;
          }

          nextRaw = reversePatch(
            nextRaw,
            entry.patch,
          );

          nextView = entry.before.view;
          nextLineCount = entry.before.lineCount;
        }
      } else {
        for (
          let index = previous.index;
          index < target;
          index += 1
        ) {
          const entry = previous.entries[index];

          if (!entry) {
            return false;
          }

          nextRaw = applyPatch(
            nextRaw,
            entry.patch,
          );

          nextView = entry.after.view;
          nextLineCount = entry.after.lineCount;
        }
      }

      const nextText = normalizeLineEndings(nextRaw);

      lastEditAtRef.current = null;
      nativeInputRef.current = null;

      pendingViewRef.current = {
        raw: nextRaw,
        view: clampEditorView(
          nextView,
          nextText.length,
        ),
        focus: focusEditor,
        revealCaret: true,
      };

      publishHistory({
        ...previous,
        raw: nextRaw,
        text: nextText,
        lineCount: nextLineCount,
        index: target,
      });

      if (nextRaw !== previous.raw) {
        onChangeContent(file.name, nextRaw);
      }

      return true;
    },
    [
      file.name,
      finishComposition,
      onChangeContent,
      publishHistory,
    ],
  );

  const handleUndo = useCallback(() => {
    navigateHistory(historyRef.current.index - 1);
  }, [navigateHistory]);

  const handleRedo = useCallback(() => {
    navigateHistory(historyRef.current.index + 1);
  }, [navigateHistory]);

  useLayoutEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      noticeOperationRef.current += 1;

      clearCompositionTimer();

      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }

      pendingViewRef.current = null;
      nativeInputRef.current = null;
      compositionRef.current = null;
      geometryCacheRef.current = null;
    };
  }, [clearCompositionTimer]);

  useLayoutEffect(() => {
    if (observedContentRef.current === file.content) {
      return;
    }

    observedContentRef.current = file.content;

    const current = historyRef.current;

    if (file.content === current.raw) {
      return;
    }

    const composition = compositionRef.current;

    const previous = composition?.base ?? current;

    const before = composition
      ? composition.before
      : readEditorView(
          textareaRef.current,
          lastViewRef.current,
        );

    if (composition) {
      clearCompositionTimer();
      compositionRef.current = null;
      setIsComposing(false);
    }

    lastEditAtRef.current = null;
    nativeInputRef.current = null;
    geometryCacheRef.current = null;

    const nextRaw = file.content;
    const nextText = normalizeLineEndings(nextRaw);

    const normalizedPatch = createTextPatch(
      previous.text,
      nextText,
    );

    const after = mapViewThroughPatch(
      before,
      normalizedPatch,
      nextText.length,
    );

    const nextLineCount =
      previous.lineCount +
      countNewlines(normalizedPatch.inserted) -
      countNewlines(normalizedPatch.removed);

    pendingViewRef.current = {
      raw: nextRaw,
      view: after,
      focus: false,
      revealCaret: false,
    };

    if (nextRaw === previous.raw) {
      publishHistory(previous);
      return;
    }

    commitHistory({
      previous,
      nextRaw,
      nextText,
      nextLineCount,
      patch: createTextPatch(
        previous.raw,
        nextRaw,
      ),
      before,
      after,
      kind: null,
      notifyParent: false,
    });
  }, [
    file.content,
    clearCompositionTimer,
    commitHistory,
    publishHistory,
  ]);

  useLayoutEffect(() => {
    scrollConfigurationRef.current = {
      lineHeight,
      lineCount: history.lineCount,
      virtualized,
    };

    measureViewport();

    const pending = pendingViewRef.current;

    if (pending && pending.raw === history.raw) {
      pendingViewRef.current = null;

      applyEditorView(
        pending.view,
        pending.focus,
        pending.revealCaret,
      );
    } else {
      synchronizeCursor();
      synchronizeScroll();
    }
  }, [
    history,
    lineHeight,
    virtualized,
    wordWrap,
    indentSize,
    applyEditorView,
    measureViewport,
    synchronizeCursor,
    synchronizeScroll,
  ]);

  useLayoutEffect(() => {
    const element = textareaRef.current;

    if (!element) {
      return;
    }

    measureViewport();

    const ownerWindow =
      element.ownerDocument.defaultView ?? window;

    ownerWindow.addEventListener(
      'resize',
      measureViewport,
    );

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(
        measureViewport,
      );

      observer.observe(element);

      return () => {
        observer.disconnect();

        ownerWindow.removeEventListener(
          'resize',
          measureViewport,
        );
      };
    }

    const interval = ownerWindow.setInterval(
      measureViewport,
      250,
    );

    return () => {
      ownerWindow.clearInterval(interval);

      ownerWindow.removeEventListener(
        'resize',
        measureViewport,
      );
    };
  }, [measureViewport]);

  useLayoutEffect(() => {
    const element = textareaRef.current;

    if (!element) {
      return;
    }

    const ownerDocument = element.ownerDocument;

    const handleSelectionChange = (): void => {
      if (ownerDocument.activeElement === element) {
        synchronizeCursor();
      }
    };

    ownerDocument.addEventListener(
      'selectionchange',
      handleSelectionChange,
    );

    element.addEventListener(
      'selectionchange',
      handleSelectionChange,
    );

    return () => {
      ownerDocument.removeEventListener(
        'selectionchange',
        handleSelectionChange,
      );

      element.removeEventListener(
        'selectionchange',
        handleSelectionChange,
      );
    };
  }, [synchronizeCursor]);

  useLayoutEffect(() => {
    nativeBeforeInputHandlerRef.current = (
      event: InputEvent,
    ): void => {
      const element = textareaRef.current;

      if (!element) {
        return;
      }

      const inputType = event.inputType ?? '';
      const composition = compositionRef.current;

      if (
        composition?.ending &&
        !isCompositionInputType(inputType)
      ) {
        finishComposition(element);
      }

      const view = readEditorView(element);

      nativeInputRef.current = {
        inputType,
        view,
      };

      if (
        event.isComposing ||
        (
          compositionRef.current &&
          !compositionRef.current.ending
        )
      ) {
        return;
      }

      if (
        inputType !== 'historyUndo' &&
        inputType !== 'historyRedo'
      ) {
        return;
      }

      if (!event.cancelable) {
        return;
      }

      event.preventDefault();

      nativeInputRef.current = null;

      if (inputType === 'historyUndo') {
        handleUndo();
      } else {
        handleRedo();
      }
    };
  }, [
    finishComposition,
    handleUndo,
    handleRedo,
  ]);

  useLayoutEffect(() => {
    const element = textareaRef.current;

    if (!element) {
      return;
    }

    const handleBeforeInput = (event: Event): void => {
      nativeBeforeInputHandlerRef.current?.(
        event as InputEvent,
      );
    };

    element.addEventListener(
      'beforeinput',
      handleBeforeInput,
    );

    return () => {
      element.removeEventListener(
        'beforeinput',
        handleBeforeInput,
      );
    };
  }, []);

  useLayoutEffect(() => {
    if (showFind) {
      findInputRef.current?.focus({
        preventScroll: true,
      });
    }
  }, [showFind]);

  const closeMenu = useCallback(
    (restoreFocus = false): void => {
      setShowMenu(false);

      if (restoreFocus) {
        menuTriggerRef.current?.focus({
          preventScroll: true,
        });
      }
    },
    [],
  );

  const closeHistoryPopover = useCallback(
    (restoreFocus = false): void => {
      setShowHistoryPopover(false);

      if (restoreFocus) {
        historyTriggerRef.current?.focus({
          preventScroll: true,
        });
      }
    },
    [],
  );

  useLayoutEffect(() => {
    if (showMenu) {
      menuPanelRef.current
        ?.querySelector<HTMLButtonElement>(
          'button:not(:disabled)',
        )
        ?.focus({ preventScroll: true });
    }
  }, [showMenu]);

  useLayoutEffect(() => {
    if (showHistoryPopover) {
      const panel = historyPanelRef.current;

      const activeButton =
        panel?.querySelector<HTMLButtonElement>(
          '[aria-current="true"]',
        );

      const fallbackButton =
        panel?.querySelector<HTMLButtonElement>(
          'button:not(:disabled)',
        );

      const target = activeButton ?? fallbackButton;

      target?.focus({ preventScroll: true });

      if (activeButton) {
        activeButton.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
        });
      }
    }
  }, [showHistoryPopover]);

  useEffect(() => {
    if (!showMenu && !showHistoryPopover) {
      return;
    }

    const ownerDocument =
      textareaRef.current?.ownerDocument ?? document;

    const handleOutsidePointer = (
      event: PointerEvent,
    ): void => {
      const path = event.composedPath();

      if (
        showMenu &&
        menuContainerRef.current &&
        !path.includes(menuContainerRef.current)
      ) {
        closeMenu(false);
      }

      if (
        showHistoryPopover &&
        historyContainerRef.current &&
        !path.includes(historyContainerRef.current)
      ) {
        closeHistoryPopover(false);
      }
    };

    const handleEscape = (
      event: globalThis.KeyboardEvent,
    ): void => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.keyCode === 229
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (showMenu) {
        closeMenu(true);
      }

      if (showHistoryPopover) {
        closeHistoryPopover(true);
      }
    };

    ownerDocument.addEventListener(
      'pointerdown',
      handleOutsidePointer,
      true,
    );

    ownerDocument.addEventListener(
      'keydown',
      handleEscape,
      true,
    );

    return () => {
      ownerDocument.removeEventListener(
        'pointerdown',
        handleOutsidePointer,
        true,
      );

      ownerDocument.removeEventListener(
        'keydown',
        handleEscape,
        true,
      );
    };
  }, [
    showMenu,
    showHistoryPopover,
    closeMenu,
    closeHistoryPopover,
  ]);

  const handleCompositionStart = (
    event: CompositionEvent<HTMLTextAreaElement>,
  ): void => {
    if (compositionRef.current) {
      finishComposition(event.currentTarget);
    }

    clearCompositionTimer();

    compositionRef.current = {
      base: historyRef.current,
      before: readEditorView(event.currentTarget),
      ending: false,
    };

    lastEditAtRef.current = null;
    nativeInputRef.current = null;

    setIsComposing(true);
  };

  const handleCompositionEnd = (
    event: CompositionEvent<HTMLTextAreaElement>,
  ): void => {
    const composition = compositionRef.current;

    if (!composition) {
      return;
    }

    const element = event.currentTarget;

    updateCompositionText(
      element.value,
      nativeInputRef.current?.view ??
        lastViewRef.current,
      'insertFromComposition',
    );

    composition.ending = true;

    clearCompositionTimer();

    compositionTimerRef.current =
      window.setTimeout(() => {
        compositionTimerRef.current = null;

        if (
          mountedRef.current &&
          compositionRef.current === composition &&
          textareaRef.current === element
        ) {
          finishComposition(element);
        }
      }, 0);
  };

  const handleEditorChange = (
    event: ChangeEvent<HTMLTextAreaElement>,
  ): void => {
    const element = event.currentTarget;
    const nativeEvent = event.nativeEvent as InputEvent;

    const captured = nativeInputRef.current;

    const inputType =
      nativeEvent.inputType ||
      captured?.inputType ||
      '';

    const before =
      captured &&
      (
        !nativeEvent.inputType ||
        captured.inputType === nativeEvent.inputType
      )
        ? captured.view
        : lastViewRef.current;

    const after = readEditorView(element);

    nativeInputRef.current = null;

    if (
      inputType === 'historyUndo' ||
      inputType === 'historyRedo'
    ) {
      const current = historyRef.current;

      const target =
        inputType === 'historyUndo'
          ? current.index - 1
          : current.index + 1;

      if (!navigateHistory(target)) {
        element.value = historyRef.current.text;

        applyEditorView(
          before,
          false,
          false,
        );
      }

      return;
    }

    if (
      nativeEvent.isComposing &&
      !compositionRef.current
    ) {
      compositionRef.current = {
        base: historyRef.current,
        before,
        ending: false,
      };

      lastEditAtRef.current = null;
      setIsComposing(true);
    }

    if (compositionRef.current) {
      updateCompositionText(
        element.value,
        before,
        inputType,
      );

      if (
        compositionRef.current.ending &&
        !nativeEvent.isComposing
      ) {
        finishComposition(element);
      }

      synchronizeCursor();
      synchronizeScroll();
      return;
    }

    commitEditorText(
      element.value,
      before,
      after,
      {
        inputType,
      },
    );

    synchronizeCursor();
    synchronizeScroll();
  };

  const handleEditorBlur = (): void => {
    if (compositionRef.current) {
      finishComposition(textareaRef.current);
    }

    nativeInputRef.current = null;
    lastEditAtRef.current = null;
  };

  const getMatchGeometry = useCallback(
    (
      start: number,
      end: number,
    ): MatchGeometry | null => {
      const element = textareaRef.current;

      if (!element || element.clientWidth <= 0) {
        return null;
      }

      const currentText = element.value;
      const width = element.clientWidth;
      const cached = geometryCacheRef.current;

      if (
        cached?.text === currentText &&
        cached.start === start &&
        cached.end === end &&
        cached.width === width &&
        cached.fontSize === fontSize &&
        cached.indentSize === indentSize &&
        cached.wordWrap === wordWrap
      ) {
        return cached;
      }

      const geometry: MatchGeometry = {
        text: currentText,
        start,
        end,
        width,
        fontSize,
        indentSize,
        wordWrap,
        rectangles: measureTextRange(
          element,
          currentText,
          start,
          end,
        ),
      };

      geometryCacheRef.current = geometry;

      return geometry;
    },
    [fontSize, indentSize, wordWrap],
  );

  useLayoutEffect(() => {
    if (
      !showFind ||
      activeMatchStart < 0 ||
      activeMatchEnd < 0
    ) {
      geometryCacheRef.current = null;

      setHighlight((previous) =>
        previous === null ? previous : null,
      );

      return;
    }

    const geometry = getMatchGeometry(
      activeMatchStart,
      activeMatchEnd,
    );

    setHighlight((previous) =>
      previous === geometry ? previous : geometry,
    );
  }, [
    showFind,
    text,
    activeMatchStart,
    activeMatchEnd,
    viewport.width,
    getMatchGeometry,
  ]);

  const handleFindNext = useCallback(
    (backward = false): void => {
      const element = textareaRef.current;

      if (
        !element ||
        !matches ||
        matches.length === 0 ||
        element.value !== text
      ) {
        return;
      }

      lastEditAtRef.current = null;
      nativeInputRef.current = null;

      let index: number;

      if (backward) {
        index =
          matches.lowerBound(
            element.selectionStart,
          ) - 1;

        if (index < 0) {
          index = matches.length - 1;
        }
      } else {
        index = matches.lowerBound(
          element.selectionEnd,
        );

        if (index >= matches.length) {
          index = 0;
        }
      }

      const match = matches.get(index);

      if (!match) {
        return;
      }

      element.setSelectionRange(
        match.start,
        match.end,
        'forward',
      );

      const geometry = getMatchGeometry(
        match.start,
        match.end,
      );

      const rectangle = geometry?.rectangles[0];

      if (rectangle) {
        scrollRectangleIntoView(
          element,
          rectangle,
          true,
        );
      }

      setHighlight((previous) =>
        previous === geometry ? previous : geometry,
      );

      synchronizeCursor();
      synchronizeScroll();
    },
    [
      matches,
      text,
      getMatchGeometry,
      synchronizeCursor,
      synchronizeScroll,
    ],
  );

  const closeFind = useCallback(() => {
    onShowFindChange(false);

    textareaRef.current?.focus({
      preventScroll: true,
    });
  }, [onShowFindChange]);

  const toggleFind = useCallback(() => {
    if (showFind) {
      closeFind();
    } else {
      setShowMenu(false);
      setShowHistoryPopover(false);
      onShowFindChange(true);
    }
  }, [
    showFind,
    closeFind,
    onShowFindChange,
  ]);

  const handlePaneKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
  ): void => {
    if (
      event.defaultPrevented ||
      isComposingKeyboardEvent(event) ||
      (
        compositionRef.current &&
        !compositionRef.current.ending
      )
    ) {
      return;
    }

    const key = event.key.toLowerCase();

    const commandModifier =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey;

    if (
      commandModifier &&
      !event.shiftKey &&
      key === 'f'
    ) {
      event.preventDefault();
      event.stopPropagation();

      if (compositionRef.current?.ending) {
        finishComposition(textareaRef.current);
      }

      toggleFind();
      return;
    }

    if (
      showFind &&
      (
        (
          commandModifier &&
          key === 'g'
        ) ||
        (
          event.key === 'F3' &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey
        )
      )
    ) {
      event.preventDefault();
      event.stopPropagation();

      handleFindNext(event.shiftKey);
      return;
    }

    if (event.key === 'Escape') {
      if (showFind) {
        event.preventDefault();
        event.stopPropagation();
        closeFind();
        return;
      }

      if (event.target === textareaRef.current) {
        lastEditAtRef.current = null;
        textareaRef.current?.blur();
      }
    }
  };

  const handleEditorKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): void => {
    if (
      isComposingKeyboardEvent(event) ||
      (
        compositionRef.current &&
        !compositionRef.current.ending
      )
    ) {
      return;
    }

    const element = event.currentTarget;

    if (compositionRef.current?.ending) {
      finishComposition(element);
    }

    const value = element.value;
    const before = readEditorView(element);
    const { start, end } = before;

    const key = event.key.toLowerCase();

    const commandModifier =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey;

    if (
      commandModifier &&
      key === 'z'
    ) {
      event.preventDefault();
      nativeInputRef.current = null;

      if (event.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }

      return;
    }

    if (
      commandModifier &&
      key === 'y' &&
      !event.shiftKey
    ) {
      event.preventDefault();
      nativeInputRef.current = null;
      handleRedo();
      return;
    }

    if (
      event.key === 'Tab' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();

      nativeInputRef.current = null;
      lastEditAtRef.current = null;

      const indent = ' '.repeat(indentSize);

      const isMultiline =
        value.slice(start, end).includes('\n');

      if (event.shiftKey || isMultiline) {
        const lineStart = getLineStart(
          value,
          start,
        );

        const effectiveEnd =
          end > start &&
          value.charAt(end - 1) === '\n'
            ? end - 1
            : end;

        const nextNewline = value.indexOf(
          '\n',
          effectiveEnd,
        );

        const blockEnd =
          nextNewline === -1
            ? value.length
            : nextNewline;

        const originalBlock = value.slice(
          lineStart,
          blockEnd,
        );

        const blockLines = originalBlock.split('\n');
        const indentationEdits: IndentationEdit[] = [];

        let originalOffset = lineStart;

        const transformed = blockLines.map((line) => {
          const offset = originalOffset;

          originalOffset += line.length + 1;

          if (event.shiftKey) {
            const removedLength = getUnindentLength(
              line,
              indentSize,
            );

            if (removedLength === 0) {
              return line;
            }

            indentationEdits.push({
              start: offset,
              removedLength,
              insertedLength: 0,
            });

            return line.slice(removedLength);
          }

          indentationEdits.push({
            start: offset,
            removedLength: 0,
            insertedLength: indent.length,
          });

          return indent + line;
        });

        if (indentationEdits.length === 0) {
          return;
        }

        const insertedBlock = transformed.join('\n');

        const patch: TextPatch = {
          start: lineStart,
          removed: originalBlock,
          inserted: insertedBlock,
        };

        const nextText = applyPatch(value, patch);

        const nextStart = mapIndentationOffset(
          start,
          indentationEdits,
        );

        const nextEnd = Math.max(
          nextStart,
          mapIndentationOffset(
            end,
            indentationEdits,
          ),
        );

        commitEditorText(
          nextText,
          before,
          {
            ...before,
            start: nextStart,
            end: nextEnd,
            direction:
              nextStart === nextEnd
                ? 'none'
                : before.direction,
          },
          {
            patch,
            forceNewEntry: true,
            restoreView: true,
            revealCaret: true,
          },
        );

        return;
      }

      const patch: TextPatch = {
        start,
        removed: value.slice(start, end),
        inserted: indent,
      };

      const nextText = applyPatch(value, patch);
      const caret = start + indent.length;

      commitEditorText(
        nextText,
        before,
        {
          ...before,
          start: caret,
          end: caret,
          direction: 'none',
        },
        {
          patch,
          forceNewEntry: true,
          restoreView: true,
          revealCaret: true,
        },
      );

      return;
    }

    if (
      event.key === 'Enter' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();

      nativeInputRef.current = null;
      lastEditAtRef.current = null;

      const lineStart = getLineStart(
        value,
        start,
      );

      const precedingText = value.slice(
        lineStart,
        start,
      );

      const leadingIndent =
        precedingText.match(/^[ \t]*/)?.[0] ?? '';

      const inserted = '\n' + leadingIndent;

      const patch: TextPatch = {
        start,
        removed: value.slice(start, end),
        inserted,
      };

      const nextText = applyPatch(value, patch);
      const caret = start + inserted.length;

      commitEditorText(
        nextText,
        before,
        {
          ...before,
          start: caret,
          end: caret,
          direction: 'none',
        },
        {
          patch,
          forceNewEntry: true,
          restoreView: true,
          revealCaret: true,
        },
      );

      return;
    }

    if (
      event.key.startsWith('Arrow') ||
      event.key === 'Home' ||
      event.key === 'End' ||
      event.key === 'PageUp' ||
      event.key === 'PageDown' ||
      event.key === 'Escape' ||
      (
        commandModifier &&
        key !== 'z' &&
        key !== 'y'
      )
    ) {
      lastEditAtRef.current = null;
    }
  };

  const handleFindInputKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
  ): void => {
    if (isComposingKeyboardEvent(event)) {
      return;
    }

    if (
      event.key === 'Enter' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      handleFindNext(event.shiftKey);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
    }
  };

  const beginNoticeOperation = useCallback(() => {
    const operation = ++noticeOperationRef.current;

    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }

    setCopiedNotice(null);

    return operation;
  }, []);

  const showNotice = useCallback(
    (
      operation: number,
      message: string,
      isError = false,
    ): void => {
      if (
        !mountedRef.current ||
        operation !== noticeOperationRef.current
      ) {
        return;
      }

      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }

      setCopiedNotice({
        text: message,
        isError,
      });

      noticeTimerRef.current =
        window.setTimeout(() => {
          noticeTimerRef.current = null;

          if (
            mountedRef.current &&
            operation === noticeOperationRef.current
          ) {
            setCopiedNotice(null);
          }
        }, NOTICE_DURATION);
    },
    [],
  );

  const copyText = useCallback(
    async (
      content: string,
      successMessage: string,
    ): Promise<void> => {
      const operation = beginNoticeOperation();

      if (
        typeof navigator === 'undefined' ||
        typeof navigator.clipboard?.writeText !==
          'function'
      ) {
        showNotice(
          operation,
          'Clipboard unavailable',
          true,
        );

        return;
      }

      try {
        await navigator.clipboard.writeText(content);

        showNotice(
          operation,
          successMessage,
          false,
        );
      } catch (error: unknown) {
        const denied =
          error instanceof DOMException &&
          (
            error.name === 'NotAllowedError' ||
            error.name === 'SecurityError'
          );

        showNotice(
          operation,
          denied
            ? 'Clipboard access denied'
            : 'Could not copy to clipboard',
          true,
        );
      }
    },
    [beginNoticeOperation, showNotice],
  );

  const handleDownloadFile = useCallback(() => {
    const operation = beginNoticeOperation();

    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;

    try {
      const blob = new Blob(
        [historyRef.current.raw],
        {
          type: 'text/plain;charset=utf-8',
        },
      );

      url = URL.createObjectURL(blob);

      anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.name;
      anchor.style.display = 'none';

      document.body.appendChild(anchor);
      anchor.click();
    } catch {
      showNotice(
        operation,
        'Could not download file',
        true,
      );
    } finally {
      anchor?.remove();

      if (url !== null) {
        const objectUrl = url;

        window.setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 1_000);
      }
    }
  }, [
    file.name,
    beginNoticeOperation,
    showNotice,
  ]);

  const runMenuAction = (
    action: () => void,
    restoreFocus = true,
  ): void => {
    closeMenu(restoreFocus);
    action();
  };

  const handleSnapshotSelection = (
    index: number,
  ): void => {
    closeHistoryPopover(false);
    navigateHistory(index, true);
  };

  const startLineIndex = virtualized
    ? clamp(
        firstVisibleLine - GUTTER_OVERSCAN,
        0,
        Math.max(0, history.lineCount - 1),
      )
    : 0;

  const visibleLineCount = virtualized
    ? Math.max(
        1,
        Math.ceil(viewport.height / lineHeight) +
          GUTTER_OVERSCAN * 2 +
          2,
      )
    : history.lineCount;

  const endLineIndex = Math.min(
    history.lineCount,
    startLineIndex + visibleLineCount,
  );

  const gutterDigits = String(
    history.lineCount,
  ).length;

  const gutterWidth =
    `max(3rem, calc(${gutterDigits}ch + 17px))`;

  const validHighlight =
    showFind &&
    highlight !== null &&
    highlight.text === text &&
    highlight.start === activeMatchStart &&
    highlight.end === activeMatchEnd &&
    highlight.width === viewport.width &&
    highlight.fontSize === fontSize &&
    highlight.indentSize === indentSize &&
    highlight.wordWrap === wordWrap
      ? highlight
      : null;

  let searchStatus: string;

  if (isComposing && findQuery) {
    searchStatus = 'Waiting for input';
  } else if (searching) {
    searchStatus = 'Searching…';
  } else if (searchResult?.error) {
    searchStatus = searchResult.error;
  } else if (activeMatchIndex >= 0) {
    searchStatus =
      `${activeMatchIndex + 1} of ${findCount}`;
  } else {
    searchStatus =
      `${findCount} ${
        findCount === 1 ? 'match' : 'matches'
      }`;
  }

  const renderSnapshotButton = (
    snapshot: Snapshot,
    index: number,
  ): ReactNode => (
    <button
      key={snapshot.id}
      type="button"
      disabled={isComposing}
      aria-current={
        index === history.index
          ? 'true'
          : undefined
      }
      onClick={() => handleSnapshotSelection(index)}
      className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 ${
        index === history.index
          ? 'bg-[var(--ide-surface-active)] text-[var(--ide-text-primary)] font-medium'
          : 'text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)]'
      }`}
    >
      <span className="truncate">
        Snapshot #{index + 1}
      </span>

      <span className="shrink-0 whitespace-nowrap tabular-nums text-[10px] text-[var(--ide-text-muted)]">
        {snapshot.lineCount}{' '}
        {snapshot.lineCount === 1 ? 'line' : 'lines'}
      </span>
    </button>
  );

  const menuItemClassName =
    'flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--ide-text-primary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer';

  return (
    <div
      onKeyDown={handlePaneKeyDown}
      className="flex h-full w-full min-w-0 min-h-0 flex-col bg-[var(--ide-bg-editor)] text-[var(--ide-text-primary)]"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back from editor"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer"
            >
              <SvgIcon
                d={ICONS.chevronLeft}
                size={16}
              />
            </button>
          )}

          <div className="shrink-0">
            <FileTypeGlyph
              fileName={file.name}
              size={17}
            />
          </div>

          <span
            title={file.name}
            className="min-w-0 truncate font-mono text-xs font-semibold"
          >
            {file.name}
          </span>

          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={`min-w-0 truncate text-[11px] font-medium ${
              copiedNotice?.isError
                ? 'text-red-400'
                : 'text-emerald-500'
            }`}
          >
            {copiedNotice?.text ?? ''}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo}
            aria-label="Undo edit"
            title="Undo"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <SvgIcon d={ICONS.undo} size={16} />
          </button>

          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            aria-label="Redo edit"
            title="Redo"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <SvgIcon d={ICONS.redo} size={16} />
          </button>

          <button
            type="button"
            aria-pressed={showFind}
            aria-expanded={showFind}
            aria-controls={
              showFind ? findBarId : undefined
            }
            onClick={toggleFind}
            aria-label="Toggle find in file"
            title="Find in file"
            className={`flex h-8 w-8 items-center justify-center rounded-lg cursor-pointer ${
              showFind
                ? 'bg-[var(--ide-surface-active)] text-[var(--ide-accent)]'
                : 'text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)]'
            }`}
          >
            <SvgIcon
              d={ICONS.search}
              size={16}
            />
          </button>

          <div
            ref={menuContainerRef}
            className="relative"
          >
            <button
              ref={menuTriggerRef}
              type="button"
              aria-expanded={showMenu}
              aria-controls={
                showMenu ? menuId : undefined
              }
              onClick={() => {
                if (showMenu) {
                  closeMenu(true);
                } else {
                  closeHistoryPopover(false);
                  setShowMenu(true);
                }
              }}
              aria-label="File menu"
              title="File menu"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer"
            >
              <SvgIcon
                d={ICONS.moreVert}
                size={16}
              />
            </button>

            {showMenu && (
              <div
                id={menuId}
                ref={menuPanelRef}
                role="group"
                aria-label="File actions"
                style={{
                  maxWidth: 'calc(100vw - 24px)',
                }}
                className="menu-animate absolute right-0 top-9 z-30 w-48 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-1 shadow-xl"
              >
                <button
                  type="button"
                  onClick={() =>
                    runMenuAction(() => {
                      void copyText(
                        file.name,
                        'Copied file name',
                      );
                    })
                  }
                  className={menuItemClassName}
                >
                  <SvgIcon
                    d={ICONS.clipboard}
                    size={14}
                    className="shrink-0 text-[var(--ide-text-muted)]"
                  />

                  <span>Copy file name</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    runMenuAction(() =>
                      onDuplicateFile(file.name),
                    )
                  }
                  className={menuItemClassName}
                >
                  <SvgIcon
                    d={ICONS.duplicate}
                    size={14}
                    className="shrink-0 text-[var(--ide-text-muted)]"
                  />

                  <span>Duplicate file</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    runMenuAction(handleDownloadFile)
                  }
                  className={menuItemClassName}
                >
                  <SvgIcon
                    d={ICONS.download}
                    size={14}
                    className="shrink-0 text-[var(--ide-text-muted)]"
                  />

                  <span>Download file</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    runMenuAction(onRevealInTree)
                  }
                  className={menuItemClassName}
                >
                  <SvgIcon
                    d={ICONS.revealInTree}
                    size={14}
                    className="shrink-0 text-[var(--ide-text-muted)]"
                  />

                  <span>Reveal in Files</span>
                </button>

                <button
                  type="button"
                  aria-pressed={wordWrap}
                  onClick={() =>
                    runMenuAction(onToggleWrap)
                  }
                  className={`${menuItemClassName} justify-between`}
                >
                  <span>Word wrap</span>

                  <span className="text-[var(--ide-text-muted)]">
                    {wordWrap ? 'On' : 'Off'}
                  </span>
                </button>

                <div
                  role="separator"
                  className="my-1 border-t border-[var(--ide-border-subtle)]"
                />

                <button
                  type="button"
                  onClick={() =>
                    runMenuAction(
                      () => onDeleteFile(file.name),
                      false,
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-red-500 hover:bg-red-500/10 cursor-pointer"
                >
                  <SvgIcon
                    d={ICONS.trash}
                    size={14}
                  />

                  <span>Delete file</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    runMenuAction(
                      onCloseTab,
                      false,
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--ide-text-secondary)] hover:bg-[var(--ide-surface-hover)] cursor-pointer"
                >
                  <SvgIcon
                    d={ICONS.close}
                    size={14}
                  />

                  <span>Close tab</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {showFind && (
        <div
          id={findBarId}
          role="search"
          aria-label="Find in current file"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] px-3 py-2"
        >
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(event) => {
              onFindQueryChange(
                event.currentTarget.value,
              );
            }}
            onKeyDown={handleFindInputKeyDown}
            placeholder="Find in file..."
            aria-label="Find text in file"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            className="h-8 min-w-20 flex-1 rounded-md border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs text-[var(--ide-text-primary)]"
          />

          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="min-w-0 break-words text-xs text-[var(--ide-text-muted)] tabular-nums"
          >
            {searchStatus}
          </span>

          <button
            type="button"
            onClick={() => handleFindNext(true)}
            disabled={
              searching ||
              isComposing ||
              findCount === 0 ||
              Boolean(searchResult?.error)
            }
            aria-label="Find previous match"
            title="Previous match"
            className="h-8 shrink-0 whitespace-nowrap rounded-md border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs font-medium hover:bg-[var(--ide-surface-hover)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            Previous
          </button>

          <button
            type="button"
            onClick={() => handleFindNext(false)}
            disabled={
              searching ||
              isComposing ||
              findCount === 0 ||
              Boolean(searchResult?.error)
            }
            aria-label="Find next match"
            title="Next match"
            className="h-8 shrink-0 whitespace-nowrap rounded-md border border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-2.5 text-xs font-medium hover:bg-[var(--ide-surface-hover)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            Next
          </button>

          <button
            type="button"
            onClick={closeFind}
            aria-label="Close find bar"
            title="Close find bar"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--ide-text-muted)] hover:text-[var(--ide-text-primary)] cursor-pointer"
          >
            <SvgIcon
              d={ICONS.close}
              size={14}
            />
          </button>
        </div>
      )}

      <div
        ref={editorBodyRef}
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        {!wordWrap && (
          <div
            aria-hidden="true"
            style={{
              width: gutterWidth,
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
            }}
            className="relative shrink-0 overflow-hidden border-r border-[var(--ide-border-subtle)] bg-[var(--ide-bg-primary)] font-mono text-[var(--ide-text-muted)] select-none tabular-nums"
          >
            <div
              style={{
                position: 'absolute',
                top:
                  EDITOR_PADDING +
                  startLineIndex * lineHeight,
                left: 0,
                right: 0,
                paddingLeft: 8,
                paddingRight: 8,
                transform:
                  'translateY(calc(0px - var(--editor-scroll-top, 0px)))',
              }}
              className="text-right"
            >
              {Array.from(
                {
                  length: Math.max(
                    0,
                    endLineIndex - startLineIndex,
                  ),
                },
                (_, offset) => {
                  const lineNumber =
                    startLineIndex + offset + 1;

                  return (
                    <div
                      key={lineNumber}
                      style={{
                        height: lineHeight,
                        lineHeight: `${lineHeight}px`,
                      }}
                      className={
                        cursor.line === lineNumber
                          ? 'font-semibold text-[var(--ide-text-primary)]'
                          : undefined
                      }
                    >
                      {lineNumber}
                    </div>
                  );
                },
              )}
            </div>
          </div>
        )}

        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={handleEditorChange}
            onSelect={synchronizeCursor}
            onFocus={synchronizeCursor}
            onBlur={handleEditorBlur}
            onKeyDown={handleEditorKeyDown}
            onScroll={synchronizeScroll}
            onCompositionStart={
              handleCompositionStart
            }
            onCompositionEnd={
              handleCompositionEnd
            }
            onPointerDown={() => {
              lastEditAtRef.current = null;
            }}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            wrap={wordWrap ? 'soft' : 'off'}
            aria-label={`Code editor for ${file.name}`}
            style={{
              display: 'block',
              boxSizing: 'border-box',
              border: 0,
              padding: EDITOR_PADDING,
              resize: 'none',
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
              tabSize: indentSize,
              whiteSpace: wordWrap
                ? 'pre-wrap'
                : 'pre',
              overflowWrap: wordWrap
                ? 'break-word'
                : 'normal',
              wordBreak: 'normal',
              overflowX: wordWrap
                ? 'hidden'
                : 'auto',
              overflowY: 'auto',
            }}
            className="peer borderless-focus code-editor-textarea block h-full w-full min-w-0 min-h-0 bg-transparent font-mono text-[var(--ide-text-primary)]"
          />

          {validHighlight &&
            validHighlight.rectangles.length > 0 && (
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: viewport.width,
                  height: viewport.height,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                }}
                className="pointer-events-none peer-focus:opacity-0"
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    transform:
                      'translate(calc(0px - var(--editor-scroll-left, 0px)), calc(0px - var(--editor-scroll-top, 0px)))',
                  }}
                >
                  {validHighlight.rectangles.map(
                    (rectangle, index) => (
                      <div
                        key={`${rectangle.left}:${rectangle.top}:${rectangle.width}:${index}`}
                        style={{
                          position: 'absolute',
                          left: rectangle.left,
                          top: rectangle.top,
                          width: rectangle.width,
                          height: rectangle.height,
                          borderRadius: 2,
                          backgroundColor:
                            'rgba(59, 130, 246, 0.28)',
                          outline:
                            '1px solid var(--ide-accent, #3b82f6)',
                          pointerEvents: 'none',
                        }}
                      />
                    ),
                  )}
                </div>
              </div>
            )}
        </div>
      </div>

      <div className="relative flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-[var(--ide-border)] bg-[var(--ide-bg-primary)] px-3 py-1.5 text-[11px] text-[var(--ide-text-muted)]">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
          <span
            title={file.language}
            className="max-w-full truncate font-medium text-[var(--ide-text-secondary)]"
          >
            {file.language}
          </span>

          <span className="shrink-0 whitespace-nowrap">
            Ln {cursor.line}, Col {cursor.col}
          </span>

          <span className="shrink-0 whitespace-nowrap">
            Spaces: {indentSize}
          </span>

          <button
            type="button"
            aria-pressed={wordWrap}
            onClick={onToggleWrap}
            className="shrink-0 whitespace-nowrap hover:text-[var(--ide-text-primary)] cursor-pointer"
          >
            Wrap: {wordWrap ? 'On' : 'Off'}
          </button>
        </div>

        <div
          ref={historyContainerRef}
          className="relative ml-auto shrink-0"
        >
          <button
            ref={historyTriggerRef}
            type="button"
            aria-expanded={showHistoryPopover}
            aria-controls={
              showHistoryPopover
                ? historyPopoverId
                : undefined
            }
            aria-label={`Session history, ${history.entries.length + 1} snapshots`}
            onClick={() => {
              if (showHistoryPopover) {
                closeHistoryPopover(true);
              } else {
                closeMenu(false);
                setShowHistoryPopover(true);
              }
            }}
            className="flex items-center gap-1 whitespace-nowrap tabular-nums hover:text-[var(--ide-text-primary)] cursor-pointer"
          >
            <SvgIcon
              d={ICONS.history}
              size={12}
            />

            <span>
              History ({history.entries.length + 1})
            </span>
          </button>

          {showHistoryPopover && (
            <div
              id={historyPopoverId}
              ref={historyPanelRef}
              role="group"
              aria-label="Session snapshots"
              style={{
                maxWidth: 'calc(100vw - 24px)',
              }}
              className="menu-animate absolute bottom-7 right-0 z-30 w-56 rounded-lg border border-[var(--ide-border)] bg-[var(--ide-bg-secondary)] p-2 shadow-xl"
            >
              <p className="px-2 py-1 text-[11px] font-semibold text-[var(--ide-text-primary)]">
                Session Snapshots
              </p>

              <div className="mt-1 max-h-40 space-y-1 overflow-y-auto overscroll-contain">
                {renderSnapshotButton(
                  history.base,
                  0,
                )}

                {history.entries.map(
                  (entry, index) =>
                    renderSnapshotButton(
                      entry.after,
                      index + 1,
                    ),
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
