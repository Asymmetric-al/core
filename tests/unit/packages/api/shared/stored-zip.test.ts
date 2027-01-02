import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { storedZip } from "../../../../../packages/api/src/shared/stored-zip";
import type { StoredPart } from "../../../../../packages/api/src/shared/stored-zip";

const partOf = (name: string, ...chunks: string[]): StoredPart => {
  const whole = Buffer.from(chunks.join(""));

  return {
    name,
    size: whole.length,
    crc: crc32(whole),
    bytes: async function* bytes() {
      yield* chunks.map((chunk) => Buffer.from(chunk));
    },
  };
};

const PARTS = [
  partOf("manifest.json", '{"format": "one"}\n'),
  partOf("lines.csv", "a,b\r\n", '"=1","é"\r\n'),
  partOf("nothing.csv"),
];

async function written(parts: readonly StoredPart[]) {
  const chunks: Uint8Array[] = [];

  for await (const chunk of storedZip(parts)) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

const READ = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    print(json.dumps([[i.filename, z.read(i).decode("utf-8"), list(i.date_time), i.compress_type,
                       i.external_attr, i.flag_bits] for i in z.infolist()]))
`;

const readSchema = z.array(
  z.tuple([
    z.string(),
    z.string(),
    z.array(z.number()),
    z.number(),
    z.number(),
    z.number(),
  ]),
);

describe("a ZIP of stored files", () => {
  let folder: string;
  let file: string;

  beforeAll(async () => {
    folder = mkdtempSync(path.join(tmpdir(), "stored-zip-"));
    file = path.join(folder, "one.zip");
    writeFileSync(file, await written(PARTS));
  });

  afterAll(() => {
    rmSync(folder, { recursive: true });
  });

  it("passes the test of unzip", () => {
    expect(execFileSync("unzip", ["-t", file], { encoding: "utf-8" })).toMatch(
      /No errors detected in compressed data/u,
    );
  });

  it("gives Python every file as it was, with one fixed time and no attributes", () => {
    const seen = readSchema.parse(
      JSON.parse(
        execFileSync("python3", ["-I", "-c", READ, file], {
          encoding: "utf-8",
        }),
      ),
    );

    const fixed = [[1980, 1, 1, 0, 0, 0], 0, 0, 0];

    expect(seen).toStrictEqual([
      ["manifest.json", '{"format": "one"}\n', ...fixed],
      ["lines.csv", 'a,b\r\n"=1","é"\r\n', ...fixed],
      ["nothing.csv", "", ...fixed],
    ]);
  });

  it("has the same bytes on every run, however the content is cut", async () => {
    const other = await written([
      PARTS[0] ?? partOf("missing"),
      partOf("lines.csv", "a,", 'b\r\n"=', '1","é"\r\n'),
      partOf("nothing.csv"),
    ]);

    expect(createHash("sha256").update(other).digest("hex")).toBe(
      createHash("sha256")
        .update(await written(PARTS))
        .digest("hex"),
    );
    expect(createHash("sha256").update(other).digest("hex")).toBe(
      "dd1ef796d5c98a48772cc009d11c1005d0b0b932cc18ecd1ce2d0ef1b3c31d8d",
    );
  });

  it("asks before its last chunk, without which it is no archive", async () => {
    const chunks: Uint8Array[] = [];
    const seen: Uint8Array[] = [];

    const ends = async (end: Uint8Array) => {
      seen.push(...chunks, end);
      await Promise.reject(new Error("Not any more"));
    };

    await expect(
      (async () => {
        for await (const chunk of storedZip(PARTS, ends)) {
          chunks.push(chunk);
        }
      })(),
    ).rejects.toThrow("Not any more");
    expect(Buffer.concat(seen)).toStrictEqual(await written(PARTS));

    const cut = path.join(folder, "cut.zip");
    writeFileSync(cut, Buffer.concat(chunks));

    expect(() =>
      execFileSync("python3", ["-I", "-c", READ, cut], { stdio: "pipe" }),
    ).toThrow("BadZipFile");
  });

  it.each([
    ["other bytes", { ...partOf("a.csv", "12"), crc: crc32("13") }],
    ["more bytes", { ...partOf("a.csv", "12"), size: 1 }],
    ["fewer bytes", { ...partOf("a.csv", "12"), size: 3 }],
  ])("stops when a file gives %s than it said", async (_, part) => {
    await expect(written([part])).rejects.toThrow(
      "a.csv changed while it was written",
    );
  });

  it("refuses what the plain format can't hold", async () => {
    await expect(
      written([{ ...partOf("a.csv"), size: 2 ** 32 }]),
    ).rejects.toThrow("a.csv is too large for this format");
    await expect(
      written(
        Array.from({ length: 65_536 }, (_, index) => partOf(String(index))),
      ),
    ).rejects.toThrow("Too many files for this format");
  });
});
