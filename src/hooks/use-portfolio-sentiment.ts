import { apiKeyId } from "../lib/api-key-id";
import { useQuery } from "@tanstack/react-query";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import React from "react";
import { fetchPortfolioSentiment } from "../lib/daily-sentiment";
import { saveStoredAccountStatus } from "../lib/account-status-storage";
import { buildTrackedHoldings } from "../lib/utils";
import type { AdanosPreferences, PortfolioSentimentResult } from "../types";

interface UsePortfolioSentimentArgs {
  ctx: AddonContext;
  apiKey: string | null;
  preferences: AdanosPreferences;
}

export function usePortfolioSentiment({ ctx, apiKey, preferences }: UsePortfolioSentimentArgs) {
  const query = useQuery<PortfolioSentimentResult>({
    queryKey: [
      "adanos-portfolio-sentiment",
      apiKey ? apiKeyId(apiKey) : "missing",
      preferences.lookbackDays,
      preferences.enabledPlatforms.join(","),
    ],
    queryFn: async () => {
      const holdings = await ctx.api.portfolio.getHoldings("TOTAL");
      const trackedHoldings = buildTrackedHoldings(holdings);

      if (!apiKey) {
        throw new Error("Adanos API key is not configured.");
      }

      return fetchPortfolioSentiment({
        storage: ctx.api.storage,
        network: ctx.api.network,
        apiKey,
        holdings: trackedHoldings,
        lookbackDays: preferences.lookbackDays,
        enabledPlatforms: preferences.enabledPlatforms,
      });
    },
    enabled: Boolean(apiKey),
    staleTime: 60 * 1000,
    refetchInterval: query => {
      if (query.state.status === "error") return 5 * 60 * 1000;
      const next = query.state.data?.nextRefreshAt;
      // Browser timers accept at most a signed 32-bit delay.
      return next ? Math.max(1, Math.min(next - Date.now(), 2_147_483_647)) : false;
    },
    gcTime: 5 * 60 * 1000,
  });

  React.useEffect(() => {
    if (apiKey && query.data?.quota) {
      void saveStoredAccountStatus(ctx.api.storage, apiKey, query.data.quota).catch((error) => {
        ctx.api.logger.warn(
          "Failed to cache Adanos account status: " + (error as Error).message,
        );
      });
    }
  }, [apiKey, ctx.api.logger, ctx.api.storage, query.data?.quota]);

  return query;
}
