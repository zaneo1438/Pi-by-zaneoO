import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentMessage } from "../types";
import { formatUsdCostInCny, USD_TO_CNY, usdCostTitle } from "../formatCost";
import { summarizeUsageByProvider, type ProviderUsageSummary } from "../providerUsage";
import { IconBarChart, IconChevronRight } from "./Icons";

// ------------------------------------------------------------------ helpers

function formatInt(n: number): string {
  return Number.isFinite(n) ? Math.round(n).toLocaleString("zh-CN") : "—";
}

// ----------------------------------------------------------- deepseek types

interface DeepSeekBalanceInfo {
  currency?: string;
  total_balance?: string;
  granted_balance?: string;
  topped_up_balance?: string;
}

interface DeepSeekBalance {
  is_available?: boolean;
  balance_infos?: DeepSeekBalanceInfo[];
}

// ------------------------------------------------------- balance 缓存与请求

const BALANCE_CACHE_KEY = "pi-web-ui:deepseek-balance-cache-v1";
const BALANCE_CACHE_TTL_MS = 60_000;
const BALANCE_FETCH_TIMEOUT_MS = 8_000;

interface BalanceCacheEntry {
  data: DeepSeekBalance;
  fetchedAt: number;
}

let memoryBalanceCache: BalanceCacheEntry | null = null;
let inflightBalanceRequest: Promise<BalanceCacheEntry> | null = null;

function readCachedBalance(): BalanceCacheEntry | null {
  if (memoryBalanceCache) return memoryBalanceCache;
  try {
    const raw = window.localStorage.getItem(BALANCE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BalanceCacheEntry> | null;
    if (parsed && parsed.data && typeof parsed.fetchedAt === "number") {
      memoryBalanceCache = { data: parsed.data, fetchedAt: parsed.fetchedAt };
      return memoryBalanceCache;
    }
  } catch {
    /* 忽略损坏的缓存 */
  }
  return null;
}

function writeCachedBalance(entry: BalanceCacheEntry): void {
  memoryBalanceCache = entry;
  try {
    window.localStorage.setItem(BALANCE_CACHE_KEY, JSON.stringify(entry));
  } catch {
    /* 忽略存储失败（隐私模式 / 配额已满） */
  }
}

async function fetchBalanceWithTimeout(): Promise<BalanceCacheEntry> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), BALANCE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch("/api/deepseek/balance", { signal: controller.signal });
    const json = (await res.json()) as {
      ok: boolean;
      data?: DeepSeekBalance;
      error?: string;
    };
    if (json.ok && json.data) {
      const entry: BalanceCacheEntry = { data: json.data, fetchedAt: Date.now() };
      writeCachedBalance(entry);
      return entry;
    }
    throw new Error(json.error || "查询失败");
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error("余额查询超时，请稍后重试");
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 合并并发请求（含 React StrictMode 双挂载），避免重复打接口。 */
function loadBalanceShared(): Promise<BalanceCacheEntry> {
  if (!inflightBalanceRequest) {
    inflightBalanceRequest = fetchBalanceWithTimeout().finally(() => {
      inflightBalanceRequest = null;
    });
  }
  return inflightBalanceRequest;
}

// --------------------------------------------------------------- components

function SessionUsageCard({
  title,
  summary,
}: {
  title: string;
  summary: ProviderUsageSummary;
}) {
  const noData = summary.messageCount === 0;

  return (
    <div className="quota-section quota-usage-section">
      <div className="quota-section-head">
        <span className="quota-section-title">{title}</span>
        <span className="quota-section-num">
          {noData ? "暂无使用记录" : `${summary.messageCount} 条回复`}
        </span>
      </div>

      <div className="quota-grid">
        <div className="quota-stat">
          <span className="quota-stat-label">输入 Token</span>
          <span className="quota-stat-value">{formatInt(summary.input)}</span>
        </div>
        <div className="quota-stat">
          <span className="quota-stat-label">输出 Token</span>
          <span className="quota-stat-value">{formatInt(summary.output)}</span>
        </div>
        <div className="quota-stat">
          <span className="quota-stat-label">缓存读取</span>
          <span className="quota-stat-value">{formatInt(summary.cacheRead)}</span>
        </div>
        <div className="quota-stat">
          <span className="quota-stat-label">总 Token</span>
          <span className="quota-stat-value">{formatInt(summary.total)}</span>
        </div>
        <div className="quota-stat">
          <span className="quota-stat-label">预估费用</span>
          <span className="quota-stat-value" title={usdCostTitle(summary.cost)}>
            {formatUsdCostInCny(summary.cost)}
          </span>
        </div>
      </div>

      <div className="quota-section-note">
        数据来源：Pi 当前会话消息（按模型来源自动统计）
      </div>
    </div>
  );
}

function DeepSeekPanel({ summary }: { summary: ProviderUsageSummary }) {
  const initialCache = readCachedBalance();
  const [balance, setBalance] = useState<DeepSeekBalance | null>(
    initialCache?.data ?? null,
  );
  const [fetchedAt, setFetchedAt] = useState<number | null>(
    initialCache?.fetchedAt ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const refresh = useCallback(async (force = false) => {
    const cached = readCachedBalance();
    if (cached) {
      // 先展示本地缓存值，再按 TTL 决定是否后台刷新。
      setBalance(cached.data);
      setFetchedAt(cached.fetchedAt);
      if (!force && Date.now() - cached.fetchedAt < BALANCE_CACHE_TTL_MS) {
        setError(null);
        return;
      }
    }
    setLoading(true);
    setError(null);
    try {
      const entry = await loadBalanceShared();
      if (!mountedRef.current) return;
      setBalance(entry.data);
      setFetchedAt(entry.fetchedAt);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : "网络错误");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    return () => {
      mountedRef.current = false;
    };
  }, [refresh]);

  const info = balance?.balance_infos?.[0];
  const available = balance?.is_available;
  const rawBalance = info?.total_balance ? Number(info.total_balance) : NaN;
  const balanceCny = Number.isFinite(rawBalance)
    ? info?.currency === "USD"
      ? rawBalance * USD_TO_CNY
      : rawBalance
    : NaN;
  const lowBalance = Number.isFinite(balanceCny) && balanceCny < 5;
  const updatedLabel = fetchedAt
    ? `上次更新：${new Date(fetchedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
    : undefined;

  return (
    <div className="quota-panel">
      {loading && !balance && <div className="quota-hint">查询中…</div>}

      {error && (
        <div className="quota-error">
          <div className="quota-error-text">{error}</div>
        </div>
      )}

      {info && (
        <div className="quota-grid">
          <div className="quota-stat">
            <span className="quota-stat-label">总余额</span>
            <span className={`quota-stat-value ${lowBalance ? "quota-balance-low" : ""}`}>
              {info.currency === "CNY" ? "¥" : info.currency === "USD" ? "$" : ""}
              {info.total_balance ?? "—"}
            </span>
          </div>
          <div className="quota-stat">
            <span className="quota-stat-label">{lowBalance ? "余额提醒" : "可用状态"}</span>
            <span className={`quota-avail ${lowBalance || !available ? "bad" : "ok"}`}>
              {lowBalance ? "该充值啦" : available ? "可用" : "不可用"}
            </span>
          </div>
        </div>
      )}

      <button
        className="btn btn-ghost quota-refresh"
        onClick={() => void refresh(true)}
        disabled={loading}
        title={updatedLabel}
      >
        {loading ? "查询中…" : "刷新余额"}
      </button>

      <SessionUsageCard title="当前会话 DeepSeek 消耗" summary={summary} />
    </div>
  );
}

// 仅用于判断"用量统计是否有变化"的轻量签名，避免对长消息数组做无意义的重复汇总。
function usageSignature(messages: AgentMessage[], sessionId: string): string {
  const len = messages.length;
  const last = len > 0 ? messages[len - 1] : undefined;
  const usage = last?.usage;
  return [
    sessionId,
    len,
    last?.timestamp ?? "",
    last?.stopReason ?? "",
    usage?.input ?? "",
    usage?.output ?? "",
    usage?.cacheRead ?? "",
    usage?.cacheWrite ?? "",
    usage?.totalTokens ?? "",
    usage?.cost?.total ?? "",
  ].join("|");
}

function QuotaWidgetImpl({
  messages,
  sessionId = "",
}: {
  messages: AgentMessage[];
  sessionId?: string;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const signature = usageSignature(messages, sessionId);

  // 折叠状态下不计算任何 Token 统计；仅展开时按签名缓存结果。
  const usage = useMemo(
    () => (collapsed ? null : summarizeUsageByProvider(messages)),
    [collapsed, signature],
  );

  return (
    <div className="quota-widget">
      <button type="button" className="quota-toggle" onClick={() => setCollapsed((c) => !c)}>
        <span className="quota-toggle-title">
          <IconBarChart size={13} />
          <span>模型额度</span>
        </span>
        <span className={`chevron ${collapsed ? "" : "open"}`}>
          <IconChevronRight size={13} />
        </span>
      </button>

      {!collapsed && usage && (
        <div className="quota-body">
          <DeepSeekPanel summary={usage.deepseek} />
        </div>
      )}
    </div>
  );
}

/**
 * 避免消息列表流式刷新时（每条 snapshot 都换新数组 / 新对象）导致挂件重复渲染。
 * 只有会话切换或用量相关字段变化时才重渲染。
 */
function areQuotaPropsEqual(
  prev: { messages: AgentMessage[]; sessionId?: string },
  next: { messages: AgentMessage[]; sessionId?: string },
): boolean {
  return (
    usageSignature(prev.messages, prev.sessionId ?? "") ===
    usageSignature(next.messages, next.sessionId ?? "")
  );
}

export const QuotaWidget = memo(QuotaWidgetImpl, areQuotaPropsEqual);
