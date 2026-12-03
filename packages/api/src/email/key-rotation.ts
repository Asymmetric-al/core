import {
  decryptResendApiKey,
  encryptResendApiKey,
  isUnderCurrentResendKey,
} from "./crypto";

export interface StoredTenantEmailKey {
  tenantId: string;
  encryptedApiKey: string;
}

export interface StoredTenantEmailKeys {
  list(
    afterTenantId: string | null,
    limit: number,
  ): Promise<StoredTenantEmailKey[]>;
  replace(tenantId: string, expected: string, next: string): Promise<boolean>;
}

export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
}

export async function reencryptStoredTenantEmailKeys(
  store: StoredTenantEmailKeys,
  options: { write: boolean; pageSize?: number },
): Promise<ReencryptionReport> {
  const pageSize = options.pageSize ?? 100;
  const report: ReencryptionReport = {
    changed: 0,
    skipped: 0,
    conflicted: 0,
    unreadable: 0,
  };
  let after: string | null = null;
  for (;;) {
    const page = await store.list(after, pageSize);
    for (const row of page) {
      let plain: string;
      try {
        plain = decryptResendApiKey(row.encryptedApiKey);
      } catch {
        report.unreadable += 1;
        continue;
      }
      if (isUnderCurrentResendKey(row.encryptedApiKey)) {
        report.skipped += 1;
        continue;
      }
      if (!options.write) {
        report.changed += 1;
        continue;
      }
      const replaced = await store.replace(
        row.tenantId,
        row.encryptedApiKey,
        encryptResendApiKey(plain),
      );
      if (replaced) report.changed += 1;
      else report.conflicted += 1;
    }
    if (page.length < pageSize) return report;
    after = page.at(-1)!.tenantId;
  }
}
