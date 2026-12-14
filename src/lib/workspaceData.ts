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

export const DEFAULT_FILES: Record<string, WorkspaceFile> = {};

export const DEFAULT_SECRETS: SecretEntry[] = [];

export const DEFAULT_WORKFLOWS: WorkflowItem[] = [];
