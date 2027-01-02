import { expect, test } from "vitest";
import { z } from "zod";

import { change as changeSwitch } from "../issue-2552/harness";
import { withoutTriggers } from "../issue-2557/real-world";
import { committed } from "../issue-2571/steps";
import {
  EFFECTS,
  ITEMS,
  personAt,
  preparing,
  recordOf,
  RESULTS,
  REVERSALS,
  STEPS,
  wrote,
} from "../issue-2586/stored-reversals";
import { importedBy } from "../issue-2594/correction-world";
import {
  applyChunkRpc,
  claimChunkRpc,
  describeRun,
  startWaitingRpc,
} from "./run-world";
import { confirmableImport } from "./turns";

const MANY = 25_000;

describeRun(
  "#2598 the job of an Import reversal on a real database",
  (suite, connect) => {
    test("asks for the import at the head of the queue again, after People import was off when the queue moved on", async () => {
      const { db, world, r } = suite;
      const second = await r.prepared(1);
      const first = await r.confirmed();
      const next = await confirmableImport(world, r.s);
      await committed(db, next.confirm);
      await r.press("confirm", second.importId);
      const [waiting] = await r.open("import_reversal", second.reversalId);

      await changeSwitch(world, world.A, "people_import", false);
      await r.press("stop", first.importId);
      await changeSwitch(world, world.A, "people_import", true);
      await expect(r.open("import", next.id)).resolves.toEqual([]);

      for (const time of ["first", "second"]) {
        await expect(
          startWaitingRpc(db, world.A, z.guid().parse(waiting)),
          time,
        ).resolves.toMatchObject({ outcome: "waiting" });
      }

      await expect(r.open("import", next.id)).resolves.toHaveLength(1);
    });

    test("tells one outage of the owner of people once in the history", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed();
      const { claim, interrupt } = preparing(world, importId);
      const held = await claim(request);

      await interrupt(held, "owner_unavailable");
      await interrupt(held, "owner_unavailable");
      await world.work.rpc("pause_workflow_chunk", {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: request,
        p_held_token: held.token,
        p_pause_seconds: 60,
      });
      const again = await claim(request);

      await expect(
        interrupt(again, "owner_unavailable"),
      ).resolves.toMatchObject({
        data: { outcome: "paused", code: "owner_unavailable" },
      });
      await expect(
        recordOf(db, STEPS, "t.reversal_id = $1 and t.step = 'pause'", [
          reversalId,
        ]),
      ).resolves.toHaveLength(1);
    });

    test.each(["switch_unknown", "owner_unavailable"])(
      "keeps a preparation open for %s",
      async (code) => {
        const { db, world, r } = suite;
        const imported = await importedBy(db, world, r.people);
        await imported.wrote(wrote(personAt(1), "city"));
        const prepare = preparing(world, imported.id);
        const started = await prepare.started(imported.revision);
        const held = await prepare.claim(started.request_id);

        await expect(prepare.interrupt(held, code)).resolves.toMatchObject({
          data: { outcome: "paused", code },
        });
        await expect(prepare.unitsOf(held)).resolves.toMatchObject({
          refusal: null,
        });
      },
    );

    test("ends a preparation, and does not keep it open, when its person lost the right during an outage", async () => {
      const { db, world, r } = suite;
      const imported = await importedBy(db, world, r.people);
      await imported.wrote(wrote(personAt(1), "city"));
      const prepare = preparing(world, imported.id);
      const started = await prepare.started(imported.revision);
      const held = await prepare.claim(started.request_id);

      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [r.actor.assignmentId],
      );

      await expect(
        prepare.interrupt(held, "owner_unavailable"),
      ).resolves.toMatchObject({
        data: { outcome: "abandoned", code: "authority_lost" },
      });
    });

    test("ends a preparation with the reason that was stored first", async () => {
      const { db, world, r } = suite;
      const imported = await importedBy(db, world, r.people);
      await imported.wrote(wrote(personAt(1), "city"));
      const prepare = preparing(world, imported.id);
      const started = await prepare.started(imported.revision);
      const held = await prepare.claim(started.request_id);

      await imported.wrote(wrote(personAt(1), "city"));
      await prepare.started(imported.revision);

      await expect(
        prepare.interrupt(held, "import_reversal_off"),
      ).resolves.toMatchObject({
        data: { outcome: "abandoned", code: "superseded" },
      });
    });

    test(`ends the last batch of ${MANY} corrections within the time of one request, without statistics`, async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed();

      await withoutTriggers(
        db,
        [EFFECTS, ITEMS, RESULTS, REVERSALS],
        async () => {
          const copies = `cross join generate_series(2, ${MANY}) n where t.import_id = $1`;

          await db.query(
            `insert into ${EFFECTS} (tenant_id, environment, import_id, row_number, ordinal, kind, part, stays,
                 record_id, field_key, write_id, written_in, written_by, retention_class)
             select t.tenant_id, t.environment, t.import_id, t.row_number + n, 1, t.kind, t.part, t.stays,
                    gen_random_uuid(), t.field_key, gen_random_uuid(), t.written_in, t.written_by, t.retention_class
               from ${EFFECTS} t ${copies}`,
            [importId],
          );
          await db.query(`analyze ${EFFECTS}`);
          await db.query(
            `insert into ${ITEMS}
             select copy.* from ${ITEMS} t cross join generate_series(2, ${MANY}) n
              cross join lateral jsonb_populate_record(t, jsonb_build_object('item_no', n, 'page_key', gen_random_uuid(),
                      'row_number', t.row_number + n)) as copy
              where t.import_id = $1`,
            [importId],
          );
          await db.query(
            `insert into ${RESULTS} (tenant_id, environment, import_id, reversal_id, item_no, generation, chunk,
                 actor_id, happened_at, code, receipt_id, retention_class)
             select a.tenant_id, a.environment, a.import_id, a.reversal_id, n, 2, 2 + n / 200, a.acting_user, now(), 'restored',
                    gen_random_uuid(), 'run_evidence'
               from ${REVERSALS} a cross join generate_series(2, ${MANY}) n where a.import_id = $1`,
            [importId],
          );
          await db.query(
            `update ${REVERSALS} set total = ${MANY}, effects = ${MANY}, ready = ${MANY}, restores = ${MANY},
                    examined = ${MANY} - 1, applied = ${MANY} - 1 where import_id = $1`,
            [importId],
          );
        },
      );

      const worker = await connect();
      await worker.query("set statement_timeout = '8s'");
      const claimed = await claimChunkRpc(worker, world.A, request, 200);

      await expect(
        applyChunkRpc(
          worker,
          world.A,
          request,
          z.number().parse(claimed.fencing_token),
        ),
      ).resolves.toMatchObject({ state: "finished", processed: 1 });
      await expect(r.header(reversalId)).resolves.toMatchObject({
        examined: MANY,
        applied: MANY,
      });
    });

    test("tells the owner of people which delivery makes each correction", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await r.prepared(3);
      await r.press("confirm", importId);
      const [request] = await r.open("import_reversal", reversalId);
      await r.work();

      const receipts = await recordOf(
        db,
        "people_owner.receipts",
        "t.reversal_id = $1",
        [reversalId],
      );

      const [lease] = await recordOf(
        db,
        "public.workflow_chunk_leases",
        "t.tenant_id = $1 and t.dispatch_request_id = $2",
        [world.A, request],
      );

      expect(receipts).toHaveLength(3);

      for (const receipt of receipts) {
        expect(receipt).toMatchObject({
          dispatch_id: request,
          generation: 2,
          token: lease?.fencing_token,
        });
      }
    });
  },
);
