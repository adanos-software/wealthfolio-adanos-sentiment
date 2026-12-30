import type { NetworkAPI, NetworkRequest, NetworkResponse } from "@wealthfolio/addon-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  buildUtcDateRange,
  fetchAccountStatus,
  fetchPortfolioSentiment,
  mergeAccountStatuses,
  parseAccountStatusFromError,
  parseAccountStatusFromHeaders,
} from "./adanos-client";

const API_KEY = "placeholder";

function response(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): NetworkResponse {
  return { status, headers, body: JSON.stringify(body) };
}

function networkWith(
  implementation: (request: NetworkRequest) => Promise<NetworkResponse>,
): NetworkAPI & { request: ReturnType<typeof vi.fn> } {
  return { request: vi.fn(implementation) };
}

describe("Adanos network client", () => {
  it("builds inclusive UTC date ranges without the deprecated days parameter", () => {
    const now = new Date("2026-08-25T23:45:00-07:00");

    expect(buildUtcDateRange(1, now)).toEqual({ from: "2026-08-26", to: "2026-08-26" });
    expect(buildUtcDateRange(7, now)).toEqual({ from: "2026-08-20", to: "2026-08-26" });
  });

  it("parses unlimited professional headers case-insensitively", () => {
    expect(
      parseAccountStatusFromHeaders({
        status: 200,
        body: "{}",
        headers: {
          "x-account-type": "professional",
          "x-ratelimit-limit-monthly": "unlimited",
          "x-ratelimit-remaining-monthly": "unlimited",
          "x-ratelimit-used-monthly": "39875",
        },
      }),
    ).toMatchObject({
      status: "active",
      accountType: "professional",
      monthlyLimit: null,
      monthlyRemaining: null,
      monthlyUsed: 39875,
      hasUnlimitedRequests: true,
    });
  });

  it("parses monthly limit exceeded payloads", () => {
    expect(
      parseAccountStatusFromError({
        detail: {
          error: "Monthly API limit exceeded",
          message: "You have exceeded your hobby account limit of 250000 requests per month.",
          limit: 250000,
          used: 250000,
          account_type: "hobby",
        },
      }),
    ).toMatchObject({
      status: "monthly_limit_exceeded",
      accountType: "hobby",
      monthlyLimit: 250000,
      monthlyRemaining: 0,
      monthlyUsed: 250000,
      hasUnlimitedRequests: false,
    });
  });

  it("prefers exhausted quota states when merging", () => {
    const base = {
      accountType: "free" as const,
      monthlyLimit: 250,
      hasUnlimitedRequests: false,
      pricingUrl: "https://adanos.com/pricing",
      apiKeyPersistsAfterUpgrade: true,
    };
    const merged = mergeAccountStatuses([
      {
        ...base,
        status: "active",
        monthlyUsed: 120,
        monthlyRemaining: 130,
        checkedAt: "2026-03-16T20:00:00.000Z",
      },
      {
        ...base,
        status: "monthly_limit_exceeded",
        monthlyUsed: 250,
        monthlyRemaining: 0,
        checkedAt: "2026-03-16T20:00:01.000Z",
      },
    ]);

    expect(merged?.status).toBe("monthly_limit_exceeded");
    expect(merged?.monthlyRemaining).toBe(0);
  });

  it("returns quota status instead of throwing on a brokered 429 response", async () => {
    const network = networkWith(async () =>
      response(
        {
          detail: {
            message: "You have exceeded your free account limit of 250 requests per month.",
            limit: 250,
            used: 250,
            account_type: "free",
          },
        },
        429,
        {
          "X-Account-Type": "free",
          "X-RateLimit-Limit-Monthly": "250",
          "X-RateLimit-Remaining-Monthly": "0",
          "X-RateLimit-Used-Monthly": "250",
        },
      ),
    );

    await expect(
      fetchAccountStatus(network, API_KEY, new Date("2026-08-25T12:00:00Z")),
    ).resolves.toMatchObject({
      status: "monthly_limit_exceeded",
      accountType: "free",
      monthlyRemaining: 0,
    });
    expect(network.request).toHaveBeenCalledWith({
      url: "https://api.adanos.org/reddit/stocks/v1/compare?tickers=TSLA&from=2026-08-25&to=2026-08-25",
      method: "GET",
      headers: { Accept: "application/json", "X-API-Key": API_KEY },
    });
  });

  const holding = (symbol: string) => ({
    symbol,
    name: symbol,
    weight: 0.5,
    marketValueBase: 100,
    baseCurrency: "EUR",
  });
  const rows: Record<string, object> = {
    AAPL: { ticker: "AAPL", buzz_score: 77.4, bullish_pct: 33, bearish_pct: 16, mentions: 856, trend: "rising" },
    // The API answers GOOG under its main symbol and an unknown ticker with a zero row.
    GOOG: { ticker: "GOOGL", buzz_score: 81.8, bullish_pct: 27, bearish_pct: 19, mentions: 1711, trend: "rising" },
    ZZZQ: { ticker: "ZZZQ", buzz_score: 0, bullish_pct: null, bearish_pct: null, mentions: 0, trend: null },
  };

  function dashboard(symbols: string[]) {
    const saved = new Map<string, string>();
    const network = networkWith(async ({ url }) => {
      const tickers = new URL(url).searchParams.get("tickers") ?? "";
      return response(
        { stocks: tickers.split(",").map((ticker) => rows[ticker]).reverse() },
        200,
        { "X-Account-Type": "free", "X-RateLimit-Limit-Monthly": "250", "X-RateLimit-Remaining-Monthly": "244" },
      );
    });
    const open = (options: Partial<Parameters<typeof fetchPortfolioSentiment>[0]> = {}) =>
      fetchPortfolioSentiment({
        network,
        storage: {
          get: async (key) => saved.get(key) ?? null,
          set: async (key, value) => void saved.set(key, value),
        },
        apiKey: API_KEY,
        holdings: symbols.map(holding),
        lookbackDays: 7,
        enabledPlatforms: ["reddit", "x"],
        now: new Date("2026-08-25T12:00:00Z"),
        ...options,
      });
    const urls = () => network.request.mock.calls.map(([request]) => decodeURIComponent(request.url));
    return { network, open, urls };
  }

  it("sends all tickers in one request per source and matches the rows by ticker", async () => {
    const { open, urls } = dashboard(["ZZZQ", "AAPL"]);
    const result = await open();

    expect(urls()).toEqual([
      "https://api.adanos.org/reddit/stocks/v1/compare?tickers=AAPL,ZZZQ&from=2026-08-19&to=2026-08-25",
      "https://api.adanos.org/x/stocks/v1/compare?tickers=AAPL,ZZZQ&from=2026-08-19&to=2026-08-25",
    ]);
    expect(result.holdings[0]).toMatchObject({ symbol: "ZZZQ", coverage: 0, compositeSignal: null });
    expect(result.holdings[1]).toMatchObject({
      symbol: "AAPL",
      coverage: 2,
      compositeSignal: { side: "bullish" },
      platforms: [{ buzzScore: 77.4, bullishPct: 33, bearishPct: 16, activityMetricValue: 856 }, {}],
    });
    expect(result.quota).toMatchObject({ accountType: "free", monthlyRemaining: 244 });
  });

  it("asks for a ticker by itself when compare answers it under another symbol", async () => {
    const { open, urls } = dashboard(["GOOG", "AAPL"]);
    const result = await open({ enabledPlatforms: ["reddit"] });

    expect(urls()[1]).toBe("https://api.adanos.org/reddit/stocks/v1/compare?tickers=GOOG&from=2026-08-19&to=2026-08-25");
    expect(urls()).toHaveLength(2);
    expect(result.holdings[0]).toMatchObject({ symbol: "GOOG", compositeBuzz: 81.8 });
  });

  it("reuses the data of the UTC day until the user refreshes or asks for something else", async () => {
    const { network, open } = dashboard(["AAPL"]);
    const requests = async (options?: Parameters<typeof open>[0]) => {
      network.request.mockClear();
      const { holdings } = await open(options);
      expect(holdings[0].compositeBuzz).toBe(77.4);
      return network.request.mock.calls.length;
    };

    expect(await requests()).toBe(2);
    expect(await requests()).toBe(0);
    expect(await requests({ enabledPlatforms: ["reddit", "x", "news"] })).toBe(1);
    expect(await requests({ force: true })).toBe(2);
    expect(await requests({ lookbackDays: 30 })).toBe(2);
    expect(await requests({ now: new Date("2026-08-26T00:00:00Z") })).toBe(2);
    expect(await requests({ now: new Date("2026-08-26T01:00:00Z"), apiKey: "another-key" })).toBe(2);
  });

  it("keeps the loaded data when a refresh fails and asks a failed source again", async () => {
    const { network, open } = dashboard(["AAPL"]);
    network.request.mockResolvedValueOnce(response({ detail: "Service unavailable" }, 503));
    const first = await open();
    expect(first.errors).toEqual(["Reddit: Service unavailable"]);
    expect(first.holdings[0].coverage).toBe(1);

    network.request.mockClear();
    expect((await open()).holdings[0].coverage).toBe(2);
    expect(network.request).toHaveBeenCalledTimes(1);

    network.request.mockRejectedValue(new Error("offline"));
    const offline = await open({ force: true });
    expect(offline.holdings[0].coverage).toBe(2);
    expect(offline.errors).toEqual(["offline", "offline"]);
  });
});
