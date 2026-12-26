export interface StoredFile {
  readonly tenantId: string;
  readonly fileId: string;
}

export interface RetentionStorage {
  readonly delete: (file: StoredFile) => Promise<void>;
  readonly isGone: (file: StoredFile) => Promise<boolean>;
}

export interface HostingRecord {
  readonly region: (tenantId: string) => Promise<string | undefined>;
  readonly backupWindowDays: () => Promise<number | undefined>;
}

export interface RetentionPorts {
  readonly storage: RetentionStorage | undefined;
  readonly hosting: HostingRecord | undefined;
}

export const LIVE_RETENTION_PORTS: RetentionPorts = {
  storage: undefined,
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
