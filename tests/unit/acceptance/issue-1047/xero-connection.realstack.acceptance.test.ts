import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  loginDigest,
  openCredentials,
} from "../../../../packages/api/src/admin/accounting/credential-seal";
import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  insertOutsideBooks,
  prepare,
  rowsOf,
  startSetup,
} from "../issue-3702/native-books-harness";
import {
  ATTEMPTS,
  CANDIDATES,
  CONNECTIONS,
  CREDENTIALS,
  EVERYTHING,
  GRANTS,
  KEYS,
  NOTHING,
  auditActions,
  callConnection,
  connectionEffects,
  connectionServiceFor,
  connectionWorld,
  letBooksConnect,
  signIn,
  tellSession,
} from "./connection-harness";
import type { SignedIn } from "./connection-harness";
import { XERO_CLIENT_ID, createFakeXero } from "./fake-xero";
import type { FakeXero } from "./fake-xero";

const refused = (reason: string, extra = {}) => ({
  outcome: "refused",
  reason,
  ...extra,
});

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

type Service = ReturnType<typeof connectionServiceFor>;

async function xeroWorld(db: Client) {
  const world = await connectionWorld(db);
  const xero = createFakeXero();

  return {
    ...world,
    xero,
    service: connectionServiceFor(db, world.signedIn, xero),
  };
}

type XeroWorld = Awaited<ReturnType<typeof xeroWorld>>;

const entityScope = (legalEntityId?: string) =>
  legalEntityId === undefined ? {} : { legalEntityId };

async function begunAtXero(service: Service, legalEntityId?: string) {
  const result = await service.beginConnection({
    provider: "xero",
    ...entityScope(legalEntityId),
  });

  if (result.outcome !== "applied") {
    throw new Error(`Expected the sign-in to begin: ${JSON.stringify(result)}`);
  }

  return result.authorizationUrl;
}

const finish = async (service: Service, answer: Json) =>
  await service.finishConnection(answer, "xero");

async function choiceOf(service: Service, legalEntityId?: string) {
  const result = await service.getConnection(entityScope(legalEntityId));

  if (result.outcome !== "found" || !result.connection.choice) {
    throw new Error("Expected organizations to choose from");
  }

  return result.connection.choice;
}

async function chosen(
  { service, xero }: { service: Service; xero: FakeXero },
  login: string,
  tenants: string[],
  legalEntityId?: string,
) {
  const answer = xero.allow(
    await begunAtXero(service, legalEntityId),
    login,
    tenants,
  );

  const result = await finish(service, answer);

  if (result.outcome !== "review") {
    throw new Error(`Expected a choice: ${JSON.stringify(result)}`);
  }

  return { answer, choice: await choiceOf(service, legalEntityId) };
}

type Choice = Awaited<ReturnType<typeof choiceOf>>;

const confirming = (choice: Choice, name?: string, extra = {}) => {
  const candidate = choice.companies.find(
    ({ companyName }) => name === undefined || companyName === name,
  );

  assert.ok(candidate, `Expected ${name ?? "an organization"} in the choice`);

  return {
    provider: "xero",
    attemptId: choice.attemptId,
    candidateId: candidate.candidateId,
    commandId: randomUUID(),
    ...extra,
  };
};

const DIGEST = "d".repeat(64);

const ISSUED = Math.floor(Date.now() / 1000) * 1000;

const digestOf = ({ xero }: XeroWorld, login: string) =>
  loginDigest(xero.provider, login);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1048: one exact Xero organization keeps the books",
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

    const inWorld = async (run: (world: XeroWorld) => Promise<void>) => {
      await inTx(db, async () => {
        const world = await xeroWorld(db);
        await letBooksConnect(db, "yes");
        await run(world);
      });
    };

    const addBooklessEntity = async (world: XeroWorld) => {
      const second = await addEntity(db, world.tenant);
      await grantAllEntities(db, world.finance);
      await startSetup(db, world.tenant, second, world.finance);

      return second;
    };

    const change = async (sql: string, params: unknown[]) => {
      await role(db, null);
      await db.query(sql, params);
    };

    const attemptsOf = async ({ tenant }: Pick<XeroWorld, "tenant">) =>
      await rowsOf(db, ATTEMPTS, [tenant]);

    const generationsOf = async ({ tenant }: Pick<XeroWorld, "tenant">) =>
      (await rowsOf(db, CREDENTIALS, [tenant]))
        .map(({ generation }) => Number(generation))
        .toSorted((one, two) => one - two);

    it("shows the one organization of the sign-in, picks nothing, and keeps exactly the confirmed one", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();

        const tenant = world.xero.addOrganization({
          name: "Hope Mission",
          country: "NZ",
          currency: "NZD",
        });

        const { choice } = await chosen(world, login, [tenant]);
        expect(choice).toMatchObject({
          provider: "xero",
          environment: "production",
          companies: [
            {
              companyName: "Hope Mission",
              companyIdEnding: tenant.slice(-8),
              country: "NZ",
              currency: "NZD",
            },
          ],
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          NOTHING,
        );

        const command = confirming(choice);
        await expect(
          world.service.confirmConnection(command),
        ).resolves.toMatchObject({
          outcome: "applied",
          legalEntityId: world.entity,
        });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          EVERYTHING,
        );

        const [connection] = await rowsOf(db, CONNECTIONS, [world.tenant]);
        expect(connection).toMatchObject({
          legal_entity_id: world.entity,
          provider: "xero",
          environment: "production",
          external_id: tenant,
          external_name: "Hope Mission",
          external_country: "NZ",
          external_currency: "NZD",
          provider_connection_id: world.xero.connectionId(login, tenant),
          candidate_id: command.candidateId,
          attempt_id: choice.attemptId,
          authorization_epoch: 1,
          connected_by: world.finance.user,
          ended_at: null,
        });
        await expect(rowsOf(db, GRANTS, [world.tenant])).resolves.toMatchObject(
          [
            {
              id: connection?.grant_id,
              provider: "xero",
              scopes: ["offline_access", "accounting.settings.read"],
              login_sha256: loginDigest(world.xero.provider, login),
            },
          ],
        );
        await expect(rowsOf(db, CANDIDATES, [world.tenant])).resolves.toEqual(
          [],
        );
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: {
            candidate: null,
            choice: null,
            connection: {
              provider: "xero",
              companyName: "Hope Mission",
              companyIdEnding: tenant.slice(-8),
            },
          },
        });
      });
    });

    it("asks Xero only to exchange the code and to read, once per organization", async () => {
      await inWorld(async (world) => {
        const tenants = ["Hope", "Peace"].map((name) =>
          world.xero.addOrganization({ name }),
        );

        await chosen(world, world.xero.addLogin(), tenants);
        expect(world.xero.calls.toSorted()).toEqual([
          "GET api.xero.com/api.xro/2.0/Organisation",
          "GET api.xero.com/api.xro/2.0/Organisation",
          "GET api.xero.com/connections",
          "GET api.xero.com/connections",
          "POST identity.xero.com/connect/token",
        ]);
      });
    });

    it("shows only what this sign-in allowed, without practices and demo companies", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();
        const earlier = world.xero.addOrganization({ name: "Earlier" });
        await chosen(world, login, [earlier]);

        const { choice } = await chosen(world, login, [
          world.xero.addOrganization({ name: "Peace Mission" }),
          world.xero.addOrganization({ name: "Hope Mission" }),
          world.xero.addOrganization({ name: "Books Ltd", type: "PRACTICE" }),
          world.xero.addOrganization({ name: "Demo Company", demo: true }),
        ]);

        expect(choice.companies.map(({ companyName }) => companyName)).toEqual([
          "Hope Mission",
          "Peace Mission",
        ]);
      });
    });

    it("tells two organizations with one name apart, and connects the chosen row", async () => {
      await inWorld(async (world) => {
        const first = world.xero.addOrganization({ name: "Hope Mission" });

        const second = world.xero.addOrganization({
          name: "Hope Mission",
          country: "AU",
        });

        const { choice } = await chosen(world, world.xero.addLogin(), [
          first,
          second,
        ]);

        const wanted = choice.companies.find(
          ({ companyIdEnding }) => companyIdEnding === second.slice(-8),
        );

        expect(wanted).toMatchObject({ country: "AU" });
        await expect(
          world.service.confirmConnection({
            ...confirming(choice),
            candidateId: wanted?.candidateId ?? "",
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          rowsOf(db, CONNECTIONS, [world.tenant]),
        ).resolves.toMatchObject([{ external_id: second }]);
      });
    });

    it("connects only a row that this sign-in stored", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();
        const tenant = world.xero.addOrganization({ name: "Hope Mission" });
        const { choice: earlier } = await chosen(world, login, [tenant]);
        const { choice } = await chosen(world, login, [tenant]);

        for (const candidateId of [
          randomUUID(),
          tenant,
          earlier.companies[0]?.candidateId ?? "",
        ]) {
          await expect(
            world.service.confirmConnection({
              ...confirming(choice),
              candidateId,
            }),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const candidateId of [undefined, "one"]) {
          const { candidateId: _left, ...command } = confirming(choice);
          await expect(
            world.service.confirmConnection(
              candidateId === undefined ? command : { ...command, candidateId },
            ),
          ).resolves.toEqual({ outcome: "invalid" });
        }

        await expect(
          world.service.confirmConnection(confirming(choice)),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("answers a repeated confirmation the same, and refuses it for another organization", async () => {
      await inWorld(async (world) => {
        const { choice } = await chosen(
          world,
          world.xero.addLogin(),
          ["Hope", "Peace"].map((name) => world.xero.addOrganization({ name })),
        );

        const command = confirming(choice, "Hope");
        const first = await world.service.confirmConnection(command);
        expect(first.outcome).toBe("applied");
        await expect(world.service.confirmConnection(command)).resolves.toEqual(
          { ...first, outcome: "exact_replay" },
        );
        await expect(
          world.service.confirmConnection({
            ...confirming(choice, "Hope"),
            candidateId: confirming(choice, "Peace").candidateId,
          }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
        await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
          EVERYTHING,
        );
      });
    });

    it("keeps the ID and shows the new name when an organization was renamed since", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();
        const tenant = world.xero.addOrganization({ name: "Hope Mission" });
        await chosen(world, login, [tenant]);
        world.xero.organizations.set(tenant, { name: "Hope International" });
        const { choice } = await chosen(world, login, [tenant]);
        expect(choice.companies).toMatchObject([
          {
            companyName: "Hope International",
            companyIdEnding: tenant.slice(-8),
          },
        ]);
      });
    });

    it.each([
      ["allowed nothing", []],
      ["allowed only a practice", [{ name: "Books", type: "PRACTICE" }]],
      ["allowed only the demo company", [{ name: "Demo", demo: true }]],
    ] as const)(
      "ends a sign-in that %s with one sentence",
      async (_label, allowed) => {
        await inWorld(async (world) => {
          const answer = world.xero.allow(
            await begunAtXero(world.service),
            world.xero.addLogin(),
            allowed.map((one) => world.xero.addOrganization(one)),
          );

          await expect(finish(world.service, answer)).resolves.toEqual(
            refused("no_company"),
          );
          await expect(attemptsOf(world)).resolves.toMatchObject([
            { status: "failed", sealed_credentials: null },
          ]);
        });
      },
    );

    it("shows ten organizations, and refuses eleven before it reads any", async () => {
      await inWorld(async (world) => {
        const tenants = Array.from({ length: 11 }, (_, index) =>
          world.xero.addOrganization({ name: `Mission ${index}` }),
        );

        const { choice } = await chosen(
          world,
          world.xero.addLogin(),
          tenants.slice(1),
        );

        expect(choice.companies).toHaveLength(10);

        const { length } = world.xero.calls;

        const answer = world.xero.allow(
          await begunAtXero(world.service),
          world.xero.addLogin(),
          tenants,
        );

        await expect(finish(world.service, answer)).resolves.toEqual(
          refused("too_many_companies"),
        );
        expect(world.xero.calls.slice(length)).not.toContain(
          "GET api.xero.com/api.xro/2.0/Organisation",
        );
      });
    });

    it.each([
      "lost_answer",
      "refuses_code",
      "unreadable",
      "no_connections",
      "organization_down",
    ] as const)(
      "ends the sign-in when Xero fails with %s, keeps no organization, and never tries the code twice",
      async (trouble) => {
        await inWorld(async (world) => {
          const login = world.xero.addLogin();
          const tenant = world.xero.addOrganization({ name: "Hope Mission" });

          const answer = world.xero.allow(
            await begunAtXero(world.service),
            login,
            [tenant],
          );

          world.xero.breakWith(trouble);
          await expect(finish(world.service, answer)).resolves.toMatchObject(
            refused("provider_error"),
          );
          world.xero.breakWith(null);
          await expect(finish(world.service, answer)).resolves.toEqual(
            refused("replay"),
          );
          await expect(rowsOf(db, CANDIDATES, [world.tenant])).resolves.toEqual(
            [],
          );
          await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
            NOTHING,
          );
          await chosen(world, login, [tenant]);
        });
      },
    );

    it("ends the sign-in when the person allows nothing at Xero, and never asks Xero", async () => {
      await inWorld(async (world) => {
        const { state } = world.xero.allow(
          await begunAtXero(world.service),
          world.xero.addLogin(),
          [],
        );

        await expect(
          finish(world.service, { state, error: "access_denied" }),
        ).resolves.toMatchObject(refused("declined"));
        expect(world.xero.calls).toEqual([]);
      });
    });

    it("takes no return of one provider for a sign-in at the other", async () => {
      await inWorld(async (world) => {
        const both = connectionServiceFor(
          db,
          world.signedIn,
          world.xero,
          world.intuit,
        );

        const atXero = world.xero.allow(
          await begunAtXero(both),
          world.xero.addLogin(),
          [],
        );

        await expect(
          both.finishConnection({ ...atXero, realmId: "1" }),
        ).resolves.toEqual(refused("wrong_scope"));
        expect(world.xero.calls).toEqual([]);
        expect(world.intuit.calls).toEqual([]);
      });
    });

    it("offers the providers this deployment runs with, and refuses the others", async () => {
      await inWorld(async (world) => {
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { canConnect: true, providers: ["xero"] },
        });
        await expect(world.service.beginConnection({})).resolves.toEqual(
          refused("not_available"),
        );
        await expect(
          world.service.beginConnection({ provider: "sage" }),
        ).resolves.toEqual({ outcome: "invalid" });
        await letBooksConnect(db, "no");
        await expect(world.service.getConnection({})).resolves.toMatchObject({
          connection: { canConnect: false, providers: [] },
        });
        await expect(
          world.service.beginConnection({ provider: "xero" }),
        ).resolves.toEqual(refused("not_available"));
        await expect(attemptsOf(world)).resolves.toEqual([]);
      });
    });

    it("seals the credentials to their grant and generation", async () => {
      await inWorld(async (world) => {
        const { choice } = await chosen(world, world.xero.addLogin(), [
          world.xero.addOrganization({ name: "Hope Mission" }),
        ]);

        await world.service.confirmConnection(confirming(choice));
        const [stored] = await rowsOf(db, CREDENTIALS, [world.tenant]);
        const row = readRow(stored);

        const sealed = {
          sealed: readText(row.sealed_credentials),
          keyId: readText(row.key_id),
        };

        const context = {
          provider: "xero",
          clientId: XERO_CLIENT_ID,
          environment: "production",
          tenantId: world.tenant,
          grantId: readText(row.grant_id),
          generation: 1,
          companyId: null,
        };

        expect(openCredentials(sealed, context, KEYS)?.refreshToken).toMatch(
          /^refresh-/u,
        );

        for (const other of [
          { grantId: randomUUID() },
          { generation: 2 },
          { tenantId: randomUUID() },
        ]) {
          expect(
            openCredentials(sealed, { ...context, ...other }, KEYS),
          ).toBeNull();
        }
      });
    });

    describe("one Xero sign-in for two legal entities", () => {
      const connectFirst = async (world: XeroWorld) => {
        const second = await addBooklessEntity(world);
        const login = world.xero.addLogin();
        const hope = world.xero.addOrganization({ name: "Hope" });
        const peace = world.xero.addOrganization({ name: "Peace" });
        const { choice } = await chosen(world, login, [hope], world.entity);
        await expect(
          world.service.confirmConnection(
            confirming(choice, "Hope", { legalEntityId: world.entity }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        return { second, login, hope, peace };
      };

      it("keeps one grant with two generations and two separate connections", async () => {
        await inWorld(async (world) => {
          const { second, login, hope, peace } = await connectFirst(world);
          const { choice } = await chosen(world, login, [peace], second);
          expect(choice.companies).toHaveLength(1);
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Peace", { legalEntityId: second }),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(connectionEffects(db, [world.tenant])).resolves.toEqual({
            grants: 1,
            credentials: 2,
            connections: 2,
            destinations: 2,
          });
          await expect(generationsOf(world)).resolves.toEqual([1, 2]);

          const connections = await rowsOf(db, CONNECTIONS, [world.tenant]);
          expect(new Set(connections.map((row) => row.grant_id)).size).toBe(1);
          expect(
            new Map(
              connections.map((row) => [row.legal_entity_id, row.external_id]),
            ),
          ).toEqual(
            new Map([
              [world.entity, hope],
              [second, peace],
            ]),
          );

          const newest = (await rowsOf(db, CREDENTIALS, [world.tenant])).find(
            ({ generation }) => Number(generation) === 2,
          );

          const row = readRow(newest);
          expect(
            openCredentials(
              {
                sealed: readText(row.sealed_credentials),
                keyId: readText(row.key_id),
              },
              {
                provider: "xero",
                clientId: XERO_CLIENT_ID,
                environment: "production",
                tenantId: world.tenant,
                grantId: readText(row.grant_id),
                generation: 2,
                companyId: null,
              },
              KEYS,
            ),
          ).not.toBeNull();
        });
      });

      it("leaves the other connection and its evidence as they were when one ends", async () => {
        await inWorld(async (world) => {
          const { second, login, peace } = await connectFirst(world);
          const { choice } = await chosen(world, login, [peace], second);
          await world.service.confirmConnection(
            confirming(choice, "Peace", { legalEntityId: second }),
          );

          const evidence = async () => ({
            connection: (await rowsOf(db, CONNECTIONS, [world.tenant])).find(
              (row) => row.legal_entity_id === second,
            ),
            credentials: await rowsOf(db, CREDENTIALS, [world.tenant]),
            grants: await rowsOf(db, GRANTS, [world.tenant]),
            shown: await world.service.getConnection({ legalEntityId: second }),
          });

          const before = await evidence();
          expect(before.shown).toMatchObject({
            connection: { connection: { companyName: "Peace" } },
          });
          await change(
            `UPDATE ${CONNECTIONS} SET ended_at = clock_timestamp()
              WHERE tenant_id = $1 AND legal_entity_id = $2`,
            [world.tenant, world.entity],
          );
          await expect(
            world.service.getConnection({ legalEntityId: world.entity }),
          ).resolves.toMatchObject({ connection: { connection: null } });
          await expect(evidence()).resolves.toEqual(before);
        });
      });

      it("refuses, names the legal entity and changes nothing when the login no longer reaches its organization", async () => {
        await inWorld(async (world) => {
          const { second, login, hope, peace } = await connectFirst(world);
          await change(
            "UPDATE public.legal_entities SET legal_name = 'Hope International, Inc.' WHERE id = $1",
            [world.entity],
          );
          world.xero.takeAway(login, hope);
          const before = await connectionEffects(db, [world.tenant]);
          const { choice } = await chosen(world, login, [peace], second);
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Peace", { legalEntityId: second }),
            ),
          ).resolves.toEqual(
            refused("connected_company_unreached", {
              legalEntityName: "Hope International, Inc.",
            }),
          );
          await expect(connectionEffects(db, [world.tenant])).resolves.toEqual(
            before,
          );
          await expect(rowsOf(db, CANDIDATES, [world.tenant])).resolves.toEqual(
            [],
          );
        });
      });

      it("does not count a connection that ended", async () => {
        await inWorld(async (world) => {
          const { second, login, hope, peace } = await connectFirst(world);
          world.xero.takeAway(login, hope);
          await change(
            `UPDATE ${CONNECTIONS} SET ended_at = clock_timestamp() WHERE tenant_id = $1`,
            [world.tenant],
          );
          const { choice } = await chosen(world, login, [peace], second);
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Peace", { legalEntityId: second }),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
        });
      });

      it("refuses one organization for both legal entities", async () => {
        await inWorld(async (world) => {
          const { second, login, hope } = await connectFirst(world);
          const { choice } = await chosen(world, login, [hope], second);
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Hope", { legalEntityId: second }),
            ),
          ).resolves.toEqual(refused("destination_conflict"));
          await expect(generationsOf(world)).resolves.toEqual([1]);
        });
      });

      it("lets only the newest of two waiting sign-ins of one login go on", async () => {
        await inWorld(async (world) => {
          const second = await addBooklessEntity(world);
          const login = world.xero.addLogin();
          const hope = world.xero.addOrganization({ name: "Hope" });
          const peace = world.xero.addOrganization({ name: "Peace" });

          const { choice: older } = await chosen(
            world,
            login,
            [hope],
            world.entity,
          );

          const { choice: newer } = await chosen(world, login, [peace], second);
          await expect(
            world.service.confirmConnection(
              confirming(older, "Hope", { legalEntityId: world.entity }),
            ),
          ).resolves.toEqual(refused("replaced"));
          await expect(
            world.service.confirmConnection(
              confirming(newer, "Peace", { legalEntityId: second }),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
        });
      });

      it("refuses when the generation moved between the review and the confirmation", async () => {
        await inWorld(async (world) => {
          const { second, login, peace } = await connectFirst(world);
          const { choice } = await chosen(world, login, [peace], second);
          await change(
            `INSERT INTO ${CREDENTIALS} (tenant_id, grant_id, generation, sealed_credentials, key_id, access_expires_at, refresh_expires_at, received_at)
             SELECT tenant_id, grant_id, 2, sealed_credentials, key_id, access_expires_at, refresh_expires_at, received_at
               FROM ${CREDENTIALS} WHERE tenant_id = $1`,
            [world.tenant],
          );
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Peace", { legalEntityId: second }),
            ),
          ).resolves.toEqual(refused("replaced"));
          await expect(
            rowsOf(db, CONNECTIONS, [world.tenant]),
          ).resolves.toHaveLength(1);
        });
      });
    });

    describe("credentials that Xero has replaced", () => {
      const during = (world: XeroWorld, run: () => Promise<void>) => {
        const { provider } = world.xero;

        return connectionServiceFor(db, world.signedIn, {
          provider: {
            ...provider,
            exchange: async (code) => {
              const credentials = await provider.exchange(code);
              await run();

              return credentials;
            },
          },
        });
      };

      const twoEntities = async (world: XeroWorld) => ({
        second: await addBooklessEntity(world),
        login: world.xero.addLogin(),
        hope: world.xero.addOrganization({ name: "Hope" }),
        peace: world.xero.addOrganization({ name: "Peace" }),
      });

      const returned = async (world: XeroWorld, legalEntityId: string) => {
        const url = await begunAtXero(world.service, legalEntityId);
        const state = new URL(url).searchParams.get("state") ?? "";

        const { data } = await callConnection(
          db,
          world.signedIn,
          "consume_accounting_connection",
          {
            p_tenant_id: world.tenant,
            p_provider: "xero",
            p_environment: "production",
            p_state_sha256: createHash("sha256").update(state).digest("hex"),
            p_correlation_id: randomUUID(),
          },
        );

        return readText(readRow(data).attempt_id);
      };

      const place = async (
        world: XeroWorld,
        attemptId: string,
        loginSha256: string,
        secondsAgo: number,
        who = world.signedIn,
      ) => {
        const { data, error } = await callConnection(
          db,
          who,
          "place_accounting_login",
          {
            p_tenant_id: world.tenant,
            p_attempt_id: attemptId,
            p_login_sha256: loginSha256,
            p_login_issued_at: new Date(
              ISSUED - secondsAgo * 1000,
            ).toISOString(),
            p_correlation_id: randomUUID(),
          },
        );

        return error ? error.code : readRow(data).outcome;
      };

      const statusOf = async (world: XeroWorld, attemptId: string) =>
        readRow(
          (await attemptsOf(world)).find(
            (attempt) => readRow(attempt).id === attemptId,
          ),
        ).status;

      it.each([
        [
          "somebody prepares books in Asym",
          async (world: XeroWorld, entity: string) => {
            await prepare(db, { ...world, entity });
          },
          "books_in_preparation",
        ],
        [
          "it ran out of time",
          async (world: XeroWorld, entity: string) => {
            await change(
              `UPDATE ${ATTEMPTS} SET expires_at = pg_catalog.clock_timestamp()
                WHERE tenant_id = $1 AND legal_entity_id = $2`,
              [world.tenant, entity],
            );
          },
          "expired",
        ],
        [
          "the accounting setup changed",
          async (world: XeroWorld, entity: string) => {
            await change(
              `UPDATE ${ATTEMPTS} SET setup_revision = setup_revision + 1
                WHERE tenant_id = $1 AND legal_entity_id = $2`,
              [world.tenant, entity],
            );
          },
          "wrong_scope",
        ],
        [
          "a later start for the same legal entity ended it",
          async (world: XeroWorld, entity: string) => {
            await begunAtXero(world.service, entity);
          },
          "expired",
        ],
      ] as const)(
        "ends the login's waiting sign-in when the new one is refused because %s",
        async (_label, meanwhile, reason) => {
          await inWorld(async (world) => {
            const { second, login, hope, peace } = await twoEntities(world);
            const { choice } = await chosen(world, login, [hope], world.entity);

            const answer = world.xero.allow(
              await begunAtXero(world.service, second),
              login,
              [peace],
            );

            await expect(
              finish(
                during(world, async () => await meanwhile(world, second)),
                answer,
              ),
            ).resolves.toEqual(refused(reason));
            await expect(
              world.service.confirmConnection(
                confirming(choice, "Hope", { legalEntityId: world.entity }),
              ),
            ).resolves.toEqual(refused("replaced"));
            await expect(
              connectionEffects(db, [world.tenant]),
            ).resolves.toEqual(NOTHING);
          });
        },
      );

      it("lets the sign-in go on that Xero issued last, when two returns overtake each other", async () => {
        await inWorld(async (world) => {
          const { second, login, hope, peace } = await twoEntities(world);

          const older = world.xero.allow(
            await begunAtXero(world.service, world.entity),
            login,
            [hope],
          );

          const newer = world.xero.allow(
            await begunAtXero(world.service, second),
            login,
            [peace],
          );

          await expect(
            finish(
              during(world, async () => {
                await expect(finish(world.service, newer)).resolves.toEqual({
                  outcome: "review",
                });
              }),
              older,
            ),
          ).resolves.toEqual(refused("replaced"));

          const choice = await choiceOf(world.service, second);
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Peace", { legalEntityId: second }),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
        });
      });

      it.each([
        [
          "the older one arrives first",
          20,
          10,
          "applied",
          "superseded",
          "consumed",
        ],
        [
          "the newer one arrives first",
          10,
          20,
          "replaced",
          "consumed",
          "superseded",
        ],
        [
          "Xero issued both at once",
          10,
          10,
          "expired",
          "superseded",
          "superseded",
        ],
      ] as const)(
        "keeps the one Xero issued last when %s",
        async (_label, firstAge, secondAge, answered, one, two) => {
          await inWorld(async (world) => {
            const { second } = await twoEntities(world);
            const first = await returned(world, world.entity);
            const next = await returned(world, second);
            await expect(place(world, first, DIGEST, firstAge)).resolves.toBe(
              "applied",
            );
            await expect(place(world, next, DIGEST, secondAge)).resolves.toBe(
              answered,
            );
            await expect(statusOf(world, first)).resolves.toBe(one);
            await expect(statusOf(world, next)).resolves.toBe(two);
          });
        },
      );

      it("asks for a new start, on both sides, when Xero issued both at once", async () => {
        await inWorld(async (world) => {
          const { second, login, hope } = await twoEntities(world);
          const { choice } = await chosen(world, login, [hope], world.entity);
          const next = await returned(world, second);
          await change(
            `UPDATE ${ATTEMPTS} SET login_issued_at = $2
              WHERE tenant_id = $1 AND login_issued_at IS NOT NULL`,
            [world.tenant, new Date(ISSUED - 10_000)],
          );
          await expect(
            place(world, next, digestOf(world, login), 10),
          ).resolves.toBe("expired");
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Hope", { legalEntityId: world.entity }),
            ),
          ).resolves.toEqual(refused("expired"));
        });
      });

      it("refuses an older one that arrives after a newer one was confirmed", async () => {
        await inWorld(async (world) => {
          const { second, login, hope } = await twoEntities(world);
          const older = await returned(world, second);
          const { choice } = await chosen(world, login, [hope], world.entity);
          await expect(
            world.service.confirmConnection(
              confirming(choice, "Hope", { legalEntityId: world.entity }),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });

          const [stored] = await rowsOf(db, CREDENTIALS, [world.tenant]);
          expect(readText(readRow(stored).login_issued_at)).toMatch(/^\d{4}-/u);
          await change(
            `UPDATE ${ATTEMPTS} SET login_sha256 = NULL, login_issued_at = NULL
              WHERE tenant_id = $1 AND status = 'connected'`,
            [world.tenant],
          );
          await expect(
            place(world, older, digestOf(world, login), 299),
          ).resolves.toBe("replaced");
        });
      });

      it("refuses an older one when the later one was refused itself", async () => {
        await inWorld(async (world) => {
          const { second } = await twoEntities(world);
          const older = await returned(world, world.entity);
          const later = await returned(world, second);
          await prepare(db, { ...world, entity: second });
          await expect(place(world, later, DIGEST, 10)).resolves.toBe(
            "destination_conflict",
          );
          await expect(place(world, older, DIGEST, 20)).resolves.toBe(
            "replaced",
          );
        });
      });

      it("changes nothing for somebody else's sign-in, whatever login is claimed", async () => {
        await inWorld(async (world) => {
          const { second, login, hope } = await twoEntities(world);
          await chosen(world, login, [hope], world.entity);
          const mine = await returned(world, second);
          const forged = digestOf(world, login);
          const colleague = await staff(db, world, "finance");
          await grantAllEntities(db, colleague);
          const before = await attemptsOf(world);
          await expect(
            place(world, mine, forged, 0, await signIn(db, colleague)),
          ).resolves.toBe("wrong_session");
          await expect(
            place(world, mine, forged, 0, await signIn(db, world.finance)),
          ).resolves.toBe("wrong_session");
          await expect(attemptsOf(world)).resolves.toEqual(before);

          await change(
            `UPDATE ${ATTEMPTS} SET started_by_assignment_id = $3
              WHERE tenant_id = $1 AND id = $2`,
            [world.tenant, mine, randomUUID()],
          );
          const moved = await attemptsOf(world);
          await expect(place(world, mine, forged, 0)).resolves.toBe(
            "wrong_scope",
          );
          await expect(attemptsOf(world)).resolves.toEqual(moved);
        });
      });

      it("takes no time of issue that lies ahead of the clock", async () => {
        await inWorld(async (world) => {
          const attemptId = await returned(world, world.entity);
          await expect(place(world, attemptId, DIGEST, -600)).resolves.toBe(
            "22023",
          );
        });
      });
    });

    it("refuses the same login in another organization of Core, and says no more than that", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();

        const { choice } = await chosen(world, login, [
          world.xero.addOrganization({ name: "Hope" }),
        ]);

        await world.service.confirmConnection(confirming(choice));

        const other = await startedOrg(db);

        const service = connectionServiceFor(
          db,
          await signIn(db, other.finance),
          world.xero,
        );

        const { choice: theirs } = await chosen(
          { service, xero: world.xero },
          login,
          [world.xero.addOrganization({ name: "Peace" })],
        );

        await expect(
          service.confirmConnection(confirming(theirs)),
        ).resolves.toEqual(refused("login_not_available"));
        await expect(connectionEffects(db, [other.tenant])).resolves.toEqual(
          NOTHING,
        );
        await expect(
          rowsOf(db, ATTEMPTS, [other.tenant]),
        ).resolves.toMatchObject([
          { status: "failed", sealed_credentials: null },
        ]);

        const told = JSON.stringify(await auditActions(db, other));

        for (const theirsNot of [
          world.tenant,
          world.entity,
          world.finance.user,
        ]) {
          expect(told).not.toContain(theirsNot);
        }
      });
    });

    it("lets a test login and the demo company serve two organizations of Core", async () => {
      await inWorld(async (world) => {
        const xero = createFakeXero("sandbox");
        const login = xero.addLogin();
        const demo = xero.addOrganization({ name: "Demo Company", demo: true });

        const live = xero.addOrganization({ name: "Live Org", demo: false });

        for (const org of [world, await startedOrg(db)]) {
          const service = connectionServiceFor(
            db,
            await signIn(db, org.finance),
            xero,
          );

          const { choice } = await chosen({ service, xero }, login, [
            demo,
            live,
          ]);

          expect(choice).toMatchObject({
            environment: "sandbox",
            companies: [{ companyName: "Demo Company" }],
          });
          await expect(
            service.confirmConnection(confirming(choice)),
          ).resolves.toMatchObject({ outcome: "applied" });
        }
      });
    });

    it("removes the organizations not chosen however the sign-in ends", async () => {
      await inWorld(async (world) => {
        const login = world.xero.addLogin();

        const tenants = ["Hope", "Peace"].map((name) =>
          world.xero.addOrganization({ name }),
        );

        const left = async () =>
          (await rowsOf(db, CANDIDATES, [world.tenant])).length;

        await chosen(world, login, tenants);
        await expect(left()).resolves.toBe(2);
        await begunAtXero(world.service);
        await expect(left()).resolves.toBe(0);
        const { choice } = await chosen(world, login, tenants);
        await change(
          `UPDATE ${ATTEMPTS} SET expires_at = clock_timestamp() - interval '1 second' WHERE tenant_id = $1 AND status = 'review'`,
          [world.tenant],
        );
        await expect(
          world.service.confirmConnection(confirming(choice)),
        ).resolves.toEqual(refused("expired"));
        await expect(left()).resolves.toBe(0);
      });
    });

    it.each([
      [
        "books_exist",
        async (world: XeroWorld) => {
          await insertOutsideBooks(db, world, "quickbooks_online");
        },
      ],
      [
        "books_in_preparation",
        async (world: XeroWorld) => {
          await prepare(db, world);
        },
      ],
    ] as const)(
      "refuses at the return and at the confirmation because of %s",
      async (reason, keep) => {
        await inWorld(async (world) => {
          const login = world.xero.addLogin();
          const tenant = world.xero.addOrganization({ name: "Hope" });
          const { choice } = await chosen(world, login, [tenant]);
          await keep(world);
          await expect(
            world.service.confirmConnection(confirming(choice)),
          ).resolves.toEqual(refused(reason));
          await expect(
            rowsOf(db, CONNECTIONS, [world.tenant]),
          ).resolves.toEqual([]);
        });

        await inWorld(async (world) => {
          const answer = world.xero.allow(
            await begunAtXero(world.service),
            world.xero.addLogin(),
            [world.xero.addOrganization({ name: "Hope" })],
          );

          const { provider } = world.xero;

          const interrupted = connectionServiceFor(db, world.signedIn, {
            provider: {
              ...provider,
              exchange: async (code) => {
                const credentials = await provider.exchange(code);
                await keep(world);

                return credentials;
              },
            },
          });

          await expect(finish(interrupted, answer)).resolves.toEqual(
            refused(reason),
          );
          expect(world.xero.calls).toEqual([
            "POST identity.xero.com/connect/token",
          ]);
        });
      },
    );

    it("leaves a sign-in to the session that began it", async () => {
      await inWorld(async (world) => {
        const elsewhere = await signIn(db, world.finance);
        const other = connectionServiceFor(db, elsewhere, world.xero);

        const { choice } = await chosen(world, world.xero.addLogin(), [
          world.xero.addOrganization({ name: "Hope" }),
        ]);

        await expect(other.getConnection({})).resolves.toMatchObject({
          connection: { choice: null },
        });
        await expect(
          other.confirmConnection(confirming(choice)),
        ).resolves.toEqual(refused("wrong_session"));
        await expect(
          callConnection(db, elsewhere, "place_accounting_login", {
            p_tenant_id: world.tenant,
            p_attempt_id: choice.attemptId,
            p_login_sha256: "a".repeat(64),
            p_login_issued_at: new Date().toISOString(),
            p_correlation_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ data: { outcome: "wrong_session" } });
      });
    });

    it("leaves no secret and no login in any row, answer, log or audit entry", async () => {
      const spoken: unknown[] = [];

      const spies = (["log", "info", "warn", "error", "debug"] as const).map(
        (level) =>
          vi.spyOn(console, level).mockImplementation((...said) => {
            spoken.push(said);
          }),
      );

      try {
        await inWorld(async (world) => {
          const login = world.xero.addLogin();
          const tenant = world.xero.addOrganization({ name: "Hope Mission" });

          const lost = world.xero.allow(
            await begunAtXero(world.service),
            login,
            [tenant],
          );

          world.xero.breakWith("organization_down");
          spoken.push(await finish(world.service, lost));
          world.xero.breakWith(null);
          const { answer, choice } = await chosen(world, login, [tenant]);

          const rows = async () => {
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

            expect(tables).toContain(CANDIDATES);

            for (const table of tables) {
              const { rows: found } = await db.query(
                `SELECT to_jsonb(t) AS r FROM ${table} AS t WHERE t.tenant_id::text = $1`,
                [world.tenant],
              );

              spoken.push(found);
            }
          };

          await rows();
          spoken.push(
            choice,
            await finish(world.service, answer),
            await world.service.confirmConnection(confirming(choice)),
            await world.service.getConnection({}),
          );
          await rows();

          const said = JSON.stringify(spoken);
          expect(said).toContain(tenant);
          expect(said).toContain(loginDigest(world.xero.provider, login));
          expect(world.xero.secrets).toContain(login);
          expect(world.xero.secrets.size).toBeGreaterThan(8);

          for (const secret of world.xero.secrets) {
            expect(said).not.toContain(secret);
          }

          const audit = JSON.stringify(await auditActions(db, world));

          for (const hidden of [
            tenant,
            "Hope Mission",
            loginDigest(world.xero.provider, login),
          ]) {
            expect(audit).not.toContain(hidden);
          }
        });
      } finally {
        for (const spy of spies) {
          spy.mockRestore();
        }
      }
    });

    describe("two sessions at once", () => {
      const raced = async (
        run: (sessions: {
          one: XeroWorld;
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
          await Promise.all([db, s1, s2].map(tellSession));
          await db.query("BEGIN");
          const one = await xeroWorld(db);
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

      const committedly = async <T>(run: () => Promise<T>) => {
        await db.query("BEGIN");
        const result = await run();
        await role(db, null);
        await db.query("COMMIT");

        return result;
      };

      const race = async (
        { s1, s2, pid }: { s1: Client; s2: Client; pid: number },
        xero: FakeXero,
        first: { signedIn: SignedIn; command: Json },
        second: { signedIn: SignedIn; command: Json },
      ) => {
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await expect(
          connectionServiceFor(s1, first.signedIn, xero).confirmConnection(
            first.command,
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const waiting = connectionServiceFor(
          s2,
          second.signedIn,
          xero,
        ).confirmConnection(second.command);

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        const answer = await waiting;
        await s2.query("COMMIT");

        return answer;
      };

      const otherOrg = async () => {
        const other = await committedly(async () => {
          const org = await startedOrg(db);

          return { ...org, signedIn: await signIn(db, org.finance) };
        });

        committed.tenants.push(other.tenant);
        committed.users.push(other.finance.user);

        return other;
      };

      it.each([
        ["one organization", "destination_conflict"],
        ["one login", "login_not_available"],
      ])(
        "gives %s to one of two organizations of Core",
        async (shared, reason) => {
          await raced(async ({ one, ...sessions }) => {
            const other = await otherOrg();
            const { xero } = one;
            const login = xero.addLogin();
            const tenant = xero.addOrganization({ name: "Hope" });

            const mine = await committedly(
              async () => await chosen(one, login, [tenant]),
            );

            const theirs = await committedly(
              async () =>
                await chosen(
                  {
                    service: connectionServiceFor(db, other.signedIn, xero),
                    xero,
                  },
                  shared === "one login" ? login : xero.addLogin(),
                  [
                    shared === "one login"
                      ? xero.addOrganization({ name: "Peace" })
                      : tenant,
                  ],
                ),
            );

            await expect(
              race(
                sessions,
                xero,
                { ...one, command: confirming(mine.choice) },
                { ...other, command: confirming(theirs.choice) },
              ),
            ).resolves.toEqual(refused(reason));
            await expect(connectionEffects(db, [one.tenant])).resolves.toEqual(
              EVERYTHING,
            );
            await expect(
              connectionEffects(db, [other.tenant]),
            ).resolves.toEqual(NOTHING);
          });
        },
      );

      it("gives one login one generation when it confirms twice at once", async () => {
        await raced(async ({ one, ...sessions }) => {
          const second = await committedly(
            async () => await addBooklessEntity(one),
          );

          const login = one.xero.addLogin();

          const { choice } = await committedly(
            async () =>
              await chosen(
                one,
                login,
                [one.xero.addOrganization({ name: "Hope" })],
                one.entity,
              ),
          );

          const { choice: newer } = await committedly(async () => {
            await change(
              `UPDATE ${ATTEMPTS} SET login_sha256 = repeat('b', 64) WHERE tenant_id = $1`,
              [one.tenant],
            );

            const later = await chosen(
              one,
              login,
              [one.xero.addOrganization({ name: "Peace" })],
              second,
            );

            await change(
              `UPDATE ${ATTEMPTS} SET login_sha256 = $2 WHERE tenant_id = $1`,
              [one.tenant, loginDigest(one.xero.provider, login)],
            );

            return later;
          });

          await expect(
            race(
              sessions,
              one.xero,
              {
                ...one,
                command: confirming(choice, "Hope", {
                  legalEntityId: one.entity,
                }),
              },
              {
                ...one,
                command: confirming(newer, "Peace", { legalEntityId: second }),
              },
            ),
          ).resolves.toEqual(refused("replaced"));
          await expect(connectionEffects(db, [one.tenant])).resolves.toEqual(
            EVERYTHING,
          );
          await expect(generationsOf(one)).resolves.toEqual([1]);
        });
      });
    });
  },
);
