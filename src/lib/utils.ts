import type {
  AdanosPlatformId,
  AdanosPreferences,
  AdanosTrend,
  CompositeAlignment,
  CompositeSignal,
  PlatformSnapshot,
  SentimentSide,
  TrackedHolding,
} from "../types";

interface HoldingLike {
  instrument?: {
    symbol?: string | null;
    name?: string | null;
    classifications?: {
      assetType?: {
        key?: string | null;
      } | null;
    } | null;
  } | null;
  assetKind?: string | null;
  marketValue?: {
    base?: number | null;
  } | null;
  weight?: number | null;
  baseCurrency?: string | null;
}

export const DEFAULT_PREFERENCES: AdanosPreferences = {
  lookbackDays: 7,
  enabledPlatforms: ["reddit", "x", "news", "polymarket"],
};

export const ADANOS_PRICING_URL = "https://adanos.com/pricing";

const FIAT_SYMBOLS = new Set([
  "AUD",
  "CAD",
  "CHF",
  "CNY",
  "DKK",
  "EUR",
  "GBP",
  "HKD",
  "JPY",
  "NOK",
  "NZD",
  "SEK",
  "USD",
]);

export const PLATFORM_ORDER: AdanosPlatformId[] = ["reddit", "x", "news", "polymarket"];

export function buildTrackedHoldings(holdings: HoldingLike[], maxSymbols = 10): TrackedHolding[] {
  const bySymbol = new Map<string, TrackedHolding>();
  let totalIncludedMarketValueBase = 0;

  for (const holding of holdings) {
    const symbol = holding.instrument?.symbol?.trim().toUpperCase();
    const assetTypeKey = holding.instrument?.classifications?.assetType?.key?.toLowerCase();

    if (!symbol || !isTickerCandidate(symbol)) {
      continue;
    }

    if (holding.assetKind === "FX") {
      continue;
    }

    if (
      assetTypeKey?.includes("cash") ||
      assetTypeKey?.includes("currency") ||
      assetTypeKey?.includes("crypto")
    ) {
      continue;
    }

    const marketValueBase = holding.marketValue?.base ?? 0;

    if (marketValueBase <= 0) {
      continue;
    }

    totalIncludedMarketValueBase += marketValueBase;

    const existing = bySymbol.get(symbol);

    if (existing) {
      existing.marketValueBase += marketValueBase;
      continue;
    }

    bySymbol.set(symbol, {
      symbol,
      name: holding.instrument?.name || symbol,
      weight: 0,
      marketValueBase,
      baseCurrency: holding.baseCurrency || "USD",
    });
  }

  const trackedHoldings = Array.from(bySymbol.values())
    .sort((left, right) => right.marketValueBase - left.marketValueBase)
    .slice(0, maxSymbols);

  if (totalIncludedMarketValueBase > 0) {
    for (const holding of trackedHoldings) {
      holding.weight = holding.marketValueBase / totalIncludedMarketValueBase;
    }
  }

  return trackedHoldings;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "No data";
  }

  return `${(value * 100).toFixed(digits)}%`;
}

export function formatCompactNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "No data";
  }

  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: value >= 100 ? 0 : 1,
    notation: value >= 1000 ? "compact" : "standard",
  }).format(value);
}

export function formatBuzzScore(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "No data";
  }

  return `${Math.round(value)}/100`;
}

export function formatDetailedBuzzScore(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "No data";
  }

  return `${value.toFixed(1)}/100`;
}

export function formatBullishPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "No data";
  }

  return `${Math.round(value)}%`;
}

export function formatCurrency(
  value: number | null | undefined,
  currency = "USD",
  compact = true,
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "No data";
  }

  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    notation: compact && Math.abs(value) >= 1000 ? "compact" : "standard",
    maximumFractionDigits: compact ? 1 : 2,
  }).format(value);
}

export function getCoverageLabel(coverage: number, totalPlatforms: number): string {
  if (coverage === 0) {
    return "No platform data";
  }

  return `${coverage}/${totalPlatforms} platforms`;
}

export function formatTrendLabel(value: AdanosTrend | null | undefined): string {
  if (!value) {
    return "No data";
  }

  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

/**
 * Most mentions are neutral, so the bullish share is weighed against the bearish share, never
 * against 50%. Up to 2 points apart counts as mixed, as in the rankings on adanos.com.
 */
export function getSentimentSide(
  bullishPct: number | null | undefined,
  bearishPct: number | null | undefined,
): SentimentSide | null {
  if (typeof bullishPct !== "number" || typeof bearishPct !== "number") {
    return null;
  }

  const lead = Math.round(bullishPct) - Math.round(bearishPct);
  if (lead > 2) {
    return "bullish";
  }

  return lead < -2 ? "bearish" : "mixed";
}

export function formatSentimentSide(side: SentimentSide | null | undefined): string {
  return side ? `${side.charAt(0).toUpperCase()}${side.slice(1)}` : "No signal";
}

export function getSideValueClass(side: SentimentSide | null | undefined): string {
  switch (side) {
    case "bullish":
      return "text-success";
    case "bearish":
      return "text-destructive";
    case "mixed":
      return "text-warning";
    default:
      return "";
  }
}

export function getTrendValueClass(value: AdanosTrend | null | undefined): string {
  switch (value) {
    case "rising":
      return "text-success";
    case "falling":
      return "text-destructive";
    case "stable":
      return "text-warning";
    default:
      return "";
  }
}

export function buildCompositeSignal(platforms: PlatformSnapshot[]): CompositeSignal | null {
  const rated = platforms.filter(
    (platform) => getSentimentSide(platform.bullishPct, platform.bearishPct) !== null,
  );
  const bullishAverage = averageFinite(rated.map((platform) => platform.bullishPct));
  const bearishAverage = averageFinite(rated.map((platform) => platform.bearishPct));
  const side = getSentimentSide(bullishAverage, bearishAverage);

  if (rated.length === 0 || side === null) {
    return null;
  }

  return {
    side,
    bullishAverage,
    bearishAverage,
    sourceAlignment: getSourceAlignment(
      rated.map((platform) => getSentimentSide(platform.bullishPct, platform.bearishPct)),
    ),
  };
}

export function getAlignmentValueClass(value: CompositeAlignment | null | undefined): string {
  switch (value?.className) {
    case "aligned":
      return "text-success";
    case "mixed":
      return "text-warning";
    case "divergent":
      return "text-destructive";
    default:
      return "";
  }
}

export function getSideBadgeClasses(side: SentimentSide | null | undefined): string {
  switch (side) {
    case "bullish":
      return "border border-success/20 bg-success/10 text-success";
    case "bearish":
      return "border border-destructive/20 bg-destructive/10 text-destructive";
    case "mixed":
      return "border border-warning/20 bg-warning/10 text-warning";
    default:
      return "border border-border/70 bg-background text-muted-foreground";
  }
}

function averageFinite(values: Array<number | null>): number {
  const clean = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (clean.length === 0) {
    return 0;
  }

  return clean.reduce((total, value) => total + value, 0) / clean.length;
}

function getSourceAlignment(sides: Array<SentimentSide | null>): CompositeAlignment {
  if (sides.length === 1) {
    return { label: "Single source", className: "mixed" };
  }

  if (sides.includes("bullish") && sides.includes("bearish")) {
    return { label: "Wide divergence", className: "divergent" };
  }

  return new Set(sides).size === 1
    ? { label: "High agreement", className: "aligned" }
    : { label: "Mixed", className: "mixed" };
}

export function formatLookbackLabel(lookbackDays: 1 | 7 | 14 | 30): string {
  return lookbackDays === 1 ? "Today (UTC)" : `Last ${lookbackDays} UTC days`;
}

export function formatFetchedAtLabel(value: string | null | undefined): string {
  if (!value) {
    return "Not refreshed yet";
  }

  return `Updated ${new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value))}`;
}

export function formatDashboardRequestEstimate(enabledPlatformCount: number): string {
  const requests = Math.max(0, enabledPlatformCount);
  return `A dashboard refresh uses ${requests} API ${requests === 1 ? "request" : "requests"}, one per enabled source. A holding that Adanos lists under another symbol, such as GOOG, adds one per source.`;
}

export function formatAccountTypeLabel(value: string): string {
  switch (value) {
    case "free":
      return "Free";
    case "plus":
      return "Plus";
    case "hobby":
      return "Hobby";
    case "professional":
      return "Professional";
    case "premium":
      return "Premium";
    default:
      return value;
  }
}

export function isMonthlyLimitExceededMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("monthly api limit exceeded")
    || normalized.includes("requests per month")
  );
}

function isTickerCandidate(symbol: string): boolean {
  if (FIAT_SYMBOLS.has(symbol)) {
    return false;
  }

  if (symbol.includes("/") || symbol.includes(":") || symbol.includes("_")) {
    return false;
  }

  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol);
}
