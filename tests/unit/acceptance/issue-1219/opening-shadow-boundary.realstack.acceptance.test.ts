import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import {
  auditsOf,
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "../issue-1133/field-files";
import {
  MIGRATION,
  begun,
  colleague,
  continued,
  oneGiftAtATime,
  posted,
  prepared,
  readShadow,
  referenceTo,
  resultFor,
  scope,
  serviceFor,
  shadowOrg,
  starting,
  withAccounts,
  workedThrough,
} from "./opening-shadow-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const SHADOWS = "private.field_account_opening_shadows";

const RESULTS = "private.field_account_opening_shadow_results";

const WORKING = [
  "private.field_account_opening_shadow_gifts",
  "private.field_account_opening_shadow_lines",
];

const TABLES = [SHADOWS, ...WORKING, RESULTS];

const insideOneTransaction = (file: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", file),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1219 opening shadow, its boundary", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("answers every foreign, unknown, withheld or malformed identity alike, with no effect", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const { A } = await seedTwoTenants(db);
      const theirFinance = await staff(db, A, "finance");
      await grantAllEntities(db, theirFinance);
      const foreign = await withAccounts(db, { ...A, finance: theirFinance });
      const entity = await addEntity(db, org.tenant);
      const beside = { tenant: org.tenant, entity };

      const hidden = await withAccounts(db, {
        ...beside,
        finance: await colleague(db, { ...org, ...beside }),
      });

      const opening = await prepared(db, org);
      const own = await begun(db, org, opening);
      const theirs = await prepared(db, foreign);
      const withheld = await prepared(db, hidden);
      const theirShadow = await begun(db, foreign, theirs);
      const hiddenShadow = await begun(db, hidden, withheld);
      const tenants = [org.tenant, foreign.tenant];
      const before = await storedRows(db, tenants);
      const service = serviceFor(db, org.finance);
      const next = starting(org, opening, { expectedVersion: 1 });

      const elsewhere: JsonObject[] = [
        { legalEntityId: foreign.entity },
        { legalEntityId: hidden.entity },
        { legalEntityId: randomUUID() },
        { legalEntityId: null },
        { legalEntityId: "' OR 1=1 --" },
        { tenantId: foreign.tenant },
      ];

      for (const changes of [...elsewhere, { manifestId: null }]) {
        await expect(
          service.startOpeningShadow({ ...next, ...changes }),
          JSON.stringify(changes),
        ).resolves.toEqual(NOT_FOUND);
      }

      for (const { manifestId } of [
        theirs,
        withheld,
        { manifestId: randomUUID() },
      ]) {
        await expect(
          service.startOpeningShadow({ ...next, manifestId }),
        ).resolves.toEqual({ outcome: "stale" });
      }

      for (const changes of [
        ...elsewhere,
        { currency: "eur" },
        { shadowId: theirShadow },
        { shadowId: hiddenShadow },
        { shadowId: randomUUID() },
        { shadowId: null },
        { legalEntityId: foreign.entity, shadowId: theirShadow },
        { legalEntityId: hidden.entity, shadowId: hiddenShadow },
      ]) {
        await expect(
          service.continueOpeningShadow(
            scope(org, { shadowId: own, ...changes }),
          ),
          JSON.stringify(changes),
        ).resolves.toEqual(NOT_FOUND);
      }

      for (const changes of [...elsewhere, { currency: "USD" }, { after: 1 }]) {
        await expect(
          service.readOpeningShadow(scope(org, changes)),
          JSON.stringify(changes),
        ).resolves.toEqual(NOT_FOUND);
      }

      const crossed = fieldAccountsFor(db, org.finance, {
        tenantId: foreign.tenant,
      }).service;

      await expect(
        crossed.continueOpeningShadow(
          scope(foreign, { shadowId: theirShadow }),
        ),
      ).resolves.toEqual(NOT_FOUND);
      await expect(crossed.readOpeningShadow(scope(foreign))).resolves.toEqual(
        NOT_FOUND,
      );
      await expect(
        crossed.startOpeningShadow(
          starting(foreign, theirs, { expectedVersion: 1 }),
        ),
      ).resolves.toEqual(NOT_FOUND);
      await expect(storedRows(db, tenants)).resolves.toEqual(before);
    }));

  it("refuses staff without the right, missionaries and donors", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      const shadowId = await begun(db, org, opening);
      const refused = [];

      for (const kind of ["development", "member_care", "mobilizer"] as const) {
        const who = await staff(db, org, kind);
        await grantAllEntities(db, who);
        refused.push(who);
      }

      refused.push(
        await signedUp(db, org.tenant, "missionary"),
        await signedUp(db, org.tenant, "donor"),
      );
      const before = await storedRows(db, [org.tenant]);

      for (const who of refused) {
        const service = serviceFor(db, who);
        await expect(service.readOpeningShadow(scope(org))).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          service.startOpeningShadow(
            starting(org, opening, { expectedVersion: 1 }),
          ),
        ).resolves.toEqual(NOT_FOUND);
        await expect(continued(db, org, who, shadowId)).resolves.toEqual(
          NOT_FOUND,
        );
      }

      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }));

  it.each([
    [
      "whose assignment ended",
      "UPDATE authz.memberships SET is_active = false WHERE id = $1",
    ],
    [
      "who lost the legal entity",
      "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
    ],
  ])(
    "refuses a person %s between two batches, and lets a colleague go on",
    (_, sql) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const other = await colleague(db, org);
        const opening = await prepared(db, org);
        await oneGiftAtATime(db);
        await posted(db, org, [{ amount: 900, fund: org.water }]);
        await posted(db, org, [{ amount: 400, missionary: org.worker }]);
        const shadowId = await begun(db, org, opening);
        await expect(
          continued(db, org, org.finance, shadowId),
        ).resolves.toMatchObject({ outcome: "working", giftsDone: 1 });
        await role(db, null);
        await db.query(sql, [org.finance.assignment]);
        const before = await storedRows(db, [org.tenant]);

        await expect(
          continued(db, org, org.finance, shadowId),
        ).resolves.toEqual(NOT_FOUND);
        await expect(readShadow(db, org)).resolves.toEqual(NOT_FOUND);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
        await expect(
          workedThrough(db, { ...org, finance: other }, shadowId),
        ).resolves.toEqual({ outcome: "finished" });
      }),
  );

  it("refuses everyone while the organization is suspended", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const shadowId = await begun(db, org, await prepared(db, org));
      await role(db, null);
      await db.query(
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        [org.tenant],
      );

      await expect(continued(db, org, org.finance, shadowId)).resolves.toEqual(
        NOT_FOUND,
      );
      await expect(readShadow(db, org)).resolves.toEqual(NOT_FOUND);
    }));

  it("works for nobody whose membership ends while the call waits", async () => {
    await withTwoSessions(db, async ({ org: base, s1, s2, pid }) => {
      const { org, shadowId } = await committed(db, async () => {
        const own = await withAccounts(db, base);
        await posted(db, own, [{ amount: 900, fund: own.water }]);

        return {
          org: own,
          shadowId: await begun(db, own, await prepared(db, own)),
        };
      });

      await s1.query(
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
        [org.finance.assignment],
      );
      const waiting = continued(s2, org, org.finance, shadowId);
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await s1.query("COMMIT");
      await expect(waiting).resolves.toEqual(NOT_FOUND);
    });
  });

  it("writes one audit row for a start and one for a result, with IDs and no name", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const commandId = randomUUID();
      const command = starting(org, opening, { commandId });
      const correlationId = randomUUID();

      const { service } = fieldAccountsFor(db, org.finance, { correlationId });

      await service.startOpeningShadow(command);
      await service.startOpeningShadow(command);
      const read = await readShadow(db, org);
      const id = read.outcome === "found" ? (read.shadow?.id ?? "") : "";

      for (const outcome of ["working", "finished", "finished"]) {
        await expect(
          service.continueOpeningShadow(scope(org, { shadowId: id })),
        ).resolves.toMatchObject({ outcome });
      }

      const { resultSha256 } = await referenceTo(db, org);
      const audits = await auditsOf(db, org.tenant);

      const row = (action: string, details: JsonObject) => ({
        user_id: org.finance.user,
        action,
        resource_type: "legal_entity",
        resource_id: org.entity,
        details: {
          assignment_id: org.finance.assignment,
          correlation_id: correlationId,
          currency: "usd",
          version: 1,
          shadow_id: id,
          manifest_id: opening.manifestId,
          ...details,
        },
      });

      expect(
        audits.filter(({ action }) =>
          String(action).startsWith("field_account_opening_shadow"),
        ),
      ).toEqual([
        row("field_account_opening_shadow_sealed", {
          comparison: "matches",
          result_sha256: resultSha256,
        }),
        row("field_account_opening_shadow_started", {
          command_id: commandId,
        }),
      ]);
    }));

  it("mixes a value into every result that nobody is given, so its fingerprint confirms no guess", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const result = await resultFor(db, org, opening);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT r.content::jsonb ->> 'contentSeal' AS seal,
                encode(sha256(convert_to((r.content::jsonb - 'contentSeal')::text, 'UTF8')), 'hex') AS guess
           FROM ${RESULTS} AS r WHERE r.tenant_id = $1`,
        [org.tenant],
      );

      const { seal, guess } = readRow(rows[0]);
      expect(guess).not.toBe(result.resultSha256);
      expect(z.uuid().safeParse(seal).success).toBe(true);
      expect(
        JSON.stringify([
          await readShadow(db, org),
          await auditsOf(db, org.tenant),
        ]),
      ).not.toContain(seal);
    }));

  it("starts nothing, also when everything matches", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "matches",
      });

      await expect(
        serviceFor(db, org.finance).getDoorway({}),
      ).resolves.toMatchObject({
        outcome: "found",
        doorway: { status: "not_started" },
      });
      await role(db, null);

      const { rows } = await db.query(
        `SELECT (private.field_accounts_started_at($1, $2, 'usd')).started_at AS started,
                (SELECT count(*)::int FROM private.field_account_live_balance($1, $3)) AS balances`,
        [org.tenant, org.entity, org.y],
      );

      expect(rows).toEqual([{ started: null, balances: 0 }]);
    }));

  it("limits use outside the comparison to listing its records, reviewing and recording a first start", () =>
    inTx(db, async () => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT f.oid::regprocedure::text AS name
           FROM pg_proc AS f
          WHERE f.prosrc ~ 'field_account_opening_(shadow|rules)' OR f.prosrc ~ 'field_account_gifts_since_opening'
          ORDER BY 1`,
      );

      const names = readRows(rows).map(({ name }) =>
        readText(name).replace(/\(.*$/u, ""),
      );

      const own = [
        ...["start", "continue", "read"].flatMap((verb) => [
          `${verb}_field_account_opening_shadow`,
          `tenant_guard.${verb}_field_account_opening_shadow`,
        ]),
        ...[
          "batch",
          "changes",
          "expected",
          "faults",
          "pins",
          "proof",
          "since",
          "stale",
        ].map((name) => `private.field_account_opening_shadow_${name}`),
        "private.field_account_opening_rules_sha256",
      ];

      const listing = [
        "private.field_records_of_opening_shadow",
        "private.field_records_of_opening_shadow_work",
      ];

      const reviewAndStart = [
        "private.field_account_readiness_inputs",
        "tenant_guard.prepare_field_account_readiness",
        "private.record_field_account_start",
      ];

      expect(names.toSorted()).toEqual(
        [...own, ...listing, ...reviewAndStart].toSorted(),
      );
    }));

  it("lets no request role near the tables, the helpers or, but for signed-in staff, the commands", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const id = randomUUID();

      const helpers = [
        `field_account_gifts_since_opening('${org.tenant}', '${id}', NULL, NULL, NULL)`,
        `field_account_opening_shadow_places('${org.tenant}', '${id}')`,
        `field_account_opening_shadow_stale('${org.tenant}', '${id}', NULL)`,
        "field_account_opening_rules_sha256()",
      ];

      const guarded = [
        `field_account_opening_shadow_pins('${org.tenant}', '${org.entity}')`,
        `field_account_opening_shadow_changes('${org.tenant}', '${id}')`,
        `field_account_opening_shadow_expected('${org.tenant}', '${id}')`,
        `field_account_opening_shadow_batch('${org.tenant}', '${id}')`,
        `field_account_opening_shadow_proof('${org.tenant}', '${id}', now())`,
        `field_account_opening_shadow_since('${org.tenant}', '${id}')`,
        `field_account_opening_shadow_faults('${org.tenant}', '${org.entity}', 'usd', '${id}', '')`,
      ];

      const commands = [
        `read_field_account_opening_shadow('${org.tenant}', '${org.entity}', 'usd', NULL)`,
        `start_field_account_opening_shadow('${org.tenant}', '${org.entity}', 'usd', '${id}', 0, '${id}', '${id}')`,
        `continue_field_account_opening_shadow('${org.tenant}', '${org.entity}', 'usd', '${id}', '${id}')`,
      ];

      const refusedTo = async (who: string, sql: string) => {
        await role(db, who);
        expect((await attempt(db, sql)).code, `${who}: ${sql}`).toBe("42501");
      };

      for (const who of ["anon", "authenticated", "service_role"]) {
        for (const table of TABLES) {
          for (const sql of [
            `SELECT * FROM ${table}`,
            `INSERT INTO ${table} DEFAULT VALUES`,
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table}`,
          ]) {
            await refusedTo(who, sql);
          }
        }

        for (const call of [...helpers, ...guarded]) {
          await refusedTo(who, `SELECT private.${call}`);
        }
      }

      for (const call of helpers) {
        await refusedTo("tenant_guard", `SELECT private.${call}`);
      }

      for (const call of guarded) {
        await refusedTo("tenant_guard", `SELECT private.${call}`);
      }

      for (const who of ["anon", "service_role"]) {
        for (const call of commands) {
          await refusedTo(who, `SELECT public.${call}`);
          await refusedTo(who, `SELECT tenant_guard.${call}`);
        }
      }
    }));

  it("never changes or removes a comparison or its result, for the owner of the tables either", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await resultFor(db, org, await prepared(db, org));

      for (const mode of ["origin", "replica"]) {
        for (const table of [SHADOWS, RESULTS]) {
          for (const sql of [
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ]) {
            await role(db, null);
            await db.query(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }
      }
    }));

  it.each([
    [
      "that doesn't match its digest",
      { digest: "0".repeat(64) },
      "field_account_opening_shadow_results_digest_check",
    ],
    [
      "that says something else than its content",
      { outcome: "differs" },
      "field_account_opening_shadow_results_outcome_check",
    ],
    [
      "whose fingerprint could be worked out again",
      { content: { outcome: "matches" } },
      "field_account_opening_shadow_results_seal_check",
    ],
    [
      "of a comparison in another currency",
      { currency: "eur" },
      "field_account_opening_shadow_results_shadow_fk",
    ],
  ])("stores no result %s", (_, changes, constraint) =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const shadowId = await begun(db, org, await prepared(db, org));

      const row = {
        outcome: "matches",
        currency: "usd",
        digest: null,
        content: { outcome: "matches", contentSeal: randomUUID() },
        ...changes,
      };

      await role(db, null);
      await expect(
        db.query(
          `INSERT INTO ${RESULTS}
             (tenant_id, legal_entity_id, currency, shadow_id, outcome, content, result_sha256,
              sealed_at, sealed_by, sealed_by_assignment_id)
           SELECT $1, $2, $3, $4, $5, c.content,
                  COALESCE($6, encode(sha256(convert_to(c.content, 'UTF8')), 'hex')), now(), $7, $8
             FROM (VALUES ($9)) AS c(content)`,
          [
            org.tenant,
            org.entity,
            row.currency,
            shadowId,
            row.outcome,
            row.digest,
            org.finance.user,
            org.finance.assignment,
            JSON.stringify(row.content),
          ],
        ),
      ).rejects.toMatchObject({ constraint });
    }),
  );

  it.each(["REPEATABLE READ", "SERIALIZABLE"])(
    "refuses to work in %s, where it could miss what another session did",
    async (level) => {
      await db.query(`BEGIN ISOLATION LEVEL ${level}`);

      try {
        const org = await oneEntityTenant(db);
        const service = serviceFor(db, org.finance);
        const id = { manifestId: randomUUID() };

        await expect(
          service.startOpeningShadow(starting(org, id)),
        ).resolves.toMatchObject({
          outcome: "unconfirmed",
          cause: { code: "25001" },
        });
        await expect(
          service.continueOpeningShadow(scope(org, { shadowId: randomUUID() })),
        ).resolves.toMatchObject({
          outcome: "unconfirmed",
          cause: { code: "25001" },
        });
      } finally {
        await db.query("ROLLBACK");
      }
    },
  );

  it("runs the rollback before the first comparison only, and forward again gives the same catalog", () =>
    inTx(db, async () => {
      const files = filesFrom(MIGRATION);
      const catalog = await catalogOf(db);
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await db.query("SAVEPOINT unused");
      await begun(db, org, opening);
      await role(db, null);

      for (const later of undoing(files).slice(0, -1)) {
        await db.query(insideOneTransaction(later));
      }

      await expect(
        db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
      ).rejects.toMatchObject({
        code: "23514",
        message: "opening_shadow_already_in_use",
      });
      await db.query("ROLLBACK TO SAVEPOINT unused");

      for (const each of undoing(files)) {
        await db.query(insideOneTransaction(each));
      }

      expect(
        (await catalogOf(db)).filter(({ name }) =>
          /opening_shadow|opening_rules|since_opening/u.test(String(name)),
        ),
      ).toEqual([]);

      for (const each of files) {
        await db.query(insideOneTransaction(each));
      }

      await expect(catalogOf(db)).resolves.toEqual(catalog);
    }));
});
