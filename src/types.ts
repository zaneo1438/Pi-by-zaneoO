export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  input?: string[];
  supportsImage?: boolean;
}

export interface PromptImage {
  data: string;
  mimeType: string;
}

export interface SessionSummary {
  path: string;
  id: string;
  name?: string;
  firstMessage: string;
  messageCount: number;
  created: number;
  modified: number;
  isPrivate?: boolean;
  notebookId?: string | null;
}

export type NotebookIcon = "book" | "flask" | "sparkles" | "code" | "layers";
export type NotebookColor = "terracotta" | "sage" | "amber" | "slate" | "plum";

export interface NotebookSource {
  id: string;
  title: string;
  content: string;
  enabled: boolean;
  updatedAt: number;
}

export interface Notebook {
  id: string;
  name: string;
  icon: NotebookIcon;
  color: NotebookColor;
  description: string;
  instructions: string;
  sources: NotebookSource[];
  scratchpad: string;
  createdAt: number;
  updatedAt: number;
}

export interface Notice {
  id: string;
  kind: string;
  text: string;
  level: "info" | "warn" | "error";
  at: number;
}

export interface ContextUsage {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface SessionStats {
  totalMessages: number;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  tokens: { input: number; output: number; total: number };
  cost: number;
}

export interface MemoryEntry {
  name: string;
  fileName: string;
  content: string;
  size: number;
  modified: number;
}

export interface Snapshot {
  type: "snapshot";
  sessionId: string;
  sessionFile?: string;
  sessionName?: string;
  cwd: string;
  isPrivate: boolean;
  activeNotebookId?: string | null;
  model: ModelInfo | null;
  thinkingLevel: string;
  availableThinkingLevels: string[];
  models: ModelInfo[];
  isStreaming: boolean;
  isIdle: boolean;
  isCompacting: boolean;
  isRetrying: boolean;
  autoCompaction: boolean;
  autoRetry: boolean;
  tools: string[];
  runningTools: string[];
  pendingSteering: string[];
  pendingFollowUp: string[];
  contextUsage: ContextUsage | null;
  stats: SessionStats | null;
  messages: AgentMessage[];
}

// ------------------------------------------------------------------ messages

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; redacted?: boolean }
  | { type: "image"; data: string; mimeType: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

export interface AgentMessage {
  role: string;
  content?: string | ContentBlock[];
  timestamp?: number;
  // assistant
  model?: string;
  provider?: string;
  stopReason?: string;
  usage?: Usage;
  // toolResult
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  // bashExecution
  command?: string;
  output?: string;
  exitCode?: number;
  // branchSummary / compactionSummary
  summary?: string;
  // custom
  customType?: string;
  display?: boolean;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens: number;
  cost?: { total: number };
}

export interface StreamPatch {
  type: "stream_patch";
  sessionId: string;
  baseMessageCount: number;
  streamingMessage: AgentMessage | null;
  isStreaming: boolean;
  isIdle: boolean;
  isCompacting: boolean;
  isRetrying: boolean;
  runningTools: string[];
  pendingSteering: string[];
  pendingFollowUp: string[];
}

export type ConnectionState = "connecting" | "connected" | "disconnected";
