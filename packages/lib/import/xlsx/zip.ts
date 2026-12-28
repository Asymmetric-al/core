import { setImmediate as nextTurn } from "node:timers/promises";
import { crc32, createInflateRaw } from "node:zlib";

import type { ImportWorkbookBounds } from "../text";
import { WorkbookStopError } from "./stop";
import type { WorkbookControl } from "./types";

const LOCAL_HEADER = 0x04_03_4b_50;
const DIRECTORY_HEADER = 0x02_01_4b_50;
const DIRECTORY_END = 0x06_05_4b_50;
const LARGE_FILE_LOCATOR = 0x07_06_4b_50;
const DESCRIPTOR = 0x08_07_4b_50;

const LOCAL_SIZE = 30;
const DIRECTORY_SIZE = 46;
const END_SIZE = 22;
const LOCATOR_SIZE = 20;
const SHORT_DESCRIPTOR = 12;
const LONG_DESCRIPTOR = 16;

const LARGE_16 = 0xff_ff;
const LARGE_32 = 0xff_ff_ff_ff;
const LARGE_FILE_FIELD = 0x00_01;
const SECOND_NAME_FIELD = 0x70_75;
const SECOND_NAME_START = 9;

const ENCRYPTED_OR_PATCHED = 0x20_61;
const SIZES_FOLLOW = 0x00_08;
const COMPARED_FLAGS = 0x08_08;

const STORED = 0;
const DEFLATED = 8;

const UNIX = 3;
const UNIX_KIND = 0o17;
const PLAIN_KINDS = new Set([0, 0o4, 0o10]);

const CHUNK = 524_288;

const DRIVE = /^[a-z]:/iu;
const CONTROL = /\p{Cc}/u;

export interface ZipMember extends WorkbookControl {
  readonly path: string;
  readonly deflated: boolean;
  readonly checksum: number;
  readonly packed: Buffer;
  readonly size: number;
}

export interface ZipArchive {
  readonly members: readonly ZipMember[];
  readonly find: (path: string) => ZipMember | undefined;
}

interface LocatedMember extends ZipMember {
  readonly start: number;
  readonly end: number;
  readonly sizes: Buffer;
  readonly sizesFollow: boolean;
  readonly name: Buffer;
  readonly localExtra: Buffer;
}

export const foldPath = (path: string) => path.normalize("NFC").toLowerCase();

function safePath(name: Buffer, maxNameLength: number): string {
  let path: string;

  try {
    path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      name,
    );
  } catch {
    throw new WorkbookStopError("archive_unsafe");
  }

  const segments = path.replace(/\/$/u, "").split("/");

  if (
    path.length > maxNameLength ||
    path.includes("\\") ||
    DRIVE.test(path) ||
    CONTROL.test(path) ||
    segments.some((segment) => ["", ".", ".."].includes(segment))
  ) {
    throw new WorkbookStopError("archive_unsafe");
  }

  return path;
}

function checkExtraFields(extra: Buffer, name: Buffer): void {
  let at = 0;

  while (at < extra.length) {
    if (at + 4 > extra.length) {
      throw new WorkbookStopError("archive_damaged");
    }

    const kind = extra.readUInt16LE(at);
    const next = at + 4 + extra.readUInt16LE(at + 2);

    if (next > extra.length) {
      throw new WorkbookStopError("archive_damaged");
    }

    if (
      kind === LARGE_FILE_FIELD &&
      extra.subarray(at + 4, next).some((byte) => byte !== 0)
    ) {
      throw new WorkbookStopError("archive_unsupported");
    }

    if (
      kind === SECOND_NAME_FIELD &&
      !extra.subarray(at + SECOND_NAME_START, next).equals(name)
    ) {
      throw new WorkbookStopError("archive_unsafe");
    }

    at = next;
  }
}

function refuseSpecialFile(madeBy: number, attributes: number): void {
  const kind = Math.floor(attributes / 2 ** 28);

  if (
    Math.floor(madeBy / 256) === UNIX &&
    !PLAIN_KINDS.has(kind % (UNIX_KIND + 1))
  ) {
    throw new WorkbookStopError("archive_unsafe");
  }
}

function sizesAgree(local: Buffer, known: Buffer, sizesFollow: boolean) {
  return (
    local.equals(known) || (sizesFollow && local.every((byte) => byte === 0))
  );
}

function locate(
  bytes: Buffer,
  entry: Buffer,
  name: Buffer,
  directoryStart: number,
  maxNameLength: number,
): LocatedMember {
  const flags = entry.readUInt16LE(8);
  const method = entry.readUInt16LE(10);
  const sizes = entry.subarray(16, 28);
  const packedSize = entry.readUInt32LE(20);
  const size = entry.readUInt32LE(24);
  const start = entry.readUInt32LE(42);

  if (
    [packedSize, size, start].includes(LARGE_32) ||
    entry.readUInt16LE(34) !== 0 ||
    (flags & ENCRYPTED_OR_PATCHED) !== 0 ||
    (method !== STORED && method !== DEFLATED)
  ) {
    throw new WorkbookStopError("archive_unsupported");
  }

  refuseSpecialFile(entry.readUInt16LE(4), entry.readUInt32LE(38));

  const path = safePath(name, maxNameLength);

  if (
    start + LOCAL_SIZE > directoryStart ||
    bytes.readUInt32LE(start) !== LOCAL_HEADER
  ) {
    throw new WorkbookStopError("archive_damaged");
  }

  const nameStart = start + LOCAL_SIZE;
  const nameEnd = nameStart + bytes.readUInt16LE(start + 26);
  const dataStart = nameEnd + bytes.readUInt16LE(start + 28);
  const end = dataStart + packedSize;
  const localFlags = bytes.readUInt16LE(start + 6);
  const sizesFollow = (flags & SIZES_FOLLOW) !== 0;

  if (
    end > directoryStart ||
    ((localFlags ^ flags) & COMPARED_FLAGS) !== 0 ||
    bytes.readUInt16LE(start + 8) !== method ||
    !bytes.subarray(nameStart, nameEnd).equals(name) ||
    !sizesAgree(bytes.subarray(start + 14, start + 26), sizes, sizesFollow) ||
    (method === STORED && size !== packedSize) ||
    (path.endsWith("/") && size !== 0)
  ) {
    throw new WorkbookStopError("archive_damaged");
  }

  if ((localFlags & ENCRYPTED_OR_PATCHED) !== 0) {
    throw new WorkbookStopError("archive_unsupported");
  }

  return {
    path,
    deflated: method === DEFLATED,
    checksum: entry.readUInt32LE(16),
    packed: bytes.subarray(dataStart, end),
    size,
    start,
    end,
    sizes,
    sizesFollow,
    name,
    localExtra: bytes.subarray(nameEnd, dataStart),
  };
}

function directoryRange(bytes: Buffer): readonly [number, number, number] {
  const end = bytes.length - END_SIZE;

  if (end < 0 || bytes.readUInt32LE(end) !== DIRECTORY_END) {
    throw new WorkbookStopError("archive_damaged");
  }

  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  const start = bytes.readUInt32LE(end + 16);

  if (
    (end >= LOCATOR_SIZE &&
      bytes.readUInt32LE(end - LOCATOR_SIZE) === LARGE_FILE_LOCATOR) ||
    count === LARGE_16 ||
    size === LARGE_32 ||
    start === LARGE_32 ||
    bytes.readUInt32LE(end + 4) !== 0 ||
    bytes.readUInt16LE(end + 8) !== count
  ) {
    throw new WorkbookStopError("archive_unsupported");
  }

  if (start + size !== end || bytes.readUInt16LE(end + 20) !== 0) {
    throw new WorkbookStopError("archive_damaged");
  }

  return [start, end, count];
}

function descriptorFits(gap: Buffer, { sizes }: LocatedMember): boolean {
  return (
    (gap.length === SHORT_DESCRIPTOR && gap.equals(sizes)) ||
    (gap.length === LONG_DESCRIPTOR &&
      gap.readUInt32LE(0) === DESCRIPTOR &&
      gap.subarray(4).equals(sizes))
  );
}

function checkLayout(
  bytes: Buffer,
  members: readonly LocatedMember[],
  directoryStart: number,
): void {
  const inOrder = [...members].sort((left, right) => left.start - right.start);

  if ((inOrder[0]?.start ?? directoryStart) !== 0) {
    throw new WorkbookStopError("archive_damaged");
  }

  for (const [index, member] of inOrder.entries()) {
    const next = inOrder[index + 1]?.start ?? directoryStart;

    if (next < member.end) {
      throw new WorkbookStopError("archive_unsafe");
    }

    checkExtraFields(member.localExtra, member.name);

    const gap = bytes.subarray(member.end, next);

    if (member.sizesFollow ? !descriptorFits(gap, member) : gap.length > 0) {
      throw new WorkbookStopError("archive_damaged");
    }
  }
}

function readDirectory(
  bytes: Buffer,
  { maxMembers, maxNameLength }: ImportWorkbookBounds,
): LocatedMember[] {
  const [start, end, declared] = directoryRange(bytes);
  const members: LocatedMember[] = [];
  let at = start;

  while (at < end) {
    if (
      at + DIRECTORY_SIZE > end ||
      bytes.readUInt32LE(at) !== DIRECTORY_HEADER
    ) {
      throw new WorkbookStopError("archive_damaged");
    }

    if (members.length === maxMembers) {
      throw new WorkbookStopError("members_exceeded");
    }

    const nameStart = at + DIRECTORY_SIZE;
    const extraStart = nameStart + bytes.readUInt16LE(at + 28);
    const commentStart = extraStart + bytes.readUInt16LE(at + 30);
    const next = commentStart + bytes.readUInt16LE(at + 32);

    if (next > end) {
      throw new WorkbookStopError("archive_damaged");
    }

    const name = bytes.subarray(nameStart, extraStart);

    checkExtraFields(bytes.subarray(extraStart, commentStart), name);

    members.push(
      locate(bytes, bytes.subarray(at, nameStart), name, start, maxNameLength),
    );

    at = next;
  }

  if (members.length !== declared) {
    throw new WorkbookStopError("archive_damaged");
  }

  checkLayout(bytes, members, start);

  return members;
}

export async function* contentOf({
  checkpoint,
  deflated,
  packed,
}: ZipMember): AsyncGenerator<Buffer, void> {
  await checkpoint?.();

  if (!deflated) {
    for (let at = 0; at < packed.length; at += CHUNK) {
      await checkpoint?.();

      yield packed.subarray(at, at + CHUNK);

      await nextTurn();
    }

    return;
  }

  const inflater = createInflateRaw({ chunkSize: CHUNK });

  inflater.end(packed);

  try {
    for await (const chunk of inflater) {
      await checkpoint?.();

      if (Buffer.isBuffer(chunk)) {
        yield chunk;
      }
    }
  } catch (error) {
    const damaged =
      error instanceof Error &&
      "code" in error &&
      (error.code === "Z_DATA_ERROR" || error.code === "Z_BUF_ERROR");

    throw damaged ? new WorkbookStopError("archive_damaged") : error;
  }

  if (inflater.bytesWritten !== packed.length) {
    throw new WorkbookStopError("archive_damaged");
  }
}

async function checkContents(
  members: readonly ZipMember[],
  fileSize: number,
  { maxExpandedBytes, maxExpansionRatio }: ImportWorkbookBounds,
): Promise<void> {
  let expanded = 0;

  for (const member of members) {
    let size = 0;
    let checksum = 0;

    for await (const chunk of contentOf(member)) {
      size += chunk.length;
      expanded += chunk.length;
      checksum = crc32(chunk, checksum);

      if (expanded > maxExpandedBytes) {
        throw new WorkbookStopError("expansion_exceeded");
      }

      if (expanded > maxExpansionRatio * fileSize) {
        throw new WorkbookStopError("ratio_exceeded");
      }
    }

    if (size !== member.size || checksum !== member.checksum) {
      throw new WorkbookStopError("archive_damaged");
    }
  }
}

export async function openArchive(
  bytes: Buffer,
  bounds: ImportWorkbookBounds,
  checkpoint?: WorkbookControl["checkpoint"],
): Promise<ZipArchive> {
  const members = readDirectory(bytes, bounds).map((member) => ({
    ...member,
    checkpoint,
  }));

  const byPath = new Map<string, ZipMember>();

  for (const member of members) {
    const folded = foldPath(member.path);

    if (byPath.has(folded)) {
      throw new WorkbookStopError("archive_unsafe");
    }

    byPath.set(folded, member);
  }

  await checkContents(members, bytes.length, bounds);

  return { members, find: (path) => byPath.get(foldPath(path)) };
}
