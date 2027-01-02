import { z } from "zod";

import { copiedKinds } from "../stored-file-copy/kinds.mts";
import type { CopiedKind } from "../stored-file-copy/kinds.mts";
import {
  copyKeyOf,
  idOf,
  requireLatestManifest,
  sha256Of,
} from "../stored-file-copy/manifest.mts";
import type { ManifestFile } from "../stored-file-copy/manifest.mts";
import { sameMetadata } from "../stored-file-copy/metadata.mts";
import { wantedFiles } from "../stored-file-copy/plan.mts";
import type { WantedFile } from "../stored-file-copy/plan.mts";
import type {
  Snapshot,
  SnapshotSource,
} from "../stored-file-copy/snapshot.mts";
import type { FileStore } from "../stored-file-copy/store.mts";
import { eachFile } from "../stored-file-copy/work.mts";

import type { Database } from "./database.mts";

const LABELS = new Map([
  ["cms-media", "Media"],
  ["gift-files", "Receipts"],
  ["private-files", "Private files"],
  ["email-assets", "Email images"],
]);

const MADE_BY_CORE =
  /^[0-9a-f-]{36}\/[0-9a-f-]{36,64}(?:\/[0-9a-f-]{36})?(?:-w\d+)?(?:\.pdf)?$/u;

type Problem =
  | "missing"
  | "unreadable"
  | "another size"
  | "other bytes"
  | "other custom metadata"
  | "not in the manifest"
  | "the manifest disagrees with the database"
  | "two rows disagree about it"
  | "outside the organization";

export interface FileFailure {
  bucket: string;
  file: string;
  problem: Problem;
}

const organizationOf = (kind: CopiedKind, key: string) =>
  (kind.basis === "listing"
    ? kind.organizationOf(key)
    : key.split("/")[0]
  )?.toLowerCase();

const isInside = (kind: CopiedKind, key: string, organization: string) =>
  organizationOf(kind, key) === organization &&
  key.split("/").every((part) => !["", ".", ".."].includes(part));

const nameInReport = (key: string, organization: string) =>
  key.startsWith(`${organization}/`) && MADE_BY_CORE.test(key)
    ? key
    : `sha256:${sha256Of(new TextEncoder().encode(key)).slice(0, 16)}`;

function ofOrganization(snapshot: Snapshot, organization: string): Snapshot {
  const tenantId = organization.toLowerCase();

  return {
    ...snapshot,
    rows: new Map(
      [...snapshot.rows].map(([bucket, rows]) => [
        bucket,
        rows.filter((row) => row.tenantId.toLowerCase() === tenantId),
      ]),
    ),
  };
}

function listedFiles(kind: CopiedKind, snapshot: Snapshot, tenantId: string) {
  if (kind.basis === "rows") {
    return [];
  }

  return [...(snapshot.objects.get(kind.bucket)?.keys() ?? [])].flatMap(
    (key): WantedFile[] =>
      organizationOf(kind, key) === tenantId
        ? [
            {
              bucket: kind.bucket,
              key,
              tenantId,
              bytes: null,
              sha256: null,
              proof: "listing",
              whenMissing: "fail",
            },
          ]
        : [],
  );
}

function problemOfRecord(
  file: WantedFile,
  entry: ManifestFile,
  snapshot: Snapshot,
): Problem | null {
  if (entry.tenantId.toLowerCase() !== file.tenantId.toLowerCase()) {
    return "outside the organization";
  }

  if (
    (file.bytes !== null && file.bytes !== entry.bytes) ||
    (file.sha256 !== null && file.sha256 !== entry.sha256)
  ) {
    return "the manifest disagrees with the database";
  }

  const metadata = snapshot.objects.get(file.bucket)?.get(file.key);

  return metadata !== undefined && !sameMetadata(metadata, entry.metadata)
    ? "other custom metadata"
    : null;
}

async function problemOfBytes(
  copy: Pick<FileStore, "read">,
  entry: ManifestFile,
): Promise<Problem | null> {
  const stored = await copy.read(copyKeyOf(entry));

  if (stored === null) {
    return "missing";
  }

  if (stored === "unreadable") {
    return "unreadable";
  }

  if (stored.bytes.byteLength !== entry.bytes) {
    return "another size";
  }

  return sha256Of(stored.bytes) === entry.sha256 ? null : "other bytes";
}

export async function receiptsWithoutFile(
  copy: Pick<Database, "rows">,
  organization: string,
) {
  const [found] = await copy.rows(
    z.object({ receipts: z.number() }),
    `SELECT count(*)::int AS receipts FROM public.gift_receipt_facts AS f
      WHERE f.tenant_id = $1
        AND NOT EXISTS (SELECT 1 FROM public.gift_receipt_files AS r
                         WHERE r.tenant_id = f.tenant_id AND r.facts_id = f.id
                           AND r.status = 'ready')`,
    [organization.toLowerCase()],
  );

  return found?.receipts ?? 0;
}

export async function verifyOrganizationFiles({
  organization,
  source,
  copy,
}: {
  organization: string;
  source: Pick<SnapshotSource, "snapshot">;
  copy: Pick<FileStore, "read">;
}) {
  const tenantId = organization.toLowerCase();
  const { key: manifestKey, manifest } = await requireLatestManifest(copy);
  const snapshot = ofOrganization(await source.snapshot(), tenantId);
  const { wanted, refused } = wantedFiles(snapshot);
  const entries = new Map(manifest.files.map((file) => [idOf(file), file]));
  const failures: FileFailure[] = [];
  const kinds = [];
  let leaving = 0;

  for (const kind of copiedKinds()) {
    const { bucket } = kind;

    const files = [
      ...[...wanted.values()].filter((file) => file.bucket === bucket),
      ...listedFiles(kind, snapshot, tenantId),
    ];

    const disputed = new Set(
      (snapshot.rows.get(bucket) ?? [])
        .map(({ key }) => key)
        .filter((key) => refused.has(idOf({ bucket, key }))),
    );

    const fail = (key: string, problem: Problem) =>
      failures.push({ bucket, file: nameInReport(key, tenantId), problem });

    for (const key of disputed) {
      fail(key, "two rows disagree about it");
    }

    let verified = 0;
    let gone = 0;

    await eachFile(files, undefined, async (file) => {
      if (!isInside(kind, file.key, tenantId)) {
        fail(file.key, "outside the organization");

        return;
      }

      const entry = entries.get(idOf(file));

      const problem = entry
        ? (problemOfRecord(file, entry, snapshot) ??
          (await problemOfBytes(copy, entry)))
        : "not in the manifest";

      if (problem === null) {
        verified += 1;
      } else if (
        file.whenMissing === "note" &&
        (problem === "missing" || problem === "not in the manifest")
      ) {
        gone += 1;
      } else {
        fail(file.key, problem);
      }
    });

    leaving += gone;
    kinds.push({
      bucket,
      label: LABELS.get(bucket) ?? "Files",
      expected: files.length + disputed.size - gone,
      verified,
    });
  }

  return {
    manifestKey,
    completeTo: manifest.completeTo,
    checkedAt: snapshot.takenAt,
    kinds,
    leaving,
    failures: failures.toSorted((a, b) =>
      `${a.bucket}/${a.file}` < `${b.bucket}/${b.file}` ? -1 : 1,
    ),
  };
}

export const fileReport = ({
  manifestKey,
  completeTo,
  checkedAt,
  kinds,
  leaving,
  failures,
}: Awaited<ReturnType<typeof verifyOrganizationFiles>>) => [
  `Manifest: ${manifestKey}, complete to ${completeTo}`,
  `Compared with the database copy at ${checkedAt}`,
  ...kinds.map(
    ({ bucket, label, expected, verified }) =>
      `${label} (${bucket}): ${verified} of ${expected} verified`,
  ),
  `Deleted images whose files are already gone: ${leaving}`,
  `Failures: ${failures.length}`,
  ...failures.map(
    ({ bucket, file, problem }) => `- ${bucket}, ${file}: ${problem}`,
  ),
];
