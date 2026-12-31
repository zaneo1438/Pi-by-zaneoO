import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePi, type ClientCommand } from "./usePi";
import type { AgentMessage, PromptImage } from "./types";
import { Sidebar } from "./components/Sidebar";
import { Header } from "./components/Header";
import { ChatView } from "./components/ChatView";
import { Composer, type ExternalDraft } from "./components/Composer";
import { MemoryPanel } from "./components/MemoryPanel";
import { NotebookDrawer, type SaveNotebookPayload } from "./components/NotebookDrawer";
import { PiJumpGame } from "./components/PiJumpGame";
import { CommandPalette } from "./components/CommandPalette";
import { CompletionToast, type CompletionToastData } from "./components/CompletionToast";
import { IconAlertCircle, IconInfo, IconX } from "./components/Icons";
import {
  playCompletionSound,
  playErrorSound,
  unlockCompletionSound,
} from "./completionSound";
import {
  applyChatFontSize,
  loadChatFontSize,
  normalizeChatFontSize,
  saveChatFontSize,
} from "./chatFontSize";
import { pickFallbackModel } from "./modelCatalog";
import { applyTheme, loadTheme, saveTheme, type ThemeMode } from "./theme";
import { exportSessionAsMarkdown } from "./exportMarkdown";

const DESKTOP_NOTIFY_KEY = "pi-web-ui:desktop-notify";
const SOUND_ENABLED_KEY = "pi-web-ui:completion-sound";
const LAST_MODEL_KEY = "pi-web-ui:last-model";

interface StoredModel {
  provider: string;
  id: string;
}

function loadLastModel(): StoredModel | null {
  try {
    const raw = window.localStorage.getItem(LAST_MODEL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredModel> | null;
    if (parsed && typeof parsed.provider === "string" && typeof parsed.id === "string") {
      return { provider: parsed.provider, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function saveLastModel(model: StoredModel): void {
  try {
    window.localStorage.setItem(LAST_MODEL_KEY, JSON.stringify(model));
  } catch {
    /* ignore storage failures */
  }
}

const WORKING_TITLE = "⏳ 工作中... - Pi";
const DONE_TITLE = "✅ 已完成 - Pi";
const ERROR_TITLE = "❌ 出错 - Pi";

function loadDesktopNotifyEnabled(): boolean {
  try {
    if (window.localStorage.getItem(DESKTOP_NOTIFY_KEY) !== "true") return false;
    return typeof Notification !== "undefined" && Notification.permission === "granted";
  } catch {
    return false;
  }
}

function loadSoundEnabled(): boolean {
  try {
    const stored = window.localStorage.getItem(SOUND_ENABLED_KEY);
    return stored === null ? true : stored !== "false";
  } catch {
    return true;
  }
}

function setDocumentTitle(title: string): void {
  if (typeof document !== "undefined" && document.title !== title) {
    document.title = title;
  }
}

function summarizeText(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength)}…`
    : normalized;
}

function extractMessageText(content: AgentMessage["content"]): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .map((block) => (block.type === "text" ? block.text : ""))
    .filter(Boolean)
    .join("\n");
}

function getLastAssistantMessage(messages: AgentMessage[]): AgentMessage | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === "user") break;
    if (message.role === "assistant") return message;
  }
  return null;
}

function getTurnReplyPreview(messages: AgentMessage[]): string {
  const assistant = getLastAssistantMessage(messages);
  if (!assistant) return "";
  return summarizeText(extractMessageText(assistant.content), 50);
}

function getTurnErrorReason(messages: AgentMessage[]): string | null {
  const assistant = getLastAssistantMessage(messages);
  if (!assistant) return null;

  const errorMessage = (assistant as { errorMessage?: unknown }).errorMessage;
  if (typeof errorMessage === "string" && errorMessage.trim()) {
    return errorMessage.trim();
  }
  if (assistant.stopReason === "error") return "模型调用失败";

  const text = extractMessageText(assistant.content).trim();
  const hasNonText = Array.isArray(assistant.content)
    ? assistant.content.some((block) => block.type !== "text" && block.type !== "thinking")
    : false;
  if (assistant.stopReason === "stop" && !text && !hasNonText) {
    return "模型返回空回复";
  }
  return null;
}

function buildTaskNotificationBody(
  modelName: string,
  summary: string,
  isError: boolean,
): string {
  if (isError) {
    const reason = summarizeText(summary, 100) || "任务执行出错";
    return `模型：${modelName}｜${reason}`;
  }
  const reply = summarizeText(summary, 50) || "回复已完成";
  return `模型：${modelName}｜${reply}`;
}

function showSystemTaskNotification(kind: "success" | "error", body: string): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const notification = new Notification(
      kind === "error" ? "Pi · 任务出错" : "Pi · 任务完成",
      {
        body,
        tag: "pi-web-ui-task-status",
        silent: true,
      },
    );
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        /* ignore focus failures */
      }
      notification.close();
    };
  } catch {
    /* notifications are best-effort */
  }
}

export default function App() {
  const {
    snapshot,
    sessions,
    memory,
    notebooks,
    activeNotebookId,
    notices,
    connection,
    send,
    dismissNotice,
    pushNotice,
  } = usePi();
  const [showMemory, setShowMemory] = useState(false);
  const [showNotebookDrawer, setShowNotebookDrawer] = useState(false);
  const [showJumpGame, setShowJumpGame] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [desktopNotifyEnabled, setDesktopNotifyEnabled] = useState(
    loadDesktopNotifyEnabled,
  );
  const [soundEnabled, setSoundEnabled] = useState(loadSoundEnabled);
  const [chatFontSize, setChatFontSize] = useState(loadChatFontSize);
  const [theme, setTheme] = useState<ThemeMode>(loadTheme);
  const [completionToast, setCompletionToast] = useState<CompletionToastData | null>(null);
  const [externalDraft, setExternalDraft] = useState<ExternalDraft | null>(null);

  const wasStreamingRef = useRef(false);
  const snapshotSeenRef = useRef(false);
  const streamingRef = useRef(false);
  const toastIdRef = useRef(0);
  const draftSeqRef = useRef(0);
  const turnStartedAtRef = useRef(0);
  const turnErrorNoticeRef = useRef<string | null>(null);
  const desktopNotifyRef = useRef(desktopNotifyEnabled);
  const soundEnabledRef = useRef(soundEnabled);
  const lastModelRef = useRef<StoredModel | null>(loadLastModel());
  const originalTitleRef = useRef("Pi");
  const titleAlertRef = useRef(false);
  const noticeTimersRef = useRef<Map<string, number>>(new Map());

  const activeNotebook = useMemo(
    () => notebooks.find((n) => n.id === activeNotebookId) ?? null,
    [notebooks, activeNotebookId],
  );

  useEffect(() => {
    desktopNotifyRef.current = desktopNotifyEnabled;
  }, [desktopNotifyEnabled]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useLayoutEffect(() => {
    applyChatFontSize(chatFontSize);
    saveChatFontSize(chatFontSize);
  }, [chatFontSize]);

  useLayoutEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    originalTitleRef.current = document.title || "Pi";
  }, []);

  // 全局键盘快捷键：Ctrl+K 快捷指令面板、Ctrl+J 打开/收起 Gem 笔记本工作台
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setShowNotebookDrawer((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSend = useCallback(
    (text: string, images?: PromptImage[], behavior?: "steer" | "followUp"): boolean => {
      unlockCompletionSound();
      const payload: ClientCommand = { type: "prompt", text };
      if (images && images.length > 0) payload.images = images;
      if (behavior) payload.behavior = behavior;
      return send(payload);
    },
    [send],
  );

  const handlePickPrompt = useCallback((prompt: string) => {
    draftSeqRef.current += 1;
    setExternalDraft({ id: draftSeqRef.current, text: prompt });
  }, []);

  const handleQuoteSelection = useCallback((selectedText: string) => {
    const quoted = selectedText
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    draftSeqRef.current += 1;
    setExternalDraft({
      id: draftSeqRef.current,
      text: `${quoted}\n\n针对上面这段内容，我想进一步请教：`,
      append: true,
    });
  }, []);

  const handleClipText = useCallback(
    (content: string, target: "scratchpad" | "source") => {
      send({
        type: "clipToNotebook",
        notebookId: activeNotebookId ?? undefined,
        target,
        content,
      });
    },
    [activeNotebookId, send],
  );

  const handleSelectNotebook = useCallback(
    (notebookId: string | null) => {
      send({ type: "selectNotebook", notebookId });
    },
    [send],
  );

  const handleSaveNotebook = useCallback(
    (notebook: SaveNotebookPayload) => {
      send({ type: "saveNotebook", notebook });
    },
    [send],
  );

  const handleDeleteNotebook = useCallback(
    (id: string) => {
      send({ type: "deleteNotebook", id });
    },
    [send],
  );

  const handleToggleNotebookDrawer = useCallback(
    () => setShowNotebookDrawer((v) => !v),
    [],
  );

  const handleExportMarkdown = useCallback(() => {
    if (!snapshot || snapshot.messages.length === 0) {
      pushNotice("当前对话还没有可导出的消息。", "warn");
      return;
    }
    exportSessionAsMarkdown(snapshot, activeNotebook?.name);
    pushNotice("对话已导出为 Markdown 文件。", "info");
  }, [snapshot, activeNotebook?.name, pushNotice]);

  const handleChatFontSizeChange = useCallback((px: number) => {
    setChatFontSize(normalizeChatFontSize(px));
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const handleToggleSound = useCallback(() => {
    const next = !soundEnabledRef.current;
    soundEnabledRef.current = next;
    setSoundEnabled(next);
    try {
      window.localStorage.setItem(SOUND_ENABLED_KEY, String(next));
    } catch {
      /* ignore storage failures */
    }
    if (next) unlockCompletionSound();
  }, []);

  const handleToggleDesktopNotify = useCallback(async () => {
    if (desktopNotifyRef.current) {
      desktopNotifyRef.current = false;
      setDesktopNotifyEnabled(false);
      try {
        window.localStorage.setItem(DESKTOP_NOTIFY_KEY, "false");
      } catch {
        /* ignore storage failures */
      }
      pushNotice("桌面通知已关闭。", "info");
      return;
    }

    if (typeof Notification === "undefined") {
      pushNotice("当前浏览器不支持桌面通知。", "warn");
      return;
    }

    if (Notification.permission === "denied") {
      pushNotice("桌面通知权限已被拒绝，请在浏览器网站设置中允许后重试。", "error");
      return;
    }

    let permission: NotificationPermission = Notification.permission;
    if (permission !== "granted") {
      try {
        permission = await Notification.requestPermission();
      } catch {
        permission = "denied";
      }
    }

    if (permission === "granted") {
      desktopNotifyRef.current = true;
      setDesktopNotifyEnabled(true);
      try {
        window.localStorage.setItem(DESKTOP_NOTIFY_KEY, "true");
      } catch {
        /* ignore storage failures */
      }
      pushNotice("桌面通知已开启。", "info");
    } else {
      desktopNotifyRef.current = false;
      setDesktopNotifyEnabled(false);
      try {
        window.localStorage.setItem(DESKTOP_NOTIFY_KEY, "false");
      } catch {
        /* ignore storage failures */
      }
      pushNotice("未获得桌面通知权限，桌面通知未开启。", "warn");
    }
  }, [pushNotice]);

  const handleCloseCompletionToast = useCallback(() => setCompletionToast(null), []);
  const handleCloseMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);
  const handleOpenMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const handleOpenMemory = useCallback(() => setShowMemory(true), []);
  const handleToggleGame = useCallback(() => setShowJumpGame((v) => !v), []);
  const handleOpenGame = useCallback(() => setShowJumpGame(true), []);
  const handleOpenPalette = useCallback(() => setShowPalette(true), []);

  useEffect(() => {
    const streaming = snapshot?.isStreaming ?? false;
    const hadSnapshot = snapshotSeenRef.current;
    const wasStreaming = wasStreamingRef.current;
    if (snapshot) snapshotSeenRef.current = true;
    streamingRef.current = streaming;

    if (!snapshot) {
      wasStreamingRef.current = streaming;
      return;
    }

    if (!hadSnapshot) {
      wasStreamingRef.current = streaming;
      if (streaming) {
        turnStartedAtRef.current = Date.now();
        turnErrorNoticeRef.current = null;
        titleAlertRef.current = false;
        setDocumentTitle(WORKING_TITLE);
      }
      return;
    }

    if (!wasStreaming && streaming) {
      turnStartedAtRef.current = Date.now();
      turnErrorNoticeRef.current = null;
      titleAlertRef.current = false;
      setDocumentTitle(WORKING_TITLE);
      wasStreamingRef.current = true;
      return;
    }

    if (wasStreaming && !streaming) {
      const startedAt = turnStartedAtRef.current;
      const durationSec =
        startedAt > 0 ? Math.max(0, (Date.now() - startedAt) / 1000) : undefined;
      const errorReason =
        turnErrorNoticeRef.current ?? getTurnErrorReason(snapshot.messages);
      const isError = Boolean(errorReason);
      const modelName = snapshot.model?.name || "Pi";
      const replyPreview = getTurnReplyPreview(snapshot.messages);

      if (soundEnabledRef.current) {
        if (isError) playErrorSound();
        else playCompletionSound();
      }

      toastIdRef.current += 1;
      setCompletionToast({
        id: toastIdRef.current,
        kind: isError ? "error" : "success",
        title: isError ? "任务出错" : "回复已完成",
        message: isError
          ? summarizeText(errorReason ?? "任务执行出错", 180)
          : `${modelName}：${summarizeText(replyPreview, 60) || "已完成回复"}`,
        durationSec,
      });

      const background =
        typeof document !== "undefined" &&
        (document.hidden || !document.hasFocus());

      if (background) {
        titleAlertRef.current = true;
        setDocumentTitle(isError ? ERROR_TITLE : DONE_TITLE);
        if (desktopNotifyRef.current) {
          showSystemTaskNotification(
            isError ? "error" : "success",
            buildTaskNotificationBody(
              modelName,
              isError ? errorReason ?? "" : replyPreview,
              isError,
            ),
          );
        }
      } else {
        titleAlertRef.current = false;
        setDocumentTitle(originalTitleRef.current);
      }

      turnStartedAtRef.current = 0;
      turnErrorNoticeRef.current = null;
      wasStreamingRef.current = false;
      return;
    }

    wasStreamingRef.current = streaming;
  }, [snapshot]);

  useEffect(() => {
    if (!snapshot?.isStreaming) return;
    const startedAt = turnStartedAtRef.current;
    if (startedAt === 0) return;
    for (let i = notices.length - 1; i >= 0; i -= 1) {
      const notice = notices[i];
      if (notice.at < startedAt) break;
      if (notice.kind === "client") continue;
      const retryFailed = notice.level === "warn" && notice.text.includes("失败");
      if (notice.level === "error" || retryFailed) {
        turnErrorNoticeRef.current = notice.text;
        break;
      }
    }
  }, [notices, snapshot?.isStreaming]);

  useEffect(() => {
    const restoreOnReturn = () => {
      if (document.hidden) return;
      titleAlertRef.current = false;
      setDocumentTitle(originalTitleRef.current);
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (streamingRef.current) {
          titleAlertRef.current = false;
          setDocumentTitle(WORKING_TITLE);
        }
        return;
      }
      restoreOnReturn();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", restoreOnReturn);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", restoreOnReturn);
    };
  }, []);

  useEffect(() => {
    if (!completionToast) return;
    if (completionToast.kind === "error") return;
    const id = completionToast.id;
    const timer = window.setTimeout(() => {
      setCompletionToast((current) => (current && current.id === id ? null : current));
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [completionToast]);

  useEffect(() => {
    const timers = noticeTimersRef.current;
    for (const notice of notices) {
      if (notice.level === "error") continue;
      if (timers.has(notice.id)) continue;
      const delay = notice.level === "warn" ? 8000 : 5000;
      const timer = window.setTimeout(() => {
        timers.delete(notice.id);
        dismissNotice(notice.id);
      }, delay);
      timers.set(notice.id, timer);
    }
    for (const [id, timer] of timers) {
      if (!notices.some((notice) => notice.id === id)) {
        window.clearTimeout(timer);
        timers.delete(id);
      }
    }
  }, [notices, dismissNotice]);

  useEffect(() => {
    return () => {
      for (const timer of noticeTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      noticeTimersRef.current.clear();
    };
  }, []);

  const handleAbort = useCallback(() => {
    send({ type: "abort" });
  }, [send]);

  const handleNewSession = useCallback(() => {
    const currentModel = snapshot?.model ?? lastModelRef.current;
    const payload: ClientCommand = {
      type: "newSession",
      notebookId: activeNotebookId,
    };
    if (currentModel) {
      payload.model = { provider: currentModel.provider, id: currentModel.id };
    }
    if (snapshot?.thinkingLevel) {
      payload.thinkingLevel = snapshot.thinkingLevel;
    }
    send(payload);
  }, [snapshot?.model, snapshot?.thinkingLevel, activeNotebookId, send]);

  const handleOpenSession = useCallback(
    (path: string) => {
      send({ type: "openSession", path });
    },
    [send],
  );
  const handleDeleteSession = useCallback(
    (path: string) => {
      send({ type: "deleteSession", path });
    },
    [send],
  );
  const handleSetModel = useCallback(
    (provider: string, id: string) => {
      send({ type: "setModel", provider, id });
    },
    [send],
  );
  const handleCycleModel = useCallback(
    (direction: "forward" | "backward") => {
      send({ type: "cycleModel", direction });
    },
    [send],
  );
  const handleSetThinkingLevel = useCallback(
    (level: string) => {
      send({ type: "setThinkingLevel", level });
    },
    [send],
  );
  const handleRename = useCallback(
    (name: string) => {
      send({ type: "setSessionName", name });
    },
    [send],
  );
  const handleCompact = useCallback(() => {
    send({ type: "compact" });
  }, [send]);
  const handleSaveMemory = useCallback(
    (name: string, content: string) => {
      send({ type: "saveMemory", name, content });
    },
    [send],
  );
  const handleDeleteMemory = useCallback(
    (name: string) => {
      send({ type: "deleteMemory", name });
    },
    [send],
  );
  const handleAutoCompaction = useCallback(
    (enabled: boolean) => {
      send({ type: "setAutoCompaction", enabled });
    },
    [send],
  );
  const handleAutoRetry = useCallback(
    (enabled: boolean) => {
      send({ type: "setAutoRetry", enabled });
    },
    [send],
  );

  useEffect(() => {
    const model = snapshot?.model;
    const models = snapshot?.models ?? [];
    const hasCatalog = models.length > 0;
    const isAvailable = (candidate: StoredModel | null | undefined) =>
      Boolean(
        candidate &&
          (!hasCatalog ||
            models.some(
              (m) => m.provider === candidate.provider && m.id === candidate.id,
            )),
      );

    if (model && hasCatalog && !isAvailable(model)) {
      const fallback = pickFallbackModel(models);
      if (fallback && (fallback.provider !== model.provider || fallback.id !== model.id)) {
        lastModelRef.current = { provider: fallback.provider, id: fallback.id };
        saveLastModel(lastModelRef.current);
        send({ type: "setModel", provider: fallback.provider, id: fallback.id });
      }
      return;
    }

    const cached = lastModelRef.current;
    if (cached && hasCatalog && !isAvailable(cached)) {
      const fallback = pickFallbackModel(models);
      lastModelRef.current = fallback
        ? { provider: fallback.provider, id: fallback.id }
        : null;
      if (lastModelRef.current) saveLastModel(lastModelRef.current);
    }

    if (!model) return;
    const prev = lastModelRef.current;
    if (!prev || prev.provider !== model.provider || prev.id !== model.id) {
      lastModelRef.current = { provider: model.provider, id: model.id };
      saveLastModel(lastModelRef.current);
    }
  }, [snapshot, send]);

  const escapedPrivateSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshot?.isPrivate) return;
    const key = snapshot.sessionFile ?? snapshot.sessionId;
    if (escapedPrivateSessionRef.current === key) return;
    escapedPrivateSessionRef.current = key;
    handleNewSession();
  }, [snapshot?.isPrivate, snapshot?.sessionFile, snapshot?.sessionId, handleNewSession]);

  return (
    <div className="app">
      <Sidebar
        snapshot={snapshot}
        sessions={sessions}
        notebooks={notebooks}
        connection={connection}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={handleCloseMobileSidebar}
        onOpenPalette={handleOpenPalette}
        onNewSession={handleNewSession}
        onOpenSession={handleOpenSession}
        onDeleteSession={handleDeleteSession}
        onSetModel={handleSetModel}
        onCycleModel={handleCycleModel}
        onSetThinkingLevel={handleSetThinkingLevel}
        onSetAutoCompaction={handleAutoCompaction}
        onSetAutoRetry={handleAutoRetry}
      />

      <main className="main">
        <Header
          snapshot={snapshot}
          activeNotebook={activeNotebook}
          notebookOpen={showNotebookDrawer}
          gameOpen={showJumpGame}
          onToggleNotebook={handleToggleNotebookDrawer}
          onOpenGame={handleToggleGame}
          onOpenPalette={handleOpenPalette}
          onExportMarkdown={handleExportMarkdown}
          onRename={handleRename}
          onCompact={handleCompact}
          onMemory={handleOpenMemory}
          onOpenMobileSidebar={handleOpenMobileSidebar}
          desktopNotifyEnabled={desktopNotifyEnabled}
          onToggleDesktopNotify={handleToggleDesktopNotify}
          soundEnabled={soundEnabled}
          onToggleSound={handleToggleSound}
          chatFontSize={chatFontSize}
          onChatFontSizeChange={handleChatFontSizeChange}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />
        <ChatView
          snapshot={snapshot}
          notebooks={notebooks}
          activeNotebookId={activeNotebookId}
          onSelectNotebook={handleSelectNotebook}
          onPickPrompt={handlePickPrompt}
          onQuoteSelection={handleQuoteSelection}
          onClipText={handleClipText}
          onOpenNotebookDrawer={() => setShowNotebookDrawer(true)}
          onOpenGame={handleOpenGame}
        />
        <Composer
          snapshot={snapshot}
          connection={connection}
          externalDraft={externalDraft}
          activeNotebook={activeNotebook}
          onToggleNotebookDrawer={handleToggleNotebookDrawer}
          onSend={handleSend}
          onAbort={handleAbort}
          onNotice={pushNotice}
          onSetModel={handleSetModel}
          onSetThinkingLevel={handleSetThinkingLevel}
        />
      </main>

      {showNotebookDrawer && (
        <NotebookDrawer
          notebooks={notebooks}
          activeNotebookId={activeNotebookId}
          streaming={snapshot?.isStreaming ?? false}
          onSelectNotebook={handleSelectNotebook}
          onSaveNotebook={handleSaveNotebook}
          onDeleteNotebook={handleDeleteNotebook}
          onNotice={pushNotice}
          onClose={() => setShowNotebookDrawer(false)}
        />
      )}

      {showJumpGame && (
        <PiJumpGame
          streaming={snapshot?.isStreaming ?? false}
          soundEnabled={soundEnabled}
          onClose={() => setShowJumpGame(false)}
        />
      )}

      <CommandPalette
        open={showPalette}
        models={snapshot?.models ?? []}
        currentModel={snapshot?.model ?? null}
        notebooks={notebooks}
        activeNotebookId={activeNotebookId}
        sessions={sessions}
        theme={theme}
        onClose={() => setShowPalette(false)}
        onNewSession={handleNewSession}
        onOpenSession={handleOpenSession}
        onSetModel={handleSetModel}
        onSelectNotebook={handleSelectNotebook}
        onToggleNotebookDrawer={handleToggleNotebookDrawer}
        onOpenMemory={handleOpenMemory}
        onOpenGame={handleOpenGame}
        onExportMarkdown={handleExportMarkdown}
        onToggleTheme={handleToggleTheme}
        onCompact={handleCompact}
      />

      {showMemory && (
        <MemoryPanel
          entries={memory}
          streaming={snapshot?.isStreaming ?? false}
          onSave={handleSaveMemory}
          onDelete={handleDeleteMemory}
          onClose={() => setShowMemory(false)}
        />
      )}

      <div className="toast-stack" aria-live="polite">
        <CompletionToast toast={completionToast} onClose={handleCloseCompletionToast} />
        {notices.map((notice) => (
          <div
            key={notice.id}
            className={`toast-card toast-card-${notice.level}`}
            role={notice.level === "error" ? "alert" : "status"}
          >
            <span className="toast-card-icon" aria-hidden="true">
              {notice.level === "error" || notice.level === "warn" ? (
                <IconAlertCircle size={15} />
              ) : (
                <IconInfo size={15} />
              )}
            </span>
            <div className="toast-card-body">
              <div className="toast-card-title">
                {notice.level === "error" ? "出错了" : notice.level === "warn" ? "注意" : "提示"}
              </div>
              <div className="toast-card-message">{notice.text}</div>
            </div>
            <button
              type="button"
              className="toast-card-close"
              onClick={() => dismissNotice(notice.id)}
              title="关闭提示"
              aria-label="关闭提示"
            >
              <IconX size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
