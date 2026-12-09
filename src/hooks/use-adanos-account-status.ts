import { apiKeyId } from "../lib/api-key-id";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import {
  clearStoredAccountStatus,
  loadStoredAccountStatus,
} from "../lib/account-status-storage";

export function getAccountStatusQueryKey(apiKey: string | null) {
  return ["adanos-account-status", apiKey ? apiKeyId(apiKey) : "missing"] as const;
}

export function useAdanosAccountStatus(ctx: AddonContext, apiKey: string | null) {
  const queryClient = useQueryClient();
  const queryKey = getAccountStatusQueryKey(apiKey);

  const query = useQuery({
    queryKey,
    queryFn: async () => loadStoredAccountStatus(ctx.api.storage, apiKey),
    staleTime: 0,
  });

  const mutation = useMutation({
    mutationFn: async (nextApiKey?: string | null) => {
      const effectiveApiKey = nextApiKey?.trim() || apiKey;

      if (!effectiveApiKey) {
        return null;
      }

      return loadStoredAccountStatus(ctx.api.storage, effectiveApiKey);
    },
  });

  const clearStatus = async () => {
    await clearStoredAccountStatus(ctx.api.storage);
    queryClient.removeQueries({ queryKey: ["adanos-account-status"] });
  };

  const refreshStatus = async (nextApiKey?: string | null) => {
    const effectiveApiKey = nextApiKey?.trim() || apiKey;
    const status = await mutation.mutateAsync(nextApiKey);
    queryClient.setQueryData(getAccountStatusQueryKey(effectiveApiKey ?? null), status);
    return status;
  };

  return {
    accountStatus: query.data ?? null,
    isLoading: query.isLoading,
    isRefreshing: mutation.isPending,
    error: mutation.error as Error | null,
    refreshAccountStatus: refreshStatus,
    clearAccountStatus: clearStatus,
  };
}
