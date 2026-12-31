import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ClipboardEvent as ReactClipboardEvent } from "react";
import type { ConnectionState, Notebook, PromptImage, Snapshot } from "../types";
import {
  isLegacyOfficeExtension,
  isSupportedDocumentExtension,
  type ParseOptions,
  type ParseProgress,
  type ParsedDocument,
} from "../documentParsing";
import { parseFileOffMainThread } from "../documentParsingClient";
import { orderModelsForDisplay } from "../modelCatalog";
import { NOTEBOOK_COLOR_META, renderNotebookIcon } from "./NotebookDrawer";
import {
  IconArrowUp,
  IconBook,
  IconMonitor,
  IconPaperclip,
  IconStop,
  IconX,
} from "./Icons";

interface SlashTemplate {
  cmd: string;
  label: string;
  desc: string;
  template: string;
}

const SLASH_TEMPLATES: readonly SlashTemplate[] = [
  {
    cmd: "/精读",
    label: "文献四维精读",
    desc: "提炼核心假说、实验设计、机制证据与局限性",
    template:
      "请对以下文献内容做四维精读（结论先行，分要点列出）：\n1. 核心科学问题与假说\n2. 关键实验设计与对照逻辑\n3. 核心机制证据链\n4. 方法局限性与可拓展方向\n\n",
  },
  {
    cmd: "/对比",
    label: "双概念机制对比",
    desc: "聚焦两者的结构、机制边界与核心差异",
    template:
      "请聚焦对比以下两者的核心机制差异（只对比关键判别维度，不做无关背景铺垫）：\n对比对象：",
  },
  {
    cmd: "/辨析",
    label: "机制边界与考点辨析",
    desc: "分析为什么 A 通常导致/不导致 Y 及例外边界",
    template:
      "请直击机制边界解释以下问题（先给明确结论，再讲自身机制限制与极少例外条件）：\n",
  },
  {
    cmd: "/总结",
    label: "结论先行高密度提炼",
    desc: "删去废话铺垫，提炼成紧凑要点",
    template: "请结论先行，用最简明的高密度要点总结以下核心内容：\n\n",
  },
  {
    cmd: "/排查",
    label: "代码根因排查与修复",
    desc: "定位 Bug 或性能瓶颈并给出可替换代码",
    template:
      "请帮我定位以下问题/代码的真正根因，并给出可直接替换运行的完整修复方案：\n\n",
  },
  {
    cmd: "/公式",
    label: "公式与定量机制拆解",
    desc: "逐项解释公式推导、参数物理/生物学意义",
    template:
      "请用清晰的 LaTeX 公式拆解以下原理，并逐项说明各变量的物理/生物学意义与适用边界：\n",
  },
];

const MAX_CAPTURE_WIDTH = 1280;
const TARGET_CAPTURE_BYTES = 220 * 1024;
const MAX_UPLOAD_IMAGE_SIDE = 2048;
const COMPRESS_TRIGGER_BYTES = 1.5 * 1024 * 1024;
const TARGET_UPLOAD_IMAGE_BYTES = 1.8 * 1024 * 1024;
const MAX_BACKEND_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_RAW_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;

const DEFAULT_SCREEN_PROMPT = "请查看我当前共享的屏幕画面";
const DEFAULT_FILE_PROMPT = "请分析我发送的文件内容";
const DEFAULT_IMAGE_PROMPT = "请分析我发送的图片";
const DRAFT_STORAGE_KEY = "pi-web-ui:composer-draft";

const MAX_TEXT_BYTES = 50 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
const LEGACY_PPT_MESSAGE = "暂不支持旧版 .ppt，请另存为 .pptx 或 PDF 后再上传";
const UNSUPPORTED_FILE_MESSAGE =
  "暂仅支持图片、常见文本/代码文件及 PDF/Word/Excel/PPT 文档";

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "tsv",
  "log",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "yaml",
  "yml",
  "xml",
  "svg",
  "sh",
  "bash",
  "zsh",
  "sql",
  "ini",
  "conf",
  "toml",
  "env",
  "c",
  "h",
  "cpp",
  "hpp",
  "java",
  "go",
  "rs",
  "rb",
  "php",
  "vue",
  "svelte",
]);
const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/x-yaml",
  "application/yaml",
  "application/x-sh",
]);

interface AttachedFile {
  id: string;
  name: string;
  size: number;
  kind: "image" | "text" | "document";
  ext: string;
  mimeType: string;
  status: "parsing" | "ready" | "error";
  previewUrl?: string;
  image?: PromptImage;
  content?: string;
  chunks?: string[];
  selectedChunk?: number | "all";
  charCount?: number;
  truncated?: boolean;
  docInfo?: string;
  warning?: string;
  error?: string;
  progress?: { label: string; percent: number };
  sourceFile?: File;
  parseOptions?: ParseOptions;
}

let attachmentSeq = 0;

function createAttachmentId(): string {
  attachmentSeq += 1;
  return `attachment-${Date.now()}-${attachmentSeq}`;
}

function loadDraft(): string {
  try {
    return window.localStorage.getItem(DRAFT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(value: string): void {
  try {
    if (value) window.localStorage.setItem(DRAFT_STORAGE_KEY, value);
    else window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    /* ignore storage failures */
  }
}

function getExtension(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0 || dot === lower.length - 1) return "";
  return lower.slice(dot + 1);
}

function mimeFromImageExt(ext: string): string {
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    default:
      return "image/png";
  }
}

function isImageFile(file: File, ext: string): boolean {
  const mime = (file.type || "").toLowerCase();
  return IMAGE_MIME_TYPES.has(mime) || IMAGE_EXTENSIONS.has(ext);
}

function isTextFile(file: File, ext: string): boolean {
  if (TEXT_EXTENSIONS.has(ext)) return true;
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("text/")) return true;
  return TEXT_MIME_TYPES.has(mime);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCharCount(count: number): string {
  if (count >= 1000) return `约 ${(count / 1000).toFixed(1)}k 字`;
  return `约 ${count} 字`;
}

function makeCodeFence(content: string): string {
  let maxTicks = 2;
  const matches = content.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxTicks) maxTicks = run.length;
    }
  }
  return "`".repeat(maxTicks + 1);
}

function getAttachmentContent(file: AttachedFile): string {
  const chunks = file.chunks;
  if (!chunks || chunks.length === 0) return file.content ?? "";
  if (chunks.length === 1) return chunks[0];
  if (file.selectedChunk === "all") return chunks.join("\n\n");
  const index =
    typeof file.selectedChunk === "number"
      ? Math.min(Math.max(0, file.selectedChunk), chunks.length - 1)
      : 0;
  return chunks[index];
}

interface RangeSelectConfig {
  key: "maxPages" | "maxLines" | "maxRows";
  label: string;
  value: number;
  options: { value: number; label: string }[];
}

function getRangeSelectConfig(file: AttachedFile): RangeSelectConfig | null {
  if (file.kind === "document") {
    if (file.ext === "pdf" || file.ext === "pptx") {
      return {
        key: "maxPages",
        label: "读取页数",
        value: file.parseOptions?.maxPages ?? 0,
        options: [
          { value: 0, label: "全部页" },
          { value: 10, label: "前 10 页" },
          { value: 30, label: "前 30 页" },
          { value: 100, label: "前 100 页" },
        ],
      };
    }
    if (file.ext === "xlsx" || file.ext === "xls" || file.ext === "csv") {
      return {
        key: "maxRows",
        label: "读取行数",
        value: file.parseOptions?.maxRows ?? 500,
        options: [
          { value: 500, label: "前 500 行" },
          { value: 2000, label: "前 2000 行" },
          { value: 10000, label: "前 10000 行" },
          { value: 0, label: "全部行" },
        ],
      };
    }
    return null;
  }
  if (file.kind === "text") {
    return {
      key: "maxLines",
      label: "读取行数",
      value: file.parseOptions?.maxLines ?? 0,
      options: [
        { value: 0, label: "全部行" },
        { value: 500, label: "前 500 行" },
        { value: 2000, label: "前 2000 行" },
        { value: 10000, label: "前 10000 行" },
      ],
    };
  }
  return null;
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("读取失败"));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = url;
  });
}

function estimateBinaryBytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function encodeJpeg(canvas: HTMLCanvasElement, quality: number): { data: string; bytes: number } {
  const url = canvas.toDataURL("image/jpeg", quality);
  const comma = url.indexOf(",");
  const data = comma >= 0 ? url.slice(comma + 1) : url;
  return { data, bytes: estimateBinaryBytes(data) };
}

async function prepareUploadedImage(
  file: File,
  ext: string,
  lowerMime: string,
): Promise<{ image: PromptImage; note?: string }> {
  const rawMime = IMAGE_MIME_TYPES.has(lowerMime) ? lowerMime : mimeFromImageExt(ext);
  const isGif = rawMime === "image/gif";

  if (isGif) {
    if (file.size > MAX_BACKEND_IMAGE_BYTES) {
      throw new Error(`GIF 超过 ${formatFileSize(MAX_BACKEND_IMAGE_BYTES)} 上限，请压缩后上传`);
    }
    const dataUrl = await readFileAsDataURL(file);
    const comma = dataUrl.indexOf(",");
    const data = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    return { image: { data, mimeType: rawMime } };
  }

  if (file.size <= COMPRESS_TRIGGER_BYTES) {
    const dataUrl = await readFileAsDataURL(file);
    const comma = dataUrl.indexOf(",");
    const data = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    if (estimateBinaryBytes(data) <= MAX_BACKEND_IMAGE_BYTES) {
      return { image: { data, mimeType: rawMime } };
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) throw new Error("无法获取图片尺寸");

    const maxSide = Math.max(srcW, srcH);
    const initScale = maxSide > MAX_UPLOAD_IMAGE_SIDE ? MAX_UPLOAD_IMAGE_SIDE / maxSide : 1;
    let width = Math.max(1, Math.round(srcW * initScale));
    let height = Math.max(1, Math.round(srcH * initScale));

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器不支持画布压缩");

    const draw = () => {
      canvas.width = width;
      canvas.height = height;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
    };

    draw();
    let quality = 0.86;
    let encoded = encodeJpeg(canvas, quality);

    while (encoded.bytes > TARGET_UPLOAD_IMAGE_BYTES && quality > 0.56) {
      quality = Math.round((quality - 0.08) * 100) / 100;
      encoded = encodeJpeg(canvas, quality);
    }

    while (encoded.bytes > MAX_BACKEND_IMAGE_BYTES && Math.max(width, height) > 800) {
      width = Math.max(1, Math.round(width * 0.8));
      height = Math.max(1, Math.round(height * 0.8));
      draw();
      quality = 0.78;
      encoded = encodeJpeg(canvas, quality);
      while (encoded.bytes > TARGET_UPLOAD_IMAGE_BYTES && quality > 0.5) {
        quality = Math.round((quality - 0.08) * 100) / 100;
        encoded = encodeJpeg(canvas, quality);
      }
    }

    if (encoded.bytes > MAX_BACKEND_IMAGE_BYTES) {
      throw new Error(
        `图片压缩后仍超过 ${formatFileSize(MAX_BACKEND_IMAGE_BYTES)} 上限，请降低分辨率后重试`,
      );
    }

    return {
      image: { data: encoded.data, mimeType: "image/jpeg" },
      note: `已压缩至 ${formatFileSize(encoded.bytes)}`,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function captureFrame(video: HTMLVideoElement): PromptImage | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  const scale = Math.min(1, MAX_CAPTURE_WIDTH / vw);
  let width = Math.max(1, Math.round(vw * scale));
  let height = Math.max(1, Math.round(vh * scale));

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const draw = () => {
    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(video, 0, 0, width, height);
  };

  draw();
  let quality = 0.78;
  let encoded = encodeJpeg(canvas, quality);

  while (encoded.bytes > TARGET_CAPTURE_BYTES && quality > 0.54) {
    quality = Math.round((quality - 0.08) * 100) / 100;
    encoded = encodeJpeg(canvas, quality);
  }

  while (encoded.bytes > TARGET_CAPTURE_BYTES && width > 640) {
    width = Math.max(1, Math.round(width * 0.8));
    height = Math.max(1, Math.round(height * 0.8));
    draw();
    quality = 0.72;
    encoded = encodeJpeg(canvas, quality);
    while (encoded.bytes > TARGET_CAPTURE_BYTES && quality > 0.52) {
      quality = Math.round((quality - 0.08) * 100) / 100;
      encoded = encodeJpeg(canvas, quality);
    }
  }

  return { data: encoded.data, mimeType: "image/jpeg" };
}

export interface ExternalDraft {
  id: number;
  text: string;
  append?: boolean;
}

interface ComposerProps {
  snapshot: Snapshot | null;
  connection: ConnectionState;
  externalDraft: ExternalDraft | null;
  activeNotebook: Notebook | null;
  onToggleNotebookDrawer: () => void;
  onSend: (text: string, images?: PromptImage[], behavior?: "steer" | "followUp") => boolean;
  onAbort: () => void;
  onNotice: (text: string, level?: "info" | "warn" | "error") => void;
  onSetModel: (provider: string, id: string) => void;
  onSetThinkingLevel: (level: string) => void;
}

function ComposerImpl({
  snapshot,
  connection,
  externalDraft,
  activeNotebook,
  onToggleNotebookDrawer,
  onSend,
  onAbort,
  onNotice,
  onSetModel,
  onSetThinkingLevel,
}: ComposerProps) {
  const [text, setText] = useState(loadDraft);
  const [slashIdx, setSlashIdx] = useState(0);
  const [behavior, setBehavior] = useState<"steer" | "followUp">("followUp");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [startingShare, setStartingShare] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachedFilesRef = useRef<AttachedFile[]>([]);
  const parseSeqRef = useRef<Map<string, number>>(new Map());
  const isComposingRef = useRef(false);

  const streaming = snapshot?.isStreaming ?? false;
  const compacting = snapshot?.isCompacting ?? false;
  const disconnected = connection !== "connected";
  const model = snapshot?.model;
  const modelName = model?.name ?? "当前模型";
  const modelSupportsImages =
    model?.supportsImage ?? (model?.input ? model.input.includes("image") : true);
  const models = snapshot?.models ?? [];
  const modelOptions = useMemo(() => orderModelsForDisplay(models), [models]);
  const thinkingLevels = snapshot?.availableThinkingLevels ?? [];
  const pendingSteering = snapshot?.pendingSteering ?? [];
  const pendingFollowUp = snapshot?.pendingFollowUp ?? [];

  useEffect(() => {
    if (!streaming) areaRef.current?.focus();
  }, [streaming]);

  // 点击欢迎页快捷卡片或划词引用时填入输入框并聚焦。
  useEffect(() => {
    if (!externalDraft) return;
    setText((prev) => {
      if (externalDraft.append && prev.trim()) {
        return `${externalDraft.text}${prev}`;
      }
      return externalDraft.text;
    });
    const el = areaRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = el.value.length;
      });
    }
  }, [externalDraft]);

  const slashMatches = useMemo(() => {
    if (!text.startsWith("/") || text.includes("\n") || text.includes(" ")) return [];
    const q = text.toLowerCase();
    return SLASH_TEMPLATES.filter(
      (item) =>
        item.cmd.toLowerCase().startsWith(q) ||
        item.label.toLowerCase().includes(q.slice(1)),
    );
  }, [text]);

  useEffect(() => {
    setSlashIdx(0);
  }, [slashMatches.length]);

  // 自动暂存草稿到 localStorage。
  useEffect(() => {
    const timer = window.setTimeout(() => saveDraft(text), 250);
    return () => window.clearTimeout(timer);
  }, [text]);

  // 根据内容行数自动调整 textarea 高度（最高 200px）。
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  useEffect(() => {
    attachedFilesRef.current = attachedFiles;
  }, [attachedFiles]);

  useEffect(() => {
    return () => {
      for (const file of attachedFilesRef.current) {
        if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    const playPromise = video.play();
    if (playPromise) void playPromise.catch(() => {});
    return () => {
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [stream]);

  useEffect(() => {
    return () => {
      const media = streamRef.current;
      if (!media) return;
      streamRef.current = null;
      for (const track of media.getTracks()) {
        track.onended = null;
        track.stop();
      }
    };
  }, []);

  const patchAttachment = useCallback((id: string, patch: Partial<AttachedFile>) => {
    setAttachedFiles((prev) =>
      prev.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    );
  }, []);

  const parseAndAttach = useCallback(
    async (attachment: AttachedFile) => {
      if (!attachment.sourceFile) return;
      const { id, sourceFile } = attachment;
      const seq = (parseSeqRef.current.get(id) ?? 0) + 1;
      parseSeqRef.current.set(id, seq);
      const alive = () => parseSeqRef.current.get(id) === seq;

      const onProgress = (progress: ParseProgress) => {
        if (!alive()) return;
        patchAttachment(id, {
          progress: { label: progress.label, percent: progress.percent },
        });
      };

      patchAttachment(id, {
        status: "parsing",
        error: undefined,
        warning: undefined,
        chunks: undefined,
        selectedChunk: undefined,
        progress: { label: "准备解析", percent: 0 },
      });

      const options: ParseOptions = {
        ...(attachment.parseOptions ?? {}),
        onProgress,
      };

      try {
        const parsed: ParsedDocument = await parseFileOffMainThread(
          attachment.kind === "text" ? "text" : "document",
          sourceFile,
          attachment.ext,
          options,
        );
        if (!alive()) return;
        patchAttachment(id, {
          status: "ready",
          content: parsed.chunks.length <= 1 ? parsed.content : undefined,
          chunks: parsed.chunks,
          charCount: parsed.charCount,
          docInfo: parsed.info,
          warning: parsed.warning,
          truncated: parsed.truncated,
          selectedChunk: 0,
          progress: undefined,
        });
        if (parsed.warning) onNotice(parsed.warning, "warn");
      } catch (err) {
        if (!alive()) return;
        const message = err instanceof Error ? err.message : String(err);
        const isDocFailure = attachment.kind === "document" && attachment.ext === "doc";
        patchAttachment(id, {
          status: "error",
          progress: undefined,
          error: isDocFailure ? message : `解析失败：${message}`,
        });
        onNotice(
          isDocFailure ? message : `解析「${attachment.name}」失败：${message}`,
          "error",
        );
      }
    },
    [onNotice, patchAttachment],
  );

  const reparseAttachment = useCallback(
    (id: string, parseOptions: ParseOptions) => {
      const target = attachedFilesRef.current.find((entry) => entry.id === id);
      if (!target || !target.sourceFile) return;
      const next: AttachedFile = { ...target, parseOptions };
      setAttachedFiles((prev) =>
        prev.map((entry) => (entry.id === id ? { ...entry, parseOptions } : entry)),
      );
      void parseAndAttach(next);
    },
    [parseAndAttach],
  );

  const addFiles = useCallback(
    async (incoming: File[]) => {
      if (incoming.length === 0) return;

      const placeholders: AttachedFile[] = [];
      const imageJobs: { id: string; file: File; ext: string; lowerMime: string }[] = [];
      const parseTargets: AttachedFile[] = [];

      for (const file of incoming) {
        const lowerMime = (file.type || "").toLowerCase();
        let ext = getExtension(file.name);
        if (!ext && lowerMime === "application/msword") ext = "doc";

        if (isLegacyOfficeExtension(ext)) {
          onNotice(LEGACY_PPT_MESSAGE, "warn");
          continue;
        }

        if (isImageFile(file, ext)) {
          if (file.size > MAX_RAW_IMAGE_INPUT_BYTES) {
            onNotice(
              `图片「${file.name}」超过 ${formatFileSize(MAX_RAW_IMAGE_INPUT_BYTES)} 原始上限，未添加。`,
              "error",
            );
            continue;
          }
          const id = createAttachmentId();
          placeholders.push({
            id,
            name: file.name || `图片-${Date.now()}`,
            size: file.size,
            kind: "image",
            ext: ext || "png",
            mimeType: IMAGE_MIME_TYPES.has(lowerMime) ? lowerMime : mimeFromImageExt(ext),
            previewUrl: URL.createObjectURL(file),
            status: "parsing",
            progress: { label: "处理图片", percent: 0 },
          });
          imageJobs.push({ id, file, ext: ext || "png", lowerMime });
          continue;
        }

        if (isSupportedDocumentExtension(ext)) {
          if (file.size > MAX_DOCUMENT_BYTES) {
            onNotice(
              `文档「${file.name}」超过 ${formatFileSize(MAX_DOCUMENT_BYTES)} 上限，未添加。`,
              "error",
            );
            continue;
          }
          const id = createAttachmentId();
          const attachment: AttachedFile = {
            id,
            name: file.name,
            size: file.size,
            kind: "document",
            ext,
            mimeType: lowerMime || "application/octet-stream",
            status: "parsing",
            sourceFile: file,
            parseOptions: {},
            progress: { label: "准备解析", percent: 0 },
          };
          placeholders.push(attachment);
          parseTargets.push(attachment);
          continue;
        }

        if (isTextFile(file, ext)) {
          if (file.size > MAX_TEXT_BYTES) {
            onNotice(
              `文本文件「${file.name}」超过 ${formatFileSize(MAX_TEXT_BYTES)} 上限，未添加。`,
              "error",
            );
            continue;
          }
          const id = createAttachmentId();
          const attachment: AttachedFile = {
            id,
            name: file.name,
            size: file.size,
            kind: "text",
            ext,
            mimeType: lowerMime || "text/plain",
            status: "parsing",
            sourceFile: file,
            parseOptions: {},
            progress: { label: "准备解析", percent: 0 },
          };
          placeholders.push(attachment);
          parseTargets.push(attachment);
          continue;
        }

        onNotice(UNSUPPORTED_FILE_MESSAGE, "warn");
      }

      if (placeholders.length > 0) {
        setAttachedFiles((prev) => [...prev, ...placeholders]);
      }

      await Promise.all(
        imageJobs.map(async (job) => {
          try {
            const prepared = await prepareUploadedImage(job.file, job.ext, job.lowerMime);
            patchAttachment(job.id, {
              status: "ready",
              mimeType: prepared.image.mimeType,
              image: prepared.image,
              docInfo: prepared.note,
              progress: undefined,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            patchAttachment(job.id, {
              status: "error",
              progress: undefined,
              error: `处理失败：${message}`,
            });
            onNotice(`图片「${job.file.name}」处理失败：${message}`, "error");
          }
        }),
      );

      await Promise.all(parseTargets.map((attachment) => parseAndAttach(attachment)));
    },
    [onNotice, parseAndAttach, patchAttachment],
  );

  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      if (!types) return false;
      return Array.from(types).includes("Files");
    };
    const handleDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const handleDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const handleDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const handleDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      const dropped = event.dataTransfer?.files;
      if (dropped && dropped.length > 0) {
        void addFiles(Array.from(dropped));
      }
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    };
  }, [addFiles]);

  async function startShare() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      onNotice("当前浏览器或页面环境不支持屏幕共享（需要 HTTPS 或 localhost）。", "error");
      return;
    }
    if (streamRef.current) return;

    setStartingShare(true);
    try {
      const media = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });

      if (streamRef.current) {
        for (const track of media.getTracks()) track.stop();
        return;
      }

      streamRef.current = media;
      for (const track of media.getTracks()) {
        track.onended = () => {
          if (streamRef.current === media) {
            streamRef.current = null;
            setStream(null);
            onNotice("屏幕共享已停止。", "info");
          }
        };
      }
      setStream(media);

      if (!modelSupportsImages) {
        onNotice(
          `当前模型「${modelName}」不支持图片输入；可本地预览，但发送截图前请切换到支持视觉的模型（如 DeepSeek V4.1 Flash）。`,
          "warn",
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        onNotice("已取消屏幕共享授权。", "info");
      } else if (err instanceof DOMException && err.name === "NotFoundError") {
        onNotice("未找到可共享的屏幕或窗口。", "error");
      } else {
        onNotice(`屏幕共享失败：${err instanceof Error ? err.message : String(err)}`, "error");
      }
    } finally {
      setStartingShare(false);
    }
  }

  function stopShare() {
    const media = streamRef.current;
    streamRef.current = null;
    if (media) {
      for (const track of media.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }
    setStream(null);
  }

  function removeAttachment(id: string) {
    parseSeqRef.current.delete(id);
    const target = attachedFiles.find((file) => file.id === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    setAttachedFiles((prev) => prev.filter((file) => file.id !== id));
  }

  function clearAttachments() {
    for (const file of attachedFiles) {
      parseSeqRef.current.delete(file.id);
      if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
    }
    setAttachedFiles([]);
  }

  function selectChunk(id: string, selectedChunk: number | "all") {
    setAttachedFiles((prev) =>
      prev.map((entry) => (entry.id === id ? { ...entry, selectedChunk } : entry)),
    );
  }

  function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    const files: File[] = [];
    const items = event.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    if (files.length === 0) {
      const direct = event.clipboardData?.files;
      if (direct) {
        for (let i = 0; i < direct.length; i += 1) files.push(direct[i]);
      }
    }
    if (files.length === 0) return;

    const hasImage = files.some((file) => isImageFile(file, getExtension(file.name)));
    if (!hasImage) return;

    event.preventDefault();
    void addFiles(files);
  }

  function submit() {
    if (disconnected) {
      onNotice("连接已断开，请等待重新连接后再发送（内容与附件已保留）。", "warn");
      return;
    }
    if (compacting) {
      onNotice("正在压缩上下文，请稍候再发送。", "info");
      return;
    }
    const trimmed = text.trim();
    const sharing = stream !== null;
    if (attachedFiles.some((file) => file.status === "parsing")) return;
    const readyFiles = attachedFiles.filter((file) => file.status === "ready");
    if (!trimmed && !sharing && readyFiles.length === 0) return;

    const attachedImages = readyFiles.filter((file) => file.kind === "image" && file.image);
    const attachedTexts = readyFiles.filter((file) => file.kind === "text");
    const attachedDocs = readyFiles.filter((file) => file.kind === "document");

    let value = trimmed;
    if (!value) {
      if (attachedTexts.length > 0 || attachedDocs.length > 0) value = DEFAULT_FILE_PROMPT;
      else if (attachedImages.length > 0) value = DEFAULT_IMAGE_PROMPT;
      else value = DEFAULT_SCREEN_PROMPT;
    }

    for (const file of attachedTexts) {
      const lang = file.ext || "txt";
      const content = getAttachmentContent(file);
      const fence = makeCodeFence(content);
      value += `\n\n【附件文件：${file.name}】\n${fence}${lang}\n${content}\n${fence}`;
    }

    for (const file of attachedDocs) {
      const info = file.docInfo ? `（${file.docInfo}）` : "";
      value += `\n\n【附件文档：${file.name}${info}】\n${getAttachmentContent(file)}`;
    }

    const wantsImages = sharing || attachedImages.length > 0;
    if (wantsImages && !modelSupportsImages) {
      onNotice(
        `当前模型「${modelName}」不支持图片输入，请切换到支持视觉的模型（如 DeepSeek V4.1 Flash）后再发送图片。`,
        "error",
      );
      return;
    }

    const images: PromptImage[] = [];
    if (sharing) {
      const video = videoRef.current;
      const frame = video ? captureFrame(video) : null;
      if (!frame) {
        onNotice("屏幕预览尚未就绪，未能截取画面，请稍后重试。", "error");
        return;
      }
      images.push(frame);
    }
    for (const file of attachedImages) {
      if (file.image) images.push(file.image);
    }

    if (images.length > 4) {
      onNotice("单条消息最多附带 4 张图片（含屏幕截帧），请减少图片数量后重试。", "error");
      return;
    }

    const imagePayload = images.length > 0 ? images : undefined;
    const sent = streaming
      ? onSend(value, imagePayload, behavior)
      : onSend(value, imagePayload);

    if (!sent) {
      onNotice("消息未能发出（连接尚未就绪），内容与附件已保留。", "error");
      return;
    }

    setText("");
    saveDraft("");
    clearAttachments();
  }

  const hasParsingFiles = attachedFiles.some((file) => file.status === "parsing");
  const hasReadyFiles = attachedFiles.some((file) => file.status === "ready");
  const canSend =
    !disconnected &&
    !compacting &&
    !hasParsingFiles &&
    (text.trim().length > 0 || stream !== null || hasReadyFiles);

  return (
    <div className="composer">
      {dragActive && (
        <div className="composer-drop-overlay" aria-hidden="true">
          <div className="composer-drop-hint">松开以添加文件</div>
        </div>
      )}

      <div className="composer-shell">
        {stream && (
          <div className="screen-preview">
            <video
              ref={videoRef}
              className="screen-preview-video"
              muted
              autoPlay
              playsInline
            />
            <div className="screen-preview-meta">
              <div className="screen-preview-title">
                <span className="preview-live-dot" />
                屏幕实时预览
              </div>
              <div className="screen-preview-hint">
                仅本地预览，不自动消耗 Token；发送时自动截取当前画面。
              </div>
              {!modelSupportsImages && (
                <div className="screen-preview-warn">
                  当前模型「{modelName}」不支持图片输入，发送前请切换到支持视觉的模型。
                </div>
              )}
            </div>
          </div>
        )}

        {attachedFiles.length > 0 && (
          <div className="attachments" aria-label="待发送文件">
            {attachedFiles.map((file) => {
              const range = getRangeSelectConfig(file);
              const parsingLabel = file.progress
                ? `${file.progress.label}${
                    file.progress.percent > 0 ? ` (${file.progress.percent}%)` : ""
                  }`
                : "解析中...";
              return (
                <div className={`attachment-card attachment-card--${file.status}`} key={file.id}>
                  {file.kind === "image" && file.previewUrl ? (
                    <img
                      className="attachment-thumb"
                      src={file.previewUrl}
                      alt={file.name}
                      draggable={false}
                    />
                  ) : (
                    <span className="attachment-type">
                      {(file.ext ? file.ext.toUpperCase() : "TXT").slice(0, 4)}
                    </span>
                  )}
                  <div className="attachment-meta">
                    <span className="attachment-name" title={file.name}>
                      {file.name}
                    </span>
                    <span className="attachment-size">
                      {formatFileSize(file.size)}
                      {file.status === "parsing" && ` · ${parsingLabel}`}
                      {file.status === "ready" &&
                        file.charCount !== undefined &&
                        ` · ${formatCharCount(file.charCount)}`}
                      {file.status === "ready" && file.docInfo && ` · ${file.docInfo}`}
                    </span>
                    {file.status === "parsing" && (
                      <span className="attachment-progress" aria-hidden="true">
                        <span
                          className="attachment-progress-bar"
                          style={{ width: `${file.progress?.percent ?? 0}%` }}
                        />
                      </span>
                    )}
                    {file.warning && <span className="attachment-warning">{file.warning}</span>}
                    {file.status === "error" && (
                      <span className="attachment-error">{file.error ?? "解析失败"}</span>
                    )}
                    {range && file.status !== "error" && (
                      <label className="attachment-select-label">
                        {range.label}
                        <select
                          className="attachment-select"
                          value={String(range.value)}
                          disabled={file.status === "parsing"}
                          onChange={(event) =>
                            reparseAttachment(file.id, {
                              ...(file.parseOptions ?? {}),
                              [range.key]: Number(event.target.value),
                            })
                          }
                        >
                          {range.options.map((option) => (
                            <option key={option.value} value={String(option.value)}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {file.status === "ready" && file.chunks && file.chunks.length > 1 && (
                      <label className="attachment-select-label">
                        发送分块
                        <select
                          className="attachment-select"
                          value={
                            file.selectedChunk === "all"
                              ? "all"
                              : String(
                                  typeof file.selectedChunk === "number" ? file.selectedChunk : 0,
                                )
                          }
                          onChange={(event) => {
                            const value = event.target.value;
                            selectChunk(file.id, value === "all" ? "all" : Number(value));
                          }}
                        >
                          {file.chunks.map((chunk, index) => (
                            <option key={index} value={String(index)}>
                              第 {index + 1} 块（{formatCharCount(chunk.length)}）
                            </option>
                          ))}
                          <option value="all">
                            全部 {file.chunks.length} 块（可能超出上下文）
                          </option>
                        </select>
                      </label>
                    )}
                  </div>
                  <button
                    type="button"
                    className="attachment-remove"
                    onClick={() => removeAttachment(file.id)}
                    title={`移除 ${file.name}`}
                    aria-label={`移除 ${file.name}`}
                  >
                    <IconX size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {streaming && (
          <div className="composer-queue">
            <span className="queue-label">响应进行中：</span>
            <div className="queue-modes">
              <button
                type="button"
                className={`queue-mode ${behavior === "followUp" ? "active" : ""}`}
                onClick={() => setBehavior("followUp")}
              >
                排队（结束后发送）
              </button>
              <button
                type="button"
                className={`queue-mode ${behavior === "steer" ? "active" : ""}`}
                onClick={() => setBehavior("steer")}
              >
                插话（打断当前）
              </button>
            </div>
            {(pendingSteering.length > 0 || pendingFollowUp.length > 0) && (
              <div className="queue-pending-list">
                {pendingSteering.map((item, idx) => (
                  <span key={`steer-${idx}`} className="queue-pending-pill steer" title={item}>
                    插话：{item.length > 26 ? `${item.slice(0, 26)}…` : item}
                  </span>
                ))}
                {pendingFollowUp.map((item, idx) => (
                  <span key={`follow-${idx}`} className="queue-pending-pill" title={item}>
                    排队：{item.length > 26 ? `${item.slice(0, 26)}…` : item}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {slashMatches.length > 0 && (
          <div className="slash-menu" role="listbox" aria-label="斜杠快捷模板">
            {slashMatches.map((item, idx) => (
              <button
                key={item.cmd}
                type="button"
                className={`slash-item ${idx === slashIdx ? "active" : ""}`}
                onMouseEnter={() => setSlashIdx(idx)}
                onClick={() => {
                  setText(item.template);
                  requestAnimationFrame(() => areaRef.current?.focus());
                }}
              >
                <span className="slash-cmd">{item.cmd}</span>
                <span className="slash-label">{item.label}</span>
                <span className="slash-desc">{item.desc}</span>
              </button>
            ))}
          </div>
        )}

        <div className={`composer-box ${dragActive ? "composer-box-dragging" : ""}`}>
          <textarea
            ref={areaRef}
            className="composer-input"
            placeholder={
              disconnected
                ? "连接已断开，正在重连…（可先编辑内容，不会丢失）"
                : streaming
                  ? "继续输入可排队或插话…（Enter 入队，Shift+Enter 换行）"
                  : "输入问题（输入 / 呼出快捷模板）、粘贴截图或拖入文献…"
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePaste}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={(e) => {
              if (slashMatches.length > 0 && !isComposingRef.current) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIdx((i) => (i + 1) % slashMatches.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  const chosen = slashMatches[slashIdx] ?? slashMatches[0];
                  if (chosen) {
                    e.preventDefault();
                    setText(chosen.template);
                    return;
                  }
                }
              }
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !isComposingRef.current &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              if (files.length > 0) void addFiles(files);
              e.target.value = "";
            }}
          />

          <div className="composer-toolbar">
            <div className="composer-toolbar-left">
              <button
                type="button"
                className="composer-tool-btn"
                onClick={() => fileInputRef.current?.click()}
                title="添加文件（图片、代码、PDF、Word、Excel、PPTX）"
                aria-label="添加文件"
              >
                <IconPaperclip size={15} />
              </button>

              <button
                type="button"
                className={`composer-tool-btn composer-share-btn ${stream ? "active" : ""}`}
                onClick={() => {
                  if (stream) stopShare();
                  else void startShare();
                }}
                disabled={startingShare}
                title={stream ? "停止共享屏幕" : "共享屏幕（本地预览，发送时自动截帧）"}
              >
                <IconMonitor size={15} />
                <span>{startingShare ? "开启中…" : stream ? "停止共享" : "共享屏幕"}</span>
              </button>

              <button
                type="button"
                className={`composer-tool-btn composer-gem-pill ${activeNotebook ? "active" : ""}`}
                onClick={onToggleNotebookDrawer}
                title={
                  activeNotebook
                    ? `当前已挂载 Gem「${activeNotebook.name}」，点击打开笔记本工作台 (Ctrl+J)`
                    : "打开 Gem 笔记本工作台 (Ctrl+J)"
                }
              >
                {activeNotebook ? (
                  <>
                    <span
                      className="composer-gem-dot"
                      style={{
                        background:
                          NOTEBOOK_COLOR_META[activeNotebook.color]?.dot ?? "#d97757",
                      }}
                    />
                    {renderNotebookIcon(activeNotebook.icon, 13)}
                    <span className="composer-gem-name">{activeNotebook.name}</span>
                  </>
                ) : (
                  <>
                    <IconBook size={14} />
                    <span>Gem 笔记本</span>
                  </>
                )}
              </button>

              {modelOptions.length > 0 && (
                <select
                  className="composer-pill-select"
                  aria-label="选择模型"
                  title="切换当前模型"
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
                        {m.name}
                      </option>
                    );
                  })}
                </select>
              )}

              {thinkingLevels.length > 0 && (
                <select
                  className="composer-pill-select composer-thinking-select"
                  aria-label="切换思考等级"
                  title="思考深度等级"
                  value={snapshot?.thinkingLevel ?? "off"}
                  onChange={(e) => onSetThinkingLevel(e.target.value)}
                >
                  {thinkingLevels.map((level) => (
                    <option key={level} value={level}>
                      思考：{level}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="composer-toolbar-right">
              {streaming ? (
                <>
                  <button
                    type="button"
                    className="btn composer-queue-submit"
                    onClick={submit}
                    disabled={!canSend}
                    title={behavior === "steer" ? "插话打断当前任务" : "排入队列，当前轮结束后执行"}
                  >
                    {behavior === "steer" ? "插话" : "入队"}
                  </button>
                  <button
                    type="button"
                    className="composer-stop-btn"
                    onClick={onAbort}
                    title="停止生成"
                    aria-label="停止生成"
                  >
                    <IconStop size={14} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="composer-send-btn"
                  onClick={submit}
                  disabled={!canSend}
                  title={compacting ? "上下文压缩中…" : disconnected ? "重连中…" : "发送 (Enter)"}
                  aria-label="发送消息"
                >
                  <IconArrowUp size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function composerSnapshotKey(snapshot: Snapshot | null): string {
  if (!snapshot) return "null";
  const model = snapshot.model;
  return [
    snapshot.isStreaming ? 1 : 0,
    snapshot.isCompacting ? 1 : 0,
    snapshot.thinkingLevel,
    snapshot.availableThinkingLevels.join(","),
    snapshot.models.map((m) => `${m.provider}/${m.id}`).join(","),
    snapshot.pendingSteering.join("\u0001"),
    snapshot.pendingFollowUp.join("\u0001"),
    model ? `${model.provider}/${model.id}/${model.name}/${model.supportsImage ? 1 : 0}` : "",
    Array.isArray(model?.input) ? model.input.join(",") : "",
  ].join("|");
}

function areComposerPropsEqual(prev: ComposerProps, next: ComposerProps): boolean {
  if (
    prev.connection !== next.connection ||
    prev.externalDraft !== next.externalDraft ||
    prev.activeNotebook !== next.activeNotebook ||
    prev.onToggleNotebookDrawer !== next.onToggleNotebookDrawer ||
    prev.onSend !== next.onSend ||
    prev.onAbort !== next.onAbort ||
    prev.onNotice !== next.onNotice ||
    prev.onSetModel !== next.onSetModel ||
    prev.onSetThinkingLevel !== next.onSetThinkingLevel
  ) {
    return false;
  }
  return composerSnapshotKey(prev.snapshot) === composerSnapshotKey(next.snapshot);
}

export const Composer = memo(ComposerImpl, areComposerPropsEqual);
