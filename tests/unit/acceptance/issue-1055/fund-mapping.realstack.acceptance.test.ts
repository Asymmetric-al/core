import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import { confirm, startedOrg } from "../issue-1041/accounting-policy-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  feeFund,
  inTx,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  LAST_OPENING,
  NATIVE_POLICY,
  OPENING,
} from "../issue-3702/native-books-answers";
import {
  abandon,
  approval,
  callBooks,
  confirmNativePolicy,
  insertOutsideBooks,
  rowsOf,
  start,
  whileBooksCanStart,
} from "../issue-3702/native-books-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  ASSIGNMENTS,
  NOTHING,
  RESOLVE,
  TABLES,
  VERSIONS,
  activate,
  activateWith,
  activation,
  addFund,
  addMissionary,
  admitGift,
  assign,
  closeFund,
  coverage,
  giftLines,
  mappingEffects,
  mappingOf,
  preparedWorld,
  readMapping,
  resolve,
  setFundOpen,
  withTwoSessions,
} from "./fund-mapping-harness";
import type { Change, World } from "./fund-mapping-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const APPLIED = { outcome: "applied" };

const DENIED = { code: "42501" };

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const listed = (value: unknown) => readRows(Array.isArray(value) ? value : []);

const onOpeningDay = () => Date.parse(OPENING) / 1000;

const ownFund = (fund: string) => ({
  outcome: "resolved",
  fund,
  basis: "fixed_rule",
  reason: null,
});

const assigned = (fund: string) => ({
  outcome: "resolved",
  fund,
  basis: "assignment",
  reason: null,
});

const waits = (reason: string) => ({
  outcome: "needs_mapping",
  fund: null,
  basis: null,
  reason,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1055: every Designation goes to one Fund of the books",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const giftTo = async (
      world: World,
      ...lines: Parameters<ReturnType<typeof effectsKit>["gift"]>[1] & object
    ) => await effectsKit(db, onOpeningDay).gift(world, lines);

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    describe("who has a mapping", () => {
      it.each<[string, (org: World) => Promise<void>]>([
        ["Not managed", async () => {}],
        [
          "QuickBooks",
          async (org) => {
            await insertOutsideBooks(db, org, "quickbooks_online");
          },
        ],
        [
          "Xero",
          async (org) => {
            await insertOutsideBooks(db, org, "xero");
          },
        ],
      ])(
        "asks an entity whose books are %s nothing, and stores nothing",
        async (_kind, keep) => {
          await inTx(db, async () => {
            const world = await effectsKit(db).books();
            await keep(world);
            const missionary = await addMissionary(db, world, "Ada Field");
            expect((await readMapping(db, world)).data).toEqual({
              outcome: "not_needed",
            });
            expect(
              (await activate(db, world, [assign(missionary, world.fund)]))
                .data,
            ).toEqual(refused("books_not_in_core"));
            await expect(mappingEffects(db, world.tenant)).resolves.toEqual(
              NOTHING,
            );
          });
        },
      );

      it("asks while the books are being prepared, not after that was abandoned, and again once they started", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            outcome: "found",
            books: "being_prepared",
            opening_date: OPENING,
            version: 0,
          });
          await abandon(db, world);
          expect((await readMapping(db, world)).data).toEqual({
            outcome: "not_needed",
          });

          const started = await preparedWorld(db);
          await activate(db, started, []);
          expect((await start(db, started)).data).toMatchObject(APPLIED);
          await expect(mappingOf(db, started)).resolves.toMatchObject({
            outcome: "found",
            books: "started",
            opening_date: OPENING,
            version: 1,
          });
        });
      });

      it("answers setup_not_started, and an entity outside the person's reach, as the other accounting reads do", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const other = await startedOrg(db);
          expect(
            (await readMapping(db, { ...world, entity: other.entity })).data,
          ).toEqual({ outcome: "not_found" });
          expect(
            (await activate(db, { ...world, entity: other.entity }, [])).data,
          ).toEqual({ outcome: "not_found" });
        });
      });

      it("needs a confirmed policy, as the accepted text says", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db, { confirmed: false });
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            policy_confirmed: false,
          });
          expect((await activate(db, world, [])).data).toEqual(
            refused("policy_not_confirmed"),
          );
          await confirmNativePolicy(db, world);
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            policy_confirmed: true,
          });
          expect((await activate(db, world, [])).data).toMatchObject(APPLIED);
        });
      });

      it("lets finance and administrators change it, other staff read or change nothing", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const foreign = await preparedWorld(db);

          for (const who of [
            await staff(db, world, "development"),
            await staff(db, world, "member_care"),
            { ...foreign.finance, tenant: world.tenant },
          ]) {
            expect((await readMapping(db, world, who)).error).toMatchObject(
              DENIED,
            );
            expect(
              (await activate(db, world, [], {}, who)).error,
            ).toMatchObject(DENIED);
          }

          expect(
            (await activate(db, world, [], {}, world.admin)).data,
          ).toMatchObject(APPLIED);

          const { rows } = await db.query(
            `SELECT p.proname AS name,
                    ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, '(accounting[.][a-z_]+)', 'g') AS m) AS asked
               FROM pg_proc p
              WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname LIKE '%accounting_fund_mapping'
              ORDER BY 1`,
          );

          expect(rows).toEqual([
            {
              name: "activate_accounting_fund_mapping",
              asked: ["accounting.manage_setup", "accounting.manage_setup"],
            },
            {
              name: "read_accounting_fund_mapping",
              asked: ["accounting.view"],
            },
          ]);
        });
      });
    });

    describe("what the page reads", () => {
      it("shows each missionary with the name staff may see, never the stored Fund name", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const SECRET = "Zelda Hidden";
          const open = await addMissionary(db, world, "Ada Field");

          const sensitive = await addMissionary(db, world, "Ben Careful", {
            level: "sensitive",
          });

          const alias = await addMissionary(db, world, SECRET, {
            level: "restricted",
            alias: "Friend in the north",
          });

          const withheld = await addMissionary(db, world, SECRET, {
            level: "high_risk",
            alias: "Soon gone",
          });

          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `UPDATE public.parties SET public_alias = NULL
              WHERE id = (SELECT party_id FROM public.missionaries WHERE id = $1)`,
            [withheld],
          );
          await db.query("SET LOCAL session_replication_role = origin");

          await addFund(db, world, `${SECRET} support`, withheld);
          await activate(db, world, [assign(withheld, world.fund)]);

          for (const who of [world.finance, world.admin]) {
            const { data } = await readMapping(db, world, who);
            const names = listed(readRow(data).missionaries);
            expect(names.map(({ id, name }) => [id, name])).toEqual([
              [open, "Ada Field"],
              [sensitive, "Ben Careful"],
              [alias, "Friend in the north"],
              [withheld, "Name withheld"],
            ]);
            expect(JSON.stringify(data)).not.toContain(SECRET);
          }

          const audits = await rowsOf(db, "public.audit_logs", [world.tenant]);
          expect(JSON.stringify(audits)).not.toContain(SECRET);
          expect(
            JSON.stringify(await rowsOf(db, VERSIONS, [world.tenant])),
          ).not.toContain(SECRET);
        });
      });

      it("counts the gifts and the money that wait for each missionary, both ways a gift names one", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const waiting = await addMissionary(db, world, "Ada Field");
          const served = await addMissionary(db, world, "Ben Field");
          const quiet = await addMissionary(db, world, "Cy Field");
          const workerFund = await addFund(db, world, "Ada's fund", waiting);
          await giftTo(world, { missionary: waiting, amount: 2500 });
          await giftTo(
            world,
            { fund: workerFund, amount: 1000 },
            { missionary: waiting, amount: 500 },
            { fund: world.fund, amount: 700 },
          );
          await giftTo(world, { missionary: served, amount: 900 });
          await activate(db, world, [assign(served, world.fund)]);

          const { missionaries } = await mappingOf(db, world);
          expect(missionaries).toEqual([
            {
              id: waiting,
              name: "Ada Field",
              fund_id: null,
              needs: "not_assigned",
              waiting: [{ currency: "usd", gifts: 2, amount: 4000 }],
            },
            {
              id: served,
              name: "Ben Field",
              fund_id: world.fund,
              needs: null,
              waiting: [],
            },
            {
              id: quiet,
              name: "Cy Field",
              fund_id: null,
              needs: "not_assigned",
              waiting: [],
            },
          ]);

          await setFundOpen(db, world.fund, false);
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            missionaries: [
              { id: waiting },
              {
                id: served,
                fund_id: world.fund,
                needs: "fund_closed",
                waiting: [{ currency: "usd", gifts: 1, amount: 900 }],
              },
              { id: quiet },
            ],
          });
        });
      });

      it("counts a corrected gift where it stands now, with the amount it has now", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const kit = effectsKit(db);
          const ada = await addMissionary(db, world, "Ada Field");
          const ben = await addMissionary(db, world, "Ben Field");
          const adaFund = await addFund(db, world, "Ada's fund", ada);
          const benFund = await addFund(db, world, "Ben's fund", ben);

          const moves = [
            { from: { missionary: ada, amount: 500 }, to: world.fund },
            { from: { fund: world.fund, amount: 700 }, to: adaFund },
            { from: { fund: adaFund, amount: 900 }, to: benFund },
          ];

          for (const { from, to } of moves) {
            await kit.correct(
              world.admin,
              await giftTo(world, from),
              "fund_correction",
              { fundId: to },
            );
          }

          await kit.correct(
            world.admin,
            await giftTo(world, { missionary: ada, amount: 1000 }),
            "amount_correction",
            { amountCents: 300 },
          );

          await expect(mappingOf(db, world)).resolves.toMatchObject({
            missionaries: [
              {
                id: ada,
                waiting: [{ currency: "usd", gifts: 2, amount: 1000 }],
              },
              {
                id: ben,
                waiting: [{ currency: "usd", gifts: 1, amount: 900 }],
              },
            ],
          });
        });
      });

      it("asks for no Fund for a person whose import was reversed, unless a gift waits for them", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const present = await addMissionary(db, world, "Ada Field");
          const assignedOne = await addMissionary(db, world, "Ben Field");
          const removed = await addMissionary(db, world, "Cy Field");
          const awaited = await addMissionary(db, world, "Di Field");
          await activate(db, world, [assign(assignedOne, world.fund)]);
          await giftTo(world, { missionary: awaited, amount: 400 });
          await role(db, null);
          await db.query(
            `UPDATE public.parties AS p SET import_archived_at = now()
               FROM public.missionaries AS m
              WHERE m.party_id = p.id AND m.id = ANY ($1)`,
            [[assignedOne, removed, awaited]],
          );

          await expect(mappingOf(db, world)).resolves.toMatchObject({
            missionaries: [
              { id: present, needs: "not_assigned", waiting: [] },
              { id: assignedOne, needs: null, waiting: [] },
              {
                id: awaited,
                needs: "not_assigned",
                waiting: [{ gifts: 1, amount: 400 }],
              },
            ],
          });
          await role(db, null);
          await db.query(
            "UPDATE public.funds SET is_active = false WHERE id = $1",
            [world.fund],
          );
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            missionaries: [
              { id: present },
              {
                id: assignedOne,
                fund_id: world.fund,
                needs: "fund_closed",
                waiting: [],
              },
              { id: awaited },
            ],
          });
        });
      });

      it("leaves out gifts the books will not take: older, recorded elsewhere, undone, already there", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const kit = effectsKit(db);
          const missionary = await addMissionary(db, world, "Ada Field");
          const fund = await addFund(db, world, "Ada's fund", missionary);
          const line = { fund, amount: 100 };

          await giftTo(world, line);

          for (const kind of ["void", "write_off"]) {
            const undone = await giftTo(world, line);
            await kit.rows(
              `insert into public.posted_gift_entries
                 (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
               values ($1,$2,$3,$4,'usd',$5,-100,$6)`,
              [
                world.tenant,
                undone,
                await kit.lineId(undone, 1),
                world.entity,
                kind,
                randomUUID(),
              ],
            );
          }

          await kit.importedGift({ ...world, fund }, [100]);
          await admitGift(db, world, await giftTo(world, line));

          const { missionaries } = await mappingOf(db, world);
          expect(missionaries).toMatchObject([
            { waiting: [{ gifts: 1, amount: 100 }] },
          ]);

          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [world.tenant],
          );

          const since = async (from: string) =>
            readRows(
              (
                await db.query(
                  "SELECT gifts::int FROM private.accounting_mapping_waiting($1, $2, $3, $4)",
                  [world.tenant, world.entity, from, [missionary]],
                )
              ).rows,
            );

          await expect(since(LAST_OPENING)).resolves.toEqual([{ gifts: 1 }]);
          await expect(since("9999-01-01")).resolves.toEqual([]);
        });
      });

      it("offers the open Funds of the entity and keeps showing a closed one that is in use", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          await feeFund(db, world);
          const missionary = await addMissionary(db, world, "Ada Field");
          await addFund(db, world, "Ada's fund", missionary);
          const used = await addFund(db, world, "Used");
          const unused = await addFund(db, world, "Unused");
          await activate(db, world, [assign(missionary, used)]);
          await setFundOpen(db, used, false);
          await setFundOpen(db, unused, false);

          const { funds } = await mappingOf(db, world);
          expect(funds).toEqual([
            {
              id: world.fund,
              name: "R1a fund",
              restriction_class: "unrestricted",
              is_active: true,
            },
            {
              id: used,
              name: "Used",
              restriction_class: "unrestricted",
              is_active: false,
            },
          ]);
        });
      });
    });

    describe("activating a version", () => {
      it("keeps the rule, the assignments, the policy it stands on, and who did it", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);

          const missionaries = [
            await addMissionary(db, world, "Ada Field"),
            await addMissionary(db, world, "Ben Field"),
          ].toSorted();

          const args = await activation(
            db,
            world,
            missionaries.toReversed().map((id) => assign(id, world.fund)),
          );

          const { data } = await activateWith(db, world.finance, args);

          const [policy] = await rowsOf(
            db,
            "private.accounting_policy_versions",
            [world.tenant],
          );

          const [stored, ...more] = await rowsOf(db, VERSIONS, [world.tenant]);
          expect(more).toEqual([]);
          const content = readText(readRow(stored).content);
          expect(JSON.parse(content)).toEqual({
            rules_version: 1,
            destination: "core_ledger",
            source_family: "posted_contributions",
            contract_version: 1,
            policy: { version: 1, sha256: readRow(policy).content_sha256 },
            rules: {
              designation: "its_own_fund",
              fee_cover: "its_own_fund",
              missionary: "the_assigned_fund",
              missionary_without_a_fund: "needs_mapping",
              missionary_whose_fund_is_closed: "needs_mapping",
            },
            assignments: missionaries.map((id) => assign(id, world.fund)),
          });
          expect(stored).toMatchObject({
            version: 1,
            replaces_version: 0,
            policy_version: 1,
            reason: null,
            content_sha256: sha256(content),
            activated_by: world.finance.user,
            activated_by_assignment_id: world.finance.assignment,
            command_id: args.p_command_id,
          });
          expect(data).toEqual({
            outcome: "applied",
            tenant_id: world.tenant,
            legal_entity_id: world.entity,
            version: 1,
            content_sha256: sha256(content),
            effective_from: readRow(stored).effective_from,
          });

          const audits = (
            await rowsOf(db, "public.audit_logs", [world.tenant])
          ).filter(
            ({ action }) => action === "accounting_fund_mapping_activated",
          );

          expect(audits).toMatchObject([
            {
              user_id: world.finance.user,
              resource_id: world.entity,
              details: {
                assignment_id: world.finance.assignment,
                destination: "core_ledger",
                source_family: "posted_contributions",
                version: 1,
                policy_version: 1,
                content_sha256: sha256(content),
                changed: 2,
                assigned: 2,
                command_id: args.p_command_id,
                correlation_id: args.p_correlation_id,
              },
            },
          ]);
        });
      });

      it("follows with a version that names the one it replaces, and changes only what was named", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);

          const [ada, ben, cy] = [
            await addMissionary(db, world, "Ada"),
            await addMissionary(db, world, "Ben"),
            await addMissionary(db, world, "Cy"),
          ];

          const second = await addFund(db, world);
          await activate(db, world, [
            assign(ada, world.fund),
            assign(ben, world.fund),
          ]);
          const [first] = await rowsOf(db, VERSIONS, [world.tenant]);
          expect(
            (await activate(db, world, [assign(ben, null), assign(cy, second)]))
              .data,
          ).toMatchObject({ outcome: "applied", version: 2 });

          const versions = (
            await rowsOf(db, VERSIONS, [world.tenant])
          ).toSorted((a, b) => readInteger(a.version) - readInteger(b.version));

          expect(versions[0]).toEqual(first);
          expect(versions[1]).toMatchObject({
            version: 2,
            replaces_version: 1,
            reason: "Our accountant asked for this.",
          });
          expect(
            Date.parse(readText(readRow(versions[1]).effective_from)),
          ).toBeGreaterThanOrEqual(
            Date.parse(readText(readRow(first).effective_from)),
          );
          expect(
            new Set(
              (await rowsOf(db, ASSIGNMENTS, [world.tenant]))
                .filter(({ version }) => version === 2)
                .map(({ missionary_id, fund_id }) =>
                  [missionary_id, fund_id].join(","),
                ),
            ),
          ).toEqual(
            new Set([[ada, world.fund].join(","), [cy, second].join(",")]),
          );
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            version: 2,
            versions: [
              { version: 2, reason: "Our accountant asked for this." },
              { version: 1, reason: null },
            ],
          });
        });
      });

      it("refuses what is not one of the entity's own open Funds", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const foreign = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          const closed = await addFund(db, world, "Closed");
          await setFundOpen(db, closed, false);

          const cases: [string, string][] = [
            [await addFund(db, world, "Ada's", missionary), "fund_not_allowed"],
            [await feeFund(db, world), "fund_not_allowed"],
            [foreign.fund, "fund_not_allowed"],
            [randomUUID(), "fund_not_allowed"],
            [closed, "fund_closed"],
          ];

          for (const [fund, reason] of cases) {
            expect(
              (await activate(db, world, [assign(missionary, fund)])).data,
            ).toEqual(refused(reason));
          }

          for (const stranger of [
            randomUUID(),
            await addMissionary(db, foreign, "Elsewhere"),
          ]) {
            for (const fund of [world.fund, null]) {
              expect(
                (await activate(db, world, [assign(stranger, fund)])).data,
              ).toEqual(refused("missionary_unknown"));
            }
          }

          await expect(mappingEffects(db, world.tenant)).resolves.toEqual(
            NOTHING,
          );
        });
      });

      it("refuses a Fund and a missionary of another entity of the same organization", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          const entity = await addEntity(db, world.tenant);
          const elsewhere = { tenant: world.tenant, entity };
          expect(
            (
              await activate(db, world, [
                assign(missionary, await addFund(db, elsewhere)),
              ])
            ).data,
          ).toEqual(refused("fund_not_allowed"));
          expect(
            (
              await activate(db, world, [
                assign(await addMissionary(db, elsewhere, "Ben"), world.fund),
              ])
            ).data,
          ).toEqual(refused("missionary_unknown"));
        });
      });

      it.each<
        [string, (missionary: string, fund: string) => JsonObject[string]]
      >([
        ["no list", () => ({ a: 1 })],
        ["a word in the list", () => ["x"]],
        ["a change without a Fund", (m) => [{ missionary_id: m }]],
        ["a change without a missionary", (_, f) => [{ fund_id: f }]],
        [
          "an id that is none",
          (m) => [{ missionary_id: m, fund_id: "general" }],
        ],
        ["a number as an id", (m) => [{ missionary_id: m, fund_id: 7 }]],
        [
          "a word nobody asked for",
          (m, f) => [{ missionary_id: m, fund_id: f, name: "Ada" }],
        ],
        [
          "one missionary twice",
          (m, f) => [assign(m, f), assign(m.toUpperCase(), null)],
        ],
      ])("refuses %s", async (_what, changes) => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          expect(
            (
              await activate(db, world, [], {
                p_changes: changes(missionary, world.fund),
              })
            ).data,
          ).toEqual(refused("changes_malformed"));
          await expect(mappingEffects(db, world.tenant)).resolves.toEqual(
            NOTHING,
          );
        });
      });

      it("asks for a reason from the second version on, and for a change", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          const change = [assign(missionary, world.fund)];
          expect(
            (await activate(db, world, change, { p_reason: "Because" })).data,
          ).toEqual(refused("reason_not_expected"));
          expect((await activate(db, world, change)).data).toMatchObject(
            APPLIED,
          );
          expect((await activate(db, world, change)).data).toEqual(
            refused("nothing_changed"),
          );
          expect((await activate(db, world, [])).data).toEqual(
            refused("nothing_changed"),
          );

          for (const [p_reason, reason] of [
            [null, "reason_missing"],
            [" \n", "reason_missing"],
            ["x".repeat(501), "reason_too_long"],
          ] as const) {
            expect(
              (
                await activate(db, world, [assign(missionary, null)], {
                  p_reason,
                })
              ).data,
            ).toEqual(refused(reason));
          }
        });
      });

      it("raises on a missing argument and outside read committed", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);

          for (const extra of [
            { p_expected_version: null },
            { p_expected_version: -1 },
            { p_changes: null },
            { p_command_id: null },
            { p_correlation_id: null },
          ]) {
            expect((await activate(db, world, [], extra)).error).toMatchObject({
              code: "22023",
              message: "accounting_mapping_invalid",
            });
          }
        });
      });

      it("answers a repeated command with its first result, also after a newer version", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          const other = await addFund(db, world);
          await activate(db, world, [assign(missionary, world.fund)]);

          const args = await activation(db, world, [assign(missionary, other)]);

          const first = readRow(
            (await activateWith(db, world.finance, args)).data,
          );

          await activate(db, world, [assign(missionary, null)]);
          await setFundOpen(db, other, false);
          const before = await mappingEffects(db, world.tenant);

          expect((await activateWith(db, world.finance, args)).data).toEqual({
            ...first,
            outcome: "exact_replay",
          });

          for (const extra of [
            { p_changes: [assign(missionary, world.fund)] },
            { p_expected_version: 2 },
            { p_reason: "Another reason" },
          ]) {
            expect(
              (await activateWith(db, world.finance, { ...args, ...extra }))
                .data,
            ).toEqual({ outcome: "semantic_conflict" });
          }

          expect((await activateWith(db, world.admin, args)).data).toEqual({
            outcome: "semantic_conflict",
          });
          await expect(mappingEffects(db, world.tenant)).resolves.toEqual(
            before,
          );
        });
      });

      it("refuses a change made against a version that is no longer in force", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          const late = await activation(db, world, []);
          await activate(db, world, [assign(missionary, world.fund)]);
          expect((await activateWith(db, world.finance, late)).data).toEqual({
            outcome: "stale",
            version: 1,
          });
          expect(
            (await activate(db, world, [], { p_expected_version: 5 })).data,
          ).toEqual({ outcome: "stale", version: 1 });
        });
      });

      it("keeps an assignment whose Fund was closed, and lets the others change", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);

          const [ada, ben] = [
            await addMissionary(db, world, "Ada"),
            await addMissionary(db, world, "Ben"),
          ];

          const old = await addFund(db, world, "Old");
          await activate(db, world, [assign(ada, old)]);
          expect((await closeFund(db, world.admin, old)).ok).toBe(true);
          expect(
            (await activate(db, world, [assign(ben, world.fund)])).data,
          ).toMatchObject({ outcome: "applied", version: 2 });
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            missionaries: [
              { id: ada, fund_id: old, needs: "fund_closed" },
              { id: ben, fund_id: world.fund, needs: null },
            ],
          });
        });
      });
    });

    describe("what the database itself refuses", () => {
      it("changes and removes nothing, whoever asks", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          await activate(db, world, [assign(missionary, world.fund)]);
          await role(db, null);

          for (const table of TABLES) {
            for (const sql of [
              `UPDATE ${table} SET version = version`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table} CASCADE`,
            ]) {
              await expect(attempt(db, sql)).resolves.toMatchObject({
                ok: false,
                message: "posted_fact_immutable",
              });
            }

            for (const who of ["anon", "authenticated", "service_role"]) {
              await role(db, who);
              await expect(
                attempt(db, `SELECT 1 FROM ${table}`),
              ).resolves.toMatchObject({ ok: false, code: "42501" });
              await role(db, null);
            }
          }
        });
      });

      it("never gives a written version another assignment, or a text its rows do not say", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);

          const [ada, ben] = [
            await addMissionary(db, world, "Ada"),
            await addMissionary(db, world, "Ben"),
          ];

          await activate(db, world, [assign(ada, world.fund)]);
          await role(db, null);
          await expect(
            attempt(
              db,
              `INSERT INTO ${ASSIGNMENTS} (tenant_id, legal_entity_id, destination, source_family, version, missionary_id, fund_id)
               SELECT tenant_id, legal_entity_id, destination, source_family, version, $2, fund_id
                 FROM ${ASSIGNMENTS} WHERE tenant_id = $1`,
              [world.tenant, ben],
            ),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_mapping_incomplete",
          });

          const copy = (content: string) =>
            attempt(
              db,
              `INSERT INTO ${VERSIONS}
               SELECT (jsonb_populate_record(v, jsonb_build_object(
                 'version', 2, 'replaces_version', 1, 'reason', 'Planted',
                 'command_id', gen_random_uuid(), 'effective_from', clock_timestamp(),
                 'content', c.text, 'content_sha256', encode(sha256(convert_to(c.text, 'UTF8')), 'hex')))).*
                 FROM ${VERSIONS} AS v, LATERAL (SELECT (${content})::text AS text) AS c
                WHERE v.tenant_id = $1`,
              [world.tenant],
            );

          for (const content of [
            "v.content::jsonb",
            'v.content::jsonb || \'{"assignments": [], "destination": "xero"}\'',
            'v.content::jsonb || \'{"assignments": [], "policy": {"version": 9}}\'',
            "v.content::jsonb - 'assignments'",
          ]) {
            await expect(copy(content)).resolves.toMatchObject({
              ok: false,
              message: "accounting_mapping_incomplete",
            });
          }

          await expect(
            copy("v.content::jsonb || '{\"assignments\": []}'"),
          ).resolves.toMatchObject({ ok: true });
        });
      });

      it("takes no fee-cover Fund and no Fund of another entity, even from the owner", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const missionary = await addMissionary(db, world, "Ada");
          const entity = await addEntity(db, world.tenant);

          const elsewhere = await addFund(db, {
            tenant: world.tenant,
            entity,
          });

          await activate(db, world, []);
          await role(db, null);

          for (const fund of [await feeFund(db, world), elsewhere]) {
            await expect(
              attempt(
                db,
                `INSERT INTO ${ASSIGNMENTS} (tenant_id, legal_entity_id, destination, source_family, version, missionary_id, fund_id)
                 VALUES ($1, $2, 'core_ledger', 'posted_contributions', 1, $3, $4)`,
                [world.tenant, world.entity, missionary, fund],
              ),
            ).resolves.toMatchObject({ ok: false, code: "23503" });
          }
        });
      });
    });

    describe("resolving a posted gift line", () => {
      it("gives every line one Fund and the rule that chose it", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const fee = await feeFund(db, world);

          const [ada, ben] = [
            await addMissionary(db, world, "Ada"),
            await addMissionary(db, world, "Ben"),
          ];

          const adaFund = await addFund(db, world, "Ada's", ada);
          const program = await addFund(db, world, "Program");

          const lines = await giftLines(
            db,
            await giftTo(
              world,
              { fund: world.fund, amount: 100 },
              { missionary: ada, amount: 200 },
              { fund: adaFund, amount: 300 },
              { missionary: ben, amount: 400 },
              { fund: fee, fee: true, amount: 50 },
            ),
          );

          await activate(db, world, [assign(ada, program)]);

          const answers = async (version = 1) => {
            const found = await resolve(db, world, version, lines);

            return lines.map((id) => found.find(({ line }) => line === id));
          };

          const first = await answers();
          expect(first).toMatchObject([
            { ...ownFund(world.fund), amount: 100, missionary: null },
            { ...assigned(program), amount: 200, missionary: ada },
            { ...assigned(program), amount: 300, missionary: ada },
            {
              ...waits("missionary_not_assigned"),
              amount: 400,
              missionary: ben,
            },
            { ...ownFund(fee), amount: 50, missionary: null },
          ]);

          await setFundOpen(db, world.fund, false);
          await expect(answers()).resolves.toEqual(first);

          await setFundOpen(db, program, false);
          await expect(answers()).resolves.toMatchObject([
            ownFund(world.fund),
            waits("fund_closed"),
            waits("fund_closed"),
            waits("missionary_not_assigned"),
            ownFund(fee),
          ]);

          await setFundOpen(db, program, true);
          await setFundOpen(db, world.fund, true);
          await activate(db, world, [
            assign(ada, world.fund),
            assign(ben, program),
          ]);
          await expect(answers()).resolves.toEqual(first);
          await expect(answers(2)).resolves.toMatchObject([
            ownFund(world.fund),
            assigned(world.fund),
            assigned(world.fund),
            assigned(program),
            ownFund(fee),
          ]);
        });
      });

      it("does not guess: a line of another entity, an unknown line, a missionary the line leaves open", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const foreign = await preparedWorld(db);
          const ada = await addMissionary(db, world, "Ada");
          const ben = await addMissionary(db, world, "Ben");
          await activate(db, world, [assign(ada, world.fund)]);

          const [toAda] = await giftLines(
            db,
            await giftTo(world, { missionary: ada, amount: 100 }),
          );

          const [abroad] = await giftLines(
            db,
            await giftTo(foreign, { fund: foreign.fund, amount: 100 }),
          );

          const [plain] = await giftLines(
            db,
            await giftTo(world, { fund: world.fund, amount: 100 }),
          );

          for (const unknown of [randomUUID(), readText(abroad)]) {
            await expect(
              resolve(db, world, 1, [unknown]),
            ).resolves.toMatchObject([
              { ...waits("line_unknown"), line: unknown, missionary: null },
            ]);
          }

          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query("SET CONSTRAINTS ALL DEFERRED");

          const snapshot = async (line: unknown, identity: JsonObject) => {
            await db.query(
              "ALTER TABLE public.posted_gift_lines DISABLE TRIGGER posted_gift_lines_no_mutate",
            );
            await db.query(
              `UPDATE public.posted_gift_lines
                  SET purpose_snapshot = jsonb_set(purpose_snapshot, '{identity}', purpose_snapshot -> 'identity' || $2::jsonb)
                WHERE id = $1`,
              [line, JSON.stringify(identity)],
            );
          };

          await snapshot(toAda, { missionary_id: ben });
          await snapshot(plain, { fund_kind: "missionary" });
          await expect(
            resolve(db, world, 1, [readText(toAda), readText(plain)]),
          ).resolves.toMatchObject([
            waits("missionary_unclear"),
            waits("missionary_unclear"),
          ]);

          for (const text of ["Ada", "", "12", `${ada}0`]) {
            await snapshot(toAda, { missionary_id: text });
            await snapshot(plain, { missionary_id: text });
            await expect(
              resolve(db, world, 1, [readText(toAda)]),
            ).resolves.toMatchObject([
              { ...waits("missionary_unclear"), missionary: null },
            ]);
            await expect(
              resolve(db, world, 1, [readText(plain)]),
            ).resolves.toMatchObject([
              { ...waits("missionary_not_assigned"), missionary: null },
            ]);
          }

          const entity = await addEntity(db, world.tenant);
          await db.query(
            `INSERT INTO public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
             VALUES ($1, $2, gen_random_uuid(), $3, $4)`,
            [
              world.tenant,
              entity,
              world.finance.user,
              world.finance.assignment,
            ],
          );
          await db.query(
            `INSERT INTO private.accounting_policy_versions
             SELECT (jsonb_populate_record(p, jsonb_build_object('legal_entity_id', $2::uuid, 'command_id', gen_random_uuid()))).*
               FROM private.accounting_policy_versions AS p WHERE p.tenant_id = $1`,
            [world.tenant, entity],
          );
          await db.query(
            `INSERT INTO ${VERSIONS}
             SELECT (jsonb_populate_record(v, jsonb_build_object('legal_entity_id', $2::uuid, 'command_id', gen_random_uuid(),
                      'content', c.text, 'content_sha256', encode(sha256(convert_to(c.text, 'UTF8')), 'hex')))).*
               FROM ${VERSIONS} AS v,
                    LATERAL (SELECT (v.content::jsonb || '{"assignments": []}')::text AS text) AS c
              WHERE v.tenant_id = $1`,
            [world.tenant, entity],
          );
          await expect(
            resolve(db, { tenant: world.tenant, entity }, 1, [readText(plain)]),
          ).resolves.toMatchObject([
            { ...waits("outside_entity"), missionary: null },
          ]);
        });
      });

      it("answers for the organization that was entered, from a version that exists", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const foreign = await preparedWorld(db);
          await activate(db, foreign, []);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [world.tenant],
          );
          await expect(
            attempt(db, RESOLVE, [foreign.tenant, foreign.entity, 1, []]),
          ).resolves.toMatchObject({
            code: "42501",
            message: "accounting_tenant_not_entered",
          });
          await expect(
            attempt(db, RESOLVE, [world.tenant, world.entity, 1, []]),
          ).resolves.toMatchObject({
            message: "accounting_mapping_version_unknown",
          });
          await expect(
            attempt(
              db,
              "SELECT * FROM private.accounting_mapping_waiting($1, $2, '2020-01-01', '{}')",
              [foreign.tenant, foreign.entity],
            ),
          ).resolves.toMatchObject({ code: "42501" });
        });
      });
    });

    describe("the coverage manifest", () => {
      it("adds up to Source Coverage and Canonical Effect, and names what waits", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const fee = await feeFund(db, world);
          const ada = await addMissionary(db, world, "Ada");
          const adaFund = await addFund(db, world, "Ada's", ada);
          await activate(db, world, []);

          const gift = await giftTo(
            world,
            { fund: world.fund, amount: 700 },
            { fund: adaFund, amount: 300 },
            { fund: fee, fee: true, amount: 30 },
          );

          const plain = await giftTo(world, { fund: world.fund, amount: 40 });

          const intents = [
            await admitGift(db, world, gift),
            await admitGift(db, world, plain),
          ];

          const waiting = await coverage(db, world, 1, intents);
          expect(waiting).toMatchObject({
            outcome: "needs_mapping",
            problem: null,
            content: {
              mapping: { version: 1 },
              totals: [
                {
                  currency: "usd",
                  source_coverage: 1070,
                  canonical_effect: 1070,
                  resolved: 770,
                  needs_mapping: 300,
                },
              ],
            },
          });
          expect(waiting.digest).toBe(sha256(readText(waiting.text)));
          expect(
            listed(readRow(waiting.content).units)
              .filter((unit) => "needs_mapping" in unit)
              .map(({ amount, needs_mapping }) => [amount, needs_mapping]),
          ).toEqual([[300, "missionary_not_assigned"]]);
          await expect(
            coverage(db, world, 1, [...intents.toReversed(), ...intents]),
          ).resolves.toEqual(waiting);

          await activate(db, world, [assign(ada, world.fund)]);
          await expect(coverage(db, world, 1, intents)).resolves.toEqual(
            waiting,
          );
          const covered = await coverage(db, world, 2, intents);
          expect(covered).toMatchObject({
            outcome: "covered",
            content: { totals: [{ resolved: 1070, needs_mapping: 0 }] },
          });
          expect(covered.digest).not.toBe(waiting.digest);
        });
      });

      it("stops instead of answering when the proof does not hold", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const other = await addFund(db, world);
          await activate(db, world, []);

          const intents = [
            await admitGift(
              db,
              world,
              await giftTo(world, { fund: world.fund, amount: 100 }),
            ),
            await admitGift(
              db,
              world,
              await giftTo(world, { fund: world.fund, amount: 200 }),
            ),
          ];

          const none = { outcome: null, content: null, digest: null };

          for (const asked of [null, [], [null], [...intents, randomUUID()]]) {
            await expect(coverage(db, world, 1, asked)).resolves.toMatchObject({
              ...none,
              problem: "posting_intent_unknown",
            });
          }

          await expect(coverage(db, world, 9, intents)).resolves.toMatchObject({
            ...none,
            problem: "mapping_version_unknown",
          });

          await db.query("SAVEPOINT uncovered");
          await db.query(
            "ALTER TABLE private.accounting_coverage_units DISABLE TRIGGER accounting_coverage_units_no_mutate",
          );
          await db.query(
            "DELETE FROM private.accounting_coverage_units WHERE posting_intent_id = $1",
            [intents[0]],
          );
          await expect(coverage(db, world, 1, intents)).resolves.toMatchObject({
            ...none,
            problem: "amounts_differ",
          });
          await db.query("ROLLBACK TO SAVEPOINT uncovered");

          const planted: [string, string, string][] = [
            [
              "private.accounting_coverage_units",
              "amount = amount - 1",
              "amounts_differ",
            ],
            [
              "private.accounting_effect_lines",
              "credit_amount = credit_amount + 1",
              "amounts_differ",
            ],
            [
              "private.accounting_effect_lines",
              `fund_id = '${other}'`,
              "fund_differs",
            ],
          ];

          for (const [table, change, problem] of planted) {
            await db.query("SAVEPOINT planted");
            await db.query(
              `ALTER TABLE ${table} DISABLE TRIGGER ${table.slice("private.".length)}_no_mutate`,
            );
            await db.query(
              `UPDATE ${table} SET ${change} WHERE posting_intent_id = $1 ${
                table.endsWith("lines") ? "AND credit_amount IS NOT NULL" : ""
              }`,
              [intents[0]],
            );
            await expect(
              coverage(db, world, 1, intents),
            ).resolves.toMatchObject({ ...none, problem });
            await db.query("ROLLBACK TO SAVEPOINT planted");
          }

          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            "ALTER TABLE private.accounting_coverage_units DISABLE TRIGGER USER",
          );
          await db.query(
            `UPDATE private.accounting_coverage_units AS u
                SET posted_gift_line_id = o.posted_gift_line_id
               FROM private.accounting_coverage_units AS o
              WHERE u.posting_intent_id = $1 AND o.posting_intent_id = $2`,
            intents,
          );
          await expect(coverage(db, world, 1, intents)).resolves.toMatchObject({
            ...none,
            problem: "line_covered_twice",
          });
        });
      });

      it("conserves every amount and answers every line once, for any gifts, Funds and assignments", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const fee = await feeFund(db, world);

          const programs = [
            world.fund,
            await addFund(db, world, "Second"),
            await addFund(db, world, "Third"),
          ];

          const missionaries: { id: string; fund: string }[] = [];

          for (const name of ["Ada", "Ben", "Cy"]) {
            const id = await addMissionary(db, world, name);
            missionaries.push({ id, fund: await addFund(db, world, name, id) });
          }

          let version = 0;

          await fc.assert(
            fc.asyncProperty(
              fc.array(
                fc.record({
                  lines: fc.array(
                    fc.record({
                      to: fc.nat({ max: 5 }),
                      amount: fc.integer({ min: 1, max: 9_999_999 }),
                    }),
                    { minLength: 1, maxLength: 4 },
                  ),
                  fee: fc.option(fc.integer({ min: 1, max: 999 }), { nil: 0 }),
                }),
                { minLength: 1, maxLength: 3 },
              ),
              fc.tuple(
                fc.option(fc.nat({ max: 2 })),
                fc.option(fc.nat({ max: 2 })),
                fc.option(fc.nat({ max: 2 })),
              ),
              fc.option(fc.nat({ max: 2 })),
              async (gifts, choices, closed) => {
                const changes: Change[] = missionaries.map(({ id }, index) =>
                  assign(id, programs[choices[index] ?? -1] ?? null),
                );

                const { data } = await activate(db, world, changes);
                const { outcome, reason } = readRow(data);
                version += outcome === "applied" ? 1 : 0;
                expect(reason ?? "applied").toMatch(
                  /^(applied|nothing_changed)$/u,
                );
                const shut = closed === null ? undefined : programs[closed];

                const intents: string[] = [];
                const expected = new Map<string, JsonObject>();

                for (const { lines, fee: cover } of gifts) {
                  const drawn = lines.map(({ to, amount }) => ({
                    amount,
                    fund: programs[to] ?? missionaries[to - 3]?.fund ?? "",
                    missionary: to < 3 ? undefined : to - 3,
                  }));

                  const gift = await giftTo(
                    world,
                    ...drawn.map(({ amount, fund }) => ({ amount, fund })),
                    ...(cover > 0
                      ? [{ amount: cover, fund: fee, fee: true }]
                      : []),
                  );

                  for (const [index, id] of (
                    await giftLines(db, gift)
                  ).entries()) {
                    const line = drawn[index];

                    if (line === undefined) {
                      expected.set(id, {
                        amount: cover,
                        fund_id: fee,
                        basis: "fixed_rule",
                      });
                    } else if (line.missionary === undefined) {
                      expected.set(id, {
                        amount: line.amount,
                        fund_id: line.fund,
                        basis: "fixed_rule",
                      });
                    } else {
                      const target = changes[line.missionary]?.fund_id ?? null;
                      const lost = target !== null && target === shut;

                      expected.set(
                        id,
                        target === null || lost
                          ? {
                              amount: line.amount,
                              needs_mapping: lost
                                ? "fund_closed"
                                : "missionary_not_assigned",
                            }
                          : {
                              amount: line.amount,
                              fund_id: target,
                              basis: "assignment",
                            },
                      );
                    }
                  }

                  intents.push(await admitGift(db, world, gift));
                }

                if (shut) {
                  await setFundOpen(db, shut, false);
                }

                const answer = await coverage(db, world, version, intents);
                await expect(
                  coverage(db, world, version, intents.toReversed()),
                ).resolves.toEqual(answer);

                if (shut) {
                  await setFundOpen(db, shut, true);
                }

                const units = listed(readRow(answer.content).units);
                expect(
                  new Map(
                    units.map(
                      ({
                        posted_gift_line_id,
                        posting_intent_id: _intent,
                        currency: _currency,
                        ...rest
                      }) => [readText(posted_gift_line_id), rest],
                    ),
                  ),
                ).toEqual(expected);
                expect(units).toHaveLength(expected.size);

                const sum = (keep: (unit: JsonObject) => boolean) =>
                  [...expected.values()]
                    .filter(keep)
                    .reduce((all, { amount }) => all + readInteger(amount), 0);

                const waiting = sum((unit) => "needs_mapping" in unit);
                expect(readRow(answer.content).totals).toEqual([
                  {
                    currency: "usd",
                    source_coverage: sum(() => true),
                    canonical_effect: sum(() => true),
                    resolved: sum((unit) => "fund_id" in unit),
                    needs_mapping: waiting,
                  },
                ]);
                expect(answer.outcome).toBe(
                  waiting > 0 ? "needs_mapping" : "covered",
                );
              },
            ),
            { numRuns: 25 },
          );
        });
      }, 240_000);
    });

    describe("Giving never notices", () => {
      it("lets no function outside accounting read or lock the mapping", async () => {
        const { rows } = await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || p.proname AS name
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.prosrc ~ '(accounting_mapping|accounting_fund_mapping)'
            ORDER BY 1`,
        );

        expect(rows.map(({ name }) => name)).toEqual([
          "private.accounting_close_content",
          "private.accounting_gift_admission",
          "private.accounting_gift_kind",
          "private.accounting_mapping_complete",
          "private.accounting_mapping_coverage",
          "private.accounting_mapping_in_force",
          "private.accounting_mapping_resolution",
          "private.accounting_named_check",
          "private.accounting_opening_dispute_funds",
          "private.accounting_opening_payment_funds",
          "private.accounting_program_fund",
          "private.accounting_refund_candidate",
          "private.accounting_release_candidate",
          "private.accounting_release_complete",
          "private.accounting_terms_line",
          "private.accounting_terms_sets",
          "private.accounting_year_record",
          "public.activate_accounting_fund_mapping",
          "public.read_accounting_fund_mapping",
          "tenant_guard.activate_accounting_fund_mapping",
          "tenant_guard.create_accounting_release",
          "tenant_guard.hard_close_accounting_period",
          "tenant_guard.read_accounting_donor_terms",
          "tenant_guard.read_accounting_fund_mapping",
          "tenant_guard.read_accounting_placed_gifts",
          "tenant_guard.read_accounting_release_review",
        ]);
      });

      it("keeps a gift toward a missionary waiting while the books are only being prepared, mapped or not", async () => {
        await inTx(db, async () => {
          const world = await preparedWorld(db);
          const ada = await addMissionary(db, world, "Ada");
          await activate(db, world, [assign(ada, world.fund)]);
          const gift = await giftTo(world, { missionary: ada, amount: 100 });
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [world.tenant],
          );

          const { rows } = await db.query(
            "SELECT kind FROM private.accounting_gift_kind($1, $2)",
            [world.tenant, gift],
          );

          expect(rows).toEqual([{ kind: "gift_toward_missionary" }]);
        });
      });
    });

    describe("two people at once", () => {
      it("lets one of two activations through, whoever comes first", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2, pid }) => {
          const mine = await activation(s1, world, []);
          const theirs = await activation(s2, world, []);
          expect(
            (await activateWith(s1, world.finance, mine)).data,
          ).toMatchObject(APPLIED);
          const waiting = activateWith(s2, world.admin, theirs);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual({
            outcome: "stale",
            version: 1,
          });
          await s2.query("COMMIT");
          await expect(mappingEffects(db, world.tenant)).resolves.toEqual({
            versions: 1,
            assignments: 0,
            audits: 1,
          });
        });
      });

      it("refuses a Fund that Giving is closing at that moment", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2, pid }) => {
          const ada = await addMissionary(s1, world, "Ada");
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          const args = await activation(s2, world, [assign(ada, world.fund)]);
          expect((await closeFund(s1, world.admin, world.fund)).ok).toBe(true);
          const waiting = activateWith(s2, world.finance, args);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(refused("fund_closed"));
          await s2.query("COMMIT");
          await expect(mappingEffects(db, world.tenant)).resolves.toEqual(
            NOTHING,
          );
        });
      });

      it("lets Giving close a Fund right after it was mapped, and then says so", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2, pid }) => {
          const ada = await addMissionary(s1, world, "Ada");
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          expect(
            (await activate(s1, world, [assign(ada, world.fund)])).data,
          ).toMatchObject(APPLIED);
          const waiting = closeFund(s2, world.admin, world.fund);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).ok).toBe(true);
          await s2.query("COMMIT");
          await db.query("BEGIN");
          await expect(mappingOf(db, world)).resolves.toMatchObject({
            missionaries: [{ needs: "fund_closed" }],
          });
          await db.query("ROLLBACK");
        });
      });

      const expectStartedWithMapping = async (world: World) => {
        await db.query("BEGIN");
        await expect(mappingOf(db, world)).resolves.toMatchObject({
          books: "started",
          version: 1,
        });
        await db.query("ROLLBACK");
      };

      it("activates after a start of the books that came first", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2, pid }) => {
          const args = await activation(s2, world, []);
          expect((await start(s1, world)).data).toMatchObject(APPLIED);
          const waiting = activateWith(s2, world.finance, args);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expectStartedWithMapping(world);
        });
      });

      it("starts the books after an activation that came first", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2, pid }) => {
          const starting = await approval(s2, world);
          await whileBooksCanStart(s2, async () => {
            expect((await activate(s1, world, [])).data).toMatchObject(APPLIED);

            const waiting = callBooks(
              s2,
              world.finance,
              "approve_native_books",
              starting,
            );

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).data).toMatchObject(APPLIED);
          });
          await s2.query("COMMIT");
          await expectStartedWithMapping(world);
        });
      });

      it("stands on the policy that a person beside it is confirming", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2, pid }) => {
          const args = await activation(s2, world, []);
          const admin = world.finance;
          expect(
            (
              await confirm(s1, world, {
                refunds: "separate_reduction_line",
                lost_disputes: "within_contribution_income",
                native_books: NATIVE_POLICY.native_books,
              })
            ).data,
          ).toMatchObject(APPLIED);
          const waiting = activateWith(s2, admin, args);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expect(
            rowsOf(db, VERSIONS, [world.tenant]),
          ).resolves.toMatchObject([{ policy_version: 2 }]);
        });
      });

      it("never makes Giving wait: a gift is posted beside an open activation", async () => {
        await withTwoSessions(db, committed, async ({ world, s1, s2 }) => {
          const ada = await addMissionary(s1, world, "Ada");
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          expect(
            (await activate(s1, world, [assign(ada, world.fund)])).data,
          ).toMatchObject(APPLIED);
          await s2.query("SET LOCAL lock_timeout = '2s'");

          const gift = await effectsKit(s2).gift(world, [
            { missionary: ada, amount: 100 },
            { fund: world.fund, amount: 100 },
          ]);

          expect(readText(gift)).not.toBe("");
          await s2.query("COMMIT");
          await launch(s1, "COMMIT");
        });
      });
    });
  },
);
