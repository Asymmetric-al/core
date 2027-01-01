import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { FileStore } from "../stored-file-copy/store.mts";
import type { JournalDatabase, Outcome } from "./database.mts";
import {
  HANDOVER,
  KINDS,
  addRecord,
  findRecord,
  firstLink,
  isIdentity,
  isMove,
  linkOver,
  matchesRecordRange,
  readGeneration,
  readHead,
  readRecords,
  removeRecordsBefore,
  requireEmptyStore,
  writeGeneration,
  writeHead,
} from "./files.mts";
import type { Generation, Head, JournalRecord, Receipt } from "./files.mts";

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

const receiptOf = ({ last, digest }: Head): Receipt => ({
  position: last,
  digest,
});

async function readKnownRecords(
  database: JournalDatabase,
  store: FileStore,
  {
    head,
    journal,
    receipt,
  }: { head: Head; journal: string; receipt?: Receipt },
) {
  const seen = (await database.proof(journal)).filter(
    ({ position }) => position >= head.first - 1,
  );

  return await readRecords(
    store,
    head,
    receipt === undefined ? seen : [receipt, ...seen],
  );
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

    await database.keepProof(id, { position: 0, digest: firstLink(id) });

    return { journal: id, startedAt: await database.now() };
  });

  const link = firstLink(journal);

  const head: Head = {
    writer: await database.identity(),
    checkpoint: null,
    first: 1,
    last: 0,
    base: link,
    digest: link,
    completeTo: startedAt,
    startedAt,
  };

  await writeGeneration(store, { journal, generation: 1 });
  await writeHead(store, head);

  return { startedAt, receipt: receiptOf(head) };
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
    const records = await readKnownRecords(database, store, {
      head,
      journal: generation.journal,
    });

    if (!(await database.verified(head, records, writer))) {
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

  const digest = linkOver(
    head.digest,
    records.filter(({ position }) => position > head.last),
  );

  const expired =
    first > head.first
      ? (await readRecords(store, head)).filter(
          ({ position }) => position < first,
        )
      : [];

  const base = linkOver(head.base, expired);

  const next: Head = {
    writer,
    checkpoint: head.checkpoint,
    first,
    last,
    base,
    digest,
    completeTo,
    startedAt: head.startedAt,
  };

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
    await writeHead(store, { ...next, checkpoint });
    await database.keepProof(generation.journal, receiptOf(next));

    await (takeOver
      ? database.ownDecisions()
      : database.confirmCheckpoint(checkpoint));
  });

  const removed =
    keepDays === undefined ? 0 : await removeRecordsBefore(store, first);

  return {
    written: last - head.last,
    removed,
    first,
    last,
    completeTo,
    receipt: receiptOf(next),
  };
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

  const records = await readKnownRecords(database, store, {
    head,
    journal: generation.journal,
  });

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

function readMoves(records: readonly JournalRecord[]) {
  const lastMove = new Map<string, JournalRecord>();
  const lastArrival = new Map<string | undefined, JournalRecord>();

  const accountOf = (move: JournalRecord) =>
    `${move.organization}/${move.subject}`;

  for (const move of records.filter(({ kind }) => isMove(kind))) {
    lastMove.set(accountOf(move), move);
    lastArrival.set(move.related, move);
  }

  const movesBefore = (record: JournalRecord) => {
    const ends = record.kind === "access_revoked";

    if (!ends && record.kind !== "login_closed") {
      return [];
    }

    const login = ends ? record.related : record.subject;

    return [...lastMove.values()].filter((move) => {
      if (ends && move.organization !== record.organization) {
        return false;
      }

      return move.kind === "account_moved"
        ? move.subject === login && (ends || move.related !== login)
        : move.subject === login || move.related === login;
    });
  };

  const contextOf = (record: JournalRecord) => {
    const login =
      record.kind === "access_revoked" ? record.related : record.subject;

    const arrival = lastArrival.get(login);

    return {
      superseded:
        isMove(record.kind) && lastMove.get(accountOf(record)) !== record,
      ...(arrival?.kind === "account_moved" &&
        arrival.subject !== login && {
          source: {
            login: arrival.subject,
            organization: arrival.organization,
          },
        }),
    };
  };

  return { contextOf, movesBefore };
}

export async function replayJournal(
  database: JournalDatabase,
  store: FileStore,
  {
    apply,
    olderBackup,
    leaveOut,
    receipt,
  }: {
    apply: boolean;
    olderBackup: boolean;
    leaveOut: readonly number[];
    receipt?: Receipt;
  },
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

  const records = await readKnownRecords(database, store, {
    head,
    journal,
    receipt,
  });

  const { contextOf, movesBefore } = readMoves(records);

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
      const found = new Map<JournalRecord, Outcome>();

      const erasureWaits = ({ kind, organization, position }: JournalRecord) =>
        kind === "organization_closed" &&
        [...found].some(
          ([earlier, { answer }]) =>
            answer === "waiting" &&
            earlier.kind === "person_erased" &&
            earlier.organization === organization &&
            earlier.position < position,
        );

      const moveWaits = (record: JournalRecord) =>
        movesBefore(record).some(
          (move) => (found.get(move)?.answer ?? "waiting") === "waiting",
        );

      const decide = async (
        record: JournalRecord,
        named: boolean,
      ): Promise<Outcome> => {
        if (erasureWaits(record) && !named) {
          return {
            answer: "waiting",
            reason: "An erasure from before this closing is not settled",
          };
        }

        if (moveWaits(record)) {
          return {
            answer: "waiting",
            reason:
              record.kind === "access_revoked"
                ? "A donor account of this login must move first, or its ended access would come back with the move"
                : "A donor account that this login held must move first, or its gifts would stop",
          };
        }

        return await database.apply(record, {
          leaveOut: named,
          ...contextOf(record),
        });
      };

      for (const record of records) {
        const named = leaveOut.includes(record.position);

        if (named && (record.kind === HANDOVER || isIdentity(record.kind))) {
          throw new Error(`Position ${record.position} can't be left out.`);
        }

        if (record.kind === HANDOVER) {
          continue;
        }

        const outcome = await decide(record, named);

        if (named && outcome.answer !== "left_out") {
          throw new Error(
            `Position ${record.position} can't be left out: this backup already holds the decision, or lacks what it was about.`,
          );
        }

        found.set(record, outcome);
      }

      for (let settled = true; settled;) {
        settled = false;

        for (const [record, { answer }] of found) {
          if (answer === "waiting") {
            const outcome = await decide(record, false);
            found.set(record, outcome);
            settled ||= outcome.answer !== "waiting";
          }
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
          found.set(record, { answer: confirmed ? "held" : "waiting" });
        }
      }

      const settled = KINDS.filter(
        (kind) =>
          (kind !== HANDOVER || confirmed) &&
          ![...found].some(
            ([record, { answer }]) =>
              record.kind === kind &&
              (answer === "waiting" || answer === "owed"),
          ),
      );

      await database.complete(settled, generation, await database.identity());
      await database.keepProof(journal, receiptOf(head));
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
