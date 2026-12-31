import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentMessage, ContentBlock, Notebook, Snapshot } from "../types";
import { MessageItem } from "./MessageItem";
import { NOTEBOOK_COLOR_META, renderNotebookIcon } from "./NotebookDrawer";
import {
  IconArrowDown,
  IconBook,
  IconBookmark,
  IconCode,
  IconFileText,
  IconFolder,
  IconGamepad,
  IconQuote,
  IconSparkles,
  IconX,
} from "./Icons";

const INITIAL_RENDER_COUNT = 80;
const LOAD_MORE_COUNT = 80;
const NEAR_BOTTOM_THRESHOLD = 96;
const EMPTY_MESSAGES: AgentMessage[] = [];

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了";
  if (hour < 12) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

interface StarterCard {
  id: string;
  title: string;
  desc: string;
  icon: "doc" | "compare" | "code" | "notebook";
  prompt?: string;
  action?: "notebook";
}

const STARTER_CARDS: readonly StarterCard[] = [
  {
    id: "paper",
    title: "研读文献要点",
    desc: "提炼研究问题、实验设计与关键结论",
    icon: "doc",
    prompt: "请帮我提炼这份文献的核心研究问题、实验设计思路与主要结论（结论先行，分要点列出）：\n",
  },
  {
    id: "compare",
    title: "核心机制对比",
    desc: "聚焦结构、催化机制与生物学功能差异",
    icon: "compare",
    prompt: "请从结构特征、作用机制与生物学功能三个维度，简明对比以下两者的核心差异：\n",
  },
  {
    id: "code",
    title: "代码排查与优化",
    desc: "检查当前目录代码中的问题并给出方案",
    icon: "code",
    prompt: "请帮我检查当前项目目录中的代码，指出最值得优先修复的问题或性能瓶颈，并给出修改方案。",
  },
  {
    id: "notebook",
    title: "打开 Gem 笔记本",
    desc: "挂载专属角色与资料库，双栏边问边记",
    icon: "notebook",
    action: "notebook",
  },
];

function extractPlainUserSummary(msg: AgentMessage): string {
  if (!msg.content) return "提问";
  const raw =
    typeof msg.content === "string"
      ? msg.content
      : (msg.content as ContentBlock[])
          .filter((b) => b.type === "text")
          .map((b) => (b as { text: string }).text)
          .join(" ");
  const beforeAttachment = raw.split(/【附件(?:文档|文件)：/)[0] ?? raw;
  const cleaned = beforeAttachment.replace(/\s+/g, " ").trim();
  if (!cleaned) return "发送了附件";
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned;
}

function tailSignatureOf(messages: AgentMessage[]): string {
  const len = messages.length;
  if (len === 0) return "0";
  const last = messages[len - 1];
  let blockCount = 0;
  let tailLen = 0;
  if (typeof last.content === "string") {
    tailLen = last.content.length;
  } else if (Array.isArray(last.content)) {
    blockCount = last.content.length;
    const tail = last.content[blockCount - 1];
    if (tail && tail.type === "text") tailLen = tail.text.length;
    else if (tail && tail.type === "thinking") tailLen = tail.thinking.length;
  }
  return [
    len,
    last.role,
    last.timestamp ?? "",
    last.stopReason ?? "",
    blockCount,
    tailLen,
    last.output?.length ?? 0,
  ].join(":");
}

function hasActiveAssistantContent(messages: AgentMessage[]): boolean {
  if (messages.length === 0) return false;
  const last = messages[messages.length - 1];
  if (last.role !== "assistant") return false;
  if (typeof last.content === "string") return last.content.trim().length > 0;
  if (Array.isArray(last.content)) return last.content.length > 0;
  return false;
}

export function ChatView({
  snapshot,
  notebooks,
  activeNotebookId,
  onSelectNotebook,
  onPickPrompt,
  onQuoteSelection,
  onClipText,
  onOpenNotebookDrawer,
  onOpenGame,
}: {
  snapshot: Snapshot | null;
  notebooks: Notebook[];
  activeNotebookId: string | null;
  onSelectNotebook: (id: string | null) => void;
  onPickPrompt?: (prompt: string) => void;
  onQuoteSelection?: (quote: string) => void;
  onClipText?: (text: string, target: "scratchpad" | "source") => void;
  onOpenNotebookDrawer?: () => void;
  onOpenGame?: () => void;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastCount = useRef(0);
  const isNearBottomRef = useRef(true);
  const pendingScrollRestore = useRef<{ height: number; top: number } | null>(null);
  const [visibleCount, setVisibleCount] = useState(INITIAL_RENDER_COUNT);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);
  const [selectionBar, setSelectionBar] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);

  const messages = snapshot?.messages ?? EMPTY_MESSAGES;
  const sessionId = snapshot?.sessionId;
  const streaming = snapshot?.isStreaming ?? false;
  const runningTools = snapshot?.runningTools ?? [];
  const showPendingAssistant = streaming && !hasActiveAssistantContent(messages);
  const activeNotebook = useMemo(
    () => notebooks.find((n) => n.id === activeNotebookId) ?? null,
    [notebooks, activeNotebookId],
  );

  useEffect(() => {
    setVisibleCount(INITIAL_RENDER_COUNT);
    lastCount.current = 0;
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
    setSelectionBar(null);
  }, [sessionId]);

  useEffect(() => {
    if (!previewImage) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewImage(null);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [previewImage]);

  // 划词悬浮工具胶囊：在聊天区内选中文字后浮现「引用追问」与「收入手记」
  useEffect(() => {
    const updateSelection = () => {
      const sel = window.getSelection();
      const container = containerRef.current;
      if (!sel || sel.isCollapsed || !container) {
        setSelectionBar(null);
        return;
      }
      const text = sel.toString().trim();
      if (text.length < 2) {
        setSelectionBar(null);
        return;
      }
      const anchor = sel.anchorNode;
      if (!anchor || !container.contains(anchor)) {
        setSelectionBar(null);
        return;
      }
      try {
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          setSelectionBar(null);
          return;
        }
        const hostRect = container.getBoundingClientRect();
        const x = Math.min(
          Math.max(88, rect.left + rect.width / 2 - hostRect.left),
          hostRect.width - 88,
        );
        const y = Math.max(8, rect.top - hostRect.top - 40);
        setSelectionBar({ text, x, y });
      } catch {
        setSelectionBar(null);
      }
    };

    const handleMouseUp = () => window.setTimeout(updateSelection, 10);
    const handleScrollHide = () => setSelectionBar(null);
    document.addEventListener("mouseup", handleMouseUp);
    const el = containerRef.current;
    el?.addEventListener("scroll", handleScrollHide, { passive: true });
    return () => {
      document.removeEventListener("mouseup", handleMouseUp);
      el?.removeEventListener("scroll", handleScrollHide);
    };
  }, [messages.length]);

  const tailSignature = useMemo(() => tailSignatureOf(messages), [messages]);
  const startIndex = Math.max(0, messages.length - visibleCount);
  const visibleMessages = useMemo(
    () => messages.slice(startIndex),
    [messages, startIndex],
  );
  const hasEarlier = startIndex > 0;

  const { pairedResultsByIndex, consumedToolResultIndices, userTurnAnchors } = useMemo(() => {
    const resultByCallId = new Map<string, { msg: AgentMessage; index: number }>();
    const anchors: Array<{ visibleIdx: number; absoluteIdx: number; label: string }> = [];

    for (let i = 0; i < visibleMessages.length; i += 1) {
      const m = visibleMessages[i];
      if (m.role === "toolResult" && m.toolCallId) {
        resultByCallId.set(m.toolCallId, { msg: m, index: i });
      } else if (m.role === "user") {
        anchors.push({
          visibleIdx: i,
          absoluteIdx: startIndex + i,
          label: extractPlainUserSummary(m),
        });
      }
    }

    const paired = new Map<number, AgentMessage[]>();
    const consumed = new Set<number>();

    for (let i = 0; i < visibleMessages.length; i += 1) {
      const m = visibleMessages[i];
      if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
      let list: AgentMessage[] | undefined;
      for (const block of m.content) {
        if (block.type === "toolCall" && block.id) {
          const hit = resultByCallId.get(block.id);
          if (hit) {
            if (!list) list = [];
            list.push(hit.msg);
            consumed.add(hit.index);
          }
        }
      }
      if (list) paired.set(i, list);
    }

    return {
      pairedResultsByIndex: paired,
      consumedToolResultIndices: consumed,
      userTurnAnchors: anchors,
    };
  }, [visibleMessages, startIndex]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceToBottom <= NEAR_BOTTOM_THRESHOLD;
    isNearBottomRef.current = near;
    setShowScrollBottom((prev) => (prev === !near ? prev : !near));
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
    endRef.current?.scrollIntoView({ behavior, block: "end" });
  }, []);

  const scrollToTurn = useCallback((absoluteIdx: number) => {
    const el = containerRef.current?.querySelector(`[data-msg-idx="${absoluteIdx}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const handleLoadEarlier = useCallback(() => {
    const el = containerRef.current;
    if (el) {
      pendingScrollRestore.current = { height: el.scrollHeight, top: el.scrollTop };
    }
    setVisibleCount((count) => count + LOAD_MORE_COUNT);
  }, []);

  const handlePreviewImage = useCallback((src: string, alt: string) => {
    setPreviewImage({ src, alt });
  }, []);

  useLayoutEffect(() => {
    const prev = pendingScrollRestore.current;
    const el = containerRef.current;
    if (!prev || !el) return;
    pendingScrollRestore.current = null;
    el.scrollTop = prev.top + (el.scrollHeight - prev.height);
  }, [visibleCount]);

  useEffect(() => {
    if (messages.length === 0) {
      lastCount.current = 0;
      return;
    }
    if (pendingScrollRestore.current) return;
    const previous = lastCount.current;
    const isNewMessages = messages.length !== previous;
    lastCount.current = messages.length;

    const lastMsg = messages[messages.length - 1];
    const userJustSent = isNewMessages && previous > 0 && lastMsg?.role === "user";
    if (!isNearBottomRef.current && !userJustSent && previous > 0) {
      return;
    }

    if (userJustSent) {
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
    }

    const behavior: ScrollBehavior = isNewMessages && previous > 0 ? "smooth" : "auto";
    endRef.current?.scrollIntoView({ behavior, block: "end" });
  }, [tailSignature, messages, sessionId, showPendingAssistant]);

  if (!snapshot) {
    return (
      <div className="chat-empty">
        <div className="welcome-stage">
          <div className="welcome-emblem">π</div>
          <div className="welcome-title">正在连接 Pi…</div>
          <div className="welcome-sub">正在恢复会话与工作区上下文</div>
        </div>
      </div>
    );
  }

  if (messages.length === 0 && !showPendingAssistant) {
    return (
      <div className="chat-empty">
        <div className="welcome-stage">
          <div className="welcome-emblem">π</div>
          <h1 className="welcome-title">{getTimeGreeting()}，今天想探讨什么？</h1>
          <div className="welcome-cwd" title={snapshot.cwd}>
            <IconFolder size={13} />
            <span>{snapshot.cwd}</span>
          </div>

          {notebooks.length > 0 && (
            <div className="welcome-gems">
              <span className="welcome-gems-label">选择 Gem 笔记本模式：</span>
              <div className="welcome-gem-chips">
                {notebooks.map((nb) => {
                  const active = activeNotebookId === nb.id;
                  const dot = NOTEBOOK_COLOR_META[nb.color]?.dot ?? "#d97757";
                  return (
                    <button
                      key={nb.id}
                      type="button"
                      className={`welcome-gem-chip ${active ? "active" : ""}`}
                      onClick={() => onSelectNotebook(active ? null : nb.id)}
                      title={nb.description || nb.name}
                    >
                      <span className="welcome-gem-dot" style={{ background: dot }} />
                      {renderNotebookIcon(nb.icon, 13)}
                      <span>{nb.name}</span>
                    </button>
                  );
                })}
              </div>
              {activeNotebook && (
                <div className="welcome-gem-active-tip">
                  已挂载「{activeNotebook.name}」：{activeNotebook.description || "专属设定与知识库已就绪"}
                </div>
              )}
            </div>
          )}

          <div className="welcome-grid">
            {STARTER_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                className="welcome-card"
                onClick={() => {
                  if (card.action === "notebook") {
                    onOpenNotebookDrawer?.();
                  } else if (card.prompt) {
                    onPickPrompt?.(card.prompt);
                  }
                }}
              >
                <span className="welcome-card-icon">
                  {card.icon === "doc" && <IconFileText size={16} />}
                  {card.icon === "compare" && <IconSparkles size={16} />}
                  {card.icon === "code" && <IconCode size={16} />}
                  {card.icon === "notebook" && <IconBook size={16} />}
                </span>
                <span className="welcome-card-text">
                  <span className="welcome-card-title">{card.title}</span>
                  <span className="welcome-card-desc">{card.desc}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-stage">
      <div className="chat-view" ref={containerRef} onScroll={handleScroll}>
        {hasEarlier && (
          <div className="chat-load-earlier">
            <button type="button" className="btn btn-ghost" onClick={handleLoadEarlier}>
              加载更早消息（还有 {startIndex} 条）
            </button>
          </div>
        )}
        {visibleMessages.map((msg, i) => {
          if (consumedToolResultIndices.has(i)) return null;
          const absoluteIndex = startIndex + i;
          return (
            <div key={`${msg.role}-${absoluteIndex}-${msg.timestamp ?? ""}`} data-msg-idx={absoluteIndex}>
              <MessageItem
                msg={msg}
                pairedToolResults={pairedResultsByIndex.get(i)}
                onPreviewImage={handlePreviewImage}
                onClipText={onClipText}
              />
            </div>
          );
        })}

        {showPendingAssistant && (
          <div className="msg-row msg-assistant-row">
            <div className="msg-assistant msg-assistant-pending">
              <div className="msg-meta">
                <span className="assistant-avatar pulsing" aria-hidden="true">
                  π
                </span>
                <span className="msg-role">Pi</span>
                {snapshot.model && <span className="msg-model">{snapshot.model.name}</span>}
              </div>
              <div className="pending-status">
                <span className="pending-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span className="pending-shimmer">
                  {runningTools.length > 0
                    ? `正在执行 ${runningTools.join("、")}…`
                    : "正在连接模型并组织思路…"}
                </span>
                {onOpenGame && (
                  <button
                    type="button"
                    className="pending-game-pill"
                    onClick={onOpenGame}
                    title="边等回复边玩一局 π 跳跳乐"
                  >
                    <IconGamepad size={13} />
                    <span>跳跳乐</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        <div ref={endRef} className="chat-end-spacer" />
      </div>

      {/* 划词快捷浮条 */}
      {selectionBar && (
        <div
          className="selection-floating-bar"
          style={{ left: `${selectionBar.x}px`, top: `${selectionBar.y}px` }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="selection-action-btn"
            onClick={() => {
              onQuoteSelection?.(selectionBar.text);
              window.getSelection()?.removeAllRanges();
              setSelectionBar(null);
            }}
          >
            <IconQuote size={12} />
            <span>引用追问</span>
          </button>
          <span className="selection-divider" />
          <button
            type="button"
            className="selection-action-btn"
            onClick={() => {
              onClipText?.(selectionBar.text, "scratchpad");
              window.getSelection()?.removeAllRanges();
              setSelectionBar(null);
            }}
          >
            <IconBookmark size={12} />
            <span>收入手记</span>
          </button>
        </div>
      )}

      {/* 长对话右侧微型问题目录刻度条 */}
      {userTurnAnchors.length >= 3 && (
        <nav className="turn-minimap" aria-label="对话轮次快速定位">
          {userTurnAnchors.map((turn, idx) => (
            <button
              key={turn.absoluteIdx}
              type="button"
              className="turn-tick-btn"
              onClick={() => scrollToTurn(turn.absoluteIdx)}
            >
              <span className="turn-tick-tooltip">
                #{idx + 1} {turn.label}
              </span>
              <span className="turn-tick-line" />
            </button>
          ))}
        </nav>
      )}

      {showScrollBottom && (
        <button
          type="button"
          className={`scroll-bottom-btn ${streaming ? "streaming" : ""}`}
          onClick={() => scrollToBottom("smooth")}
          title="回到底部"
        >
          {streaming && <span className="pulse" />}
          <IconArrowDown size={14} />
          <span>回到底部</span>
        </button>
      )}

      {previewImage && (
        <div
          className="lightbox-overlay"
          onClick={() => setPreviewImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label={previewImage.alt}
        >
          <button
            type="button"
            className="lightbox-close"
            onClick={() => setPreviewImage(null)}
            title="关闭预览 (ESC)"
            aria-label="关闭预览"
          >
            <IconX size={18} />
          </button>
          <img
            className="lightbox-image"
            src={previewImage.src}
            alt={previewImage.alt}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
