// 文档解析依赖（pdfjs-dist / mammoth / xlsx / cfb / jszip）体积较大，
// 全部改为在真正解析对应类型文件时才动态 import()，避免进入首屏主包。

const PDF_SCANNED_WARNING =
  "该 PDF 可能为扫描件或纯图片，建议截图发给 Gemini 3.8 Flash 识别";
export const DOC_EXTRACTION_FAILED_MESSAGE =
  "未能从该 .doc 提取出文字（可能已加密、损坏或排版特殊），建议另存为 .docx 或 PDF";

/** 单个文本分块的最大字符数；超过该阈值时自动分块，不再截断丢弃内容 */
export const CHUNK_CHAR_THRESHOLD = 200_000;
/** 表格默认读取行数（0 表示不限制） */
export const DEFAULT_SPREADSHEET_ROWS = 500;
const MAX_SHEET_COLS = 40;

export interface ParseProgress {
  label: string;
  current: number;
  total: number;
  percent: number;
}

export interface ParseOptions {
  /** PDF/PPTX：只读取前 N 页（0/undefined 表示全部） */
  maxPages?: number;
  /** 文本类文件：只读取前 N 行（0/undefined 表示全部） */
  maxLines?: number;
  /** 表格：读取行数上限（0 表示不限制，undefined 使用默认值） */
  maxRows?: number;
  /** 分块字符阈值（默认 CHUNK_CHAR_THRESHOLD） */
  maxChars?: number;
  onProgress?: (progress: ParseProgress) => void;
}

export interface ParsedDocument {
  /** 读取范围内的完整文本 */
  content: string;
  /** 按阈值切分后的文本块；未超过阈值时只有 1 块 */
  chunks: string[];
  info: string;
  charCount: number;
  truncated?: boolean;
  warning?: string;
}

export function isLegacyOfficeExtension(ext: string): boolean {
  return ext === "ppt";
}

export function isSupportedDocumentExtension(ext: string): boolean {
  return (
    ext === "doc" ||
    ext === "pdf" ||
    ext === "docx" ||
    ext === "xlsx" ||
    ext === "xls" ||
    ext === "csv" ||
    ext === "pptx"
  );
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 让出主线程，保证大文件解析期间 loading/进度 UI 能正常刷新 */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createProgressReporter(onProgress?: (progress: ParseProgress) => void) {
  let lastAt = 0;
  return (label: string, current: number, total: number, force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastAt < 80) return;
    lastAt = now;
    const safeTotal = total > 0 ? total : 0;
    const percent =
      safeTotal > 0 ? Math.min(100, Math.max(0, Math.round((current / safeTotal) * 100))) : 0;
    onProgress({ label, current, total: safeTotal, percent });
  };
}

/** 按字符阈值切分文本，优先在换行/段落边界处断开，避免把一行切成两半 */
function splitIntoChunks(text: string, maxChars: number): string[] {
  if (!text) return [""];
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end);
      if (newline > start + Math.floor(maxChars * 0.5)) {
        end = newline + 1;
      }
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

function buildResult(params: {
  content: string;
  info: string;
  warning?: string;
  truncated?: boolean;
  maxChars?: number;
}): ParsedDocument {
  const threshold = Math.max(1000, params.maxChars ?? CHUNK_CHAR_THRESHOLD);
  const chunks = splitIntoChunks(params.content, threshold);
  let warning = params.warning;
  if (chunks.length > 1) {
    const chunkNote = `内容较长（约 ${(params.content.length / 1000).toFixed(
      1,
    )}k 字），已按每块 ${(threshold / 1000).toFixed(0)}k 字分为 ${
      chunks.length
    } 块，可在附件上选择需要发送的块`;
    warning = warning ? `${warning}；${chunkNote}` : chunkNote;
  }
  return {
    content: params.content,
    chunks,
    info: params.info,
    charCount: params.content.length,
    truncated: params.truncated,
    warning,
  };
}

async function parsePdf(file: File, options: ParseOptions = {}): Promise<ParsedDocument> {
  const progress = createProgressReporter(options.onProgress);
  progress("加载 PDF", 0, 100, true);
  await yieldToUi();

  const [pdfjsLib, workerModule] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  // Vite 环境下通过 `?url` 引入 worker，避免运行时找不到 pdf.worker。
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  try {
    const totalPages = pdf.numPages;
    const pageLimit =
      options.maxPages && options.maxPages > 0
        ? Math.min(options.maxPages, totalPages)
        : totalPages;
    const pageTexts: string[] = [];
    const emptyPages: number[] = [];

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      let pageText = "";
      for (const item of textContent.items) {
        if ("str" in item) {
          pageText += item.str;
          pageText += item.hasEOL ? "\n" : " ";
        }
      }
      const cleaned = normalizeText(
        pageText
          .split("\n")
          .map((line) => line.replace(/[ \t]+/g, " ").trim())
          .join("\n"),
      );
      if (!cleaned) emptyPages.push(pageNumber);
      pageTexts.push(cleaned);
      progress(`正在解析第 ${pageNumber}/${pageLimit} 页`, pageNumber, pageLimit);
      if (pageNumber % 2 === 0 || pageNumber === pageLimit) {
        await yieldToUi();
      }
    }

    const content = pageTexts
      .map((pageText, index) => {
        const pageNumber = index + 1;
        return `--- 第 ${pageNumber} 页 ---\n${pageText || "（本页未提取到文字）"}`;
      })
      .join("\n\n");

    const omittedPages = totalPages - pageLimit;
    const info =
      omittedPages > 0
        ? `${totalPages} 页（已读取前 ${pageLimit} 页）`
        : `${totalPages} 页`;
    const warnings: string[] = [];
    if (emptyPages.length === pageLimit && pageLimit > 0) {
      warnings.push(PDF_SCANNED_WARNING);
    } else if (emptyPages.length > 0) {
      warnings.push(
        `第 ${emptyPages.join("、")} 页未提取到文字；${PDF_SCANNED_WARNING}`,
      );
    }
    if (omittedPages > 0) {
      warnings.push(
        `仅读取前 ${pageLimit} 页，剩余 ${omittedPages} 页未读取（可在附件上调整读取页数）`,
      );
    }

    return buildResult({
      content,
      info,
      warning: warnings.length > 0 ? warnings.join("；") : undefined,
      truncated: omittedPages > 0,
      maxChars: options.maxChars,
    });
  } finally {
    await pdf.destroy();
  }
}

async function parseDocx(file: File, options: ParseOptions = {}): Promise<ParsedDocument> {
  const progress = createProgressReporter(options.onProgress);
  progress("读取 Word 文档", 0, 100, true);
  await yieldToUi();

  const mammothNs = await import("mammoth");
  const mammoth =
    (mammothNs as unknown as { default?: typeof mammothNs }).default ?? mammothNs;
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer });
  const content = normalizeText(result.value ?? "");
  progress("Word 文档解析完成", 100, 100, true);

  return buildResult({
    content,
    info: "Word 文档",
    maxChars: options.maxChars,
  });
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) return 0;
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) return 0;
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function toBytes(blob: number[] | Uint8Array): Uint8Array {
  return blob instanceof Uint8Array ? blob : new Uint8Array(blob);
}

function decodeAnsi(bytes: Uint8Array): string {
  try {
    return new TextDecoder("windows-1252").decode(bytes);
  } catch {
    try {
      return new TextDecoder("latin1").decode(bytes);
    } catch {
      let out = "";
      for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
      return out;
    }
  }
}

function decodeUtf16Le(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-16le").decode(bytes);
  } catch {
    let out = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
    }
    return out;
  }
}

function cleanDocText(text: string): string {
  // Remove Word field instructions while keeping the displayed field result.
  let cleaned = text
    .replace(/\u0013[^\u0013\u0014\u0015]*\u0014([\s\S]*?)\u0015/g, "$1")
    .replace(/\u0013[\s\S]*?\u0015/g, "");
  cleaned = cleaned
    .replace(/\r\n?/g, "\n")
    .replace(/\u0007/g, "\t")
    .replace(/[\u000B\u000C]/g, "\n")
    .replace(/[\u0000-\u0006\u0008\u000E-\u001F\u007F]/g, "")
    .replace(/\uFEFF/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return cleaned.trim();
}

function extractDocText(wordDocument: Uint8Array, table: Uint8Array): string {
  if (wordDocument.length < 0x20) {
    throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  }
  if (readU16LE(wordDocument, 0) !== 0xa5ec) {
    throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  }

  const flags = readU16LE(wordDocument, 0x0a);
  if ((flags & 0x0100) !== 0) {
    // fEncrypted
    throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  }

  let pos = 0x20;
  if (pos + 2 > wordDocument.length) throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  const csw = readU16LE(wordDocument, pos);
  pos += 2 + csw * 2;

  if (pos + 2 > wordDocument.length) throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  const cslw = readU16LE(wordDocument, pos);
  pos += 2 + cslw * 4;

  if (pos + 2 > wordDocument.length) throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);

  const cbRgFcLcb = readU16LE(wordDocument, pos);
  pos += 2;
  if (cbRgFcLcb <= 33) throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);

  const fcClx = readU32LE(wordDocument, pos + 33 * 8);
  const lcbClx = readU32LE(wordDocument, pos + 33 * 8 + 4);
  if (lcbClx === 0 || fcClx + lcbClx > table.length) {
    throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  }

  const clx = table.subarray(fcClx, fcClx + lcbClx);
  let clxPos = 0;
  let plcStart = -1;
  let plcLength = 0;
  while (clxPos < clx.length) {
    const clxt = clx[clxPos];
    if (clxt === 0x01) {
      if (clxPos + 3 > clx.length) break;
      const cbGrpprl = readU16LE(clx, clxPos + 1);
      clxPos += 3 + cbGrpprl;
    } else if (clxt === 0x02) {
      if (clxPos + 5 > clx.length) break;
      plcLength = readU32LE(clx, clxPos + 1);
      plcStart = clxPos + 5;
      break;
    } else {
      break;
    }
  }

  if (plcStart < 0 || plcLength < 16) {
    throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  }
  const plcEnd = Math.min(clx.length, plcStart + plcLength);
  const plc = clx.subarray(plcStart, plcEnd);
  const pieceCount = Math.floor((plc.length - 4) / 12);
  if (pieceCount <= 0) throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);

  const pcdOffset = 4 * (pieceCount + 1);
  let result = "";

  for (let i = 0; i < pieceCount; i += 1) {
    const cpStart = readU32LE(plc, i * 4);
    const cpEnd = readU32LE(plc, (i + 1) * 4);
    const pcd = pcdOffset + i * 8;
    if (pcd + 8 > plc.length) break;
    const cpCount = cpEnd > cpStart ? cpEnd - cpStart : 0;
    if (cpCount === 0) continue;

    const fcRaw = readU32LE(plc, pcd + 2);
    const compressed = (fcRaw & 0x40000000) !== 0;
    const fc = fcRaw & 0x3fffffff;

    if (compressed) {
      const byteOffset = Math.floor(fc / 2);
      const byteLen = cpCount;
      if (byteOffset + byteLen > wordDocument.length) continue;
      result += decodeAnsi(
        wordDocument.subarray(byteOffset, byteOffset + byteLen),
      );
    } else {
      const byteOffset = fc;
      const byteLen = cpCount * 2;
      if (byteOffset + byteLen > wordDocument.length) continue;
      result += decodeUtf16Le(
        wordDocument.subarray(byteOffset, byteOffset + byteLen),
      );
    }
  }

  return cleanDocText(result);
}

async function parseDoc(file: File, options: ParseOptions = {}): Promise<ParsedDocument> {
  const progress = createProgressReporter(options.onProgress);
  progress("读取旧版 Word 文档", 0, 100, true);
  await yieldToUi();

  try {
    const CFB = await import("cfb");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const container = CFB.read(bytes, { type: "array" });
    const wordEntry = CFB.find(container, "WordDocument");
    if (!wordEntry || !wordEntry.content) {
      throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
    }
    const wordDocument = toBytes(wordEntry.content);
    if (wordDocument.length < 0x20) {
      throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
    }

    const flags = readU16LE(wordDocument, 0x0a);
    const preferredTable =
      (flags & 0x0200) !== 0 ? "1Table" : "0Table";
    const alternateTable = preferredTable === "1Table" ? "0Table" : "1Table";
    let tableEntry = CFB.find(container, preferredTable);
    if (!tableEntry || !tableEntry.content) {
      tableEntry = CFB.find(container, alternateTable);
    }
    if (!tableEntry || !tableEntry.content) {
      throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
    }

    const extracted = extractDocText(wordDocument, toBytes(tableEntry.content));
    if (!extracted) {
      throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
    }
    progress("旧版 Word 文档解析完成", 100, 100, true);

    // 不再截断丢弃，超过阈值时交由 buildResult 分块，可让用户选择要发送的块。
    return buildResult({
      content: extracted,
      info: "旧版 .doc 纯文本提取",
      maxChars: options.maxChars,
    });
  } catch (err) {
    if (err instanceof Error && err.message === DOC_EXTRACTION_FAILED_MESSAGE) {
      throw err;
    }
    throw new Error(DOC_EXTRACTION_FAILED_MESSAGE);
  }
}

function escapeMarkdownCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function rowsToMarkdown(rows: unknown[][], maxCols: number): string {
  if (rows.length === 0) return "（空工作表）";
  const actualCols = rows.reduce(
    (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
    1,
  );
  const colCount = Math.max(1, Math.min(maxCols, actualCols));
  const lines: string[] = [];

  rows.forEach((row, rowIndex) => {
    const cells: string[] = [];
    for (let col = 0; col < colCount; col += 1) {
      const cell = Array.isArray(row) ? row[col] : "";
      cells.push(escapeMarkdownCell(cell));
    }
    lines.push(`| ${cells.join(" | ")} |`);
    if (rowIndex === 0) {
      lines.push(`| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`);
    }
  });

  return lines.join("\n");
}

function formatSheetNames(names: string[]): string {
  if (names.length === 0) return "";
  const preview = names.slice(0, 3).join("、");
  return names.length > 3 ? `${preview} 等` : preview;
}

async function parseSpreadsheet(
  file: File,
  ext: string,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  const progress = createProgressReporter(options.onProgress);
  progress("读取表格文件", 0, 100, true);
  await yieldToUi();

  const XLSX = await import("xlsx");
  let workbook: import("xlsx").WorkBook;
  if (ext === "csv") {
    const text = await file.text();
    workbook = XLSX.read(text, { type: "string" });
  } else {
    const buffer = await file.arrayBuffer();
    workbook = XLSX.read(new Uint8Array(buffer), { type: "array" });
  }

  const rowLimit =
    options.maxRows === undefined ? DEFAULT_SPREADSHEET_ROWS : options.maxRows;
  const unlimitedRows = rowLimit <= 0;
  const sheetNames = workbook.SheetNames ?? [];
  let usedRows = 0;
  let truncatedRows = false;
  const sections: string[] = [];

  for (let sheetIndex = 0; sheetIndex < sheetNames.length; sheetIndex += 1) {
    const sheetName = sheetNames[sheetIndex];
    progress(
      `正在解析工作表 ${sheetIndex + 1}/${sheetNames.length}：${sheetName}`,
      sheetIndex,
      Math.max(1, sheetNames.length),
    );
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) {
      sections.push(`=== 工作表：${sheetName}（不存在或为空） ===`);
      continue;
    }

    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
      defval: "",
    }) as unknown[][];
    const totalRows = rawRows.length;
    const remainingBudget = unlimitedRows
      ? totalRows
      : Math.max(0, rowLimit - usedRows);
    const rowBudget = unlimitedRows
      ? totalRows
      : Math.min(totalRows, remainingBudget);
    const shownRows = rawRows.slice(0, rowBudget);
    usedRows += shownRows.length;
    if (totalRows > shownRows.length) truncatedRows = true;

    const actualCols = rawRows.reduce(
      (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
      1,
    );
    const notes: string[] = [];
    if (totalRows > shownRows.length) {
      notes.push(
        `仅读取前 ${shownRows.length} 行，剩余 ${
          totalRows - shownRows.length
        } 行未读取（可在附件上调整读取行数）`,
      );
    }
    if (actualCols > MAX_SHEET_COLS) {
      notes.push(`列数过多，仅显示前 ${MAX_SHEET_COLS} 列`);
    }

    const table =
      totalRows === 0
        ? "（空工作表）"
        : rowBudget === 0
          ? "（已达总行数上限，未显示该工作表内容）"
          : rowsToMarkdown(shownRows, MAX_SHEET_COLS);

    const noteText = notes.length > 0 ? `\n（${notes.join("；")}）` : "";
    sections.push(`=== 工作表：${sheetName}（共 ${totalRows} 行） ===\n${table}${noteText}`);
    await yieldToUi();
  }

  const content =
    sections.length > 0
      ? sections.join("\n\n")
      : "（未在工作簿中找到工作表）";
  const sheetLabel = formatSheetNames(sheetNames);
  const info = sheetNames.length > 0
    ? `${sheetNames.length} 个工作表${sheetLabel ? `（${sheetLabel}）` : ""}`
    : "0 个工作表";
  progress("表格解析完成", 100, 100, true);

  const warnings: string[] = [];
  if (truncatedRows) {
    warnings.push(
      unlimitedRows
        ? "表格行数过多，已按当前设置读取（可在附件上调整读取行数）"
        : `表格较大，已按 ${rowLimit} 行上限读取（可在附件上调整读取行数）`,
    );
  }

  return buildResult({
    content,
    info,
    warning: warnings.length > 0 ? warnings.join("；") : undefined,
    truncated: truncatedRows,
    maxChars: options.maxChars,
  });
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    );
}

function extractPptxSlideText(xml: string): string {
  const paragraphs: string[] = [];
  const paragraphSegments = xml.split(/<\/a:p>/);
  for (const segment of paragraphSegments) {
    const textMatches = segment.match(/<a:t[^>]*>[\s\S]*?<\/a:t>/g);
    if (!textMatches) continue;
    const paragraph = textMatches
      .map((match) => {
        const inner = match.replace(/^<a:t[^>]*>/, "").replace(/<\/a:t>$/, "");
        return decodeXmlEntities(inner);
      })
      .join("");
    if (paragraph.trim().length > 0) paragraphs.push(paragraph.trim());
  }
  return paragraphs.join("\n").trim();
}

async function parsePptx(file: File, options: ParseOptions = {}): Promise<ParsedDocument> {
  const progress = createProgressReporter(options.onProgress);
  progress("读取 PPTX 文件", 0, 100, true);
  await yieldToUi();

  const jszipNs = await import("jszip");
  const JSZip = (jszipNs as unknown as { default?: typeof jszipNs }).default ?? jszipNs;
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const slidePaths = Object.keys(zip.files)
    .map((path) => {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(path);
      return match ? { path, number: Number(match[1]) } : null;
    })
    .filter((entry): entry is { path: string; number: number } => entry !== null)
    .sort((a, b) => a.number - b.number);

  const totalSlides = slidePaths.length;
  const slideLimit =
    options.maxPages && options.maxPages > 0
      ? Math.min(options.maxPages, totalSlides)
      : totalSlides;
  const slideTexts: string[] = [];
  for (let i = 0; i < slideLimit; i += 1) {
    const entry = slidePaths[i];
    const slideFile = zip.file(entry.path);
    if (!slideFile) continue;
    const xml = await slideFile.async("string");
    const text = extractPptxSlideText(xml);
    slideTexts.push(`--- 第 ${i + 1} 页 ---\n${text || "（本页未提取到文字）"}`);
    progress(`正在解析第 ${i + 1}/${slideLimit} 页幻灯片`, i + 1, slideLimit);
    if (i % 2 === 1 || i === slideLimit - 1) {
      await yieldToUi();
    }
  }

  const content = slideTexts.join("\n\n");
  const omittedSlides = totalSlides - slideLimit;
  const info =
    omittedSlides > 0
      ? `${totalSlides} 页幻灯片（已读取前 ${slideLimit} 页）`
      : `${slideLimit} 页幻灯片`;
  const warnings: string[] = [];
  if (totalSlides === 0) {
    warnings.push("未在 PPTX 中找到幻灯片内容");
  } else if (slideTexts.every((text) => text.includes("（本页未提取到文字）"))) {
    warnings.push("未从幻灯片中提取到文本，可能全部为图片或图形");
  }
  if (omittedSlides > 0) {
    warnings.push(
      `仅读取前 ${slideLimit} 页，剩余 ${omittedSlides} 页未读取（可在附件上调整读取页数）`,
    );
  }
  progress("PPTX 解析完成", slideLimit, Math.max(1, slideLimit), true);

  return buildResult({
    content,
    info,
    warning: warnings.length > 0 ? warnings.join("；") : undefined,
    truncated: omittedSlides > 0,
    maxChars: options.maxChars,
  });
}

/**
 * 流式读取纯文本/代码文件：
 * - 不会一次性把超大文件读入内存，分片读取并上报进度；
 * - 支持只读取前 N 行（options.maxLines）；
 * - 超过分块阈值时按 CHUNK_CHAR_THRESHOLD 分块，不再直接拒收。
 */
export async function parseTextFile(
  file: File,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  const progress = createProgressReporter(options.onProgress);
  const maxLines = options.maxLines && options.maxLines > 0 ? options.maxLines : 0;
  const totalBytes = file.size > 0 ? file.size : 1;
  progress("开始读取文本文件", 0, totalBytes, true);
  await yieldToUi();

  const reader = file.stream().getReader();
  const decoder = new TextDecoder("utf-8");
  let content = "";
  let bytesRead = 0;
  let truncated = false;
  let lastYieldAt = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        bytesRead += value.byteLength;
        content += decoder.decode(value, { stream: true });
      }
      if (maxLines > 0) {
        const lines = content.split("\n");
        if (lines.length > maxLines) {
          content = lines.slice(0, maxLines).join("\n");
          truncated = true;
          try {
            await reader.cancel();
          } catch {
            /* ignore cancel errors */
          }
          break;
        }
      }
      progress("正在读取文本文件", Math.min(bytesRead, totalBytes), totalBytes);
      if (bytesRead - lastYieldAt >= 512 * 1024) {
        lastYieldAt = bytesRead;
        await yieldToUi();
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore release errors */
    }
  }

  content += decoder.decode();
  content = content.replace(/\r\n?/g, "\n");

  const linesRead = content.length === 0 ? 0 : content.split("\n").length;
  progress("文本读取完成", totalBytes, totalBytes, true);

  const warnings: string[] = [];
  if (truncated) {
    warnings.push(
      `文本超过设置的行数上限，已只读取前 ${maxLines} 行（可在附件上调整读取行数）`,
    );
  }

  return buildResult({
    content,
    info: truncated
      ? `纯文本（已读取前 ${linesRead} 行）`
      : `纯文本（${linesRead} 行）`,
    warning: warnings.length > 0 ? warnings.join("；") : undefined,
    truncated,
    maxChars: options.maxChars,
  });
}

export async function parseDocumentFile(
  file: File,
  ext: string,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  switch (ext) {
    case "doc":
      return parseDoc(file, options);
    case "pdf":
      return parsePdf(file, options);
    case "docx":
      return parseDocx(file, options);
    case "xlsx":
    case "xls":
    case "csv":
      return parseSpreadsheet(file, ext, options);
    case "pptx":
      return parsePptx(file, options);
    default:
      throw new Error(`不支持的文档类型：.${ext}`);
  }
}
