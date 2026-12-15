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
  list: (
    afterTenantId: string | null,
    limit: number,
  ) => Promise<StoredTenantEmailKey[]>;
  replace: (
    tenantId: string,
    expected: string,
    next: string,
  ) => Promise<boolean>;
}

export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
}

export async function reencryptStoredTenantEmailKeys(
  source: StoredTenantEmailKeys | (() => Promise<StoredTenantEmailKeys>),
  options: { write: boolean; pageSize?: number },
): Promise<ReencryptionReport> {
  if (!process.env.RESEND_ENCRYPTION_KEY) {
    throw Object.assign(new Error("RESEND_ENCRYPTION_KEY is missing."), {
      code: "MISSING_ROTATION_KEY",
    });
  }

  const store = "list" in source ? source : await source();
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

      if (replaced) {
        report.changed += 1;
      } else {
        report.conflicted += 1;
      }
    }

    if (page.length < pageSize) {
      return report;
    }

    const last = page.at(-1);

    if (!last) {
      return report;
    }

    after = last.tenantId;
  }
}
