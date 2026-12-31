import { useEffect, useRef, useState } from "react";
import type { Notebook, Snapshot } from "../types";
import { formatUsdCostInCny, usdCostTitle } from "../formatCost";
import { CHAT_FONT_SIZES } from "../chatFontSize";
import type { ThemeMode } from "../theme";
import { NOTEBOOK_COLOR_META, renderNotebookIcon } from "./NotebookDrawer";
import {
  IconBell,
  IconBellOff,
  IconBook,
  IconCommand,
  IconDownload,
  IconEdit,
  IconGamepad,
  IconMenu,
  IconMinimize,
  IconMoon,
  IconSliders,
  IconSun,
  IconVolume,
  IconVolumeOff,
  IconWrench,
} from "./Icons";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function ContextMeter({ snapshot }: { snapshot: Snapshot }) {
  const usage = snapshot.contextUsage;
  if (!usage) return null;

  const percent = usage.percent ?? 0;
  const pct = percent > 0 ? percent.toFixed(1) : "—";
  const color = percent > 90 ? "var(--danger)" : percent > 70 ? "var(--warn)" : "var(--accent)";

  return (
    <div
      className="context-meter"
      title={`上下文窗口：${usage.tokens != null ? formatTokens(usage.tokens) : "—"} / ${formatTokens(usage.contextWindow)} tokens`}
    >
      <div className="context-bar">
        <div
          className="context-bar-fill"
          style={{ width: `${Math.max(0, Math.min(100, percent))}%`, background: color }}
        />
      </div>
      <span className="context-label">
        {usage.tokens != null ? `${pct}%` : formatTokens(usage.contextWindow)}
      </span>
    </div>
  );
}

export function Header({
  snapshot,
  activeNotebook,
  notebookOpen,
  gameOpen,
  onToggleNotebook,
  onOpenGame,
  onOpenPalette,
  onExportMarkdown,
  onRename,
  onCompact,
  onMemory,
  onOpenMobileSidebar,
  desktopNotifyEnabled,
  onToggleDesktopNotify,
  soundEnabled,
  onToggleSound,
  chatFontSize,
  onChatFontSizeChange,
  theme,
  onToggleTheme,
}: {
  snapshot: Snapshot | null;
  activeNotebook: Notebook | null;
  notebookOpen: boolean;
  gameOpen: boolean;
  onToggleNotebook: () => void;
  onOpenGame: () => void;
  onOpenPalette: () => void;
  onExportMarkdown: () => void;
  onRename: (name: string) => void;
  onCompact: () => void;
  onMemory: () => void;
  onOpenMobileSidebar: () => void;
  desktopNotifyEnabled: boolean;
  onToggleDesktopNotify: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  chatFontSize: number;
  onChatFontSizeChange: (px: number) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const fontIndexRaw = CHAT_FONT_SIZES.findIndex((option) => option.px === chatFontSize);
  const fontIndex = fontIndexRaw >= 0 ? fontIndexRaw : 1;
  const fontOption = CHAT_FONT_SIZES[fontIndex];
  const changeFontByStep = (delta: number) => {
    const nextIndex = Math.min(CHAT_FONT_SIZES.length - 1, Math.max(0, fontIndex + delta));
    if (nextIndex === fontIndex) return;
    onChatFontSizeChange(CHAT_FONT_SIZES[nextIndex].px);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const streaming = snapshot?.isStreaming ?? false;
  const compacting = snapshot?.isCompacting ?? false;
  const retrying = snapshot?.isRetrying ?? false;
  const cost = snapshot?.stats?.cost;

  function startEdit() {
    setName(snapshot?.sessionName ?? "");
    setEditing(true);
  }

  function commit() {
    setEditing(false);
    onRename(name.trim());
  }

  return (
    <header className="header">
      <div className="header-left">
        <button
          type="button"
          className="btn btn-ghost icon-only-btn mobile-menu-btn"
          onClick={onOpenMobileSidebar}
          title="展开会话侧边栏"
          aria-label="展开会话侧边栏"
        >
          <IconMenu size={16} />
        </button>

        {editing ? (
          <input
            className="name-input"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setEditing(false);
            }}
            placeholder="输入会话名称…"
          />
        ) : (
          <button type="button" className="name-btn" onClick={startEdit} title="点击重命名会话">
            <span className="name-btn-text">{snapshot?.sessionName || "新对话"}</span>
            <span className="name-edit">
              <IconEdit size={13} />
            </span>
          </button>
        )}

        {cost != null && cost > 0 && (
          <span className="badge badge-cost" title={usdCostTitle(cost)}>
            {formatUsdCostInCny(cost)}
          </span>
        )}
      </div>

      <div className="header-right">
        {snapshot && <ContextMeter snapshot={snapshot} />}
        {retrying && <span className="status-pill status-retry">重试中…</span>}
        {compacting && <span className="status-pill status-compact">压缩中…</span>}
        {streaming && (
          <span className="status-pill status-streaming">
            <span className="pulse" />
            响应中
          </span>
        )}
        {snapshot && snapshot.runningTools.length > 0 && (
          <span className="status-pill status-tool">
            <IconWrench size={12} />
            <span>{snapshot.runningTools.join(", ")}</span>
          </span>
        )}

        <button
          type="button"
          className={`btn btn-ghost header-btn ${gameOpen ? "active" : ""} ${streaming && !gameOpen ? "game-hint-glow" : ""}`}
          onClick={onOpenGame}
          title="打开 π 跳跳乐小游戏（等待回复时摸鱼跳一跳）"
        >
          <IconGamepad size={15} />
          <span className="hide-narrow">跳跳乐</span>
        </button>

        <button
          type="button"
          className={`btn btn-ghost header-btn ${notebookOpen || activeNotebook ? "active" : ""}`}
          onClick={onToggleNotebook}
          title="打开 / 收起 Gem 笔记本分屏工作台 (Ctrl+J)"
        >
          {activeNotebook ? (
            <>
              <span
                className="header-gem-dot"
                style={{
                  background: NOTEBOOK_COLOR_META[activeNotebook.color]?.dot ?? "#d97757",
                }}
              />
              {renderNotebookIcon(activeNotebook.icon, 14)}
            </>
          ) : (
            <IconBook size={14} />
          )}
          <span>笔记本</span>
        </button>

        <button
          type="button"
          className="btn btn-ghost header-btn"
          onClick={onMemory}
          title="查看与编辑全局长期记忆"
        >
          <IconBook size={14} />
          <span className="hide-narrow">记忆</span>
        </button>

        <div className="header-more-wrap" ref={menuRef}>
          <button
            type="button"
            className={`btn btn-ghost header-btn ${menuOpen ? "active" : ""}`}
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            title="界面偏好与更多操作"
          >
            <IconSliders size={14} />
            <span className="hide-narrow">偏好</span>
          </button>

          {menuOpen && (
            <div className="header-popover" role="menu">
              <div className="popover-row">
                <span className="popover-label">界面外观</span>
                <button
                  type="button"
                  className="btn btn-ghost popover-action"
                  onClick={onToggleTheme}
                >
                  {theme === "dark" ? <IconMoon size={13} /> : <IconSun size={13} />}
                  <span>{theme === "dark" ? "暖炭深色" : "暖纸浅色"}</span>
                </button>
              </div>

              <div className="popover-row">
                <span className="popover-label">阅读字号</span>
                <div className="font-size-control" role="group" aria-label="聊天字号">
                  <button
                    type="button"
                    className="font-size-btn"
                    onClick={() => changeFontByStep(-1)}
                    disabled={fontIndex <= 0}
                    title="减小聊天字号"
                    aria-label="减小聊天字号"
                  >
                    A-
                  </button>
                  <span
                    className="font-size-value"
                    title={`当前聊天字号：${fontOption.label}（${fontOption.px}px）`}
                  >
                    {fontOption.label}
                  </span>
                  <button
                    type="button"
                    className="font-size-btn"
                    onClick={() => changeFontByStep(1)}
                    disabled={fontIndex >= CHAT_FONT_SIZES.length - 1}
                    title="增大聊天字号"
                    aria-label="增大聊天字号"
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="popover-row">
                <span className="popover-label">桌面通知</span>
                <button
                  type="button"
                  className={`btn btn-ghost popover-action ${desktopNotifyEnabled ? "active" : ""}`}
                  onClick={onToggleDesktopNotify}
                  aria-pressed={desktopNotifyEnabled}
                >
                  {desktopNotifyEnabled ? <IconBell size={13} /> : <IconBellOff size={13} />}
                  <span>{desktopNotifyEnabled ? "已开启" : "已关闭"}</span>
                </button>
              </div>

              <div className="popover-row">
                <span className="popover-label">完成提示音</span>
                <button
                  type="button"
                  className={`btn btn-ghost popover-action ${soundEnabled ? "active" : ""}`}
                  onClick={onToggleSound}
                  aria-pressed={soundEnabled}
                >
                  {soundEnabled ? <IconVolume size={13} /> : <IconVolumeOff size={13} />}
                  <span>{soundEnabled ? "开启" : "关闭"}</span>
                </button>
              </div>

              <div className="popover-divider" />

              <button
                type="button"
                className="btn btn-ghost popover-full-btn"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenPalette();
                }}
              >
                <IconCommand size={13} />
                <span>全局快捷指令 (Ctrl+K)</span>
              </button>

              <button
                type="button"
                className="btn btn-ghost popover-full-btn"
                onClick={() => {
                  setMenuOpen(false);
                  onExportMarkdown();
                }}
                disabled={!snapshot || snapshot.messages.length === 0}
              >
                <IconDownload size={13} />
                <span>导出当前对话 (.md)</span>
              </button>

              <button
                type="button"
                className="btn btn-ghost popover-full-btn"
                onClick={() => {
                  setMenuOpen(false);
                  onCompact();
                }}
                disabled={!snapshot || compacting}
                title="将当前上下文压缩为摘要"
              >
                <IconMinimize size={13} />
                <span>压缩当前上下文</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
