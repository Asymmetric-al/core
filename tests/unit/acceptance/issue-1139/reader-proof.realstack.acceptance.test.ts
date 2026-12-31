import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { Client as Database } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  WORKER_NAME,
  adding,
  missionary,
  peopleOrg,
  plantAssociation,
  plantEnd,
  supportAssignment,
} from "../issue-1133/people-harness";
import { reviewerFor } from "../issue-1184/expense-program-harness";
import { revoke } from "../issue-2681/eve-human-commands-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  endAssociation,
  nameReviewer,
  savePerson,
  supportRoles,
  withPeopleSessions,
  withdrawAccess,
} from "./support-roles-harness";
import type { SupportRoles } from "./support-roles-harness";

type Scope = { tenant: string; entity: string };

type PeopleWorld = Parameters<Parameters<typeof withPeopleSessions>[1]>[0];

const ANY_DIGEST: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1139 the proof of who takes part and who can open each Field Account",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function proofOf({ tenant, entity }: Scope, currency = "usd") {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT * FROM private.field_support_reader_proof($1, $2, $3)",
            [tenant, entity, currency],
          )
        ).rows[0],
      );
    }

    const digestOf = async (scope: Scope, currency?: string) =>
      readText((await proofOf(scope, currency)).proof_sha256);

    async function faultsOf(
      { tenant, entity }: Scope,
      proof: string | null,
      { currency = "usd", session = db } = {},
    ) {
      await role(session, null);

      return readRow(
        (
          await session.query(
            "SELECT private.field_support_reader_faults($1, $2, $3, $4) AS faults",
            [tenant, entity, currency, proof],
          )
        ).rows[0],
      ).faults;
    }

    it("counts who takes part, who can open an account and which accounts nobody can open, and carries no name or ID", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        await supportAssignment(db, org, "Nobody yet");
        const proof = await proofOf(org);

        expect(proof).toEqual({
          support_assignments: "3",
          taking_part: "3",
          with_access: "2",
          nobody_can_open: "1",
          proof_sha256: ANY_DIGEST,
        });

        for (const hidden of [WORKER_NAME, org.x, org.reader.assignment]) {
          expect(JSON.stringify(proof)).not.toContain(hidden);
        }
      });
    });

    it.each<[string, (org: SupportRoles) => Promise<void>]>([
      [
        "somebody starts to take part",
        async (org) => {
          await savePerson(
            db,
            org.finance,
            adding(org.y, org.spouse.worker, { giveAccess: false }),
          );
        },
      ],
      [
        "somebody no longer takes part",
        async (org) => {
          await endAssociation(db, org.finance, org.x, org.spouse.party);
        },
      ],
      [
        "somebody gets access",
        async (org) => {
          await savePerson(
            db,
            org.finance,
            adding(org.x, org.spouse.worker, { associate: false }),
          );
        },
      ],
      [
        "somebody loses access",
        async (org) => {
          await withdrawAccess(db, org.finance, org.x, org.reader);
        },
      ],
      [
        "access is withdrawn and given again",
        async (org) => {
          await withdrawAccess(db, org.finance, org.x, org.reader);
          await savePerson(
            db,
            org.finance,
            adding(org.x, org.reader.worker, { associate: false }),
          );
        },
      ],
      [
        "the login of somebody with access ends",
        async (org) => {
          await role(db, null);
          await revoke(db, org.reader);
        },
      ],
      [
        "there is one more support assignment",
        async (org) => {
          await supportAssignment(db, org, "Assignment Z");
        },
      ],
    ])("no longer stands once %s", async (_, change) => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const reviewed = await digestOf(org);
        await expect(faultsOf(org, reviewed)).resolves.toEqual([]);

        await change(org);

        await expect(faultsOf(org, reviewed)).resolves.toEqual([
          "readers_changed",
        ]);
        await expect(faultsOf(org, await digestOf(org))).resolves.toEqual([]);
      });
    });

    it("still stands when an optional part changes: another expense reviewer, or what missionaries may see", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const reviewed = await digestOf(org);
        const reviewer = await reviewerFor(db, org);

        await nameReviewer(db, { ...org, reviewer }, 1);
        await expect(
          fieldAccountsFor(db, org.finance).service.savePublication({
            legalEntityId: org.entity,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });

        await expect(faultsOf(org, reviewed)).resolves.toEqual([]);
      });
    });

    it("covers one currency of one legal entity of one organization, and never stands for another", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const other = await peopleOrg(db);
        const branch = { ...org, entity: await addEntity(db, org.tenant) };
        await grantAllEntities(db, org.finance);
        const reviewed = await digestOf(org);

        await savePerson(
          db,
          other.finance,
          adding(other.x, (await missionary(db, other)).worker),
        );
        await supportAssignment(db, branch, "Branch work");
        await expect(faultsOf(org, reviewed)).resolves.toEqual([]);

        for (const [scope, currency] of [
          [other, "usd"],
          [branch, "usd"],
          [org, "eur"],
          [{ ...org, tenant: other.tenant }, "usd"],
        ] as const) {
          await expect(
            faultsOf(scope, reviewed, { currency }),
          ).resolves.toEqual(["readers_changed"]);
        }
      });
    });

    it("counts an account in a second currency for that currency alone", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const reviewed = await digestOf(org);

        await role(db, null);
        await db.query(
          `INSERT INTO private.field_account_default_currencies
             (tenant_id, legal_entity_id, version, currency, effective_from, confirmed_by, confirmed_by_assignment_id, command_id)
           SELECT tenant_id, legal_entity_id, 2, 'eur', now(), confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
             FROM private.field_account_default_currencies WHERE tenant_id = $1`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.field_accounts (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
           VALUES ($1, $2, $3, 'eur', 2)`,
          [org.tenant, org.entity, org.y],
        );

        await expect(faultsOf(org, reviewed)).resolves.toEqual([]);
        await expect(proofOf(org, "eur")).resolves.toMatchObject({
          support_assignments: "1",
          taking_part: "1",
          with_access: "1",
        });
      });
    });

    it("moves with what people record, not with the clock or the session's time zone", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const leaving = await missionary(db, org);

        const participant = await plantAssociation(
          db,
          org,
          org.x,
          leaving.party,
          "2026-01-01T00:00:00Z",
        );

        const soon = readText(
          readRow(
            (
              await db.query(
                "SELECT (clock_timestamp() + interval '3 seconds')::text AS at",
              )
            ).rows[0],
          ).at,
        );

        await plantEnd(db, org, org.x, participant, soon);
        const before = await proofOf(org);
        expect(before).toMatchObject({ taking_part: "4" });

        await db.query(
          "SELECT pg_sleep_until($1::timestamptz + interval '10 milliseconds')",
          [soon],
        );
        await db.query("SET LOCAL TimeZone = 'Asia/Jakarta'");

        await expect(proofOf(org)).resolves.toEqual({
          ...before,
          taking_part: "3",
        });
        await expect(
          faultsOf(org, readText(before.proof_sha256)),
        ).resolves.toEqual([]);
      });
    });

    it.each([
      ["no proof", null],
      ["an empty proof", ""],
      ["a made-up proof", "0".repeat(64)],
    ])("objects to %s", async (_, proof) => {
      await inTx(db, async () => {
        await expect(faultsOf(await supportRoles(db), proof)).resolves.toEqual([
          "readers_changed",
        ]);
      });
    });

    it("answers the guard for the organization it is in, and no request role at all", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const other = await peopleOrg(db);
        const reviewed = await digestOf(org);

        const asked = (scope: Scope) =>
          attempt(
            db,
            "SELECT private.field_support_reader_faults($1, $2, 'usd', $3) AS faults",
            [scope.tenant, scope.entity, reviewed],
          );

        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        await role(db, "tenant_guard");
        await expect(asked(org)).resolves.toMatchObject({
          rows: [{ faults: [] }],
        });
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          other.tenant,
        ]);
        await expect(asked(org)).resolves.toMatchObject({
          rows: [{ faults: ["readers_changed"] }],
        });

        for (const name of ["anon", "authenticated", "service_role"]) {
          await role(db, null);
          await role(db, name);
          await expect(asked(org)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }
      });
    });

    describe("while a start holds the legal entity", () => {
      const beginStart = async (
        session: Database,
        { tenant, entity }: Scope,
      ) => {
        await session.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('field_accounts:' || $1 || ':' || $2, 0))",
          [tenant, entity],
        );
      };

      it.each<
        [
          string,
          (
            org: PeopleWorld,
            session: Database,
          ) => ReturnType<typeof savePerson>,
        ]
      >([
        [
          "starts to take part",
          async ({ finance, x, newcomer }, session) =>
            await savePerson(
              session,
              finance,
              adding(x, newcomer.worker, { giveAccess: false }),
            ),
        ],
        [
          "gets access",
          async ({ finance, x, newcomer }, session) =>
            await savePerson(
              session,
              finance,
              adding(x, newcomer.worker, { associate: false }),
            ),
        ],
        [
          "loses access",
          async ({ finance, x, who }, session) =>
            await withdrawAccess(session, finance, x, who),
        ],
      ])("nobody %s before it ends", async (_, change) => {
        await withPeopleSessions(db, async (org, { s1, s2, pid }) => {
          const reviewed = await digestOf(org);
          await beginStart(s1, org);
          await expect(
            faultsOf(org, reviewed, { session: s1 }),
          ).resolves.toEqual([]);

          const waiting = change(org, s2);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await expect(
            faultsOf(org, reviewed, { session: s1 }),
          ).resolves.toEqual([]);

          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({ outcome: "applied" });
          await launch(s2, "COMMIT");
          await expect(faultsOf(org, reviewed)).resolves.toEqual([
            "readers_changed",
          ]);
        });
      });

      it("a login can still end, and the start sees that when it asks again", async () => {
        await withPeopleSessions(db, async (org, { s1, s2 }) => {
          const reviewed = await digestOf(org);
          await beginStart(s1, org);
          await expect(
            faultsOf(org, reviewed, { session: s1 }),
          ).resolves.toEqual([]);

          await expect(
            asCaller(
              s2,
              org.administrator,
              "SELECT public.revoke_membership(p_tenant_id => $1, p_membership_id => $2, p_reason => 'Left') AS r",
              [org.tenant, org.who.assignment],
            ),
          ).resolves.toMatchObject({ ok: true });
          await launch(s2, "COMMIT");

          await expect(
            faultsOf(org, reviewed, { session: s1 }),
          ).resolves.toEqual(["readers_changed"]);
          await launch(s1, "ROLLBACK");
        });
      });
    });
  },
);
