/// <reference lib="webworker" />
import {
  parseDocumentFile,
  parseTextFile,
  type ParseOptions,
  type ParseProgress,
  type ParsedDocument,
} from "./documentParsing";

export interface ParseWorkerRequest {
  id: number;
  kind: "text" | "document";
  file: File;
  ext: string;
  options: Omit<ParseOptions, "onProgress">;
}

export type ParseWorkerResponse =
  | { id: number; type: "progress"; progress: ParseProgress }
  | { id: number; type: "done"; result: ParsedDocument }
  | { id: number; type: "error"; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<ParseWorkerRequest>) => {
  const { id, kind, file, ext, options } = event.data;
  const fullOptions: ParseOptions = {
    ...options,
    onProgress: (progress) => {
      const msg: ParseWorkerResponse = { id, type: "progress", progress };
      ctx.postMessage(msg);
    },
  };

  try {
    const result =
      kind === "text"
        ? await parseTextFile(file, fullOptions)
        : await parseDocumentFile(file, ext, fullOptions);
    const done: ParseWorkerResponse = { id, type: "done", result };
    ctx.postMessage(done);
  } catch (err) {
    const errorMsg: ParseWorkerResponse = {
      id,
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(errorMsg);
  }
};
