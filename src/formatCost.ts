export const USD_TO_CNY = 6.71;

export function formatUsdCostInCny(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "¥0.00";

  const cny = usd * USD_TO_CNY;
  if (cny >= 0.01) {
    return `¥${cny.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  }

  const rounded = cny.toFixed(4);
  return rounded === "0.0000" ? "<¥0.0001" : `¥${rounded}`;
}

export function usdCostTitle(usd: number): string {
  return `约合 $${usd.toFixed(6)}（汇率 ${USD_TO_CNY}）`;
}
