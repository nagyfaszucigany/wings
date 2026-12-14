export type PaneType =
  | 'agent'
  | 'publishing'
  | 'preview'
  | 'secrets'
  | 'shell'
  | 'userSettings'
  | 'workflows'
  | 'readme'
  | 'codeEditor'
  | 'developer';

export interface WorkspaceFile {
  name: string;
  content: string;
  language: string;
  category: 'root' | 'packager';
  modifiedAt: number;
}

export interface SecretEntry {
  id: string;
  key: string;
  value: string;
  isConfig: boolean;
  updatedAt: number;
}

export interface WorkflowItem {
  id: string;
  name: string;
  command: string;
  description: string;
  lastRunAt?: number;
  lastStatus?: 'idle' | 'running' | 'success' | 'error';
  lastOutput?: string;
}

export interface AgentFileEdit {
  fileName: string;
  content: string;
  applied?: boolean;
  previousContent?: string;
  partial?: boolean;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  timestamp: number;
  fileEdits?: AgentFileEdit[];
}

export interface ChatSession {
  id: string;
  title: string;
  messages: AgentMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface OpenTab {
  id: string;
  pane: PaneType;
  title: string;
  fileName?: string;
  timestamp: number;
}

export type QuickActionId = 'secrets' | 'database' | 'auth' | 'newTab';

export interface UserSettingsState {
  agentPosition: 'leftSidebar' | 'rightSidebar';
  agentAudio: boolean;
  agentPush: boolean;
  autoPreview: boolean;
  forwardPorts: string;
  fontSize: number;
  indentSize: number;
  wordWrap: boolean;
  theme: 'Dark' | 'Light';
}

export interface DeploymentRecord {
  id: string;
  url: string;
  access: 'Public' | 'Private';
  deploymentType: 'Autoscale' | 'Reserved VM' | 'Static';
  publishedAt: number;
  buildCommand: string;
  runCommand: string;
  portMapping: string;
  status?: 'Live' | 'Superseded';
}

export interface SshKeyRecord {
  id: string;
  label: string;
  publicKey: string;
  privateKeyPem: string;
  createdAt: number;
}
