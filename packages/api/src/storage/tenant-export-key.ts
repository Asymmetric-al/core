import { z } from "zod";

export const TENANT_EXPORT_BUCKET = "tenant-exports";

export const exportKeyRefusals = [
  "unsafe_key",
  "outside_organization",
] as const;

export type ExportKeyRefusal = (typeof exportKeyRefusals)[number];

const FOLDERS = new Map<string, (tenantId: string) => string[]>([
  [TENANT_EXPORT_BUCKET, (tenantId) => [`${tenantId}/`]],
  ["cms-media", (tenantId) => [`${tenantId}/`]],
  ["gift-files", (tenantId) => [`${tenantId}/`]],
  ["private-files", (tenantId) => [`${tenantId}/`]],
  ["email-assets", (tenantId) => [`email-assets/${tenantId}/`]],
  ["profiles", (tenantId) => [`avatars/${tenantId}/`, `covers/${tenantId}/`]],
]);

const UNSAFE_CHARACTER = /[\p{Control}\p{Surrogate}\\?#]/u;
const ENCODED_SEPARATOR = /%(?:25)*(?:2f|5c)/i;
const UNSAFE_SEGMENT = /(?:^|\/)\.{0,2}(?:\/|$)/;

export function exportKeyRefusal(
  tenantId: string,
  bucket: string,
  key: string,
): ExportKeyRefusal | null {
  const decoded = key.replaceAll(/%(?:25)*2e/gi, ".");

  if (
    UNSAFE_CHARACTER.test(key) ||
    ENCODED_SEPARATOR.test(key) ||
    UNSAFE_SEGMENT.test(decoded)
  ) {
    return "unsafe_key";
  }

  const folders = z.guid().safeParse(tenantId).success
    ? (FOLDERS.get(bucket)?.(tenantId) ?? [])
    : [];

  return folders.some((folder) => key.startsWith(folder))
    ? null
    : "outside_organization";
}

export const encodedExportKey = (key: string) =>
  key.split("/").map(encodeURIComponent).join("/");
