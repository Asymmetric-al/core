import { isDeepStrictEqual } from "node:util";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { turnOn } from "../issue-2557/harness";
import {
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  preparing,
  recordOf,
  RESULTS,
  REVERSALS,
} from "../issue-2586/stored-reversals";
import { importedBy } from "./correction-world";
import { connectOwner, correcting, peopleOf, text } from "./people-owner";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const KYIV = text("Kyiv");
const BERLIN = text("Berlin");
const HAMBURG = text("Hamburg");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2594: the migrate job supplies the admin database URL for two sessions",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2594 staff write while an import is taken back",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const job = new pg.Client({ connectionString: ADMIN_URL });
    const staff = new pg.Client({ connectionString: ADMIN_URL });
    const clients = [db, job, staff];
    const worlds: RealWorld[] = [];
    const counted: Record<string, number>[] = [];
    const connected: Awaited<ReturnType<typeof connectOwner>>[] = [];

    beforeAll(async () => {
      await Promise.all(clients.map((client) => client.connect()));
      connected.push(await connectOwner(db));
    });

    beforeEach(async () => {
      counted.push(await committedRows(db));
    });

    afterEach(async () => {
      await Promise.all(clients.map((client) => client.query("rollback")));

      for (const world of worlds.splice(0)) {
        await removeWorld(db, world);
      }

      const left = await committedRows(db);

      if (!isDeepStrictEqual(left, counted.at(-1))) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      for (const owner of connected.splice(0)) {
        await owner.remove();
      }

      await Promise.all(clients.map((client) => client.end()));
    });

    const confirmed = async () => {
      const world = await realWorld(db, { commits: true });
      worlds.push(world);
      await turnOn(world);
      const people = peopleOf(db, world.A);
      const imported = await importedBy(db, world, people);
      const ana = await people.record("person");
      const ben = await people.record("person");
      const known = await people.write(ana, "city", KYIV);
      await people.write(ben, "city", KYIV);
      const filled = await imported.writes.field(ana, "city", BERLIN);
      const { id: cem, effects } = await imported.writes.person();

      await imported.wrote(
        filled,
        await imported.writes.field(ben, "city", BERLIN),
        ...effects,
      );

      const reversalId = await imported.prepared(imported.revision);
      await imported.confirm(reversalId);

      const correction = correcting(
        job,
        world.A,
        imported.id,
        preparing(world, imported.id),
      );

      const taken = async () => {
        const [attempt] = await recordOf(db, REVERSALS, "reversal_id = $1", [
          reversalId,
        ]);

        const results = await recordOf(db, RESULTS, "reversal_id = $1", [
          reversalId,
        ]);

        const receipts = await recordOf(
          db,
          "people_owner.receipts",
          "reversal_id = $1",
          [reversalId],
        );

        return {
          examined: attempt?.examined,
          applied: attempt?.applied,
          results: results.length,
          receipts: receipts.length,
          ana: await imported.outcomes(reversalId, ana),
          ben: await imported.outcomes(reversalId, ben),
          cem: await imported.outcomes(reversalId, cem),
        };
      };

      return {
        people,
        ana,
        ben,
        cem,
        before: { ...KYIV, write_id: known.write_id },
        imported: { ...BERLIN, write_id: filled.write_id },
        page: async () => await correction.page(reversalId),
        edit: async (person: string) =>
          await peopleOf(staff, world.A).write(person, "city", HAMBURG),
        taken,
      };
    };

    const withHousehold = async () => {
      const world = await realWorld(db, { commits: true });
      worlds.push(world);
      await turnOn(world);
      const people = peopleOf(db, world.A);
      const imported = await importedBy(db, world, people);
      const dan = await people.record("person");
      const ana = await imported.writes.person();
      const { id, effects } = await imported.writes.household(ana.id);
      const link = await imported.writes.link(ana.id, id);
      await imported.wrote(...ana.effects, ...effects, ...link.effects);
      const reversalId = await imported.prepared(imported.revision);
      await imported.confirm(reversalId);

      const correction = correcting(
        job,
        world.A,
        imported.id,
        preparing(world, imported.id),
      );

      return {
        page: async () => await correction.page(reversalId),
        addMember: async () =>
          await peopleOf(staff, world.A).add(dan, "link", { parent: id }),
        taken: async () => ({
          code: (await imported.outcomes(reversalId, ana.id))[
            `household_created/${id}`
          ],
          isArchived: (await people.life(id)).is_archived,
        }),
      };
    };

    const whatHappened = (history: readonly { readonly what: string }[]) =>
      history.map(({ what }) => what);

    it("keeps what staff wrote first, and says so in one outcome", async () => {
      const s = await confirmed();

      const [edit, page] = await inOrder(
        { first: staff, second: job, watcher: db },
        async () => await s.edit(s.ana),
        s.page,
      );

      expect(edit.before).toEqual(s.imported);
      expect(page).toMatchObject({
        interrupted: null,
        examined: 3,
        applied: 2,
      });
      await expect(s.people.field(s.ana, "city")).resolves.toEqual({
        ...HAMBURG,
        write_id: edit.write_id,
      });
      await expect(s.people.field(s.ben, "city")).resolves.toMatchObject(KYIV);
      await expect(s.taken()).resolves.toEqual({
        examined: 3,
        applied: 2,
        results: 3,
        receipts: 2,
        ana: { "f/city": "edited" },
        ben: { "f/city": "restored" },
        cem: { person: "person_archived" },
      });
    });

    it("lets staff write on what a correction has just put back", async () => {
      const s = await confirmed();

      const [page, edit] = await inOrder(
        { first: job, second: staff, watcher: db },
        s.page,
        async () => await s.edit(s.ana),
      );

      expect(page).toMatchObject({
        interrupted: null,
        examined: 3,
        applied: 3,
      });
      expect(edit.before).toEqual(s.before);
      await expect(s.people.field(s.ana, "city")).resolves.toEqual({
        ...HAMBURG,
        write_id: edit.write_id,
      });
      await expect(s.taken()).resolves.toMatchObject({
        results: 3,
        receipts: 3,
        ana: { "f/city": "restored" },
      });
      expect(whatHappened(await s.people.history(s.ana))).toEqual([
        "existed",
        "edit",
        "edit",
        "restored",
        "edit",
      ]);
    });

    it("leaves nothing of a page that was lost, and repeats it against what staff wrote meanwhile", async () => {
      const s = await confirmed();

      const [lost, edit] = await inOrder(
        { first: job, second: staff, watcher: db, end: "rollback" },
        s.page,
        async () => await s.edit(s.ana),
      );

      expect(lost).toMatchObject({ applied: 3 });
      expect(edit.before).toEqual(s.imported);
      await expect(s.taken()).resolves.toEqual({
        examined: 0,
        applied: 0,
        results: 0,
        receipts: 0,
        ana: {},
        ben: {},
        cem: {},
      });

      await job.query("begin");
      await expect(s.page()).resolves.toMatchObject({
        interrupted: null,
        examined: 3,
        applied: 2,
      });
      await job.query("commit");

      await expect(s.people.field(s.ana, "city")).resolves.toEqual({
        ...HAMBURG,
        write_id: edit.write_id,
      });
      await expect(s.taken()).resolves.toMatchObject({
        results: 3,
        receipts: 2,
        ana: { "f/city": "edited" },
        ben: { "f/city": "restored" },
      });
      expect(whatHappened(await s.people.history(s.ana))).toEqual([
        "existed",
        "edit",
        "edit",
        "edit",
      ]);
    });

    it("doesn't archive a person whom the import created when staff write on them first", async () => {
      const s = await confirmed();

      const [, page] = await inOrder(
        { first: staff, second: job, watcher: db },
        async () => await s.edit(s.cem),
        s.page,
      );

      expect(page).toMatchObject({ interrupted: null, applied: 2 });
      await expect(s.people.life(s.cem)).resolves.toMatchObject({
        is_archived: false,
      });
      await expect(s.taken()).resolves.toMatchObject({
        results: 3,
        cem: { person: "edited" },
      });
    });

    it("keeps a household that somebody is joining", async () => {
      const s = await withHousehold();
      await inOrder(
        { first: staff, second: job, watcher: db },
        s.addMember,
        s.page,
      );

      await expect(s.taken()).resolves.toEqual({
        code: "member_remains",
        isArchived: false,
      });
    });

    it("lets nobody join a household that it has just archived", async () => {
      const s = await withHousehold();

      await inOrder(
        { first: job, second: staff, watcher: db },
        s.page,
        async () => {
          await expect(s.addMember()).rejects.toThrow(
            "nobody joins an archived household",
          );
        },
      );

      await expect(s.taken()).resolves.toEqual({
        code: "household_archived",
        isArchived: true,
      });
    });
  },
);
