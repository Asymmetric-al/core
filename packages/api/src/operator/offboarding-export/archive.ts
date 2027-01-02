import { createHash } from "node:crypto";

import { TENANT_EXPORT_BUCKET } from "../../storage/tenant-export-key";
import type { TenantExportStorage } from "../../storage/tenant-export-store";

import type {
  ArchiveMember,
  ArchivePlan,
  ArchiveProgress,
  OffboardingEntry,
  OffboardingManifest,
} from "./contract";
import { ResumableSha256 } from "./resumable-sha256";
import type { Sha256State } from "./resumable-sha256";

const BLOCK = 512;
const NAME_BYTES = 100;
const PREFIX_BYTES = 155;
const PLAIN_SEGMENT = /^(?!\.{1,2}$)[\w .@+=-]+$/;

type PlannedMember =
  | Omit<Extract<ArchiveMember, { content: string }>, "offset">
  | Omit<Extract<ArchiveMember, { key: string }>, "offset">;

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

const recordSize = (byteSize: number) =>
  BLOCK + Math.ceil(byteSize / BLOCK) * BLOCK;

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function planArchive(
  manifest: OffboardingManifest,
  entries: readonly OffboardingEntry[],
  partBytes: number,
): ArchivePlan {
  const members = new Map<string, PlannedMember>();
  const rows: object[] = [];
  const files: object[] = [];
  const refusedFiles: object[] = [];

  for (const entry of entries) {
    if (entry.kind === "rows") {
      const { source, page, sha256, byteSize } = entry;
      const path = `rows/${source}/${String(page).padStart(6, "0")}.ndjson`;
      rows.push({ path, table: source, rows: entry.rows, sha256, byteSize });
      members.set(path, {
        path,
        byteSize,
        sha256,
        bucket: TENANT_EXPORT_BUCKET,
        key: entry.storageKey,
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
      members.set(path, { path, byteSize, sha256, bucket, key });
    }
  }

  const content = `${JSON.stringify({ ...manifest, rows, files, refusedFiles }, null, 2)}\n`;
  const contentBytes = Buffer.from(content);
  let offset = 0;

  const placed = [
    {
      path: "manifest.json",
      byteSize: contentBytes.byteLength,
      sha256: sha256Of(contentBytes),
      content,
    },
    ...members.values(),
  ].map((member) => {
    const at = offset;
    offset += recordSize(member.byteSize);

    return { ...member, offset: at };
  });

  return {
    partBytes,
    writtenAt: Math.floor(Date.parse(manifest.startedAt) / 1000),
    byteSize: offset + BLOCK * 2,
    members: placed,
  };
}

export const beginArchive = (): ArchiveProgress => ({
  completedParts: [],
  nextEntryIndex: 0,
  nextEntryOffset: 0,
  nextPartIndex: 1,
  totalBytesWritten: 0,
  sha256State: new ResumableSha256().state(),
  entrySha256State: null,
});

interface Slice {
  from: number;
  to: number;
  into: Uint8Array;
}

async function copySource(
  storage: TenantExportStorage,
  tenantId: string,
  member: Extract<ArchiveMember, { key: string }>,
  { from, to, into }: Slice,
  saved: Sha256State | null,
): Promise<Sha256State> {
  const last = to === member.byteSize;

  const body = await storage.read(
    member.bucket,
    member.key,
    tenantId,
    from === 0 && last ? undefined : { from, to: last ? to + 1 : to },
  );

  if (!body) {
    throw new ArchiveSourceChangedError(`${member.path} is no longer stored`);
  }

  const hash = new ResumableSha256(saved ?? undefined);
  let received = 0;

  for await (const chunk of body) {
    const room = into.subarray(received);
    received += chunk.byteLength;

    if (chunk.byteLength > room.byteLength) {
      break;
    }

    room.set(chunk);
    hash.update(chunk);
  }

  if (received > to - from && !last) {
    throw new Error("Storage sent more than the bytes that were asked for.");
  }

  if (received !== to - from || (last && hash.digestHex() !== member.sha256)) {
    throw new ArchiveSourceChangedError(
      `${member.path} changed after it was read`,
    );
  }

  return hash.state();
}

async function copyRecord(
  storage: TenantExportStorage,
  tenantId: string,
  plan: ArchivePlan,
  member: ArchiveMember,
  { from, to, into }: Slice,
  saved: Sha256State | null,
): Promise<Sha256State | null> {
  if (from < BLOCK) {
    into.set(
      tarHeader(member.path, member.byteSize, plan.writtenAt).subarray(
        from,
        to,
      ),
    );
  }

  const dataEnd = BLOCK + member.byteSize;
  const start = Math.max(from, BLOCK);
  const end = Math.min(to, dataEnd);
  const reachesEnd = from < dataEnd && to >= dataEnd;

  if (end <= start && !reachesEnd) {
    return null;
  }

  const data = {
    from: start - BLOCK,
    to: end - BLOCK,
    into: into.subarray(start - from, end - from),
  };

  if ("content" in member) {
    data.into.set(Buffer.from(member.content).subarray(data.from, data.to));

    return null;
  }

  const state = await copySource(storage, tenantId, member, data, saved);

  return reachesEnd ? null : state;
}

export async function buildNextPart(
  storage: TenantExportStorage,
  tenantId: string,
  plan: ArchivePlan,
  progress: ArchiveProgress,
): Promise<{
  bytes: Uint8Array;
  next: Omit<ArchiveProgress, "completedParts" | "nextPartIndex">;
}> {
  const begin = progress.totalBytesWritten;
  const end = Math.min(begin + plan.partBytes, plan.byteSize);
  const bytes = new Uint8Array(end - begin);

  let {
    nextEntryIndex: index,
    nextEntryOffset: from,
    entrySha256State: saved,
  } = progress;

  let member = plan.members[index];

  if (member && member.offset + from !== begin) {
    throw new Error("The saved position does not fit the archive's plan.");
  }

  while (member && member.offset + from < end) {
    const length = recordSize(member.byteSize);
    const to = Math.min(length, end - member.offset);

    saved = await copyRecord(
      storage,
      tenantId,
      plan,
      member,
      {
        from,
        to,
        into: bytes.subarray(
          member.offset + from - begin,
          member.offset + to - begin,
        ),
      },
      saved,
    );

    if (to < length) {
      from = to;
      break;
    }

    from = 0;
    index += 1;
    member = plan.members[index];
  }

  return {
    bytes,
    next: {
      nextEntryIndex: index,
      nextEntryOffset: from,
      totalBytesWritten: end,
      sha256State: new ResumableSha256(progress.sha256State)
        .update(bytes)
        .state(),
      entrySha256State: saved,
    },
  };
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
