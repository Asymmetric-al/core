import { crc32, deflateRawSync } from "node:zlib";

export interface Member {
  readonly path: string | Buffer;
  readonly content: string | Uint8Array;
  readonly stored?: boolean;
  readonly descriptor?: "signed" | "plain";
  readonly localExtra?: Buffer;
}

type Field = readonly [offset: number, size: 2 | 4, value: number];

export interface Lies {
  readonly local?: readonly Field[];
  readonly directory?: readonly Field[];
  readonly end?: readonly Field[];
  readonly descriptor?: readonly Field[];
  readonly localExtra?: Buffer;
  readonly directoryExtra?: Buffer;
  readonly packedTail?: Buffer;
  readonly gap?: Buffer;
}

function patched(bytes: Buffer, fields: readonly Field[] = []): Buffer {
  for (const [offset, size, value] of fields) {
    bytes.writeUIntLE(value, offset, size);
  }

  return bytes;
}

export function zip(
  members: readonly Member[],
  lies: Lies = {},
  lyingMember = 0,
): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;

  for (const [index, member] of members.entries()) {
    const lie: Lies = index === lyingMember ? lies : {};
    const path = Buffer.from(member.path);
    const content = Buffer.from(member.content);
    const data = member.stored === true ? content : deflateRawSync(content);
    const packed = Buffer.concat([data, lie.packedTail ?? Buffer.alloc(0)]);
    const localExtra = lie.localExtra ?? member.localExtra ?? Buffer.alloc(0);
    const directoryExtra = lie.directoryExtra ?? Buffer.alloc(0);
    const follows = member.descriptor !== undefined;

    const sizes = patched(Buffer.alloc(12), [
      [0, 4, crc32(content)],
      [4, 4, packed.length],
      [8, 4, content.length],
    ]);

    const common = patched(Buffer.alloc(10), [
      [0, 2, 20],
      [2, 2, follows ? 8 : 0],
      [4, 2, member.stored === true ? 0 : 8],
      [8, 2, 33],
    ]);

    const local = patched(
      Buffer.concat([
        patched(Buffer.alloc(4), [[0, 4, 0x04_03_4b_50]]),
        common,
        follows ? Buffer.alloc(12) : sizes,
        patched(Buffer.alloc(4), [
          [0, 2, path.length],
          [2, 2, localExtra.length],
        ]),
      ]),
      lie.local,
    );

    const descriptor = follows
      ? patched(
          Buffer.concat([
            member.descriptor === "signed"
              ? patched(Buffer.alloc(4), [[0, 4, 0x08_07_4b_50]])
              : Buffer.alloc(0),
            sizes,
          ]),
          lie.descriptor,
        )
      : Buffer.alloc(0);

    directory.push(
      patched(
        Buffer.concat([
          patched(Buffer.alloc(6), [
            [0, 4, 0x02_01_4b_50],
            [4, 2, 20],
          ]),
          common,
          sizes,
          patched(Buffer.alloc(18), [
            [0, 2, path.length],
            [2, 2, directoryExtra.length],
            [14, 4, at],
          ]),
        ]),
        lie.directory,
      ),
      path,
      directoryExtra,
    );

    const written = Buffer.concat([
      local,
      path,
      localExtra,
      packed,
      descriptor,
      lie.gap ?? Buffer.alloc(0),
    ]);

    parts.push(written);
    at += written.length;
  }

  const listed = Buffer.concat(directory);

  return Buffer.concat([
    ...parts,
    listed,
    patched(Buffer.alloc(22), [
      [0, 4, 0x06_05_4b_50],
      [8, 2, members.length],
      [10, 2, members.length],
      [12, 4, listed.length],
      [16, 4, at],
      ...(lies.end ?? []),
    ]),
  ]);
}
