import type { NetworkAPI, NetworkResponse, StorageAPI } from "@wealthfolio/addon-sdk";
import type {
  AdanosAccountStatus,
  AdanosAccountType,
  AdanosPlatformId,
  PlatformSnapshot,
  PortfolioSentimentResult,
  PortfolioSentimentRow,
  StockDetailRow,
  TrackedHolding,
} from "../types";
import {
  ADANOS_PRICING_URL,
  PLATFORM_ORDER,
  buildCompositeSignal,
  isMonthlyLimitExceededMessage,
} from "./utils";

const ADANOS_BASE_URL = "https://api.adanos.org";

const PLATFORM_CONFIG: Record<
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

interface FetchPortfolioSentimentArgs {
  network: NetworkAPI;
  storage: Pick<StorageAPI, "get" | "set">;
  apiKey: string;
  holdings: TrackedHolding[];
  lookbackDays: number;
  enabledPlatforms: AdanosPlatformId[];
  /** Ask the API again instead of reusing what this UTC day already loaded. */
  force?: boolean;
  now?: Date;
}

interface SourceRows {
  fetchedAt: string;
  stocks: Record<string, StockDetailRow>;
}

type SourceCache = Partial<Record<AdanosPlatformId, SourceRows>>;

const CACHE_KEY = "adanos_sentiment_cache";

class AdanosRequestError extends Error {
  accountStatus: AdanosAccountStatus | null;

  constructor(message: string, accountStatus: AdanosAccountStatus | null = null) {
    super(message);
    this.name = "AdanosRequestError";
    this.accountStatus = accountStatus;
  }
}

export async function fetchAccountStatus(
  network: NetworkAPI,
  apiKey: string,
  now = new Date(),
): Promise<AdanosAccountStatus> {
  const url = new URL(`${ADANOS_BASE_URL}/reddit/stocks/v1/compare`);
  const dateRange = buildUtcDateRange(1, now);
  url.searchParams.set("tickers", "TSLA");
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

  const accountStatusFromHeaders = parseAccountStatusFromHeaders(response);

  if (!isSuccessful(response.status)) {
    const errorPayload = readJsonSafely(response);
    const accountStatusFromError = parseAccountStatusFromError(errorPayload);
    const mergedAccountStatus = mergeAccountStatuses(
      [accountStatusFromHeaders, accountStatusFromError].filter(
        (status): status is AdanosAccountStatus => status !== null,
      ),
    );

    if (mergedAccountStatus) {
      return mergedAccountStatus;
    }

    throw new AdanosRequestError(`Account status: ${extractErrorMessage(errorPayload, response.status)}`);
  }

  if (!accountStatusFromHeaders) {
    throw new Error("Account status headers missing from Adanos response.");
  }

  return accountStatusFromHeaders;
}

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

export async function fetchPortfolioSentiment({
  network,
  storage,
  apiKey,
  holdings,
  lookbackDays,
  enabledPlatforms,
  force = false,
  now = new Date(),
}: FetchPortfolioSentimentArgs): Promise<PortfolioSentimentResult> {
  const tickers = holdings.map((holding) => holding.symbol).sort();
  const platforms = PLATFORM_ORDER.filter((platformId) => enabledPlatforms.includes(platformId));
  const range = buildUtcDateRange(lookbackDays, now);
  const cacheId = [apiKey.slice(-6), range.from, range.to, ...tickers].join("|");
  const sources = await loadSourceCache(storage, cacheId);
  const missing = platforms.filter((platformId) => force || !sources[platformId]);
  const accountStatuses: AdanosAccountStatus[] = [];
  const errors: string[] = [];

  await Promise.all(
    missing.map(async (platformId) => {
      try {
        sources[platformId] = {
          fetchedAt: now.toISOString(),
          stocks: await fetchSource(network, apiKey, platformId, tickers, range, accountStatuses),
        };
      } catch (error) {
        if (error instanceof AdanosRequestError && error.accountStatus) {
          accountStatuses.push(error.accountStatus);
        }
        errors.push(error instanceof Error ? error.message : "Request failed");
      }
    }),
  );

  if (errors.length < missing.length) {
    // Without storage the dashboard still works, it only asks the API again next time.
    await storage.set(CACHE_KEY, JSON.stringify({ id: cacheId, sources })).catch(() => undefined);
  }

  const rows: PortfolioSentimentRow[] = holdings.map((holding) => {
    const snapshots: PlatformSnapshot[] = platforms.map((platformId) => {
      const config = PLATFORM_CONFIG[platformId];
      const row = sources[platformId]?.stocks[holding.symbol];
      // Compare answers an unknown or unmentioned ticker with a zero row.
      const stock = row?.buzz_score ? row : undefined;

      return {
        platformId,
        label: config.label,
        buzzScore: stock?.buzz_score ?? null,
        bullishPct: asNumber(stock?.bullish_pct),
        bearishPct: asNumber(stock?.bearish_pct),
        trend: normalizeTrend(stock?.trend),
        activityMetricLabel: config.activityMetricLabel,
        activityMetricValue: resolveActivityMetricValue(stock, config.activityMetricKey),
      };
    });

    const buzzValues = snapshots
      .map((snapshot) => snapshot.buzzScore)
      .filter((value): value is number => value !== null);

    return {
      ...holding,
      compositeBuzz: buzzValues.length ? average(buzzValues) : null,
      coverage: buzzValues.length,
      compositeSignal: buildCompositeSignal(snapshots),
      platforms: snapshots,
    };
  });

  return {
    holdings: rows,
    errors,
    fetchedAt:
      platforms.flatMap((platformId) => sources[platformId]?.fetchedAt ?? []).sort()[0] ??
      now.toISOString(),
    quota: mergeAccountStatuses(accountStatuses),
  };
}

async function loadSourceCache(
  storage: Pick<StorageAPI, "get">,
  cacheId: string,
): Promise<SourceCache> {
  try {
    const cache = JSON.parse((await storage.get(CACHE_KEY)) ?? "null");
    return cache?.id === cacheId ? cache.sources : {};
  } catch {
    return {};
  }
}

/** One compare request for all tickers. Its rows arrive in any order. */
async function fetchSource(
  network: NetworkAPI,
  apiKey: string,
  platformId: AdanosPlatformId,
  tickers: string[],
  range: UtcDateRange,
  accountStatuses: AdanosAccountStatus[],
): Promise<Record<string, StockDetailRow>> {
  const compare = async (symbols: string[]) => {
    const result = await fetchCompare(network, apiKey, platformId, symbols, range);
    if (result.accountStatus) {
      accountStatuses.push(result.accountStatus);
    }
    return result.stocks;
  };
  const rows = await compare(tickers);
  const stocks = Object.fromEntries(rows.map((row) => [row.ticker, row]));

  // Compare names an alias by its main symbol (GOOG arrives as GOOGL) without saying which
  // ticker it answers. Asked alone, the only row is the answer.
  await Promise.all(
    tickers
      .filter((ticker) => !stocks[ticker])
      .map(async (ticker) => {
        const [row] = await compare([ticker]);
        stocks[ticker] = row ?? { ticker, company_name: null };
      }),
  );

  return stocks;
}

async function fetchCompare(
  network: NetworkAPI,
  apiKey: string,
  platformId: AdanosPlatformId,
  tickers: string[],
  range: UtcDateRange,
): Promise<{ stocks: StockDetailRow[]; accountStatus: AdanosAccountStatus | null }> {
  const { label } = PLATFORM_CONFIG[platformId];
  const url = new URL(`${ADANOS_BASE_URL}/${platformId}/stocks/v1/compare`);
  url.searchParams.set("tickers", tickers.join(","));
  url.searchParams.set("from", range.from);
  url.searchParams.set("to", range.to);

  const response = await network.request({
    url: url.toString(),
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-API-Key": apiKey,
    },
  });

  const accountStatusFromHeaders = parseAccountStatusFromHeaders(response);
  const payload = readJsonSafely(response);

  if (!isSuccessful(response.status)) {
    const accountStatusFromError = parseAccountStatusFromError(payload);
    throw new AdanosRequestError(
      `${label}: ${extractErrorMessage(payload, response.status)}`,
      mergeAccountStatuses(
        [accountStatusFromHeaders, accountStatusFromError].filter(
          (status): status is AdanosAccountStatus => status !== null,
        ),
      ),
    );
  }

  const stocks = (payload as { stocks?: StockDetailRow[] } | null)?.stocks;
  if (!Array.isArray(stocks)) {
    throw new Error(`${label}: Unexpected response`);
  }

  return { stocks, accountStatus: accountStatusFromHeaders };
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

  if (detail && typeof detail === "object" && "message" in detail) {
    const message = (detail as { message?: unknown }).message;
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

type UtcDateRange = { from: string; to: string };

export function buildUtcDateRange(lookbackDays: number, now = new Date()): UtcDateRange {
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

  const message = "message" in detail ? detail.message : null;
  if (typeof message !== "string" || !isMonthlyLimitExceededMessage(message)) {
    return null;
  }

  const limit = parseNumberField("limit" in detail ? detail.limit : null) ?? 250;
  const used = parseNumberField("used" in detail ? detail.used : null) ?? limit;
  const accountType = normalizeAccountType("account_type" in detail ? detail.account_type : null) ?? "free";

  return {
    status: "monthly_limit_exceeded",
    accountType,
    monthlyLimit: limit,
    monthlyUsed: used,
    monthlyRemaining: Math.max(0, limit - used),
    hasUnlimitedRequests: false,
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
    case "plus":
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

export function mergeAccountStatuses(statuses: AdanosAccountStatus[]): AdanosAccountStatus | null {
  if (statuses.length === 0) {
    return null;
  }

  return statuses.reduce((selected, current) => {
    if (!selected) {
      return current;
    }

    if (current.status === "monthly_limit_exceeded" && selected.status !== "monthly_limit_exceeded") {
      return current;
    }

    if (selected.status === "monthly_limit_exceeded") {
      return selected;
    }

    const selectedRemaining = selected.monthlyRemaining ?? Number.POSITIVE_INFINITY;
    const currentRemaining = current.monthlyRemaining ?? Number.POSITIVE_INFINITY;
    if (currentRemaining < selectedRemaining) {
      return current;
    }

    if (current.monthlyUsed > selected.monthlyUsed) {
      return current;
    }

    return selected;
  }, null as AdanosAccountStatus | null);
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
