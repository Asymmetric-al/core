import { expect, test, vi } from "vitest";
import { z } from "zod";

import { LEDGER } from "../issue-2547/database-world";
import { committed, service } from "../issue-2571/steps";
import { recordOf } from "../issue-2586/stored-reversals";
import { importedBy } from "../issue-2594/correction-world";
import { text } from "../issue-2594/people-owner";
import { claimChunkRpc, describeRun, runBatch } from "../issue-2598/run-world";
import type { RunSuite } from "../issue-2598/run-world";

const HISTORY = "people_owner.history";

const OWN_RECORDS = [
  "public.imports_migration_import_reversals",
  "public.imports_migration_job_turns",
  "public.imports_migration_reversal_outcomes",
  "public.imports_migration_reversal_steps",
  "public.workflow_chunk_leases",
  "public.workflow_dispatch_requests",
];

const AUTOMATION = `
  create table people_owner.automations (what text not null, origin text not null);
  create function people_owner.start_automation() returns trigger language plpgsql as $$
  begin
    if new.origin not in ('import', 'import_reversal') then
      insert into people_owner.automations values (new.what, new.origin);
    end if;
    return null;
  end $$;
  create trigger start_automation after insert on ${HISTORY}
    for each row execute function people_owner.start_automation()`;

const NO_AUTOMATION = `
  drop table people_owner.automations;
  drop function people_owner.start_automation cascade`;

const everyKind = async ({ db, world, r }: RunSuite) => {
  const imported = await importedBy(db, world, r.people);
  const { writes } = imported;
  const known = await r.people.record("person");
  const fresh = await writes.person();
  const household = await writes.household(fresh.id);
  const link = await writes.link(fresh.id, household.id);
  const list = await writes.list(known);
  const contact = await writes.contact(known, "phone");

  await imported.wrote(
    await writes.field(known, "city", text("Chiang Mai")),
    await writes.tags(known, "Friend"),
    ...list.effects,
    ...contact.effects,
    ...fresh.effects,
    ...household.effects,
    ...link.effects,
  );

  const reversalId = await imported.prepared(imported.revision);

  return { importId: imported.id, reversalId, known };
};

describeRun(
  "#2607 what an Import reversal sets in motion, on a real database",
  (suite, connect) => {
    test("writes its own records and the people it corrects, and no gift, message or anything else", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await everyKind(suite);
      await r.press("confirm", importId);
      const [request = ""] = await r.open("import_reversal", reversalId);
      const claim = await claimChunkRpc(db, world.A, request, 200);
      const worker = await connect();

      const { answer, tables } = await committed(worker, async (client) => {
        const said = await service("apply_reversal_chunk", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: request,
          p_fencing_token: z.number().parse(claim.fencing_token),
        })(client);

        const { rows } = await client.query(
          `select schemaname || '.' || relname as name from pg_stat_xact_all_tables
            where n_tup_ins + n_tup_upd + n_tup_del > 0 order by 1`,
        );

        return { answer: said, tables: rows };
      });

      const written = z
        .array(z.object({ name: z.string() }))
        .parse(tables)
        .map(({ name }) => name);

      expect(answer).toMatchObject({
        data: { outcome: "recorded", state: "finished", skipped: 0 },
      });
      expect(
        written.filter((name) => !name.startsWith("people_owner.")),
      ).toEqual(OWN_RECORDS);
      expect(written).toContain("people_owner.receipts");
    });

    test("asks for its own batch and one notice, and calls nobody outside", async () => {
      const { db, world, r } = suite;
      const { importId } = await everyKind(suite);

      const requests = async () =>
        await recordOf(db, LEDGER, "t.tenant_id = $1", [world.A]);

      const before = new Set((await requests()).map(({ id }) => id));

      const call = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new Error("Nobody outside may be called"));

      vi.stubGlobal("fetch", call);

      try {
        await r.press("confirm", importId);
        await r.work();
      } finally {
        vi.unstubAllGlobals();
      }

      const asked = (await requests()).flatMap(({ id, subject_type: type }) =>
        before.has(id) ? [] : [type],
      );

      await expect(r.page(importId)).resolves.toMatchObject({
        state: "finished",
      });
      expect(new Set(asked)).toEqual(
        new Set(["import_reversal", "import_reversal_notice"]),
      );
      expect(asked).toHaveLength(2);
      expect(call).not.toHaveBeenCalled();
    });

    test("starts no automation of an owner that holds back for an import and its reversal", async () => {
      const { db, r } = suite;
      const { importId, known } = await everyKind(suite);

      const started = async () =>
        await recordOf(db, "people_owner.automations", "true", []);

      await db.query(AUTOMATION);

      try {
        await r.press("confirm", importId);
        await r.work();
        await expect(r.page(importId)).resolves.toMatchObject({
          state: "finished",
        });
        await expect(started()).resolves.toEqual([]);

        await r.people.write(known, "city", text("Lampang"));
        await expect(started()).resolves.toEqual([
          { what: "edit", origin: "staff" },
        ]);
      } finally {
        await db.query(NO_AUTOMATION);
      }
    });

    test("names the person who confirmed with every corrected person, also when somebody else went on", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(3);
      await runBatch(db, world.A, request, 1);
      await r.press("stop", importId);
      await r.seat("Grace Field");
      const { userId: other } = world.assignmentOf(world.A);
      await r.press("resume", importId);
      await r.work();

      const changes = await recordOf(
        db,
        HISTORY,
        "t.reversal_id = $1 order by t.seq",
        [reversalId],
      );

      const { userId: confirmer } = r.actor;

      expect(other).not.toBe(confirmer);
      expect(changes).toMatchObject(
        [confirmer, other, other].map((actor) => ({
          origin: "import_reversal",
          import_id: importId,
          confirmed_by: confirmer,
          actor_id: actor,
        })),
      );
    });
  },
);
