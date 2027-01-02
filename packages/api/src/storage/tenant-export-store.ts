import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import { openBytes } from "./private-file-store";
import { isAlreadyStored } from "./receipt-file-store";

export const TENANT_EXPORT_BUCKET = "tenant-exports";

const READABLE_BUCKETS = new Set([
  TENANT_EXPORT_BUCKET,
  "cms-media",
  "gift-files",
  "private-files",
  "email-assets",
  "profiles",
  "document-uploads",
]);

const EXPORT_KEY =
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/(?:archive\.tar|parts\/[\w.]+\/\d{6}-[\da-f]{64}\.ndjson)$/;

export interface TenantExportStorage {
  read: (
    bucket: string,
    key: string,
  ) => Promise<ReadableStream<Uint8Array> | null>;
  write: (
    key: string,
    body: Uint8Array | ReadableStream<Uint8Array>,
    contentType: string,
  ) => Promise<"stored" | "exists">;
}

export function createTenantExportStorage(
  admin: AdminSupabaseClient,
): TenantExportStorage {
  return {
    async read(bucket, key) {
      if (!READABLE_BUCKETS.has(bucket)) {
        throw new Error("An export reads no such bucket.");
      }

      return await openBytes(admin, { bucket, object_key: key });
    },
    async write(key, body, contentType) {
      if (!EXPORT_KEY.test(key)) {
        throw new Error("An export writes only under its own folder.");
      }

      const { error } = await admin.storage
        .from(TENANT_EXPORT_BUCKET)
        .upload(key, body, { contentType, upsert: false, duplex: "half" });

      if (!error) {
        return "stored";
      }

      if (isAlreadyStored(error)) {
        return "exists";
      }

      throw new Error("Storing part of an export failed.");
    },
  };
}
