export interface ChatFontSizeOption {
  label: string;
  px: number;
}

export const CHAT_FONT_SIZES: readonly ChatFontSizeOption[] = [
  { label: "小", px: 14 },
  { label: "中", px: 16 },
  { label: "大", px: 18 },
  { label: "特大", px: 20 },
];

export const DEFAULT_CHAT_FONT_SIZE = 16;
export const CHAT_FONT_SIZE_STORAGE_KEY = "pi-web-ui:chat-font-size";

export function normalizeChatFontSize(value: unknown): number {
  const px = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return CHAT_FONT_SIZES.some((option) => option.px === px)
    ? px
    : DEFAULT_CHAT_FONT_SIZE;
}

export function loadChatFontSize(): number {
  try {
    const raw = window.localStorage.getItem(CHAT_FONT_SIZE_STORAGE_KEY);
    return normalizeChatFontSize(raw);
  } catch {
    return DEFAULT_CHAT_FONT_SIZE;
  }
}

export function saveChatFontSize(px: number): void {
  try {
    window.localStorage.setItem(
      CHAT_FONT_SIZE_STORAGE_KEY,
      String(normalizeChatFontSize(px)),
    );
  } catch {
    /* ignore storage failures (e.g. private mode) */
  }
}

export function applyChatFontSize(px: number): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty(
    "--chat-font-size",
    `${normalizeChatFontSize(px)}px`,
  );
}

export function chatFontSizeLabel(px: number): string {
  return (
    CHAT_FONT_SIZES.find((option) => option.px === px)?.label ??
    CHAT_FONT_SIZES.find((option) => option.px === DEFAULT_CHAT_FONT_SIZE)!.label
  );
}
