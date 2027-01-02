import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { LOCKED_DOCUMENTS_SLUG } from "../../../../apps/admin/src/cms/document-locks";
import { editingAnswer } from "../../../../apps/admin/src/cms/editor-calls";
import {
  DOCUMENT_NAMES,
  heldByAnother,
  noLongerHere,
} from "../../../../apps/admin/src/cms/stale-document";
import {
  editedDocuments,
  editingCalls,
  KINDS,
  nothingPublished,
  stillPublishing,
} from "./support/editing-calls";

import type { CmsStack, Person } from "./cms-harness";
import type { EditedKind } from "./support/editing-calls";

const tenant = randomUUID();
const site = randomUUID();

const BATCHES = 6;
const AT_ONCE = 5;
const BULK_ROUNDS = 12;
const IN_THE_LIST = 10;

const PATIENT = { timeout: 20_000 };

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

type Find = CmsStack["payload"]["db"]["find"];

type Call = () => ReturnType<CmsStack["restAs"]>;

test.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
  expect(ADMIN_URL).not.toBe("");
});

describe.skipIf(!ADMIN_URL)("Taking over while the other person works", () => {
  let s: CmsStack;
  let ana: Person;
  let ben: Person;
  let gate: Client;

  const make = editedDocuments(() => s, { site, tenant });

  const {
    ask,
    changesAll,
    deletes,
    deletesAll,
    leaves,
    locksOf,
    saves,
    seenBy,
    takeOver,
    types,
  } = editingCalls(() => s);

  beforeAll(async () => {
    s = await bootCmsStack();
    ana = { ...(await s.person(tenant)), selectedWebsite: site };
    ben = { ...(await s.person(tenant)), selectedWebsite: site };
    await s.site(tenant, site);
    gate = new Client({ connectionString: ADMIN_URL });
    await gate.connect();
  }, 120_000);

  beforeEach(() => {
    vi.stubGlobal("fetch", nothingPublished);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await gate?.end();
    await s?.cleanup();
  });

  function stopAfterReading(which: (args: Parameters<Find>[0]) => boolean) {
    const { db } = s.payload;
    const find = db.find.bind(db);
    const reached = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    let isArmed = true;

    vi.spyOn(db, "find").mockImplementation(async (args) => {
      const found = await find(args);

      if (isArmed && args.collection === LOCKED_DOCUMENTS_SLUG && which(args)) {
        isArmed = false;
        reached.resolve(undefined);
        await released.promise;
      }

      return found;
    });

    return {
      goOn: () => released.resolve(undefined),
      reached: reached.promise,
    };
  }

  it.each(KINDS)(
    "hands a %s document over although a typing check is under way",
    async (kind) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      const mine = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ben, kind, id);

      const check = stopAfterReading(
        ({ where }) => Object.keys(where ?? {}).length === 0,
      );

      const typing = types(ana, kind, id, tab);
      await check.reached;
      const taken = await takeOver(ben, kind, id, shown, mine);
      check.goOn();
      await typing;

      expect(taken.status, JSON.stringify(taken.json)).toBe(200);
      const held = await locksOf(id);
      expect(held.map(({ holder }) => holder)).toEqual([ben.id]);
      const now = await seenBy(ben, kind, id, mine);
      expect(now).toMatchObject({ holder: ben.id, state: "mine" });
      await expect(seenBy(ana, kind, id, tab)).resolves.toMatchObject({
        holder: ben.id,
        state: "another",
      });
      await expect(saves(ana, kind, id, shown, tab)).resolves.toMatchObject({
        status: 423,
      });
      await expect(saves(ben, kind, id, now, mine)).resolves.toMatchObject({
        status: 200,
      });
    },
  );

  const lockWaits = async () => {
    const { rows } = await s.admin.query<{ waiting: number }>(
      `select count(*)::int as waiting from pg_stat_activity
       where datname=current_database() and wait_event_type='Lock'`,
    );

    return rows[0]?.waiting;
  };

  const untilLockWait = async (signal: AbortSignal) => {
    while (!signal.aborted && (await lockWaits()) === 0) {
      await pause(20);
    }
  };

  const checksTheLock = ({ req, sort }: Parameters<Find>[0]) =>
    !req && sort === "-updatedAt";

  async function beginBefore(
    which: Parameters<typeof stopAfterReading>[0],
    act: Call,
    handOver: Call,
  ) {
    const reading = stopAfterReading(which);
    const acting = act();
    await reading.reached;
    const taking = handOver();
    const over = new AbortController();
    await Promise.race([taking, untilLockWait(over.signal)]);
    over.abort();
    reading.goOn();

    return await Promise.all([acting, taking]);
  }

  async function beginDuring(kind: EditedKind, act: Call, handOver: Call) {
    await gate.query("begin");
    await gate.query(`lock table cms.${kind} in exclusive mode`);

    try {
      const taking = handOver();
      await expect.poll(lockWaits, PATIENT).toBe(1);
      const acting = act();
      await expect.poll(lockWaits, PATIENT).toBe(2);
      await gate.query("rollback");

      return await Promise.all([acting, taking]);
    } finally {
      await gate.query("rollback");
    }
  }

  it.each(
    KINDS.flatMap((kind) => [
      [kind, "just before"] as const,
      [kind, "during"] as const,
    ]),
  )(
    "refuses a save of a %s document that arrives %s the handover",
    async (kind, when) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      const mine = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ben, kind, id);
      const save = async () => await saves(ana, kind, id, shown, tab);
      const handOver = async () => await takeOver(ben, kind, id, shown, mine);

      const [saved, taken] = await (when === "during"
        ? beginDuring(kind, save, handOver)
        : beginBefore(checksTheLock, save, handOver));

      expect(taken).toMatchObject({ status: 200 });
      expect(saved).toMatchObject({
        status: 423,
        json: { errors: [{ message: heldByAnother(DOCUMENT_NAMES[kind]) }] },
      });
      expect((await locksOf(id)).map(({ holder }) => holder)).toEqual([ben.id]);
      const now = await seenBy(ben, kind, id, mine);
      expect(now).toMatchObject({ savedAt: shown.savedAt, state: "mine" });
      await expect(saves(ben, kind, id, now, mine)).resolves.toMatchObject({
        status: 200,
      });
    },
  );

  const LISTED = ["navigation", "media", "forms"] as const;

  it.each(
    LISTED.flatMap((kind) => [
      [kind, "just before"] as const,
      [kind, "during"] as const,
    ]),
  )(
    "refuses a bulk edit of a %s document that arrives %s the handover",
    async (kind, when) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      const mine = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ben, kind, id);
      const change = async () => await changesAll(ana, kind, [id]);
      const handOver = async () => await takeOver(ben, kind, id, shown, mine);

      const [changed, taken] = await (when === "during"
        ? beginDuring(kind, change, handOver)
        : beginBefore(checksTheLock, change, handOver));

      expect(taken).toMatchObject({ status: 200 });
      expect(changed).toMatchObject({
        status: 400,
        json: { docs: [], errors: [{ id }] },
      });
      expect((await locksOf(id)).map(({ holder }) => holder)).toEqual([ben.id]);
      const now = await seenBy(ben, kind, id, mine);
      expect(now).toMatchObject({ savedAt: shown.savedAt, state: "mine" });
      await expect(saves(ben, kind, id, now, mine)).resolves.toMatchObject({
        status: 200,
      });
    },
  );

  it.each(["media", "forms"] as const)(
    "stores nothing of a bulk edit in a %s document that was handed over",
    async (kind) => {
      const handedOver: string[] = [];

      for (let round = 0; round < BULK_ROUNDS; round += 1) {
        const listed = await Promise.all(
          Array.from({ length: IN_THE_LIST }, async () => await make[kind]()),
        );

        const ids = listed.map(({ id }) => id);
        const id = ids[round % IN_THE_LIST] ?? "";
        const tab = randomUUID();
        const mine = randomUUID();
        await types(ana, kind, id, tab);
        const shown = await seenBy(ben, kind, id);
        const changing = changesAll(ana, kind, ids);
        await pause(round * 5);
        const taken = await takeOver(ben, kind, id, shown, mine);
        await changing;

        if (taken.status === 200) {
          const now = editingAnswer.parse(taken.json);
          const { state } = await seenBy(ben, kind, id, mine);
          const saved = await saves(ben, kind, id, now, mine);
          handedOver.push(`${state} ${saved.status}`);
        }
      }

      expect(handedOver).toEqual(handedOver.map(() => "mine 200"));
    },
    120_000,
  );

  it("keeps a menu from another person's Delete after my own bulk edit of it is refused", async () => {
    const { id } = await make.navigation();
    await types(ana, "navigation", id, randomUUID());
    const held = (await locksOf(id)).map((lock) => lock.id);

    await expect(changesAll(ana, "navigation", [id])).resolves.toMatchObject({
      status: 400,
    });
    expect((await locksOf(id)).map((lock) => lock.id)).toEqual(held);
    await expect(deletes(ben, "navigation", id)).resolves.toMatchObject({
      status: 423,
    });
  });

  const DELETES = [
    ["pages", "Delete", 423],
    ["pages", "bulk Delete", 400],
    ["navigation", "Delete", 423],
    ["navigation", "bulk Delete", 400],
  ] as const;

  const removes = async (
    person: Person,
    kind: EditedKind,
    id: string,
    how: (typeof DELETES)[number][1],
  ) =>
    how === "Delete"
      ? await deletes(person, kind, id)
      : await deletesAll(person, kind, [id]);

  it.each(DELETES)(
    "keeps a %s document from another person's %s after my own bulk Delete of it is refused",
    async (kind, how, status) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ana, kind, id, tab);

      vi.stubGlobal("fetch", stillPublishing);
      await expect(deletesAll(ana, kind, [id])).resolves.toMatchObject({
        status: 400,
        json: { docs: [], errors: [{ id }] },
      });
      vi.stubGlobal("fetch", nothingPublished);

      await expect(removes(ben, kind, id, how)).resolves.toMatchObject({
        status,
      });
      await expect(saves(ana, kind, id, shown, tab)).resolves.toMatchObject({
        status: 200,
      });
    },
  );

  it.each(DELETES)(
    "still lets me delete a %s document with a %s while my other tab edits it",
    async (kind, how) => {
      const { id } = await make[kind]();
      await types(ana, kind, id, randomUUID());
      await expect(seenBy(ana, kind, id)).resolves.toMatchObject({
        state: "another_tab",
      });

      await expect(removes(ana, kind, id, how)).resolves.toMatchObject({
        status: 200,
      });
      await expect(ask(ana, kind, id)).resolves.toMatchObject({ status: 404 });
    },
  );

  const DELETED = ["pages", "navigation", "forms"] as const;

  it.each(DELETED)(
    "never hands over a %s document that is being deleted",
    async (kind) => {
      const { id } = await make[kind]();
      await types(ana, kind, id, randomUUID());
      const shown = await seenBy(ben, kind, id);

      const [deleted, taken] = await beginBefore(
        checksTheLock,
        async () => await deletes(ana, kind, id),
        async () => await takeOver(ben, kind, id, shown),
      );

      expect([deleted.status, taken.status]).toEqual([200, 409]);
      await expect(ask(ben, kind, id)).resolves.toMatchObject({ status: 404 });
    },
  );

  it.each(DELETED)(
    "refuses a Delete of a %s document that arrives during the handover",
    async (kind) => {
      const { id } = await make[kind]();
      const mine = randomUUID();
      await types(ana, kind, id, randomUUID());
      const shown = await seenBy(ben, kind, id);

      const [deleted, taken] = await beginDuring(
        kind,
        async () => await deletes(ana, kind, id),
        async () => await takeOver(ben, kind, id, shown, mine),
      );

      expect([deleted.status, taken.status]).toEqual([423, 200]);
      const now = await seenBy(ben, kind, id, mine);
      expect(now).toMatchObject({ holder: ben.id, state: "mine" });
      await expect(saves(ben, kind, id, now, mine)).resolves.toMatchObject({
        status: 200,
      });
    },
  );

  it.each(DELETED)(
    "leaves a %s document that was just handed over out of a bulk Delete",
    async (kind) => {
      const { id } = await make[kind]();
      const mine = randomUUID();
      await types(ana, kind, id, randomUUID());
      const shown = await seenBy(ben, kind, id);

      const [deleted, taken] = await beginBefore(
        checksTheLock,
        async () => await deletesAll(ana, kind, [id]),
        async () => await takeOver(ben, kind, id, shown, mine),
      );

      expect(taken).toMatchObject({ status: 200 });
      expect(deleted).toMatchObject({
        status: 400,
        json: { docs: [], errors: [{ id }] },
      });
      expect((await locksOf(id)).map(({ holder }) => holder)).toEqual([ben.id]);
      const now = await seenBy(ben, kind, id, mine);
      expect(now).toMatchObject({ holder: ben.id, state: "mine" });
      await expect(saves(ben, kind, id, now, mine)).resolves.toMatchObject({
        status: 200,
      });
    },
  );

  const goneAnswer = (kind: EditedKind) => ({
    status: 404,
    json: { errors: [{ message: noLongerHere(DOCUMENT_NAMES[kind]) }] },
  });

  it.each(DELETED)(
    "answers a save of a %s document that is being deleted",
    async (kind) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ana, kind, id, tab);

      const answers = await beginBefore(
        checksTheLock,
        async () => await deletes(ana, kind, id),
        async () => await saves(ana, kind, id, shown, tab),
      );

      expect(answers).toMatchObject([{ status: 200 }, goneAnswer(kind)]);
    },
  );

  it.each(DELETED)(
    "answers a second Delete of a %s document that is being deleted",
    async (kind) => {
      const { id } = await make[kind]();
      const remove = async () => await deletes(ana, kind, id);
      const answers = await beginBefore(checksTheLock, remove, remove);

      expect(answers).toMatchObject([{ status: 200 }, goneAnswer(kind)]);
    },
  );

  it.each(
    KINDS.flatMap((kind) => [
      [kind, "just before", 409, "nobody"] as const,
      [kind, "during", 200, "mine"] as const,
    ]),
  )(
    "keeps the answer to a handover of a %s document true when the other person leaves %s it",
    async (kind, when, status, state) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      const mine = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ben, kind, id);
      const leave = async () => await leaves(ana, kind, id, tab, 2);
      const handOver = async () => await takeOver(ben, kind, id, shown, mine);

      const [left, taken] = await (when === "during"
        ? beginDuring(kind, leave, handOver)
        : beginBefore(
            ({ where }) => Object.keys(where ?? {}).length > 0,
            leave,
            handOver,
          ));

      expect(left).toMatchObject({ status: 200 });
      expect(taken).toMatchObject({ status });
      await expect(seenBy(ben, kind, id, mine)).resolves.toMatchObject({
        state,
      });
    },
  );

  it.each(["pages", "forms"] as const)(
    "never gives a %s document back while the other person types on",
    async (kind) => {
      async function round() {
        const { id } = await make[kind]();
        const tab = randomUUID();
        const mine = randomUUID();
        await types(ana, kind, id, tab);
        const work = new AbortController();

        const typing = (async () => {
          while (!work.signal.aborted) {
            await types(ana, kind, id, tab);
          }
        })();

        await pause(Math.random() * 100);
        const shown = await seenBy(ben, kind, id);
        const { status } = await takeOver(ben, kind, id, shown, mine);
        await pause(50);
        work.abort();
        await typing;
        const { state } = await seenBy(ben, kind, id, mine);

        return `${status} ${state}`;
      }

      const rounds: string[] = [];

      for (let batch = 0; batch < BATCHES; batch += 1) {
        rounds.push(
          ...(await Promise.all(Array.from({ length: AT_ONCE }, round))),
        );
      }

      expect(rounds).toEqual(
        Array.from({ length: BATCHES * AT_ONCE }, () => "200 mine"),
      );
    },
    120_000,
  );
});
