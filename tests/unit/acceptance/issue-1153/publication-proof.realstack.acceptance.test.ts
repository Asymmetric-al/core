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
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import type { Org } from "../issue-1133/support-assignment-harness";
import { savePerson } from "../issue-1139/support-roles-harness";
import { choosing, saveUpdates } from "../issue-1139/support-updates-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  faultsOf,
  newestVersion,
  proofOf,
  publish,
  shownIn,
  startsAt,
} from "./support-publication-harness";
import type { PublicationScope } from "./support-publication-harness";

const DIGEST: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);
const CHANGED = ["publication_changed"];

const NO_ANSWER = {
  version: null,
  profile: null,
  effective_at: null,
  proof_sha256: null,
};

const FUNCTIONS = [
  "SELECT private.field_account_publication_faults($1, $2, NULL) AS r",
  "SELECT private.field_account_publication_proof($1, $2) AS r",
  "SELECT private.field_account_shown_profile($1, $2) AS r",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1161 the proof of what missionaries will see, for the review before a start",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const digestOf = async (scope: PublicationScope) =>
      readText((await proofOf(db, scope)).proof_sha256);

    it("tells no choice, off and each view apart, with the version and time that finance reads", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const digests = [];
        await expect(proofOf(db, org)).resolves.toEqual({
          version: "0",
          profile: null,
          effective_at: null,
          proof_sha256: DIGEST,
        });
        digests.push(await digestOf(org));

        for (const [version, profile] of [
          "hidden",
          "activity_only",
          "balance_and_activity",
          "hidden",
        ].entries()) {
          await publish(db, org.finance, org.entity, profile);
          const proof = await proofOf(db, org);
          expect(proof).toEqual({
            version: String(version + 1),
            profile,
            effective_at: expect.any(Date) as unknown,
            proof_sha256: DIGEST,
          });
          await expect(
            fieldAccountsFor(db, org.finance).service.readPublication(),
          ).resolves.toMatchObject({
            legalEntities: [{ version: version + 1, profile }],
          });
          digests.push(readText(proof.proof_sha256));
        }

        expect(new Set(digests).size).toBe(digests.length);
      });
    });

    it.each<[string, string[], string]>([
      ["the first view is chosen", [], "activity_only"],
      ["off is chosen first", [], "hidden"],
      ["the view is turned off", ["balance_and_activity"], "hidden"],
      ["the view is turned on again", ["hidden"], "activity_only"],
      ["the balance is added", ["activity_only"], "balance_and_activity"],
      ["the same view is saved again", ["activity_only"], "activity_only"],
    ])(
      "no longer stands once %s, and off or no choice is never an objection",
      async (_, before, next) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);

          for (const profile of before) {
            await publish(db, org.finance, org.entity, profile);
          }

          const reviewed = await digestOf(org);
          await expect(faultsOf(db, org, reviewed)).resolves.toEqual([]);

          await publish(db, org.finance, org.entity, next);

          await expect(faultsOf(db, org, reviewed)).resolves.toEqual(CHANGED);
          await expect(faultsOf(db, org, await digestOf(org))).resolves.toEqual(
            [],
          );
        });
      },
    );

    it("still stands after a repeated request, a start, another person with access, an update choice, or another time zone", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const reader = await missionary(db, org);
        const { service } = fieldAccountsFor(db, org.finance);

        const command = {
          legalEntityId: org.entity,
          expectedVersion: 0,
          profile: "activity_only",
          commandId: randomUUID(),
        };

        await expect(service.savePublication(command)).resolves.toMatchObject({
          outcome: "applied",
        });
        const reviewed = await digestOf(org);

        await expect(service.savePublication(command)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await savePerson(db, org.finance, adding(org.x, reader.worker));
        await saveUpdates(db, org.finance, choosing(org.x, reader.assignment));
        await role(db, null);
        await db.query(startsAt("'2000-01-01'"));
        await db.query("SET LOCAL TimeZone = 'Asia/Jakarta'");

        await expect(faultsOf(db, org, reviewed)).resolves.toEqual([]);
        await expect(newestVersion(db, org)).resolves.toBe(1);
      });
    });

    it("covers everything it reports: the version, the view and the time", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const digests = [];

        for (const [version, profile, time] of [
          [1, "hidden", "2026-01-02"],
          [2, "hidden", "2026-01-02"],
          [1, "activity_only", "2026-01-02"],
          [1, "hidden", "2026-01-03"],
        ]) {
          await db.query("SAVEPOINT planted");
          await db.query(
            `INSERT INTO private.field_account_publications (tenant_id, legal_entity_id, version,
               profile, effective_at, recorded_by, recorded_by_assignment_id, command_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, gen_random_uuid())`,
            [
              org.tenant,
              org.entity,
              version,
              profile,
              time,
              org.finance.user,
              org.finance.assignment,
            ],
          );
          digests.push(await digestOf(org));
          await db.query("ROLLBACK TO SAVEPOINT planted");
        }

        expect(new Set(digests).size).toBe(digests.length);
      });
    });

    it("covers one legal entity of one organization, and never stands for another", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const other = await peopleOrg(db);
        const branch = { ...org, entity: await addEntity(db, org.tenant) };
        await grantAllEntities(db, org.finance);
        const reviewed = await digestOf(org);

        const standsHereOnly = async () => {
          await expect(faultsOf(db, org, reviewed)).resolves.toEqual([]);

          for (const scope of [
            branch,
            other,
            { ...org, tenant: other.tenant },
            { ...org, entity: randomUUID() },
          ]) {
            await expect(faultsOf(db, scope, reviewed)).resolves.toEqual(
              CHANGED,
            );
          }
        };

        await standsHereOnly();

        await publish(db, other.finance, other.entity, "activity_only");
        await publish(db, org.finance, branch.entity, "hidden");
        await supportAssignment(db, branch, "Branch work");
        await standsHereOnly();

        await expect(shownIn(db, other)).resolves.toBe("activity_only");
        await expect(
          shownIn(db, { ...other, tenant: org.tenant }),
        ).resolves.toBeNull();

        for (const scope of [
          { ...org, tenant: other.tenant },
          { ...org, entity: randomUUID() },
        ]) {
          await expect(proofOf(db, scope)).resolves.toEqual(NO_ANSWER);
          await expect(faultsOf(db, scope, null)).resolves.toEqual(CHANGED);
        }
      });
    });

    it.each([
      ["no proof", null],
      ["an empty proof", ""],
      ["a made-up proof", "0".repeat(64)],
    ])("objects to %s", async (_, proof) => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await expect(faultsOf(db, org, proof)).resolves.toEqual(CHANGED);
      });
    });

    it("answers the guard for the organization it is in, and no request role at all", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const other = await oneEntityTenant(db);
        await publish(db, org.finance, org.entity, "activity_only");
        const reviewed = await digestOf(org);

        const asked = async () =>
          await attempt(
            db,
            `SELECT private.field_account_publication_faults($1, $2, $3) AS faults,
                    (private.field_account_publication_proof($1, $2)).version,
                    private.field_account_shown_profile($1, $2) AS shown`,
            [org.tenant, org.entity, reviewed],
          );

        for (const [tenant, answer] of [
          [org.tenant, { faults: [], version: "1", shown: "activity_only" }],
          [other.tenant, { faults: CHANGED, version: null, shown: null }],
        ] as const) {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [tenant],
          );
          await role(db, "tenant_guard");
          await expect(asked()).resolves.toMatchObject({ rows: [answer] });
        }

        for (const name of ["anon", "authenticated", "service_role"]) {
          await role(db, null);
          await role(db, name);

          for (const sql of FUNCTIONS) {
            await expect(
              attempt(db, sql, [org.tenant, org.entity]),
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }
        }
      });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to answer in %s, where it could miss a view another session just saved",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          await expect(
            attempt(
              db,
              "SELECT private.field_account_publication_faults(gen_random_uuid(), gen_random_uuid(), NULL)",
            ),
          ).resolves.toMatchObject({ ok: false, code: "25001" });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    describe("while finance saves a view and a start asks", () => {
      const save = async (session: Client, org: Org) =>
        await publish(session, org.finance, org.entity, "hidden");

      it("the start waits for the save, and then sees it", async () => {
        await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
          const reviewed = await digestOf(org);
          await save(s1, org);

          const asking = faultsOf(s2, org, reviewed);
          await expect(blockedBy(db, pid)).resolves.toBe(true);

          await launch(s1, "COMMIT");
          await expect(asking).resolves.toEqual(CHANGED);
        });
      });

      it("the start doesn't mind a save that was taken back", async () => {
        await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
          const reviewed = await digestOf(org);
          await save(s1, org);

          const asking = faultsOf(s2, org, reviewed);
          await expect(blockedBy(db, pid)).resolves.toBe(true);

          await launch(s1, "ROLLBACK");
          await expect(asking).resolves.toEqual([]);
        });
      });

      it("the save waits for a start that asked, and the review no longer stands after it", async () => {
        await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
          const reviewed = await digestOf(org);
          await expect(faultsOf(s1, org, reviewed)).resolves.toEqual([]);

          const saving = save(s2, org);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await expect(faultsOf(s1, org, reviewed)).resolves.toEqual([]);

          await launch(s1, "COMMIT");
          await expect(saving).resolves.toBe(1);
          await launch(s2, "COMMIT");
          await expect(faultsOf(db, org, reviewed)).resolves.toEqual(CHANGED);
        });
      });

      it("two that ask don't wait for each other", async () => {
        await withTwoSessions(db, async ({ org, s1, s2 }) => {
          const reviewed = await digestOf(org);
          await s2.query("SET LOCAL lock_timeout = '2s'");

          for (const session of [s1, s2]) {
            await expect(faultsOf(session, org, reviewed)).resolves.toEqual([]);
          }
        });
      });
    });
  },
);
