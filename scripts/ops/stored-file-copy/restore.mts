import { setTimeout as sleep } from "node:timers/promises";

import {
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
import type { TargetStore } from "./target.mts";
import { eachFile } from "./work.mts";

const PAUSE_BEFORE_SECOND_READ = 250;

type Existing = NonNullable<Awaited<ReturnType<TargetStore["read"]>>>;

const isWhole = (existing: Existing, file: ManifestFile) =>
  existing.bytes !== null &&
  sha256Of(existing.bytes) === file.sha256 &&
  sameMetadata(existing.metadata, file.metadata);

function whyNotReplace(existing: Existing, file: ManifestFile) {
  if (existing.bytes === null && existing.size !== file.bytes) {
    return "the Storage records a file of another size under this key and cannot read it; it was not changed";
  }

  if (existing.bytes !== null && sha256Of(existing.bytes) !== file.sha256) {
    return "the Storage holds other bytes under this key; they were not changed";
  }

  if (
    existing.metadata !== null &&
    !sameMetadata(existing.metadata, file.metadata)
  ) {
    return "the Storage holds other custom metadata under this key; it was not changed";
  }

  return null;
}

export async function runRestore({
  source,
  copy,
  target,
  apply,
  signal,
}: {
  source: Pick<SnapshotSource, "snapshot">;
  copy: FileStore;
  target: (bucket: string) => TargetStore;
  apply: boolean;
  signal?: AbortSignal;
}) {
  const { key: manifestKey, manifest } = await requireLatestManifest(copy);
  const { purged } = wantedFiles(await source.snapshot());
  const files = manifest.files.filter((file) => !purged.has(idOf(file)));
  const failures: string[] = [];
  let restored = 0;
  let present = 0;
  let repaired = 0;

  for (const bucket of new Set(files.map((file) => file.bucket))) {
    await target(bucket).requireBucket();
  }

  await eachFile(files, signal, async (file) => {
    const store = target(file.bucket);
    const first = await store.read(file.key);
    let existing = first;

    if (apply && first && !isWhole(first, file)) {
      await sleep(PAUSE_BEFORE_SECOND_READ);
      existing = await store.read(file.key);
    }

    if (first && existing === null) {
      failures.push(
        `${nameOf(file)}: it was removed while this restore ran; it was not created again`,
      );

      return;
    }

    if (first?.bytes && existing?.bytes === null) {
      failures.push(
        `${nameOf(file)}: the Storage gave its bytes once and then could not; it was not changed`,
      );

      return;
    }

    const problem = existing && whyNotReplace(existing, file);

    if (problem) {
      failures.push(`${nameOf(file)}: ${problem}`);

      return;
    }

    if (existing && isWhole(existing, file)) {
      present += 1;

      return;
    }

    const onlyMetadata = existing !== null && existing.bytes !== null;

    if (apply) {
      const stored = await copy.read(copyKeyOf(file));

      if (
        stored === null ||
        stored === "unreadable" ||
        sha256Of(stored.bytes) !== file.sha256
      ) {
        failures.push(
          `${nameOf(file)}: the second store lacks it or holds other bytes`,
        );

        return;
      }

      const outcome = await store.write(file.key, {
        bytes: stored.bytes,
        contentType: file.contentType,
        metadata: file.metadata,
        replace: existing !== null,
      });

      if (outcome === "taken") {
        failures.push(
          `${nameOf(file)}: somebody created it while this restore ran; it was not overwritten`,
        );

        return;
      }

      const written = await store.read(file.key);

      if (
        !written?.bytes ||
        sha256Of(written.bytes) !== file.sha256 ||
        !sameMetadata(written.metadata, file.metadata)
      ) {
        failures.push(
          `${nameOf(file)}: the Storage did not keep it as written`,
        );

        return;
      }
    }

    if (onlyMetadata) {
      repaired += 1;
    } else {
      restored += 1;
    }
  });

  return {
    applied: apply,
    manifestKey,
    completeTo: manifest.completeTo,
    restored,
    present,
    repaired,
    purged: manifest.files.length - files.length,
    failures,
  };
}
