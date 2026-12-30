import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { FileStore } from "../stored-file-copy/store.mts";
import type { Answer, JournalDatabase } from "./database.mts";
import {
  HANDOVER,
  KINDS,
  addRecord,
  findRecord,
  matchesRecordRange,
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

  if (
    kinds.length > 0 &&
    KINDS.some((kind) => !kinds.some((held) => held.kind === kind))
  ) {
    throw new Error(
      "This backup lacks coverage for all decisions. Keep it offline.",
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
    const existing = await database.kinds();

    if (existing.length > 0 && existing.length !== KINDS.length) {
      throw new Error("The existing journal lacks coverage. Keep it offline.");
    }

    const id = await database.turnOn(randomUUID(), 1);
    const kinds = await database.kinds();

    if (
      (await database.lastPosition()) > 0 ||
      kinds.some(({ generation }) => generation !== 1)
    ) {
      throw new Error(
        "This database already belongs to a journal. Keep the existing evidence and check the store.",
      );
    }

    return { journal: id, startedAt: await database.now() };
  });

  await writeGeneration(store, { journal, generation: 1 });
  await writeHead(store, {
    writer: await database.identity(),
    checkpoint: null,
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
      `This database has not applied generation ${generation.generation} of the journal for: ${behind.map((kind) => (kind === HANDOVER ? "restricted decisions" : kind)).join(", ")}. Run replay first.`,
    );
  }

  if (
    (await database.heldUpTo(head.last)) !== head.last ||
    (await findRecord(store, (await database.lastPosition()) + 1)) !== null
  ) {
    throw new Error(LACKS_DECISIONS);
  }

  async function requireVerifiedCopy() {
    if (
      !(await database.verified(head, await readRecords(store, head), writer))
    ) {
      throw new Error(
        "The restored copy does not match the last verified checkpoint. Keep it offline.",
      );
    }
  }

  if (takeOver) {
    await requireVerifiedCopy();
  }

  const completeTo = await database.now();
  await database.giveNextPositions();
  const from = Math.max(head.first, head.last);
  const records = await database.recordsAfter(from - 1);

  if (
    takeOver &&
    records.some(
      (record) => record.kind === HANDOVER && record.position > head.last,
    )
  ) {
    throw new Error("The target changed after replay. Keep it offline.");
  }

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

  const checkpoint = takeOver
    ? head.checkpoint
    : await database.inTransaction(async () => {
        await requireUnchanged(store, { head, generation }, "Run write again.");
        await database.confirmCheckpoint(head.checkpoint);

        return await database.stageCheckpoint();
      });

  await database.inTransaction(async () => {
    if (takeOver) {
      await database.lockSources();
      await requireVerifiedCopy();
    }

    await requireUnchanged(store, { head, generation }, "Run write again.");
    await writeHead(store, {
      writer,
      checkpoint,
      first,
      last,
      completeTo,
      startedAt: head.startedAt,
    });

    if (!takeOver) {
      await database.confirmCheckpoint(checkpoint);
    }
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

export async function resumeOriginal(
  database: JournalDatabase,
  store: FileStore,
) {
  const generation = await readGeneration(store);
  const head = await readHead(store);
  const kinds = await readKinds(database, generation);
  const held = kinds.find(({ kind }) => kind === HANDOVER);

  if (
    (await database.identity()) !== head.writer ||
    !held ||
    held.generation <= 0 ||
    held.generation >= generation.generation ||
    kinds.some(
      (entry) =>
        entry.kind !== HANDOVER && entry.generation !== generation.generation,
    )
  ) {
    throw new Error(
      "Only the original writer can resume after replay settles the closures and stops. Keep restored copies offline.",
    );
  }

  const records = await readRecords(store, head);
  const next = { ...generation, generation: generation.generation + 1 };

  await database.inTransaction(async () => {
    await database.lockSources();
    const storedThrough = records.at(-1)?.position ?? head.last;
    const local = await database.recordsAfter(head.first - 1);
    const retained = local.filter(({ position }) => position <= storedThrough);

    if (
      (await database.heldUpTo(storedThrough)) !== storedThrough ||
      records.length !== storedThrough - head.first + 1 ||
      !isDeepStrictEqual(
        records,
        retained.map((record) => ({ version: 1, ...record })),
      )
    ) {
      throw new Error(LACKS_DECISIONS);
    }

    await database.requeueUnpublishedTransfers(storedThrough);
    await database.giveNextPositions();

    if (!(await database.hasOriginalCut(head))) {
      throw new Error(
        "Cannot confirm the original checkpoint and containment. Keep the database offline.",
      );
    }

    await database.complete(KINDS, next.generation, null);
    await requireUnchanged(store, { head, generation }, STILL_WRITTEN);

    if (!isDeepStrictEqual(await readRecords(store, head), records)) {
      throw new Error(STILL_WRITTEN);
    }

    await writeGeneration(store, next);
    await requireUnchanged(store, { head, generation: next }, STILL_WRITTEN);
  });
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

  const { outcomes, verified } = await database.inTransaction(
    async () => {
      if (kinds.length === 0) {
        await database.turnOn(journal, 0);
      }

      if (kinds.length > 0 && (await database.identity()) === head.writer) {
        const local = await database.recordsAfter(head.first - 1);
        const numbered = new Map(local.map((item) => [item.position, item]));

        for (const record of records) {
          const held = numbered.get(record.position);

          if (
            held &&
            record.kind !== HANDOVER &&
            !isDeepStrictEqual(record, { version: 1, ...held })
          ) {
            throw new Error(LACKS_DECISIONS);
          }
        }
      }

      await database.takePositionsBack(head.first);
      const found = new Map<JournalRecord, Answer>();

      for (const record of records) {
        const named = leaveOut.includes(record.position);

        if (record.kind === HANDOVER) {
          if (named) {
            throw new Error(`Position ${record.position} can't be left out.`);
          }

          continue;
        }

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

      await requireUnchanged(
        store,
        { head, generation: expected },
        STILL_WRITTEN,
      );

      const next = (records.at(-1)?.position ?? head.last) + 1;

      if ((await findRecord(store, next)) !== null) {
        throw new Error(`The store changed during this run. ${STILL_WRITTEN}`);
      }

      await database.lockSources();
      await database.confirmCheckpoint(head.checkpoint);
      const confirmed = await database.verified(head, records);

      for (const record of records) {
        if (record.kind === HANDOVER) {
          found.set(record, confirmed ? "held" : "waiting");
        }
      }

      const settled = KINDS.filter(
        (kind) =>
          (kind !== HANDOVER || confirmed) &&
          ![...found].some(
            ([record, answer]) => record.kind === kind && answer === "waiting",
          ),
      );

      await database.complete(settled, generation, await database.identity());
      await requireUnchanged(
        store,
        { head, generation: expected },
        STILL_WRITTEN,
      );

      if (!(await matchesRecordRange(store, head.first, next))) {
        throw new Error(`The store changed during this run. ${STILL_WRITTEN}`);
      }

      return { outcomes: found, verified: confirmed };
    },
    apply ? "COMMIT" : "ROLLBACK",
  );

  return {
    generation,
    completeTo: head.completeTo,
    startedAt: head.startedAt,
    older: kinds.length === 0 || kinds.some((held) => held.generation === 0),
    outcomes,
    verified,
  };
}
