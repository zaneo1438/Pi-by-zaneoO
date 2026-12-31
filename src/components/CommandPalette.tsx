import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelInfo, Notebook, SessionSummary } from "../types";
import { orderModelsForDisplay } from "../modelCatalog";
import { NOTEBOOK_COLOR_META, renderNotebookIcon } from "./NotebookDrawer";
import type { ThemeMode } from "../theme";
import {
  IconBook,
  IconDownload,
  IconGamepad,
  IconMinimize,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSparkles,
  IconSun,
} from "./Icons";

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  icon: ReactNode;
  keywords: string;
  run: () => void;
}

export function CommandPalette({
  open,
  models,
  currentModel,
  notebooks,
  activeNotebookId,
  sessions,
  theme,
  onClose,
  onNewSession,
  onOpenSession,
  onSetModel,
  onSelectNotebook,
  onToggleNotebookDrawer,
  onOpenMemory,
  onOpenGame,
  onExportMarkdown,
  onToggleTheme,
  onCompact,
}: {
  open: boolean;
  models: ModelInfo[];
  currentModel: ModelInfo | null;
  notebooks: Notebook[];
  activeNotebookId: string | null;
  sessions: SessionSummary[];
  theme: ThemeMode;
  onClose: () => void;
  onNewSession: () => void;
  onOpenSession: (path: string) => void;
  onSetModel: (provider: string, id: string) => void;
  onSelectNotebook: (id: string | null) => void;
  onToggleNotebookDrawer: () => void;
  onOpenMemory: () => void;
  onOpenGame: () => void;
  onExportMarkdown: () => void;
  onToggleTheme: () => void;
  onCompact: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const orderedModels = useMemo(() => orderModelsForDisplay(models), [models]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [
      {
        id: "act-new",
        group: "快捷操作",
        title: "新建对话",
        subtitle: "开启一个新的空白会话",
        icon: <IconPlus size={14} />,
        keywords: "new session 新建 对话",
        run: onNewSession,
      },
      {
        id: "act-notebook",
        group: "快捷操作",
        title: "打开 / 收起 Gem 笔记本工作台",
        subtitle: "Ctrl+J · 双栏研读手记、专属资料库与角色设定",
        icon: <IconBook size={14} />,
        keywords: "gem notebook 笔记本 手记 知识库",
        run: onToggleNotebookDrawer,
      },
      {
        id: "act-game",
        group: "快捷操作",
        title: "打开 π 跳跳乐小游戏",
        subtitle: "等模型回复时摸鱼跳一跳",
        icon: <IconGamepad size={14} />,
        keywords: "game jump 游戏 跳跳乐 跳一跳 摸鱼",
        run: onOpenGame,
      },
      {
        id: "act-export",
        group: "快捷操作",
        title: "导出当前对话为 Markdown (.md)",
        subtitle: "保存完整提问、思考折叠块与回答",
        icon: <IconDownload size={14} />,
        keywords: "export markdown 导出 下载 笔记",
        run: onExportMarkdown,
      },
      {
        id: "act-theme",
        group: "快捷操作",
        title: theme === "dark" ? "切换到暖纸浅色外观" : "切换到暖炭深色外观",
        subtitle: "一键切换护眼阅读主题",
        icon: theme === "dark" ? <IconSun size={14} /> : <IconMoon size={14} />,
        keywords: "theme dark light 主题 深色 浅色 暖纸",
        run: onToggleTheme,
      },
      {
        id: "act-memory",
        group: "快捷操作",
        title: "管理全局长期记忆",
        subtitle: "跨所有会话生效的个人背景与回答偏好",
        icon: <IconBook size={14} />,
        keywords: "memory 长期记忆 偏好",
        run: onOpenMemory,
      },
      {
        id: "act-compact",
        group: "快捷操作",
        title: "压缩当前上下文",
        subtitle: "将长历史总结为摘要，节省上下文窗口",
        icon: <IconMinimize size={14} />,
        keywords: "compact 压缩 上下文",
        run: onCompact,
      },
    ];

    for (const nb of notebooks) {
      const isMounted = activeNotebookId === nb.id;
      list.push({
        id: `nb-${nb.id}`,
        group: "Gem 笔记本",
        title: `${isMounted ? "卸下" : "挂载"}：${nb.name}`,
        subtitle: nb.description || "切换当前会话绑定的 Gem 笔记本",
        icon: (
          <span style={{ color: NOTEBOOK_COLOR_META[nb.color]?.dot }}>
            {renderNotebookIcon(nb.icon, 14)}
          </span>
        ),
        keywords: `gem notebook 笔记本 ${nb.name} ${nb.description}`,
        run: () => onSelectNotebook(isMounted ? null : nb.id),
      });
    }

    for (const m of orderedModels) {
      const isCurrent =
        currentModel?.provider === m.provider && currentModel?.id === m.id;
      list.push({
        id: `model-${m.provider}-${m.id}`,
        group: "切换模型",
        title: `${m.name}${isCurrent ? "（当前）" : ""}`,
        subtitle: m.provider,
        icon: <IconSparkles size={14} />,
        keywords: `model 模型 ${m.name} ${m.id} ${m.provider}`,
        run: () => onSetModel(m.provider, m.id),
      });
    }

    for (const s of sessions.filter((x) => !x.isPrivate).slice(0, 25)) {
      const title = s.name || s.firstMessage || s.id.slice(0, 8);
      list.push({
        id: `sess-${s.id}`,
        group: "跳转历史对话",
        title,
        subtitle: `${s.messageCount} 条消息`,
        icon: <IconSearch size={13} />,
        keywords: `session 会话 ${title} ${s.firstMessage}`,
        run: () => onOpenSession(s.path),
      });
    }

    return list;
  }, [
    activeNotebookId,
    currentModel?.id,
    currentModel?.provider,
    notebooks,
    onCompact,
    onExportMarkdown,
    onNewSession,
    onOpenGame,
    onOpenMemory,
    onOpenSession,
    onSelectNotebook,
    onSetModel,
    onToggleNotebookDrawer,
    onToggleTheme,
    orderedModels,
    sessions,
    theme,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 18);
    return allItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle ?? "").toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const safeIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  return (
    <div className="palette-overlay" onClick={onClose}>
      <div
        className="palette-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="快捷指令面板"
      >
        <div className="palette-input-row">
          <IconSearch size={15} />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入指令、模型名、Gem 笔记本或搜索历史对话…"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) =>
                  filtered.length > 0 ? (i + 1) % filtered.length : 0,
                );
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) =>
                  filtered.length > 0
                    ? (i - 1 + filtered.length) % filtered.length
                    : 0,
                );
              } else if (e.key === "Enter" && filtered[safeIndex]) {
                e.preventDefault();
                const target = filtered[safeIndex];
                onClose();
                target.run();
              }
            }}
          />
          <kbd className="palette-kbd">ESC</kbd>
        </div>

        <div className="palette-list">
          {filtered.length === 0 && (
            <div className="palette-empty">没有找到匹配的指令或对话</div>
          )}
          {filtered.map((item, idx) => {
            const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
            return (
              <div key={item.id}>
                {item.group !== prevGroup && (
                  <div className="palette-group-title">{item.group}</div>
                )}
                <button
                  type="button"
                  className={`palette-item ${idx === safeIndex ? "active" : ""}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onClose();
                    item.run();
                  }}
                >
                  <span className="palette-item-icon">{item.icon}</span>
                  <span className="palette-item-main">
                    <span className="palette-item-title">{item.title}</span>
                    {item.subtitle && (
                      <span className="palette-item-sub">{item.subtitle}</span>
                    )}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
