export interface StoredFile {
  readonly tenantId: string;
  readonly fileId: string;
}

export interface RetentionStorage {
  readonly delete: (file: StoredFile) => Promise<void>;
  readonly isGone: (file: StoredFile) => Promise<boolean>;
  readonly applyHold: (file: StoredFile, holdId: string) => Promise<void>;
  readonly removeHold: (file: StoredFile, holdId: string) => Promise<void>;
  readonly isHeld: (file: StoredFile, holdId: string) => Promise<boolean>;
}

export interface HostingRecord {
  readonly region: (tenantId: string) => Promise<string | undefined>;
  readonly backupWindowDays: () => Promise<number | undefined>;
}

export interface RetentionPorts {
  readonly storedFiles: RetentionStorage | undefined;
  readonly hosting: HostingRecord | undefined;
}

export const LIVE_RETENTION_PORTS: RetentionPorts = {
  storedFiles: undefined,
  hosting: undefined,
};

export async function deleteStoredFile(
  storage: RetentionStorage | undefined,
  file: StoredFile,
): Promise<"gone" | "not_confirmed"> {
  if (storage === undefined) {
    return "not_confirmed";
  }

  try {
    await storage.delete(file);

    return (await storage.isGone(file)) ? "gone" : "not_confirmed";
  } catch {
    return "not_confirmed";
  }
}

export async function settleStoredHold(
  storage: RetentionStorage,
  file: StoredFile,
  { holdId, wanted }: { readonly holdId: string; readonly wanted: boolean },
): Promise<"confirmed" | "not_confirmed"> {
  try {
    await (wanted
      ? storage.applyHold(file, holdId)
      : storage.removeHold(file, holdId));

    return (await storage.isHeld(file, holdId)) === wanted
      ? "confirmed"
      : "not_confirmed";
  } catch {
    return "not_confirmed";
  }
}
