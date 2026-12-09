// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdanosAccountStatus } from "../types";
import { useAdanosAccountStatus } from "./use-adanos-account-status";

const mocks = vi.hoisted(() => ({
  clearStoredAccountStatus: vi.fn(),
  loadStoredAccountStatus: vi.fn(),
}));

vi.mock("../lib/account-status-storage", () => ({
  clearStoredAccountStatus: mocks.clearStoredAccountStatus,
  loadStoredAccountStatus: mocks.loadStoredAccountStatus,
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

const ctx = {
  api: {
    network: { request: vi.fn() },
    storage: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
  },
} as unknown as AddonContext;

describe("useAdanosAccountStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("updates the visible status when the API key changes and a refresh uses the new key", async () => {
    const oldKey = "test-old-professional-key";
    const newKey = "test-new-free-key";

    const professionalStatus: AdanosAccountStatus = {
      status: "active",
      accountType: "professional",
      monthlyLimit: null,
      monthlyUsed: 39875,
      monthlyRemaining: null,
      hasUnlimitedRequests: true,
      pricingUrl: "https://adanos.org/pricing",
      apiKeyPersistsAfterUpgrade: true,
      checkedAt: "2026-03-16T21:00:00.000Z",
    };

    const freeStatus: AdanosAccountStatus = {
      status: "active",
      accountType: "free",
      monthlyLimit: 250,
      monthlyUsed: 5,
      monthlyRemaining: 245,
      hasUnlimitedRequests: false,
      pricingUrl: "https://adanos.org/pricing",
      apiKeyPersistsAfterUpgrade: true,
      checkedAt: "2026-03-16T21:01:00.000Z",
    };

    mocks.loadStoredAccountStatus.mockImplementation((_storage: unknown, apiKey: string | null) => {
      if (apiKey === oldKey) {
        return professionalStatus;
      }

      return apiKey === newKey ? freeStatus : null;
    });

    const { result, rerender } = renderHook(
      ({ apiKey }: { apiKey: string | null }) => useAdanosAccountStatus(ctx, apiKey),
      {
        initialProps: { apiKey: oldKey },
        wrapper: createWrapper(),
      },
    );

    await waitFor(() => {
      expect(result.current.accountStatus).toEqual(professionalStatus);
    });

    await act(async () => {
      const refreshPromise = result.current.refreshAccountStatus(newKey);
      rerender({ apiKey: newKey });
      await refreshPromise;
    });

    await waitFor(() => {
      expect(result.current.accountStatus).toEqual(freeStatus);
    });

    expect(mocks.loadStoredAccountStatus).toHaveBeenCalledWith(ctx.api.storage, newKey);
    expect(ctx.api.network.request).not.toHaveBeenCalled();
  });
});
