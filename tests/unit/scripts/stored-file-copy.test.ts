import { createHash } from "node:crypto";

import { assert, describe, expect, it } from "vitest";

import { runCheck } from "../../../scripts/ops/stored-file-copy/check.mts";
import { runCopy } from "../../../scripts/ops/stored-file-copy/copy.mts";
import {
  STORED_FILE_KINDS,
  copiedKinds,
  unlistedBuckets,
} from "../../../scripts/ops/stored-file-copy/kinds.mts";
import {
  LATEST_KEY,
  readLatestManifest,
} from "../../../scripts/ops/stored-file-copy/manifest.mts";
import { runRestore } from "../../../scripts/ops/stored-file-copy/restore.mts";
import type {
  FileRow,
  Snapshot,
} from "../../../scripts/ops/stored-file-copy/snapshot.mts";
import {
  assertNoOutsideProxy,
  createS3Store,
  loopbackEndpoint,
} from "../../../scripts/ops/stored-file-copy/store.mts";
import { readListingPage } from "../../../scripts/ops/stored-file-copy/listing.mts";
import type { CustomMetadata } from "../../../scripts/ops/stored-file-copy/metadata.mts";
import { signedAddress } from "../../../scripts/ops/stored-file-copy/signed-address.mts";
import type { FileStore } from "../../../scripts/ops/stored-file-copy/store.mts";
import { createTargetStore } from "../../../scripts/ops/stored-file-copy/target.mts";
import type { TargetStore } from "../../../scripts/ops/stored-file-copy/target.mts";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const bytesOf = (text: string) => new TextEncoder().encode(text);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

type Held = {
  bytes: Uint8Array;
  contentType: string;
  metadata?: CustomMetadata;
};

function memoryStore(files: Record<string, string> = {}) {
  const held = new Map<string, Held>(
    Object.entries(files).map(([key, text]) => [
      key,
      { bytes: bytesOf(text), contentType: "image/png" },
    ]),
  );

  const lostBytes = new Set<string>();
  const writes: string[] = [];
  const reads: string[] = [];

  const store: FileStore = {
    read: async (key) => {
      reads.push(key);

      return lostBytes.has(key) ? "unreadable" : (held.get(key) ?? null);
    },
    write: async (key, bytes, contentType) => {
      writes.push(key);
      held.set(key, { bytes, contentType });
    },
    remove: async (key) => {
      held.delete(key);
    },
    list: async (prefix) =>
      new Map(
        [...held].flatMap(([key, file]) =>
          key.startsWith(prefix) ? [[key, file.bytes.byteLength]] : [],
        ),
      ),
  };

  const target: TargetStore = {
    requireBucket: async () => undefined,
    read: async (key) => {
      const file = held.get(key);

      return file
        ? {
            size: file.bytes.byteLength,
            metadata: file.metadata ?? null,
            bytes: lostBytes.has(key) ? null : file.bytes,
          }
        : null;
    },
    write: async (key, { bytes, contentType, metadata, replace }) => {
      if (held.has(key) && !replace) {
        return "taken";
      }

      lostBytes.delete(key);
      held.set(key, { bytes, contentType, metadata });

      return "written";
    },
  };

  return {
    store,
    target,
    lostBytes,
    held,
    writes,
    reads,
    text: (key: string) => new TextDecoder().decode(held.get(key)?.bytes),
  };
}

function world() {
  const buckets = new Map(
    ["cms-media", "gift-files", "private-files", "email-assets"].map(
      (bucket) => [bucket, memoryStore()],
    ),
  );

  const copy = memoryStore();
  const rows: Record<string, FileRow[]> = {};
  let clock = 0;

  const bucket = (name: string) => {
    const found = buckets.get(name);
    assert.isDefined(found);

    return found;
  };

  const row = (
    name: string,
    key: string,
    text: string,
    state: FileRow["state"] = "needed",
    tenantId = TENANT,
  ): FileRow => {
    const made = {
      tenantId,
      key,
      bytes: bytesOf(text).byteLength,
      sha256: sha(text),
      state,
    };

    rows[name] = [...(rows[name] ?? []), made];

    return made;
  };

  const file = (name: string, key: string, text: string, tenantId = TENANT) => {
    bucket(name).held.set(key, {
      bytes: bytesOf(text),
      contentType: "image/png",
    });

    return row(name, key, text, "needed", tenantId);
  };

  const snapshot = (): Snapshot => {
    clock += 1;

    return {
      takenAt: `2026-12-24T00:00:${String(clock).padStart(2, "0")}.000000Z`,
      buckets: STORED_FILE_KINDS.map((kind) => kind.bucket),
      rows: new Map(
        Object.entries(rows).map(([name, all]) => [name, [...all]]),
      ),
      objects: new Map(
        [...buckets].map(([name, { held }]) => [
          name,
          new Map(
            [...held].map(([key, { metadata }]) => [key, metadata ?? null]),
          ),
        ]),
      ),
      leftOut: new Map(),
    };
  };

  const source = {
    lock: async () => true,
    snapshot: async () => snapshot(),
    stillLocked: async () => true,
  };

  const input = {
    source,
    primary: (name: string) => bucket(name).store,
    target: (name: string) => bucket(name).target,
    copy: copy.store,
    apply: true,
  };

  return { bucket, copy, rows, row, file, input, source };
}

const media = (tenant: string, text: string, generation = "") =>
  `${tenant}/${sha(text)}${generation && `/${generation}`}`;

describe("the list of buckets", () => {
  it("copies media, receipts, private files and email images, and gives every bucket a reason", () => {
    expect(copiedKinds().map((kind) => kind.bucket)).toEqual([
      "cms-media",
      "gift-files",
      "private-files",
      "email-assets",
    ]);
    expect(STORED_FILE_KINDS.every((kind) => kind.reason.length > 20)).toBe(
      true,
    );
  });

  it("names a bucket it does not list", () => {
    expect(unlistedBuckets(["cms-media", "new-files", "profiles"])).toEqual([
      "new-files",
    ]);
  });
});

describe("copy", () => {
  it("copies the files of two organizations and writes a manifest that is complete to the snapshot", async () => {
    const w = world();
    const first = media(TENANT, "photo");
    const second = media(OTHER, "photo");
    w.file("cms-media", first, "photo");
    w.file("cms-media", second, "photo", OTHER);
    w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
    w.bucket("email-assets").held.set(`email-assets/${OTHER}/draft/a.png`, {
      bytes: bytesOf("logo"),
      contentType: "image/png",
    });
    w.bucket("cms-media").held.set(`tmp/${TENANT}/x`, {
      bytes: bytesOf("staging"),
      contentType: "image/png",
    });
    const outcome = await runCopy(w.input);
    expect(outcome.failures).toEqual([]);
    const latest = await readLatestManifest(w.copy.store);
    assert.isNotNull(latest);
    expect(latest.manifest.completeTo).toBe("2026-12-24T00:00:01.000000Z");
    expect(
      latest.manifest.files.map((f) => [f.bucket, f.key, f.sha256, f.proof]),
    ).toEqual([
      ["cms-media", first, sha("photo"), "row"],
      ["cms-media", second, sha("photo"), "row"],
      [
        "email-assets",
        `email-assets/${OTHER}/draft/a.png`,
        sha("logo"),
        "listing",
      ],
      ["gift-files", `${TENANT}/r.pdf`, sha("receipt"), "row"],
    ]);
    expect(latest.manifest.files[2]?.tenantId).toBe(OTHER);
    expect(w.copy.text(`files/cms-media/${first}`)).toBe("photo");
  });

  it("says what it would do and writes nothing without apply", async () => {
    const w = world();
    w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
    const outcome = await runCopy({ ...w.input, apply: false });
    expect(outcome).toMatchObject({ applied: false, copied: 1 });
    expect(w.copy.held.size).toBe(0);
  });

  it("copies nothing again on a second run, but does replace a file the copy lost", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    await runCopy(w.input);
    const readBefore = w.bucket("gift-files").reads.length;
    const second = await runCopy(w.input);
    expect(second).toMatchObject({ copied: 0, unchanged: 1, failures: [] });
    expect(w.bucket("gift-files").reads).toHaveLength(readBefore);
    w.copy.held.delete(`files/gift-files/${key}`);
    await expect(runCopy(w.input)).resolves.toMatchObject({
      copied: 1,
      failures: [],
    });
    expect(w.copy.text(`files/gift-files/${key}`)).toBe("receipt");
  });

  it.each([
    ["missing", null],
    ["changed", "receipT"],
    ["shorter", "#cut"],
  ])(
    "names a %s file and keeps the previous manifest as the newest one",
    async (_name, damage) => {
      const w = world();
      w.file("gift-files", `${TENANT}/old.pdf`, "old");
      await runCopy(w.input);
      const before = w.copy.text(LATEST_KEY);
      const key = `${OTHER}/new.pdf`;
      w.file("gift-files", key, "receipt", OTHER);

      if (damage === null) {
        w.bucket("gift-files").held.delete(key);
      } else {
        w.bucket("gift-files").held.set(key, {
          bytes: bytesOf(damage),
          contentType: "application/pdf",
        });
      }

      const outcome = await runCopy(w.input);
      expect(outcome.manifestKey).toBeNull();
      expect(outcome.failures).toHaveLength(1);
      expect(outcome.failures[0]).toContain(OTHER);
      expect(outcome.failures[0]).toContain("gift-files");
      expect(outcome.failures[0]).toContain(key);
      expect(outcome.failures[0]).not.toContain(damage ?? "receipt");
      expect(w.copy.text(LATEST_KEY)).toBe(before);
      expect(w.copy.held.has(`files/gift-files/${key}`)).toBe(false);
    },
  );

  it("fails when the second store does not give back what was written", async () => {
    const w = world();
    w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
    const { write } = w.copy.store;

    w.copy.store.write = (key, bytes, type) =>
      write(key, bytes.subarray(0, 3), type);

    const outcome = await runCopy(w.input);
    expect(outcome.failures[0]).toContain("second store");
    expect(w.copy.held.has(LATEST_KEY)).toBe(false);
  });

  it.each(["write", "list"] as const)(
    "leaves no new manifest when a store breaks off during %s, and the next run finishes",
    async (part) => {
      const w = world();

      for (const name of ["a", "b", "c", "d", "e", "f", "g"]) {
        w.file("gift-files", `${TENANT}/${name}.pdf`, name);
      }

      const original = w.copy.store[part];
      let calls = 0;
      const refused = () => Promise.reject(new Error("store refused"));

      if (part === "write") {
        const { write } = w.copy.store;

        w.copy.store.write = (...args) => {
          calls += 1;

          return calls > 3 ? refused() : write(...args);
        };
      } else {
        w.copy.store.list = refused;
      }

      await expect(runCopy(w.input)).rejects.toThrow("store refused");
      expect(w.copy.held.has(LATEST_KEY)).toBe(false);
      Object.assign(w.copy.store, { [part]: original });
      expect((await runCopy(w.input)).failures).toEqual([]);
      const latest = await readLatestManifest(w.copy.store);
      expect(latest?.manifest.files).toHaveLength(7);
    },
  );

  it("removes only what the database says is purged, even when the primary is empty", async () => {
    const w = world();
    const old = media(TENANT, "photo");

    const renewed = media(
      TENANT,
      "photo",
      "33333333-3333-4333-8333-333333333333",
    );

    const other = media(OTHER, "photo");
    const first = w.file("cms-media", old, "photo");
    w.file("cms-media", renewed, "photo");
    w.file("cms-media", other, "photo", OTHER);
    w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
    w.bucket("email-assets").held.set(`email-assets/${TENANT}/draft/a.png`, {
      bytes: bytesOf("logo"),
      contentType: "image/png",
    });
    await runCopy(w.input);
    first.state = "purged";

    for (const name of ["cms-media", "gift-files", "email-assets"]) {
      w.bucket(name).held.clear();
    }

    const outcome = await runCopy(w.input);
    expect(outcome.removed).toBe(1);
    expect(outcome.failures).toEqual([]);
    expect(outcome.alarms).toHaveLength(4);
    expect(
      [...w.copy.held.keys()].filter((k) => k.startsWith("files/")),
    ).toEqual([
      `files/cms-media/${renewed}`,
      `files/cms-media/${other}`,
      `files/gift-files/${TENANT}/r.pdf`,
      `files/email-assets/email-assets/${TENANT}/draft/a.png`,
    ]);
    const latest = await readLatestManifest(w.copy.store);
    expect(latest?.manifest.files.map((f) => f.key)).not.toContain(old);
    expect(latest?.manifest.files).toHaveLength(4);
  });

  it("keeps a purged key that a row still needs", async () => {
    const w = world();
    const key = media(TENANT, "photo");
    w.file("cms-media", key, "photo");
    w.row("cms-media", key, "photo", "purged");
    await runCopy(w.input);
    await expect(runCopy(w.input)).resolves.toMatchObject({
      removed: 0,
      unchanged: 1,
    });
  });

  it("removes a purged file that a crashed run left behind outside every manifest", async () => {
    const w = world();
    const key = media(TENANT, "photo");
    w.row("cms-media", key, "photo", "purged");
    w.copy.held.set(`files/cms-media/${key}`, {
      bytes: bytesOf("photo"),
      contentType: "image/png",
    });
    expect((await runCopy(w.input)).removed).toBe(1);
  });

  it("does not fail on a deleted row whose upload never finished", async () => {
    const w = world();
    w.row("cms-media", media(TENANT, "never"), "never", "leaving");
    const outcome = await runCopy(w.input);
    expect(outcome.failures).toEqual([]);
    expect(outcome.manifestKey).not.toBeNull();
    expect(outcome.notes).toHaveLength(1);
  });

  it("does not replace the copy of an email image that changed in the primary", async () => {
    const w = world();
    const key = `email-assets/${TENANT}/draft/a.png`;

    const put = (text: string) =>
      w.bucket("email-assets").held.set(key, {
        bytes: bytesOf(text),
        contentType: "image/png",
      });

    put("logo");
    await runCopy(w.input);
    put("not the logo");
    const outcome = await runCopy(w.input);
    expect(outcome.failures[0]).toContain(key);
    expect(w.copy.text(`files/email-assets/${key}`)).toBe("logo");
  });

  it("does not replace a proven file when its row changes", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    const old = w.file("gift-files", key, "receipt");
    await runCopy(w.input);
    const before = w.copy.text(LATEST_KEY);
    w.rows["gift-files"] = [];
    const renewed = w.file("gift-files", key, "another receipt");
    const outcome = await runCopy(w.input);
    expect(outcome.failures).toEqual([
      expect.stringContaining(
        `${key}: it changed since the last manifest; the second store keeps the earlier file`,
      ),
    ]);
    expect(w.copy.text(`files/gift-files/${key}`)).toBe("receipt");
    expect(w.copy.text(LATEST_KEY)).toBe(before);
    Object.assign(renewed, { ...old, sha256: sha("another") });
    expect((await runCopy(w.input)).failures).toHaveLength(1);
    expect(w.copy.text(`files/gift-files/${key}`)).toBe("receipt");
  });

  it("holds a file whose row has no digest to the digest of the last manifest", async () => {
    const w = world();
    const key = media(TENANT, "photo");
    w.file("cms-media", key, "photo").sha256 = null;
    await runCopy(w.input);
    w.copy.held.delete(`files/cms-media/${key}`);
    w.bucket("cms-media").held.set(key, {
      bytes: bytesOf("photO"),
      contentType: "image/png",
    });
    const outcome = await runCopy(w.input);
    expect(outcome.failures[0]).toContain("do not match");
    expect(w.copy.held.has(`files/cms-media/${key}`)).toBe(false);
  });

  it.each(["needed", "leaving"] as const)(
    "copies nothing of a key when a %s row disagrees with another row",
    async (state) => {
      const w = world();
      const key = media(TENANT, "photo");
      w.file("cms-media", key, "photo");
      w.row("cms-media", key, "other", state);
      const outcome = await runCopy(w.input);
      expect(outcome.failures).toEqual([expect.stringContaining("disagree")]);
      expect(w.copy.held.size).toBe(0);
    },
  );

  it.each(["no row", "a deleted row"])(
    "keeps naming a file with %s that both stores lost, until it is back or purged",
    async (basis) => {
      const w = world();
      const key = media(TENANT, "photo");
      const stored = `files/cms-media/${key}`;
      const lost = w.file("cms-media", key, "photo");
      w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
      await runCopy(w.input);
      const good = w.copy.held.get(stored);
      assert.isDefined(good);
      w.bucket("cms-media").held.clear();
      w.copy.held.delete(stored);

      if (basis === "no row") {
        w.rows["cms-media"] = [];
      } else {
        lost.state = "leaving";
      }

      const planned = await runCopy({ ...w.input, apply: false });
      expect(planned.alarms).toEqual([expect.stringContaining(key)]);

      for (let turn = 0; turn < 2; turn += 1) {
        const outcome = await runCopy(w.input);
        expect(outcome).toMatchObject({ copied: 0, failures: [] });
        expect(outcome.manifestKey).not.toBeNull();
        expect(outcome.alarms).toEqual([expect.stringContaining(key)]);
      }

      const checked = await runCheck({ ...w.input, bytes: true });
      expect(checked.failures).toEqual([expect.stringContaining(key)]);
      const restored = await runRestore(w.input);
      expect(restored.failures).toEqual([expect.stringContaining(key)]);
      w.copy.held.set(stored, good);
      await runCopy(w.input);
      await expect(runCopy(w.input)).resolves.toMatchObject({
        alarms: [],
        failures: [],
        unchanged: 2,
      });
      await expect(runRestore(w.input)).resolves.toMatchObject({
        restored: 1,
        failures: [],
      });
      w.bucket("cms-media").held.clear();
      w.copy.held.delete(stored);
      w.rows["cms-media"] = [{ ...lost, state: "purged" }];
      await expect(runCopy(w.input)).resolves.toMatchObject({ alarms: [] });
      const latest = await readLatestManifest(w.copy.store);
      expect(latest?.manifest.files.map((f) => f.key)).toEqual([
        `${TENANT}/r.pdf`,
      ]);
    },
  );

  it("refuses a listing that lacks a file the database recorded", async () => {
    const w = world();
    w.bucket("email-assets").held.set(`email-assets/${TENANT}/draft/a.png`, {
      bytes: bytesOf("logo"),
      contentType: "image/png",
    });
    w.bucket("email-assets").store.list = async () => new Map();
    const outcome = await runCopy(w.input);
    expect(outcome.manifestKey).toBeNull();
    expect(outcome.failures[0]).toContain("listing");
  });

  it("does not replace the metadata of a proven file, and says when the primary changed it", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    const held = w.bucket("gift-files").held.get(key);
    assert.isDefined(held);
    held.metadata = { receiptProjection: "abc" };
    await runCopy(w.input);
    const latest = await readLatestManifest(w.copy.store);
    expect(latest?.manifest.files[0]?.metadata).toEqual({
      receiptProjection: "abc",
    });
    const before = w.copy.text(LATEST_KEY);

    for (const metadata of [null, { receiptprojection: "abc" }]) {
      held.metadata = metadata;
      const copied = await runCopy(w.input);
      expect(copied.failures).toEqual([
        expect.stringContaining("custom metadata"),
      ]);
      const checked = await runCheck({ ...w.input, bytes: false });
      expect(checked.failures).toEqual([
        expect.stringContaining("custom metadata"),
      ]);
    }

    expect(w.copy.text(LATEST_KEY)).toBe(before);
  });

  it("names a new file whose row is there and whose bytes are not, and goes on", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    w.file("gift-files", `${TENANT}/other.pdf`, "other");
    w.bucket("gift-files").lostBytes.add(key);
    const outcome = await runCopy(w.input);
    expect(outcome).toMatchObject({ copied: 1, manifestKey: null });
    expect(outcome.failures).toEqual([
      expect.stringContaining(`${key}: the primary records it`),
    ]);
  });

  it("leaves a file for the next copy when it is newer than the snapshot", async () => {
    const w = world();
    const early = await w.source.snapshot();
    w.bucket("email-assets").held.set(`email-assets/${TENANT}/draft/a.png`, {
      bytes: bytesOf("logo"),
      contentType: "image/png",
    });
    await expect(
      runCopy({
        ...w.input,
        source: { ...w.source, snapshot: async () => early },
      }),
    ).resolves.toMatchObject({ copied: 0, failures: [] });
    await expect(runCopy(w.input)).resolves.toMatchObject({ copied: 1 });
  });

  it("refuses a bucket the list does not name, and a second run at the same time", async () => {
    const w = world();
    const taken = await w.source.snapshot();
    await expect(
      runCopy({
        ...w.input,
        source: {
          ...w.source,
          snapshot: async () => ({
            ...taken,
            buckets: [...taken.buckets, "new-files"],
          }),
        },
      }),
    ).rejects.toThrow("new-files");
    await expect(
      runCopy({ ...w.input, source: { ...w.source, lock: async () => false } }),
    ).rejects.toThrow("Another copy");
  });

  it("writes no manifest once it lost its lock, was stopped, or is older than the newest manifest", async () => {
    const w = world();
    w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
    await expect(
      runCopy({
        ...w.input,
        source: { ...w.source, stillLocked: async () => false },
      }),
    ).rejects.toThrow("lock");
    const stop = new AbortController();
    stop.abort(new Error("Interrupted"));
    await expect(runCopy({ ...w.input, signal: stop.signal })).rejects.toThrow(
      "Interrupted",
    );
    expect(w.copy.held.has(LATEST_KEY)).toBe(false);
    const early = await w.source.snapshot();
    await runCopy(w.input);
    await expect(
      runCopy({
        ...w.input,
        source: { ...w.source, snapshot: async () => early },
      }),
    ).rejects.toThrow("later");
  });
});

describe("check", () => {
  async function copied() {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    await runCopy(w.input);
    const writes = w.copy.writes.length;

    return { w, key, writes, stored: `files/gift-files/${key}` };
  }

  it("passes on a complete copy and changes nothing", async () => {
    const { w, writes } = await copied();
    const outcome = await runCheck({ ...w.input, bytes: true });
    expect(outcome.failures).toEqual([]);
    expect(outcome.files).toBe(1);
    expect(w.copy.writes).toHaveLength(writes);
  });

  it("finds changed bytes only when it reads them, and a lost file always", async () => {
    const { w, key, stored } = await copied();
    w.copy.held.set(stored, {
      bytes: bytesOf("receipT"),
      contentType: "application/pdf",
    });
    expect((await runCheck({ ...w.input, bytes: false })).failures).toEqual([]);
    expect((await runCheck({ ...w.input, bytes: true })).failures[0]).toContain(
      key,
    );
    w.copy.held.delete(stored);
    expect(
      (await runCheck({ ...w.input, bytes: false })).failures[0],
    ).toContain(key);
  });

  it("names a file that disappears between the listing and the read", async () => {
    const { w, key, stored } = await copied();
    const { list } = w.copy.store;

    w.copy.store.list = async (prefix) => {
      const listing = await list(prefix);
      w.copy.held.delete(stored);

      return listing;
    };

    const { failures } = await runCheck({ ...w.input, bytes: true });
    expect(failures).toEqual([expect.stringContaining(key)]);
  });

  it("names the files that later rows need", async () => {
    const { w } = await copied();
    w.file("gift-files", `${OTHER}/later.pdf`, "later", OTHER);
    const { failures } = await runCheck({ ...w.input, bytes: false });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`${OTHER}/later.pdf`);
  });

  it("refuses a manifest whose own digest is wrong, and a store with none", async () => {
    const { w } = await copied();
    const latest = await readLatestManifest(w.copy.store);
    assert.isNotNull(latest);
    w.copy.held.set(latest.key, {
      bytes: bytesOf(`${w.copy.text(latest.key)} `),
      contentType: "application/json",
    });
    await expect(runCheck({ ...w.input, bytes: false })).rejects.toThrow(
      "digest",
    );
    await expect(
      runCheck({ ...w.input, copy: memoryStore().store, bytes: false }),
    ).rejects.toThrow("no manifest");
  });
});

describe("restore", () => {
  async function lost() {
    const w = world();
    const keys = ["a", "b"].map((name) => `${TENANT}/${name}.pdf`);

    for (const key of keys) {
      w.file("gift-files", key, `receipt ${key}`);
    }

    await runCopy(w.input);
    w.bucket("gift-files").held.clear();

    return { w, keys, input: w.input };
  }

  it("brings every file back with its bytes and content type, and is quiet the second time", async () => {
    const { w, keys, input } = await lost();
    await expect(runRestore({ ...input, apply: false })).resolves.toMatchObject(
      {
        restored: 2,
        failures: [],
      },
    );
    expect(w.bucket("gift-files").held.size).toBe(0);
    await runRestore(input);

    for (const key of keys) {
      expect(w.bucket("gift-files").text(key)).toBe(`receipt ${key}`);
      expect(w.bucket("gift-files").held.get(key)?.contentType).toBe(
        "image/png",
      );
    }

    await expect(runRestore(input)).resolves.toMatchObject({
      restored: 0,
      present: 2,
      failures: [],
    });
  });

  it("names a file whose bytes differ, never overwrites it, and restores the others", async () => {
    const { w, keys, input } = await lost();
    const [kept = "", other = ""] = keys;
    w.bucket("gift-files").held.set(kept, {
      bytes: bytesOf("something else"),
      contentType: "application/pdf",
    });
    const outcome = await runRestore(input);
    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]).toContain(kept);
    expect(w.bucket("gift-files").text(kept)).toBe("something else");
    expect(w.bucket("gift-files").held.has(other)).toBe(true);
  });

  it("does not bring back a file that the target's database has purged, and does when it has not", async () => {
    const w = world();
    const key = media(TENANT, "photo");
    const photo = w.file("cms-media", key, "photo");
    w.file("gift-files", `${TENANT}/r.pdf`, "receipt");
    await runCopy(w.input);
    const { held } = w.bucket("cms-media");
    held.clear();
    photo.state = "purged";

    for (const apply of [false, true]) {
      await expect(runRestore({ ...w.input, apply })).resolves.toMatchObject({
        restored: 0,
        present: 1,
        purged: 1,
        failures: [],
      });
    }

    expect(held.size).toBe(0);
    photo.state = "leaving";
    await expect(runRestore(w.input)).resolves.toMatchObject({
      restored: 1,
      purged: 0,
    });
    expect(held.has(key)).toBe(true);
  });

  it("names a file that somebody creates between the read and the write, and leaves it", async () => {
    const { w, keys, input } = await lost();
    const [taken = "", other = ""] = keys;
    const { held, target } = w.bucket("gift-files");
    const { write } = target;

    target.write = async (key, file) => {
      if (key === taken) {
        held.set(key, { bytes: bytesOf("newer"), contentType: "image/png" });
      }

      return await write(key, file);
    };

    const outcome = await runRestore(input);
    expect(outcome.failures).toEqual([
      expect.stringContaining(`${taken}: somebody created it`),
    ]);
    expect(w.bucket("gift-files").text(taken)).toBe("newer");
    expect(held.has(other)).toBe(true);
  });

  it.each([
    ["other bytes", "receipT", { restored: 0, present: 0 }, [true]],
    ["the right bytes", "receipt", { restored: 0, present: 1 }, []],
  ])(
    "does not replace a file whose first read failed when the second gives %s",
    async (_name, text, counts, named) => {
      const w = world();
      const key = `${TENANT}/r.pdf`;
      w.file("gift-files", key, "receipt");
      await runCopy(w.input);
      const { held, lostBytes, target } = w.bucket("gift-files");
      held.set(key, { bytes: bytesOf(text), contentType: "image/png" });
      lostBytes.add(key);
      const { read } = target;

      target.read = async (asked) => {
        const answer = await read(asked);
        lostBytes.delete(asked);

        return answer;
      };

      const outcome = await runRestore(w.input);
      expect(outcome).toMatchObject(counts);
      expect(
        outcome.failures.map((failure) => failure.includes("other bytes")),
      ).toEqual(named);
      expect(w.bucket("gift-files").text(key)).toBe(text);
    },
  );

  it("does not repair the metadata of a file that can no longer be read", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    const { held, lostBytes, target } = w.bucket("gift-files");
    const good = held.get(key);
    assert.isDefined(good);
    good.metadata = { receiptProjection: "abc" };
    await runCopy(w.input);
    held.set(key, { ...good, metadata: null });
    const { read } = target;

    target.read = async (asked) => {
      const answer = await read(asked);
      lostBytes.add(asked);

      return answer;
    };

    const outcome = await runRestore(w.input);
    expect(outcome.repaired).toBe(0);
    expect(outcome.failures).toEqual([expect.stringContaining(key)]);
    expect(held.get(key)?.metadata).toBeNull();
  });

  it.each([
    ["could be read", false],
    ["had lost its bytes", true],
  ])(
    "does not create a file again that %s and was removed meanwhile",
    async (_name, unreadable) => {
      const w = world();
      const key = `${TENANT}/r.pdf`;
      w.file("gift-files", key, "receipt");
      await runCopy(w.input);
      const { held, lostBytes, target } = w.bucket("gift-files");
      held.set(key, { bytes: bytesOf("receipT"), contentType: "image/png" });

      if (unreadable) {
        lostBytes.add(key);
      }

      const { read } = target;

      target.read = async (asked) => {
        const answer = await read(asked);
        held.delete(asked);

        return answer;
      };

      const outcome = await runRestore(w.input);
      expect(outcome).toMatchObject({ restored: 0, present: 0, repaired: 0 });
      expect(outcome.failures).toEqual([expect.stringContaining("removed")]);
      expect(held.has(key)).toBe(false);
    },
  );

  it("repairs missing metadata, and never replaces other metadata", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    const { held } = w.bucket("gift-files");
    const good = held.get(key);
    assert.isDefined(good);
    good.metadata = { receiptProjection: "abc" };
    await runCopy(w.input);
    held.set(key, { ...good, metadata: null });
    await expect(
      runRestore({ ...w.input, apply: false }),
    ).resolves.toMatchObject({ restored: 0, repaired: 1, present: 0 });
    expect(held.get(key)?.metadata).toBeNull();
    await expect(runRestore(w.input)).resolves.toMatchObject({
      repaired: 1,
      failures: [],
    });
    expect(held.get(key)?.metadata).toEqual({ receiptProjection: "abc" });
    held.set(key, { ...good, metadata: { receiptprojection: "abc" } });
    const refused = await runRestore(w.input);
    expect(refused.failures).toEqual([
      expect.stringContaining("other custom metadata"),
    ]);
    expect(held.get(key)?.metadata).toEqual({ receiptprojection: "abc" });
  });

  it("puts bytes back under a row that lost them, unless the row is about another file", async () => {
    const w = world();
    const key = `${TENANT}/r.pdf`;
    w.file("gift-files", key, "receipt");
    await runCopy(w.input);
    const { held, lostBytes } = w.bucket("gift-files");
    lostBytes.add(key);
    await expect(runRestore(w.input)).resolves.toMatchObject({
      restored: 1,
      failures: [],
    });
    held.set(key, { bytes: bytesOf("longer one"), contentType: "image/png" });
    lostBytes.add(key);
    const refused = await runRestore(w.input);
    expect(refused.failures).toEqual([expect.stringContaining("another size")]);
    expect(w.bucket("gift-files").text(key)).toBe("longer one");
  });

  it("does not put back a damaged copy", async () => {
    const { w, keys, input } = await lost();
    const [damaged = ""] = keys;
    w.copy.held.set(`files/gift-files/${damaged}`, {
      bytes: bytesOf("damaged"),
      contentType: "application/pdf",
    });
    const outcome = await runRestore(input);
    expect(outcome.failures[0]).toContain(damaged);
    expect(w.bucket("gift-files").held.has(damaged)).toBe(false);
  });
});

describe("the S3 store", () => {
  const settings = {
    endpoint: "http://127.0.0.1:1/storage/v1/s3",
    region: "local",
    accessKeyId: "id",
    secretAccessKey: "secret",
    bucket: "bucket",
  };

  const listingOf = (files: [string, number][], next?: string) =>
    `<?xml version="1.0"?><ListBucketResult xmlns="x">${files
      .map(
        ([key, size]) =>
          `<Contents><Key>${key}</Key><Size>${size}</Size></Contents>`,
      )
      .join(
        "",
      )}<IsTruncated>${next !== undefined}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}<KeyCount>${files.length}</KeyCount></ListBucketResult>`;

  function answering(answers: Response[]) {
    const asked: { url: URL; mode?: string; headers: Headers }[] = [];

    const send: typeof fetch = async (address, options) => {
      const { url, headers } = new Request(address, options);
      asked.push({ url: new URL(url), mode: options?.redirect, headers });

      return answers.shift() ?? Response.error();
    };

    return { asked, send, store: createS3Store(settings, send) };
  }

  it("signs an address as Amazon's own example does", () => {
    const address = signedAddress(
      {
        endpoint: "https://examplebucket.s3.amazonaws.com",
        region: "us-east-1",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
      {
        method: "GET",
        path: "test.txt",
        seconds: 86_400,
        now: new Date("2013-05-24T00:00:00Z"),
      },
    );

    expect(new URL(address).searchParams.get("X-Amz-Signature")).toBe(
      "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("reads a file with its type, and tells a missing file from a refusal", async () => {
    const { store } = answering([
      new Response("photo", { headers: { "content-type": "image/png" } }),
      new Response("<Code>NoSuchKey</Code>", { status: 404 }),
      new Response("<Code>InternalError</Code>", { status: 500 }),
      new Response("<Code>NoSuchBucket</Code>", { status: 404 }),
      new Response("<Code>AccessDenied</Code>", { status: 403 }),
    ]);

    await expect(store.read("a")).resolves.toEqual({
      bytes: bytesOf("photo"),
      contentType: "image/png",
    });
    await expect(store.read("a")).resolves.toBeNull();
    await expect(store.read("a")).resolves.toBe("unreadable");
    await expect(store.read("a")).rejects.toThrow("NoSuchBucket");
    await expect(store.read("a")).rejects.toThrow("AccessDenied");
  });

  it("follows no redirect", async () => {
    const away = () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://elsewhere.example.test/" },
      });

    const { asked, send, store } = answering(Array.from({ length: 6 }, away));

    const target = createTargetStore(
      { url: "http://127.0.0.1:1", serviceKey: "key", bucket: "bucket" },
      send,
    );

    for (const attempt of [
      () => store.read("a"),
      () => store.write("a", bytesOf("photo"), "image/png"),
      () => store.remove("a"),
      () => store.list("a/"),
      () => target.read("a"),
      () =>
        target.write("a", {
          bytes: bytesOf("photo"),
          contentType: "image/png",
          metadata: null,
          replace: false,
        }),
    ]) {
      await expect(attempt()).rejects.toThrow("another address");
    }

    expect(asked.map(({ mode }) => mode)).toEqual(
      Array.from({ length: 6 }, () => "manual"),
    );
  });

  it("reads every page of a listing with signed requests of its own", async () => {
    const { asked, store } = answering([
      new Response(listingOf([["a/1&amp;2", 1]], "next+/=")),
      new Response(listingOf([["a/2", 2]])),
    ]);

    expect([...(await store.list("a/"))]).toEqual([
      ["a/1&2", 1],
      ["a/2", 2],
    ]);
    expect(
      asked.map(({ url }) => [
        url.pathname,
        url.searchParams.get("prefix"),
        url.searchParams.get("continuation-token"),
        url.searchParams.has("X-Amz-Signature"),
      ]),
    ).toEqual([
      ["/storage/v1/s3/bucket/", "a/", null, true],
      ["/storage/v1/s3/bucket/", "a/", "next+/=", true],
    ]);
  });

  it("fails on a listing that repeats its place", async () => {
    const { store } = answering([
      new Response(listingOf([], "same")),
      new Response(listingOf([], "same")),
    ]);

    await expect(store.list("a/")).rejects.toThrow("broke off");
  });

  it.each([
    ["says there is more and not where", listingOf([], "")],
    ["is cut short", listingOf([["a", 1]]).slice(0, -5)],
    [
      "counts more files than it names",
      listingOf([["a", 1]]).replace("<KeyCount>1", "<KeyCount>2"),
    ],
    ["gives no size", listingOf([["a", 1]]).replace("<Size>1</Size>", "")],
    ["is another document", "<html></html>"],
  ])("refuses a page that %s", (_name, xml) => {
    expect(() => readListingPage(xml)).toThrow("listing");
  });

  it("writes to the target with the exact metadata, and reads a row without bytes", async () => {
    const { asked, send } = answering([
      Response.json({}),
      Response.json({ size: 7, metadata: { receiptProjection: "abc" } }),
      Response.json({ statusCode: "500", error: "Internal" }, { status: 500 }),
      Response.json({ statusCode: "404", error: "not_found" }, { status: 400 }),
      Response.json({ statusCode: "403", error: "no" }, { status: 400 }),
      Response.json({ statusCode: "409", error: "Duplicate" }, { status: 400 }),
    ]);

    const target = createTargetStore(
      { url: "http://127.0.0.1:1", serviceKey: "key", bucket: "bucket" },
      send,
    );

    await target.write("a b/c.pdf", {
      bytes: bytesOf("receipt"),
      contentType: "application/pdf",
      metadata: { receiptProjection: "é" },
      replace: true,
    });
    const [write] = asked;
    expect(write?.url.pathname).toBe("/storage/v1/object/bucket/a%20b/c.pdf");
    expect(write?.headers.get("x-upsert")).toBe("true");
    expect(
      Buffer.from(write?.headers.get("x-metadata") ?? "", "base64").toString(),
    ).toBe('{"receiptProjection":"é"}');
    await expect(target.read("a")).resolves.toEqual({
      size: 7,
      metadata: { receiptProjection: "abc" },
      bytes: null,
    });
    await expect(target.read("a")).resolves.toBeNull();
    await expect(target.read("a")).rejects.toThrow("403");
    await expect(
      target.write("a", {
        bytes: bytesOf("receipt"),
        contentType: "application/pdf",
        metadata: null,
        replace: false,
      }),
    ).resolves.toBe("taken");
    expect(asked.at(-1)?.headers.get("x-upsert")).toBe("false");
  });

  it.each([
    "https://abc.supabase.co/storage/v1/s3",
    "http://127.0.0.1.example.com/s3",
    "http://user:pass@127.0.0.1/s3",
    "ftp://127.0.0.1/s3",
    "nonsense",
  ])("refuses the address %s", (address) => {
    expect(() => loopbackEndpoint("--copy-endpoint", address)).toThrow(
      "--copy-endpoint",
    );
  });

  it.each([
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
  ])("refuses to send files through a proxy elsewhere named by %s", (name) => {
    expect(() =>
      assertNoOutsideProxy({ [name]: "http://proxy.example.test:3128" }),
    ).toThrow(name);
    expect(() =>
      assertNoOutsideProxy({ [name]: "http://127.0.0.1:3128" }),
    ).not.toThrow();
  });

  it("takes an address on this machine, and reads one address however it is written", () => {
    const address = "http://127.0.0.1:54321/storage/v1/s3";

    for (const written of [address, `${address}/`, `${address}//`]) {
      expect(loopbackEndpoint("--copy-endpoint", written)).toBe(address);
    }

    expect(loopbackEndpoint("--target-url", "HTTP://LOCALHOST:80/")).toBe(
      "http://localhost",
    );
  });
});
