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

export interface ExportOwner {
  tenantId: string;
  exportId: string;
}

const EXPORT_FOLDER = /^(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/){2}$/;
const ARCHIVE_PART = /^archive\.part-(?!0{5})\d{5}\.bin$/;
const ROWS_PAGE = /^parts\/[\w.]+\/\d{6}-[\da-f]{64}\.ndjson$/;

const exportFolder = ({ tenantId, exportId }: ExportOwner) =>
  `${tenantId}/${exportId}/`.toLowerCase();

function nameInExport(owner: ExportOwner, key: string): string | null {
  const folder = exportFolder(owner);

  return EXPORT_FOLDER.test(folder) && key.startsWith(folder)
    ? key.slice(folder.length)
    : null;
}

export const archivePartKey = (owner: ExportOwner, index: number) =>
  `${exportFolder(owner)}archive.part-${String(index).padStart(5, "0")}.bin`;

export const isArchivePartKey = (owner: ExportOwner, key: string) =>
  ARCHIVE_PART.test(nameInExport(owner, key) ?? "");

export const isExportKey = (owner: ExportOwner, key: string) =>
  isArchivePartKey(owner, key) ||
  ROWS_PAGE.test(nameInExport(owner, key) ?? "");

export const encodedExportKey = (key: string) =>
  key.split("/").map(encodeURIComponent).join("/");
