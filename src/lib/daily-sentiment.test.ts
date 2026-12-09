import type { NetworkRequest, NetworkResponse } from "@wealthfolio/addon-sdk";
import { describe, expect, it, vi } from "vitest";
import { fetchPortfolioSentiment } from "./daily-sentiment";
import type { AdanosPlatformId } from "../types";

const start = "2026-08-25T23:59:59Z";
const midnight = "2026-08-26T00:00:00Z";
const reset = "2026-08-26T10:30:00Z";
const sources: AdanosPlatformId[] = ["reddit", "x", "news", "polymarket"];
const holdings = Array.from({ length: 10 }, (_, index) => ({
  symbol: "STK" + index, name: "Example", weight: 10, marketValueBase: 1, baseCurrency: "USD",
}));

function reply(body: unknown, status = 200, headers: Record<string, string> = {}): NetworkResponse {
  return { status, body: JSON.stringify(body), headers };
}

const comparison = { stocks: [{ ticker: "STK9", buzz_score: 9 }, { ticker: "STK0", buzz_score: 25 }] };

function fixture(values = new Map<string, string>()) {
  const request = vi.fn(async (_request: NetworkRequest) => reply(comparison));
  // Each open gets a new storage adapter over the same durable data.
  function open(time: string | (() => Date) = start, platforms = sources, lookbackDays = 7, apiKey = "example") {
    return fetchPortfolioSentiment({
      storage: {
        get: async (key: string) => values.get(key) ?? null,
        set: async (key: string, value: string) => { values.set(key, value); },
      },
      network: { request }, apiKey, holdings,
      lookbackDays, enabledPlatforms: platforms, now: typeof time === "function" ? time : () => new Date(time),
    });
  }
  return { request, open, values };
}

describe("daily sentiment", () => {
  it("sends all ten tickers once per enabled source and matches partial, reordered results by ticker", async () => {
    const { request, open } = fixture();
    const result = await open();
    expect(request).toHaveBeenCalledTimes(4);
    for (const [index, [call]] of request.mock.calls.entries()) {
      const url = new URL(call.url);
      expect(url.pathname).toBe(`/${sources[index]}/stocks/v1/compare`);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        tickers: holdings.map(h => h.symbol).join(","), from: "2026-08-19", to: "2026-08-25",
      });
    }
    expect(result.holdings[0].compositeBuzz).toBe(25);
    expect(result.holdings[1].coverage).toBe(0);
    expect(result.holdings[9].compositeBuzz).toBe(9);
  });

  it("reuses the daily snapshot across concurrent opens, settings changes and reloads until UTC midnight", async () => {
    const { request, open } = fixture();
    await Promise.all([open(start, ["reddit"]), open(start, ["reddit"])]);
    const cached = await open(start, sources, 30);
    expect(request).toHaveBeenCalledTimes(1);
    expect(cached.holdings[0].compositeBuzz).toBe(25);
    expect(cached.errors).toContain("News: waiting for the next daily comparison.");
    expect(cached.errors.join(" ")).toMatch(/7-day.*2026-08-25/);
    await open(midnight);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("keeps the previous source snapshot when the next daily fetch fails", async () => {
    const { request, open } = fixture();
    await open(start, ["reddit"]);
    request.mockRejectedValueOnce(new Error("offline"));
    const stale = await open(midnight, ["reddit"]);
    expect(stale.holdings[0].compositeBuzz).toBe(25);
    expect(stale.fetchedAt).toBe(new Date(start).toISOString());
    await open(midnight);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("stops on a monthly 429, persists the reset and resumes exactly at the boundary", async () => {
    const { request, open } = fixture();
    request.mockResolvedValueOnce(reply({ detail: { error: "Monthly API limit exceeded", reset_at: reset } }, 429));
    await open();
    await open("2026-08-26T10:29:59.999Z");
    expect(request).toHaveBeenCalledTimes(1);
    await open(reset);
    expect(request).toHaveBeenCalledTimes(5);
    await open(reset);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("retries the rejected source after an intraday reset without repeating an earlier success", async () => {
    const { request, open } = fixture();
    request.mockResolvedValueOnce(reply(comparison)).mockResolvedValueOnce(
      reply({ detail: { error: "Monthly API limit exceeded", reset_at: reset } }, 429),
    );
    await open(midnight);
    await open("2026-08-26T10:29:59.999Z");
    expect(request).toHaveBeenCalledTimes(2);
    const resumed = await open(reset);
    expect(request.mock.calls.map(([r]) => new URL(r.url).pathname.split("/")[1])).toEqual([
      "reddit", "x", "x", "news", "polymarket",
    ]);
    expect(resumed.errors).toEqual([]);
  });

  it("saves the last successful response and skips that source at an intraday reset", async () => {
    const { request, open } = fixture();
    request.mockResolvedValueOnce(reply(comparison, 200, {
      "x-ratelimit-remaining-monthly": "0", "x-ratelimit-reset-monthly": reset,
    }));
    const last = await open(midnight);
    expect(last.holdings[0].compositeBuzz).toBe(25);
    await open("2026-08-26T10:29:59.999Z");
    expect(request).toHaveBeenCalledTimes(1);
    await open(reset);
    expect(request.mock.calls.map(([r]) => new URL(r.url).pathname.split("/")[1])).toEqual(sources);
  });

  it("can finish untouched sources after closing during a request without repeating the interrupted one", async () => {
    const first = fixture();
    let atInterruption = new Map<string, string>();
    first.request.mockResolvedValueOnce(reply(comparison)).mockImplementationOnce(async () => {
      // Capture exactly what a new process would see if closed during the X request.
      atInterruption = new Map(first.values);
      return reply(comparison);
    });
    await first.open();
    const restarted = fixture(atInterruption);
    const data = await restarted.open();
    expect(restarted.request.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual([
      "/news/stocks/v1/compare", "/polymarket/stocks/v1/compare",
    ]);
    expect(data.holdings[0].coverage).toBe(3);
    expect(data.errors).toEqual(["X.com: The daily comparison was interrupted."]);
    const selected = await restarted.open(start, ["reddit", "news"]);
    expect(selected.errors).toEqual([]);
  });

  it("isolates daily data and cooldowns for different keys, even with the same suffix", async () => {
    const { request, open, values } = fixture();
    request.mockResolvedValueOnce(reply({ detail: { error: "Monthly API limit exceeded", reset_at: reset } }, 429));
    await open(start, ["reddit"], 7, "first-example");
    const result = await open(start, ["reddit"], 7, "other-example");
    expect(result.holdings[0].compositeBuzz).toBe(25);
    await open(start, ["reddit"], 7, "first-example");
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([...values])).not.toContain("first-example");
  });

  it("uses a conservative retry date when a monthly 429 has no reset and distinguishes it in the UI", async () => {
    const { request, open } = fixture();
    request.mockResolvedValueOnce(reply({ detail: { message: "Free tier limit of 250 requests per month exceeded" } }, 429));
    const data = await open();
    expect(data).toMatchObject({
      quotaPaused: true, estimatedReset: true, nextRefreshAt: Date.parse("2026-09-25T23:59:59Z"),
    });
    await open("2026-09-25T23:59:58Z");
    expect(request).toHaveBeenCalledTimes(1);
    await open("2026-09-25T23:59:59Z");
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("honors a short Retry-After that extends beyond the next UTC midnight", async () => {
    const { request, open } = fixture();
    let time = "2026-08-25T23:59:55Z";
    request.mockResolvedValueOnce(reply(comparison)).mockImplementationOnce(async () => {
      time = "2026-08-25T23:59:59Z";
      return reply({ detail: "Too many requests" }, 429, { "Retry-After": "5" });
    });
    await open(() => new Date(time));
    const held = await open(midnight);
    expect(held.quotaPaused).toBe(false);
    expect(held.nextRefreshAt).toBe(Date.parse("2026-08-26T00:00:04Z"));
    expect(request).toHaveBeenCalledTimes(2);
    await open("2026-08-26T00:00:04Z");
    expect(request).toHaveBeenCalledTimes(6);
  });

  it.each([
    [ { error: "Too many requests" }, {} ],
    [ { error: "Monthly API limit exceeded", in_progress: 1 }, { "x-ratelimit-remaining-monthly": "0" } ],
  ] as const)("does not mistake temporary throttling for monthly exhaustion (%j)", async (detail, headers) => {
    const { request, open } = fixture();
    request.mockResolvedValueOnce(reply({ detail }, 429, { ...headers }));
    await open();
    await open();
    expect(request).toHaveBeenCalledTimes(1);
    await open(midnight);
    expect(request).toHaveBeenCalledTimes(5);
  });
});
