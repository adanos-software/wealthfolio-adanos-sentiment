import type { NetworkAPI, NetworkResponse } from "@wealthfolio/addon-sdk";
import type {
  AdanosAccountStatus,
  AdanosAccountType,
  AdanosPlatformId,
  PlatformSnapshot,
  PortfolioSentimentRow,
  StockDetailRow,
  TrackedHolding,
} from "../types";
import {
  ADANOS_PRICING_URL,
  buildCompositeSignal,
  isMonthlyLimitExceededMessage,
} from "./utils";

const ADANOS_BASE_URL = "https://api.adanos.org";

export const PLATFORM_CONFIG: Record<
  AdanosPlatformId,
  {
    label: string;
    activityMetricLabel: string;
    activityMetricKey: keyof StockDetailRow;
  }
> = {
  reddit: {
    label: "Reddit",
    activityMetricLabel: "Mentions",
    activityMetricKey: "mentions",
  },
  x: {
    label: "X.com",
    activityMetricLabel: "Mentions",
    activityMetricKey: "mentions",
  },
  news: {
    label: "News",
    activityMetricLabel: "Mentions",
    activityMetricKey: "mentions",
  },
  polymarket: {
    label: "Polymarket",
    activityMetricLabel: "Trades",
    activityMetricKey: "trade_count",
  },
};

function resolveActivityMetricValue(
  stock: StockDetailRow | undefined,
  metricKey: keyof StockDetailRow,
): number | null {
  if (!stock) {
    return null;
  }
  if (metricKey === "mentions") {
    return asNumber(stock.mentions ?? stock.total_mentions);
  }
  return asNumber(stock[metricKey]);
}

export function buildSentimentRows(
  holdings: TrackedHolding[],
  platforms: AdanosPlatformId[],
  platformRows: Map<AdanosPlatformId, Map<string, StockDetailRow>>,
): PortfolioSentimentRow[] {
  return holdings.map((holding) => {
    const snapshots: PlatformSnapshot[] = platforms.map((platformId) => {
      const config = PLATFORM_CONFIG[platformId];
      const stock = platformRows.get(platformId)?.get(holding.symbol);

      return {
        platformId,
        label: config.label,
        buzzScore: stock?.buzz_score ?? null,
        bullishPct: asNumber(stock?.bullish_pct),
        trend: normalizeTrend(stock?.trend),
        sentiment: stock?.sentiment_score ?? null,
        activityMetricLabel: config.activityMetricLabel,
        activityMetricValue: resolveActivityMetricValue(stock, config.activityMetricKey),
      };
    });

    const buzzValues = snapshots
      .map((snapshot) => snapshot.buzzScore)
      .filter((value): value is number => value !== null);
    const sentimentValues = snapshots
      .map((snapshot) => snapshot.sentiment)
      .filter((value): value is number => value !== null);

    return {
      ...holding,
      compositeBuzz: buzzValues.length ? average(buzzValues) : null,
      compositeSentiment: sentimentValues.length ? average(sentimentValues) : null,
      coverage: buzzValues.length,
      compositeSignal: buildCompositeSignal(snapshots),
      platforms: snapshots,
    };
  });
}

export async function fetchComparison(
  network: NetworkAPI,
  apiKey: string,
  platformId: AdanosPlatformId,
  tickers: string[],
  lookbackDays: number,
  now: Date,
) {
  const url = new URL(`${ADANOS_BASE_URL}/${platformId}/stocks/v1/compare`);
  url.searchParams.set("tickers", tickers.join(","));
  const dateRange = buildUtcDateRange(lookbackDays, now);
  url.searchParams.set("from", dateRange.from);
  url.searchParams.set("to", dateRange.to);

  const response = await network.request({
    url: url.toString(),
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-API-Key": apiKey,
    },
  });

  const body = readJsonSafely(response) as {
    stocks?: StockDetailRow[];
    detail?: { in_progress?: number; reset_at?: string; error?: string; message?: string };
  } | null;
  const detail = body?.detail;
  const held = response.status === 429 && (
    Number(detail?.in_progress) > 0 || /held by requests in progress/i.test(detail?.error ?? "")
  );
  const quota = held ? null : (
    (response.status === 429 ? parseAccountStatusFromError(body) : null)
    ?? parseAccountStatusFromHeaders(response)
  );
  const reset = [getHeader(response.headers, "X-RateLimit-Reset-Monthly"), detail?.reset_at]
    .map(value => value ? Date.parse(value) : NaN)
    .find(time => Number.isFinite(time) && time > now.getTime());
  const stocks = Array.isArray(body?.stocks) && body.stocks.every(row => typeof row?.ticker === "string")
    ? body.stocks : null;
  const success = isSuccessful(response.status);
  const retrySeconds = Number(getHeader(response.headers, "Retry-After"));
  return {
    // Keep only displayed metrics in durable storage (compare also returns trend histories).
    stocks: success && stocks ? stocks.map(stock => ({
      ticker: stock.ticker, company_name: stock.company_name,
      buzz_score: asNumber(stock.buzz_score), bullish_pct: asNumber(stock.bullish_pct),
      trend: normalizeTrend(stock.trend), sentiment_score: asNumber(stock.sentiment_score),
      mentions: asNumber(stock.mentions ?? stock.total_mentions), trade_count: asNumber(stock.trade_count),
    })) : null,
    error: success ? (stocks ? null : "Invalid comparison response") : extractErrorMessage(body, response.status),
    stop: [401, 403, 429].includes(response.status),
    retryAt: response.status === 429 && Number.isFinite(retrySeconds) && retrySeconds > 0
      ? now.getTime() + retrySeconds * 1000 : undefined,
    quota,
    reset,
  };
}

function readJsonSafely(response: NetworkResponse): unknown {
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    return null;
  }
}

function isSuccessful(status: number): boolean {
  return status >= 200 && status < 300;
}

function extractErrorMessage(payload: unknown, status: number): string {
  if (!payload || typeof payload !== "object") {
    return `HTTP ${status}`;
  }

  const detail = (payload as { detail?: unknown }).detail;

  if (typeof detail === "string") {
    return detail;
  }

  if (detail && typeof detail === "object") {
    const fields = detail as { message?: unknown; error?: unknown };
    const message = fields.message ?? fields.error;
    if (typeof message === "string") {
      return message;
    }
  }

  return `HTTP ${status}`;
}

export function parseAccountStatusFromHeaders(response: NetworkResponse): AdanosAccountStatus | null {
  const accountType = normalizeAccountType(getHeader(response.headers, "X-Account-Type"));
  const monthlyLimit = parseMonthlyCount(getHeader(response.headers, "X-RateLimit-Limit-Monthly"));
  const monthlyRemaining = parseMonthlyCount(
    getHeader(response.headers, "X-RateLimit-Remaining-Monthly"),
  );
  const monthlyUsed = parseMonthlyCount(getHeader(response.headers, "X-RateLimit-Used-Monthly")) ?? 0;

  if (!accountType && monthlyLimit === undefined && monthlyRemaining === undefined) {
    return null;
  }

  return {
    status: monthlyRemaining === 0 ? "monthly_limit_exceeded" : "active",
    accountType: accountType ?? "free",
    monthlyLimit: monthlyLimit ?? null,
    monthlyUsed,
    monthlyRemaining: monthlyRemaining ?? null,
    hasUnlimitedRequests: monthlyLimit === null,
    pricingUrl: ADANOS_PRICING_URL,
    apiKeyPersistsAfterUpgrade: true,
    checkedAt: new Date().toISOString(),
  };
}

function getHeader(headers: Record<string, string>, name: string): string | null {
  const normalizedName = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === normalizedName);
  return entry?.[1] ?? null;
}

export function buildUtcDateRange(lookbackDays: number, now = new Date()) {
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1) {
    throw new Error("Lookback must be a positive whole number of UTC days.");
  }

  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (lookbackDays - 1));

  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  };
}

export function parseAccountStatusFromError(payload: unknown): AdanosAccountStatus | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const detail = (payload as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object") {
    return null;
  }

  const fields = detail as { error?: string; message?: string };
  if (!isMonthlyLimitExceededMessage([fields.error, fields.message].join(" "))) {
    return null;
  }

  const limit = parseNumberField("limit" in detail ? detail.limit : null) ?? 250;
  const used = parseNumberField("used" in detail ? detail.used : null) ?? limit;
  const accountType = normalizeAccountType("account_type" in detail ? detail.account_type : null) ?? "free";

  return {
    status: "monthly_limit_exceeded",
    accountType,
    monthlyLimit: accountType === "free" ? limit : null,
    monthlyUsed: used,
    monthlyRemaining: accountType === "free" ? Math.max(0, limit - used) : null,
    hasUnlimitedRequests: accountType !== "free",
    pricingUrl: ADANOS_PRICING_URL,
    apiKeyPersistsAfterUpgrade: true,
    checkedAt: new Date().toISOString(),
  };
}

function normalizeAccountType(value: unknown): AdanosAccountType | null {
  if (typeof value !== "string") {
    return null;
  }

  switch (value.toLowerCase()) {
    case "free":
    case "hobby":
    case "professional":
    case "premium":
      return value.toLowerCase() as AdanosAccountType;
    default:
      return null;
  }
}

function parseMonthlyCount(value: string | null): number | null | undefined {
  if (value === null) {
    return undefined;
  }

  if (value.toLowerCase() === "unlimited") {
    return null;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseNumberField(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function average(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeTrend(value: unknown): "rising" | "falling" | "stable" | null {
  if (value === "rising" || value === "falling" || value === "stable") {
    return value;
  }

  return null;
}
