import { parseArgs } from "node:util";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { connectJournalDatabase } from "./outside-journal/database.mts";
import type { Answer } from "./outside-journal/database.mts";
import { HANDOVER, readReceipt } from "./outside-journal/files.mts";
import type { JournalRecord, Receipt } from "./outside-journal/files.mts";
import {
  expectRestore,
  replayJournal,
  resumeOriginal,
  startJournal,
  writeJournal,
} from "./outside-journal/journal.mts";
import {
  assertNoOutsideProxy,
  createS3Store,
  loopbackEndpoint,
} from "./stored-file-copy/store.mts";

const USAGE = `Usage: bun scripts/ops/outside-journal.mts <start|write|expect-restore|replay|resume-original> [options]

start           --database-url-env NAME, --store-*
write           --database-url-env NAME, --store-*, [--keep-days N] [--take-over]
expect-restore  --store-*
resume-original --database-url-env NAME, --store-* (cancelled restore, original database only)
replay          --database-url-env NAME, --store-*, --receipt RECEIPT, [--apply]
                [--older-backup] [--leave-out POSITIONS]

The store is an S3 endpoint on this machine:
  --store-endpoint URL    --store-region NAME (us-east-1)   --store-bucket NAME
  --store-key-id-env NAME --store-key-env NAME
Options that end in -env name a variable that holds the value.
Without --apply, replay changes nothing and says what it would do.
--receipt       the newest receipt that start or write printed. Take it from the log of
                that run, never from the store: it proves that the store is not an old
                copy. Only a run without --apply may go without it
--take-over     this database is the live one now, in place of the one that wrote before
--older-backup  this backup was made before the journal started
--leave-out     decisions not to apply, such as 7 or 7,12: they were the damage itself`;

const COMMANDS = [
  "start",
  "write",
  "expect-restore",
  "replay",
  "resume-original",
] as const;

const text = { type: "string" } as const;
const flag = { type: "boolean" } as const;

function readOptions(argv: string[], env: NodeJS.ProcessEnv) {
  const [name, ...args] = argv;
  const command = COMMANDS.find((known) => known === name);

  if (command === undefined) {
    throw new Error(USAGE);
  }

  const { tokens } = parseArgs({
    args,
    strict: true,
    tokens: true,
    options: {
      "store-endpoint": text,
      "store-region": text,
      "store-bucket": text,
      "store-key-id-env": text,
      "store-key-env": text,
      ...(command !== "expect-restore" && { "database-url-env": text }),
      ...(command === "write" && { "keep-days": text, "take-over": flag }),
      ...(command === "replay" && {
        apply: flag,
        "older-backup": flag,
        "leave-out": text,
        receipt: text,
      }),
    },
  });

  const given = new Map<string, string | undefined>();

  for (const token of tokens) {
    if (token.kind !== "option") {
      continue;
    }

    if (given.has(token.name)) {
      throw new Error(`--${token.name} is given more than once.\n\n${USAGE}`);
    }

    given.set(token.name, token.value);
  }

  const required = (option: string) => {
    const value = given.get(option);

    if (!value) {
      throw new Error(`--${option} is missing.\n\n${USAGE}`);
    }

    return value;
  };

  const fromEnv = (option: string) => {
    const variable = required(option);
    const value = env[variable];

    if (!value) {
      throw new Error(`--${option} names ${variable}, which is not set.`);
    }

    return value;
  };

  return { command, given, required, fromEnv };
}

function readKeepDays(value: string) {
  if (!/^[1-9]\d{0,4}$/.test(value)) {
    throw new Error("--keep-days must be a whole number of days, at least 1.");
  }

  return Number(value);
}

function readPositions(value: string) {
  const positions = value.split(",");

  if (!positions.every((position) => /^[1-9]\d{0,11}$/.test(position))) {
    throw new Error("--leave-out must be positions, such as 7 or 7,12.");
  }

  return positions.map(Number);
}

const receiptLine = ({ position, digest }: Receipt) =>
  `Receipt: ${position}:${digest}\nKeep it outside the store and the database. A replay needs the newest one.`;

const SUBJECTS: Record<JournalRecord["kind"], string | null> = {
  organization_closed: null,
  support_transferred: null,
  monthly_gift_stopped: "monthly gift",
  person_erased: "person",
  login_closed: "login",
  login_locked: "login",
  access_revoked: "membership",
  admin_ended: "membership",
  invitation_revoked: "invitation",
  operator_removed: "login",
  account_moved: "donor account of login",
  account_moved_back: "donor account of login",
};

const subjectOf = ({
  position,
  kind,
  recordedAt,
  organization,
  subject,
}: JournalRecord) =>
  kind === HANDOVER
    ? `- ${position}: restricted decision`
    : [
        `- ${position}: ${kind} of ${recordedAt}`,
        ...(organization === null ? [] : [`organization ${organization}`]),
        ...(SUBJECTS[kind] === null ? [] : [`${SUBJECTS[kind]} ${subject}`]),
      ].join(", ");

function replayReport(
  {
    completeTo,
    startedAt,
    generation,
    older,
    verified,
    outcomes,
  }: Awaited<ReturnType<typeof replayJournal>>,
  apply: boolean,
) {
  const records = (answer: Answer) =>
    [...outcomes].flatMap(([record, found]) =>
      found.answer === answer ? [{ record, reason: found.reason }] : [],
    );

  const listed = (title: string, answer: Answer) => {
    const found = records(answer);

    return [
      `${title}: ${found.length}`,
      ...found.map(({ record, reason }) =>
        reason === undefined
          ? subjectOf(record)
          : `${subjectOf(record)}. ${reason}`,
      ),
    ];
  };

  const complete =
    verified && records("waiting").length === 0 && records("owed").length === 0;

  const lines = [
    "# Replay of the outside journal",
    `Decisions: ${outcomes.size}, complete to ${completeTo}`,
    "For authorized content checks, use a separate isolated copy of the same backup. Keep readers off the recovery target.",
    `Already held: ${records("held").length}`,
    ...listed(apply ? "Applied again" : "Would apply again", "applied"),
    ...listed(
      "Ended here, but the auth server still lets the login in",
      "owed",
    ),
    ...listed(
      "The provider has not ended the subscription, because its account is disconnected or the request failed",
      "unsent",
    ),
    ...listed(apply ? "Left out" : "Would leave out", "left_out"),
    ...listed("Not in this backup, because it began later", "missing"),
    ...listed("Can't be applied yet", "waiting"),
  ];

  if (older) {
    lines.push(
      `This backup is older than the journal, which started at ${startedAt}. Decisions between the two are not in it: go through the runbook's table for them.`,
    );
  }

  if (!verified) {
    lines.push("The restored copy lacks verified coverage. Keep it offline.");
  }

  if (!complete) {
    lines.push(
      "Not complete. Settle what can't be applied yet and end the logins that the auth server still lets in, then run it again.",
    );
  } else if (apply) {
    lines.push(`Complete for generation ${generation}.`);
  } else {
    lines.push("Nothing was changed. Run it with --apply.");
  }

  return { complete, text: lines.join("\n") };
}

export async function runCli(
  argv: string[],
  {
    env = process.env,
    log = console.log,
  }: { env?: NodeJS.ProcessEnv; log?: (text: string) => void } = {},
) {
  const { command, given, required, fromEnv } = readOptions(argv, env);

  const keepDays = given.has("keep-days")
    ? readKeepDays(required("keep-days"))
    : undefined;

  const leaveOut = given.has("leave-out")
    ? readPositions(required("leave-out"))
    : [];

  const receipt = given.has("receipt")
    ? readReceipt(required("receipt"))
    : undefined;

  if (command === "replay" && given.has("apply") && receipt === undefined) {
    throw new Error(
      `--receipt is missing. Without the newest receipt an old copy of the store can't be told from the current one. Keep the target offline until you have it.\n\n${USAGE}`,
    );
  }

  assertNoOutsideProxy(env);

  const store = createS3Store({
    endpoint: loopbackEndpoint("--store-endpoint", required("store-endpoint")),
    region: given.has("store-region") ? required("store-region") : "us-east-1",
    accessKeyId: fromEnv("store-key-id-env"),
    secretAccessKey: fromEnv("store-key-env"),
    bucket: required("store-bucket"),
  });

  if (command === "expect-restore") {
    const { generation, last, completeTo } = await expectRestore(store);
    log(
      [
        `The store expects a restore. Generation: ${generation}`,
        `Decisions: ${last}, complete to ${completeTo}`,
        "No database writes to it until a replay is complete.",
      ].join("\n"),
    );

    return 0;
  }

  const database = await connectJournalDatabase(fromEnv("database-url-env"));

  try {
    if (command === "start") {
      const started = await startJournal(database, store);
      log(
        `The outside journal is on since ${started.startedAt}.\n${receiptLine(started.receipt)}`,
      );

      return 0;
    }

    if (command === "resume-original") {
      await resumeOriginal(database, store);
      log(
        "The original writer has resumed. Publishing its current checkpoint.",
      );
    }

    if (command === "write" || command === "resume-original") {
      const outcome = await writeJournal(database, store, {
        keepDays,
        takeOver: given.has("take-over"),
      });

      log(
        [
          "# Outside journal",
          `Written: ${outcome.written}`,
          ...(keepDays === undefined
            ? []
            : [`Removed after ${keepDays} days: ${outcome.removed}`]),
          `Holds positions ${outcome.first} to ${outcome.last}, complete to ${outcome.completeTo}`,
          receiptLine(outcome.receipt),
        ].join("\n"),
      );

      return 0;
    }

    const apply = given.has("apply");

    const report = replayReport(
      await replayJournal(database, store, {
        apply,
        olderBackup: given.has("older-backup"),
        leaveOut,
        receipt,
      }),
      apply,
    );

    log(report.text);

    return report.complete ? 0 : 1;
  } finally {
    await database.close().catch(() => undefined);
  }
}

if (invokedDirectly(import.meta.url)) {
  let exitCode = 1;

  try {
    exitCode = await runCli(process.argv.slice(2));
  } catch (error) {
    console.error(
      `outside-journal: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  process.exitCode = exitCode;
}
