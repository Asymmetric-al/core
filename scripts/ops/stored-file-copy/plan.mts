import { copiedKinds } from "./kinds.mts";
import type { CopiedKind } from "./kinds.mts";
import { FILES_PREFIX, copyKeyOf, idOf, nameOf } from "./manifest.mts";
import type { Manifest, ManifestFile } from "./manifest.mts";
import { sameMetadata } from "./metadata.mts";
import type { CustomMetadata } from "./metadata.mts";
import type { FileRow, Snapshot } from "./snapshot.mts";

export interface WantedFile {
  bucket: string;
  key: string;
  tenantId: string;
  bytes: number | null;
  sha256: string | null;
  proof: ManifestFile["proof"];
  whenMissing: "fail" | "alarm" | "note";
  earlier?: ManifestFile;
  metadata?: CustomMetadata;
}

const RANK = { purged: 0, leaving: 1, needed: 2 };

function mergeRows(kind: CopiedKind, rows: FileRow[], failures: string[]) {
  const merged = new Map<string, FileRow>();
  const disputed = new Set<string>();

  for (const row of rows) {
    const seen = merged.get(row.key);

    if (!seen) {
      merged.set(row.key, row);
      continue;
    }

    const [strong, weak] =
      RANK[row.state] > RANK[seen.state] ? [row, seen] : [seen, row];

    if (weak.state === "purged") {
      merged.set(row.key, strong);
      continue;
    }

    if (
      (weak.bytes !== null &&
        strong.bytes !== null &&
        weak.bytes !== strong.bytes) ||
      (weak.sha256 !== null &&
        strong.sha256 !== null &&
        weak.sha256 !== strong.sha256)
    ) {
      disputed.add(row.key);
      failures.push(
        `${nameOf({ ...row, bucket: kind.bucket })}: two rows disagree about its size or digest`,
      );
    }

    merged.set(row.key, {
      ...strong,
      bytes: strong.bytes ?? weak.bytes,
      sha256: strong.sha256 ?? weak.sha256,
    });
  }

  return { merged, disputed };
}

export function wantedFiles(snapshot: Snapshot) {
  const failures: string[] = [];
  const wanted = new Map<string, WantedFile>();
  const purged = new Set<string>();
  const refused = new Set<string>();

  for (const kind of copiedKinds()) {
    if (kind.basis === "listing") {
      continue;
    }

    const rows = snapshot.rows.get(kind.bucket) ?? [];

    const { merged, disputed } = mergeRows(kind, rows, failures);

    for (const row of merged.values()) {
      const file = { bucket: kind.bucket, key: row.key };

      if (disputed.has(row.key)) {
        refused.add(idOf(file));
        continue;
      }

      if (row.state === "purged") {
        purged.add(idOf(file));
        continue;
      }

      wanted.set(idOf(file), {
        ...file,
        tenantId: row.tenantId,
        bytes: row.bytes,
        sha256: row.sha256,
        proof: row.sha256 === null ? "row without digest" : "row",
        whenMissing: row.state === "needed" ? "fail" : "note",
      });
    }
  }

  return { wanted, purged, refused, failures };
}

const matches = (wanted: WantedFile, file: ManifestFile) =>
  (wanted.bytes === null || wanted.bytes === file.bytes) &&
  (wanted.sha256 === null || wanted.sha256 === file.sha256);

export function planCopy({
  snapshot,
  listings,
  previous,
  held,
}: {
  snapshot: Snapshot;
  listings: Map<string, Map<string, number>>;
  previous: Manifest | null;
  held: Map<string, number>;
}) {
  const { wanted, purged, refused, failures } = wantedFiles(snapshot);
  const alarms: string[] = [];
  const keep: ManifestFile[] = [];
  const fetch: WantedFile[] = [];

  const before = new Map(
    (previous?.files ?? []).map((file) => [idOf(file), file]),
  );

  const metadataOf = (file: { bucket: string; key: string }) =>
    snapshot.objects.get(file.bucket)?.get(file.key);

  for (const kind of copiedKinds()) {
    if (kind.basis === "rows") {
      continue;
    }

    const listing = listings.get(kind.bucket) ?? new Map<string, number>();

    for (const key of snapshot.objects.get(kind.bucket)?.keys() ?? []) {
      if (!listing.has(key)) {
        failures.push(
          `${nameOf({ bucket: kind.bucket, key, tenantId: kind.organizationOf(key) })}: the database records it and the bucket's listing lacks it`,
        );
      }
    }

    for (const [key, bytes] of listing) {
      if (metadataOf({ bucket: kind.bucket, key }) === undefined) {
        continue;
      }

      const file = {
        bucket: kind.bucket,
        key,
        tenantId: kind.organizationOf(key),
      };

      wanted.set(idOf(file), {
        ...file,
        bytes,
        sha256: null,
        proof: "listing",
        whenMissing: "fail",
      });
    }
  }

  const holds = (file: ManifestFile) =>
    held.get(copyKeyOf(file)) === file.bytes;

  for (const [id, file] of wanted) {
    const earlier = before.get(id);
    const metadata = metadataOf(file);

    if (!earlier) {
      fetch.push({ ...file, metadata });
      continue;
    }

    if (!matches(file, earlier)) {
      failures.push(
        `${nameOf(file)}: it changed since the last manifest; the second store keeps the earlier file`,
      );
      continue;
    }

    if (metadata !== undefined && !sameMetadata(metadata, earlier.metadata)) {
      failures.push(
        `${nameOf(file)}: its custom metadata changed since the last manifest, which keeps the earlier one`,
      );
      continue;
    }

    if (!holds(earlier)) {
      fetch.push({
        ...file,
        bytes: earlier.bytes,
        sha256: earlier.sha256,
        whenMissing: file.whenMissing === "fail" ? "fail" : "alarm",
        earlier,
        metadata: earlier.metadata,
      });
      continue;
    }

    keep.push({ ...earlier, proof: file.proof, onlyInCopy: undefined });

    if (file.whenMissing === "fail" && metadata === undefined) {
      alarms.push(
        `${nameOf(file)}: the primary has lost it; the second store holds it`,
      );
    }
  }

  for (const [id, file] of before) {
    if (wanted.has(id) || purged.has(id) || refused.has(id)) {
      continue;
    }

    if (holds(file)) {
      keep.push({ ...file, onlyInCopy: true });

      if (!file.onlyInCopy) {
        alarms.push(
          `${nameOf(file)}: the primary no longer names it and never recorded a purge; the second store keeps it`,
        );
      }
    } else {
      fetch.push({ ...file, whenMissing: "alarm", earlier: file });
    }
  }

  const remove = [...new Set([...before.keys(), ...idsHeld(held)])].filter(
    (id) => purged.has(id) && held.has(`${FILES_PREFIX}${id}`),
  );

  return { keep, fetch, remove, failures, alarms };
}

const idsHeld = (held: Map<string, number>) =>
  [...held.keys()].map((key) => key.slice(FILES_PREFIX.length));
