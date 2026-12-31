import type { ModelInfo } from "./types";

function matchesModelFamily(m: ModelInfo, provider: string, family: string): boolean {
  return m.provider === provider && m.id.toLowerCase().includes(family);
}

/**
 * 常用模型在下拉列表中置顶展示的顺序（后端 snapshot.models 已经过滤掉停用模型）。
 */
const PINNED_MODEL_MATCHERS: Array<(m: ModelInfo) => boolean> = [
  (m) => matchesModelFamily(m, "deepseek", "deepseek-flash"),
  (m) => matchesModelFamily(m, "google", "gemini-3.8-flash"),
  (m) => matchesModelFamily(m, "google", "gemini-4-neon"),
  (m) => m.provider === "google" && m.id.toLowerCase() === "gemini-helium",
  (m) => matchesModelFamily(m, "google", "helium"),
];

/** 按 provider/id 去重，并将常用模型置顶展示。 */
export function orderModelsForDisplay(models: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>();
  const deduped: ModelInfo[] = [];
  for (const m of models) {
    const key = `${m.provider}/${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(m);
  }

  const pinned: ModelInfo[] = [];
  const pinnedKeys = new Set<string>();
  for (const matches of PINNED_MODEL_MATCHERS) {
    const hit = deduped.find((m) => !pinnedKeys.has(`${m.provider}/${m.id}`) && matches(m));
    if (!hit) continue;
    pinned.push(hit);
    pinnedKeys.add(`${hit.provider}/${hit.id}`);
  }
  if (pinned.length === 0) return deduped;
  return [...pinned, ...deduped.filter((m) => !pinnedKeys.has(`${m.provider}/${m.id}`))];
}

/** 回退模型：优先 DeepSeek V4.1 Flash，其次任意 DeepSeek，最后首个可用模型。 */
export function pickFallbackModel(models: ModelInfo[]): ModelInfo | null {
  return (
    models.find((m) => m.provider === "deepseek" && m.id === "deepseek-flash") ??
    models.find((m) => m.provider === "deepseek") ??
    models[0] ??
    null
  );
}
