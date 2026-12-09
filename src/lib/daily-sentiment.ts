import type { NetworkAPI, StorageAPI } from "@wealthfolio/addon-sdk";
import type {
  AdanosAccountStatus, AdanosPlatformId, PortfolioSentimentResult, StockDetailRow, TrackedHolding,
} from "../types";
import { buildSentimentRows, fetchComparison, PLATFORM_CONFIG } from "./adanos-client";
import { apiKeyId } from "./api-key-id";
import { PLATFORM_ORDER } from "./utils";

const DAY = 86_400_000;

interface SourceSnapshot {
  stocks: StockDetailRow[];
  fetchedAt: string;
  lookbackDays: number;
}

interface DailyCache {
  sources: Partial<Record<AdanosPlatformId, SourceSnapshot>>;
  errors: Partial<Record<AdanosPlatformId, string>>;
  day?: string;
  pending: AdanosPlatformId[];
  quota?: AdanosAccountStatus;
  reportedReset?: number;
  pausedUntil?: number;
  retryAt?: number;
}

interface FetchArgs {
  storage: Pick<StorageAPI, "get" | "set">;
  network: NetworkAPI;
  apiKey: string;
  holdings: TrackedHolding[];
  enabledPlatforms: AdanosPlatformId[];
  lookbackDays: number;
  now?: () => Date;
}

async function updateCache(
  { storage, network, apiKey, holdings, lookbackDays }: FetchArgs,
  platforms: AdanosPlatformId[],
  clock: () => Date,
): Promise<DailyCache> {
  const key = "adanos_daily_sentiment_v1_" + apiKeyId(apiKey);
  const raw = await storage.get(key);
  const cache: DailyCache = raw == null ? { sources: {}, errors: {}, pending: [] } : JSON.parse(raw);
  const now = clock();
  const today = now.toISOString().slice(0, 10);
  const waitingUntil = Math.max(cache.pausedUntil ?? 0, cache.retryAt ?? 0);
  if (!holdings.length || !platforms.length || waitingUntil > now.getTime()) return cache;
  if (cache.day !== today) {
    cache.day = today;
    cache.pending = [...platforms];
    cache.errors = {};
    delete cache.retryAt;
  }
  if (cache.pausedUntil) {
    delete cache.pausedUntil;
    delete cache.quota;
  }
  const save = () => storage.set(key, JSON.stringify(cache));
  const tickers = holdings.map(holding => holding.symbol);
  for (const platform of platforms) {
    if (!cache.pending.includes(platform)) continue;
    // Reserve each source before dispatch. A restart can finish the untouched sources.
    cache.pending = cache.pending.filter(source => source !== platform);
    cache.errors[platform] = "The daily comparison was interrupted.";
    await save();
    let result;
    try {
      result = await fetchComparison(network, apiKey, platform, tickers, lookbackDays, now);
    } catch (error) {
      cache.errors[platform] = error instanceof Error ? error.message : "Request failed";
      await save();
      continue;
    }
    if (result.stocks) {
      cache.sources[platform] = { stocks: result.stocks, lookbackDays, fetchedAt: now.toISOString() };
    }
    if (result.error) cache.errors[platform] = result.error;
    else delete cache.errors[platform];
    if (result.quota) cache.quota = result.quota;
    if (result.reset) cache.reportedReset = result.reset;
    if (result.quota?.status === "monthly_limit_exceeded") {
      cache.pausedUntil = (cache.reportedReset ?? 0) > now.getTime()
        ? cache.reportedReset : now.getTime() + 31 * DAY;
      if (result.stop && !result.stocks) cache.pending.push(platform);
    } else if (result.stop) {
      cache.pending = [];
      if (result.retryAfterMs) {
        cache.retryAt = Math.max(clock().getTime() + result.retryAfterMs, nextUtcDay(now));
      }
    }
    await save();
    if (cache.pausedUntil || result.stop) break;
  }
  return cache;
}

function nextUtcDay(now: Date) {
  return (Math.floor(now.getTime() / DAY) + 1) * DAY;
}

const updates = new Map<string, Promise<DailyCache>>();

export async function fetchPortfolioSentiment(args: FetchArgs): Promise<PortfolioSentimentResult> {
  const clock = args.now ?? (() => new Date());
  const platforms = PLATFORM_ORDER.filter(platform => args.enabledPlatforms.includes(platform));
  let update = updates.get(args.apiKey);
  if (!update) {
    update = updateCache(args, platforms, clock).finally(() => updates.delete(args.apiKey));
    updates.set(args.apiKey, update);
  }
  const cache = await update;
  const now = clock();
  const errors: string[] = [];
  const platformRows = new Map<AdanosPlatformId, Map<string, StockDetailRow>>();
  const dates: string[] = [];
  for (const platform of platforms) {
    const saved = cache.sources[platform];
    const issue = cache.errors[platform];
    if (issue) errors.push(`${PLATFORM_CONFIG[platform].label}: ${issue}`);
    if (!saved) {
      if (!issue && args.holdings.length) errors.push(`${PLATFORM_CONFIG[platform].label}: waiting for the next daily comparison.`);
      continue;
    }
    platformRows.set(platform, new Map(saved.stocks.map(stock => [stock.ticker.toUpperCase(), stock])));
    dates.push(saved.fetchedAt);
    const day = saved.fetchedAt.slice(0, 10);
    if (!now.toISOString().startsWith(day) || saved.lookbackDays !== args.lookbackDays) {
      errors.push(`${PLATFORM_CONFIG[platform].label}: showing ${saved.lookbackDays}-day data from ${day} UTC.`);
    }
  }
  const quotaPaused = (cache.pausedUntil ?? 0) > now.getTime();
  const waitingUntil = Math.max(cache.pausedUntil ?? 0, cache.retryAt ?? 0);
  return {
    holdings: buildSentimentRows(args.holdings, platforms, platformRows),
    errors,
    fetchedAt: dates.sort().at(-1) ?? null,
    quota: cache.quota ?? null,
    quotaPaused,
    estimatedReset: quotaPaused && cache.reportedReset !== cache.pausedUntil,
    nextRefreshAt: waitingUntil > now.getTime() ? waitingUntil : nextUtcDay(now),
  };
}
