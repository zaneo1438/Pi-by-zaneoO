import type { AgentMessage, ContentBlock, Snapshot } from "./types";

function blocksToMarkdown(content: string | ContentBlock[] | undefined): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const b of content) {
    if (b.type === "text" && b.text.trim()) {
      parts.push(b.text.trim());
    } else if (b.type === "thinking" && !b.redacted && b.thinking.trim()) {
      parts.push(
        `<details>\n<summary>思考过程</summary>\n\n${b.thinking.trim()}\n\n</details>`,
      );
    } else if (b.type === "toolCall") {
      parts.push(`> 调用工具 \`${b.name}\``);
    }
  }
  return parts.join("\n\n");
}

export function exportSessionAsMarkdown(
  snapshot: Snapshot,
  notebookName?: string | null,
): void {
  const title = snapshot.sessionName?.trim() || "Pi 对话记录";
  const dateStr = new Date().toLocaleString("zh-CN", { hour12: false });
  const headerLines = [
    `# ${title}`,
    "",
    `- 导出时间：${dateStr}`,
    snapshot.model ? `- 当前模型：${snapshot.model.name} (${snapshot.model.provider})` : "",
    notebookName ? `- 挂载 Gem 笔记本：${notebookName}` : "",
    `- 工作目录：\`${snapshot.cwd}\``,
    "",
    "---",
    "",
  ].filter((line) => line !== undefined);

  const sections: string[] = [];
  for (const msg of snapshot.messages as AgentMessage[]) {
    if (msg.role === "user") {
      const body = blocksToMarkdown(msg.content);
      if (body) sections.push(`## 提问\n\n${body}`);
    } else if (msg.role === "assistant") {
      const body = blocksToMarkdown(msg.content);
      const modelTag = msg.model ? `（${msg.model}）` : "";
      if (body) sections.push(`## Pi 回答${modelTag}\n\n${body}`);
    }
  }

  const fullMarkdown = `${headerLines.join("\n")}${sections.join("\n\n---\n\n")}\n`;
  const safeName = title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 48) || "pi-session";
  const blob = new Blob([fullMarkdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safeName}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
