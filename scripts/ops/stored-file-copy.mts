import os from "node:os";
import { parseArgs } from "node:util";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { runCheck } from "./stored-file-copy/check.mts";
import { runCopy } from "./stored-file-copy/copy.mts";
import { STORED_FILE_KINDS } from "./stored-file-copy/kinds.mts";
import { runRestore } from "./stored-file-copy/restore.mts";
import { connectSnapshotSource } from "./stored-file-copy/snapshot.mts";
import {
  assertNoOutsideProxy,
  createS3Store,
  loopbackEndpoint,
} from "./stored-file-copy/store.mts";
import { createTargetStore } from "./stored-file-copy/target.mts";

const USAGE = `Usage: bun scripts/ops/stored-file-copy.mts <copy|check|restore> [options]

copy     --database-url-env NAME, --source-*, --copy-*, [--apply]
check    --database-url-env NAME, --copy-*, [--bytes]
restore  --database-url-env NAME, --target-*, --copy-*, [--apply]

Each of source and copy is an S3 endpoint on this machine:
  --<store>-endpoint URL    --<store>-region NAME (us-east-1)
  --<store>-key-id-env NAME --<store>-key-env NAME
The second store also takes --copy-bucket NAME.
The target is the Supabase project that lost files, on this machine. restore
reads the same project's database, to leave out what was purged since:
  --target-url URL          --target-service-key-env NAME
Options that end in -env name a variable that holds the value.
Without --apply, copy and restore write nothing and say what they would do.`;

const text = { type: "string" } as const;
const flag = { type: "boolean", default: false } as const;

const storeOptions = {
  copy: {
    "copy-endpoint": text,
    "copy-region": text,
    "copy-key-id-env": text,
    "copy-key-env": text,
    "copy-bucket": text,
  },
  source: {
    "source-endpoint": text,
    "source-region": text,
    "source-key-id-env": text,
    "source-key-env": text,
  },
  target: {
    "target-url": text,
    "target-service-key-env": text,
  },
};

const COMMANDS = {
  copy: {
    "database-url-env": text,
    ...storeOptions.source,
    ...storeOptions.copy,
    apply: flag,
  },
  check: { "database-url-env": text, ...storeOptions.copy, bytes: flag },
  restore: {
    "database-url-env": text,
    ...storeOptions.target,
    ...storeOptions.copy,
    apply: flag,
  },
};

const isCommand = (value: string | undefined): value is keyof typeof COMMANDS =>
  value !== undefined && Object.hasOwn(COMMANDS, value);

function readOptions(argv: string[], env: NodeJS.ProcessEnv) {
  const [command, ...rest] = argv;

  if (!isCommand(command)) {
    throw new Error(USAGE);
  }

  const { tokens } = parseArgs({
    args: rest,
    options: COMMANDS[command],
    strict: true,
    tokens: true,
  });

  const given = new Map<string, string | undefined>(
    tokens.flatMap((token) =>
      token.kind === "option" ? [[token.name, token.value]] : [],
    ),
  );

  const optional = (name: string) => given.get(name) || undefined;

  const required = (name: string) => {
    const value = optional(name);

    if (value === undefined) {
      throw new Error(`--${name} is missing.\n\n${USAGE}`);
    }

    return value;
  };

  const fromEnv = (name: string) => {
    const variable = required(name);
    const value = env[variable];

    if (!value) {
      throw new Error(`--${name} names ${variable}, which is not set.`);
    }

    return value;
  };

  const storage = (side: "source" | "copy") => {
    const settings = {
      endpoint: loopbackEndpoint(
        `--${side}-endpoint`,
        required(`${side}-endpoint`),
      ),
      region: optional(`${side}-region`) ?? "us-east-1",
      accessKeyId: fromEnv(`${side}-key-id-env`),
      secretAccessKey: fromEnv(`${side}-key-env`),
    };

    return {
      endpoint: settings.endpoint,
      open: (bucket: string) => createS3Store({ ...settings, bucket }),
    };
  };

  return {
    command,
    apply: given.has("apply"),
    bytes: given.has("bytes"),
    required,
    fromEnv,
    storage,
  };
}

function openBuckets<Store extends object>(open: (bucket: string) => Store) {
  const stores = new Map<string, Store>();

  for (const { bucket, action } of STORED_FILE_KINDS) {
    if (action === "copy") {
      stores.set(bucket, open(bucket));
    }
  }

  return (bucket: string) => {
    const store = stores.get(bucket);

    if (store === undefined) {
      throw new Error(`The manifest names ${bucket}, which is not copied.`);
    }

    return store;
  };
}

const listed = (title: string, lines: readonly string[]) =>
  lines.length > 0 ? [title, ...lines.map((line) => `- ${line}`)] : [];

export async function runCli(
  argv: string[],
  {
    env = process.env,
    log = console.log,
    signal,
  }: {
    env?: NodeJS.ProcessEnv;
    log?: (text: string) => void;
    signal?: AbortSignal;
  } = {},
) {
  const options = readOptions(argv, env);
  assertNoOutsideProxy(env);
  const copyStorage = options.storage("copy");
  const copyBucket = options.required("copy-bucket");

  if (STORED_FILE_KINDS.some((kind) => kind.bucket === copyBucket)) {
    throw new Error(
      `--copy-bucket must not be Core's own bucket ${copyBucket}.`,
    );
  }

  const databaseUrl = options.fromEnv("database-url-env");

  const sourceStorage =
    options.command === "copy" ? options.storage("source") : null;

  const session = new AbortController();

  const source = await connectSnapshotSource(databaseUrl, () => {
    session.abort(
      new Error("The database connection was lost, so this copy stops."),
    );
  });

  try {
    const copy = copyStorage.open(copyBucket);

    if (options.command === "restore") {
      const url = loopbackEndpoint(
        "--target-url",
        options.required("target-url"),
      );

      const serviceKey = options.fromEnv("target-service-key-env");

      const target = openBuckets((bucket) =>
        createTargetStore({ url, serviceKey, bucket }),
      );

      const outcome = await runRestore({
        source,
        copy,
        target,
        apply: options.apply,
        signal,
      });

      log(
        [
          "# Restore of stored files",
          `Manifest: ${outcome.manifestKey}, complete to ${outcome.completeTo}`,
          `${outcome.applied ? "Restored" : "Would restore"}: ${outcome.restored}`,
          `${outcome.applied ? "Repaired" : "Would repair"} the metadata of: ${outcome.repaired}`,
          `Already there with the same bytes and metadata: ${outcome.present}`,
          `Purged since the manifest and left out: ${outcome.purged}`,
          ...listed("Failures:", outcome.failures),
        ].join("\n"),
      );

      return outcome.failures.length > 0 ? 1 : 0;
    }

    if (sourceStorage === null) {
      const outcome = await runCheck({
        source,
        copy,
        copyBucketInSource: copyBucket,
        bytes: options.bytes,
        signal,
      });

      log(
        [
          "# Check of the second copy",
          `Manifest: ${outcome.manifestKey}, complete to ${outcome.completeTo}`,
          `Compared with the database at ${outcome.checkedAt}`,
          `Files: ${outcome.files}, ${outcome.bytesRead ? "every byte read" : "sizes only"}`,
          ...listed("Notes:", outcome.notes),
          ...listed("Failures:", outcome.failures),
        ].join("\n"),
      );

      return outcome.failures.length > 0 ? 1 : 0;
    }

    const outcome = await runCopy({
      source,
      primary: openBuckets(sourceStorage.open),
      copy,
      copyBucketInSource:
        sourceStorage.endpoint === copyStorage.endpoint
          ? copyBucket
          : undefined,
      apply: options.apply,
      signal: AbortSignal.any([session.signal, ...(signal ? [signal] : [])]),
    });

    const left = STORED_FILE_KINDS.filter(
      (kind) => kind.action === "leave out",
    ).map(
      ({ bucket, reason }) =>
        `${bucket}, ${outcome.leftOut.get(bucket) ?? 0} files: ${reason}`,
    );

    log(
      [
        "# Copy of stored files to the second store",
        `Database snapshot: ${outcome.completeTo}`,
        `${outcome.applied ? "Copied" : "Would copy"}: ${outcome.copied}`,
        `Already proved and still held: ${outcome.unchanged}`,
        `${outcome.applied ? "Removed" : "Would remove"} after a purge: ${outcome.removed}`,
        ...listed("Left out:", left),
        ...listed("Notes:", outcome.notes),
        ...listed("Needs attention:", outcome.alarms),
        ...listed("Failures:", outcome.failures),
        outcome.manifestKey === null
          ? "No manifest written."
          : `Manifest: ${outcome.manifestKey}, complete to ${outcome.completeTo}`,
      ].join("\n"),
    );

    return outcome.failures.length + outcome.alarms.length > 0 ? 1 : 0;
  } finally {
    await source.close().catch(() => undefined);
  }
}

if (invokedDirectly(import.meta.url)) {
  const interruption = new AbortController();
  const received: number[] = [];

  const interrupt = (name: "SIGINT" | "SIGTERM") => {
    received.push(os.constants.signals[name]);

    if (received.length > 1) {
      process.exit(128 + os.constants.signals[name]);
    }

    interruption.abort(new Error(`Interrupted by ${name}.`));
  };

  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  let exitCode = 1;

  try {
    exitCode = await runCli(process.argv.slice(2), {
      signal: interruption.signal,
    });
  } catch (error) {
    console.error(
      `stored-file-copy: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const [signalNumber] = received;

  process.exitCode = signalNumber === undefined ? exitCode : 128 + signalNumber;
}
