import { memo, useState } from "react";
import type { AgentMessage, ContentBlock } from "../types";
import { Markdown } from "./Markdown";
import { Collapsible } from "./Collapsible";
import { formatUsdCostInCny, usdCostTitle } from "../formatCost";
import {
  parseUserMessageAttachments,
  type ParsedUserAttachment,
} from "../userAttachmentParser";
import {
  IconBookmark,
  IconCheck,
  IconCode,
  IconCopy,
  IconFileText,
  IconSparkles,
  IconTerminal,
  IconWrench,
} from "./Icons";

function contentToText(content: string | ContentBlock[] | undefined): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("\n");
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatCharBrief(count: number): string {
  if (count >= 1000) return `约 ${(count / 1000).toFixed(1)}k 字`;
  return `${count} 字`;
}

function formatTimestamp(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function summarizeToolArgs(args: Record<string, unknown> | undefined): string {
  if (!args || typeof args !== "object") return "";
  const priorityKeys = [
    "path",
    "file_path",
    "filePath",
    "command",
    "cmd",
    "pattern",
    "query",
    "url",
    "target",
    "name",
  ];
  for (const key of priorityKeys) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      const cleaned = val.replace(/\s+/g, " ").trim();
      return cleaned.length > 68 ? `${cleaned.slice(0, 68)}…` : cleaned;
    }
  }
  for (const val of Object.values(args)) {
    if (typeof val === "string" && val.trim()) {
      const cleaned = val.replace(/\s+/g, " ").trim();
      return cleaned.length > 68 ? `${cleaned.slice(0, 68)}…` : cleaned;
    }
  }
  return "";
}

function CopyTextButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  if (!text.trim()) return null;
  return (
    <button
      type="button"
      className={`msg-action-btn ${copied ? "copied" : ""}`}
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      }}
      title={copied ? "已复制" : label}
    >
      {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
      <span>{copied ? "已复制" : label}</span>
    </button>
  );
}

function ClipNoteButton({
  text,
  onClip,
}: {
  text: string;
  onClip?: (text: string, target: "scratchpad" | "source") => void;
}) {
  const [clipped, setClipped] = useState(false);
  if (!onClip || !text.trim()) return null;
  return (
    <button
      type="button"
      className={`msg-action-btn ${clipped ? "copied" : ""}`}
      onClick={(e) => {
        onClip(text, e.shiftKey ? "source" : "scratchpad");
        setClipped(true);
        window.setTimeout(() => setClipped(false), 1400);
      }}
      title="点击摘录到当前 Gem 笔记本手记（按住 Shift 点击可存为知识源）"
    >
      {clipped ? <IconCheck size={12} /> : <IconBookmark size={12} />}
      <span>{clipped ? "已摘录" : "摘录"}</span>
    </button>
  );
}

function UsageLine({ msg }: { msg: AgentMessage }) {
  const u = msg.usage;
  if (!u) return null;
  const cost = u.cost?.total;
  return (
    <div className="usage-line">
      {u.totalTokens != null && <span>{formatTokens(u.totalTokens)} tokens</span>}
      {cost != null && <span title={usdCostTitle(cost)}>· {formatUsdCostInCny(cost)}</span>}
      {msg.stopReason === "pending" && <span className="usage-streaming">· 生成中</span>}
    </div>
  );
}

function ToolCallCard({
  block,
  result,
  isPendingMessage,
  onPreviewImage,
}: {
  block: { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };
  result?: AgentMessage;
  isPendingMessage: boolean;
  onPreviewImage?: (src: string, alt: string) => void;
}) {
  const summary = summarizeToolArgs(block.arguments);
  const resultText = result
    ? contentToText(result.content as string | ContentBlock[] | undefined)
    : "";
  const resultImages =
    result && Array.isArray(result.content)
      ? result.content.filter((b) => b.type === "image")
      : [];

  const statusTone: "accent" | "error" | "default" = result
    ? result.isError
      ? "error"
      : "default"
    : "accent";
  const badge = result
    ? result.isError
      ? "出错"
      : "已完成"
    : isPendingMessage
      ? "执行中…"
      : "已调用";

  return (
    <div className={`tool-card ${result?.isError ? "tool-card-error" : ""}`}>
      <Collapsible
        title={
          <span className="tool-card-head">
            <span className="tool-call-icon" aria-hidden="true">
              <IconWrench size={13} />
            </span>
            <span className="tool-call-name">{block.name}</span>
            {summary && (
              <span className="tool-card-summary" title={summary}>
                {summary}
              </span>
            )}
          </span>
        }
        tone={statusTone}
        badge={badge}
      >
        <div className="tool-card-section">
          <div className="tool-card-section-label">调用参数</div>
          <pre className="json-pre">{prettyJson(block.arguments)}</pre>
        </div>
        {result && (
          <div className="tool-card-section">
            <div className="tool-card-section-label">
              {result.isError ? "错误输出" : "执行结果"}
            </div>
            {resultImages.map((img, idx) => {
              const src = `data:${(img as { mimeType: string }).mimeType};base64,${(img as { data: string }).data}`;
              return (
                <img
                  key={idx}
                  className="content-image clickable-image"
                  src={src}
                  alt="工具输出图片"
                  onClick={() => onPreviewImage?.(src, "工具输出图片")}
                />
              );
            })}
            {resultText ? (
              <pre className="output-pre">{resultText}</pre>
            ) : (
              resultImages.length === 0 && <em className="muted">（无文本输出）</em>
            )}
          </div>
        )}
      </Collapsible>
    </div>
  );
}

function AssistantBlocks({
  msg,
  pairedToolResults,
  onPreviewImage,
}: {
  msg: AgentMessage;
  pairedToolResults?: readonly AgentMessage[];
  onPreviewImage?: (src: string, alt: string) => void;
}) {
  const blocks = Array.isArray(msg.content) ? msg.content : [];
  if (blocks.length === 0) {
    return (
      <div className="pending-status">
        <span className="pending-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="pending-shimmer">正在思考…</span>
      </div>
    );
  }

  const resultMap =
    pairedToolResults && pairedToolResults.length > 0
      ? new Map(
          pairedToolResults
            .filter((r) => typeof r.toolCallId === "string" && r.toolCallId.length > 0)
            .map((r) => [r.toolCallId!, r]),
        )
      : null;

  const isPending = msg.stopReason === "pending";

  return (
    <div className="assistant-blocks">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "text":
            return (
              <div className="block-text" key={i}>
                <Markdown text={block.text} />
              </div>
            );
          case "thinking": {
            const isThinkingNow = isPending && i === blocks.length - 1;
            const badge = block.redacted
              ? "已加密"
              : isThinkingNow
                ? `思考中 · ${formatCharBrief(block.thinking.length)}`
                : block.thinking.length > 0
                  ? formatCharBrief(block.thinking.length)
                  : undefined;
            return (
              <div className={`thinking-block ${isThinkingNow ? "is-thinking" : ""}`} key={i}>
                <Collapsible
                  title={
                    <span className="thinking-head-title">
                      <IconSparkles size={13} />
                      <span className={isThinkingNow ? "pending-shimmer" : ""}>
                        {block.redacted
                          ? "思考（已隐藏）"
                          : isThinkingNow
                            ? "正在深度思考…"
                            : "思考过程"}
                      </span>
                    </span>
                  }
                  tone="muted"
                  badge={badge}
                >
                  {block.redacted ? (
                    <em className="muted">加密的思考内容不可查看。</em>
                  ) : (
                    <div className="thinking-text">{block.thinking}</div>
                  )}
                </Collapsible>
              </div>
            );
          }
          case "toolCall":
            return (
              <ToolCallCard
                key={block.id || i}
                block={block}
                result={resultMap?.get(block.id)}
                isPendingMessage={isPending}
                onPreviewImage={onPreviewImage}
              />
            );
          case "image": {
            const src = `data:${block.mimeType};base64,${block.data}`;
            return (
              <img
                key={i}
                className="content-image clickable-image"
                src={src}
                alt="内容图片"
                onClick={() => onPreviewImage?.(src, "内容图片")}
              />
            );
          }
          default:
            return null;
        }
      })}
    </div>
  );
}

function formatAttachmentChars(count: number): string {
  if (count >= 1000) return `约 ${(count / 1000).toFixed(1)}k 字`;
  return `约 ${count} 字`;
}

function UserAttachmentCard({ attachment }: { attachment: ParsedUserAttachment }) {
  const [open, setOpen] = useState(false);
  const meta = [
    attachment.kind === "document"
      ? attachment.info || "附件文档"
      : attachment.lang
        ? attachment.lang.toUpperCase()
        : "文本文件",
    formatAttachmentChars(attachment.content.length),
  ].join(" · ");

  return (
    <div className={`msg-attachment-card ${open ? "open" : ""}`}>
      <div className="msg-attachment-head">
        <span className="msg-attachment-icon" aria-hidden="true">
          {attachment.kind === "document" ? <IconFileText size={14} /> : <IconCode size={14} />}
        </span>
        <span className="msg-attachment-name" title={attachment.name}>
          {attachment.name}
        </span>
        <span className="msg-attachment-meta" title={meta}>
          {meta}
        </span>
        <button
          type="button"
          className="msg-attachment-toggle"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
        >
          {open ? "收起" : "查看"}
        </button>
      </div>
      {open && (
        <div className="msg-attachment-body">
          <pre className="msg-attachment-content">{attachment.content || "（无文本内容）"}</pre>
        </div>
      )}
    </div>
  );
}

function ToolResultBody({
  msg,
  onPreviewImage,
}: {
  msg: AgentMessage;
  onPreviewImage?: (src: string, alt: string) => void;
}) {
  const text = contentToText(msg.content as string | ContentBlock[] | undefined);
  const images = Array.isArray(msg.content)
    ? msg.content.filter((b) => b.type === "image")
    : [];
  return (
    <div className="tool-result-body">
      <Collapsible
        title={msg.toolName ? `输出 · ${msg.toolName}` : "输出"}
        tone={msg.isError ? "error" : "default"}
        badge={msg.isError ? "错误" : undefined}
      >
        {images.map((img, i) => {
          const src = `data:${(img as { mimeType: string }).mimeType};base64,${(img as { data: string }).data}`;
          return (
            <img
              key={i}
              className="content-image clickable-image"
              src={src}
              alt="工具输出"
              onClick={() => onPreviewImage?.(src, "工具输出")}
            />
          );
        })}
        {text ? <pre className="output-pre">{text}</pre> : <em className="muted">（无文本输出）</em>}
      </Collapsible>
    </div>
  );
}

interface MessageItemProps {
  msg: AgentMessage;
  pairedToolResults?: readonly AgentMessage[];
  onPreviewImage?: (src: string, alt: string) => void;
  onClipText?: (text: string, target: "scratchpad" | "source") => void;
}

function MessageItemImpl({
  msg,
  pairedToolResults,
  onPreviewImage,
  onClipText,
}: MessageItemProps) {
  const timeLabel = formatTimestamp(msg.timestamp);

  switch (msg.role) {
    case "system":
      return (
        <div className="msg-system">
          <Collapsible title="系统提示词" tone="muted">
            <pre className="output-pre">
              {contentToText(msg.content as string | ContentBlock[] | undefined)}
            </pre>
          </Collapsible>
        </div>
      );

    case "user": {
      const text = contentToText(msg.content as string | ContentBlock[] | undefined);
      const images = Array.isArray(msg.content)
        ? msg.content.filter((b) => b.type === "image")
        : [];
      const parsed = parseUserMessageAttachments(text);
      return (
        <div className="msg-row msg-user-row">
          <div className="msg-user-wrap">
            <div className="msg-user">
              {images.map((img, i) => {
                const src = `data:${(img as { mimeType: string }).mimeType};base64,${(img as { data: string }).data}`;
                return (
                  <img
                    key={i}
                    className="content-image clickable-image"
                    src={src}
                    alt="用户附件"
                    onClick={() => onPreviewImage?.(src, "用户附件")}
                  />
                );
              })}
              {parsed.attachments.length > 0 && (
                <div className="msg-user-attachments">
                  {parsed.attachments.map((attachment, i) => (
                    <UserAttachmentCard
                      key={`${attachment.kind}-${attachment.name}-${i}`}
                      attachment={attachment}
                    />
                  ))}
                </div>
              )}
              {parsed.text && <Markdown text={parsed.text} />}
            </div>
            <div className="msg-user-foot">
              {timeLabel && <span className="msg-time">{timeLabel}</span>}
              <CopyTextButton text={parsed.text || text} label="复制" />
            </div>
          </div>
        </div>
      );
    }

    case "assistant": {
      const assistantText = contentToText(msg.content as string | ContentBlock[] | undefined);
      return (
        <div className="msg-row msg-assistant-row">
          <div className="msg-assistant">
            <div className="msg-meta">
              <span
                className={`assistant-avatar ${msg.stopReason === "pending" ? "pulsing" : ""}`}
                aria-hidden="true"
              >
                π
              </span>
              <span className="msg-role">Pi</span>
              {msg.model && <span className="msg-model">{msg.model}</span>}
              {timeLabel && <span className="msg-time">{timeLabel}</span>}
              <div className="msg-meta-actions">
                <ClipNoteButton text={assistantText} onClip={onClipText} />
                <CopyTextButton text={assistantText} label="复制" />
              </div>
            </div>
            <AssistantBlocks
              msg={msg}
              pairedToolResults={pairedToolResults}
              onPreviewImage={onPreviewImage}
            />
            <UsageLine msg={msg} />
          </div>
        </div>
      );
    }

    case "toolResult":
      return (
        <div className="msg-row msg-tool-result-row">
          <ToolResultBody msg={msg} onPreviewImage={onPreviewImage} />
        </div>
      );

    case "bashExecution":
      return (
        <div className="msg-row msg-bash-row">
          <div className="msg-bash">
            <Collapsible
              title={
                <span className="tool-card-head">
                  <IconTerminal size={13} />
                  <span>bash</span>
                </span>
              }
              tone="accent"
              badge={`退出码 ${msg.exitCode ?? "?"}`}
            >
              <div className="bash-command">
                <span className="bash-prompt">$</span> {msg.command}
              </div>
              {msg.output ? <pre className="output-pre">{msg.output}</pre> : null}
            </Collapsible>
          </div>
        </div>
      );

    case "branchSummary":
      return (
        <div className="msg-row">
          <div className="msg-note">
            <span className="msg-note-label">分支摘要</span>
            <Markdown text={msg.summary ?? ""} />
          </div>
        </div>
      );

    case "compactionSummary":
      return (
        <div className="msg-row">
          <div className="msg-note">
            <span className="msg-note-label">压缩摘要</span>
            <Markdown text={msg.summary ?? ""} />
          </div>
        </div>
      );

    case "custom":
      if (msg.display === false) return null;
      return (
        <div className="msg-row">
          <div className="msg-note">
            <span className="msg-note-label">{msg.customType ?? "自定义"}</span>
            <Markdown text={contentToText(msg.content as string | ContentBlock[] | undefined)} />
          </div>
        </div>
      );

    default:
      return (
        <div className="msg-row">
          <div className="msg-note">
            <span className="msg-note-label">{msg.role}</span>
            <pre className="output-pre">{prettyJson(msg)}</pre>
          </div>
        </div>
      );
  }
}

const KNOWN_ROLES = new Set([
  "system",
  "user",
  "assistant",
  "toolResult",
  "bashExecution",
  "branchSummary",
  "compactionSummary",
  "custom",
]);

function blocksEqual(
  a: string | ContentBlock[] | undefined,
  b: string | ContentBlock[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a === "string" || typeof b === "string") return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (!x || !y || x.type !== y.type) return false;
    switch (x.type) {
      case "text":
        if (x.text !== (y as { text: string }).text) return false;
        break;
      case "thinking": {
        const ty = y as { thinking: string; redacted?: boolean };
        if (x.thinking !== ty.thinking || x.redacted !== ty.redacted) return false;
        break;
      }
      case "image": {
        const iy = y as { data: string; mimeType: string };
        if (x.mimeType !== iy.mimeType || x.data.length !== iy.data.length) return false;
        break;
      }
      case "toolCall": {
        const ty = y as { id: string; name: string; arguments: unknown };
        if (
          x.id !== ty.id ||
          x.name !== ty.name ||
          JSON.stringify(x.arguments) !== JSON.stringify(ty.arguments)
        ) {
          return false;
        }
        break;
      }
      default:
        if (JSON.stringify(x) !== JSON.stringify(y)) return false;
    }
  }
  return true;
}

function usageEqual(a: AgentMessage["usage"], b: AgentMessage["usage"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.input === b.input &&
    a.output === b.output &&
    a.cacheRead === b.cacheRead &&
    a.cacheWrite === b.cacheWrite &&
    a.totalTokens === b.totalTokens &&
    (a.cost?.total ?? 0) === (b.cost?.total ?? 0)
  );
}

function singleMessageEqual(a: AgentMessage, b: AgentMessage): boolean {
  if (a === b) return true;
  if (!KNOWN_ROLES.has(a.role) || !KNOWN_ROLES.has(b.role)) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return (
    a.role === b.role &&
    a.timestamp === b.timestamp &&
    a.model === b.model &&
    a.provider === b.provider &&
    a.stopReason === b.stopReason &&
    a.toolCallId === b.toolCallId &&
    a.toolName === b.toolName &&
    a.isError === b.isError &&
    a.command === b.command &&
    a.output === b.output &&
    a.exitCode === b.exitCode &&
    a.summary === b.summary &&
    a.customType === b.customType &&
    a.display === b.display &&
    usageEqual(a.usage, b.usage) &&
    blocksEqual(a.content, b.content)
  );
}

function pairedResultsEqual(
  a?: readonly AgentMessage[],
  b?: readonly AgentMessage[],
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === 0 && (b?.length ?? 0) === 0;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!singleMessageEqual(a[i], b[i])) return false;
  }
  return true;
}

function areMessagesEqual(prev: MessageItemProps, next: MessageItemProps): boolean {
  if (
    prev.onPreviewImage !== next.onPreviewImage ||
    prev.onClipText !== next.onClipText
  ) {
    return false;
  }
  if (!singleMessageEqual(prev.msg, next.msg)) return false;
  return pairedResultsEqual(prev.pairedToolResults, next.pairedToolResults);
}

export const MessageItem = memo(MessageItemImpl, areMessagesEqual);
