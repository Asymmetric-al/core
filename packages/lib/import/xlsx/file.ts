import { WorkbookStopError } from "./stop";
import type { ImportWorkbookBytes } from "./types";

const FIRST_SIZE = 65_536;

async function collect(
  {
    parts,
    checkpoint,
  }: Extract<ImportWorkbookBytes, { parts: AsyncIterable<Uint8Array> }>,
  maxFileBytes: number,
): Promise<Buffer> {
  let held = Buffer.alloc(Math.min(FIRST_SIZE, maxFileBytes));
  let length = 0;

  for await (const part of parts) {
    await checkpoint?.();
    const needed = length + part.length;

    if (needed > maxFileBytes) {
      throw new WorkbookStopError("file_too_large");
    }

    if (needed > held.length) {
      const larger = Buffer.alloc(
        Math.min(maxFileBytes, Math.max(needed, held.length * 2)),
      );

      held.copy(larger, 0, 0, length);
      held = larger;
    }

    held.set(part, length);
    length = needed;
  }

  return held.subarray(0, length);
}

export async function holdFile(
  source: ImportWorkbookBytes,
  maxFileBytes: number,
): Promise<Buffer> {
  await source.checkpoint?.();

  if ("parts" in source) {
    return await collect(source, maxFileBytes);
  }

  const { buffer, byteOffset, byteLength } = source.bytes;

  if (byteLength > maxFileBytes) {
    throw new WorkbookStopError("file_too_large");
  }

  return Buffer.from(buffer, byteOffset, byteLength);
}
