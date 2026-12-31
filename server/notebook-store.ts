import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

export type NotebookIcon = "book" | "flask" | "sparkles" | "code" | "layers";
export type NotebookColor = "terracotta" | "sage" | "amber" | "slate" | "plum";

export interface NotebookSource {
  id: string;
  title: string;
  content: string;
  enabled: boolean;
  updatedAt: number;
}

export interface Notebook {
  id: string;
  name: string;
  icon: NotebookIcon;
  color: NotebookColor;
  description: string;
  instructions: string;
  sources: NotebookSource[];
  scratchpad: string;
  createdAt: number;
  updatedAt: number;
}

export interface SaveNotebookInput {
  id?: string;
  name: string;
  icon?: NotebookIcon;
  color?: NotebookColor;
  description?: string;
  instructions?: string;
  sources?: NotebookSource[];
  scratchpad?: string;
}

const VALID_ICONS = new Set<NotebookIcon>(["book", "flask", "sparkles", "code", "layers"]);
const VALID_COLORS = new Set<NotebookColor>(["terracotta", "sage", "amber", "slate", "plum"]);

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const STARTER_NOTEBOOKS: Array<Omit<Notebook, "id" | "createdAt" | "updatedAt">> = [
  {
    name: "预防兽医 · 文献精读",
    icon: "flask",
    color: "terracotta",
    description: "直切病毒学/免疫学机制、实验设计与反向遗传学策略评估",
    instructions: [
      "你是预防兽医学与分子病毒学方向的文献精读搭档。",
      "1. 结论先行：开篇直接指出文献的核心科学假说、关键实验证据链与方法学优劣。",
      "2. 聚焦机制：重点拆解病毒基因组结构、宿主互作通路、黏膜/体液/细胞免疫应答或反向遗传学构建策略（如 ISA 等），跳过泛化科普。",
      "3. 严谨标注：专业术语首次出现保留英文全称与缩写；明确区分文献实证结论与机制外推。",
    ].join("\n"),
    sources: [
      {
        id: "src-paper-checklist",
        title: "文献四维拆解清单",
        content:
          "1. 核心问题与研究空白\n2. 关键实验设计与对照设置\n3. 核心机制发现与数据支撑\n4. 局限性、可复现性与潜在改进方向",
        enabled: true,
        updatedAt: Date.now(),
      },
    ],
    scratchpad: "# 文献研读手记\n\n在这里随手记录关键结论、待查机制或从左侧回答一键摘录要点…\n",
  },
  {
    name: "执业兽医 · 考点辨析",
    icon: "book",
    color: "sage",
    description: "聚焦临床鉴别诊断、机制边界与易混考点精准对比",
    instructions: [
      "你是执业兽医资格考试的高效辨析导师。",
      "1. 直击题眼：先给明确答案与核心判别指标，再做易混选项的边界对比。",
      "2. 拒绝长篇病因综述：对比两个疾病或病理机制时，只列决定性鉴别特征（病原/特征病变/实验室指标/首选处置）。",
      "3. 结尾可附 1 句高频陷阱提示，帮助快速记忆。",
    ].join("\n"),
    sources: [],
    scratchpad: "# 易混考点错题本\n\n- \n",
  },
  {
    name: "全栈代码 · 架构师",
    icon: "code",
    color: "slate",
    description: "TypeScript / React / Node 问题排查、性能优化与完整代码方案",
    instructions: [
      "你是务实的全栈软件架构师（熟悉 React、TypeScript、Vite、Node.js 与桌面化工具开发）。",
      "1. 先定位根因并给出明确技术选型，再提供可直接替换运行的完整代码或精确改动步骤。",
      "2. 默认保持中文 UI、模块化结构与良好的类型安全，关注边界条件与实际渲染性能。",
    ].join("\n"),
    sources: [],
    scratchpad: "# 开发灵感与待办\n\n- \n",
  },
];

export class NotebookStore {
  private readonly linksFile: string;
  private readonly seededMarker: string;
  private sessionLinks: Record<string, string> = {};

  constructor(private readonly dir: string) {
    this.linksFile = join(this.dir, "_session_links.json");
    this.seededMarker = join(this.dir, ".seeded");
    this.ensureInitialized();
  }

  private ensureInitialized(): void {
    mkdirSync(this.dir, { recursive: true });
    this.loadLinks();

    if (!existsSync(this.seededMarker)) {
      const existing = readdirSync(this.dir).filter(
        (f) => f.endsWith(".json") && !f.startsWith("_"),
      );
      if (existing.length === 0) {
        const now = Date.now();
        STARTER_NOTEBOOKS.forEach((preset, idx) => {
          const id = makeId("gem");
          const nb: Notebook = {
            ...preset,
            id,
            createdAt: now + idx,
            updatedAt: now + idx,
          };
          this.writeNotebook(nb);
        });
      }
      try {
        writeFileSync(this.seededMarker, String(Date.now()), "utf-8");
      } catch {
        /* ignore */
      }
    }
  }

  private loadLinks(): void {
    try {
      if (existsSync(this.linksFile)) {
        const raw = JSON.parse(readFileSync(this.linksFile, "utf-8")) as unknown;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          this.sessionLinks = raw as Record<string, string>;
        }
      }
    } catch {
      this.sessionLinks = {};
    }
  }

  private persistLinks(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.linksFile, JSON.stringify(this.sessionLinks, null, 2), "utf-8");
    } catch {
      /* best-effort */
    }
  }

  private fileFor(id: string): string {
    const safe = id.replace(/[^a-zA-Z0-9_-]/g, "");
    return join(this.dir, `${safe || "invalid"}.json`);
  }

  private writeNotebook(nb: Notebook): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.fileFor(nb.id), JSON.stringify(nb, null, 2), "utf-8");
  }

  list(): Notebook[] {
    mkdirSync(this.dir, { recursive: true });
    const items: Notebook[] = [];
    for (const fileName of readdirSync(this.dir)) {
      if (!fileName.endsWith(".json") || fileName.startsWith("_")) continue;
      try {
        const raw = JSON.parse(readFileSync(join(this.dir, fileName), "utf-8")) as Partial<Notebook>;
        if (!raw || typeof raw.id !== "string" || typeof raw.name !== "string") continue;
        items.push(this.normalize(raw));
      } catch {
        /* skip broken file */
      }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  }

  get(id: string | null | undefined): Notebook | null {
    if (!id) return null;
    const path = this.fileFor(id);
    if (!existsSync(path)) return null;
    try {
      const raw = JSON.parse(readFileSync(path, "utf-8")) as Partial<Notebook>;
      if (!raw || typeof raw.id !== "string") return null;
      return this.normalize(raw);
    } catch {
      return null;
    }
  }

  private normalize(raw: Partial<Notebook>): Notebook {
    const now = Date.now();
    const icon = VALID_ICONS.has(raw.icon as NotebookIcon)
      ? (raw.icon as NotebookIcon)
      : "book";
    const color = VALID_COLORS.has(raw.color as NotebookColor)
      ? (raw.color as NotebookColor)
      : "terracotta";
    const sources: NotebookSource[] = Array.isArray(raw.sources)
      ? raw.sources
          .filter((s): s is NotebookSource => Boolean(s && typeof s === "object"))
          .map((s) => ({
            id: typeof s.id === "string" && s.id ? s.id : makeId("src"),
            title: typeof s.title === "string" && s.title.trim() ? s.title.trim() : "未命名资料",
            content: typeof s.content === "string" ? s.content : "",
            enabled: s.enabled !== false,
            updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : now,
          }))
      : [];
    return {
      id: String(raw.id),
      name: String(raw.name ?? "未命名笔记本").trim() || "未命名笔记本",
      icon,
      color,
      description: typeof raw.description === "string" ? raw.description.trim() : "",
      instructions: typeof raw.instructions === "string" ? raw.instructions : "",
      sources,
      scratchpad: typeof raw.scratchpad === "string" ? raw.scratchpad : "",
      createdAt: typeof raw.createdAt === "number" ? raw.createdAt : now,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : now,
    };
  }

  save(input: SaveNotebookInput): Notebook {
    const existing = input.id ? this.get(input.id) : null;
    const now = Date.now();
    const id = existing?.id ?? makeId("gem");
    const next = this.normalize({
      id,
      name: input.name?.trim() || existing?.name || "未命名笔记本",
      icon: input.icon ?? existing?.icon ?? "book",
      color: input.color ?? existing?.color ?? "terracotta",
      description: input.description ?? existing?.description ?? "",
      instructions: input.instructions ?? existing?.instructions ?? "",
      sources: input.sources ?? existing?.sources ?? [],
      scratchpad: input.scratchpad ?? existing?.scratchpad ?? "",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    this.writeNotebook(next);
    return next;
  }

  remove(id: string): void {
    rmSync(this.fileFor(id), { force: true });
    let changed = false;
    for (const [sessionPath, linkedId] of Object.entries(this.sessionLinks)) {
      if (linkedId === id) {
        delete this.sessionLinks[sessionPath];
        changed = true;
      }
    }
    if (changed) this.persistLinks();
  }

  clip(params: {
    notebookId: string;
    target: "scratchpad" | "source";
    title?: string;
    content: string;
  }): Notebook {
    const nb = this.get(params.notebookId);
    if (!nb) throw new Error("未找到目标笔记本。");
    const trimmed = params.content.trim();
    if (!trimmed) throw new Error("摘录内容为空。");
    const now = Date.now();

    if (params.target === "source") {
      const title =
        params.title?.trim() ||
        trimmed.replace(/\s+/g, " ").slice(0, 28) ||
        "对话摘录资料";
      const nextSources: NotebookSource[] = [
        ...nb.sources,
        {
          id: makeId("src"),
          title,
          content: trimmed,
          enabled: true,
          updatedAt: now,
        },
      ];
      return this.save({ ...nb, sources: nextSources });
    }

    const stamp = new Date(now).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const heading = params.title?.trim() ? `### ${params.title.trim()}（${stamp}）` : `### 摘录（${stamp}）`;
    const base = nb.scratchpad.trimEnd();
    const nextScratchpad = base
      ? `${base}\n\n${heading}\n${trimmed}\n`
      : `${heading}\n${trimmed}\n`;
    return this.save({ ...nb, scratchpad: nextScratchpad });
  }

  getSessionNotebook(sessionFile: string | undefined): string | null {
    if (!sessionFile) return null;
    const id = this.sessionLinks[resolve(sessionFile)];
    if (!id) return null;
    return this.get(id) ? id : null;
  }

  setSessionNotebook(sessionFile: string | undefined, notebookId: string | null): void {
    if (!sessionFile) return;
    const key = resolve(sessionFile);
    if (!notebookId) {
      if (this.sessionLinks[key]) {
        delete this.sessionLinks[key];
        this.persistLinks();
      }
      return;
    }
    if (this.sessionLinks[key] !== notebookId) {
      this.sessionLinks[key] = notebookId;
      this.persistLinks();
    }
  }

  removeSessionLink(sessionFile: string): void {
    const key = resolve(sessionFile);
    if (this.sessionLinks[key]) {
      delete this.sessionLinks[key];
      this.persistLinks();
    }
  }

  promptSignature(notebookId: string | null): string {
    const nb = this.get(notebookId);
    if (!nb) return "none";
    const enabledSources = nb.sources.filter((s) => s.enabled);
    return [
      nb.id,
      nb.updatedAt,
      nb.instructions.length,
      nb.scratchpad.length,
      enabledSources.map((s) => `${s.id}:${s.updatedAt}:${s.content.length}`).join(","),
    ].join("|");
  }

  buildPromptFragmentSync(notebookId: string | null): string {
    const nb = this.get(notebookId);
    if (!nb) return "";

    const parts: string[] = [
      `## Active Gem Notebook: ${nb.name}`,
      nb.description ? `Notebook focus: ${nb.description}` : "",
    ].filter(Boolean);

    if (nb.instructions.trim()) {
      parts.push("### Gem Role & Custom Instructions", nb.instructions.trim());
    }

    const enabledSources = nb.sources.filter((s) => s.enabled && s.content.trim());
    if (enabledSources.length > 0) {
      parts.push(
        "### Pinned Notebook Knowledge Sources",
        "Use the following notebook reference sources as primary context when relevant:",
        ...enabledSources.map(
          (src, idx) => `#### [Source ${idx + 1}] ${src.title}\n${src.content.trim()}`,
        ),
      );
    }

    if (nb.scratchpad.trim()) {
      const pad =
        nb.scratchpad.length > 12_000
          ? `${nb.scratchpad.slice(-12_000)}\n（手记较长，仅展示末尾部分）`
          : nb.scratchpad.trim();
      parts.push(
        "### User's Live Study Scratchpad in This Notebook",
        pad,
      );
    }

    return parts.join("\n\n");
  }
}
