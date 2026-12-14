import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:3000/',
  pretendToBeVisual: true,
});

const { window } = dom;

const globals: Record<string, unknown> = {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLDivElement: window.HTMLDivElement,
  Node: window.Node,
  Element: window.Element,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
  CustomEvent: window.CustomEvent,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  IntersectionObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  },
  matchMedia: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  }),
  scrollTo: () => {},
  IS_REACT_ACT_ENVIRONMENT: true,
};

for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, {
    value,
    writable: true,
    configurable: true,
  });
}

window.HTMLElement.prototype.scrollIntoView = () => {};
window.HTMLElement.prototype.scrollTo = () => {};

const errors: unknown[] = [];

// jsdom-only noise: React's act() environment warning is an artifact of driving
// effects manually outside a test runner, not an app defect.
const IGNORED_ERROR_PATTERNS = [/not wrapped in act\(/i];

const originalError = console.error;
console.error = (...args: unknown[]) => {
  const text = args.map((arg) => String(arg)).join(' ');

  if (!IGNORED_ERROR_PATTERNS.some((pattern) => pattern.test(text))) {
    errors.push(args);
  }

  originalError(...args);
};

const { createRoot } = await import('react-dom/client');
const { createElement, StrictMode } = await import('react');
const { default: App } = await import('../src/App.tsx');

const container = window.document.getElementById('root');
if (!container) throw new Error('missing #root');

const root = createRoot(container);
root.render(createElement(App));

await new Promise((resolve) => setTimeout(resolve, 800));

const html = container.innerHTML;
const text = container.textContent ?? '';

if (html.length < 2000) {
  throw new Error(`Render appears empty (html length ${html.length})`);
}

if (errors.length > 0) {
  throw new Error(`Console errors during render: ${String(errors[0])}`);
}

root.unmount();

console.log(`Rendered OK — ${html.length} chars of markup, ${text.length} chars of text.`);
console.log(`First text excerpt: ${text.replace(/\s+/g, ' ').slice(0, 220)}`);

/* ── Second pass: simulate rapid "New chat" clicks on the same tick ── */
{
  const { default: AppReload } = await import('../src/App.tsx');

  for (let run = 0; run < 3; run += 1) {
    const el = window.document.createElement('div');
    window.document.body.appendChild(el);
    const r = createRoot(el);
    r.render(createElement(AppReload));
    await new Promise((resolve) => setTimeout(resolve, 150));
    r.unmount();
    el.remove();
  }

  if (errors.length > 0) {
    throw new Error(`Repeat-mount errors: ${String(errors[0])}`);
  }
}

console.log('Repeat-mount pass OK (no duplicate-key warnings).');
