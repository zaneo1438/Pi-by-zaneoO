import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ConnectionState,
  MemoryEntry,
  Notebook,
  Notice,
  SessionSummary,
  Snapshot,
  StreamPatch,
} from "./types";

export interface ClientCommand {
  type: string;
  [key: string]: unknown;
}

let noticeSeq = 0;

function createNoticeId(): string {
  noticeSeq += 1;
  return `notice-${Date.now()}-${noticeSeq}`;
}

export function usePi() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [memory, setMemory] = useState<MemoryEntry[]>([]);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [activeNotebookId, setActiveNotebookId] = useState<string | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const sendRef = useRef<(cmd: ClientCommand) => boolean>(() => false);

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function connect() {
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      wsRef.current = ws;
      setConnection("connecting");

      ws.onopen = () => {
        retry = 0;
        setConnection("connected");
      };

      ws.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }
        switch (msg.type) {
          case "snapshot": {
            const snap = msg as unknown as Snapshot;
            setSnapshot(snap);
            if (snap.activeNotebookId !== undefined) {
              setActiveNotebookId(snap.activeNotebookId ?? null);
            }
            break;
          }
          case "stream_patch": {
            const patch = msg as unknown as StreamPatch;
            let needsResync = false;
            setSnapshot((prev) => {
              if (!prev || prev.sessionId !== patch.sessionId) {
                needsResync = true;
                return prev;
              }
              if (prev.messages.length < patch.baseMessageCount) {
                needsResync = true;
                return prev;
              }
              const base = prev.messages.slice(0, patch.baseMessageCount);
              const nextMessages = patch.streamingMessage
                ? [...base, patch.streamingMessage]
                : base;
              return {
                ...prev,
                isStreaming: patch.isStreaming,
                isIdle: patch.isIdle,
                isCompacting: patch.isCompacting,
                isRetrying: patch.isRetrying,
                runningTools: patch.runningTools,
                pendingSteering: patch.pendingSteering,
                pendingFollowUp: patch.pendingFollowUp,
                messages: nextMessages,
              };
            });
            if (needsResync && ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "getState" }));
            }
            break;
          }
          case "sessions":
            setSessions((msg.sessions as SessionSummary[]) ?? []);
            break;
          case "memory":
            setMemory((msg.entries as MemoryEntry[]) ?? []);
            break;
          case "notebooks":
            setNotebooks((msg.notebooks as Notebook[]) ?? []);
            if (msg.activeNotebookId !== undefined) {
              setActiveNotebookId((msg.activeNotebookId as string | null) ?? null);
            }
            break;
          case "notice": {
            const level: Notice["level"] =
              msg.level === "warn" ? "warn" : msg.level === "error" ? "error" : "info";
            const notice: Notice = {
              id: typeof msg.id === "string" ? msg.id : createNoticeId(),
              kind: String(msg.kind ?? "notice"),
              text: String(msg.text ?? ""),
              level,
              at: typeof msg.at === "number" ? msg.at : Date.now(),
            };
            setNotices((prev) => [...prev, notice].slice(-100));
            break;
          }
          case "error":
            setNotices((prev) =>
              [
                ...prev,
                {
                  id: createNoticeId(),
                  kind: "error",
                  text: String(msg.message ?? "未知错误"),
                  level: "error",
                  at: Date.now(),
                } as Notice,
              ].slice(-100),
            );
            break;
          default:
            break;
        }
      };

      ws.onclose = () => {
        setConnection("disconnected");
        if (!disposed) {
          retry = Math.min(retry + 1, 6);
          timer = setTimeout(connect, retry * 1200);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    }

    connect();
    sendRef.current = (cmd) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(cmd));
        return true;
      }
      return false;
    };

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, []);

  const send = useCallback((cmd: ClientCommand): boolean => sendRef.current(cmd), []);

  const dismissNotice = useCallback((id: string) => {
    setNotices((prev) => prev.filter((notice) => notice.id !== id));
  }, []);

  const pushNotice = useCallback((text: string, level: Notice["level"] = "info") => {
    setNotices((prev) =>
      [
        ...prev,
        { id: createNoticeId(), kind: "client", text, level, at: Date.now() } as Notice,
      ].slice(-100),
    );
  }, []);

  return {
    snapshot,
    sessions,
    memory,
    notebooks,
    activeNotebookId,
    notices,
    connection,
    send,
    dismissNotice,
    pushNotice,
  };
}
