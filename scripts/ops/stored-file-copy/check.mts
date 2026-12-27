import { assertBucketsListed, copiedKinds } from "./kinds.mts";
import {
  FILES_PREFIX,
  copyKeyOf,
  idOf,
  nameOf,
  requireLatestManifest,
  sha256Of,
} from "./manifest.mts";
import type { ManifestFile } from "./manifest.mts";
import { sameMetadata } from "./metadata.mts";
import { wantedFiles } from "./plan.mts";
import type { SnapshotSource } from "./snapshot.mts";
import type { FileStore } from "./store.mts";
import { eachFile } from "./work.mts";

export async function runCheck({
  source,
  copy,
  copyBucketInSource,
  bytes,
  signal,
}: {
  source: Pick<SnapshotSource, "snapshot">;
  copy: FileStore;
  copyBucketInSource?: string;
  bytes: boolean;
  signal?: AbortSignal;
}) {
  const { key: manifestKey, manifest } = await requireLatestManifest(copy);
  const snapshot = await source.snapshot();
  assertBucketsListed(snapshot.buckets, copyBucketInSource);
  const held = await copy.list(FILES_PREFIX);
  const { wanted, purged, failures } = wantedFiles(snapshot);
  const notes: string[] = [];
  const files = new Map(manifest.files.map((file) => [idOf(file), file]));

  const listed: ManifestFile[] = [];

  for (const [id, file] of files) {
    if (held.get(copyKeyOf(file)) === file.bytes) {
      listed.push(file);
    } else {
      failures.push(
        `${nameOf(file)}: the second store lacks it or holds another size`,
      );
    }

    const metadata = snapshot.objects.get(file.bucket)?.get(file.key);

    if (metadata !== undefined && !sameMetadata(metadata, file.metadata)) {
      failures.push(
        `${nameOf(file)}: its custom metadata in the primary is not what the manifest holds`,
      );
    }

    if (purged.has(id)) {
      notes.push(
        `${nameOf(file)}: purged in the primary; the next copy removes it`,
      );
    }
  }

  for (const [id, row] of wanted) {
    const file = files.get(id);

    if (!file) {
      (row.whenMissing === "fail" ? failures : notes).push(
        `${nameOf(row)}: a row names it and the manifest does not`,
      );
    } else if (
      (row.bytes !== null && row.bytes !== file.bytes) ||
      (row.sha256 !== null && row.sha256 !== file.sha256)
    ) {
      failures.push(
        `${nameOf(file)}: the row and the manifest disagree about its size or digest`,
      );
    }
  }

  for (const kind of copiedKinds()) {
    if (kind.basis === "rows") {
      continue;
    }

    for (const key of snapshot.objects.get(kind.bucket)?.keys() ?? []) {
      const file = {
        bucket: kind.bucket,
        key,
        tenantId: kind.organizationOf(key),
      };

      if (!files.has(idOf(file))) {
        failures.push(
          `${nameOf(file)}: the database records it and the manifest does not`,
        );
      }
    }
  }

  if (bytes) {
    await eachFile(listed, signal, async (file) => {
      const stored = await copy.read(copyKeyOf(file));

      if (stored === null) {
        failures.push(
          `${nameOf(file)}: it disappeared from the second store during this check`,
        );
      } else if (stored === "unreadable") {
        failures.push(
          `${nameOf(file)}: the second store records it and cannot read its bytes`,
        );
      } else if (sha256Of(stored.bytes) !== file.sha256) {
        failures.push(
          `${nameOf(file)}: its bytes in the second store do not match the manifest`,
        );
      }
    });
  }

  return {
    manifestKey,
    completeTo: manifest.completeTo,
    checkedAt: snapshot.takenAt,
    files: files.size,
    bytesRead: bytes,
    failures,
    notes,
  };
}
