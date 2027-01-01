import { createHash } from "node:crypto";

import { assert, describe, expect, it } from "vitest";

import {
  fileReport,
  verifyOrganizationFiles,
} from "../../../scripts/ops/organization-recovery/files.mts";
import { runCopy } from "../../../scripts/ops/stored-file-copy/copy.mts";
import { STORED_FILE_KINDS } from "../../../scripts/ops/stored-file-copy/kinds.mts";
import {
  LATEST_KEY,
  readLatestManifest,
  writeManifest,
} from "../../../scripts/ops/stored-file-copy/manifest.mts";
import type { Manifest } from "../../../scripts/ops/stored-file-copy/manifest.mts";
import type { CustomMetadata } from "../../../scripts/ops/stored-file-copy/metadata.mts";
import type {
  FileRow,
  Snapshot,
} from "../../../scripts/ops/stored-file-copy/snapshot.mts";
import type { FileStore } from "../../../scripts/ops/stored-file-copy/store.mts";

const A = "a1b2c3d4-1111-4111-8111-1111111111aa";
const B = "b2c3d4e5-2222-4222-8222-2222222222bb";
const RECEIPT = "33333333-3333-4333-8333-333333333333";
const PRIVATE = "44444444-4444-4444-8444-444444444444";

const bytesOf = (text: string) => new TextEncoder().encode(text);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function memoryStore() {
  const held = new Map<string, string>();
  const unreadable = new Set<string>();
  const reads: string[] = [];

  const store: FileStore = {
    read: async (key) => {
      reads.push(key);
      const text = held.get(key);

      if (unreadable.has(key)) {
        return "unreadable";
      }

      return text === undefined
        ? null
        : { bytes: bytesOf(text), contentType: "application/octet-stream" };
    },
    write: async (key, bytes) => {
      held.set(key, new TextDecoder().decode(bytes));
    },
    remove: async (key) => {
      held.delete(key);
    },
    list: async (prefix) =>
      new Map(
        [...held].flatMap(([key, text]) =>
          key.startsWith(prefix) ? [[key, bytesOf(text).byteLength]] : [],
        ),
      ),
  };

  return { held, unreadable, reads, store };
}

const keysOf = (organization: string) => {
  const master = `${organization}/${sha(`photo of ${organization}`)}`;

  return {
    master,
    variant: `${master}-w320`,
    receipt: `${organization}/${RECEIPT}.pdf`,
    evidence: `${organization}/${PRIVATE}`,
    logo: `email-assets/${organization}/draft/Jane Donor.png`,
  };
};

async function recovered() {
  const primaries = new Map(
    ["cms-media", "gift-files", "private-files", "email-assets"].map(
      (bucket) => [bucket, memoryStore()],
    ),
  );

  const copy = memoryStore();
  const rows = new Map<string, FileRow[]>();
  const metadata = new Map<string, CustomMetadata>();

  const primary = (bucket: string) => {
    const found = primaries.get(bucket);
    assert.isDefined(found);

    return found;
  };

  const row = (
    bucket: string,
    tenantId: string,
    key: string,
    text: string,
    state: FileRow["state"] = "needed",
  ) => {
    rows.set(bucket, [
      ...(rows.get(bucket) ?? []),
      {
        tenantId,
        key,
        bytes: bytesOf(text).byteLength,
        sha256: sha(text),
        state,
      },
    ]);
  };

  for (const organization of [A, B]) {
    const keys = keysOf(organization);

    for (const [bucket, key, text] of [
      ["cms-media", keys.master, `photo of ${organization}`],
      ["cms-media", keys.variant, `small photo of ${organization}`],
      ["gift-files", keys.receipt, `receipt of ${organization}`],
      ["private-files", keys.evidence, `statement of ${organization}`],
    ] as const) {
      primary(bucket).held.set(key, text);
      row(bucket, organization, key, text);
    }

    primary("email-assets").held.set(keys.logo, `logo of ${organization}`);
    metadata.set(keys.receipt, { receiptProjection: sha(organization) });
  }

  const snapshot = async (): Promise<Snapshot> => ({
    takenAt: "2027-01-02T00:00:00.000000Z",
    buckets: STORED_FILE_KINDS.map((kind) => kind.bucket),
    rows: new Map(rows),
    objects: new Map(
      [...primaries].map(([bucket, { held }]) => [
        bucket,
        new Map(
          [...held.keys()].map((key) => [key, metadata.get(key) ?? null]),
        ),
      ]),
    ),
    leftOut: new Map(),
  });

  const outcome = await runCopy({
    source: {
      lock: async () => true,
      stillLocked: async () => true,
      snapshot,
    },
    primary: (bucket) => primary(bucket).store,
    copy: copy.store,
    apply: true,
  });

  expect(outcome.failures).toEqual([]);
  copy.reads.length = 0;

  const verify = (organization = A) =>
    verifyOrganizationFiles({
      organization,
      source: { snapshot },
      copy: copy.store,
    });

  async function rewriteManifest(change: (manifest: Manifest) => Manifest) {
    const latest = await readLatestManifest(copy.store);
    assert.isNotNull(latest);
    await writeManifest(
      copy.store,
      change(latest.manifest),
      async () => undefined,
    );
  }

  return { primary, copy, rows, row, metadata, verify, rewriteManifest };
}

describe("AL-2683: the files of one recovered organization", () => {
  it("verifies every media, receipt and private file, and reports exact counts", async () => {
    const world = await recovered();
    const outcome = await world.verify();

    expect(outcome.failures).toEqual([]);
    expect(outcome.kinds).toEqual([
      { bucket: "cms-media", label: "Media", expected: 2, verified: 2 },
      { bucket: "gift-files", label: "Receipts", expected: 1, verified: 1 },
      {
        bucket: "private-files",
        label: "Private files",
        expected: 1,
        verified: 1,
      },
      {
        bucket: "email-assets",
        label: "Email images",
        expected: 1,
        verified: 1,
      },
    ]);
    expect(fileReport(outcome)).toEqual(
      expect.arrayContaining([
        "Media (cms-media): 2 of 2 verified",
        "Receipts (gift-files): 1 of 1 verified",
        "Failures: 0",
      ]),
    );
  });

  const files = [
    ["media file", "cms-media", "master"],
    ["media variant", "cms-media", "variant"],
    ["receipt", "gift-files", "receipt"],
    ["private file", "private-files", "evidence"],
    ["email image", "email-assets", "logo"],
  ] as const;

  const damages = [
    ["missing", null],
    ["of another size", "cut"],
    ["with other bytes", "same size"],
    ["unreadable", "unreadable"],
  ] as const;

  const problems = {
    missing: "missing",
    "of another size": "another size",
    "with other bytes": "other bytes",
    unreadable: "unreadable",
  } as const;

  it.each(
    files.flatMap(([name, bucket, which]) =>
      damages.map(([damage]) => ({ name, bucket, which, damage })),
    ),
  )("fails for a $name that is $damage", async ({ bucket, which, damage }) => {
    const world = await recovered();
    const key = `files/${bucket}/${keysOf(A)[which]}`;
    const text = world.copy.held.get(key) ?? "";

    if (damage === "missing") {
      world.copy.held.delete(key);
    } else if (damage === "of another size") {
      world.copy.held.set(key, text.slice(1));
    } else if (damage === "with other bytes") {
      world.copy.held.set(key, `#${text.slice(1)}`);
    } else {
      world.copy.unreadable.add(key);
    }

    const outcome = await world.verify();
    expect(outcome.failures).toEqual([
      expect.objectContaining({ bucket, problem: problems[damage] }),
    ]);
    const kind = outcome.kinds.find((each) => each.bucket === bucket);
    assert.isDefined(kind);
    expect(kind.verified).toBe(kind.expected - 1);
    await expect(world.verify(B)).resolves.toMatchObject({ failures: [] });
  });

  it("fails when the manifest lacks a file that a row needs, or records another digest", async () => {
    const world = await recovered();
    const { receipt, master } = keysOf(A);

    await world.rewriteManifest((manifest) => ({
      ...manifest,
      files: manifest.files.flatMap((file) => {
        if (file.key === receipt) {
          return [];
        }

        return [file.key === master ? { ...file, sha256: sha("else") } : file];
      }),
    }));

    const outcome = await world.verify();
    expect(outcome.failures).toEqual([
      {
        bucket: "cms-media",
        file: master,
        problem: "the manifest disagrees with the database",
      },
      { bucket: "gift-files", file: receipt, problem: "not in the manifest" },
    ]);
  });

  it("fails when a receipt lost its custom metadata", async () => {
    const world = await recovered();
    const { receipt } = keysOf(A);
    world.metadata.set(receipt, null);
    await expect(world.verify()).resolves.toMatchObject({
      failures: [
        {
          bucket: "gift-files",
          file: receipt,
          problem: "other custom metadata",
        },
      ],
    });
  });

  it("fails when two rows disagree about one file", async () => {
    const world = await recovered();
    const { receipt } = keysOf(A);
    world.row("gift-files", A, receipt, "another receipt");
    await expect(world.verify()).resolves.toMatchObject({
      failures: [
        {
          bucket: "gift-files",
          file: receipt,
          problem: "two rows disagree about it",
        },
      ],
    });
  });

  it("reads and names no file of another organization", async () => {
    const world = await recovered();
    world.copy.held.delete(`files/gift-files/${keysOf(B).receipt}`);
    const outcome = await world.verify();
    expect(outcome.failures).toEqual([]);
    expect(world.copy.reads.filter((key) => key.includes(B))).toEqual([]);
    expect(JSON.stringify(outcome)).not.toContain(B);
  });

  it.each([
    ["another organization's key", keysOf(B).master],
    ["a path into another organization", `${A}/../${keysOf(B).master}`],
  ])(
    "refuses a row with %s, and neither reads nor names it",
    async (_, key) => {
      const world = await recovered();
      world.row("cms-media", A, key, `photo of ${B}`);
      world.copy.reads.length = 0;
      const outcome = await world.verify();
      expect(outcome.failures).toEqual([
        {
          bucket: "cms-media",
          file: `sha256:${sha(key).slice(0, 16)}`,
          problem: "outside the organization",
        },
      ]);
      expect(world.copy.reads.filter((read) => read.includes(B))).toEqual([]);
      expect(fileReport(outcome).join("\n")).not.toContain(B);
    },
  );

  it("refuses a file that the manifest gives to another organization", async () => {
    const world = await recovered();
    const { receipt } = keysOf(A);

    await world.rewriteManifest((manifest) => ({
      ...manifest,
      files: manifest.files.map((file) =>
        file.key === receipt ? { ...file, tenantId: B } : file,
      ),
    }));

    await expect(world.verify()).resolves.toMatchObject({
      failures: [{ file: receipt, problem: "outside the organization" }],
    });
  });

  it("never prints a file name that a person chose", async () => {
    const world = await recovered();
    const { logo } = keysOf(A);
    world.copy.held.delete(`files/email-assets/${logo}`);
    const report = fileReport(await world.verify()).join("\n");
    expect(report).toContain(`sha256:${sha(logo).slice(0, 16)}: missing`);
    expect(report).not.toContain("Jane");
  });

  it("counts a deleted image that is already gone, and fails when it is there with other bytes", async () => {
    const world = await recovered();
    const key = `${A}/${sha("deleted")}`;
    world.row("cms-media", A, key, "deleted", "leaving");
    await expect(world.verify()).resolves.toMatchObject({
      failures: [],
      leaving: 1,
    });
    await world.rewriteManifest((manifest) => ({
      ...manifest,
      files: [
        ...manifest.files,
        {
          bucket: "cms-media",
          key,
          tenantId: A,
          bytes: 7,
          sha256: sha("deleted"),
          contentType: "image/png",
          metadata: null,
          proof: "row",
        },
      ],
    }));
    world.copy.held.set(`files/cms-media/${key}`, "changed");
    await expect(world.verify()).resolves.toMatchObject({
      failures: [{ file: key, problem: "other bytes" }],
    });
  });

  it("does not look for a purged image", async () => {
    const world = await recovered();
    world.row("cms-media", A, `${A}/${sha("gone")}`, "gone", "purged");
    await expect(world.verify()).resolves.toMatchObject({
      failures: [],
      leaving: 0,
    });
  });

  it("stops without a manifest, or with a damaged one", async () => {
    const world = await recovered();
    const latest = await readLatestManifest(world.copy.store);
    assert.isNotNull(latest);
    world.copy.held.set(latest.key, "{}");
    await expect(world.verify()).rejects.toThrow("does not match its digest");
    world.copy.held.delete(LATEST_KEY);
    await expect(world.verify()).rejects.toThrow("holds no manifest");
  });

  it("matches an organization id written in capitals and still catches missing files", async () => {
    const world = await recovered();
    const { master, receipt } = keysOf(A);
    world.copy.held.delete(`files/cms-media/${master}`);
    world.copy.held.delete(`files/gift-files/${receipt}`);

    const outcome = await world.verify(A.toUpperCase());

    expect(outcome.kinds).toEqual([
      { bucket: "cms-media", label: "Media", expected: 2, verified: 1 },
      { bucket: "gift-files", label: "Receipts", expected: 1, verified: 0 },
      {
        bucket: "private-files",
        label: "Private files",
        expected: 1,
        verified: 1,
      },
      {
        bucket: "email-assets",
        label: "Email images",
        expected: 1,
        verified: 1,
      },
    ]);
    expect(outcome.failures).toEqual([
      { bucket: "cms-media", file: master, problem: "missing" },
      { bucket: "gift-files", file: receipt, problem: "missing" },
    ]);
  });

  it("does not silently skip an email-assets listing key with an uppercase tenant segment", async () => {
    const world = await recovered();
    const upperLogo = `email-assets/${A.toUpperCase()}/draft/Jane Donor.png`;
    world.primary("email-assets").held.set(upperLogo, `upper logo of ${A}`);

    const outcome = await world.verify(A);

    expect(outcome.kinds).toContainEqual({
      bucket: "email-assets",
      label: "Email images",
      expected: 2,
      verified: 1,
    });
    expect(outcome.failures).toEqual([
      {
        bucket: "email-assets",
        file: `sha256:${sha(upperLogo).slice(0, 16)}`,
        problem: "not in the manifest",
      },
    ]);
  });
});
