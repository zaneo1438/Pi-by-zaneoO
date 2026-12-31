import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Notebook,
  NotebookColor,
  NotebookIcon,
  NotebookSource,
} from "../types";
import {
  isLegacyOfficeExtension,
  isSupportedDocumentExtension,
} from "../documentParsing";
import { parseFileOffMainThread } from "../documentParsingClient";
import { Markdown } from "./Markdown";
import {
  IconBook,
  IconCheck,
  IconCode,
  IconDownload,
  IconEdit,
  IconEye,
  IconFlask,
  IconLayers,
  IconPaperclip,
  IconPlus,
  IconSparkles,
  IconTrash,
  IconX,
} from "./Icons";

export const NOTEBOOK_COLOR_META: Record<
  NotebookColor,
  { label: string; dot: string }
> = {
  terracotta: { label: "陶土红", dot: "#d97757" },
  sage: { label: "鼠尾草绿", dot: "#5c9a74" },
  amber: { label: "暖琥珀", dot: "#d4943a" },
  slate: { label: "岩板蓝", dot: "#6485a6" },
  plum: { label: "梅子紫", dot: "#9a6ea8" },
};

export function renderNotebookIcon(icon: NotebookIcon, size = 14) {
  switch (icon) {
    case "flask":
      return <IconFlask size={size} />;
    case "code":
      return <IconCode size={size} />;
    case "sparkles":
      return <IconSparkles size={size} />;
    case "layers":
      return <IconLayers size={size} />;
    case "book":
    default:
      return <IconBook size={size} />;
  }
}

type DrawerTab = "scratchpad" | "sources" | "persona";

function getExtension(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot >= 0 ? lower.slice(dot + 1) : "";
}

function downloadMarkdownFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".md") ? filename : `${filename}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface SaveNotebookPayload {
  id?: string;
  name: string;
  icon?: NotebookIcon;
  color?: NotebookColor;
  description?: string;
  instructions?: string;
  sources?: NotebookSource[];
  scratchpad?: string;
}

export function NotebookDrawer({
  notebooks,
  activeNotebookId,
  streaming,
  onSelectNotebook,
  onSaveNotebook,
  onDeleteNotebook,
  onNotice,
  onClose,
}: {
  notebooks: Notebook[];
  activeNotebookId: string | null;
  streaming: boolean;
  onSelectNotebook: (id: string | null) => void;
  onSaveNotebook: (nb: SaveNotebookPayload) => void;
  onDeleteNotebook: (id: string) => void;
  onNotice: (text: string, level?: "info" | "warn" | "error") => void;
  onClose: () => void;
}) {
  const [viewingId, setViewingId] = useState<string | null>(
    activeNotebookId ?? notebooks[0]?.id ?? null,
  );
  const [tab, setTab] = useState<DrawerTab>("scratchpad");
  const [scratchPreview, setScratchPreview] = useState(false);

  // Local editable fields for currently viewed notebook
  const current = useMemo(
    () => notebooks.find((n) => n.id === viewingId) ?? notebooks[0] ?? null,
    [notebooks, viewingId],
  );

  const [scratchpad, setScratchpad] = useState(current?.scratchpad ?? "");
  const [name, setName] = useState(current?.name ?? "");
  const [description, setDescription] = useState(current?.description ?? "");
  const [icon, setIcon] = useState<NotebookIcon>(current?.icon ?? "book");
  const [color, setColor] = useState<NotebookColor>(current?.color ?? "terracotta");
  const [instructions, setInstructions] = useState(current?.instructions ?? "");
  const [savedFlash, setSavedFlash] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Adding/editing a source
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceContent, setSourceContent] = useState("");
  const [importingDoc, setImportingDoc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scratchTimerRef = useRef<number | null>(null);

  // Sync viewingId when activeNotebookId changes externally
  useEffect(() => {
    if (activeNotebookId && notebooks.some((n) => n.id === activeNotebookId)) {
      setViewingId(activeNotebookId);
    } else if (!current && notebooks.length > 0) {
      setViewingId(notebooks[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNotebookId, notebooks.length]);

  // Populate editor fields when switching viewed notebook or receiving external clips
  useEffect(() => {
    if (!current) return;
    setScratchpad(current.scratchpad);
    setName(current.name);
    setDescription(current.description);
    setIcon(current.icon);
    setColor(current.color);
    setInstructions(current.instructions);
    setConfirmDelete(false);
    setEditingSourceId(null);
  }, [
    current?.id,
    current?.updatedAt,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  useEffect(() => {
    return () => {
      if (scratchTimerRef.current !== null) {
        window.clearTimeout(scratchTimerRef.current);
      }
    };
  }, []);

  function flashSaved() {
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1200);
  }

  function handleScratchpadChange(val: string) {
    setScratchpad(val);
    if (!current) return;
    const targetId = current.id;
    const targetName = current.name;
    if (scratchTimerRef.current !== null) {
      window.clearTimeout(scratchTimerRef.current);
    }
    scratchTimerRef.current = window.setTimeout(() => {
      onSaveNotebook({ id: targetId, name: targetName, scratchpad: val });
      flashSaved();
    }, 650);
  }

  function handleCreateNew() {
    const newName = `新 Gem 笔记本 ${notebooks.length + 1}`;
    onSaveNotebook({
      name: newName,
      icon: "sparkles",
      color: "amber",
      description: "专属角色设定与研读知识库",
      instructions: "请围绕本笔记本的知识库资料与研究主题提供结论先行、严谨清晰的回答。",
      sources: [],
      scratchpad: `# ${newName}\n\n`,
    });
    setTab("persona");
  }

  function handleSavePersona() {
    if (!current) return;
    const trimmed = name.trim() || "未命名笔记本";
    onSaveNotebook({
      id: current.id,
      name: trimmed,
      icon,
      color,
      description: description.trim(),
      instructions,
    });
    flashSaved();
  }

  function handleToggleMount() {
    if (!current) return;
    if (activeNotebookId === current.id) {
      onSelectNotebook(null);
      onNotice(`已从当前对话卸下「${current.name}」`, "info");
    } else {
      onSelectNotebook(current.id);
      onNotice(`已挂载「${current.name}」到当前对话`, "info");
    }
  }

  function startNewSource() {
    setEditingSourceId("__new__");
    setSourceTitle("");
    setSourceContent("");
  }

  function startEditSource(src: NotebookSource) {
    setEditingSourceId(src.id);
    setSourceTitle(src.title);
    setSourceContent(src.content);
  }

  function saveSource() {
    if (!current) return;
    const title = sourceTitle.trim() || "未命名资料";
    const content = sourceContent.trim();
    if (!content) {
      onNotice("资料内容不能为空", "warn");
      return;
    }
    let nextSources: NotebookSource[];
    if (editingSourceId === "__new__") {
      nextSources = [
        ...current.sources,
        {
          id: `src-${Date.now().toString(36)}`,
          title,
          content,
          enabled: true,
          updatedAt: Date.now(),
        },
      ];
    } else {
      nextSources = current.sources.map((s) =>
        s.id === editingSourceId
          ? { ...s, title, content, updatedAt: Date.now() }
          : s,
      );
    }
    onSaveNotebook({ id: current.id, name: current.name, sources: nextSources });
    setEditingSourceId(null);
    flashSaved();
  }

  function toggleSourceEnabled(srcId: string) {
    if (!current) return;
    const nextSources = current.sources.map((s) =>
      s.id === srcId ? { ...s, enabled: !s.enabled, updatedAt: Date.now() } : s,
    );
    onSaveNotebook({ id: current.id, name: current.name, sources: nextSources });
  }

  function deleteSource(srcId: string) {
    if (!current) return;
    const nextSources = current.sources.filter((s) => s.id !== srcId);
    onSaveNotebook({ id: current.id, name: current.name, sources: nextSources });
    if (editingSourceId === srcId) setEditingSourceId(null);
  }

  async function handleImportFiles(files: File[]) {
    if (!current || files.length === 0) return;
    setImportingDoc(true);
    const added: NotebookSource[] = [];
    try {
      for (const file of files) {
        const ext = getExtension(file.name);
        if (isLegacyOfficeExtension(ext)) {
          onNotice(`暂不支持旧版 .ppt（${file.name}），请另存为 .pptx 或 PDF`, "warn");
          continue;
        }
        const isDoc = isSupportedDocumentExtension(ext);
        const parsed = await parseFileOffMainThread(
          isDoc ? "document" : "text",
          file,
          ext || "txt",
          {},
        );
        if (parsed.content.trim()) {
          added.push({
            id: `src-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title: file.name,
            content: parsed.content.slice(0, 120_000),
            enabled: true,
            updatedAt: Date.now(),
          });
        }
      }
      if (added.length > 0) {
        onSaveNotebook({
          id: current.id,
          name: current.name,
          sources: [...current.sources, ...added],
        });
        onNotice(`已导入 ${added.length} 份资料到「${current.name}」`, "info");
        flashSaved();
      }
    } catch (err) {
      onNotice(
        `导入资料失败：${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    } finally {
      setImportingDoc(false);
    }
  }

  const isMounted = Boolean(current && activeNotebookId === current.id);
  const enabledCount = current ? current.sources.filter((s) => s.enabled).length : 0;

  return (
    <aside className="notebook-drawer" aria-label="Gem 笔记本工作台">
      <div className="nb-head">
        <div className="nb-head-top">
          <div className="nb-brand">
            <span
              className="nb-color-dot"
              style={{
                background: current
                  ? NOTEBOOK_COLOR_META[current.color]?.dot ?? "#d97757"
                  : "#d97757",
              }}
            />
            <span className="nb-head-label">Gem 笔记本</span>
            {savedFlash && (
              <span className="nb-saved-pill">
                <IconCheck size={11} /> 已保存
              </span>
            )}
          </div>
          <div className="nb-head-actions">
            <button
              type="button"
              className="btn btn-ghost nb-icon-btn"
              onClick={handleCreateNew}
              title="新建 Gem 笔记本"
            >
              <IconPlus size={14} />
              <span>新建</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost nb-close-btn"
              onClick={onClose}
              title="收起笔记本侧栏 (Ctrl+J)"
              aria-label="收起笔记本侧栏"
            >
              <IconX size={15} />
            </button>
          </div>
        </div>

        {notebooks.length > 0 && (
          <div className="nb-selector-row">
            <select
              className="nb-select"
              value={current?.id ?? ""}
              onChange={(e) => setViewingId(e.target.value)}
              aria-label="选择笔记本"
            >
              {notebooks.map((nb) => (
                <option key={nb.id} value={nb.id}>
                  {nb.name}
                  {activeNotebookId === nb.id ? "（已挂载）" : ""}
                </option>
              ))}
            </select>

            {current && (
              <button
                type="button"
                className={`nb-mount-btn ${isMounted ? "mounted" : ""}`}
                onClick={handleToggleMount}
                title={
                  isMounted
                    ? "当前对话正在使用该 Gem 的设定与知识库，点击可卸下"
                    : "将该 Gem 的角色设定与知识库挂载到当前对话"
                }
              >
                <span className="nb-mount-dot" />
                <span>{isMounted ? "已挂载" : "挂载对话"}</span>
              </button>
            )}
          </div>
        )}

        {current?.description && (
          <div className="nb-desc">{current.description}</div>
        )}

        <div className="nb-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "scratchpad"}
            className={`nb-tab ${tab === "scratchpad" ? "active" : ""}`}
            onClick={() => setTab("scratchpad")}
          >
            研读手记
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sources"}
            className={`nb-tab ${tab === "sources" ? "active" : ""}`}
            onClick={() => setTab("sources")}
          >
            知识源 ({enabledCount}/{current?.sources.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "persona"}
            className={`nb-tab ${tab === "persona" ? "active" : ""}`}
            onClick={() => setTab("persona")}
          >
            Gem 设定
          </button>
        </div>
      </div>

      {!current ? (
        <div className="nb-empty">
          <p>还没有 Gem 笔记本，点击右上角「新建」创建一个专属研读助手吧。</p>
        </div>
      ) : (
        <div className="nb-body">
          {tab === "scratchpad" && (
            <div className="nb-scratchpad-pane">
              <div className="nb-pane-toolbar">
                <span className="nb-pane-hint">
                  可随时记录，也可在左侧对话划词或点「摘录」一键收入
                </span>
                <div className="nb-pane-btns">
                  <button
                    type="button"
                    className={`nb-mini-btn ${scratchPreview ? "active" : ""}`}
                    onClick={() => setScratchPreview((v) => !v)}
                    title={scratchPreview ? "切换回编辑模式" : "Markdown 排版预览"}
                  >
                    {scratchPreview ? <IconEdit size={12} /> : <IconEye size={12} />}
                    <span>{scratchPreview ? "编辑" : "预览"}</span>
                  </button>
                  <button
                    type="button"
                    className="nb-mini-btn"
                    onClick={() =>
                      downloadMarkdownFile(`${current.name}-手记.md`, scratchpad)
                    }
                    disabled={!scratchpad.trim()}
                    title="导出手记为本地 Markdown 文件"
                  >
                    <IconDownload size={12} />
                    <span>导出</span>
                  </button>
                </div>
              </div>

              {scratchPreview ? (
                <div className="nb-scratchpad-preview">
                  {scratchpad.trim() ? (
                    <Markdown text={scratchpad} />
                  ) : (
                    <em className="muted">手记还是空的，切换到编辑模式写点什么吧…</em>
                  )}
                </div>
              ) : (
                <textarea
                  className="nb-scratchpad-area"
                  value={scratchpad}
                  onChange={(e) => handleScratchpadChange(e.target.value)}
                  placeholder={"# 研读手记\n\n支持 Markdown 与 LaTeX 公式（$...$），自动保存…"}
                  spellCheck={false}
                />
              )}
            </div>
          )}

          {tab === "sources" && (
            <div className="nb-sources-pane">
              <div className="nb-sources-actions">
                <button
                  type="button"
                  className="btn nb-source-add-btn"
                  onClick={startNewSource}
                >
                  <IconPlus size={13} />
                  <span>手动添资料</span>
                </button>
                <button
                  type="button"
                  className="btn nb-source-add-btn"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={importingDoc}
                >
                  <IconPaperclip size={13} />
                  <span>{importingDoc ? "导入中…" : "导入文档"}</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = e.target.files ? Array.from(e.target.files) : [];
                    if (files.length > 0) void handleImportFiles(files);
                    e.target.value = "";
                  }}
                />
              </div>

              {editingSourceId && (
                <div className="nb-source-editor">
                  <input
                    className="nb-input"
                    value={sourceTitle}
                    onChange={(e) => setSourceTitle(e.target.value)}
                    placeholder="资料标题（如：BVDV 反向遗传学综述要点）"
                  />
                  <textarea
                    className="nb-textarea"
                    rows={6}
                    value={sourceContent}
                    onChange={(e) => setSourceContent(e.target.value)}
                    placeholder="粘贴背景资料、文献摘要、术语表或代码规范…"
                  />
                  <div className="nb-source-editor-foot">
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setEditingSourceId(null)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={saveSource}
                    >
                      保存资料
                    </button>
                  </div>
                </div>
              )}

              {current.sources.length === 0 && !editingSourceId && (
                <div className="nb-empty-box">
                  还没有知识源。导入 PDF / Word / Markdown 或把重要回答存为知识源后，挂载该 Gem 时 Pi 会自动参考它们。
                </div>
              )}

              <div className="nb-source-list">
                {current.sources.map((src) => (
                  <div
                    key={src.id}
                    className={`nb-source-card ${src.enabled ? "" : "disabled"}`}
                  >
                    <div className="nb-source-card-top">
                      <label className="nb-source-check">
                        <input
                          type="checkbox"
                          checked={src.enabled}
                          onChange={() => toggleSourceEnabled(src.id)}
                        />
                        <span className="nb-source-title" title={src.title}>
                          {src.title}
                        </span>
                      </label>
                      <div className="nb-source-btns">
                        <button
                          type="button"
                          className="nb-mini-icon"
                          onClick={() => startEditSource(src)}
                          title="编辑资料"
                        >
                          <IconEdit size={12} />
                        </button>
                        <button
                          type="button"
                          className="nb-mini-icon danger"
                          onClick={() => deleteSource(src.id)}
                          title="删除资料"
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="nb-source-preview">
                      {src.content.slice(0, 110)}
                      {src.content.length > 110 ? "…" : ""}
                    </div>
                    <div className="nb-source-meta">
                      约{" "}
                      {src.content.length >= 1000
                        ? `${(src.content.length / 1000).toFixed(1)}k`
                        : src.content.length}{" "}
                      字 · {src.enabled ? "已注入上下文" : "已暂停注入"}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "persona" && (
            <div className="nb-persona-pane">
              <div className="nb-field">
                <label className="nb-label">Gem 名称</label>
                <input
                  className="nb-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：分子病毒学文献搭档"
                />
              </div>

              <div className="nb-field">
                <label className="nb-label">一句话简介</label>
                <input
                  className="nb-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="简短描述这个笔记本的用途"
                />
              </div>

              <div className="nb-field-row">
                <div className="nb-field">
                  <label className="nb-label">图标</label>
                  <div className="nb-swatch-row">
                    {(["book", "flask", "sparkles", "code", "layers"] as NotebookIcon[]).map(
                      (ic) => (
                        <button
                          key={ic}
                          type="button"
                          className={`nb-icon-choice ${icon === ic ? "active" : ""}`}
                          onClick={() => setIcon(ic)}
                        >
                          {renderNotebookIcon(ic, 14)}
                        </button>
                      ),
                    )}
                  </div>
                </div>

                <div className="nb-field">
                  <label className="nb-label">主题色标</label>
                  <div className="nb-swatch-row">
                    {(Object.keys(NOTEBOOK_COLOR_META) as NotebookColor[]).map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`nb-color-choice ${color === c ? "active" : ""}`}
                        onClick={() => setColor(c)}
                        title={NOTEBOOK_COLOR_META[c].label}
                      >
                        <span style={{ background: NOTEBOOK_COLOR_META[c].dot }} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="nb-field nb-field-grow">
                <label className="nb-label">专属角色指令（System Instructions）</label>
                <textarea
                  className="nb-textarea nb-instructions-area"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="定义该 Gem 的专业视角、回答深度、分析框架或输出格式要求…"
                  spellCheck={false}
                />
              </div>

              {streaming && isMounted && (
                <div className="nb-streaming-note">
                  当前轮回复结束后，新的 Gem 设定会自动生效。
                </div>
              )}

              <div className="nb-persona-foot">
                <button
                  type="button"
                  className={`btn ${confirmDelete ? "btn-danger" : "btn-ghost"}`}
                  onClick={() => {
                    if (!confirmDelete) {
                      setConfirmDelete(true);
                      return;
                    }
                    onDeleteNotebook(current.id);
                    setConfirmDelete(false);
                  }}
                >
                  <IconTrash size={13} />
                  <span>{confirmDelete ? "再次点击确认删除" : "删除"}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleSavePersona}
                >
                  保存设定
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
