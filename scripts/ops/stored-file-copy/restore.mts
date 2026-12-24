import {
  copyKeyOf,
  nameOf,
  requireLatestManifest,
  sha256Of,
} from "./manifest.mts";
import type { FileStore } from "./store.mts";
import { eachFile } from "./work.mts";

export async function runRestore({
  copy,
  target,
  apply,
  signal,
}: {
  copy: FileStore;
  target: (bucket: string) => FileStore;
  apply: boolean;
  signal?: AbortSignal;
}) {
  const { key: manifestKey, manifest } = await requireLatestManifest(copy);
  const failures: string[] = [];
  let restored = 0;
  let present = 0;

  for (const bucket of new Set(manifest.files.map((file) => file.bucket))) {
    await target(bucket).list("-");
  }

  await eachFile(manifest.files, signal, async (file) => {
    const store = target(file.bucket);
    const existing = await store.read(file.key);

    if (existing) {
      if (sha256Of(existing.bytes) === file.sha256) {
        present += 1;
      } else {
        failures.push(
          `${nameOf(file)}: the Storage holds other bytes under this key; they were not changed`,
        );
      }

      return;
    }

    if (!apply) {
      restored += 1;

      return;
    }

    const stored = await copy.read(copyKeyOf(file));

    if (!stored || sha256Of(stored.bytes) !== file.sha256) {
      failures.push(
        `${nameOf(file)}: the second store lacks it or holds other bytes`,
      );

      return;
    }

    await store.write(file.key, stored.bytes, file.contentType);
    const written = await store.read(file.key);

    if (written && sha256Of(written.bytes) === file.sha256) {
      restored += 1;
    } else {
      failures.push(`${nameOf(file)}: the Storage did not keep it as written`);
    }
  });

  return {
    applied: apply,
    manifestKey,
    completeTo: manifest.completeTo,
    restored,
    present,
    failures,
  };
}
