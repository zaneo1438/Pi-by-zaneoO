import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentMessage,
  ConnectionState,
  Notebook,
  SessionSummary,
  Snapshot,
} from "../types";
import { orderModelsForDisplay } from "../modelCatalog";
import { NOTEBOOK_COLOR_META } from "./NotebookDrawer";
import { QuotaWidget } from "./QuotaWidget";
import {
  IconChevronRight,
  IconFolder,
  IconPin,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSidebar,
  IconTrash,
  IconX,
  IconZap,
} from "./Icons";

const PINNED_KEY = "pi_pinned_sessions";
const SIDEBAR_COLLAPSED_KEY = "pi_sidebar_collapsed";
const EMPTY_MESSAGES: AgentMessage[] = [];

function timeAgo(ms: number): string {
  const diff = Date.now() - ms;
  const m = Math.floor(diff / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  return `${d} 天前`;
}

function loadPinnedIds(): string[] {
  try {
    const raw = window.localStorage.getItem(PINNED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

function savePinnedIds(ids: string[]): void {
  try {
    window.localStorage.setItem(PINNED_KEY, JSON.stringify(ids));
  } catch {
    /* ignore storage failures (e.g. private mode) */
  }
}

function loadSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

function byModifiedDesc(a: SessionSummary, b: SessionSummary): number {
  return b.modified - a.modified;
}

interface SidebarProps {
  snapshot: Snapshot | null;
  sessions: SessionSummary[];
  notebooks: Notebook[];
  connection: ConnectionState;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenPalette: () => void;
  onNewSession: () => void;
  onOpenSession: (path: string) => void;
  onDeleteSession: (path: string) => void;
  onSetModel: (provider: string, id: string) => void;
  onCycleModel: (direction: "forward" | "backward") => void;
  onSetThinkingLevel: (level: string) => void;
  onSetAutoCompaction: (enabled: boolean) => void;
  onSetAutoRetry: (enabled: boolean) => void;
}

function SidebarImpl({
  snapshot,
  sessions,
  notebooks,
  connection,
  mobileOpen,
  onCloseMobile,
  onOpenPalette,
  onNewSession,
  onOpenSession,
  onDeleteSession,
  onSetModel,
  onCycleModel,
  onSetThinkingLevel,
  onSetAutoCompaction,
  onSetAutoRetry,
}: SidebarProps) {
  const currentPath = snapshot?.sessionFile;
  const models = snapshot?.models ?? [];
  const modelOptions = useMemo(() => orderModelsForDisplay(models), [models]);

  const [pinnedIds, setPinnedIds] = useState<string[]>(loadPinnedIds);
  const [collapsed, setCollapsed] = useState<boolean>(loadSidebarCollapsed);
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  // 隐私对话功能已停用：历史遗留的隐私会话不在列表中展示，避免被切入。
  const visibleSessions = useMemo(
    () => sessions.filter((s) => !s.isPrivate),
    [sessions],
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return visibleSessions;
    return visibleSessions.filter((s) => {
      const title = (s.name || "").toLowerCase();
      const first = (s.firstMessage || "").toLowerCase();
      return title.includes(q) || first.includes(q);
    });
  }, [visibleSessions, searchQuery]);

  const pinnedSessions = useMemo(
    () => filteredSessions.filter((s) => pinnedSet.has(s.id)).sort(byModifiedDesc),
    [filteredSessions, pinnedSet],
  );
  const unpinnedSessions = useMemo(
    () => filteredSessions.filter((s) => !pinnedSet.has(s.id)).sort(byModifiedDesc),
    [filteredSessions, pinnedSet],
  );

  const togglePin = useCallback((id: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      savePinnedIds(next);
      return next;
    });
  }, []);

  const handleDeleteClick = useCallback(
    (s: SessionSummary) => {
      if (confirmDeleteId === s.id) {
        if (confirmTimerRef.current !== null) {
          window.clearTimeout(confirmTimerRef.current);
          confirmTimerRef.current = null;
        }
        setConfirmDeleteId(null);
        setPinnedIds((prev) => {
          if (!prev.includes(s.id)) return prev;
          const next = prev.filter((x) => x !== s.id);
          savePinnedIds(next);
          return next;
        });
        onDeleteSession(s.path);
        return;
      }
      setConfirmDeleteId(s.id);
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      confirmTimerRef.current = window.setTimeout(() => {
        setConfirmDeleteId(null);
        confirmTimerRef.current = null;
      }, 3500);
    },
    [confirmDeleteId, onDeleteSession],
  );

  const toggleCollapse = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        /* ignore storage failures */
      }
      return next;
    });
  }, []);

  const openSession = useCallback(
    (s: SessionSummary) => {
      onOpenSession(s.path);
      onCloseMobile();
    },
    [onOpenSession, onCloseMobile],
  );

  const notebookMap = useMemo(
    () => new Map(notebooks.map((nb) => [nb.id, nb])),
    [notebooks],
  );

  const renderSessionItem = (s: SessionSummary) => {
    const pinned = pinnedSet.has(s.id);
    const confirmingDelete = confirmDeleteId === s.id;
    const boundNb = s.notebookId ? notebookMap.get(s.notebookId) : undefined;
    return (
      <div
        key={s.id}
        className={`session-item ${s.path === currentPath ? "active" : ""} ${pinned ? "pinned" : ""} ${confirmingDelete ? "confirming-delete" : ""}`}
        onClick={() => openSession(s)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openSession(s);
          }
        }}
        title={s.firstMessage}
      >
        <div className="session-item-main">
          <div className="session-item-title">
            {s.name || s.firstMessage || s.id.slice(0, 8)}
          </div>
          <div className="session-item-meta">
            {boundNb && (
              <span className="session-nb-tag" title={`Gem：${boundNb.name}`}>
                <span
                  className="session-nb-dot"
                  style={{
                    background: NOTEBOOK_COLOR_META[boundNb.color]?.dot ?? "#d97757",
                  }}
                />
                <span>{boundNb.name}</span>
                <span>·</span>
              </span>
            )}
            <span>
              {s.messageCount} 条 · {timeAgo(s.modified)}
            </span>
          </div>
        </div>
        <div className="session-item-actions">
          <button
            type="button"
            className={`session-pin ${pinned ? "on" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              togglePin(s.id);
            }}
            title={pinned ? "取消置顶" : "置顶"}
            aria-label={pinned ? "取消置顶" : "置顶"}
            aria-pressed={pinned}
          >
            <IconPin size={12} />
          </button>
          <button
            type="button"
            className={`session-delete ${confirmingDelete ? "confirm" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              handleDeleteClick(s);
            }}
            title={confirmingDelete ? "再次点击确认删除该会话" : "删除会话"}
            aria-label={confirmingDelete ? "确认删除会话" : "删除会话"}
          >
            {confirmingDelete ? "确认" : <IconTrash size={12} />}
          </button>
        </div>
      </div>
    );
  };

  if (collapsed && !mobileOpen) {
    return (
      <aside className="sidebar collapsed">
        <div className="sidebar-rail">
          <button
            type="button"
            className="sidebar-rail-btn"
            onClick={toggleCollapse}
            title="展开侧边栏"
            aria-label="展开侧边栏"
          >
            <IconSidebar size={15} />
          </button>
          <button
            type="button"
            className="sidebar-rail-btn rail-new-btn"
            onClick={onNewSession}
            title="新建对话"
            aria-label="新建对话"
          >
            <IconPlus size={15} />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <>
      {mobileOpen && (
        <div className="sidebar-backdrop" onClick={onCloseMobile} aria-hidden="true" />
      )}
      <aside className={`sidebar ${mobileOpen ? "mobile-open" : ""}`}>
        <div className="sidebar-head">
          <div className="sidebar-head-top">
            <div className="brand">
              <span className="brand-mark">π</span>
              <span className="brand-name">Pi</span>
            </div>
            <button
              type="button"
              className="sidebar-collapse"
              onClick={mobileOpen ? onCloseMobile : toggleCollapse}
              title={mobileOpen ? "关闭侧边栏" : "折叠侧边栏"}
              aria-label={mobileOpen ? "关闭侧边栏" : "折叠侧边栏"}
            >
              {mobileOpen ? <IconX size={15} /> : <IconSidebar size={15} />}
            </button>
          </div>
          <div className="new-session-row">
            <button
              type="button"
              className="btn btn-new"
              onClick={() => {
                onNewSession();
                onCloseMobile();
              }}
            >
              <IconPlus size={14} />
              <span>新建对话</span>
            </button>
          </div>
        </div>

        <div className="sidebar-sessions">
          <div className="sidebar-label">
            <span>历史对话</span>
            <span className="conn-dot" data-state={connection} title={connection} />
            {visibleSessions.length > 0 && (
              <span className="session-count">{visibleSessions.length}</span>
            )}
          </div>
          {visibleSessions.length > 0 && (
            <div className="session-search-wrap">
              <span className="session-search-icon" aria-hidden="true">
                <IconSearch size={13} />
              </span>
              <input
                type="search"
                className="session-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索历史对话…"
                aria-label="搜索历史对话"
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="session-search-clear"
                  onClick={() => setSearchQuery("")}
                  title="清空搜索"
                  aria-label="清空搜索"
                >
                  <IconX size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className="session-search-kbd"
                  onClick={onOpenPalette}
                  title="打开全局快捷指令面板 (Ctrl+K)"
                >
                  Ctrl K
                </button>
              )}
            </div>
          )}
          <div className="session-list">
            {visibleSessions.length === 0 && (
              <div className="session-empty">暂无历史对话</div>
            )}
            {visibleSessions.length > 0 && filteredSessions.length === 0 && (
              <div className="session-empty">未找到匹配「{searchQuery}」的对话</div>
            )}
            {pinnedSessions.length > 0 && (
              <>
                <div className="session-group-label">置顶</div>
                {pinnedSessions.map(renderSessionItem)}
              </>
            )}
            {pinnedSessions.length > 0 && unpinnedSessions.length > 0 && (
              <div className="session-group-divider" />
            )}
            {unpinnedSessions.map(renderSessionItem)}
          </div>
        </div>

        <details className="settings-fold">
          <summary className="settings-summary">
            <span className="settings-summary-title">
              <IconSettings size={14} />
              <span>设置与额度</span>
            </span>
            <span className="settings-chevron">
              <IconChevronRight size={13} />
            </span>
          </summary>
          <div className="settings-body">
            <div className="settings-group">
              <div className="sidebar-label">模型</div>
              <div className="model-row">
                <select
                  className="select"
                  value={
                    snapshot?.model
                      ? JSON.stringify([snapshot.model.provider, snapshot.model.id])
                      : ""
                  }
                  onChange={(e) => {
                    try {
                      const [provider, id] = JSON.parse(e.target.value) as [string, string];
                      if (provider && id) onSetModel(provider, id);
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  {!snapshot?.model && <option value="">选择模型…</option>}
                  {modelOptions.map((m) => {
                    const val = JSON.stringify([m.provider, m.id]);
                    return (
                      <option key={val} value={val}>
                        {m.name} ({m.provider})
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="cycle-row">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => onCycleModel("backward")}
                >
                  ← 上一个
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => onCycleModel("forward")}
                >
                  下一个 →
                </button>
              </div>
              {models.some((m) => m.provider === "deepseek" && m.id === "deepseek-flash") && (
                <button
                  type="button"
                  className="btn flash-btn"
                  onClick={() => onSetModel("deepseek", "deepseek-flash")}
                  title="切换到快速的 DeepSeek V4.1 Flash 模型"
                >
                  <IconZap size={13} />
                  <span>使用 deepseek-flash</span>
                </button>
              )}
            </div>

            <div className="settings-group">
              <div className="sidebar-label">思考等级</div>
              <div className="thinking-chips">
                {(snapshot?.availableThinkingLevels ?? []).map((level) => (
                  <button
                    type="button"
                    key={level}
                    className={`chip ${snapshot?.thinkingLevel === level ? "active" : ""}`}
                    onClick={() => onSetThinkingLevel(level)}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-group">
              <div className="sidebar-label">选项</div>
              <label className="toggle-row">
                <input
                  type="checkbox"
                  checked={snapshot?.autoCompaction ?? false}
                  onChange={(e) => onSetAutoCompaction(e.target.checked)}
                />
                <span>自动压缩上下文</span>
              </label>
              <label className="toggle-row">
                <input
                  type="checkbox"
                  checked={snapshot?.autoRetry ?? false}
                  onChange={(e) => onSetAutoRetry(e.target.checked)}
                />
                <span>自动重试</span>
              </label>
            </div>

            <QuotaWidget
              messages={snapshot?.messages ?? EMPTY_MESSAGES}
              sessionId={snapshot?.sessionId}
            />
          </div>
        </details>

        <div className="sidebar-foot">
          {snapshot?.cwd && (
            <div className="cwd" title={snapshot.cwd}>
              <IconFolder size={12} />
              <span>{snapshot.cwd}</span>
            </div>
          )}
          <div className="sidebar-status">
            <span className="conn-dot" data-state={connection} />
            {connection === "connected"
              ? "已连接"
              : connection === "connecting"
                ? "连接中…"
                : "重连中…"}
          </div>
        </div>
      </aside>
    </>
  );
}

/**
 * 侧边栏只需要少量 snapshot 字段；用字段指纹做比较可避免流式输出时反复重渲染。
 */
function sidebarSnapshotKey(snapshot: Snapshot | null): string {
  if (!snapshot) return "null";
  const messages = snapshot.messages;
  const last = messages.length > 0 ? messages[messages.length - 1] : undefined;
  const usage = last?.usage;
  const modelKey = snapshot.model
    ? `${snapshot.model.provider}/${snapshot.model.id}/${snapshot.model.name}`
    : "";
  const modelsKey = snapshot.models.map((m) => `${m.provider}/${m.id}`).join(",");
  return [
    snapshot.sessionId ?? "",
    snapshot.sessionFile ?? "",
    snapshot.sessionName ?? "",
    snapshot.cwd,
    modelKey,
    modelsKey,
    snapshot.thinkingLevel,
    snapshot.availableThinkingLevels.join(","),
    snapshot.autoCompaction ? 1 : 0,
    snapshot.autoRetry ? 1 : 0,
    messages.length,
    last?.timestamp ?? "",
    last?.stopReason ?? "",
    usage?.input ?? "",
    usage?.output ?? "",
    usage?.cacheRead ?? "",
    usage?.cacheWrite ?? "",
    usage?.totalTokens ?? "",
    usage?.cost?.total ?? "",
  ].join("|");
}

function areSidebarPropsEqual(prev: SidebarProps, next: SidebarProps): boolean {
  if (
    prev.connection !== next.connection ||
    prev.mobileOpen !== next.mobileOpen ||
    prev.sessions !== next.sessions ||
    prev.notebooks !== next.notebooks ||
    prev.onCloseMobile !== next.onCloseMobile ||
    prev.onOpenPalette !== next.onOpenPalette ||
    prev.onNewSession !== next.onNewSession ||
    prev.onOpenSession !== next.onOpenSession ||
    prev.onDeleteSession !== next.onDeleteSession ||
    prev.onSetModel !== next.onSetModel ||
    prev.onCycleModel !== next.onCycleModel ||
    prev.onSetThinkingLevel !== next.onSetThinkingLevel ||
    prev.onSetAutoCompaction !== next.onSetAutoCompaction ||
    prev.onSetAutoRetry !== next.onSetAutoRetry
  ) {
    return false;
  }
  return sidebarSnapshotKey(prev.snapshot) === sidebarSnapshotKey(next.snapshot);
}

export const Sidebar = memo(SidebarImpl, areSidebarPropsEqual);
