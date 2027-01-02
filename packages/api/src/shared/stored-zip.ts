import { crc32 } from "node:zlib";

export interface StoredPart {
  readonly name: string;
  readonly size: number;
  readonly crc: number;
  readonly bytes: () => AsyncIterable<Uint8Array>;
}

const LOCAL_FILE = 0x04_03_4b_50;

const DIRECTORY_FILE = 0x02_01_4b_50;

const DIRECTORY_END = 0x06_05_4b_50;

const VERSION = 10;

const FIRST_DAY_OF_1980 = 0x00_21;

const SIZE_LIMIT = 0xff_ff_ff_ff;

const FILE_LIMIT = 0xff_ff;

const two = (value: number) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);

  return bytes;
};

const four = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);

  return bytes;
};

const factsOf = ({ name, size, crc }: StoredPart) => {
  const flags = two(0);
  const method = two(0);
  const time = two(0);
  const extraLength = two(0);

  return Buffer.concat([
    two(VERSION),
    flags,
    method,
    time,
    two(FIRST_DAY_OF_1980),
    four(crc),
    four(size),
    four(size),
    two(Buffer.byteLength(name)),
    extraLength,
  ]);
};

const localHeader = (part: StoredPart) =>
  Buffer.concat([four(LOCAL_FILE), factsOf(part), Buffer.from(part.name)]);

const directoryHeader = (part: StoredPart, offset: number) => {
  const commentLength = two(0);
  const disk = two(0);
  const innerAttributes = two(0);
  const outerAttributes = four(0);

  return Buffer.concat([
    four(DIRECTORY_FILE),
    two(VERSION),
    factsOf(part),
    commentLength,
    disk,
    innerAttributes,
    outerAttributes,
    four(offset),
    Buffer.from(part.name),
  ]);
};

const directoryEnd = (files: number, size: number, offset: number) => {
  const disk = two(0);
  const commentLength = two(0);

  return Buffer.concat([
    four(DIRECTORY_END),
    disk,
    disk,
    two(files),
    two(files),
    four(size),
    four(offset),
    commentLength,
  ]);
};

export const checksumOf = (bytes: Uint8Array, before = 0) =>
  crc32(bytes, before);

async function* sameAsSaid({ name, size, crc, bytes }: StoredPart) {
  let sum = 0;
  let length = 0;

  for await (const chunk of bytes()) {
    sum = checksumOf(chunk, sum);
    length += chunk.length;
    yield chunk;
  }

  if (sum !== crc || length !== size) {
    throw new Error(`${name} changed while it was written`);
  }
}

export async function* storedZip(
  parts: readonly StoredPart[],
  beforeEnd?: (end: Uint8Array) => Promise<void>,
): AsyncGenerator<Uint8Array> {
  if (parts.length > FILE_LIMIT) {
    throw new Error("Too many files for this format");
  }

  const directory: Buffer[] = [];
  let offset = 0;

  for (const part of parts) {
    if (offset + part.size > SIZE_LIMIT) {
      throw new Error(`${part.name} is too large for this format`);
    }

    const header = localHeader(part);
    directory.push(directoryHeader(part, offset));
    offset += header.length + part.size;

    yield header;
    yield* sameAsSaid(part);
  }

  const files = Buffer.concat(directory);

  if (offset > SIZE_LIMIT) {
    throw new Error("Too large for this format");
  }

  const end = Buffer.concat([
    files,
    directoryEnd(parts.length, files.length, offset),
  ]);

  await beforeEnd?.(end);

  yield end;
}
