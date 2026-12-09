import { apiKeyId } from "./api-key-id";
import type { StorageAPI } from "@wealthfolio/addon-sdk";
import type { AdanosAccountStatus } from "../types";

const STORAGE_KEY = "adanos_account_status";

interface StoredAccountStatus {
  keyId: string;
  status: AdanosAccountStatus;
}

export async function loadStoredAccountStatus(
  storage: StorageAPI,
  apiKey: string | null,
): Promise<AdanosAccountStatus | null> {
  if (!apiKey) {
    return null;
  }

  try {
    const raw = await storage.get(STORAGE_KEY);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as StoredAccountStatus;
    if (!parsed?.status || parsed.keyId !== apiKeyId(apiKey)) {
      return null;
    }

    return parsed.status;
  } catch {
    return null;
  }
}

export async function saveStoredAccountStatus(
  storage: StorageAPI,
  apiKey: string,
  status: AdanosAccountStatus,
): Promise<void> {
  const payload: StoredAccountStatus = {
    keyId: apiKeyId(apiKey),
    status,
  };

  await storage.set(STORAGE_KEY, JSON.stringify(payload));
}

export async function clearStoredAccountStatus(storage: StorageAPI): Promise<void> {
  await storage.delete(STORAGE_KEY);
}
