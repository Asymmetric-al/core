import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  adding,
  missionary,
  peopleOrg,
  supportAssignment,
} from "../issue-1133/people-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import {
  savePerson,
  withPeopleSessions,
} from "../issue-1139/support-roles-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { migrationBody } from "../issue-2674/harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, redoing, undoing } from "../issue-1133/field-files";
import {
  NOTHING,
  accountOf,
  contentOf,
  linkOf,
  listOf,
  publish,
  startsAt,
} from "./support-publication-harness";

const FILE = "20270357366792_al1161_publication_off.sql";
const LONG_AGO = "'2000-01-01'";
const TOMORROW = "now() + interval '1 day'";
const ABSENT = "support_account_not_found";
const EFFECTIVE: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

const BALANCE_MUST_NOT_RUN = `CREATE OR REPLACE FUNCTION private.field_account_live_balance(
     p_tenant_id uuid, p_field_account_id uuid)
     RETURNS TABLE (amount_minor numeric, pending_count bigint) LANGUAGE plpgsql STABLE SET search_path='' AS $$
     BEGIN RAISE EXCEPTION 'a view that shows no balance must never compute one'; END $$`;

const sqlOf = (name: string) => migrationBody(`supabase/migrations/${name}`);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1161 finance turns off what missionaries can see",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function world() {
      const org = await peopleOrg(db);
      const reader = await missionary(db, org);
      await savePerson(db, org.finance, adding(org.x, reader.worker));

      return { ...org, reader };
    }

    async function versionsOf(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT to_jsonb(p) AS row FROM private.field_account_publications AS p
              WHERE p.tenant_id = $1 ORDER BY p.version`,
            [tenant],
          )
        ).rows,
      ).map(({ row }) => row);
    }

    it("saves off as the next decision, and leaves every earlier one as it was", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const correlationId = randomUUID();

        const { service } = fieldAccountsFor(db, org.finance, {
          correlationId,
        });

        const off = {
          legalEntityId: org.entity,
          expectedVersion: 1,
          profile: "hidden",
          commandId: randomUUID(),
        };

        await publish(db, org.finance, org.entity, "balance_and_activity");
        const [first] = await versionsOf(org.tenant);

        await expect(
          service.savePublication({ ...off, expectedVersion: 0 }),
        ).resolves.toEqual({ outcome: "stale" });
        await expect(service.savePublication(off)).resolves.toEqual({
          outcome: "applied",
          version: 2,
          superseded: false,
        });
        await expect(service.readPublication()).resolves.toEqual({
          outcome: "found",
          legalEntities: [
            {
              id: org.entity,
              name: "Quiet Org Inc.",
              version: 2,
              profile: "hidden",
              effectiveAt: EFFECTIVE,
            },
          ],
        });
        await expect(
          service.savePublication({ ...off, profile: "activity_only" }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
        await expect(service.savePublication(off)).resolves.toEqual({
          outcome: "exact_replay",
          version: 2,
          superseded: false,
        });

        await publish(db, org.finance, org.entity, "activity_only");
        await expect(service.savePublication(off)).resolves.toEqual({
          outcome: "exact_replay",
          version: 2,
          superseded: true,
        });

        const versions = await versionsOf(org.tenant);
        expect(versions).toMatchObject([
          { version: 1, profile: "balance_and_activity" },
          { version: 2, profile: "hidden", recorded_by: org.finance.user },
          { version: 3, profile: "activity_only" },
        ]);
        expect(versions[0]).toEqual(first);

        await expect(
          db.query(
            `SELECT details->>'version' AS version, details->>'profile' AS profile
               FROM public.audit_logs
              WHERE tenant_id = $1 AND action = 'field_account_publication_changed'
                AND details->>'correlation_id' = $2`,
            [org.tenant, correlationId],
          ),
        ).resolves.toMatchObject({
          rows: [{ version: "2", profile: "hidden" }],
        });
      });
    });

    it("needs the same right, legal entity and recent sign-in as any other view", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const other = await oneEntityTenant(db);

        const off = {
          legalEntityId: org.entity,
          expectedVersion: 0,
          profile: "hidden",
          commandId: randomUUID(),
        };

        for (const who of [
          await staff(db, org, "development"),
          await missionary(db, org),
          other.finance,
        ]) {
          await expect(
            fieldAccountsFor(db, who).service.savePublication(off),
          ).resolves.toEqual(NOTHING);
        }

        await role(db, null);
        await db.query(`CREATE FUNCTION pg_temp.prove_nothing() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN NEW.proved_at := clock_timestamp() - interval '1 day'; RETURN NEW; END $$`);
        await db.query(
          `CREATE TRIGGER stale BEFORE INSERT OR UPDATE ON private.staff_session_proofs
             FOR EACH ROW EXECUTE FUNCTION pg_temp.prove_nothing()`,
        );
        await expect(
          fieldAccountsFor(db, org.finance).service.savePublication(off),
        ).resolves.toMatchObject({
          outcome: "unavailable",
          cause: { hint: "FRESH_PROOF_REQUIRED" },
        });
        await expect(versionsOf(org.tenant)).resolves.toEqual([]);
      });
    });

    it.each<[string, string[]]>([
      ["nobody has chosen a view", []],
      ["finance turned it off", ["balance_and_activity", "hidden"]],
      ["finance chose to show nothing from the first day", ["hidden"]],
      ["finance turned it off twice", ["activity_only", "hidden", "hidden"]],
    ])(
      "gives somebody with access no link, no list and no account, started or not, while %s",
      async (_, profiles) => {
        await inTx(db, async () => {
          const org = await world();
          const account = await accountOf(db, org.x);
          const stranger = await missionary(db, org);
          await db.query(BALANCE_MUST_NOT_RUN);

          for (const profile of profiles) {
            await publish(db, org.finance, org.entity, profile);
          }

          for (const start of ["NULL", TOMORROW, LONG_AGO]) {
            await db.query(startsAt(start));

            for (const who of [org.reader, stranger]) {
              await expect(linkOf(db, who)).resolves.toEqual({
                outcome: "not_found",
              });
              await expect(listOf(db, who)).resolves.toEqual(NOTHING);
              await expect(contentOf(db, who, account)).resolves.toBe(ABSENT);
            }
          }
        });
      },
    );

    it.each(["activity_only", "balance_and_activity"])(
      "says that an account hasn't started yet only while finance shows it: %s",
      async (profile) => {
        await inTx(db, async () => {
          const org = await world();
          const account = await accountOf(db, org.x);

          for (const start of ["NULL", TOMORROW]) {
            await db.query(startsAt(start));
            await publish(db, org.finance, org.entity, profile);
            await expect(linkOf(db, org.reader)).resolves.toEqual({
              outcome: "offered",
            });
            await expect(listOf(db, org.reader)).resolves.toMatchObject({
              answer: {
                accounts: [
                  {
                    fieldAccountId: account,
                    legalEntityName: "Quiet Org Inc.",
                    currency: "usd",
                    status: "not_started",
                  },
                ],
              },
            });
            await expect(contentOf(db, org.reader, account)).resolves.toEqual({
              status: "not_started",
            });

            await publish(db, org.finance, org.entity, "hidden");
            await expect(listOf(db, org.reader)).resolves.toEqual(NOTHING);
          }
        });
      },
    );

    it("shows somebody with access in two legal entities only the one that is on, and never names the other", async () => {
      await inTx(db, async () => {
        const org = await world();
        const branch = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);

        const z = await supportAssignment(
          db,
          { ...org, entity: branch },
          "Branch work",
        );

        const neighbour = await missionary(db, org);
        await savePerson(db, org.finance, adding(z, org.reader.worker));
        await savePerson(db, org.finance, adding(z, neighbour.worker));
        const home = await accountOf(db, org.x);
        const away = await accountOf(db, z);
        await role(db, null);
        await db.query(startsAt(LONG_AGO));

        const names = async (who: typeof neighbour) => {
          const own = await listOf(db, who);

          return own.outcome === "found" && own.answer.state === "found"
            ? own.answer.accounts.map(({ legalEntityName }) => legalEntityName)
            : own.outcome;
        };

        await publish(db, org.finance, org.entity, "balance_and_activity");

        for (const profile of [null, "hidden"]) {
          if (profile) {
            await publish(db, org.finance, branch, profile);
          }

          await expect(linkOf(db, org.reader)).resolves.toEqual({
            outcome: "offered",
          });
          const own = await listOf(db, org.reader);
          expect(own).toMatchObject({
            answer: {
              accounts: [
                { fieldAccountId: home, balance: { amountMinor: "0" } },
              ],
            },
          });

          for (const hidden of ["Second", branch, away, z]) {
            expect(JSON.stringify(own)).not.toContain(hidden);
          }

          await expect(contentOf(db, org.reader, away)).resolves.toBe(ABSENT);
          await expect(linkOf(db, neighbour)).resolves.toEqual({
            outcome: "not_found",
          });
          await expect(names(neighbour)).resolves.toBe(NOTHING.outcome);
        }

        await publish(db, org.finance, branch, "activity_only");
        await expect(names(org.reader)).resolves.toEqual([
          "Quiet Org Inc.",
          "Second Inc.",
        ]);
        await expect(names(neighbour)).resolves.toEqual(["Second Inc."]);

        await publish(db, org.finance, org.entity, "hidden");
        await expect(names(org.reader)).resolves.toEqual(["Second Inc."]);

        await publish(db, org.finance, branch, "hidden");
        await expect(names(org.reader)).resolves.toBe(NOTHING.outcome);
        await expect(linkOf(db, org.reader)).resolves.toEqual({
          outcome: "not_found",
        });
      });
    });

    it("gives the content of a published, started account to nobody without access to it", async () => {
      await inTx(db, async () => {
        const org = await world();
        const account = await accountOf(db, org.x);
        const stranger = await missionary(db, org);
        await db.query(startsAt(LONG_AGO));
        await publish(db, org.finance, org.entity, "balance_and_activity");

        await expect(contentOf(db, org.reader, account)).resolves.toMatchObject(
          { status: "published", balance: { amountMinor: "0" } },
        );
        await expect(contentOf(db, stranger, account)).resolves.toBe(ABSENT);
      });
    });

    it("names no account while two that finance shows look the same, and doesn't count the ones it hides", async () => {
      await inTx(db, async () => {
        const org = await world();
        const branch = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);

        const z = await supportAssignment(
          db,
          { ...org, entity: branch },
          "Branch work",
        );

        for (const assignment of [org.y, z]) {
          await savePerson(
            db,
            org.finance,
            adding(assignment, org.reader.worker),
          );
        }

        const away = await accountOf(db, z);
        await publish(db, org.finance, branch, "activity_only");
        await publish(db, org.finance, org.entity, "activity_only");
        await expect(listOf(db, org.reader)).resolves.toEqual({
          outcome: "found",
          answer: { state: "multiple" },
        });
        await expect(linkOf(db, org.reader)).resolves.toEqual({
          outcome: "offered",
        });

        await publish(db, org.finance, org.entity, "hidden");
        const own = await listOf(db, org.reader);
        expect(own).toMatchObject({
          answer: { state: "found", accounts: [{ fieldAccountId: away }] },
        });
        expect(JSON.stringify(own)).not.toContain("Quiet Org");
      });
    });

    it("never makes a visit wait for a save, and hides the account from the first visit after it", async () => {
      await withPeopleSessions(db, async (org, { s1, s2 }) => {
        await committed(db, async () => {
          await publish(db, org.finance, org.entity, "activity_only");
        });
        await s2.query("SET LOCAL lock_timeout = '2s'");

        await publish(s1, org.finance, org.entity, "hidden");
        await expect(linkOf(s2, org.who)).resolves.toEqual({
          outcome: "offered",
        });
        await expect(listOf(s2, org.who)).resolves.toMatchObject({
          outcome: "found",
        });

        await launch(s1, "COMMIT");
        await expect(linkOf(s2, org.who)).resolves.toEqual({
          outcome: "not_found",
        });
        await expect(listOf(s2, org.who)).resolves.toEqual(NOTHING);
      });
    });

    it("can go back and forward again while every view shows something, and stays once one was turned off", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await publish(db, org.finance, org.entity, "activity_only");
        const kept = await versionsOf(org.tenant);
        await db.query("SET LOCAL search_path = ''");
        const before = await catalogOf(db);

        for (const name of undoing(filesFrom(FILE))) {
          await db.query(sqlOf(name));
        }

        await expect(catalogOf(db)).resolves.not.toEqual(before);

        for (const name of redoing(filesFrom(FILE))) {
          await db.query(sqlOf(name));
        }

        await expect(catalogOf(db)).resolves.toEqual(before);
        await expect(versionsOf(org.tenant)).resolves.toEqual(kept);

        await publish(db, org.finance, org.entity, "hidden");
        await publish(db, org.finance, org.entity, "activity_only");

        for (const later of undoing(filesFrom(FILE)).slice(0, -1)) {
          await db.query(sqlOf(later));
        }

        await expect(
          attempt(db, sqlOf(`rollback_${FILE}`)),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "publication_was_turned_off",
        });
      });
    });
  },
);
