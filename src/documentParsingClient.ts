import {
  parseDocumentFile,
  parseTextFile,
  type ParseOptions,
  type ParseProgress,
  type ParsedDocument,
} from "./documentParsing";
import type { ParseWorkerRequest, ParseWorkerResponse } from "./documentParsingWorker";

interface PendingJob {
  resolve: (result: ParsedDocument) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: ParseProgress) => void;
}

let workerInstance: Worker | null = null;
let workerUnavailable = false;
let jobSeq = 0;
const pendingJobs = new Map<number, PendingJob>();

function getWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined") return null;
  if (workerInstance) return workerInstance;
  try {
    const worker = new Worker(new URL("./documentParsingWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<ParseWorkerResponse>) => {
      const msg = event.data;
      const job = pendingJobs.get(msg.id);
      if (!job) return;
      if (msg.type === "progress") {
        job.onProgress?.(msg.progress);
      } else if (msg.type === "done") {
        pendingJobs.delete(msg.id);
        job.resolve(msg.result);
      } else if (msg.type === "error") {
        pendingJobs.delete(msg.id);
        job.reject(new Error(msg.message));
      }
    };
    worker.onerror = () => {
      // Worker 异常时回退到主线程并清理未完成任务。
      workerUnavailable = true;
      workerInstance = null;
      for (const [id, job] of pendingJobs) {
        pendingJobs.delete(id);
        job.reject(new Error("文档解析线程异常，请重试"));
      }
    };
    workerInstance = worker;
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

function runInWorker(
  kind: "text" | "document",
  file: File,
  ext: string,
  options: ParseOptions,
): Promise<ParsedDocument> | null {
  const worker = getWorker();
  if (!worker) return null;
  const { onProgress, ...serializableOptions } = options;
  jobSeq += 1;
  const id = jobSeq;
  return new Promise<ParsedDocument>((resolve, reject) => {
    pendingJobs.set(id, { resolve, reject, onProgress });
    const req: ParseWorkerRequest = {
      id,
      kind,
      file,
      ext,
      options: serializableOptions,
    };
    try {
      worker.postMessage(req);
    } catch (err) {
      pendingJobs.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * 优先在 Web Worker 中解析文本与 Office 文档，避免大文件卡死主线程；
 * PDF 本身已由 pdfjs-dist 内部专用 Worker 承担，直接调用即可。
 */
export async function parseFileOffMainThread(
  kind: "text" | "document",
  file: File,
  ext: string,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  if (kind === "document" && ext === "pdf") {
    return parseDocumentFile(file, ext, options);
  }
  const workerPromise = runInWorker(kind, file, ext, options);
  if (workerPromise) {
    return workerPromise;
  }
  return kind === "text"
    ? parseTextFile(file, options)
    : parseDocumentFile(file, ext, options);
}
