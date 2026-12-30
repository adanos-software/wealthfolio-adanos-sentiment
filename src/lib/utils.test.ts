import { describe, expect, it } from "vitest";
import {
  buildTrackedHoldings,
  buildCompositeSignal,
  formatDashboardRequestEstimate,
  formatBullishPercent,
  formatDetailedBuzzScore,
  formatBuzzScore,
  formatTrendLabel,
  getSentimentSide,
  getTrendValueClass,
} from "./utils";
import type { PlatformSnapshot } from "../types";

describe("formatBuzzScore", () => {
  it("formats buzz as a score out of 100", () => {
    expect(formatBuzzScore(84.2)).toBe("84/100");
    expect(formatBuzzScore(84.8)).toBe("85/100");
  });

  it("returns no data for missing values", () => {
    expect(formatBuzzScore(null)).toBe("No data");
    expect(formatBuzzScore(undefined)).toBe("No data");
    expect(formatBuzzScore(Number.NaN)).toBe("No data");
  });
});

describe("formatDetailedBuzzScore", () => {
  it("formats composite buzz with one decimal place", () => {
    expect(formatDetailedBuzzScore(73.94)).toBe("73.9/100");
    expect(formatDetailedBuzzScore(84)).toBe("84.0/100");
  });

  it("returns no data for missing values", () => {
    expect(formatDetailedBuzzScore(null)).toBe("No data");
    expect(formatDetailedBuzzScore(undefined)).toBe("No data");
    expect(formatDetailedBuzzScore(Number.NaN)).toBe("No data");
  });
});

describe("formatBullishPercent", () => {
  it("formats bullish percentage without decimal noise", () => {
    expect(formatBullishPercent(32)).toBe("32%");
    expect(formatBullishPercent(59.4)).toBe("59%");
  });

  it("returns no data for missing values", () => {
    expect(formatBullishPercent(null)).toBe("No data");
    expect(formatBullishPercent(undefined)).toBe("No data");
    expect(formatBullishPercent(Number.NaN)).toBe("No data");
  });
});

describe("trend helpers", () => {
  it("formats trend labels", () => {
    expect(formatTrendLabel("rising")).toBe("Rising");
    expect(formatTrendLabel("falling")).toBe("Falling");
    expect(formatTrendLabel("stable")).toBe("Stable");
    expect(formatTrendLabel(null)).toBe("No data");
  });

  it("maps trend values to semantic classes", () => {
    expect(getTrendValueClass("rising")).toContain("text-success");
    expect(getTrendValueClass("falling")).toContain("text-destructive");
    expect(getTrendValueClass("stable")).toContain("text-warning");
  });
});

describe("request estimate", () => {
  it("counts one request per enabled source", () => {
    expect(formatDashboardRequestEstimate(4)).toContain("uses 4 API requests, one per enabled source.");
    expect(formatDashboardRequestEstimate(1)).toContain("uses 1 API request, one per enabled source.");
  });
});

function snapshot(bullishPct: number | null, bearishPct: number | null): PlatformSnapshot {
  return {
    platformId: "reddit",
    label: "Reddit",
    buzzScore: 77,
    bullishPct,
    bearishPct,
    trend: "rising",
    activityMetricLabel: "Mentions",
    activityMetricValue: 855,
  };
}

describe("sentiment side", () => {
  it.each([
    [33, 16, "bullish"],
    [16, 33, "bearish"],
    [24, 22, "mixed"],
    [25, 22, "bullish"],
    [22, 25, "bearish"],
    [null, null, null],
  ])("weighs %s%% bullish against %s%% bearish as %s", (bullish, bearish, side) => {
    expect(getSentimentSide(bullish, bearish)).toBe(side);
  });
});

describe("composite signal", () => {
  it("calls a stock bullish when most mentions are neutral and bullish ones lead", () => {
    expect(buildCompositeSignal([snapshot(33, 16), snapshot(51, 12), snapshot(23, 5)])).toMatchObject({
      side: "bullish",
      bearishAverage: 11,
      sourceAlignment: { label: "High agreement" },
    });
  });

  it("names sources that disagree and ignores sources without a rated mention", () => {
    expect(buildCompositeSignal([snapshot(35, 42), snapshot(43, 16), snapshot(null, null)])).toMatchObject({
      side: "bullish",
      sourceAlignment: { label: "Wide divergence" },
    });
    expect(buildCompositeSignal([snapshot(33, 16)])?.sourceAlignment.label).toBe("Single source");
    expect(buildCompositeSignal([snapshot(null, null)])).toBeNull();
  });
});

describe("buildTrackedHoldings", () => {
  it("recomputes grouped weights from aggregated market value instead of summing raw weights", () => {
    const holdings = buildTrackedHoldings([
      {
        instrument: {
          symbol: "TSLA",
          name: "Tesla, Inc.",
          classifications: {
            assetType: {
              key: "stock",
            },
          },
        },
        marketValue: { base: 400 },
        weight: 0.8,
        baseCurrency: "EUR",
      },
      {
        instrument: {
          symbol: "TSLA",
          name: "Tesla, Inc.",
          classifications: {
            assetType: {
              key: "stock",
            },
          },
        },
        marketValue: { base: 290 },
        weight: 0.538,
        baseCurrency: "EUR",
      },
      {
        instrument: {
          symbol: "MSFT",
          name: "Microsoft Corporation",
          classifications: {
            assetType: {
              key: "stock",
            },
          },
        },
        marketValue: { base: 310 },
        weight: 0.2,
        baseCurrency: "EUR",
      },
      {
        instrument: {
          symbol: "USD",
          name: "Cash (USD)",
          classifications: {
            assetType: {
              key: "cash",
            },
          },
        },
        marketValue: { base: 1000 },
        weight: 1.0,
        baseCurrency: "EUR",
      },
    ]);

    expect(holdings).toHaveLength(2);
    expect(holdings[0]).toMatchObject({
      symbol: "TSLA",
      marketValueBase: 690,
      weight: 0.69,
    });
    expect(holdings[1]).toMatchObject({
      symbol: "MSFT",
      marketValueBase: 310,
      weight: 0.31,
    });
  });
});
