import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  ArchiveImpossibleError,
  beginArchive,
  buildNextPart,
  planArchive,
} from "../../../../packages/api/src/operator/offboarding-export/archive";
import type { OffboardingEntry } from "../../../../packages/api/src/operator/offboarding-export/contract";
import { MemoryExportStorage } from "../../acceptance/issue-2683/memory-export-storage";

const MANIFEST = {
  exportId: "00000000-0000-4000-8000-0000000000e1",
  tenantId: "00000000-0000-4000-8000-0000000000a1",
  startedAt: "2027-01-02T03:04:05+00:00",
};

const PART_BYTES = 1024 * 1024;

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function fileEntry(storage: MemoryExportStorage, keys: string[]) {
  return {
    kind: "files",
    files: keys.map((key) => {
      const bytes = Buffer.from(`bytes of ${key}`);
      storage.put({ bucket: "cms-media", key, bytes });

      return {
        bucket: "cms-media",
        key,
        recordedSha256: null,
        missing: false,
        sha256: sha256(bytes),
        byteSize: bytes.byteLength,
      };
    }),
  } satisfies OffboardingEntry;
}

async function build(
  storage: MemoryExportStorage,
  entries: OffboardingEntry[],
) {
  const { bytes } = await buildNextPart(
    storage,
    MANIFEST.tenantId,
    planArchive(MANIFEST, entries, PART_BYTES),
    beginArchive(),
  );

  return Buffer.from(bytes);
}

describe("AL-2683: the archive of an organization export", () => {
  it("gives the same bytes for the same parts", async () => {
    const storage = new MemoryExportStorage();
    const entries = [fileEntry(storage, ["a/one.png", "a/two.png"])];
    const first = await build(storage, entries);

    expect(first.equals(await build(storage, entries))).toBe(true);
    expect(first.byteLength % 512).toBe(0);
  });

  it.each([
    "../../etc/passwd",
    "a/./b.png",
    "a//b.png",
    "a/\u202Egnp.exe",
    "a/new\nline.png",
    "x".repeat(300),
  ])(
    "stores %j under its digest, so unpacking writes inside the folder",
    (key) => {
      const storage = new MemoryExportStorage();

      const { members } = planArchive(
        MANIFEST,
        [fileEntry(storage, [key])],
        PART_BYTES,
      );

      expect(members.map(({ path }) => path)).toEqual([
        "manifest.json",
        expect.stringMatching(/^files\/by-digest\/[\da-f]{64}$/),
      ]);
    },
  );

  it.each([
    ["changed bytes of one length", "BYTES of a/one.png"],
    ["fewer bytes", "b"],
    ["more bytes", "bytes of a/one.png and more"],
  ])("refuses a file that now holds %s", async (_case, now) => {
    const storage = new MemoryExportStorage();
    const entries = [fileEntry(storage, ["a/one.png"])];
    storage.put({
      bucket: "cms-media",
      key: "a/one.png",
      bytes: Buffer.from(now),
    });

    await expect(build(storage, entries)).rejects.toThrow(
      ArchiveImpossibleError,
    );
  });

  it("keeps its layout, so an export that began before a release can finish after it", async () => {
    const storage = new MemoryExportStorage();

    const archive = await build(storage, [
      fileEntry(storage, ["a/one.png", "a/../two.png", "a/three.png"]),
    ]);

    expect(sha256(archive)).toBe(
      "9171fbc1e1393441fb2856774a3ab0206d060a86aa4adcde136eb5102e89b85b",
    );
  });

  it("refuses a file that is gone since it was measured", async () => {
    const storage = new MemoryExportStorage();
    const entries = [fileEntry(storage, ["a/one.png"])];
    storage.objects.clear();

    await expect(build(storage, entries)).rejects.toThrow(
      ArchiveImpossibleError,
    );
  });

  it("names a file it could not find, and holds no bytes for it", () => {
    const { members } = planArchive(
      MANIFEST,
      [
        {
          kind: "files",
          files: [
            {
              bucket: "gift-files",
              key: "a/lost.pdf",
              recordedSha256: null,
              missing: true,
            },
          ],
        },
      ],
      PART_BYTES,
    );

    expect(members).toHaveLength(1);
    const [manifest] = members;
    assert.ok(manifest && "content" in manifest);
    expect(manifest.content).toContain("a/lost.pdf");
  });
});
