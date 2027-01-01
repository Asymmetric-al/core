import {
  decryptResendApiKey,
  encryptResendApiKey,
  isUnderCurrentResendKey,
} from "./crypto";
import type { SealedMail } from "./crypto";
import { openReceivingSecret, sealReceivingSecret } from "./receiving/sealing";
import type { ReceivingSecretPlace } from "./receiving/sealing";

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

export type StoredReceivingSecret = ReceivingSecretPlace & SealedMail;

export interface StoredReceivingSecrets {
  list: (
    afterId: string | null,
    limit: number,
  ) => Promise<StoredReceivingSecret[]>;
  replace: (
    expected: StoredReceivingSecret,
    next: SealedMail,
  ) => Promise<boolean>;
}

export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
}

interface HeldRows<Row extends object> {
  list: (after: string | null, limit: number) => Promise<Row[]>;
  idOf: (row: Row) => string;
  storedOf: (row: Row) => string;
  open: (row: Row) => string | null;
  rewrite: (row: Row, plain: string) => Promise<boolean>;
}

function requireCurrentKey(): void {
  if (!process.env.RESEND_ENCRYPTION_KEY) {
    throw Object.assign(new Error("RESEND_ENCRYPTION_KEY is missing."), {
      code: "MISSING_ROTATION_KEY",
    });
  }
}

function plainOf<Row extends object>(
  held: HeldRows<Row>,
  row: Row,
): string | null {
  try {
    return held.open(row);
  } catch {
    return null;
  }
}

async function reencryptRow<Row extends object>(
  held: HeldRows<Row>,
  row: Row,
  write: boolean,
): Promise<keyof ReencryptionReport> {
  const plain = plainOf(held, row);

  if (plain === null) {
    return "unreadable";
  }

  if (isUnderCurrentResendKey(held.storedOf(row))) {
    return "skipped";
  }

  return !write || (await held.rewrite(row, plain)) ? "changed" : "conflicted";
}

async function reencryptAll<Row extends object>(
  held: HeldRows<Row>,
  { write, pageSize = 100 }: { write: boolean; pageSize?: number },
): Promise<ReencryptionReport> {
  const report: ReencryptionReport = {
    changed: 0,
    skipped: 0,
    conflicted: 0,
    unreadable: 0,
  };

  let after: string | null = null;

  for (;;) {
    const page = await held.list(after, pageSize);

    for (const row of page) {
      report[await reencryptRow(held, row, write)] += 1;
    }

    const last = page.at(-1);

    if (!last || page.length < pageSize) {
      return report;
    }

    after = held.idOf(last);
  }
}

export async function reencryptStoredTenantEmailKeys(
  source: StoredTenantEmailKeys | (() => Promise<StoredTenantEmailKeys>),
  options: { write: boolean; pageSize?: number },
): Promise<ReencryptionReport> {
  requireCurrentKey();
  const store = "list" in source ? source : await source();

  return await reencryptAll<StoredTenantEmailKey>(
    {
      list: async (after, limit) => await store.list(after, limit),
      idOf: ({ tenantId }) => tenantId,
      storedOf: ({ encryptedApiKey }) => encryptedApiKey,
      open: ({ encryptedApiKey }) => decryptResendApiKey(encryptedApiKey),
      rewrite: async ({ tenantId, encryptedApiKey }, plain) =>
        await store.replace(
          tenantId,
          encryptedApiKey,
          encryptResendApiKey(plain),
        ),
    },
    options,
  );
}

export async function reencryptStoredReceivingSecrets(
  source: StoredReceivingSecrets | (() => Promise<StoredReceivingSecrets>),
  { write }: { write: boolean },
): Promise<ReencryptionReport> {
  requireCurrentKey();
  const store = "list" in source ? source : await source();

  return await reencryptAll<StoredReceivingSecret>(
    {
      list: async (after, limit) => await store.list(after, limit),
      idOf: ({ id }) => id,
      storedOf: ({ sealed }) => sealed,
      open: (secret) => openReceivingSecret(secret, secret),
      rewrite: async (secret, plain) =>
        await store.replace(secret, sealReceivingSecret(plain, secret)),
    },
    { write },
  );
}

export async function reencryptStoredSecrets(
  load: () => Promise<{
    storedTenantEmailKeys: StoredTenantEmailKeys;
    storedReceivingSecrets: StoredReceivingSecrets;
  }>,
  options: { write: boolean },
): Promise<ReencryptionReport> {
  const sending = await reencryptStoredTenantEmailKeys(
    async () => (await load()).storedTenantEmailKeys,
    options,
  );

  const receiving = await reencryptStoredReceivingSecrets(
    async () => (await load()).storedReceivingSecrets,
    options,
  );

  return {
    changed: sending.changed + receiving.changed,
    skipped: sending.skipped + receiving.skipped,
    conflicted: sending.conflicted + receiving.conflicted,
    unreadable: sending.unreadable + receiving.unreadable,
  };
}
