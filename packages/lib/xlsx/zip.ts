import { promisify } from "node:util";
import { constants, crc32, deflateRaw } from "node:zlib";

import { WorkbookWriteError } from "./types";

export interface ZipEntry {
  readonly path: string;
  readonly chunks: AsyncIterable<string> | Iterable<string>;
}

const LARGEST_SIZE = 0xff_ff_ff_fe;
const MOST_ENTRIES = 0xff_fe;
const VERSION = 20;
const SIZES_FOLLOW = 0x00_08;
const DEFLATED = 8;
const FIRST_OF_JANUARY_1980 = 0x00_21;
const LAST_BLOCK = Buffer.from([0x03, 0x00]);

const deflate = promisify(deflateRaw);

function record(...fields: readonly (readonly [2 | 4, number])[]) {
  const bytes = Buffer.alloc(fields.reduce((sum, [size]) => sum + size, 0));
  let at = 0;

  for (const [size, value] of fields) {
    at = bytes.writeUIntLE(value, at, size);
  }

  return bytes;
}

const commonHeader = (sizes: Buffer, path: Buffer) =>
  Buffer.concat([
    record(
      [2, VERSION],
      [2, SIZES_FOLLOW],
      [2, DEFLATED],
      [2, 0],
      [2, FIRST_OF_JANUARY_1980],
    ),
    sizes,
    record([2, path.length], [2, 0]),
  ]);

export async function* zipArchive(
  entries: readonly ZipEntry[],
  largestSize = LARGEST_SIZE,
): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
  const directory: Buffer[] = [];
  let sent = 0;

  if (entries.length > MOST_ENTRIES) {
    throw new WorkbookWriteError("workbook_too_large");
  }

  const refuseAbove = (size: number) => {
    if (size > largestSize) {
      throw new WorkbookWriteError("workbook_too_large");
    }
  };

  const send = (...parts: readonly Buffer[]) => {
    const bytes = Buffer.concat(parts);

    sent += bytes.length;
    refuseAbove(sent);

    return bytes;
  };

  for (const entry of entries) {
    const path = Buffer.from(entry.path);
    const start = sent;
    let checksum = 0;
    let size = 0;

    yield send(
      record([4, 0x04_03_4b_50]),
      commonHeader(Buffer.alloc(12), path),
      path,
    );

    const contentStart = sent;

    for await (const chunk of entry.chunks) {
      const content = Buffer.from(chunk);

      size += content.length;
      refuseAbove(size);
      checksum = crc32(content, checksum);

      yield send(
        await deflate(content, { finishFlush: constants.Z_SYNC_FLUSH }),
      );
    }

    const sizes = record(
      [4, checksum],
      [4, sent - contentStart + LAST_BLOCK.length],
      [4, size],
    );

    yield send(LAST_BLOCK, record([4, 0x08_07_4b_50]), sizes);

    directory.push(
      record([4, 0x02_01_4b_50], [2, VERSION]),
      commonHeader(sizes, path),
      record([2, 0], [2, 0], [2, 0], [4, 0], [4, start]),
      path,
    );
  }

  const directoryStart = sent;
  const directoryBytes = Buffer.concat(directory);

  yield send(
    directoryBytes,
    record(
      [4, 0x06_05_4b_50],
      [2, 0],
      [2, 0],
      [2, entries.length],
      [2, entries.length],
      [4, directoryBytes.length],
      [4, directoryStart],
      [2, 0],
    ),
  );
}
