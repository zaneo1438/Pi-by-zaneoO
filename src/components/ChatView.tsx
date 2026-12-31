import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentMessage, Snapshot } from "../types";
import { MessageItem } from "./MessageItem";
import {
  IconArrowDown,
  IconBook,
  IconCode,
  IconFileText,
  IconFolder,
  IconSparkles,
  IconX,
} from "./Icons";

// 默认只渲染最近 N 条消息，避免长会话每次快照都全量 diff / Markdown 重解析。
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
  icon: "doc" | "compare" | "code" | "memory";
  prompt?: string;
  action?: "memory";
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
    id: "memory",
    title: "查看与整理记忆",
    desc: "维护跨会话生效的学术背景与回答偏好",
    icon: "memory",
    action: "memory",
  },
];

/**
 * 提取"最后一条消息"的轻量指纹，用于判断是否需要自动滚动到底部。
 */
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
  onPickPrompt,
  onOpenMemory,
}: {
  snapshot: Snapshot | null;
  onPickPrompt?: (prompt: string) => void;
  onOpenMemory?: () => void;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastCount = useRef(0);
  const isNearBottomRef = useRef(true);
  const pendingScrollRestore = useRef<{ height: number; top: number } | null>(null);
  const [visibleCount, setVisibleCount] = useState(INITIAL_RENDER_COUNT);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);

  const messages = snapshot?.messages ?? EMPTY_MESSAGES;
  const sessionId = snapshot?.sessionId;
  const streaming = snapshot?.isStreaming ?? false;
  const runningTools = snapshot?.runningTools ?? [];
  const showPendingAssistant = streaming && !hasActiveAssistantContent(messages);

  // 切换会话时重置渲染窗口与自动滚动状态。
  useEffect(() => {
    setVisibleCount(INITIAL_RENDER_COUNT);
    lastCount.current = 0;
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
  }, [sessionId]);

  // 灯箱支持 ESC 关闭。
  useEffect(() => {
    if (!previewImage) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewImage(null);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [previewImage]);

  const tailSignature = useMemo(() => tailSignatureOf(messages), [messages]);
  const startIndex = Math.max(0, messages.length - visibleCount);
  const visibleMessages = useMemo(
    () => messages.slice(startIndex),
    [messages, startIndex],
  );
  const hasEarlier = startIndex > 0;

  // 将可视窗口内的 toolCall 与对应 toolResult 聚合，避免聊天流被拆得过于零碎。
  const { pairedResultsByIndex, consumedToolResultIndices } = useMemo(() => {
    const resultByCallId = new Map<string, { msg: AgentMessage; index: number }>();
    for (let i = 0; i < visibleMessages.length; i += 1) {
      const m = visibleMessages[i];
      if (m.role === "toolResult" && m.toolCallId) {
        resultByCallId.set(m.toolCallId, { msg: m, index: i });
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

    return { pairedResultsByIndex: paired, consumedToolResultIndices: consumed };
  }, [visibleMessages]);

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

  // 加载更早消息后保持视口位置不跳动。
  useLayoutEffect(() => {
    const prev = pendingScrollRestore.current;
    const el = containerRef.current;
    if (!prev || !el) return;
    pendingScrollRestore.current = null;
    el.scrollTop = prev.top + (el.scrollHeight - prev.height);
  }, [visibleCount]);

  // 仅当用户本来就在底部附近（或刚发送新用户消息）时自动跟随，不抢滚动条。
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

          <div className="welcome-grid">
            {STARTER_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                className="welcome-card"
                onClick={() => {
                  if (card.action === "memory") {
                    onOpenMemory?.();
                  } else if (card.prompt) {
                    onPickPrompt?.(card.prompt);
                  }
                }}
              >
                <span className="welcome-card-icon">
                  {card.icon === "doc" && <IconFileText size={16} />}
                  {card.icon === "compare" && <IconSparkles size={16} />}
                  {card.icon === "code" && <IconCode size={16} />}
                  {card.icon === "memory" && <IconBook size={16} />}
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
            <MessageItem
              key={`${msg.role}-${absoluteIndex}-${msg.timestamp ?? ""}`}
              msg={msg}
              pairedToolResults={pairedResultsByIndex.get(i)}
              onPreviewImage={handlePreviewImage}
            />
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
              </div>
            </div>
          </div>
        )}

        <div ref={endRef} className="chat-end-spacer" />
      </div>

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
