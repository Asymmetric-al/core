import { createHash } from "node:crypto";

import { TENANT_EXPORT_BUCKET } from "../../storage/tenant-export-key";
import type { TenantExportStorage } from "../../storage/tenant-export-store";

import type { OffboardingEntry, OffboardingManifest } from "./contract";

const BLOCK = 512;
const NAME_BYTES = 100;
const PREFIX_BYTES = 155;
const PLAIN_SEGMENT = /^(?!\.{1,2}$)[\w .@+=-]+$/;

interface ArchiveMember {
  path: string;
  byteSize: number;
  sha256: string;
  source: Uint8Array | { bucket: string; key: string; tenantId: string };
}

export class ArchiveSourceChangedError extends Error {
  override name = "ArchiveSourceChangedError";
}

function splitPath(path: string): { name: string; prefix: string } | null {
  if (path.length <= NAME_BYTES) {
    return { name: path, prefix: "" };
  }

  const cut = path.indexOf("/", path.length - NAME_BYTES - 1);

  return cut > 0 && cut <= PREFIX_BYTES
    ? { name: path.slice(cut + 1), prefix: path.slice(0, cut) }
    : null;
}

function memberPath(bucket: string, key: string, sha256: string): string {
  const path = `files/${bucket}/${key}`;

  return path.split("/").every((segment) => PLAIN_SEGMENT.test(segment)) &&
    splitPath(path)
    ? path
    : `files/by-digest/${sha256}`;
}

function tarHeader(path: string, byteSize: number, writtenAt: number) {
  const parts = splitPath(path);

  if (!parts) {
    throw new Error("An archive path is too long.");
  }

  const header = Buffer.alloc(BLOCK);

  const octal = (value: number, offset: number, width: number) => {
    header.write(
      `${value.toString(8).padStart(width - 1, "0")}\0`,
      offset,
      "latin1",
    );
  };

  header.write(parts.name, 0, "latin1");
  octal(0o600, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(byteSize, 124, 12);
  octal(writtenAt, 136, 12);
  header.write("        ", 148, "latin1");
  header.write("0", 156, "latin1");
  header.write("ustar\u{0}00", 257, "latin1");
  header.write(parts.prefix, 345, "latin1");

  let sum = 0;

  for (const byte of header) {
    sum += byte;
  }

  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");

  return header;
}

const padding = (byteSize: number) => (BLOCK - (byteSize % BLOCK)) % BLOCK;

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function planArchive(
  manifest: OffboardingManifest,
  entries: readonly OffboardingEntry[],
): ArchiveMember[] {
  const members = new Map<string, ArchiveMember>();
  const rows: object[] = [];
  const files: object[] = [];
  const refusedFiles: object[] = [];
  const { tenantId } = manifest;

  for (const entry of entries) {
    if (entry.kind === "rows") {
      const { source, page, sha256, byteSize } = entry;
      const path = `rows/${source}/${String(page).padStart(6, "0")}.ndjson`;
      rows.push({ path, table: source, rows: entry.rows, sha256, byteSize });
      members.set(path, {
        path,
        byteSize,
        sha256,
        source: {
          bucket: TENANT_EXPORT_BUCKET,
          key: entry.storageKey,
          tenantId,
        },
      });
      continue;
    }

    for (const file of entry.files) {
      if ("refused" in file) {
        refusedFiles.push(file);
        continue;
      }

      if (file.missing) {
        files.push(file);
        continue;
      }

      const { bucket, key, sha256, byteSize } = file;
      const path = memberPath(bucket, key, sha256);
      files.push({ path, ...file });
      members.set(path, {
        path,
        byteSize,
        sha256,
        source: { bucket, key, tenantId },
      });
    }
  }

  const contents = Buffer.from(
    `${JSON.stringify({ ...manifest, rows, files, refusedFiles }, null, 2)}\n`,
  );

  return [
    {
      path: "manifest.json",
      byteSize: contents.byteLength,
      sha256: sha256Of(contents),
      source: contents,
    },
    ...members.values(),
  ];
}

async function* memberBytes(
  storage: TenantExportStorage,
  member: ArchiveMember,
): AsyncGenerator<Uint8Array> {
  if (member.source instanceof Uint8Array) {
    yield member.source;

    return;
  }

  const { bucket, key, tenantId } = member.source;
  const body = await storage.read(bucket, key, tenantId);

  if (!body) {
    throw new ArchiveSourceChangedError(`${member.path} is no longer stored`);
  }

  const hash = createHash("sha256");
  let received = 0;

  for await (const chunk of body) {
    received += chunk.byteLength;

    if (received > member.byteSize) {
      break;
    }

    hash.update(chunk);
    yield chunk;
  }

  if (received !== member.byteSize || hash.digest("hex") !== member.sha256) {
    throw new ArchiveSourceChangedError(
      `${member.path} changed after it was read`,
    );
  }
}

export async function* archiveBytes(
  storage: TenantExportStorage,
  members: readonly ArchiveMember[],
  writtenAt: number,
): AsyncGenerator<Uint8Array> {
  for (const member of members) {
    yield tarHeader(member.path, member.byteSize, writtenAt);
    yield* memberBytes(storage, member);

    if (padding(member.byteSize) > 0) {
      yield new Uint8Array(padding(member.byteSize));
    }
  }

  yield new Uint8Array(BLOCK * 2);
}

export function archiveByteSize(members: readonly ArchiveMember[]): number {
  return members.reduce(
    (total, { byteSize }) => total + BLOCK + byteSize + padding(byteSize),
    BLOCK * 2,
  );
}

export async function* partsOf(
  source: AsyncIterable<Uint8Array>,
  byteSize: number,
  maxPartBytes: number,
): AsyncGenerator<Uint8Array> {
  let unplanned = byteSize;
  let part = new Uint8Array(0);
  let filled = 0;

  for await (const chunk of source) {
    let rest = chunk;

    while (rest.byteLength > 0) {
      if (filled === part.byteLength) {
        part = new Uint8Array(Math.min(maxPartBytes, unplanned));
        unplanned -= part.byteLength;
        filled = 0;
      }

      if (part.byteLength === 0) {
        throw new Error("An archive is longer than its plan.");
      }

      const taken = rest.subarray(0, part.byteLength - filled);
      part.set(taken, filled);
      filled += taken.byteLength;
      rest = rest.subarray(taken.byteLength);

      if (filled === part.byteLength) {
        yield part;
      }
    }
  }

  if (unplanned > 0 || filled < part.byteLength) {
    throw new Error("An archive is shorter than its plan.");
  }
}

export async function measureBytes(
  body: AsyncIterable<Uint8Array>,
): Promise<{ sha256: string; byteSize: number }> {
  const hash = createHash("sha256");
  let byteSize = 0;

  for await (const chunk of body) {
    hash.update(chunk);
    byteSize += chunk.byteLength;
  }

  return { sha256: hash.digest("hex"), byteSize };
}
