import { useState, type ReactNode } from "react";
import { IconChevronRight } from "./Icons";

export function Collapsible({
  title,
  badge,
  children,
  defaultOpen = false,
  tone = "default",
}: {
  title: ReactNode;
  badge?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  tone?: "default" | "accent" | "error" | "muted";
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={`collapsible collapsible-${tone} ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="collapsible-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className={`chevron ${open ? "open" : ""}`}>
          <IconChevronRight size={13} />
        </span>
        <span className="collapsible-title">{title}</span>
        {badge && <span className="collapsible-badge">{badge}</span>}
      </button>
      {open && <div className="collapsible-body">{children}</div>}
    </div>
  );
}
