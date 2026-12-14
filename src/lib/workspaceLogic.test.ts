import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bundleWebPreviewHtml,
  computeWorkspaceMetrics,
  executeShellCommand,
  filterCommandItems,
  getFileCategory,
  getLanguageForFile,
  getOwnFile,
  hasOwnFile,
  normalizeAndValidatePublishDomain,
  parseAgentFileEdits,
  prioritizeWorkspaceFilesForAgent,
  validateEnvVarKey,
  validateNewFileName,
} from './workspaceLogic';
import type { SecretEntry, WorkspaceFile } from '../types/workspace';

function makeFile(name: string, content = '', language = 'Text'): WorkspaceFile {
  return {
    name,
    content,
    language,
    category: getFileCategory(name),
    modifiedAt: 0,
  };
}

function makeFiles(entries: Record<string, string>): Record<string, WorkspaceFile> {
  const files: Record<string, WorkspaceFile> = {};

  for (const [name, content] of Object.entries(entries)) {
    files[name] = makeFile(name, content, getLanguageForFile(name));
  }

  return files;
}

/* ───────────────────────── file lookups ───────────────────────── */

test('hasOwnFile and getOwnFile ignore inherited Object properties', () => {
  const files = makeFiles({ 'index.html': '<h1>hi</h1>' });

  assert.equal(hasOwnFile(files, 'index.html'), true);
  assert.equal(hasOwnFile(files, 'toString'), false);
  assert.equal(hasOwnFile(null, 'index.html'), false);

  assert.equal(getOwnFile(files, 'index.html')?.name, 'index.html');
  assert.equal(getOwnFile(files, 'toString'), undefined);
  assert.equal(getOwnFile(undefined, 'index.html'), undefined);
});

test('getFileCategory separates packager manifests from root files', () => {
  assert.equal(getFileCategory('pyproject.toml'), 'packager');
  assert.equal(getFileCategory('uv.lock'), 'packager');
  assert.equal(getFileCategory('index.html'), 'root');
});

test('getLanguageForFile maps common extensions', () => {
  assert.equal(getLanguageForFile('index.html'), 'HTML');
  assert.equal(getLanguageForFile('main.ts'), 'TypeScript');
  assert.equal(getLanguageForFile('styles.css'), 'CSS');
  assert.equal(getLanguageForFile('README.md'), 'Markdown');
  assert.equal(getLanguageForFile('unknown.zzz'), 'Text');
});

/* ───────────────────────── file creation ───────────────────────── */

test('validateNewFileName accepts new names and rejects duplicates', () => {
  const files = makeFiles({ 'index.html': '' });

  assert.equal(validateNewFileName('app.ts', files).ok, true);

  const duplicate = validateNewFileName('INDEX.HTML', files);
  assert.equal(duplicate.ok, false);

  assert.equal(validateNewFileName('', files).ok, false);
  assert.equal(validateNewFileName('  ', files).ok, false);
  assert.equal(validateNewFileName('../escape.ts', files).ok, false);
  assert.equal(validateNewFileName('nested/file.ts', files).ok, false);
});

/* ───────────────────────── agent context ───────────────────────── */

test('prioritizeWorkspaceFilesForAgent puts active file first and honours the limit', () => {
  const files = makeFiles({
    'a.ts': 'a',
    'b.ts': 'b',
    'c.ts': 'c',
    'd.ts': 'd',
  });

  const result = prioritizeWorkspaceFilesForAgent(files, 'c.ts', ['b.ts'], 3);

  assert.equal(result.length, 3);
  assert.equal(result[0]?.name, 'c.ts', 'active file must be first');
  assert.equal(result[1]?.name, 'b.ts', 'open file must come next');
  assert.ok(result.every((entry) => typeof entry.content === 'string'));
});

/* ───────────────────────── agent response parsing ───────────────────────── */

test('parseAgentFileEdits extracts fenced file blocks', () => {
  const response = [
    'Here is the change.',
    '',
    '<<<FILE: index.html>>>',
    '<h1>Hello</h1>',
    '<<<END_FILE>>>',
  ].join('\n');

  const { edits } = parseAgentFileEdits(response);

  assert.equal(edits.length, 1);
  assert.equal(edits[0]?.fileName, 'index.html');
  assert.equal(edits[0]?.content, '<h1>Hello</h1>');
});

test('parseAgentFileEdits rejects unsafe paths', () => {
  const response = [
    '<<<FILE: ../secrets.txt>>>',
    'hacked',
    '<<<END_FILE>>>',
  ].join('\n');

  const { edits } = parseAgentFileEdits(response);

  // Unsafe paths must never surface as applicable edits.
  assert.equal(
    edits.filter((edit) => edit.fileName.includes('..')).length,
    0,
  );
});

/* ───────────────────────── shell ───────────────────────── */

test('executeShellCommand reports workspace files and exit codes', () => {
  const files = makeFiles({ 'index.html': '<h1>hi</h1>', 'main.ts': 'x' });
  const secrets: SecretEntry[] = [];

  const listing = executeShellCommand('ls', { files, secrets });
  assert.equal(listing.exitCode, 0);
  assert.match(listing.stdout ?? '', /index\.html/);

  const failing = executeShellCommand('definitely-not-a-command', { files, secrets });
  assert.equal(failing.isError, true);
  assert.notEqual(failing.exitCode, 0);

  const empty = executeShellCommand('   ', { files, secrets });
  assert.equal(empty.exitCode, 0);
  assert.deepEqual(empty.output, []);
});

test('executeShellCommand refuses path traversal into host files', () => {
  const files = makeFiles({ 'index.html': '' });
  const result = executeShellCommand('cat ../../etc/passwd', {
    files,
    secrets: [],
  });

  assert.equal(result.isError, true);
  assert.doesNotMatch(result.stdout ?? '', /root:/);
});

/* ───────────────────────── command palette ───────────────────────── */

test('filterCommandItems matches label and description case-insensitively', () => {
  const items = [
    { label: 'Agent', description: 'Chat with the coding agent' },
    { label: 'index.html', description: 'HTML file' },
  ];

  assert.equal(filterCommandItems(items, '').length, 2);
  assert.equal(filterCommandItems(items, 'agent').length, 1);
  assert.equal(filterCommandItems(items, 'HTML').length, 1);
  assert.equal(filterCommandItems(items, 'zzz').length, 0);
});

/* ───────────────────────── secrets & publishing ───────────────────────── */

test('validateEnvVarKey enforces env-style keys', () => {
  assert.equal(validateEnvVarKey('DATABASE_URL').ok, true);
  assert.equal(validateEnvVarKey('_PRIVATE').ok, true);
  assert.equal(validateEnvVarKey('').ok, false);
  assert.equal(validateEnvVarKey('1LEADING').ok, false);
  // Spaces are normalized to underscores rather than rejected.
  const spaced = validateEnvVarKey('HAS SPACE');
  assert.equal(spaced.ok, true);
  if (spaced.ok) assert.equal(spaced.key, 'HAS_SPACE');
  assert.equal(validateEnvVarKey('HAS\u0000NUL').ok, false);
});

test('normalizeAndValidatePublishDomain normalizes and validates domains', () => {
  const ok = normalizeAndValidatePublishDomain('example.com');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.host, 'example.com');
    assert.match(ok.url, /^https:\/\/example\.com/);
  }

  assert.equal(normalizeAndValidatePublishDomain('').ok, false);
  assert.equal(normalizeAndValidatePublishDomain('has space.com').ok, false);
  assert.equal(normalizeAndValidatePublishDomain('ftp://example.com').ok, false);
  assert.equal(normalizeAndValidatePublishDomain('example.com/path').ok, false);

  const withScheme = normalizeAndValidatePublishDomain('https://Example.COM/');
  assert.equal(withScheme.ok, true);
  if (withScheme.ok) assert.equal(withScheme.host, 'example.com');
});

/* ───────────────────────── preview bundling ───────────────────────── */

test('bundleWebPreviewHtml embeds workspace assets as data URLs', () => {
  const files = makeFiles({
    'index.html': [
      '<!doctype html>',
      '<html>',
      '<head><link rel="stylesheet" href="styles.css" /></head>',
      '<body><h1>Preview</h1><script src="script.js"></script></body>',
      '</html>',
    ].join(''),
    'styles.css': 'h1 { color: red; }',
    'script.js': 'console.log("hi");',
  });

  const html = bundleWebPreviewHtml(files);

  // Every previewable asset is inlined so the iframe needs no network access.
  assert.match(html, /data:text\/css/, 'stylesheet should be embedded');
  assert.match(html, /data:text\/javascript/, 'script should be embedded');

  const css = Buffer.from('h1 { color: red; }').toString('base64');
  assert.ok(html.includes(css), 'stylesheet bytes should be base64-embedded');

  // The preview also gets its own console/error bridge for the IDE terminal.
  assert.match(html, /workspace-preview/);
});

test('bundleWebPreviewHtml does not produce a missing-document preview', () => {
  const html = bundleWebPreviewHtml(makeFiles({ 'app.ts': 'const x = 1;' }));

  assert.equal(typeof html, 'string');
  assert.ok(html.length > 0);
});

/* ───────────────────────── metrics ───────────────────────── */

test('computeWorkspaceMetrics counts files, lines and bytes', () => {
  const files = makeFiles({
    'a.txt': 'one\ntwo\nthree',
    'b.txt': 'four',
  });

  const metrics = computeWorkspaceMetrics(files);

  assert.equal(metrics.fileCount, 2);
  assert.equal(metrics.totalLines, 4);
  assert.equal(metrics.totalBytes, Buffer.byteLength('one\ntwo\nthree') + 4);
  assert.match(metrics.formattedSize, /^[\d.]+ (B|KiB)$/);
});
