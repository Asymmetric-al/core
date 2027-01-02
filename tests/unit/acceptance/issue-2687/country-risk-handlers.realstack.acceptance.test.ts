import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  SEED_VERSION,
  countryRiskIds,
  seedCountryRisk,
  seedDefaults,
  workerState,
} from "./country-risk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { databaseRequests } from "../issue-2671/foreign-id-requests";
import { fixtureSessionId } from "../shared/provider-session";
import { EXPOSURE_NOTICE } from "../../../../packages/api/src/admin/worker-country-risk/contract";
import {
  GET as readPolicy,
  POST as setPolicy,
  POST_ADOPT as adopt,
  POST_KEEP as keep,
} from "../../../../packages/api/src/admin/worker-country-risk/policy";
import {
  POST_CREATE as create,
  POST_LOWER as lower,
  POST_READ_COUNTRY as readCountry,
  PUT_COUNTRY as setCountry,
} from "../../../../packages/api/src/admin/worker-country-risk/workers";
import { POST_LIFT as lift } from "../../../../packages/api/src/admin/workers/commands";
import { GET_RECORD as readWorker } from "../../../../packages/api/src/admin/workers/read";
import { readRow } from "../../../fixtures/pg-results";

import type { JsonObject } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "worker-country-risk");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "worker-country-risk-service-role");
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: the country-risk handlers on the real database, rolled back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const requests = databaseRequests(db);
    const id = countryRiskIds();

    const people = {
      admin: id.US,
      finance: id.UF,
      hr: id.UH,
      care: id.UC,
      donor: id.UDA,
      missionary: id.UM,
    };

    type Name = keyof typeof people;

    const assignments = {
      admin: id.mS,
      finance: id.mF,
      hr: id.mH,
      care: id.mC,
      donor: id.mDA,
      missionary: id.mM,
    } satisfies Record<Name, string>;

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedCountryRisk(db, id);
      await db.query("delete from authz.memberships where id = $1", [id.mDAB]);
    });

    beforeEach(async () => {
      vi.stubGlobal("fetch", requests.fetch);
      await db.query("savepoint each_test");
    });

    afterEach(async () => {
      await requests.settled();
      vi.unstubAllGlobals();
      await db.query("rollback to savepoint each_test");
      const unexpected = requests.unexpected.splice(0);

      if (unexpected.length > 0) {
        throw new Error(unexpected.join("\n"));
      }
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const classOf = (name: Name) =>
      name === "donor" || name === "missionary" ? name : "staff";

    async function signIn(name: Name, proof = true) {
      const session = await fixtureSessionId(
        db,
        "authenticated",
        people[name],
        proof && classOf(name) === "staff" ? id.TA : undefined,
      );

      if (!proof) {
        await db.query(
          "delete from private.staff_session_proofs where session_id = $1",
          [session],
        );
      }

      requests.actAs({
        user: people[name],
        claims: JSON.stringify({
          session_id: session,
          sub: people[name],
          role: "authenticated",
          aal: "aal1",
        }),
      });
    }

    async function send<Params>(
      name: Name,
      handler: (
        request: NextRequest,
        context?: { params: Promise<Params> },
      ) => Promise<Response>,
      options: {
        params?: Params;
        body?: JsonObject;
        search?: string;
        proof?: boolean;
        method?: string;
      } = {},
    ) {
      await signIn(name, options.proof);

      const response = await handler(
        new NextRequest(
          `https://core.example.test/api/admin/x${options.search ?? ""}`,
          {
            method: options.method ?? (options.body ? "POST" : "GET"),
            headers: {
              authorization: "Bearer caller",
              "content-type": "application/json",
              "x-asym-role-class": classOf(name),
              "x-asym-tenant": id.TA,
              "x-asym-assignment": assignments[name],
            },
            ...(options.body && { body: JSON.stringify(options.body) }),
          },
        ),
        options.params === undefined
          ? undefined
          : { params: Promise.resolve(options.params) },
      );

      return {
        status: response.status,
        cache: response.headers.get("cache-control"),
        answer: readRow(await response.json()),
      };
    }

    const party = { partyId: id.pMA };

    const policy = (
      countryCode: string,
      level: string | null,
      expectedVersion = 0,
    ) => ({
      requestId: randomUUID(),
      expectedVersion,
      source: "Our own list",
      reason: "Yearly review",
      countries: [{ countryCode, level }],
    });

    const agreement = {
      expectedLevel: "restricted",
      level: "standard",
      clearDoNotPublish: false,
      consentedOn: "2026-12-30",
      consentEvidence: "Signed letter in the personnel file",
      reason: "Moved home",
    };

    const raise = async () => {
      await send("admin", setCountry, {
        params: party,
        body: { countryCode: "AQ", reason: "Moved there" },
      });

      return await send("admin", setPolicy, {
        body: policy("AQ", "restricted"),
      });
    };

    it("adopts a policy, says what it cannot take back, and lowers only with a recorded agreement", async () => {
      const raised = await raise();
      expect(raised).toMatchObject({
        status: 200,
        answer: { version: 1, workers_raised: 1, notice: EXPOSURE_NOTICE },
      });
      expect(raised.cache).toContain("no-store");

      await expect(
        send("admin", lower, {
          params: party,
          body: { ...agreement, consentEvidence: " \u200B " },
        }),
      ).resolves.toMatchObject({ status: 422 });
      await expect(
        send("admin", lower, {
          params: party,
          body: { ...agreement, expectedLevel: "high_risk" },
        }),
      ).resolves.toMatchObject({
        status: 409,
        answer: { code: "WORKER_LEVEL_CHANGED" },
      });
      await expect(
        send("admin", lower, { params: party, body: agreement }),
      ).resolves.toMatchObject({
        status: 200,
        answer: { security_level: "standard", security_level_source: "manual" },
      });
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "standard",
      });
    });

    it("adopts an offered list by its exact version, shows the policy, and keeps a review", async () => {
      await seedDefaults(db, { AQ: "sensitive" });

      const list = {
        requestId: randomUUID(),
        expectedVersion: 0,
        seedVersion: SEED_VERSION,
        reason: "Board decision",
      };

      await expect(
        send("admin", adopt, { body: { ...list, seedVersion: "another" } }),
      ).resolves.toMatchObject({ status: 404 });
      await expect(send("admin", adopt, { body: list })).resolves.toMatchObject(
        {
          status: 200,
          answer: { version: 1, workers_raised: 0, notice: null },
        },
      );
      await expect(
        send("admin", setPolicy, { body: policy("AQ", "restricted") }),
      ).resolves.toMatchObject({
        status: 409,
        answer: { code: "COUNTRY_RISK_CHANGED" },
      });

      await send("admin", setCountry, {
        params: party,
        body: { countryCode: "AQ", reason: "Moved there" },
      });
      await send("admin", setPolicy, { body: policy("AQ", "standard", 1) });

      const shown = await send("admin", readPolicy);
      expect(shown).toMatchObject({
        status: 200,
        answer: {
          version: 2,
          countries: [{ country_code: "AQ", own_level: "standard" }],
          reviews: { count: 1, open: [{ kind: "country_lowered" }] },
        },
      });

      const review = await db.query(
        "select id from private.country_risk_reviews where tenant_id = $1",
        [id.TA],
      );

      const params = { reviewId: String(readRow(review.rows[0]).id) };
      const body = { note: "Still travels there" };

      await expect(
        send("admin", keep, { params, body }),
      ).resolves.toMatchObject({ status: 200, answer: { changed: true } });
      await expect(
        send("admin", keep, { params, body }),
      ).resolves.toMatchObject({ status: 409 });
    });

    it("tells staff without clearance that a country hold is in force after the worker moved, and refuses to lift it without the agreement", async () => {
      await db.query(
        "update public.parties set public_alias = null where id = $1",
        [id.pMA],
      );
      await raise();
      await db.query(
        "insert into authz.security_clearance_roles (tenant_id, role_key, holds, changed_at, changed_by) values ($1, 'tenant_admin', false, now(), $2)",
        [id.TA, id.US],
      );
      await expect(send("admin", readPolicy)).resolves.toMatchObject({
        status: 403,
      });
      await send("admin", setCountry, {
        params: party,
        body: { countryCode: "NO", reason: "Moved again" },
      });

      const params = { assignmentId: id.mA };
      const record = await send("admin", readWorker, { params });
      expect(record).toMatchObject({
        status: 200,
        answer: { worker: { doNotPublish: true, countryHold: true } },
      });
      expect(JSON.stringify(record.answer)).not.toMatch(/"(?:AQ|NO)"/u);

      await expect(
        send("admin", lift, {
          params,
          body: { clearDoNotPublish: true, reason: "Came home" },
        }),
      ).resolves.toMatchObject({
        status: 409,
        answer: { code: "WORKER_CONSENT_REQUIRED" },
      });
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        hidden: true,
      });

      const other = await send("finance", readWorker, { params });
      expect(other.status).toBe(200);
      expect(readRow(other.answer.worker)).not.toHaveProperty("countryHold");
    });

    it("opens a worker's country only to clearance, and creates a worker who is protected from the start", async () => {
      await raise();
      const body = { reason: "Visa paperwork" };

      await expect(
        send("admin", readCountry, { params: party, body }),
      ).resolves.toMatchObject({ status: 200, answer: { country_code: "AQ" } });
      await expect(
        send("finance", readCountry, { params: party, body }),
      ).resolves.toMatchObject({ status: 403 });

      const worker = {
        displayName: "Worker Larch",
        legalName: "Legal Larch",
        countryCode: "AQ",
        realCountry: null,
        preciseLocation: null,
        level: null,
        alias: null,
        aliasIsPseudonym: false,
        legalEntityId: null,
        reason: "New worker",
      };

      await expect(
        send("admin", create, { body: worker }),
      ).resolves.toMatchObject({
        status: 422,
        answer: { code: "ALIAS_REQUIRED" },
      });
      await expect(
        send("admin", create, { body: { ...worker, alias: "Rowan" } }),
      ).resolves.toMatchObject({
        status: 201,
        answer: {
          security_level: "restricted",
          security_level_source: "country_default",
        },
      });
    });

    it("refuses what is not a country, a stale sign-in, and everybody without the right to change safety", async () => {
      for (const code of [
        "ZZ",
        "EU",
        "UK",
        "YU",
        "SU",
        "AN",
        "aq",
        "Antarctica",
      ]) {
        await expect(
          send("admin", setPolicy, { body: policy(code, "restricted") }),
          code,
        ).resolves.toMatchObject({ status: 422 });
      }

      for (const [handler, options] of [
        [setPolicy, { body: policy("AQ", "restricted") }],
        [lower, { params: party, body: agreement }],
      ] as const) {
        await expect(
          send("admin", handler, { ...options, proof: false }),
        ).resolves.toMatchObject({ status: 403 });
      }

      for (const name of [
        "finance",
        "hr",
        "care",
        "donor",
        "missionary",
      ] as const) {
        await expect(
          send(name, setPolicy, { body: policy("AQ", "restricted") }),
          name,
        ).resolves.toMatchObject({ status: 403 });
        await expect(send(name, readPolicy), name).resolves.toMatchObject({
          status: 403,
        });
      }
    });
  },
);
