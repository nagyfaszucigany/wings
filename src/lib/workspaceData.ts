import type { PaneType, QuickActionId, SecretEntry, WorkflowItem, WorkspaceFile } from '../types/workspace';

export const PANE_TITLES: Record<PaneType, string> = {
  agent: 'Agent',
  publishing: 'Publishing',
  preview: 'Preview',
  secrets: 'Secrets',
  shell: 'Shell',
  userSettings: 'User Settings',
  workflows: 'Workflows',
  readme: 'README.md',
  codeEditor: 'Code Editor',
  developer: 'Developer',
};

export const PANE_DESCRIPTIONS: Record<PaneType, string> = {
  agent: 'Agent can make changes, review its work, and debug itself automatically.',
  publishing: 'Publish your app to make it available on the internet.',
  preview: 'Preview your app in the browser before publishing.',
  secrets: 'Store sensitive information like API keys and environment variables.',
  shell: 'Run shell commands in your workspace terminal.',
  userSettings: 'Configure your workspace and account settings.',
  workflows: 'Automate tasks with configurable workflows.',
  readme: 'View and edit your project README file.',
  codeEditor: 'Edit your source code files.',
  developer: 'Access debugging tools, monitor resources, and manage your development environment.',
};

export const AGENT_SUGGESTIONS = [
  ['Check my app for bugs', 'Make the preview interactive'],
  ['Explain the project files'],
  ['Improve styles.css dark palette', 'Add a contact form to index.html'],
];

export const QUICK_ACTIONS: { id: QuickActionId; label: string; color: string }[] = [
  { id: 'secrets', label: 'Secrets', color: '#f59e0b' },
  { id: 'database', label: 'Database', color: '#3b82f6' },
  { id: 'auth', label: 'Auth', color: '#22c55e' },
  { id: 'newTab', label: 'New Tab', color: '#795eff' },
];

const now = 1765319000000;

export const DEFAULT_FILES: Record<string, WorkspaceFile> = {
  'index.html': {
    name: 'index.html',
    language: 'HTML',
    category: 'root',
    modifiedAt: now,
    content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Workspace Starter App</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="card">
    <p class="kicker">Starter Application</p>
    <h1>Hello, Workspace</h1>
    <p class="subtitle">Edit index.html, styles.css, or script.js and press Run to see changes live.</p>
    <div class="actions">
      <button id="counter-btn" type="button">Clicks: 0</button>
      <button id="theme-btn" type="button" class="secondary">Toggle Accent</button>
    </div>
  </main>
  <script src="script.js"></script>
</body>
</html>`,
  },
  'styles.css': {
    name: 'styles.css',
    language: 'CSS',
    category: 'root',
    modifiedAt: now,
    content: `* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: #111318;
  color: #f3f4f6;
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  padding: 24px;
}

.card {
  max-width: 420px;
  width: 100%;
  background: #1a1d24;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 14px;
  padding: 28px;
}

.kicker {
  font-size: 12px;
  color: #9ca3af;
  margin-bottom: 8px;
}

h1 {
  font-size: 28px;
  font-weight: 600;
  margin-bottom: 10px;
}

.subtitle {
  font-size: 14px;
  line-height: 1.6;
  color: #9ca3af;
  margin-bottom: 20px;
}

.actions {
  display: flex;
  gap: 10px;
}

button {
  background: #795eff;
  color: #ffffff;
  border: none;
  border-radius: 8px;
  padding: 10px 16px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

button.secondary {
  background: rgba(255, 255, 255, 0.08);
}`,
  },
  'script.js': {
    name: 'script.js',
    language: 'JavaScript',
    category: 'root',
    modifiedAt: now,
    content: `document.addEventListener("DOMContentLoaded", () => {
  let count = 0;
  const counterBtn = document.getElementById("counter-btn");
  const themeBtn = document.getElementById("theme-btn");
  const heading = document.querySelector("h1");

  if (counterBtn) {
    counterBtn.addEventListener("click", () => {
      count += 1;
      counterBtn.textContent = "Clicks: " + count;
      console.log("Counter incremented to", count);
    });
  }

  if (themeBtn && heading) {
    let toggled = false;
    themeBtn.addEventListener("click", () => {
      toggled = !toggled;
      heading.style.color = toggled ? "#a694ff" : "#f3f4f6";
      console.log("Accent toggled:", toggled);
    });
  }
});`,
  },
  'README.md': {
    name: 'README.md',
    language: 'Markdown',
    category: 'root',
    modifiedAt: now,
    content: `# Workspace Starter App

This is a multi-language workspace starter project.

- Edit \`index.html\`, \`styles.css\`, or \`script.js\` and click **Run** to preview your web app live.
- Ask **Agent** to explain files, review code, or generate updates you can apply directly.
- Use **Shell** to inspect files, check environment variables, and run workspace commands.`,
  },
  'main.nim': {
    name: 'main.nim',
    language: 'Nim',
    category: 'root',
    modifiedAt: now,
    content: `proc greet(name: string): string =
  result = "Hello, " & name & "!"

echo greet("world")`,
  },
  'main.py': {
    name: 'main.py',
    language: 'Python',
    category: 'root',
    modifiedAt: now,
    content: `def fibonacci(n: int) -> list[int]:
    seq = [0, 1]
    while len(seq) < n:
        seq.append(seq[-1] + seq[-2])
    return seq[:n]

if __name__ == "__main__":
    print("Fibonacci:", fibonacci(8))`,
  },
  'main.ts': {
    name: 'main.ts',
    language: 'TypeScript',
    category: 'root',
    modifiedAt: now,
    content: `export interface ProjectStats {
  files: number;
  language: string;
}

export function summarize(stats: ProjectStats): string {
  return \`\${stats.files} files (\${stats.language})\`;
}

console.log(summarize({ files: 12, language: "TypeScript" }));`,
  },
  'main.go': {
    name: 'main.go',
    language: 'Go',
    category: 'root',
    modifiedAt: now,
    content: `package main

import "fmt"

func main() {
	fmt.Println("Workspace Go server ready on :8080")
}`,
  },
  'main.rs': {
    name: 'main.rs',
    language: 'Rust',
    category: 'root',
    modifiedAt: now,
    content: `fn main() {
    let target = "workspace";
    println!("Compiled Rust binary for {}", target);
}`,
  },
  'main.sh': {
    name: 'main.sh',
    language: 'Shell',
    category: 'root',
    modifiedAt: now,
    content: `#!/usr/bin/env bash
set -euo pipefail

echo "Running workspace checks..."
ls -la`,
  },
  'main.sql': {
    name: 'main.sql',
    language: 'SQL',
    category: 'root',
    modifiedAt: now,
    content: `CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

SELECT id, name FROM projects ORDER BY created_at DESC;`,
  },
  'main.yml': {
    name: 'main.yml',
    language: 'YAML',
    category: 'root',
    modifiedAt: now,
    content: `name: workspace-ci
on: [push]
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm install
      - run: npm run lint`,
  },
  'Dockerfile': {
    name: 'Dockerfile',
    language: 'Dockerfile',
    category: 'root',
    modifiedAt: now,
    content: `FROM node:22-alpine
WORKDIR /app
COPY . .
RUN npm install --omit=dev
EXPOSE 3000
CMD ["npx", "serve", "-s", ".", "-l", "3000"]`,
  },
  '.replit': {
    name: '.replit',
    language: 'TOML',
    category: 'root',
    modifiedAt: now,
    content: `run = "npx serve -s . -l 3000"
entrypoint = "index.html"

[deployment]
run = ["sh", "-c", "npx serve -s . -l 3000"]
deploymentTarget = "static"`,
  },
  'pyproject.toml': {
    name: 'pyproject.toml',
    language: 'TOML',
    category: 'packager',
    modifiedAt: now,
    content: `[project]
name = "workspace-app"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = []`,
  },
  'uv.lock': {
    name: 'uv.lock',
    language: 'TOML',
    category: 'packager',
    modifiedAt: now,
    content: `version = 1
requires-python = ">=3.12"`,
  },
};

export const DEFAULT_SECRETS: SecretEntry[] = [
  {
    id: 'sec-1',
    key: 'SESSION_SECRET',
    value: 'dev_session_9f8e7d6c5b4a',
    isConfig: false,
    updatedAt: now,
  },
  {
    id: 'cfg-1',
    key: 'APP_ENV',
    value: 'development',
    isConfig: true,
    updatedAt: now,
  },
];

export const DEFAULT_WORKFLOWS: WorkflowItem[] = [
  {
    id: 'wf-preview',
    name: 'Build & Run Preview',
    command: 'run',
    description: 'Bundles index.html, styles.css, and script.js into the live preview frame.',
    lastStatus: 'idle',
  },
  {
    id: 'wf-list',
    name: 'List Workspace Files',
    command: 'ls',
    description: 'Prints active workspace files and line counts to workflow logs.',
    lastStatus: 'idle',
  },
];
