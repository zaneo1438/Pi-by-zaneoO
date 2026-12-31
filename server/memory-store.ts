import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export interface MemoryEntry {
  name: string;
  fileName: string;
  content: string;
  size: number;
  modified: number;
}

/**
 * File-backed long-term memory.
 *
 * Each memory entry is a single Markdown file in `dir`. The combined content is
 * injected into the system prompt on every request via the resource loader, so
 * memory is available in every conversation. Entries can be viewed, edited, and
 * deleted from the web UI.
 */
export class MemoryStore {
  constructor(private readonly dir: string) {}

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true });
  }

  private sanitizeName(name: string): string {
    const cleaned = name
      .trim()
      .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, "_")
      .replace(/^\.+/, "");
    return cleaned || "untitled";
  }

  private fileFor(name: string): string {
    return join(this.dir, `${this.sanitizeName(name)}.md`);
  }

  list(): MemoryEntry[] {
    this.ensureDir();
    const entries: MemoryEntry[] = [];
    for (const fileName of readdirSync(this.dir)) {
      if (!fileName.endsWith(".md")) continue;
      const path = join(this.dir, fileName);
      try {
        const info = statSync(path);
        if (!info.isFile()) continue;
        const content = readFileSync(path, "utf-8");
        entries.push({
          name: fileName.slice(0, -3),
          fileName,
          content,
          size: info.size,
          modified: info.mtimeMs,
        });
      } catch {
        /* skip unreadable file */
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  }

  save(name: string, content: string): void {
    this.ensureDir();
    writeFileSync(this.fileFor(name), content, "utf-8");
  }

  remove(name: string): void {
    this.ensureDir();
    rmSync(this.fileFor(name), { force: true });
  }

  exists(name: string): boolean {
    return existsSync(this.fileFor(name));
  }

  /**
   * Build the system-prompt fragment injected into every request.
   * Synchronous so it can be used from the resource loader's
   * `appendSystemPromptOverride` callback.
   */
  combinedPromptSync(): string {
    const entries = this.list();
    if (entries.length === 0) return "";
    const sections = entries
      .map((entry) => `### ${entry.name}\n${entry.content}`)
      .join("\n\n");
    return [
      "## Long-term memory (user-maintained)",
      "",
      "The following notes are the user's long-term memory. Use them to inform",
      "your work and answers, but remember the user can view, edit, or delete",
      "them at any time. If a memory conflicts with the user's latest request,",
      "follow the latest request.",
      "",
      sections,
    ].join("\n");
  }
}
