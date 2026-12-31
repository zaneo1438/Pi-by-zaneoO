import type { AgentMessage } from "./types";

export type UsageProvider = "deepseek" | "other";

export interface ProviderUsageSummary {
  input: number;
  output: number;
  cacheRead: number;
  total: number;
  cost: number;
  messageCount: number;
}

export interface SplitUsageSummary {
  deepseek: ProviderUsageSummary;
  other: ProviderUsageSummary;
}

function emptySummary(): ProviderUsageSummary {
  return { input: 0, output: 0, cacheRead: 0, total: 0, cost: 0, messageCount: 0 };
}

function classifyMessage(msg: AgentMessage): UsageProvider {
  const provider = (msg.provider ?? "").toLowerCase();
  const model = (msg.model ?? "").toLowerCase();
  const text = `${provider} ${model}`;

  if (text.includes("deepseek")) return "deepseek";
  return "other";
}

function safeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function summarizeUsageByProvider(messages: AgentMessage[]): SplitUsageSummary {
  const result: SplitUsageSummary = {
    deepseek: emptySummary(),
    other: emptySummary(),
  };

  for (const msg of messages) {
    if (msg.role !== "assistant" || !msg.usage) continue;

    const bucket = result[classifyMessage(msg)];
    const usage = msg.usage;
    const raw = usage as unknown as Record<string, unknown>;

    const input = safeNumber(usage.input);
    const output = safeNumber(usage.output);
    const cacheRead = safeNumber(usage.cacheRead ?? raw.cache_read);
    const cacheWrite = safeNumber(usage.cacheWrite ?? raw.cache_write);
    const reportedTotal = safeNumber(usage.totalTokens ?? raw.total_tokens);
    const total = reportedTotal > 0 ? reportedTotal : input + output + cacheRead + cacheWrite;
    const cost = safeNumber(usage.cost?.total ?? (raw.cost as { total?: unknown } | undefined)?.total);

    bucket.input += input;
    bucket.output += output;
    bucket.cacheRead += cacheRead;
    bucket.total += total;
    bucket.cost += cost;
    bucket.messageCount += 1;
  }

  return result;
}
