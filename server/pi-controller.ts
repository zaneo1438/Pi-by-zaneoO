import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import { WebSocket } from "ws";
import { MemoryStore } from "./memory-store.js";
import { NotebookStore, type SaveNotebookInput } from "./notebook-store.js";
import { PrivacyStore } from "./privacy-store.js";

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

// Google/Gemini is built into pi-ai and authenticates via GEMINI_API_KEY (or Pi's
// stored google credential). Only expose the explicitly whitelisted Gemini
// models; OpenAI/GPT models are removed from this UI entirely.
const GEMINI_PROVIDER = "google";
// 白名单精确 ID。
// 注意：内置目录（pi-ai 1.10.0）内没有 helium，`gemini-helium` 由
// ~/.pi/agent/models.json 为 google provider 补充定义（2026-12-18 发布，
// Input $1.50 / Output $7.50 per 1M tokens，官方 ID 为 gemini-helium，
// 不是 gemini-4-helium）。
const GEMINI_ALLOWED_MODEL_IDS = new Set([
  "gemini-3.8-flash",
  "gemini-4-neon",
  "gemini-helium",
]);
// 名称族放行：远程目录覆盖（pi.dev catalog）或后续版本若出现
// gemini-4-helium / gemini-helium-preview / 带日期后缀等变体也能匹配，
// 避免单一精确匹配漏掉模型。"helium" 同时覆盖 gemini-helium 与 gemini-4-helium。
const GEMINI_ALLOWED_MODEL_FAMILIES = [
  "gemini-3.8-flash",
  "gemini-4-neon",
  "helium",
];

// 已下线并从 UI 移除的模型 ID（DeepSeek V4 Pro，仅保留 DeepSeek V4.1 Flash）。
const REMOVED_MODEL_IDS = ["deepseek-v4-pro"];

function isRemovedModel(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  if (!normalized) return false;
  return REMOVED_MODEL_IDS.some((removed) => normalized.includes(removed));
}

function isGeminiAllowedModel(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  if (!normalized) return false;
  if (GEMINI_ALLOWED_MODEL_IDS.has(normalized)) return true;
  // 名称族匹配（含 helium 家族，如 gemini-helium / gemini-4-helium / -preview 等变体）。
  return GEMINI_ALLOWED_MODEL_FAMILIES.some((family) => normalized.includes(family));
}

function isOpenAiModel(provider: string, id: string): boolean {
  const p = provider.toLowerCase();
  const i = id.toLowerCase();
  if (p.includes("openai") || p.includes("chatgpt") || p.includes("codex")) return true;
  return /^(gpt-|chatgpt|o[134](?:-|$))/.test(i);
}

function isAllowedModel(model: { provider: string; id: string }): boolean {
  if (isOpenAiModel(model.provider, model.id)) return false;
  if (isRemovedModel(model.id)) return false;
  if (model.provider === GEMINI_PROVIDER) return isGeminiAllowedModel(model.id);
  return true;
}

interface PromptImage {
  data: string;
  mimeType: string;
}

type ClientMessage =
  | { type: "prompt"; text: string; behavior?: "steer" | "followUp"; images?: PromptImage[] }
  | { type: "abort" }
  | {
      type: "newSession";
      private?: boolean;
      password?: string;
      model?: { provider: string; id: string };
      thinkingLevel?: string;
      notebookId?: string | null;
    }
  | { type: "openSession"; path: string; password?: string }
  | { type: "deleteSession"; path: string }
  | { type: "listSessions" }
  | { type: "setModel"; provider: string; id: string }
  | { type: "cycleModel"; direction?: "forward" | "backward" }
  | { type: "setThinkingLevel"; level: string }
  | { type: "compact" }
  | { type: "setSessionName"; name: string }
  | { type: "setAutoCompaction"; enabled: boolean }
  | { type: "setAutoRetry"; enabled: boolean }
  | { type: "listMemory" }
  | { type: "saveMemory"; name: string; content: string }
  | { type: "deleteMemory"; name: string }
  | { type: "listNotebooks" }
  | { type: "selectNotebook"; notebookId: string | null }
  | { type: "saveNotebook"; notebook: SaveNotebookInput }
  | { type: "deleteNotebook"; id: string }
  | {
      type: "clipToNotebook";
      notebookId?: string;
      target: "scratchpad" | "source";
      title?: string;
      content: string;
    }
  | { type: "getState" };

interface OutMessage {
  type: string;
  [key: string]: unknown;
}

export interface SessionSummary {
  path: string;
  id: string;
  name?: string;
  firstMessage: string;
  messageCount: number;
  modified: number;
  created: number;
  isPrivate: boolean;
  notebookId?: string | null;
}

/**
 * Owns a single Pi `AgentSession` and bridges it to WebSocket clients.
 *
 * - Session persistence (memory) is handled by Pi's `SessionManager`
 *   (JSONL files under ~/.pi/agent/sessions/<cwd>/).
 * - Long-term memory is injected into the system prompt on every request via
 *   `DefaultResourceLoader.appendSystemPromptOverride`, reading Markdown files
 *   from the MemoryStore directory.
 */
export class PiController {
  private session?: AgentSession;
  private modelRuntime?: ModelRuntime;
  private registry?: ModelRegistry;
  private settingsManager?: SettingsManager;
  private resourceLoader?: DefaultResourceLoader;
  private lastLoaderPrivate: boolean | null = null;
  private lastLoaderNotebookSig: string | null = null;
  private activeNotebookId: string | null = null;
  private clients = new Set<WebSocket>();
  private cwd: string;
  private runningTools = new Set<string>();
  private snapshotTimer?: NodeJS.Timeout;
  private snapshotNeedsFull = true;
  private lastBroadcastSessionId: string | null = null;
  private lastBroadcastCommittedCount = -1;
  private contextUsageCache: Record<string, unknown> | null = null;
  private statsCache: Record<string, unknown> | null = null;
  private pendingMemoryReload = false;
  /** Whether the currently open session is a password-protected private session. */
  private currentPrivate = false;
  readonly memory: MemoryStore;
  readonly privacy: PrivacyStore;
  readonly notebooks: NotebookStore;

  constructor(cwd: string, memoryDir: string, privacyFile: string, notebooksDir?: string) {
    this.cwd = cwd;
    this.memory = new MemoryStore(memoryDir);
    this.privacy = new PrivacyStore(privacyFile);
    this.notebooks = new NotebookStore(
      notebooksDir ?? resolve(getAgentDir(), "notebooks"),
    );
  }

  get ready(): boolean {
    return this.session !== undefined;
  }

  /** Continue the most recent session (or create a new one). */
  async init(): Promise<void> {
    let recentPath: string | undefined;
    try {
      const sessions = await SessionManager.list(this.cwd);
      if (sessions.length > 0) {
        sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
        recentPath = sessions[0].path;
      }
    } catch {
      recentPath = undefined;
    }
    const isPrivate = recentPath ? this.privacy.isPrivate(recentPath) : false;
    this.activeNotebookId = this.notebooks.getSessionNotebook(recentPath);
    await this.createSession(
      recentPath ? SessionManager.open(recentPath) : SessionManager.create(this.cwd),
      isPrivate,
    );
  }

  private async createSession(
    manager: SessionManager,
    isPrivate: boolean,
    options?: {
      forceReloadResources?: boolean;
      model?: { provider: string; id: string };
      thinkingLevel?: string;
    },
  ): Promise<void> {
    if (this.session) {
      try {
        this.session.dispose();
      } catch {
        /* ignore */
      }
      this.session = undefined;
    }

    // Set before resource loading so the system-prompt override never leaks
    // long-term memory into a private session.
    this.currentPrivate = isPrivate;

    const agentDir = getAgentDir();
    const settingsManager =
      this.settingsManager ?? SettingsManager.create(this.cwd, agentDir);
    this.settingsManager = settingsManager;

    // Reuse DefaultResourceLoader across sessions; reload when first created,
    // privacy mode changed, active Gem Notebook changed, or memory was edited.
    let resourceLoader = this.resourceLoader;
    const notebookSig = this.notebooks.promptSignature(this.activeNotebookId);
    const needsReload =
      !resourceLoader ||
      options?.forceReloadResources === true ||
      this.lastLoaderPrivate !== isPrivate ||
      this.lastLoaderNotebookSig !== notebookSig;
    if (!resourceLoader) {
      resourceLoader = new DefaultResourceLoader({
        cwd: this.cwd,
        agentDir,
        settingsManager,
        appendSystemPromptOverride: (base) => {
          if (this.currentPrivate) return base;
          const extras: string[] = [];
          const memory = this.memory.combinedPromptSync();
          if (memory) extras.push(memory);
          const notebookPrompt = this.notebooks.buildPromptFragmentSync(
            this.activeNotebookId,
          );
          if (notebookPrompt) extras.push(notebookPrompt);
          return extras.length > 0 ? [...base, ...extras] : base;
        },
      });
      this.resourceLoader = resourceLoader;
    }
    if (needsReload) {
      await resourceLoader.reload();
      this.lastLoaderPrivate = isPrivate;
      this.lastLoaderNotebookSig = notebookSig;
    }

    // Reuse ModelRuntime + ModelRegistry across sessions to avoid re-scanning
    // auth/models and tearing down provider state on every new session.
    if (!this.modelRuntime) {
      this.modelRuntime = await ModelRuntime.create({
        authPath: resolve(agentDir, "auth.json"),
        modelsPath: resolve(agentDir, "models.json"),
      });
      this.registry = new ModelRegistry(this.modelRuntime);
    }

    let initialModel = undefined;
    if (options?.model) {
      const candidate = this.registry?.find(options.model.provider, options.model.id);
      if (candidate && this.isUsableModel(candidate)) {
        initialModel = candidate;
      }
    }

    const { session } = await createAgentSession({
      cwd: this.cwd,
      agentDir,
      sessionManager: manager,
      settingsManager,
      resourceLoader,
      modelRuntime: this.modelRuntime,
      ...(initialModel ? { model: initialModel } : {}),
      ...(options?.thinkingLevel
        ? { thinkingLevel: options.thinkingLevel as ThinkingLevel }
        : {}),
    });

    this.session = session;
    this.runningTools.clear();

    // 旧会话若停留在已移除的模型（OpenAI/GPT 或非白名单 Gemini）上，自动回退。
    const current = session.model;
    if (current && !this.isUsableModel(current)) {
      const fallback = this.pickFallbackModel();
      if (fallback) {
        try {
          await session.setModel(fallback);
        } catch {
          /* ignore: keep the session usable even if switching fails */
        }
      }
    }

    session.subscribe((event) => this.onEvent(event));

    this.broadcastSnapshot();
    void this.broadcastSessions();
  }

  private isGeminiConfigured(): boolean {
    return (
      Boolean(process.env.GEMINI_API_KEY?.trim()) ||
      Boolean(this.registry?.getProviderAuthStatus(GEMINI_PROVIDER)?.configured)
    );
  }

  private isUsableModel(model: { provider: string; id: string; input?: string[] }): boolean {
    if (!isAllowedModel(model)) return false;
    if (model.provider === GEMINI_PROVIDER) {
      if (!this.isGeminiConfigured()) return false;
      if (!Array.isArray(model.input) || !model.input.includes("image")) return false;
    }
    return true;
  }

  private getUsableModels() {
    return (this.registry?.getAvailable() ?? []).filter((m) => this.isUsableModel(m));
  }

  private pickFallbackModel() {
    const usable = this.getUsableModels();
    return (
      usable.find((m) => m.provider === "deepseek" && m.id === "deepseek-flash") ??
      usable.find((m) => m.provider === "deepseek") ??
      usable[0]
    );
  }

  /** Recreate the session in place (used after memory edits so the new memory loads). */
  private async rebuildSession(): Promise<void> {
    if (this.session?.isStreaming) {
      throw new Error("智能体工作时无法重载记忆。");
    }
    const currentFile = this.session?.sessionFile;
    const isPrivate = currentFile ? this.privacy.isPrivate(currentFile) : false;
    const manager = currentFile
      ? SessionManager.open(currentFile)
      : SessionManager.continueRecent(this.cwd);
    await this.createSession(manager, isPrivate, { forceReloadResources: true });
  }

  // ---------------------------------------------------------------- clients

  addClient(ws: WebSocket): void {
    this.clients.add(ws);
    this.sendSnapshot(ws);
    this.sendMemory(ws);
    this.sendNotebooks(ws);
    void this.sendSessions(ws);
  }

  removeClient(ws: WebSocket): void {
    this.clients.delete(ws);
  }

  /**
   * Resolve the DeepSeek API key (env var or Pi's stored credential) and query
   * the official balance endpoint server-side, so the key never reaches the browser.
   */
  async fetchDeepSeekBalance(): Promise<Record<string, unknown>> {
    let apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      try {
        apiKey = await this.registry?.getApiKeyForProvider("deepseek");
      } catch {
        apiKey = undefined;
      }
    }
    if (!apiKey) {
      throw new Error(
        "未找到 DeepSeek API Key（请设置环境变量 DEEPSEEK_API_KEY 或先在 Pi 中登录 DeepSeek）",
      );
    }

    const res = await fetch("https://api.deepseek.com/user/balance", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`DeepSeek 接口返回 ${res.status}：${text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error("DeepSeek 余额接口返回了无法解析的数据");
    }
  }

  async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    const session = this.session;
    if (!session) {
      this.send(ws, { type: "error", message: "会话尚未就绪。" });
      return;
    }

    try {
      switch (msg.type) {
        case "prompt": {
          const images = this.parsePromptImages(msg.images);
          this.assertModelSupportsImages(session, images.length);
          if (session.isStreaming) {
            const behavior = msg.behavior === "steer" ? "steer" : "followUp";
            const attachments = images.length > 0 ? images : undefined;
            if (behavior === "steer") await session.steer(msg.text, attachments);
            else await session.followUp(msg.text, attachments);
            this.notice("queue", "已排队（智能体仍在工作）。", "info");
          } else {
            await session.prompt(msg.text, images.length > 0 ? { images } : undefined);
          }
          break;
        }
        case "abort": {
          await session.abort();
          this.notice("abort", "已中止运行。", "warn");
          break;
        }
        case "newSession": {
          const isPrivate = msg.private === true;
          if (isPrivate) {
            const password = typeof msg.password === "string" ? msg.password : "";
            if (!password) throw new Error("请为隐私对话设置密码。");
            if (password.length < 4) throw new Error("密码至少 4 位。");
          }
          if (msg.notebookId !== undefined) {
            this.activeNotebookId =
              msg.notebookId && this.notebooks.get(msg.notebookId) ? msg.notebookId : null;
          }
          await this.createSession(SessionManager.create(this.cwd), isPrivate, {
            model: msg.model,
            thinkingLevel: msg.thinkingLevel,
          });
          if (this.session?.sessionFile) {
            this.notebooks.setSessionNotebook(
              this.session.sessionFile,
              this.activeNotebookId,
            );
            void this.broadcastSessions();
          }
          this.broadcastNotebooks();
          if (isPrivate) {
            const file = this.session?.sessionFile;
            if (!file) throw new Error("无法创建隐私会话（会话未持久化）。");
            this.privacy.setPrivate(file, String(msg.password));
            this.notice("privacy", "已创建隐私对话，打开时需要密码，且不会加载长期记忆。", "info");
            void this.broadcastSessions();
          }
          break;
        }
        case "openSession": {
          const isPrivate = this.privacy.isPrivate(msg.path);
          if (isPrivate) {
            const password = typeof msg.password === "string" ? msg.password : "";
            if (!this.privacy.verify(msg.path, password)) {
              throw new Error("密码错误，无法打开该隐私对话。");
            }
          }
          this.activeNotebookId = this.notebooks.getSessionNotebook(msg.path);
          await this.createSession(SessionManager.open(msg.path), isPrivate);
          this.broadcastNotebooks();
          break;
        }
        case "deleteSession": {
          const requestedPath = typeof msg.path === "string" ? msg.path : "";
          if (!requestedPath) throw new Error("缺少要删除的会话路径。");
          const allSessions = await SessionManager.list(this.cwd);
          const resolvedReq = resolve(requestedPath);
          const target = allSessions.find((item) => resolve(item.path) === resolvedReq);
          if (!target) throw new Error("未找到要删除的会话。");

          const isCurrent =
            Boolean(session.sessionFile) &&
            resolve(session.sessionFile!) === resolvedReq;
          if (isCurrent && (session.isStreaming || session.isCompacting)) {
            throw new Error("智能体正在工作中，请停止后再删除当前会话。");
          }

          if (isCurrent) {
            const remaining = allSessions
              .filter(
                (item) =>
                  resolve(item.path) !== resolvedReq && !this.privacy.isPrivate(item.path),
              )
              .sort((a, b) => b.modified.getTime() - a.modified.getTime());
            if (remaining.length > 0) {
              this.activeNotebookId = this.notebooks.getSessionNotebook(remaining[0].path);
              await this.createSession(SessionManager.open(remaining[0].path), false);
            } else {
              this.activeNotebookId = null;
              await this.createSession(SessionManager.create(this.cwd), false);
            }
          }

          this.privacy.removePrivate(target.path);
          this.notebooks.removeSessionLink(target.path);
          await unlink(target.path);
          this.notice("session", "会话已删除。", "info");
          this.broadcastNotebooks();
          void this.broadcastSessions();
          break;
        }
        case "listSessions": {
          void this.sendSessions(ws);
          break;
        }
        case "setModel": {
          const model = this.registry?.find(msg.provider, msg.id);
          // 已下线模型（如 deepseek-v4-pro）：不报错，直接回退到可用模型。
          if (isRemovedModel(msg.id)) {
            const fallback = this.pickFallbackModel();
            if (fallback) {
              await session.setModel(fallback);
              this.notice(
                "model",
                `模型 ${msg.id} 已移除，已自动切换到 ${fallback.name}。`,
                "warn",
              );
              break;
            }
          }
          if (!model) throw new Error(`未找到模型：${msg.provider}/${msg.id}`);
          if (!isAllowedModel(model)) {
            throw new Error(`该模型已停用：${msg.provider}/${msg.id}`);
          }
          await session.setModel(model);
          this.notice("model", `已切换到模型 ${model.name}`, "info");
          break;
        }
        case "cycleModel": {
          const usable = this.getUsableModels();
          if (usable.length === 0) {
            this.notice("model", "没有其他可用模型。", "warn");
            break;
          }
          const current = session.model;
          const currentIndex = current
            ? usable.findIndex((m) => m.provider === current.provider && m.id === current.id)
            : -1;
          const direction = msg.direction === "backward" ? -1 : 1;
          const nextIndex =
            currentIndex < 0
              ? direction > 0
                ? 0
                : usable.length - 1
              : (currentIndex + direction + usable.length) % usable.length;
          const next = usable[nextIndex];
          await session.setModel(next);
          this.notice("model", `模型：${next.name}`, "info");
          break;
        }
        case "setThinkingLevel": {
          session.setThinkingLevel(msg.level as ThinkingLevel);
          break;
        }
        case "compact": {
          this.notice("compaction", "正在压缩上下文…", "info");
          void session
            .compact()
            .then(() => this.notice("compaction", "压缩完成。", "info"))
            .catch((err: unknown) =>
              this.notice(
                "compaction",
                `压缩失败：${err instanceof Error ? err.message : String(err)}`,
                "error",
              ),
            );
          break;
        }
        case "setSessionName": {
          session.setSessionName(msg.name);
          break;
        }
        case "setAutoCompaction": {
          session.setAutoCompactionEnabled(msg.enabled);
          break;
        }
        case "setAutoRetry": {
          session.setAutoRetryEnabled(msg.enabled);
          break;
        }
        case "listMemory": {
          this.sendMemory(ws);
          break;
        }
        case "saveMemory": {
          this.memory.save(msg.name, msg.content);
          this.notice("memory", `记忆「${msg.name}」已保存。`, "info");
          this.broadcastMemory();
          this.pendingMemoryReload = true;
          this.scheduleMemoryReload();
          break;
        }
        case "deleteMemory": {
          this.memory.remove(msg.name);
          this.notice("memory", `记忆「${msg.name}」已删除。`, "info");
          this.broadcastMemory();
          this.pendingMemoryReload = true;
          this.scheduleMemoryReload();
          break;
        }
        case "listNotebooks": {
          this.sendNotebooks(ws);
          break;
        }
        case "selectNotebook": {
          const targetId =
            msg.notebookId && this.notebooks.get(msg.notebookId) ? msg.notebookId : null;
          this.activeNotebookId = targetId;
          if (session.sessionFile) {
            this.notebooks.setSessionNotebook(session.sessionFile, targetId);
            void this.broadcastSessions();
          }
          this.broadcastNotebooks();
          this.pendingMemoryReload = true;
          this.scheduleMemoryReload();
          break;
        }
        case "saveNotebook": {
          const saved = this.notebooks.save(msg.notebook);
          this.broadcastNotebooks();
          if (this.activeNotebookId === saved.id) {
            this.pendingMemoryReload = true;
            this.scheduleMemoryReload();
          }
          break;
        }
        case "deleteNotebook": {
          const wasActive = this.activeNotebookId === msg.id;
          this.notebooks.remove(msg.id);
          if (wasActive) {
            this.activeNotebookId = null;
            this.pendingMemoryReload = true;
            this.scheduleMemoryReload();
          }
          this.notice("notebook", "笔记本已删除。", "info");
          this.broadcastNotebooks();
          void this.broadcastSessions();
          break;
        }
        case "clipToNotebook": {
          let targetId = msg.notebookId ?? this.activeNotebookId;
          if (!targetId) {
            const first = this.notebooks.list()[0];
            if (first) {
              targetId = first.id;
              this.activeNotebookId = first.id;
              if (session.sessionFile) {
                this.notebooks.setSessionNotebook(session.sessionFile, first.id);
                void this.broadcastSessions();
              }
            } else {
              const created = this.notebooks.save({
                name: "随手摘录本",
                icon: "book",
                color: "terracotta",
                description: "从对话中一键收藏的重点笔记",
              });
              targetId = created.id;
              this.activeNotebookId = created.id;
              if (session.sessionFile) {
                this.notebooks.setSessionNotebook(session.sessionFile, created.id);
                void this.broadcastSessions();
              }
            }
          }
          const updated = this.notebooks.clip({
            notebookId: targetId,
            target: msg.target,
            title: msg.title,
            content: msg.content,
          });
          this.notice(
            "notebook",
            msg.target === "source"
              ? `已作为知识源存入「${updated.name}」`
              : `已摘录到「${updated.name}」手记`,
            "info",
          );
          this.broadcastNotebooks();
          if (this.activeNotebookId === updated.id) {
            this.pendingMemoryReload = true;
            this.scheduleMemoryReload();
          }
          break;
        }
        case "getState": {
          this.sendSnapshot(ws);
          this.sendMemory(ws);
          this.sendNotebooks(ws);
          void this.sendSessions(ws);
          break;
        }
        default:
          break;
      }
      this.scheduleSnapshot(true);
    } catch (err) {
      const model = session.model;
      const modelLabel = model ? `${model.provider}/${model.id}` : "未选择模型";
      console.error(`[pi-web-ui] 处理消息失败（type=${msg.type}, 模型=${modelLabel}）:`, err);
      if (err instanceof Error && err.stack) {
        console.error(err.stack);
      }
      this.send(ws, {
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Normalize image attachments sent from the browser into Pi's ImageContent shape.
   * Accepts raw base64 (preferred) or data URLs and rejects malformed/oversized input.
   */
  private parsePromptImages(
    images: PromptImage[] | undefined,
  ): Array<{ type: "image"; data: string; mimeType: string }> {
    if (images === undefined) return [];
    if (!Array.isArray(images)) throw new Error("图片参数格式无效。");
    if (images.length > 4) throw new Error("单条消息最多附带 4 张图片。");

    const allowedMime = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
    const result: Array<{ type: "image"; data: string; mimeType: string }> = [];

    for (const image of images) {
      if (!image || typeof image.data !== "string" || typeof image.mimeType !== "string") {
        throw new Error("图片附件缺少 data 或 mimeType。");
      }

      let mimeType = image.mimeType.trim().toLowerCase();
      let data = image.data.trim();

      // Be lenient if a client sends a data URL instead of raw base64.
      if (data.startsWith("data:")) {
        const match = /^data:([^;,]+);base64,(.*)$/s.exec(data);
        if (!match) throw new Error("图片 data URL 格式无效。");
        mimeType = match[1].trim().toLowerCase();
        data = match[2];
      }
      if (mimeType === "image/jpg") mimeType = "image/jpeg";
      if (!allowedMime.has(mimeType)) {
        throw new Error(`不支持的图片格式：${mimeType}（仅支持 JPEG / PNG / WebP / GIF）。`);
      }

      data = data.replace(/\s+/g, "");
      if (data.length === 0) throw new Error("图片数据为空。");
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        throw new Error("图片 base64 数据无效。");
      }
      // ~6 MB binary (8 MB base64). Pi also resizes according to the model's limits.
      if (data.length > 8 * 1024 * 1024) {
        throw new Error("图片过大（单张上限约 6MB），请降低分辨率后重试。");
      }

      result.push({ type: "image", data, mimeType });
    }

    return result;
  }

  /** Fail with a clear Chinese message before calling the provider if the model is text-only. */
  private assertModelSupportsImages(session: AgentSession, imageCount: number): void {
    if (imageCount === 0) return;
    const model = session.model;
    if (!model) throw new Error("尚未选择模型，无法发送图片。");
    if (!Array.isArray(model.input) || !model.input.includes("image")) {
      throw new Error(
        `当前模型「${model.name}」不支持图片输入，请切换到支持视觉的模型（如 DeepSeek V4.1 Flash）后再发送截图。`,
      );
    }
  }

  // ----------------------------------------------------------------- events

  private onEvent(event: AgentSessionEvent): void {
    switch (event.type) {
      case "message_end":
        this.logFailedAssistantMessage(event.message);
        break;
      case "tool_execution_start":
        this.runningTools.add(event.toolName);
        break;
      case "tool_execution_end":
        this.runningTools.delete(event.toolName);
        break;
      case "compaction_start":
        this.notice("compaction", `正在压缩上下文（${event.reason}）…`, "info");
        break;
      case "compaction_end":
        if (event.aborted) this.notice("compaction", "压缩已中止。", "warn");
        else if (event.errorMessage)
          this.notice("compaction", `压缩失败：${event.errorMessage}`, "error");
        else this.notice("compaction", "压缩完成。", "info");
        break;
      case "auto_retry_start":
        this.notice(
          "retry",
          `正在重试（第 ${event.attempt}/${event.maxAttempts} 次）…`,
          "warn",
        );
        break;
      case "auto_retry_end":
        if (!event.success) {
          console.error(
            `[pi-web-ui] 自动重试失败（attempt=${event.attempt}）: ${event.finalError ?? "未知错误"}`,
          );
          this.notice("retry", `重试失败：${event.finalError ?? "未知错误"}`, "error");
        }
        break;
      case "summarization_retry_attempt_start":
        this.notice("retry", "正在重试摘要生成…", "warn");
        break;
      default:
        break;
    }
    const eventType = String((event as { type?: string }).type ?? "");
    this.scheduleSnapshot(eventType !== "message_update");
  }

  /**
   * Log complete provider/model failure details for assistant messages. Error replies are
   * rendered as empty bubbles in the UI, so the terminal is the source of truth for the
   * raw provider error (including Gemini HTTP/SDK failures and empty-stop responses).
   */
  private logFailedAssistantMessage(rawMessage: unknown): void {
    const message = rawMessage as Record<string, unknown> | undefined;
    if (!message || message.role !== "assistant") return;

    const stopReason = typeof message.stopReason === "string" ? message.stopReason : "";
    const errorMessage = typeof message.errorMessage === "string" ? message.errorMessage : "";
    const content = Array.isArray(message.content) ? message.content : [];
    const isEmptyStop = stopReason === "stop" && content.length === 0;
    const isError = Boolean(errorMessage) || stopReason === "error";
    if (!isError && !isEmptyStop) return;

    const model = this.session?.model;
    const provider = String(model?.provider ?? message.provider ?? "");
    const modelId = String(model?.id ?? message.model ?? "");
    const tag = provider === GEMINI_PROVIDER ? "Gemini" : provider || "Model";
    const detail = {
      provider,
      modelId,
      modelName: model?.name,
      api: model?.api ?? message.api,
      baseUrl: model?.baseUrl,
      stopReason,
      rawStopReason: message.rawStopReason,
      errorMessage: message.errorMessage,
      diagnostics: message.diagnostics,
      usage: message.usage,
      content: message.content,
      responseModel: message.responseModel,
      responseId: message.responseId,
      timestamp: message.timestamp,
    };

    const reason = isEmptyStop ? "模型返回空回复（0 tokens / 空内容）" : "模型调用失败";
    console.error(
      `[pi-web-ui][${tag}] ${reason}${errorMessage ? `: ${errorMessage}` : ""}`,
    );
    try {
      console.error(JSON.stringify(detail, null, 2));
    } catch {
      console.error(detail);
    }
    if (rawMessage instanceof Error) {
      console.error(rawMessage.stack ?? rawMessage.message);
    }
  }

  /**
   * Reload the session so edited memory is picked up. When the agent is busy,
   * poll until it settles before recreating the session.
   */
  private scheduleMemoryReload(): void {
    if (!this.pendingMemoryReload) return;
    if (this.session?.isStreaming || this.session?.isCompacting) {
      setTimeout(() => this.scheduleMemoryReload(), 400);
      return;
    }
    this.pendingMemoryReload = false;
    void this.rebuildSession().catch((err: unknown) =>
      this.notice("memory", err instanceof Error ? err.message : String(err), "error"),
    );
  }

  private scheduleSnapshot(forceFull = false): void {
    if (forceFull) this.snapshotNeedsFull = true;
    if (this.snapshotTimer) return;
    // Throttle streaming text updates; keep discrete state changes snappy.
    const delay = this.session?.isStreaming && !this.snapshotNeedsFull ? 60 : 15;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined;
      const shouldSendFull = this.snapshotNeedsFull;
      this.snapshotNeedsFull = false;
      this.broadcastUpdate(shouldSendFull);
    }, delay);
  }

  private getCommittedMessageCount(s: AgentSession): number {
    const msgs = s.messages;
    if (msgs.length === 0) return 0;
    const last = msgs[msgs.length - 1] as unknown as Record<string, unknown> | undefined;
    if (last && last.role === "assistant" && last.stopReason === "pending") {
      return msgs.length - 1;
    }
    return msgs.length;
  }

  private buildStreamPatch(): OutMessage | null {
    const s = this.session;
    if (!s) return null;
    const streaming = s.state.streamingMessage as Record<string, unknown> | undefined;
    return {
      type: "stream_patch",
      sessionId: s.sessionId,
      baseMessageCount: this.getCommittedMessageCount(s),
      streamingMessage: streaming ?? null,
      isStreaming: s.isStreaming,
      isIdle: s.isIdle,
      isCompacting: s.isCompacting,
      isRetrying: s.isRetrying,
      runningTools: [...this.runningTools],
      pendingSteering: s.getSteeringMessages(),
      pendingFollowUp: s.getFollowUpMessages(),
    };
  }

  private broadcastUpdate(forceFull: boolean): void {
    const s = this.session;
    if (!s) return;
    const committedCount = this.getCommittedMessageCount(s);
    const canPatch =
      !forceFull &&
      s.isStreaming &&
      this.lastBroadcastSessionId === s.sessionId &&
      this.lastBroadcastCommittedCount === committedCount;

    if (canPatch) {
      const patch = this.buildStreamPatch();
      if (patch) {
        this.broadcast(patch);
        return;
      }
    }

    this.broadcastSnapshot();
  }

  // --------------------------------------------------------------- snapshot

  private refreshCaches(): void {
    const s = this.session;
    if (!s || s.isStreaming) return;
    try {
      const usage = s.getContextUsage();
      this.contextUsageCache = usage
        ? {
            tokens: usage.tokens,
            contextWindow: usage.contextWindow,
            percent: usage.percent,
          }
        : null;
      const stats = s.getSessionStats();
      this.statsCache = {
        totalMessages: stats.totalMessages,
        userMessages: stats.userMessages,
        assistantMessages: stats.assistantMessages,
        toolCalls: stats.toolCalls,
        tokens: {
          input: stats.tokens.input,
          output: stats.tokens.output,
          total: stats.tokens.total,
        },
        cost: stats.cost,
      };
    } catch {
      /* ignore */
    }
  }

  private buildSnapshot(): OutMessage | null {
    const s = this.session;
    if (!s) return null;

    if (!s.isStreaming) this.refreshCaches();

    // The transcript plus the in-flight partial assistant message, if any.
    const messages: unknown[] = [...s.messages];
    const streaming = s.state.streamingMessage as Record<string, unknown> | undefined;
    if (streaming) {
      const last = messages[messages.length - 1] as Record<string, unknown> | undefined;
      if (last && last.role === "assistant" && last.stopReason === "pending") {
        messages[messages.length - 1] = streaming;
      } else {
        messages.push(streaming);
      }
    }

    const model = s.model;
    const modelInfo = (m: { provider: string; id: string; name: string; input?: string[] }) => ({
      provider: String(m.provider),
      id: m.id,
      name: m.name,
      input: m.input ?? [],
      supportsImage: Array.isArray(m.input) && m.input.includes("image"),
    });
    const usable = this.getUsableModels();
    const nonGeminiModels = usable.filter((m) => m.provider !== GEMINI_PROVIDER);
    const geminiModels = usable.filter((m) => m.provider === GEMINI_PROVIDER);
    const models = [...nonGeminiModels, ...geminiModels].map((m) => modelInfo(m));

    return {
      type: "snapshot",
      sessionId: s.sessionId,
      sessionFile: s.sessionFile,
      sessionName: s.sessionName,
      cwd: this.cwd,
      isPrivate: this.currentPrivate,
      activeNotebookId: this.activeNotebookId,
      model: model
        ? modelInfo(model)
        : null,
      thinkingLevel: s.thinkingLevel,
      availableThinkingLevels: s.getAvailableThinkingLevels(),
      models,
      isStreaming: s.isStreaming,
      isIdle: s.isIdle,
      isCompacting: s.isCompacting,
      isRetrying: s.isRetrying,
      autoCompaction: s.autoCompactionEnabled,
      autoRetry: s.autoRetryEnabled,
      tools: s.getActiveToolNames(),
      runningTools: [...this.runningTools],
      pendingSteering: s.getSteeringMessages(),
      pendingFollowUp: s.getFollowUpMessages(),
      contextUsage: this.contextUsageCache,
      stats: this.statsCache,
      messages,
    };
  }

  private send(ws: WebSocket, obj: OutMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  private broadcast(obj: OutMessage): void {
    const data = JSON.stringify(obj);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  }

  private sendSnapshot(ws: WebSocket): void {
    const snapshot = this.buildSnapshot();
    if (snapshot) this.send(ws, snapshot);
  }

  private broadcastSnapshot(): void {
    const s = this.session;
    const snapshot = this.buildSnapshot();
    if (s && snapshot) {
      this.lastBroadcastSessionId = s.sessionId;
      this.lastBroadcastCommittedCount = this.getCommittedMessageCount(s);
      this.broadcast(snapshot);
    }
  }

  private notice(kind: string, text: string, level: "info" | "warn" | "error"): void {
    this.broadcast({ type: "notice", kind, text, level, at: Date.now() });
  }

  private sendMemory(ws: WebSocket): void {
    this.send(ws, { type: "memory", entries: this.memory.list() });
  }

  private broadcastMemory(): void {
    this.broadcast({ type: "memory", entries: this.memory.list() });
  }

  private sendNotebooks(ws: WebSocket): void {
    this.send(ws, {
      type: "notebooks",
      notebooks: this.notebooks.list(),
      activeNotebookId: this.activeNotebookId,
    });
  }

  private broadcastNotebooks(): void {
    this.broadcast({
      type: "notebooks",
      notebooks: this.notebooks.list(),
      activeNotebookId: this.activeNotebookId,
    });
  }

  private async sendSessions(ws: WebSocket): Promise<void> {
    try {
      const sessions = await SessionManager.list(this.cwd);
      this.send(ws, {
        type: "sessions",
        sessions: sessions.map((s) =>
          toSessionSummary(
            s,
            this.privacy.isPrivate(s.path),
            this.notebooks.getSessionNotebook(s.path),
          ),
        ),
      });
    } catch (err) {
      this.send(ws, {
        type: "error",
        message: `列出会话失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private async broadcastSessions(): Promise<void> {
    try {
      const sessions = await SessionManager.list(this.cwd);
      this.broadcast({
        type: "sessions",
        sessions: sessions.map((s) =>
          toSessionSummary(
            s,
            this.privacy.isPrivate(s.path),
            this.notebooks.getSessionNotebook(s.path),
          ),
        ),
      });
    } catch {
      /* ignore */
    }
  }
}

function toSessionSummary(
  info: {
    path: string;
    id: string;
    name?: string;
    firstMessage: string;
    messageCount: number;
    created: Date;
    modified: Date;
  },
  isPrivate: boolean,
  notebookId: string | null,
): SessionSummary {
  return {
    path: info.path,
    id: info.id,
    name: info.name,
    firstMessage: info.firstMessage,
    messageCount: info.messageCount,
    created: info.created.getTime(),
    modified: info.modified.getTime(),
    isPrivate,
    notebookId,
  };
}

