import {
  STORED_FILE_KINDS,
  assertBucketsListed,
  copiedKinds,
} from "./kinds.mts";
import {
  FILES_PREFIX,
  copyKeyOf,
  idOf,
  nameOf,
  readLatestManifest,
  sha256Of,
  writeManifest,
} from "./manifest.mts";
import type { ManifestFile } from "./manifest.mts";
import { planCopy } from "./plan.mts";
import type { WantedFile } from "./plan.mts";
import type { SnapshotSource } from "./snapshot.mts";
import type { FileStore } from "./store.mts";
import { eachFile } from "./work.mts";

type CopiedFile =
  | { entry: ManifestFile }
  | { problem: string; unreadable?: true };

const MISSING = "it is missing in the primary";

const isProven = (file: WantedFile, bytes: Uint8Array) =>
  (file.bytes === null || file.bytes === bytes.byteLength) &&
  (file.sha256 === null || file.sha256 === sha256Of(bytes));

async function copyFile(
  file: WantedFile,
  primary: FileStore,
  copy: FileStore,
  alreadyHeld: boolean,
): Promise<CopiedFile> {
  const copyKey = copyKeyOf(file);
  const { metadata } = file;

  if (metadata === undefined) {
    return { problem: MISSING };
  }

  const entryOf = (stored: { bytes: Uint8Array; contentType: string }) => ({
    entry: {
      bucket: file.bucket,
      key: file.key,
      tenantId: file.tenantId,
      bytes: stored.bytes.byteLength,
      sha256: sha256Of(stored.bytes),
      contentType: stored.contentType,
      metadata,
      proof: file.proof,
    },
  });

  if (alreadyHeld && file.sha256 !== null) {
    const stored = await copy.read(copyKey);

    if (
      stored !== null &&
      stored !== "unreadable" &&
      isProven(file, stored.bytes)
    ) {
      return entryOf(stored);
    }
  }

  const original = await primary.read(file.key);

  if (original === null) {
    return { problem: MISSING };
  }

  if (original === "unreadable") {
    return {
      problem: "the primary records it and cannot read its bytes",
      unreadable: true,
    };
  }

  if (!isProven(file, original.bytes)) {
    return {
      problem:
        "its bytes in the primary do not match the recorded size or digest",
    };
  }

  await copy.write(copyKey, original.bytes, original.contentType);
  const stored = await copy.read(copyKey);

  return stored !== null &&
    stored !== "unreadable" &&
    sha256Of(stored.bytes) === sha256Of(original.bytes)
    ? entryOf(original)
    : { problem: "the second store did not keep it as written" };
}

const problemOf = (file: WantedFile, problem: string) =>
  `${nameOf(file)}: ${problem}${file.earlier && file.whenMissing === "alarm" ? ", and the second store lost it; the manifest names it until it is back or its purge is recorded" : ""}`;

const byId = (a: ManifestFile, b: ManifestFile) => (idOf(a) < idOf(b) ? -1 : 1);

export async function runCopy({
  source,
  primary,
  copy,
  copyBucketInSource,
  apply,
  signal,
}: {
  source: SnapshotSource;
  primary: (bucket: string) => FileStore;
  copy: FileStore;
  copyBucketInSource?: string;
  apply: boolean;
  signal?: AbortSignal;
}) {
  signal?.throwIfAborted();

  if (apply && !(await source.lock())) {
    throw new Error("Another copy from this database is running.");
  }

  const latest = await readLatestManifest(copy);
  const snapshot = await source.snapshot();
  assertBucketsListed(snapshot.buckets, copyBucketInSource);

  if (latest && latest.manifest.completeTo > snapshot.takenAt) {
    throw new Error(
      `The newest manifest is complete to ${latest.manifest.completeTo}, which is later than this database's clock.`,
    );
  }

  const listings = new Map<string, Map<string, number>>();

  for (const kind of copiedKinds()) {
    if (kind.basis === "listing") {
      const listing = await primary(kind.bucket).list("");
      const temporary = kind.temporaryPrefix;

      listings.set(
        kind.bucket,
        new Map(
          [...listing].filter(
            ([key]) => temporary === undefined || !key.startsWith(temporary),
          ),
        ),
      );
    }
  }

  const held = await copy.list(FILES_PREFIX);

  const plan = planCopy({
    snapshot,
    listings,
    previous: latest?.manifest ?? null,
    held,
  });

  const failures = [...plan.failures];
  const alarms = [...plan.alarms];
  const notes: string[] = [];
  const files = [...plan.keep];
  const report = { fail: failures, alarm: alarms, note: notes };

  const outcome = {
    applied: apply,
    completeTo: snapshot.takenAt,
    copied: plan.fetch.length,
    unchanged: plan.keep.length,
    removed: plan.remove.length,
    leftOut: snapshot.leftOut,
    manifestKey: null,
    failures,
    alarms,
    notes,
  };

  if (!apply) {
    const missing = plan.fetch.filter(
      (file) => !snapshot.objects.get(file.bucket)?.has(file.key),
    );

    for (const file of missing) {
      report[file.whenMissing].push(problemOf(file, MISSING));
    }

    return { ...outcome, copied: plan.fetch.length - missing.length };
  }

  let copied = 0;

  await eachFile(plan.fetch, signal, async (file) => {
    const result = await copyFile(
      file,
      primary(file.bucket),
      copy,
      held.get(copyKeyOf(file)) === file.bytes,
    );

    if ("entry" in result) {
      files.push(result.entry);
      copied += 1;

      return;
    }

    const kind = result.unreadable && !file.earlier ? "fail" : file.whenMissing;

    report[kind].push(problemOf(file, result.problem));

    if (file.earlier) {
      files.push(file.earlier);
    }
  });

  if (failures.length > 0) {
    return { ...outcome, copied, removed: 0 };
  }

  const manifestKey = await writeManifest(
    copy,
    {
      version: 1,
      completeTo: snapshot.takenAt,
      previous: latest?.key ?? null,
      copied: copiedKinds().map(({ bucket, basis }) => ({ bucket, basis })),
      leftOut: STORED_FILE_KINDS.filter(
        (kind) => kind.action === "leave out",
      ).map(({ bucket, reason }) => ({ bucket, reason })),
      files: files.toSorted(byId),
    },
    async () => {
      signal?.throwIfAborted();

      if (!(await source.stillLocked())) {
        throw new Error(
          "The database connection that holds the lock was lost, so this copy stops without a manifest.",
        );
      }
    },
  );

  await eachFile(plan.remove, signal, (id) =>
    copy.remove(`${FILES_PREFIX}${id}`),
  );

  return { ...outcome, copied, manifestKey };
}
