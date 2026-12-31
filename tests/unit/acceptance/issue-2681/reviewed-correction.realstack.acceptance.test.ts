import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { PostedChangeAction } from "../../../../packages/api/src/admin/contribution-operations/types";
import type { Stage } from "./donor-giving-posting-harness";
import {
  readCommand,
  readInteger,
  readRowId,
  readText,
} from "./postgres-result";
import { ledgerKit } from "./void-order-line-names-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  claim,
  endClean,
  inTx,
  pidOf,
  report,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

const MIGRATION = "20270357366757_al2671_reviewed_corrections.sql";

const CHANGED =
  "What the donor will see has changed. Read it again, then confirm.";

const RELOAD =
  "Reload this page to see what the donor will see, then confirm again.";

const REVISED = "Gift revision changed";

const REASON = "Bank statement";

const transactionBody = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

type World = { A: Side; admin: Staff; other: Staff; adminB: Staff };

type Change = { action: PostedChangeAction; proposal: JsonObject };

type Gift = {
  stage: Stage;
  gift: string;
  fund: string;
  target: string;
  lines: [string, string];
  party: string;
};

type Refund = { operation: string; providerId: string };

const LESS: Change = {
  action: "amount_correction",
  proposal: { amountCents: 7500 },
};

const REFUND: Change = { action: "refund", proposal: { amountCents: 1000 } };

const REFUND_ALL: Change = {
  action: "refund",
  proposal: { amountCents: 10_000 },
};

const WAITING_CENTS = 500;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "a confirmation belongs to what the person read (AL-2671)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const setUp = async (client: Client): Promise<World> => {
      const kit = ledgerKit(client);
      const world = await kit.world();
      await kit.directCorrections(world.admin);
      await kit.rows(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [world.A.tenant],
      );

      return world;
    };

    const posted = async (client: Client, w: World): Promise<Gift> => {
      const kit = ledgerKit(client);
      const missionary = await worker(client, w.A, "standard", "Partner North");

      const [owner] = await kit.rows(
        "select party_id as id from public.missionaries where id=$1",
        [missionary],
      );

      const [fund] = await kit.rows(
        `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
         values($1,$2,'Partner fund',$3,'direct_link_only') returning id`,
        [w.A.tenant, w.A.entity, missionary],
      );

      const [plain] = await kit.rows(
        `insert into public.funds(tenant_id,legal_entity_id,name,public_visibility)
         values($1,$2,'Clean Water','direct_link_only') returning id`,
        [w.A.tenant, w.A.entity],
      );

      const [target] = await kit.rows(
        `insert into public.funds(tenant_id,legal_entity_id,name,public_visibility)
         values($1,$2,'School Meals','direct_link_only') returning id`,
        [w.A.tenant, w.A.entity],
      );

      const stage = await kit.stage(w.A, w.admin, {
        lines: [
          { amount: 6000, fund: readRowId(fund) },
          { amount: 4000, fund: readRowId(plain) },
        ],
      });

      const { posted_gift_id: gift } = await kit.approve(stage);

      return {
        stage,
        gift,
        fund: readRowId(plain),
        target: readRowId(target),
        lines: [await kit.lineId(gift, 1), await kit.lineId(gift, 2)],
        party: readRowId(owner),
      };
    };

    const ask = async (
      client: Client,
      who: Staff,
      g: Gift,
      change: Change | { request: string },
    ) => {
      const revision = await ledgerKit(client).revision(who.tenant, g.gift);

      const answer = await asCaller(
        client,
        who,
        "select public.preview_posted_gift_change($1,$2,$3,$4,$5) r",
        [
          g.gift,
          revision,
          "request" in change ? null : change.action,
          "request" in change ? null : change.proposal,
          "request" in change ? change.request : null,
        ],
      );

      return { revision, answer };
    };

    const preview = async (...question: Parameters<typeof ask>) => {
      const { revision, answer } = await ask(...question);
      expect(answer.ok, answer.message).toBe(true);

      return {
        revision,
        version: readText(readCommand(answer.rows[0]).version),
      };
    };

    type Seen = { revision: number; version: string | null };

    const send = (
      client: Client,
      who: Staff,
      g: Gift,
      change: Change,
      seen: Seen,
      name: "apply_reviewed_gift_item" | "request_reviewed_gift_change",
      key: string = randomUUID(),
    ) =>
      asCaller(
        client,
        who,
        `select public.${name}($1,$2,$3,$4,$5,$6,true,$7) r`,
        [
          g.gift,
          key,
          change.action,
          change.proposal,
          seen.revision,
          REASON,
          seen.version,
        ],
      );

    const decide = (
      client: Client,
      who: Staff,
      request: string,
      version: string | null,
      decision: "approve" | "reject" = "approve",
    ) =>
      asCaller(
        client,
        who,
        "select public.decide_reviewed_gift_change($1,$2,$3,true,$4) r",
        [request, decision, REASON, version],
      );

    const done = (answer: Awaited<ReturnType<typeof decide>>) => {
      expect(answer.ok, answer.message).toBe(true);

      return readCommand(answer.rows[0]);
    };

    const facts = async (client: Client, gift: string) =>
      await ledgerKit(client).rows(
        `select (select revision from private.posted_gift_revision_state where posted_gift_id=$1)::int as revision,
                (select count(*) from private.posted_item_commands where posted_gift_id=$1)::int as commands,
                (select count(*) from public.donation_saga_outbox o join public.posted_gifts g on g.donation_id=o.donation_id where g.id=$1 and o.request_kind='refund')::int as refunds,
                (select count(*) from public.gift_receipt_facts where posted_gift_id=$1)::int as receipts,
                (select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]') from public.contribution_correction_requests r where r.posted_gift_id=$1) as requests`,
        [gift],
      );

    const startRefund = async (client: Client, who: Staff, g: Gift) => {
      const answer = await asCaller(
        client,
        who,
        "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'Reviewed change',true) r",
        [
          g.gift,
          randomUUID(),
          { amountCents: WAITING_CENTS },
          await ledgerKit(client).revision(who.tenant, g.gift),
        ],
      );

      return readText(done(answer).id);
    };

    const linkRefund = async (
      client: Client,
      operation: string,
    ): Promise<Refund> => {
      const lease = await claim(client, operation, 900);
      const providerId = `re_${randomUUID().replaceAll("-", "")}`;
      await expect(
        report(client, operation, Number(lease.attempt), {
          result: "succeeded",
          provider_object_id: providerId,
        }),
      ).resolves.toMatchObject({ outcome: "linked" });

      return { operation, providerId };
    };

    const endRefund = async (
      client: Client,
      g: Gift,
      refund: Refund,
      status: "succeeded" | "failed",
    ) => {
      const { reduced } = await ledgerKit(client).event(
        g.stage,
        "refund",
        status,
        WAITING_CENTS,
        refund.providerId,
      );

      expect(reduced).toMatchObject({ outcome: "applied" });
    };

    it("uses the paid amount for the split, donor preview, request and direct correction", () =>
      inTx(db, async () => {
        const w = await setUp(db);
        const g = await posted(db, w);

        const change: Change = {
          action: "amount_correction",
          proposal: { amountCents: 10_001 },
        };

        const revision = await ledgerKit(db).revision(w.A.tenant, g.gift);
        const seen = { revision, version: "earlier" };
        const before = await facts(db, g.gift);
        const refused = { ok: false, code: "P2671" };

        expect((await ask(db, w.admin, g, change)).answer).toMatchObject(
          refused,
        );
        await expect(
          asCaller(
            db,
            w.admin,
            "select public.preview_posted_gift_split($1,$2,'amount_correction',10001) r",
            [g.gift, revision],
          ),
        ).resolves.toMatchObject(refused);
        await expect(
          asCaller(
            db,
            w.admin,
            "select public.request_contribution_change($1,'amount_correction',$2,'Bank statement',true,$3,false) r",
            [
              g.gift,
              { ...change.proposal, reviewedRevision: revision },
              randomUUID(),
            ],
          ),
        ).resolves.toMatchObject(refused);
        await expect(
          asCaller(
            db,
            w.admin,
            "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Bank statement',true) r",
            [g.gift, revision, randomUUID(), change.proposal],
          ),
        ).resolves.toMatchObject(refused);

        for (const name of [
          "apply_reviewed_gift_item",
          "request_reviewed_gift_change",
        ] as const) {
          await expect(
            send(db, w.admin, g, change, seen, name),
          ).resolves.toMatchObject(refused);
        }

        await expect(facts(db, g.gift)).resolves.toEqual(before);
      }));

    it("checks a waiting amount again after the donor gets money back", () =>
      inTx(db, async () => {
        const w = await setUp(db);
        const g = await posted(db, w);

        const change: Change = {
          action: "amount_correction",
          proposal: { amountCents: 9501 },
        };

        const request = readText(
          done(
            await send(
              db,
              w.other,
              g,
              change,
              await preview(db, w.other, g, change),
              "request_reviewed_gift_change",
            ),
          ).id,
        );

        const seen = await preview(db, w.admin, g, { request });
        const refund = await linkRefund(db, await startRefund(db, w.admin, g));
        await endRefund(db, g, refund, "succeeded");
        const before = await facts(db, g.gift);
        const refused = { ok: false, code: "P2671" };

        expect((await ask(db, w.admin, g, { request })).answer).toMatchObject(
          refused,
        );
        await expect(
          decide(db, w.admin, request, seen.version),
        ).resolves.toMatchObject(refused);
        await expect(
          asCaller(
            db,
            w.admin,
            "select public.decide_contribution_change_request($1,'approve','Bank statement',true) r",
            [request],
          ),
        ).resolves.toMatchObject(refused);
        await expect(facts(db, g.gift)).resolves.toEqual(before);
        done(await decide(db, w.admin, request, null, "reject"));
      }));

    type Between = {
      what: string;
      change: (g: Gift) => Change;
      waiting?: true;
      run: (
        client: Client,
        w: World,
        g: Gift,
        waiting: Refund | null,
      ) => Promise<void>;
    };

    const between: Between[] = [
      {
        what: "a second correction posts",
        change: () => LESS,
        run: async (client, w, g) => {
          await ledgerKit(client).correct(
            w.admin,
            g.gift,
            "amount_correction",
            { amountCents: 8500 },
          );
        },
      },
      {
        what: "a refund posts during an amount correction",
        change: () => LESS,
        run: async (client, w, g) => {
          const refund = await linkRefund(
            client,
            await startRefund(client, w.admin, g),
          );

          await endRefund(client, g, refund, "succeeded");
        },
      },
      {
        what: "a second refund starts",
        change: () => REFUND,
        run: async (client, w, g) => {
          await startRefund(client, w.other, g);
        },
      },
      {
        what: "a waiting refund goes through",
        change: () => REFUND,
        waiting: true,
        run: async (client, _w, g, waiting) => {
          if (waiting) {
            await endRefund(client, g, waiting, "succeeded");
          }
        },
      },
      {
        what: "a waiting refund fails",
        change: () => REFUND,
        waiting: true,
        run: async (client, _w, g, waiting) => {
          if (waiting) {
            await endRefund(client, g, waiting, "failed");
          }
        },
      },
      {
        what: "the fund is renamed",
        change: () => LESS,
        run: async (client, _w, g) => {
          await client.query(
            "update public.funds set name='Safe Water' where id=$1",
            [g.fund],
          );
        },
      },
      {
        what: "the worker's name becomes restricted",
        change: () => LESS,
        run: async (client, w, g) => {
          done(
            await asCaller(
              client,
              w.admin,
              "select public.restrict_worker_publication($1,$2,'restricted','Partner',null,'Safety review') r",
              [w.A.tenant, g.party],
            ),
          );
        },
      },
    ];

    const impossible: (Between & { reason: string })[] = [
      {
        what: "another refund leaves too little for this one",
        change: () => REFUND_ALL,
        reason: "Refund exceeds available balance",
        run: async (client, w, g) => {
          await startRefund(client, w.other, g);
        },
      },
      {
        what: "the new fund is closed",
        change: (g) => ({
          action: "fund_correction",
          proposal: { fundId: g.target, lineId: g.lines[1] },
        }),
        reason: "Choose a fund this gift can move to.",
        run: async (client, _w, g) => {
          await client.query(
            "update public.funds set is_active=false where id=$1",
            [g.target],
          );
        },
      },
    ];

    type Door = "direct" | "request" | "approval";

    const atEachDoor = <T extends Between>(entries: T[]) =>
      entries.flatMap((entry) =>
        (["direct", "request", "approval"] as const).map((door) => ({
          ...entry,
          door,
        })),
      );

    describe("on two connections", () => {
      let world: World;
      const reader = new Client({ connectionString: ADMIN_URL });
      const changer = new Client({ connectionString: ADMIN_URL });

      const committed = async <T>(client: Client, run: () => Promise<T>) => {
        await client.query("begin");

        try {
          const result = await run();
          await client.query("commit");

          return result;
        } catch (error) {
          await client.query("rollback");
          throw error;
        }
      };

      beforeAll(async () => {
        await Promise.all([reader.connect(), changer.connect()]);
        world = await committed(db, () => setUp(db));
      });

      afterAll(() => Promise.all([reader.end(), changer.end()]));

      const confirmWhileItChanges = async ({
        door,
        change: planned,
        run,
        waiting: waits,
        expectedCode = "40001",
      }: Between & { door: Door; expectedCode?: "40001" | "P2671" }) => {
        const { g, change, waiting, request } = await committed(
          db,
          async () => {
            const gift = await posted(db, world);
            const wanted = planned(gift);

            const asked =
              door === "approval"
                ? readText(
                    done(
                      await send(
                        db,
                        world.other,
                        gift,
                        wanted,
                        await preview(db, world.other, gift, wanted),
                        "request_reviewed_gift_change",
                      ),
                    ).id,
                  )
                : null;

            return {
              g: gift,
              change: wanted,
              request: asked,
              waiting: waits
                ? await linkRefund(db, await startRefund(db, world.other, gift))
                : null,
            };
          },
        );

        const question = request ? { request } : change;

        const confirm = (seen: Seen) =>
          committed(reader, () =>
            request
              ? decide(reader, world.admin, request, seen.version)
              : send(
                  reader,
                  world.admin,
                  g,
                  change,
                  seen,
                  door === "direct"
                    ? "apply_reviewed_gift_item"
                    : "request_reviewed_gift_change",
                ),
          );

        const read = () =>
          committed(reader, () => preview(reader, world.admin, g, question));

        const seen = await read();
        await changer.query("begin");
        await run(changer, world, g, waiting);
        const pid = await pidOf(reader);
        const pending = confirm(seen);

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await ledgerKit(changer).rows("commit");

        const before = await facts(changer, g.gift);
        const answer = await pending;
        expect(answer).toMatchObject({ ok: false, code: expectedCode });
        await expect(facts(changer, g.gift)).resolves.toEqual(before);

        const refuse = async () => {
          if (request) {
            done(
              await committed(reader, () =>
                decide(reader, world.admin, request, null, "reject"),
              ),
            );
          }
        };

        return { g, question, request, seen, answer, read, confirm, refuse };
      };

      it("checks the online payment after a concurrent refund before approval", async () => {
        const { answer, refuse } = await confirmWhileItChanges({
          what: "a refund lowers the payment below the requested amount",
          door: "approval",
          expectedCode: "P2671",
          change: () => ({
            action: "amount_correction",
            proposal: { amountCents: 9800 },
          }),
          run: async (client, w, g) => {
            const refund = await linkRefund(
              client,
              await startRefund(client, w.admin, g),
            );

            await endRefund(client, g, refund, "succeeded");
          },
        });

        expect(answer.message).toBe("Online gift payment limit");
        await refuse();
      }, 60_000);

      it.each(atEachDoor(between))(
        "$door: $what between reading and confirming",
        async (entry) => {
          const { request, seen, answer, read, confirm, refuse } =
            await confirmWhileItChanges(entry);

          expect([CHANGED, REVISED]).toContain(answer.message);

          if (request && answer.message === REVISED) {
            await refuse();

            return;
          }

          const again = await read();
          expect(again.version).not.toBe(seen.version);

          done(await confirm(again));
        },
        60_000,
      );

      it.each(atEachDoor(impossible))(
        "$door: $what between reading and confirming, so the change can no longer be made",
        async (entry) => {
          const { g, question, answer, refuse } =
            await confirmWhileItChanges(entry);

          expect(answer.message).toBe(CHANGED);

          const next = await committed(reader, () =>
            ask(reader, world.admin, g, question),
          );

          expect(next.answer).toMatchObject({
            ok: false,
            code: "22023",
            message: entry.reason,
          });
          await refuse();
        },
        60_000,
      );
    });

    it("answers a command and a request that were carried out as before, whatever the donor sees by then", () =>
      inTx(db, async () => {
        const w = await setUp(db);

        for (const name of [
          "apply_reviewed_gift_item",
          "request_reviewed_gift_change",
        ] as const) {
          const g = await posted(db, w);
          const seen = await preview(db, w.admin, g, REFUND);
          const key = randomUUID();

          const first = done(
            await send(db, w.admin, g, REFUND, seen, name, key),
          );

          await endRefund(
            db,
            g,
            await linkRefund(db, await startRefund(db, w.other, g)),
            "succeeded",
          );
          const before = await facts(db, g.gift);

          expect(
            done(await send(db, w.admin, g, REFUND, seen, name, key)).id,
          ).toBe(first.id);
          await expect(facts(db, g.gift)).resolves.toEqual(before);
        }
      }));

    it("asks a page without a version to reload, writes nothing, and lets it refuse a request", () =>
      inTx(db, async () => {
        const w = await setUp(db);
        const g = await posted(db, w);
        const seen = await preview(db, w.other, g, LESS);

        const request = readText(
          done(
            await send(
              db,
              w.other,
              g,
              LESS,
              seen,
              "request_reviewed_gift_change",
            ),
          ).id,
        );

        const before = await facts(db, g.gift);
        const unread = { revision: seen.revision, version: null };

        for (const answer of [
          await send(db, w.admin, g, LESS, unread, "apply_reviewed_gift_item"),
          await send(
            db,
            w.admin,
            g,
            LESS,
            unread,
            "request_reviewed_gift_change",
          ),
          await decide(db, w.admin, request, null),
        ]) {
          expect(answer).toMatchObject({
            ok: false,
            code: "22023",
            message: RELOAD,
          });
        }

        await expect(facts(db, g.gift)).resolves.toEqual(before);
        expect(
          done(await decide(db, w.admin, request, null, "reject")),
        ).toEqual(expect.objectContaining({ id: request }));
        expect(
          readInteger((await facts(db, g.gift))[0]?.revision),
          "a refusal changes nothing for the donor",
        ).toBe(readInteger(before[0]?.revision));
      }));

    it("does not take the version of another change, another gift or another organization", () =>
      inTx(db, async () => {
        const w = await setUp(db);
        const g = await posted(db, w);
        const other = await posted(db, w);
        const seen = await preview(db, w.admin, g, LESS);

        for (const answer of [
          await send(
            db,
            w.admin,
            g,
            { action: "amount_correction", proposal: { amountCents: 7400 } },
            seen,
            "apply_reviewed_gift_item",
          ),
          await send(
            db,
            w.admin,
            other,
            LESS,
            seen,
            "apply_reviewed_gift_item",
          ),
        ]) {
          expect(answer).toMatchObject({ code: "40001", message: CHANGED });
        }

        const [one, two] = g.lines;

        const shared = (first: number, second: number): Change => ({
          action: "refund",
          proposal: {
            amountCents: first + second,
            lines: { [one]: first, [two]: second },
          },
        });

        const sixAndFour = await preview(db, w.admin, g, shared(600, 400));
        const before = await facts(db, g.gift);

        for (const name of [
          "apply_reviewed_gift_item",
          "request_reviewed_gift_change",
        ] as const) {
          await expect(
            send(db, w.admin, g, shared(500, 500), sixAndFour, name),
            "the same refund, shared in another way over the funds",
          ).resolves.toMatchObject({ code: "40001", message: CHANGED });
        }

        await expect(facts(db, g.gift)).resolves.toEqual(before);
        expect((await ask(db, w.admin, g, shared(500, 500))).answer.ok).toBe(
          true,
        );

        const donor = await ledgerKit(db).login(w.A, g.stage.giver.id);
        const mobilizer = await staff(db, w.A, "mobilizer");

        for (const name of [
          "apply_reviewed_gift_item",
          "request_reviewed_gift_change",
        ] as const) {
          await expect(
            send(db, w.adminB, g, LESS, seen, name),
          ).resolves.toMatchObject({ ok: false, code: "P0002" });
          await expect(
            send(db, donor, g, LESS, seen, name),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        expect(
          done(
            await send(
              db,
              mobilizer,
              g,
              LESS,
              seen,
              "apply_reviewed_gift_item",
            ),
          ),
          "without the capability to apply, it becomes a request, as before",
        ).toMatchObject({ status: "pending" });
      }));

    it("leaves the commands of the running release as they are, and goes away on rollback", () =>
      inTx(db, async () => {
        const kit = ledgerKit(db);

        const functions = () =>
          kit.rows(
            `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body,
                    p.proacl::text as grants, p.proowner::regrole::text as owner
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname in ('public','private','tenant_guard')
                and p.proname in ('hold_reviewed_gift','require_reviewed_effect','apply_reviewed_gift_item',
                                  'request_reviewed_gift_change','decide_reviewed_gift_change',
                                  'apply_posted_gift_item','request_contribution_change','decide_contribution_change_request')
              order by 1`,
          );

        const forward = await functions();
        await db.query(transactionBody(`rollback_${MIGRATION}`));
        const back = await functions();
        expect(forward).toHaveLength(back.length + 8);
        expect(
          forward.filter((row) => back.some((kept) => kept.name === row.name)),
        ).toEqual(back);

        const w = await setUp(db);
        const g = await posted(db, w);
        await kit.correct(w.admin, g.gift, LESS.action, LESS.proposal);
        await db.query(transactionBody(MIGRATION));
        await expect(functions()).resolves.toEqual(forward);
      }));
  },
);
