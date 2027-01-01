import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import {
  CONNECTIONS,
  DESTINATIONS,
  signIn,
} from "../issue-1047/connection-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  rowsOf,
  setTaxTimeZone,
  startSetup,
} from "../issue-3702/native-books-harness";
import {
  REASON,
  changed,
  changesOf,
  companyIn,
  connected,
  dayAfter,
  daysPass,
  firstDayIn,
  keptBooks,
  reviewOf,
  reviewedChange,
  signedInAt,
  startedWorld,
} from "./change-harness";
import type { ChangeWorld } from "./change-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1051: the books move to another company from one day on",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = async (run: (world: ChangeWorld) => Promise<void>) => {
      await inTx(db, async () => {
        await run(await startedWorld(db));
      });
    };

    it.each([
      ["quickbooks_online", "quickbooks_online"],
      ["xero", "xero"],
      ["quickbooks_online", "xero"],
      ["xero", "quickbooks_online"],
    ] as const)(
      "from %s to %s: plans the new one, and leaves the old one as it was",
      async (from, to) => {
        await inWorld(async (world) => {
          await connected(world, companyIn(world, from, "Hope Mission"));

          const before = {
            books: await rowsOf(db, DESTINATIONS, [world.tenant]),
            connections: await rowsOf(db, CONNECTIONS, [world.tenant]),
          };

          const firstDay = await firstDayIn(world.service, 5);
          const next = companyIn(world, to, "Hope Mission 2027");

          const { answer } = await changed(world, next, { firstDay });

          const books = await rowsOf(db, DESTINATIONS, [world.tenant]);
          expect(books).toHaveLength(2);
          expect(books).toEqual(
            expect.arrayContaining([
              ...before.books,
              expect.objectContaining({
                sequence: 2,
                kind: to,
                replaces_sequence: 1,
                change_reason: REASON,
              }),
            ]),
          );
          await expect(
            rowsOf(db, CONNECTIONS, [world.tenant]),
          ).resolves.toEqual(
            expect.arrayContaining([
              ...before.connections,
              expect.objectContaining({
                id: answer.connectionId,
                destination_sequence: 2,
                external_id: next.id,
                ended_at: null,
              }),
            ]),
          );
          await expect(world.service.getConnection({})).resolves.toMatchObject({
            connection: { connection: { companyName: "Hope Mission" } },
          });
          await expect(changesOf(world.service)).resolves.toMatchObject({
            currentSequence: 1,
            refusal: "change_scheduled",
            books: [
              {
                sequence: 1,
                state: "current",
                firstDay: null,
                untilDay: firstDay,
                company: { companyName: "Hope Mission" },
              },
              {
                sequence: 2,
                state: "next",
                firstDay,
                untilDay: null,
                reason: REASON,
                company: { companyName: "Hope Mission 2027" },
              },
            ],
          });

          await daysPass(db, world, 5);

          await expect(world.service.getConnection({})).resolves.toMatchObject({
            connection: { connection: { companyName: "Hope Mission 2027" } },
          });
          await expect(changesOf(world.service)).resolves.toMatchObject({
            currentSequence: 2,
            refusal: null,
            books: [{ state: "earlier" }, { state: "current" }],
          });
        });
      },
    );

    const refused = (reason: string) => ({ outcome: "refused", reason });

    it.each(["quickbooks_online", "xero"] as const)(
      "refuses the %s company that keeps the books, and one that kept them",
      async (provider) => {
        await inWorld(async (world) => {
          const hope = companyIn(world, provider, "Hope Mission");
          await connected(world, hope);
          const before = await keptBooks(db, world);
          await expect(
            signedInAt(world, world.service, hope, { replacesSequence: 1 }),
          ).resolves.toEqual(refused("same_company"));
          await expect(keptBooks(db, world)).resolves.toEqual(before);

          await changed(world, companyIn(world, provider, "Hope 2027"));
          await daysPass(db, world, 1);
          const after = await keptBooks(db, world);
          await expect(
            signedInAt(world, world.service, hope, { replacesSequence: 2 }),
          ).resolves.toEqual(refused("company_used_before"));
          await expect(keptBooks(db, world)).resolves.toEqual(after);
        });
      },
    );

    it("asks for a day that can be offered and a reason, and keeps the review", async () => {
      await inWorld(async (world) => {
        await connected(
          world,
          companyIn(world, "quickbooks_online", "Hope Mission"),
        );
        const before = await keptBooks(db, world);

        const command = await reviewedChange(
          world,
          companyIn(world, "quickbooks_online", "Hope 2027"),
        );

        const { today, earliestDay, latestDay } = await changesOf(
          world.service,
        );

        expect([earliestDay, latestDay]).toEqual([
          dayAfter(today, 1),
          dayAfter(today, 92),
        ]);

        for (const [extra, reason] of [
          [{ firstDay: today }, "first_day_not_offered"],
          [{ firstDay: dayAfter(today, 93) }, "first_day_not_offered"],
          [{ firstDay: undefined }, "first_day_not_offered"],
          [{ reason: " \n " }, "reason_missing"],
          [{ reason: undefined }, "reason_missing"],
          [{ reason: "x".repeat(501) }, "reason_too_long"],
        ] as const) {
          await expect(
            world.service.confirmConnection({ ...command, ...extra }),
          ).resolves.toEqual(refused(reason));
        }

        await expect(keptBooks(db, world)).resolves.toEqual(before);

        await expect(
          world.service.confirmConnection({
            ...command,
            firstDay: latestDay,
            reason: ` ${"x".repeat(500)}\n`,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(changesOf(world.service)).resolves.toMatchObject({
          books: [{}, { firstDay: latestDay, reason: "x".repeat(500) }],
        });
      });
    });

    it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])(
      "begins the first day at midnight in %s",
      async (zone) => {
        await inWorld(async (world) => {
          await setTaxTimeZone(db, world.entity, zone);
          await connected(world, companyIn(world, "xero", "Hope Mission"));
          const { earliestDay, timeZone } = await changesOf(world.service);
          expect(timeZone).toBe(zone);
          await changed(world, companyIn(world, "xero", "Hope 2027"), {
            firstDay: earliestDay,
          });
          await role(db, null);

          const { rows } = await db.query(
            `SELECT (effective_from AT TIME ZONE $2)::text AS starts, time_zone,
                    effective_from > clock_timestamp() AS later
               FROM ${DESTINATIONS} WHERE tenant_id = $1 AND sequence = 2`,
            [world.tenant, zone],
          );

          expect(rows).toEqual([
            { starts: `${earliestDay} 00:00:00`, time_zone: zone, later: true },
          ]);
        });
      },
    );

    it("keeps the first connection before the new books when the clock changes", async () => {
      await inWorld(async (world) => {
        const zone = "America/New_York";
        await setTaxTimeZone(db, world.entity, zone);
        await connected(world, companyIn(world, "xero", "Hope Mission"));
        const firstDay = await firstDayIn(world.service, 3);
        await changed(world, companyIn(world, "xero", "Hope 2027"), {
          firstDay,
        });
        await role(db, null);

        const transition = async () => {
          const { rows } = await db.query<{ start: string; gap: string }>(
            `SELECT (b.effective_from AT TIME ZONE $2)::text AS start,
                    (b.effective_from - a.effective_from)::text AS gap
               FROM ${DESTINATIONS} AS a JOIN ${DESTINATIONS} AS b
                 ON (a.tenant_id, a.legal_entity_id, a.sequence, a.effective_from)
                  = (b.tenant_id, b.legal_entity_id, b.replaces_sequence, b.replaces_effective_from)
              WHERE a.tenant_id = $1 AND b.sequence = 2`,
            [world.tenant, zone],
          );

          expect(rows).toHaveLength(1);

          return rows[0];
        };

        const before = await transition();
        let day = firstDay;

        for (const target of ["2025-01-15", "2024-07-15"]) {
          const days = (Date.parse(day) - Date.parse(target)) / 86_400_000;
          await daysPass(db, world, days);
          await expect(transition()).resolves.toEqual({
            start: `${target} 00:00:00`,
            gap: before?.gap,
          });
          day = target;
        }
      });
    });

    it("plans one change at a time, and only for the books that are current", async () => {
      await inWorld(async (world) => {
        await connected(world, companyIn(world, "xero", "Hope Mission"));

        const colleague = world.serviceOf(
          await signIn(db, await staff(db, world, "finance")),
        );

        const other = companyIn(world, "quickbooks_online", "Hope East");
        const theirs = await reviewedChange(world, other, {}, colleague);
        await changed(
          world,
          companyIn(world, "quickbooks_online", "Hope 2027"),
        );
        const planned = await keptBooks(db, world);

        await expect(colleague.confirmConnection(theirs)).resolves.toEqual(
          refused("change_scheduled"),
        );
        await expect(
          signedInAt(world, colleague, other, { replacesSequence: 1 }),
        ).resolves.toEqual(refused("change_scheduled"));

        await daysPass(db, world, 1);
        await expect(
          signedInAt(world, colleague, other, { replacesSequence: 1 }),
        ).resolves.toEqual(refused("books_changed"));
        await expect(keptBooks(db, world)).resolves.toHaveLength(
          planned.length,
        );
        await expect(
          signedInAt(world, colleague, other, { replacesSequence: 2 }),
        ).resolves.toEqual({ outcome: "review" });
      });
    });

    it("never turns a first connection into a change, or the other way round", async () => {
      await inWorld(async (world) => {
        const hope = companyIn(world, "quickbooks_online", "Hope Mission");
        const other = companyIn(world, "quickbooks_online", "Hope East");
        await expect(
          signedInAt(world, world.service, hope, { replacesSequence: 1 }),
        ).resolves.toEqual(refused("books_changed"));

        const colleague = world.serviceOf(
          await signIn(db, await staff(db, world, "finance")),
        );

        await signedInAt(world, colleague, other);
        const first = await reviewOf(colleague, other);
        await expect(
          colleague.confirmConnection({
            ...first,
            firstDay: await firstDayIn(world.service, 1),
            reason: REASON,
          }),
        ).resolves.not.toMatchObject({ outcome: "applied" });

        await connected(world, hope);
        const before = await keptBooks(db, world);
        await expect(colleague.confirmConnection(first)).resolves.toEqual(
          refused("books_exist"),
        );
        await expect(signedInAt(world, world.service, other)).resolves.toEqual(
          refused("books_exist"),
        );
        await expect(keptBooks(db, world)).resolves.toEqual(before);
      });
    });

    it("answers the same confirmation again, and refuses it with another day or reason", async () => {
      await inWorld(async (world) => {
        await connected(world, companyIn(world, "xero", "Hope Mission"));

        const { command, answer } = await changed(
          world,
          companyIn(world, "xero", "Hope 2027"),
        );

        const replay = { ...answer, outcome: "exact_replay" };
        const kept = await keptBooks(db, world);
        await expect(world.service.confirmConnection(command)).resolves.toEqual(
          replay,
        );

        for (const extra of [
          { firstDay: dayAfter(command.firstDay, 1) },
          { reason: "Another reason." },
          { reason: undefined, firstDay: undefined },
        ]) {
          await expect(
            world.service.confirmConnection({ ...command, ...extra }),
          ).resolves.toEqual({ outcome: "semantic_conflict" });
        }

        await expect(keptBooks(db, world)).resolves.toEqual(kept);
      });
    });

    it("needs no sign-in to the old company, but still every other one", async () => {
      await inWorld(async (world) => {
        const second = await addEntity(db, world.tenant);
        await grantAllEntities(db, world.finance);
        await startSetup(db, world.tenant, second, world.finance);
        const one = { legalEntityId: world.entity };
        const hope = companyIn(world, "xero", "Hope Mission");
        const relief = companyIn(world, "xero", "Hope Relief");
        const next = companyIn(world, "xero", "Hope 2027");
        await connected(world, hope, one);
        await connected(world, relief, { legalEntityId: second }, [hope.id]);
        world.xero.takeAway(world.login, hope.id);
        world.xero.takeAway(world.login, relief.id);

        const changing = async (alsoReached: string[]) => {
          await signedInAt(
            world,
            world.service,
            next,
            { ...one, replacesSequence: 1 },
            alsoReached,
          );

          return await world.service.confirmConnection({
            ...(await reviewOf(world.service, next, one)),
            firstDay: await firstDayIn(world.service, 1, one),
            reason: REASON,
          });
        };

        await expect(changing([])).resolves.toEqual(
          expect.objectContaining(refused("connected_company_unreached")),
        );
        await expect(changing([relief.id])).resolves.toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("lets another legal entity connect without the former organization of this login", async () => {
      await inWorld(async (world) => {
        const second = await addEntity(db, world.tenant);
        await grantAllEntities(db, world.finance);
        await startSetup(db, world.tenant, second, world.finance);
        const one = { legalEntityId: world.entity };
        const two = { legalEntityId: second };
        const hope = companyIn(world, "xero", "Hope Mission");
        const relief = companyIn(world, "xero", "Hope Relief");
        const next = companyIn(world, "quickbooks_online", "Hope 2027");
        await connected(world, hope, one);
        await signedInAt(world, world.service, next, {
          ...one,
          replacesSequence: 1,
        });
        await expect(
          world.service.confirmConnection({
            ...(await reviewOf(world.service, next, one)),
            firstDay: await firstDayIn(world.service, 1, one),
            reason: REASON,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        world.xero.takeAway(world.login, hope.id);

        const connecting = async () => {
          await signedInAt(world, world.service, relief, two);

          return await world.service.confirmConnection(
            await reviewOf(world.service, relief, two),
          );
        };

        await expect(connecting()).resolves.toEqual(
          expect.objectContaining(refused("connected_company_unreached")),
        );
        await daysPass(db, world, 1);
        await expect(connecting()).resolves.toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("offers no first day that the books before it already have", async () => {
      await inWorld(async (world) => {
        await setTaxTimeZone(db, world.entity, "Pacific/Kiritimati");
        await connected(world, companyIn(world, "xero", "Hope Mission"));
        await changed(world, companyIn(world, "xero", "Hope 2027"));
        await daysPass(db, world, 1);
        const begun = (await changesOf(world.service)).books[1]?.firstDay ?? "";
        await setTaxTimeZone(db, world.entity, "Pacific/Pago_Pago");

        const { today, earliestDay, currentSequence } = await changesOf(
          world.service,
        );

        expect(currentSequence).toBe(2);
        expect(Date.parse(begun)).toBeGreaterThan(Date.parse(today));
        expect(earliestDay).toBe(dayAfter(begun, 1));

        const command = await reviewedChange(
          world,
          companyIn(world, "quickbooks_online", "Hope East"),
          { firstDay: begun },
        );

        await expect(world.service.confirmConnection(command)).resolves.toEqual(
          refused("first_day_not_offered"),
        );
        await expect(
          world.service.confirmConnection({
            ...command,
            firstDay: earliestDay,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("refuses another session, another organization and a setup that changed", async () => {
      await inWorld(async (world) => {
        await connected(world, companyIn(world, "xero", "Hope Mission"));

        const command = await reviewedChange(
          world,
          companyIn(world, "quickbooks_online", "Hope 2027"),
        );

        const before = await keptBooks(db, world);
        const again = world.serviceOf(await signIn(db, world.finance));
        await expect(again.confirmConnection(command)).resolves.toEqual(
          refused("wrong_session"),
        );

        const other = await startedOrg(db);
        const stranger = world.serviceOf(await signIn(db, other.finance));
        const scope = { legalEntityId: world.entity };
        const nothing = { outcome: "not_permitted_or_not_found" };
        await expect(stranger.confirmConnection(command)).resolves.toEqual(
          nothing,
        );
        await expect(stranger.getBookChanges(scope)).resolves.toEqual(nothing);
        await expect(
          stranger.beginConnection({ ...scope, replacesSequence: 1 }),
        ).resolves.toEqual(nothing);

        const helper = world.serviceOf(
          await signIn(db, await staff(db, world, "development")),
        );

        await expect(helper.getBookChanges({})).resolves.toEqual(nothing);

        await role(db, null);
        await db.query(
          "UPDATE public.accounting_roots SET revision = revision + 1 WHERE tenant_id = $1",
          [world.tenant],
        );
        await expect(world.service.confirmConnection(command)).resolves.toEqual(
          refused("wrong_scope"),
        );
        await expect(keptBooks(db, world)).resolves.toEqual(before);
      });
    });
  },
);
