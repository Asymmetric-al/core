import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { openCredentials } from "../../../../packages/api/src/admin/accounting/credential-seal";
import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  PREPARATIONS,
  abandon,
  insertOutsideBooks,
  prepare,
  rowsOf,
} from "../issue-3702/native-books-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  ATTEMPTS,
  CONNECTIONS,
  CREDENTIALS,
  DESTINATIONS,
  EVERYTHING,
  GRANTS,
  KEYS,
  NOTHING,
  auditActions,
  begun,
  callConnection,
  candidateOf,
  connectionEffects,
  connectionServiceFor,
  connectionWorld,
  letBooksConnect,
  reviewed,
  signIn,
  tellSession,
} from "./connection-harness";
import type { World } from "./connection-harness";
import { CLIENT_ID, createFakeIntuit } from "./fake-intuit";

const OTHER_COMPANY: Json = [{ external_id: "9130347", name: "Other Company" }];

const refused = (reason: string) => ({ outcome: "refused", reason });

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const mustApply = (applied: boolean) => {
  if (!applied) {
    throw new Error("Expected the books to be there");
  }
};

const BOOKS_IN_ASYM = [
  [
    "are being prepared in Asym",
    "books_in_preparation",
    async (db: Client, world: World) => {
      const { data } = await prepare(db, world);
      mustApply(readRow(data).outcome === "applied");
    },
  ],
  [
    "exist",
    "books_exist",
    async (db: Client, world: World) => {
      const { ok } = await insertOutsideBooks(db, world, "xero");
      mustApply(ok);
    },
  ],
] as const;

const confirming = (attemptId: string, extra = {}) => ({
  attemptId,
  commandId: randomUUID(),
  ...extra,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1047: one exact QuickBooks Online company keeps the books",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const committed: CommittedFixtures = { tenants: [], users: [] };

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
      } finally {
        await db.end();
      }
    });

    const inWorld = async (run: (world: World) => Promise<void>) => {
      await inTx(db, async () => {
        const world = await connectionWorld(db);
        await letBooksConnect(db, "yes");
        await run(world);
      });
    };

    const attemptsOf = async (world: World) =>
      await rowsOf(db, ATTEMPTS, [world.tenant]);

    const beginning = (world: World) => ({
      p_tenant_id: world.tenant,
      p_legal_entity_id: world.entity,
      p_provider: "quickbooks_online",
      p_environment: "production",
      p_scopes: ["com.intuit.quickbooks.accounting"],
      p_state_sha256: "a".repeat(64),
      p_correlation_id: randomUUID(),
    });

    const change = async (sql: string, params: unknown[]) => {
      await role(db, null);
      await db.query(sql, params);
    };

    const expire = async (world: World) => {
      await change(
        `UPDATE ${ATTEMPTS} SET expires_at = clock_timestamp() - interval '1 second' WHERE tenant_id = $1`,
        [world.tenant],
      );
    };

    const whileReading = (world: World, meanwhile: () => Promise<void>) => {
      const { provider } = world.intuit;

      return connectionServiceFor(db, world.signedIn, {
        ...world.intuit,
        provider: {
          ...provider,
          readCompany: async (...asked) => {
            const company = await provider.readCompany(...asked);
            await meanwhile();

            return company;
          },
        },
      });
    };

    it("keeps the exact company, environment, scopes, grant, people and epoch", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({
          name: "Hope Mission",
          country: "US",
          currency: "USD",
        });

        const { candidate } = await reviewed(world, realm);
        expect(candidate).toMatchObject({
          provider: "quickbooks_online",
          environment: "production",
          companyName: "Hope Mission",
          companyIdEnding: realm.slice(-4),
          country: "US",
          currency: "USD",
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );

        const command = confirming(candidate.attemptId, {
          legalEntityId: world.entity,
        });

        await expect(
          world.service.confirmConnection(command),
        ).resolves.toMatchObject({
          outcome: "applied",
          legalEntityId: world.entity,
        });

        const [connection] = await rowsOf(db, CONNECTIONS, [world.tenant]);
        expect(connection).toMatchObject({
          legal_entity_id: world.entity,
          destination_sequence: 1,
          provider: "quickbooks_online",
          environment: "production",
          external_id: realm,
          external_name: "Hope Mission",
          attempt_id: candidate.attemptId,
          authorization_epoch: 1,
          connected_by: world.finance.user,
          connected_by_assignment_id: world.finance.assignment,
          ended_at: null,
          command_id: command.commandId,
        });
        await expect(rowsOf(db, GRANTS, [world.tenant])).resolves.toMatchObject(
          [
            {
              id: connection?.grant_id,
              provider: "quickbooks_online",
              environment: "production",
              scopes: ["com.intuit.quickbooks.accounting"],
              granted_by: world.finance.user,
            },
          ],
        );
        await expect(
          rowsOf(db, DESTINATIONS, [world.tenant]),
        ).resolves.toMatchObject([
          {
            legal_entity_id: world.entity,
            sequence: 1,
            kind: "quickbooks_online",
          },
        ]);
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          outcome: "found",
          connection: {
            candidate: null,
            connection: {
              companyName: "Hope Mission",
              companyIdEnding: realm.slice(-4),
              environment: "production",
            },
          },
        });
      });
    });

    it("seals the credentials to their exact company, grant and generation", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await world.service.confirmConnection(confirming(candidate.attemptId));
        const [stored] = await rowsOf(db, CREDENTIALS, [world.tenant]);
        const row = readRow(stored);
        expect(row).toMatchObject({ generation: 1 });

        const sealed = {
          sealed: readText(row.sealed_credentials),
          keyId: readText(row.key_id),
        };

        const context = {
          provider: "quickbooks_online",
          clientId: CLIENT_ID,
          environment: "production",
          tenantId: world.tenant,
          grantId: readText(row.grant_id),
          generation: 1,
          companyId: realm,
        };

        const opened = openCredentials(sealed, context, KEYS);
        expect(opened?.accessToken).toMatch(/^access-/u);
        expect(opened?.refreshToken).toMatch(/^refresh-/u);

        for (const other of [
          { companyId: "9".repeat(16) },
          { grantId: randomUUID() },
          { generation: 2 },
          { environment: "sandbox" },
          { tenantId: randomUUID() },
        ]) {
          expect(
            openCredentials(sealed, { ...context, ...other }, KEYS),
          ).toBeNull();
        }

        const lifetime = (name: string) =>
          Date.parse(readText(row[name])) - Date.now();

        expect(lifetime("access_expires_at")).toBeLessThanOrEqual(3_600_000);
        expect(lifetime("refresh_expires_at")).toBeGreaterThan(86_400_000);
        expect(lifetime("refresh_hard_expires_at")).toBeGreaterThan(
          lifetime("refresh_expires_at"),
        );
      });
    });

    it("answers a repeated confirmation with the same connection and nothing new", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        const command = confirming(candidate.attemptId);
        const first = await world.service.confirmConnection(command);
        expect(first.outcome).toBe("applied");

        for (const again of [command, confirming(candidate.attemptId)]) {
          await expect(world.service.confirmConnection(again)).resolves.toEqual(
            { ...first, outcome: "exact_replay" },
          );
        }

        await expect(
          world.service.confirmConnection({
            ...command,
            attemptId: randomUUID(),
          }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          EVERYTHING,
        );
      });
    });

    it("uses a sign-in once", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { answer } = await reviewed(world, realm);
        const { length } = world.intuit.calls;
        await expect(world.service.finishConnection(answer)).resolves.toEqual(
          refused("replay"),
        );
        expect(world.intuit.calls).toHaveLength(length);
      });
    });

    it("refuses a sign-in that took too long, before and after the return", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const late = world.intuit.allow(await begun(world.service), realm);

        await expire(world);
        await expect(world.service.finishConnection(late)).resolves.toEqual(
          refused("expired"),
        );
        expect(world.intuit.calls).toEqual([]);

        const { candidate } = await reviewed(world, realm);
        await expire(world);
        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("expired"));
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { candidate: null },
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it("refuses another session and another person, and leaves the sign-in to its owner", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);

        const others = [
          await signIn(db, world.finance),
          await signIn(db, await staff(db, world, "finance")),
        ].map((signedIn) => connectionServiceFor(db, signedIn, world.intuit));

        for (const other of others) {
          await expect(other.finishConnection(answer)).resolves.toEqual(
            refused("wrong_session"),
          );
        }

        expect(world.intuit.calls).toEqual([]);
        await expect(world.service.finishConnection(answer)).resolves.toEqual({
          outcome: "review",
        });
        const { attemptId } = await candidateOf(world.service);

        for (const other of others) {
          await expect(other.getConnection({})).resolves.toMatchObject({
            connection: { candidate: null },
          });
          await expect(
            other.confirmConnection(confirming(attemptId)),
          ).resolves.toEqual(refused("wrong_session"));
        }

        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it("tells another organization nothing", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);
        const other = await startedOrg(db);

        const service = connectionServiceFor(
          db,
          await signIn(db, other.finance),
          world.intuit,
        );

        await expect(service.finishConnection(answer)).resolves.toEqual(
          refused("unknown_sign_in"),
        );
        await world.service.finishConnection(answer);
        const { attemptId } = await candidateOf(world.service);
        await expect(
          service.confirmConnection(confirming(attemptId)),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          service.beginConnection({ legalEntityId: world.entity }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          world.service.confirmConnection(
            confirming(attemptId, { legalEntityId: other.entity }),
          ),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          connectionEffects(db, [world.tenant, other.tenant]),
        ).resolves.toEqual(NOTHING);
      });
    });

    it("refuses the same person and session under another assignment", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await role(db, null);

        const other = readRow(
          (
            await db.query(
              `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
               VALUES ($1, $2, 'staff', 'development', true, true) RETURNING id`,
              [world.finance.user, world.tenant],
            )
          ).rows[0],
        );

        const service = connectionServiceFor(
          db,
          {
            ...world.signedIn,
            who: { ...world.finance, assignment: readText(other.id) },
          },
          world.intuit,
        );

        await expect(
          service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("wrong_scope"));
      });
    });

    it("refuses when the accounting setup changed", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await change(
          "UPDATE public.accounting_roots SET revision = revision + 1 WHERE tenant_id = $1",
          [world.tenant],
        );
        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("wrong_scope"));
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it.each([
      [
        "the assignment ended",
        "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
      ],
      [
        "the role changed",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
      ],
      [
        "the legal entity was taken away",
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
      ],
    ])(
      "connects nothing when %s between the sign-in and the confirmation",
      async (_name, sql) => {
        await inWorld(async (world) => {
          const realm = world.intuit.addCompany({ name: "Hope Mission" });
          const { candidate } = await reviewed(world, realm);
          await change(sql, [world.finance.assignment]);
          await expect(
            world.service.confirmConnection(confirming(candidate.attemptId)),
          ).resolves.toEqual(NOT_FOUND);
          await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
            NOTHING,
          );
        });
      },
    );

    it("never calls the provider when the right was taken away before the return", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);
        await change(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [world.finance.assignment],
        );
        await expect(world.service.finishConnection(answer)).resolves.toEqual(
          NOT_FOUND,
        );
        expect(world.intuit.calls).toEqual([]);
      });
    });

    it("needs a fresh identity proof to begin", async () => {
      await inWorld(async (world) => {
        await change(
          "UPDATE private.staff_session_proofs SET proved_at = clock_timestamp() - interval '1 day' WHERE session_id = $1",
          [world.signedIn.session],
        );
        await expect(world.service.beginConnection({})).resolves.toMatchObject({
          outcome: "unavailable",
          cause: { hint: "FRESH_PROOF_REQUIRED" },
        });
        await expect(attemptsOf(world)).resolves.toEqual([]);
      });
    });

    it("keeps two companies with one name apart", async () => {
      await inWorld(async (world) => {
        const first = world.intuit.addCompany({ name: "Hope Mission" });
        const second = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, first);
        await world.service.confirmConnection(confirming(candidate.attemptId));

        const other = await startedOrg(db);

        const service = connectionServiceFor(
          db,
          await signIn(db, other.finance),
          world.intuit,
        );

        const review = await reviewed(
          { service, intuit: world.intuit },
          second,
        );

        await expect(
          service.confirmConnection(confirming(review.candidate.attemptId)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          rowsOf(db, CONNECTIONS, [other.tenant]),
        ).resolves.toMatchObject([{ external_id: second }]);
      });
    });

    it("reads the company the provider allowed, not one named in the address", async () => {
      await inWorld(async (world) => {
        const allowed = world.intuit.addCompany({ name: "Hope Mission" });
        const typed = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), allowed);
        await expect(
          world.service.finishConnection({ ...answer, realmId: typed }),
        ).resolves.toMatchObject(refused("provider_error"));
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { candidate: null },
        });
      });
    });

    it.each([
      "lost_answer",
      "refuses_code",
      "company_down",
      "unreadable",
    ] as const)(
      "ends the sign-in when the provider fails with %s, and never tries the code twice",
      async (trouble) => {
        await inWorld(async (world) => {
          const realm = world.intuit.addCompany({ name: "Hope Mission" });
          const answer = world.intuit.allow(await begun(world.service), realm);
          world.intuit.breakWith(trouble);
          await expect(
            world.service.finishConnection(answer),
          ).resolves.toMatchObject(refused("provider_error"));
          world.intuit.breakWith(null);
          await expect(world.service.finishConnection(answer)).resolves.toEqual(
            refused("replay"),
          );
          expect(
            world.intuit.calls.filter((call) => call.startsWith("POST")),
          ).toHaveLength(1);
          await expect(attemptsOf(world)).resolves.toMatchObject([
            { status: "failed", sealed_credentials: null },
          ]);

          await reviewed(world, realm);
        });
      },
    );

    it("ends the sign-in when the person allows nothing", async () => {
      await inWorld(async (world) => {
        const { state } = world.intuit.allow(await begun(world.service), "1");
        await expect(
          world.service.finishConnection({ state, error: "access_denied" }),
        ).resolves.toMatchObject(refused("declined"));
        expect(world.intuit.calls).toEqual([]);
      });
    });

    it("ends an earlier sign-in and its credentials when the person begins again", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await begun(world.service);
        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("expired"));
        const attempts = await attemptsOf(world);
        expect(attempts.map(({ status }) => String(status)).toSorted()).toEqual(
          ["started", "superseded"],
        );
        expect(
          attempts.every(({ sealed_credentials: sealed }) => sealed === null),
        ).toBe(true);
      });
    });

    it("refuses an entity that already has books", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await insertOutsideBooks(db, world, "xero");
        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("books_exist"));
        await expect(world.service.beginConnection({})).resolves.toEqual(
          refused("books_exist"),
        );
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual({
          ...NOTHING,
          destinations: 1,
        });
      });
    });

    it("refuses a production company that another organization connected, without saying who", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const first = await reviewed(world, realm);
        await world.service.confirmConnection(
          confirming(first.candidate.attemptId),
        );

        const other = await startedOrg(db);

        const service = connectionServiceFor(
          db,
          await signIn(db, other.finance),
          world.intuit,
        );

        const second = await reviewed({ service, intuit: world.intuit }, realm);

        const answer = await service.confirmConnection(
          confirming(second.candidate.attemptId),
        );

        expect(answer).toEqual(refused("destination_conflict"));
        await expect(connectionEffects(db, [other.tenant])).resolves.toEqual(
          NOTHING,
        );
        await expect(
          rowsOf(db, ATTEMPTS, [other.tenant]),
        ).resolves.toMatchObject([
          { status: "failed", sealed_credentials: null },
        ]);

        const told = JSON.stringify(await auditActions(db, other));

        for (const secret of [world.tenant, world.entity, world.finance.user]) {
          expect(told).not.toContain(secret);
        }
      });
    });

    it("lets a test company serve two organizations", async () => {
      await inWorld(async (world) => {
        const intuit = createFakeIntuit("sandbox");
        const realm = intuit.addCompany({ name: "Sandbox Company" });

        for (const org of [world, await startedOrg(db)]) {
          const service = connectionServiceFor(
            db,
            await signIn(db, org.finance),
            intuit,
          );

          const { candidate } = await reviewed({ service, intuit }, realm);
          expect(candidate.environment).toBe("sandbox");
          await expect(
            service.confirmConnection(confirming(candidate.attemptId)),
          ).resolves.toMatchObject({ outcome: "applied" });
        }
      });
    });

    it("writes nothing while the database or the deployment says connecting is off", async () => {
      await inTx(db, async () => {
        const world = await connectionWorld(db);
        await expect(world.service.beginConnection({})).resolves.toEqual(
          refused("not_available"),
        );
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { canConnect: false },
        });
        await letBooksConnect(db, "yes");
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { canConnect: true },
        });

        const unconfigured = connectionServiceFor(db, world.signedIn, null);
        await expect(unconfigured.beginConnection({})).resolves.toEqual(
          refused("not_available"),
        );
        await expect(unconfigured.getConnection({})).resolves.toMatchObject({
          connection: { canConnect: false },
        });
        await expect(attemptsOf(world)).resolves.toEqual([]);
        await expect(auditActions(db, world)).resolves.toEqual([]);

        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await letBooksConnect(db, "no");
        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("not_available"));
        await letBooksConnect(db, "yes");
        await expect(
          unconfigured.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("not_available"));
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it("refuses a return after connecting is switched off, before anyone asks QuickBooks", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);
        const before = await attemptsOf(world);
        await letBooksConnect(db, "no");

        await expect(world.service.finishConnection(answer)).resolves.toEqual(
          refused("not_available"),
        );
        expect(world.intuit.calls).toEqual([]);
        await expect(attemptsOf(world)).resolves.toEqual(before);
      });
    });

    it("keeps nothing when connecting is switched off while QuickBooks answers", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);

        const interrupted = whileReading(world, async () => {
          await letBooksConnect(db, "no");
        });

        await expect(interrupted.finishConnection(answer)).resolves.toEqual(
          refused("not_available"),
        );
        const [row] = await attemptsOf(world);
        expect(row).toMatchObject({
          external_id: null,
          sealed_credentials: null,
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it("does not answer another person's repeat of a confirmation", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        const command = confirming(candidate.attemptId);
        await expect(
          world.service.confirmConnection(command),
        ).resolves.toMatchObject({ outcome: "applied" });

        const colleague = await staff(db, world, "finance");
        await grantAllEntities(db, colleague);

        const other = connectionServiceFor(
          db,
          await signIn(db, colleague),
          world.intuit,
        );

        await expect(other.confirmConnection(command)).resolves.toEqual({
          outcome: "semantic_conflict",
        });
      });
    });

    it.each([
      ["begun as a test company by a direct call", "sandbox", "production"],
      [
        "begun as a live company before the setting changed",
        "production",
        "sandbox",
      ],
    ] as const)(
      "sends nothing to QuickBooks and ends a sign-in %s",
      async (_label, begunAs, runsAs) => {
        await inWorld(async (world) => {
          const intuit = createFakeIntuit(runsAs);
          const realm = intuit.addCompany({ name: "Hope Mission" });
          const state = "s".repeat(43);

          await expect(
            callConnection(db, world.signedIn, "begin_accounting_connection", {
              ...beginning(world),
              p_environment: begunAs,
              p_state_sha256: createHash("sha256").update(state).digest("hex"),
            }),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });

          const answer = intuit.allow(
            intuit.provider.authorizationUrl(state),
            realm,
          );

          const service = connectionServiceFor(db, world.signedIn, intuit);
          await expect(service.finishConnection(answer)).resolves.toEqual(
            refused("wrong_scope"),
          );
          expect(intuit.calls).toEqual([]);
          await expect(attemptsOf(world)).resolves.toMatchObject([
            { status: "failed", environment: begunAs },
          ]);
          await expect(service.finishConnection(answer)).resolves.toEqual(
            refused("replay"),
          );
          await expect(auditActions(db, world)).resolves.toMatchObject([
            {
              action: "accounting_connection_rejected",
              details: { reason: "wrong_scope" },
            },
            { action: "accounting_connection_started" },
          ]);
        });
      },
    );

    it.each([
      ["sandbox", "production"],
      ["production", "sandbox"],
    ] as const)(
      "connects no %s company after the deployment changed to %s, and drops its credentials",
      async (readAs, runsAs) => {
        await inWorld(async (world) => {
          const before = createFakeIntuit(readAs);

          const { candidate } = await reviewed(
            {
              service: connectionServiceFor(db, world.signedIn, before),
              intuit: before,
            },
            before.addCompany({ name: "Hope Mission" }),
          );

          const service = connectionServiceFor(
            db,
            world.signedIn,
            createFakeIntuit(runsAs),
          );

          await expect(
            service.confirmConnection(confirming(candidate.attemptId)),
          ).resolves.toEqual(refused("wrong_scope"));
          await expect(attemptsOf(world)).resolves.toMatchObject([
            {
              status: "failed",
              environment: readAs,
              sealed_credentials: null,
            },
          ]);
          await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
            NOTHING,
          );
          await expect(auditActions(db, world)).resolves.toMatchObject([
            { action: "accounting_connection_company_read" },
            {
              action: "accounting_connection_rejected",
              details: { reason: "wrong_scope" },
            },
            { action: "accounting_connection_started" },
          ]);
        });
      },
    );

    it("connects no company of another provider than the one the server runs with", async () => {
      await inWorld(async (world) => {
        const { candidate } = await reviewed(
          world,
          world.intuit.addCompany({ name: "Hope Mission" }),
        );

        await expect(
          callConnection(db, world.signedIn, "confirm_accounting_connection", {
            p_tenant_id: world.tenant,
            p_legal_entity_id: world.entity,
            p_attempt_id: candidate.attemptId,
            p_candidate_id: null,
            p_provider: "xero",
            p_environment: candidate.environment,
            p_command_id: randomUUID(),
            p_correlation_id: randomUUID(),
          }),
        ).resolves.toEqual({ data: { outcome: "wrong_scope" }, error: null });
        await expect(attemptsOf(world)).resolves.toMatchObject([
          { status: "failed", sealed_credentials: null },
        ]);
      });
    });

    it.each([
      ["nothing else happened", "expired", null],
      ["the entity has books", "books_exist", insertOutsideBooks],
    ] as const)(
      "clears a sign-in that ran out when it is confirmed and %s",
      async (_label, reason, keep) => {
        await inWorld(async (world) => {
          const { candidate } = await reviewed(
            world,
            world.intuit.addCompany({ name: "Hope Mission" }),
          );

          await expire(world);
          await keep?.(db, world, "xero");

          for (const command of [
            confirming(candidate.attemptId),
            confirming(candidate.attemptId),
          ]) {
            await expect(
              world.service.confirmConnection(command),
            ).resolves.toEqual(refused(reason));
            await expect(attemptsOf(world)).resolves.toMatchObject([
              { status: "superseded", sealed_credentials: null },
            ]);
          }
        });
      },
    );

    it("stores nothing for a sign-in that was begun again while QuickBooks answered", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);

        const interrupted = whileReading(world, async () => {
          await begun(world.service);
        });

        await expect(interrupted.finishConnection(answer)).resolves.toEqual(
          refused("expired"),
        );

        const attempts = await attemptsOf(world);
        expect(attempts.map(({ status }) => String(status)).toSorted()).toEqual(
          ["started", "superseded"],
        );
        expect(
          attempts.flatMap((row) => [row.external_id, row.sealed_credentials]),
        ).toEqual([null, null, null, null]);
      });
    });

    it.each([
      [
        "store a company for",
        "stage_accounting_connection",
        {
          p_companies: OTHER_COMPANY,
          p_reachable_ids: null,
          p_sealed_credentials: "sealed elsewhere",
          p_credential_key_id: "other",
          p_access_expires_at: "2100-01-01T00:00:00Z",
          p_refresh_expires_at: "2100-01-01T00:00:00Z",
          p_refresh_hard_expires_at: null,
        },
      ],
      [
        "reject",
        "reject_accounting_connection",
        { p_reason: "provider_error" },
      ],
    ] as const)(
      "lets no other session %s a sign-in while QuickBooks answers",
      async (_label, command, args) => {
        await inWorld(async (world) => {
          const realm = world.intuit.addCompany({ name: "Hope Mission" });
          const answer = world.intuit.allow(await begun(world.service), realm);
          const elsewhere = await signIn(db, world.finance);
          const said: unknown[] = [];

          const interrupted = whileReading(world, async () => {
            const [open] = await attemptsOf(world);

            said.push(
              await callConnection(db, elsewhere, command, {
                p_tenant_id: world.tenant,
                p_attempt_id: String(open?.id),
                p_correlation_id: randomUUID(),
                ...args,
              }),
            );
          });

          await expect(interrupted.finishConnection(answer)).resolves.toEqual({
            outcome: "review",
          });
          expect(said).toEqual([
            { data: { outcome: "wrong_session" }, error: null },
          ]);
          await expect(candidateOf(world.service)).resolves.toMatchObject({
            companyName: "Hope Mission",
          });
        });
      },
    );

    it("refuses any scopes but the ones Core asks this provider for", async () => {
      await inWorld(async (world) => {
        for (const changed of [
          { p_scopes: ["com.intuit.quickbooks.payment"] },
          {
            p_scopes: [
              "com.intuit.quickbooks.accounting",
              "com.intuit.quickbooks.payment",
            ],
          },
          { p_scopes: [] },
          { p_provider: "xero" },
        ]) {
          await expect(
            callConnection(db, world.signedIn, "begin_accounting_connection", {
              ...beginning(world),
              ...changed,
            }),
          ).resolves.toMatchObject({
            data: null,
            error: { code: "22023", message: "accounting_connection_invalid" },
          });
        }

        await expect(attemptsOf(world)).resolves.toEqual([]);
      });
    });

    it("refuses a company ID that starts with a zero, in the return and in the database", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const answer = world.intuit.allow(await begun(world.service), realm);

        for (const realmId of [`0${realm}`.slice(0, 20), "0"]) {
          await expect(
            world.service.finishConnection({ ...answer, realmId }),
          ).resolves.toEqual({ outcome: "invalid" });
        }

        expect(world.intuit.calls).toEqual([]);
        await world.service.finishConnection(answer);

        for (const table of [ATTEMPTS, CONNECTIONS]) {
          if (table === CONNECTIONS) {
            const { attemptId } = await candidateOf(world.service);
            await world.service.confirmConnection(confirming(attemptId));
          }

          await role(db, null);
          await expect(
            attempt(
              db,
              `UPDATE ${table} SET external_id = '0' || external_id WHERE tenant_id = $1`,
              [world.tenant],
            ),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }
      });
    });

    it("leaves no credentials of anyone else's sign-in once the entity has its books", async () => {
      await inWorld(async (world) => {
        const colleague = connectionServiceFor(
          db,
          await signIn(db, await staff(db, world, "finance")),
          world.intuit,
        );

        const { candidate } = await reviewed(
          world,
          world.intuit.addCompany({ name: "Hope Mission" }),
        );

        const { candidate: other } = await reviewed(
          { service: colleague, intuit: world.intuit },
          world.intuit.addCompany({ name: "Hope Mission" }),
        );

        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toMatchObject({ outcome: "applied" });
        expect(
          (await attemptsOf(world))
            .map(({ status, sealed_credentials: sealed }) => [status, sealed])
            .toSorted(([first], [second]) =>
              String(first).localeCompare(String(second)),
            ),
        ).toEqual([
          ["connected", null],
          ["superseded", null],
        ]);
        await expect(
          colleague.confirmConnection(confirming(other.attemptId)),
        ).resolves.toEqual(refused("books_exist"));
      });
    });

    it("leaves no credentials of any sign-in when the entity already got other books", async () => {
      await inWorld(async (world) => {
        const colleague = connectionServiceFor(
          db,
          await signIn(db, await staff(db, world, "finance")),
          world.intuit,
        );

        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await reviewed({ service: colleague, intuit: world.intuit }, realm);
        await insertOutsideBooks(db, world, "xero");
        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("books_exist"));
        expect(
          (await attemptsOf(world)).map(
            ({ sealed_credentials: sealed }) => sealed,
          ),
        ).toEqual([null, null]);
      });
    });

    it("keeps another person's sign-in when only the chosen company is refused", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const other = await startedOrg(db);

        const taken = connectionServiceFor(
          db,
          await signIn(db, other.finance),
          world.intuit,
        );

        const first = await reviewed(
          { service: taken, intuit: world.intuit },
          realm,
        );

        await taken.confirmConnection(confirming(first.candidate.attemptId));

        const colleague = connectionServiceFor(
          db,
          await signIn(db, await staff(db, world, "finance")),
          world.intuit,
        );

        const { candidate } = await reviewed(world, realm);

        const { candidate: waiting } = await reviewed(
          { service: colleague, intuit: world.intuit },
          world.intuit.addCompany({ name: "Hope Mission" }),
        );

        await expect(
          world.service.confirmConnection(confirming(candidate.attemptId)),
        ).resolves.toEqual(refused("destination_conflict"));
        await expect(
          colleague.confirmConnection(confirming(waiting.attemptId)),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it.each(["connecting is off", "the entity has books"])(
      "clears a sign-in that ran out when a new one is refused because %s",
      async (why) => {
        await inWorld(async (world) => {
          const realm = world.intuit.addCompany({ name: "Hope Mission" });
          await reviewed(world, realm);
          await expire(world);

          await (why === "connecting is off"
            ? letBooksConnect(db, "no")
            : insertOutsideBooks(db, world, "xero"));
          await expect(world.service.beginConnection({})).resolves.toEqual(
            refused(
              why === "connecting is off" ? "not_available" : "books_exist",
            ),
          );
          await expect(attemptsOf(world)).resolves.toMatchObject([
            { status: "superseded", sealed_credentials: null },
          ]);
        });
      },
    );

    describe.each(BOOKS_IN_ASYM)(
      "while the books %s",
      (_label, reason, keep) => {
        it("starts no sign-in", async () => {
          await inWorld(async (world) => {
            await keep(db, world);
            await expect(world.service.beginConnection({})).resolves.toEqual(
              refused(reason),
            );
            await expect(attemptsOf(world)).resolves.toEqual([]);
          });
        });

        it("ends a sign-in at its return, before anyone asks QuickBooks", async () => {
          await inWorld(async (world) => {
            const realm = world.intuit.addCompany({ name: "Hope Mission" });

            const answer = world.intuit.allow(
              await begun(world.service),
              realm,
            );

            await keep(db, world);
            await expect(
              world.service.finishConnection(answer),
            ).resolves.toEqual(refused(reason));
            expect(world.intuit.calls).toEqual([]);
            await expect(attemptsOf(world)).resolves.toMatchObject([
              { status: "failed", sealed_credentials: null },
            ]);
            await expect(auditActions(db, world)).resolves.toMatchObject([
              { action: "accounting_connection_rejected", details: { reason } },
              { action: "accounting_connection_started" },
            ]);
          });
        });

        it("keeps nothing when that happened while QuickBooks answered", async () => {
          await inWorld(async (world) => {
            const realm = world.intuit.addCompany({ name: "Hope Mission" });

            const answer = world.intuit.allow(
              await begun(world.service),
              realm,
            );

            const interrupted = whileReading(world, async () => {
              await keep(db, world);
            });

            await expect(interrupted.finishConnection(answer)).resolves.toEqual(
              refused(reason),
            );
            await expect(attemptsOf(world)).resolves.toMatchObject([
              { status: "failed", external_id: null, sealed_credentials: null },
            ]);
            await expect(auditActions(db, world)).resolves.toMatchObject([
              { action: "accounting_connection_rejected", details: { reason } },
              { action: "accounting_connection_started" },
            ]);
          });
        });

        it("connects no company, and drops its credentials", async () => {
          await inWorld(async (world) => {
            const realm = world.intuit.addCompany({ name: "Hope Mission" });
            const { candidate } = await reviewed(world, realm);
            await keep(db, world);
            await expect(
              world.service.confirmConnection(confirming(candidate.attemptId)),
            ).resolves.toEqual(refused(reason));
            await expect(attemptsOf(world)).resolves.toMatchObject([
              { status: "failed", sealed_credentials: null },
            ]);
            await expect(
              rowsOf(db, CONNECTIONS, [world.tenant]),
            ).resolves.toEqual([]);
          });
        });

        it("gives that reason for a sign-in that ended meanwhile", async () => {
          await inWorld(async (world) => {
            const realm = world.intuit.addCompany({ name: "Hope Mission" });

            const answer = world.intuit.allow(
              await begun(world.service),
              realm,
            );

            await keep(db, world);
            await change(
              `UPDATE ${ATTEMPTS} SET status = 'superseded' WHERE tenant_id = $1`,
              [world.tenant],
            );
            await expect(
              world.service.finishConnection(answer),
            ).resolves.toEqual(refused(reason));
          });
        });
      },
    );

    it("can start again once the preparation is abandoned", async () => {
      await inWorld(async (world) => {
        await prepare(db, world);
        const { data } = await abandon(db, world);
        expect(data).toMatchObject({ outcome: "applied" });
        await reviewed(
          world,
          world.intuit.addCompany({ name: "Hope Mission" }),
        );
      });
    });

    it("names the legal entity as the rest of the page does, and the sign-in that connected", async () => {
      await inWorld(async (world) => {
        const read = async () => {
          const result = await world.service.getConnection({});

          return result.outcome === "found" ? result.connection : null;
        };

        await change(
          "UPDATE public.legal_entities SET name = 'Hope', legal_name = 'Hope Mission International, Inc.' WHERE id = $1",
          [world.entity],
        );
        await expect(read()).resolves.toMatchObject({
          legalEntityName: "Hope Mission International, Inc.",
        });

        const { candidate } = await reviewed(
          world,
          world.intuit.addCompany({ name: "Hope Mission" }),
        );

        await world.service.confirmConnection(confirming(candidate.attemptId));
        await expect(read()).resolves.toMatchObject({
          connection: { attemptId: candidate.attemptId },
        });
      });
    });

    it("says the same of another organization's sign-in and of one that never was", async () => {
      await inWorld(async (world) => {
        const other = await startedOrg(db);

        const elsewhere = connectionServiceFor(
          db,
          await signIn(db, other.finance),
          world.intuit,
        );

        const theirs = world.intuit.allow(await begun(elsewhere), "1");

        for (const answer of [theirs, { ...theirs, state: "n".repeat(43) }]) {
          await expect(world.service.finishConnection(answer)).resolves.toEqual(
            refused("unknown_sign_in"),
          );
        }

        expect(world.intuit.calls).toEqual([]);
        await expect(
          rowsOf(db, ATTEMPTS, [other.tenant]),
        ).resolves.toMatchObject([{ status: "started" }]);
      });
    });

    it("leaves no secret in any row, answer, log or audit entry", async () => {
      const spoken: unknown[] = [];

      const spies = (["log", "info", "warn", "error", "debug"] as const).map(
        (level) =>
          vi.spyOn(console, level).mockImplementation((...said) => {
            spoken.push(said);
          }),
      );

      try {
        await inWorld(async (world) => {
          const realm = world.intuit.addCompany({ name: "Hope Mission" });
          const lost = world.intuit.allow(await begun(world.service), realm);
          world.intuit.breakWith("company_down");
          spoken.push(await world.service.finishConnection(lost));
          world.intuit.breakWith(null);
          const { answer, candidate } = await reviewed(world, realm);
          spoken.push(
            candidate,
            await world.service.finishConnection(answer),
            await world.service.confirmConnection(
              confirming(candidate.attemptId),
            ),
            await world.service.getConnection({}),
          );

          await role(db, null);

          const tables = readRows(
            (
              await db.query(
                `SELECT format('%I.%I', n.nspname, c.relname) AS name
                   FROM pg_class AS c
                   JOIN pg_namespace AS n ON n.oid = c.relnamespace
                   JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
                  WHERE c.relkind = 'r' AND n.nspname IN ('public', 'private', 'authz')`,
              )
            ).rows,
          ).map(({ name }) => readText(name));

          expect(tables).toContain("public.audit_logs");

          for (const table of tables) {
            const { rows } = await db.query(
              `SELECT to_jsonb(t) AS r FROM ${table} AS t WHERE t.tenant_id::text = $1`,
              [world.tenant],
            );

            spoken.push(rows);
          }

          const said = JSON.stringify(spoken);
          expect(said).toContain(realm);
          expect(world.intuit.secrets.size).toBeGreaterThan(6);

          for (const secret of world.intuit.secrets) {
            expect(said).not.toContain(secret);
          }

          const [credentials] = await rowsOf(db, CREDENTIALS, [world.tenant]);
          const audit = JSON.stringify(await auditActions(db, world));
          expect(audit).toContain(readText(readRow(credentials).key_id));
          expect(audit).not.toContain(
            readText(readRow(credentials).sealed_credentials),
          );
          expect(
            (await auditActions(db, world)).map(({ action }) => action),
          ).toEqual([
            "accounting_connection_company_read",
            "accounting_connection_confirmed",
            "accounting_connection_rejected",
            "accounting_connection_started",
            "accounting_connection_started",
          ]);
        });
      } finally {
        for (const spy of spies) {
          spy.mockRestore();
        }
      }
    });

    describe("two people at once", () => {
      const raced = async (
        run: (sessions: {
          one: World;
          s1: Client;
          s2: Client;
          pid: number;
        }) => Promise<void>,
      ) => {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await letBooksConnect(db, "in_told_sessions");
          await expect(
            s1.query(
              "SELECT private.outside_books_can_connect(NULL, NULL) AS on",
            ),
          ).resolves.toMatchObject({ rows: [{ on: false }] });
          await Promise.all([db, s1, s2].map(tellSession));
          await db.query("BEGIN");
          const one = await connectionWorld(db);
          await db.query("COMMIT");
          committed.tenants.push(one.tenant);
          committed.users.push(one.finance.user);
          await run({ one, s1, s2, pid: await pidOf(s2) });
        } finally {
          await db.query("ROLLBACK");
          await letBooksConnect(db, "no");
          await Promise.all([s1.end(), s2.end()]);
        }
      };

      const committedReview = async (
        signedIn: World["signedIn"],
        intuit: World["intuit"],
        realm: string,
      ) => {
        await db.query("BEGIN");

        const { candidate } = await reviewed(
          { service: connectionServiceFor(db, signedIn, intuit), intuit },
          realm,
        );

        await role(db, null);
        await db.query("COMMIT");

        return candidate.attemptId;
      };

      const race = async (
        { s1, s2, pid }: { s1: Client; s2: Client; pid: number },
        [first, second]: {
          signedIn: World["signedIn"];
          intuit: World["intuit"];
          attemptId: string;
        }[],
      ) => {
        assert.ok(first && second);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await expect(
          connectionServiceFor(
            s1,
            first.signedIn,
            first.intuit,
          ).confirmConnection(confirming(first.attemptId)),
        ).resolves.toMatchObject({ outcome: "applied" });

        const waiting = connectionServiceFor(
          s2,
          second.signedIn,
          second.intuit,
        ).confirmConnection(confirming(second.attemptId));

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        const answer = await waiting;
        await s2.query("COMMIT");

        return answer;
      };

      it("gives one company to one of two organizations", async () => {
        await raced(async ({ one, ...sessions }) => {
          await db.query("BEGIN");
          const other = await startedOrg(db);
          const otherSignedIn = await signIn(db, other.finance);
          await db.query("COMMIT");
          committed.tenants.push(other.tenant);
          committed.users.push(other.finance.user);
          const realm = one.intuit.addCompany({ name: "Hope Mission" });

          await expect(
            race(sessions, [
              {
                ...one,
                attemptId: await committedReview(
                  one.signedIn,
                  one.intuit,
                  realm,
                ),
              },
              {
                signedIn: otherSignedIn,
                intuit: one.intuit,
                attemptId: await committedReview(
                  otherSignedIn,
                  one.intuit,
                  realm,
                ),
              },
            ]),
          ).resolves.toEqual(refused("destination_conflict"));
          await expect(connectionEffects(db, [one.tenant])).resolves.toEqual(
            EVERYTHING,
          );
          await expect(connectionEffects(db, [other.tenant])).resolves.toEqual(
            NOTHING,
          );
        });
      });

      it("gives one legal entity one of two companies", async () => {
        await raced(async ({ one, ...sessions }) => {
          await db.query("BEGIN");
          const colleague = await staff(db, one, "finance");
          const colleagueSignedIn = await signIn(db, colleague);
          await db.query("COMMIT");
          committed.users.push(colleague.user);
          const first = one.intuit.addCompany({ name: "Hope Mission" });
          const second = one.intuit.addCompany({ name: "Hope Mission" });

          await expect(
            race(sessions, [
              {
                ...one,
                attemptId: await committedReview(
                  one.signedIn,
                  one.intuit,
                  first,
                ),
              },
              {
                signedIn: colleagueSignedIn,
                intuit: one.intuit,
                attemptId: await committedReview(
                  colleagueSignedIn,
                  one.intuit,
                  second,
                ),
              },
            ]),
          ).resolves.toEqual(refused("books_exist"));
          await expect(connectionEffects(db, [one.tenant])).resolves.toEqual(
            EVERYTHING,
          );
          await expect(
            rowsOf(db, CONNECTIONS, [one.tenant]),
          ).resolves.toMatchObject([{ external_id: first }]);
        });
      });

      it.each(["prepares books in Asym", "connects a company"])(
        "lets the one who %s first win over the other",
        async (first) => {
          await raced(async ({ one, s1, s2, pid }) => {
            const realm = one.intuit.addCompany({ name: "Hope Mission" });

            const attemptId = await committedReview(
              one.signedIn,
              one.intuit,
              realm,
            );

            const connecting = async (session: Client) => {
              const result = await connectionServiceFor(
                session,
                one.signedIn,
                one.intuit,
              ).confirmConnection(confirming(attemptId));

              return result.outcome === "refused"
                ? result.reason
                : result.outcome;
            };

            const preparing = async (session: Client) => {
              const { data } = await prepare(session, one);
              const { outcome, reason } = readRow(data);

              return readText(reason ?? outcome);
            };

            const [winner, loser] =
              first === "connects a company"
                ? [connecting, preparing]
                : [preparing, connecting];

            await s1.query("BEGIN");
            await s2.query("BEGIN");
            await expect(winner(s1)).resolves.toBe("applied");
            const waiting = loser(s2);
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            await expect(waiting).resolves.toBe(
              first === "connects a company"
                ? "external_books_current"
                : "books_in_preparation",
            );
            await s2.query("COMMIT");

            expect([
              (await rowsOf(db, CONNECTIONS, [one.tenant])).length,
              (await rowsOf(db, PREPARATIONS, [one.tenant])).length,
            ]).toEqual(first === "connects a company" ? [1, 0] : [0, 1]);
          });
        },
      );

      it.each(["returns", "reads the company"])(
        "makes a sign-in that %s wait for a preparation that is being saved",
        async (step) => {
          await raced(async ({ one, s1, s2, pid }) => {
            const realm = one.intuit.addCompany({ name: "Hope Mission" });
            await db.query("BEGIN");

            const answer = one.intuit.allow(
              await begun(connectionServiceFor(db, one.signedIn, one.intuit)),
              realm,
            );

            await role(db, null);
            await db.query("COMMIT");
            await s1.query("BEGIN");
            await s2.query("BEGIN");

            const save = async () => {
              const { data } = await prepare(s1, one);
              expect(data).toMatchObject({ outcome: "applied" });
            };

            const { provider } = one.intuit;

            const service = connectionServiceFor(s2, one.signedIn, {
              ...one.intuit,
              provider: {
                ...provider,
                readCompany: async (...asked) => {
                  const company = await provider.readCompany(...asked);
                  await role(s2, null);
                  await s2.query("COMMIT");
                  await s2.query("BEGIN");
                  await save();

                  return company;
                },
              },
            });

            if (step === "returns") {
              await save();
            }

            const waiting = service.finishConnection(answer);
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            await expect(waiting).resolves.toEqual(
              refused("books_in_preparation"),
            );
            await role(s2, null);
            await s2.query("COMMIT");
            await expect(
              rowsOf(db, ATTEMPTS, [one.tenant]),
            ).resolves.toMatchObject([
              { status: "failed", sealed_credentials: null },
            ]);
          });
        },
      );
    });

    it("refuses the wrong legal entity of the same organization", async () => {
      await inWorld(async (world) => {
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        const second = await addEntity(db, world.tenant);
        await grantAllEntities(db, world.finance);
        await expect(
          world.service.confirmConnection(
            confirming(candidate.attemptId, { legalEntityId: second }),
          ),
        ).resolves.toEqual({
          outcome: "blocked",
          reason: "multi_entity_not_ready",
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });
  },
);
