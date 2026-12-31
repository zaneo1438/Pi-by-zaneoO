import { IconAlertCircle, IconCheckCircle, IconX } from "./Icons";

export type CompletionToastKind = "success" | "error";

export interface CompletionToastData {
  id: number;
  kind: CompletionToastKind;
  title: string;
  message: string;
  durationSec?: number;
}

export function CompletionToast({
  toast,
  onClose,
}: {
  toast: CompletionToastData | null;
  onClose: () => void;
}) {
  if (!toast) return null;

  return (
    <div
      key={toast.id}
      className={`toast-card toast-card-${toast.kind}`}
      role={toast.kind === "error" ? "alert" : "status"}
      aria-live="polite"
    >
      <span className="toast-card-icon" aria-hidden="true">
        {toast.kind === "error" ? <IconAlertCircle size={15} /> : <IconCheckCircle size={15} />}
      </span>
      <div className="toast-card-body">
        <div className="toast-card-title">{toast.title}</div>
        {toast.message && <div className="toast-card-message">{toast.message}</div>}
        {toast.durationSec !== undefined && (
          <div className="toast-card-meta">耗时 {toast.durationSec.toFixed(1)}s</div>
        )}
      </div>
      <button
        type="button"
        className="toast-card-close"
        onClick={onClose}
        title="关闭提示"
        aria-label="关闭提示"
      >
        <IconX size={14} />
      </button>
    </div>
  );
}
