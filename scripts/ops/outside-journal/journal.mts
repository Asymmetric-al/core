import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { FileStore } from "../stored-file-copy/store.mts";
import type { Answer, JournalDatabase } from "./database.mts";
import {
  KINDS,
  addRecord,
  findRecord,
  readGeneration,
  readHead,
  readRecords,
  removeRecordsBefore,
  requireEmptyStore,
  writeGeneration,
  writeHead,
} from "./files.mts";
import type { Generation, Head, JournalRecord } from "./files.mts";

const LACKS_DECISIONS =
  "The store holds decisions that this database lacks. Either this database was restored from a backup, or another database wrote to the store. Find out which before you run anything else: the runbook has the steps for both.";

const STILL_WRITTEN =
  "Another database still writes to it. Stop that one, then run replay again.";

async function readKinds(database: JournalDatabase, { journal }: Generation) {
  const kinds = await database.kinds();

  if (kinds.some((held) => held.journal !== journal)) {
    throw new Error(
      "This database belongs to another journal. This is not its store, or the journal was started over after this backup.",
    );
  }

  return kinds;
}

async function requireUnchanged(
  store: FileStore,
  { head, generation }: { head: Head; generation: Generation },
  advice: string,
) {
  if (
    !isDeepStrictEqual(await readHead(store), head) ||
    !isDeepStrictEqual(await readGeneration(store), generation)
  ) {
    throw new Error(`The store changed during this run. ${advice}`);
  }
}

export async function startJournal(
  database: JournalDatabase,
  store: FileStore,
) {
  await requireEmptyStore(store);

  const { journal, startedAt } = await database.inTransaction(async () => {
    const id = await database.turnOn(randomUUID(), 1);
    const kinds = await database.kinds();

    if (
      (await database.lastPosition()) > 0 ||
      kinds.some(({ generation }) => generation !== 1)
    ) {
      throw new Error(
        "This database already belongs to a journal. Its two tables must be empty before it can start another.",
      );
    }

    return { journal: id, startedAt: await database.now() };
  });

  await writeGeneration(store, { journal, generation: 1 });
  await writeHead(store, {
    writer: await database.identity(),
    first: 1,
    last: 0,
    completeTo: startedAt,
    startedAt,
  });

  return { startedAt };
}

export async function writeJournal(
  database: JournalDatabase,
  store: FileStore,
  { keepDays, takeOver }: { keepDays?: number; takeOver: boolean },
) {
  const generation = await readGeneration(store);
  const head = await readHead(store);
  const kinds = await readKinds(database, generation);
  const writer = await database.identity();

  if (kinds.length === 0) {
    throw new Error(
      "The journal is off in this database, but the store holds one. After a restore, run replay.",
    );
  }

  if (writer !== head.writer && !takeOver) {
    throw new Error(
      "Another database writes to this store. Find out which of the two is the live one before you run anything else. If it is this one, complete its replay and run write --take-over.",
    );
  }

  const behind = KINDS.filter(
    (kind) =>
      !kinds.some(
        (held) =>
          held.kind === kind && held.generation === generation.generation,
      ),
  );

  if (behind.length > 0) {
    throw new Error(
      `This database has not applied generation ${generation.generation} of the journal for: ${behind.join(", ")}. Run replay first.`,
    );
  }

  if (
    (await database.heldUpTo(head.last)) !== head.last ||
    (await findRecord(store, (await database.lastPosition()) + 1)) !== null
  ) {
    throw new Error(LACKS_DECISIONS);
  }

  const completeTo = await database.now();
  await database.giveNextPositions();
  const from = Math.max(head.first, head.last);
  const records = await database.recordsAfter(from - 1);

  for (const [index, record] of records.entries()) {
    if (record.position !== from + index) {
      throw new Error(`Position ${from + index} is missing here.`);
    }

    await addRecord(store, record);
  }

  const last = from - 1 + records.length;

  const first =
    keepDays === undefined
      ? head.first
      : Math.max(head.first, await database.firstWithin(keepDays, last));

  await requireUnchanged(store, { head, generation }, "Run write again.");

  await writeHead(store, {
    writer,
    first,
    last,
    completeTo,
    startedAt: head.startedAt,
  });

  const removed =
    keepDays === undefined ? 0 : await removeRecordsBefore(store, first);

  return { written: last - head.last, removed, first, last, completeTo };
}

export async function expectRestore(store: FileStore) {
  const { last, completeTo } = await readHead(store);
  const { journal, generation } = await readGeneration(store);
  const next = generation + 1;
  await writeGeneration(store, { journal, generation: next });

  return { generation: next, last, completeTo };
}

export async function replayJournal(
  database: JournalDatabase,
  store: FileStore,
  {
    apply,
    olderBackup,
    leaveOut,
  }: { apply: boolean; olderBackup: boolean; leaveOut: readonly number[] },
) {
  const expected = await readGeneration(store);
  const { journal, generation } = expected;
  const head = await readHead(store);
  const kinds = await readKinds(database, expected);

  if (kinds.length === 0 && !olderBackup) {
    throw new Error(
      `The journal is off in this database. If it is a backup from before ${head.startedAt}, when the journal started, run replay with --older-backup. If not, it is the wrong database.`,
    );
  }

  if (kinds.some((held) => held.generation > generation)) {
    throw new Error(
      `This database already answers for a later generation than ${generation}, so this is not its store.`,
    );
  }

  if (
    apply &&
    KINDS.every((kind) =>
      kinds.some(
        (held) => held.kind === kind && held.generation === generation,
      ),
    )
  ) {
    throw new Error(
      `This database is complete for generation ${generation}. After a restore, run expect-restore first.`,
    );
  }

  if ((await database.heldUpTo(head.first - 1)) !== head.first - 1) {
    throw new Error(
      `This backup is older than the journal reaches: decisions before position ${head.first} have expired and are not in the backup. Go through the runbook's table by hand.`,
    );
  }

  const records = await readRecords(store, head);

  const unknown = leaveOut.find((position) =>
    records.every((record) => record.position !== position),
  );

  if (unknown !== undefined) {
    throw new Error(`The store holds no decision at position ${unknown}.`);
  }

  const outcomes = await database.inTransaction(
    async () => {
      if (kinds.length === 0) {
        await database.turnOn(journal, 0);
      }

      await database.takePositionsBack(head.first);
      const found = new Map<JournalRecord, Answer>();

      for (const record of records) {
        const named = leaveOut.includes(record.position);
        const answer = await database.apply(record, named);

        if (named && answer !== "left_out") {
          throw new Error(
            `Position ${record.position} can't be left out: this backup already holds the decision, or lacks what it was about.`,
          );
        }

        found.set(record, answer);
      }

      for (const [record, answer] of found) {
        if (answer === "waiting") {
          found.set(record, await database.apply(record, false));
        }
      }

      const settled = KINDS.filter(
        (kind) =>
          ![...found].some(
            ([record, answer]) => record.kind === kind && answer === "waiting",
          ),
      );

      await database.complete(settled, generation);

      await requireUnchanged(
        store,
        { head, generation: expected },
        STILL_WRITTEN,
      );

      const next = (records.at(-1)?.position ?? head.last) + 1;

      if ((await findRecord(store, next)) !== null) {
        throw new Error(`The store changed during this run. ${STILL_WRITTEN}`);
      }

      return found;
    },
    apply ? "COMMIT" : "ROLLBACK",
  );

  return {
    generation,
    completeTo: head.completeTo,
    startedAt: head.startedAt,
    older: kinds.length === 0 || kinds.some((held) => held.generation === 0),
    outcomes,
  };
}
