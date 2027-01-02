import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import { openBytes } from "./private-file-store";
import type { ByteRange } from "./private-file-store";
import { isAlreadyStored } from "./receipt-file-store";
import {
  encodedExportKey,
  exportKeyRefusal,
  isArchivePartKey,
  isExportKey,
  TENANT_EXPORT_BUCKET,
} from "./tenant-export-key";
import type { ExportOwner } from "./tenant-export-key";

export interface TenantExportStorage {
  read: (
    bucket: string,
    key: string,
    tenantId: string,
    range?: ByteRange,
  ) => Promise<ReadableStream<Uint8Array> | null>;
  readArchivePart: (
    key: string,
    owner: ExportOwner,
  ) => Promise<ReadableStream<Uint8Array> | null>;
  write: (
    key: string,
    bytes: Uint8Array,
    contentType: string,
    owner: ExportOwner,
  ) => Promise<"stored" | "exists">;
}

export function createTenantExportStorage(
  admin: AdminSupabaseClient,
): TenantExportStorage {
  const read: TenantExportStorage["read"] = async (
    bucket,
    key,
    tenantId,
    range,
  ) => {
    if (exportKeyRefusal(tenantId, bucket, key)) {
      throw new Error("An export reads only its organization's own files.");
    }

    return await openBytes(
      admin,
      { bucket, object_key: encodedExportKey(key) },
      range,
    );
  };

  return {
    read,
    async readArchivePart(key, owner) {
      if (!isArchivePartKey(owner, key)) {
        throw new Error("An archive is read only from its export's folder.");
      }

      return await read(TENANT_EXPORT_BUCKET, key, owner.tenantId);
    },
    async write(key, bytes, contentType, owner) {
      if (!isExportKey(owner, key)) {
        throw new Error("An export writes only under its own folder.");
      }

      const { error } = await admin.storage
        .from(TENANT_EXPORT_BUCKET)
        .upload(key, bytes, { contentType, upsert: false });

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
