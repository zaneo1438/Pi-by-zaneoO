import { useEffect, useState } from "react";
import type { MemoryEntry } from "../types";

export function MemoryPanel({
  entries,
  streaming,
  onSave,
  onDelete,
  onClose,
}: {
  entries: MemoryEntry[];
  streaming: boolean;
  onSave: (name: string, content: string) => void;
  onDelete: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [isNew, setIsNew] = useState(false);

  useEffect(() => {
    if (selected !== null) {
      const entry = entries.find((e) => e.name === selected);
      if (entry) {
        setName(entry.name);
        setContent(entry.content);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  function selectEntry(entry: MemoryEntry) {
    setSelected(entry.name);
    setIsNew(false);
    setName(entry.name);
    setContent(entry.content);
  }

  function newEntry() {
    setSelected(null);
    setIsNew(true);
    setName("");
    setContent("");
  }

  function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(trimmed, content);
    setSelected(trimmed);
    setIsNew(false);
  }

  function remove() {
    if (!selected) return;
    onDelete(selected);
    setSelected(null);
    setName("");
    setContent("");
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-title">长期记忆</div>
            <div className="modal-sub">
              以 Markdown 笔记形式注入到每次对话的系统提示词中。
            </div>
          </div>
          <div className="modal-actions">
            <button className="btn btn-ghost" onClick={newEntry}>
              + 新建
            </button>
            <button className="btn btn-ghost" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div className="memory-list">
            {entries.length === 0 && (
              <div className="memory-empty">暂无记忆，新建一条开始吧。</div>
            )}
            {entries.map((entry) => (
              <button
                key={entry.fileName}
                className={`memory-item ${selected === entry.name ? "active" : ""}`}
                onClick={() => selectEntry(entry)}
              >
                <div className="memory-item-name">{entry.name}</div>
                <div className="memory-item-meta">
                  {entry.size} B · {new Date(entry.modified).toLocaleDateString("zh-CN")}
                </div>
              </button>
            ))}
          </div>

          <div className="memory-editor">
            <div className="memory-field">
              <label className="memory-label">名称</label>
              <input
                className="memory-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="记忆名称"
              />
            </div>
            <label className="memory-label">内容（Markdown）</label>
            <textarea
              className="memory-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={"# 需要记住什么\n\n写下希望 Pi 记住的内容…"}
              spellCheck={false}
            />
            <div className="memory-editor-actions">
              {selected && !isNew && (
                <button className="btn btn-danger" onClick={remove}>
                  删除
                </button>
              )}
              <div className="spacer" />
              {streaming && (
                <span className="memory-warn">智能体正在工作——空闲后记忆会自动生效。</span>
              )}
              <button
                className="btn btn-primary"
                onClick={save}
                disabled={!name.trim()}
                title={streaming ? "当前运行结束后记忆才会生效" : undefined}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
