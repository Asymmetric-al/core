import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import {
  PAYLOAD_MIGRATIONS_DIR,
  SUPABASE_MIGRATIONS_DIR,
  listSourceMigrations,
} from "../migration-heads.mjs";
import { KNOWN_PROJECT_REFS } from "./database-target.mjs";
import { ReleaseStopError } from "./release-environment.mjs";

export const QUALIFICATION_CHECKS = Object.freeze([
  "schema_fingerprint",
  "restore_rehearsal",
  "core_journey",
  "payload_qualification",
]);

const COMMIT = /^[0-9a-f]{40}$/;

const EVIDENCE =
  /^https:\/\/github\.com\/Asymmetric-al\/core\/(?:(?:issues|pull)\/\d+(?:#issuecomment-\d+)?|actions\/runs\/\d+)$/;

function stop(message) {
  throw new ReleaseStopError(message);
}

function runGit(root) {
  return (args) => {
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf-8",
      shell: false,
    });

    if (result.error || result.status !== 0) {
      stop(`git ${args[0]} failed; the source commit is not known.`);
    }

    return result.stdout.trim();
  };
}

function describeMigrations(root, directory, pattern, names) {
  const hash = createHash("sha256");

  const files = readdirSync(path.join(root, directory))
    .filter((file) => pattern.test(file))
    .sort();

  if (files.length === 0 || files.length !== names.length) {
    stop(`${directory} does not hold one file for each migration.`);
  }

  for (const file of files) {
    const content = readFileSync(path.join(root, directory, file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }

  return {
    head: [...names].sort().at(-1),
    count: files.length,
    sha256: hash.digest("hex"),
  };
}

export function readArtifacts({ root, git = runGit(root) }) {
  const commit = git(["rev-parse", "HEAD"]);

  if (!COMMIT.test(commit)) {
    stop("The source commit is not known.");
  }

  const changed = git([
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ".",
    ":(exclude)supabase/.temp",
  ]);

  if (changed !== "") {
    stop(
      "The checkout has uncommitted or untracked files; the bootstrap runs only from the rehearsed commit.",
    );
  }

  const source = listSourceMigrations({ root });

  return {
    commit,
    supabase: describeMigrations(
      root,
      SUPABASE_MIGRATIONS_DIR,
      /^\d{14}_.+\.sql$/,
      source.supabase,
    ),
    payload: describeMigrations(
      root,
      PAYLOAD_MIGRATIONS_DIR,
      /^\d{8}_\d{6}_[A-Za-z0-9_]+\.ts$/,
      source.payload,
    ),
  };
}

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function assertKeys(value, keys, where) {
  if (
    !isObject(value) ||
    Object.keys(value).sort().join(",") !== [...keys].sort().join(",")
  ) {
    stop(
      `The rehearsal record's ${where} must hold exactly ${keys.join(", ")}.`,
    );
  }
}

export function readRehearsalRecord(file) {
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    return stop(
      `The rehearsal record cannot be read (${error instanceof SyntaxError ? "not JSON" : (error?.code ?? "error")}).`,
    );
  }
}

export function assertRehearsal({ record, artifacts, replayDigest }) {
  assertKeys(
    record,
    [
      "version",
      "projectRef",
      "artifacts",
      "replayFingerprint",
      "qualification",
    ],
    "top level",
  );

  if (record.version !== 1) {
    stop("The rehearsal record has an unknown version.");
  }

  if (record.projectRef !== KNOWN_PROJECT_REFS.preview) {
    stop("The rehearsal did not run on the disposable preview project.");
  }

  assertKeys(record.artifacts, ["commit", "supabase", "payload"], "artifacts");

  if (record.artifacts.commit !== artifacts.commit) {
    stop("The rehearsal ran from another commit.");
  }

  for (const ledger of ["supabase", "payload"]) {
    const keys = ["head", "count", "sha256"];
    assertKeys(record.artifacts[ledger], keys, `${ledger} artifacts`);

    if (
      keys.some(
        (key) => record.artifacts[ledger][key] !== artifacts[ledger][key],
      )
    ) {
      stop(`The rehearsal ran other ${ledger} migrations.`);
    }
  }

  if (!replayDigest || record.replayFingerprint !== replayDigest) {
    stop("The rehearsal was compared with another replay fingerprint.");
  }

  if (!isObject(record.qualification)) {
    stop("The rehearsal record has no qualification.");
  }

  for (const check of QUALIFICATION_CHECKS) {
    const entry = record.qualification[check];

    if (
      !isObject(entry) ||
      entry.result !== "passed" ||
      !EVIDENCE.test(entry.evidence ?? "")
    ) {
      stop(
        `The rehearsal record does not show ${check} as passed with a link to its evidence in Asymmetric-al/core.`,
      );
    }
  }

  assertKeys(record.qualification, QUALIFICATION_CHECKS, "qualification");
}
