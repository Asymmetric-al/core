import { createHash, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  ResumableSha256,
  sha256StateSchema,
} from "../../../../packages/api/src/operator/offboarding-export/resumable-sha256";

const expected = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function overTheWire(hash: ResumableSha256) {
  const sent = JSON.stringify(hash.state());

  return new ResumableSha256(sha256StateSchema.parse(JSON.parse(sent)));
}

describe("AL-2683: a SHA-256 that carries on in a later request", () => {
  it.each([
    0, 1, 55, 56, 57, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 1000, 4096,
    100_003,
  ])("gives node:crypto's digest of %i bytes", (size) => {
    const bytes = randomBytes(size);

    expect(new ResumableSha256().update(bytes).digestHex()).toBe(
      expected(bytes),
    );
  });

  it("gives the published digest of an empty text and of abc", () => {
    expect(new ResumableSha256().digestHex()).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(new ResumableSha256().update(Buffer.from("abc")).digestHex()).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("gives the same digest wherever two requests split the bytes", () => {
    const bytes = randomBytes(200);

    for (let cut = 0; cut <= bytes.byteLength; cut += 1) {
      const first = new ResumableSha256().update(bytes.subarray(0, cut));

      expect(
        overTheWire(first).update(bytes.subarray(cut)).digestHex(),
        `cut at ${cut}`,
      ).toBe(expected(bytes));
    }
  });

  it("gives the same digest through many requests of uneven sizes", () => {
    const bytes = randomBytes(300_000);

    for (const sizes of [
      [1, 63, 64, 65],
      [55, 56, 57, 4096],
      [7, 128, 30_001],
    ]) {
      let hash = new ResumableSha256();
      let from = 0;

      for (let n = 0; from < bytes.byteLength; n += 1) {
        const size = sizes[n % sizes.length] ?? 1;
        hash = overTheWire(hash.update(bytes.subarray(from, from + size)));
        from += size;
      }

      expect(hash.digestHex()).toBe(expected(bytes));
    }
  });

  it("reads a view that starts inside a larger buffer", () => {
    const buffer = randomBytes(300);

    expect(
      new ResumableSha256().update(buffer.subarray(13, 210)).digestHex(),
    ).toBe(expected(buffer.subarray(13, 210)));
  });

  it("can give a digest and then take more bytes", () => {
    const hash = new ResumableSha256().update(Buffer.from("first"));
    hash.digestHex();

    expect(hash.update(Buffer.from("second")).digestHex()).toBe(
      expected(Buffer.from("firstsecond")),
    );
  });

  it("counts the length of an input above 512 MiB in both words", () => {
    const { h } = new ResumableSha256().state();
    const totalBytes = 2 ** 29;

    const digests = [0, totalBytes, totalBytes * 2].map((size) =>
      new ResumableSha256({ h, totalBytes: size, tailHex: "" }).digestHex(),
    );

    expect(new Set(digests).size).toBe(3);
  });

  it.each([
    ["seven words", { h: [1, 2, 3, 4, 5, 6, 7], totalBytes: 0, tailHex: "" }],
    [
      "a word above 32 bits",
      { h: [2 ** 32, 2, 3, 4, 5, 6, 7, 8], totalBytes: 0, tailHex: "" },
    ],
    [
      "a tail that does not fit the length",
      { h: [1, 2, 3, 4, 5, 6, 7, 8], totalBytes: 65, tailHex: "" },
    ],
    [
      "a tail that is not hexadecimal",
      { h: [1, 2, 3, 4, 5, 6, 7, 8], totalBytes: 1, tailHex: "zz" },
    ],
  ])("refuses a saved state with %s", (_case, state) => {
    expect(sha256StateSchema.safeParse(state).success).toBe(false);
  });
});
