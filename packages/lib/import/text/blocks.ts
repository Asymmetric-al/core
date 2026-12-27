export interface TextBlock {
  readonly bytes: Uint8Array;
  readonly last: boolean;
}

const BLOCK_BYTES = 65_536;

export function firstBlock(bytes: Uint8Array): TextBlock {
  return {
    bytes: bytes.subarray(0, BLOCK_BYTES),
    last: bytes.length <= BLOCK_BYTES,
  };
}

export function* blocksOf(bytes: Uint8Array): Generator<TextBlock, void> {
  let rest = bytes;
  let block = firstBlock(rest);

  while (!block.last) {
    yield block;

    rest = rest.subarray(BLOCK_BYTES);
    block = firstBlock(rest);
  }

  yield block;
}

export async function* blocksInParts(
  parts: AsyncIterable<Uint8Array>,
): AsyncGenerator<TextBlock, void> {
  const bytes = new Uint8Array(BLOCK_BYTES);
  let filled = 0;

  for await (const part of parts) {
    let taken = 0;

    while (taken < part.length) {
      if (filled === BLOCK_BYTES) {
        yield { bytes, last: false };

        filled = 0;
      }

      const piece = part.subarray(taken, taken + BLOCK_BYTES - filled);

      bytes.set(piece, filled);
      filled += piece.length;
      taken += piece.length;
    }
  }

  yield { bytes: bytes.subarray(0, filled), last: true };
}
