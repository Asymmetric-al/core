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
import { z } from "zod";

import {
  EMERGENCY_REASON,
  IDENTITY,
  clearanceIds,
  seedClearance,
} from "./harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { databaseRequests } from "../issue-2671/foreign-id-requests";
import { fixtureSessionId } from "../shared/provider-session";
import { GET as readClearance } from "../../../../apps/admin/app/api/admin/worker-clearance/route";
import { PUT as setRole } from "../../../../apps/admin/app/api/admin/worker-clearance/roles/route";
import { GET as readAccess } from "../../../../apps/admin/app/api/admin/worker-clearance/access/route";
import { POST as askForAccess } from "../../../../apps/admin/app/api/admin/worker-clearance/workers/[partyId]/request/route";
import { POST as reveal } from "../../../../apps/admin/app/api/admin/worker-clearance/workers/[partyId]/reveal/route";
import { POST as decide } from "../../../../apps/admin/app/api/admin/worker-clearance/access/[grantId]/decision/route";
import { POST as review } from "../../../../apps/admin/app/api/admin/worker-clearance/access/[grantId]/review/route";
import { DELETE as endAccess } from "../../../../apps/admin/app/api/admin/worker-clearance/access/[grantId]/route";
import { GET as readSensitiveReads } from "../../../../apps/admin/app/api/admin/worker-clearance/audit/route";
import { createEmergencyStart } from "../../../../packages/api/src/admin/worker-clearance/identity-access";
import { reportIdentityEmergency } from "../../../../packages/api/src/admin/worker-clearance/emergency-alert";
import { readRow, readRowId, readRows } from "../../../fixtures/pg-results";

import type { JsonObject } from "@asym/database/types";
import type { captureMessage } from "@asym/lib/monitoring/sentry";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "worker-clearance");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "worker-clearance-service-role");
});

const answeredRows = z.array(z.json());
const rowsOf = (value: unknown) => readRows(answeredRows.parse(value));

const capture = vi.fn<typeof captureMessage>();

const startEmergency = createEmergencyStart((organizationId) =>
  reportIdentityEmergency(organizationId, capture),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: the worker-clearance handlers on the real database, rolled back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const requests = databaseRequests(db);
    const id = clearanceIds();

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
      await seedClearance(db, id);
      await db.query("delete from authz.memberships where id = $1", [id.mDAB]);
    });

    beforeEach(async () => {
      capture.mockClear();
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

    const party = { partyId: id.pK };
    const why = { reason: "Visa paperwork" };

    const open = (name: Name) =>
      send(name, reveal, { params: party, body: why });

    const ask = (name: Name, days: number | null = 7) =>
      send(name, askForAccess, {
        params: party,
        body: { ...why, requestId: randomUUID(), days },
      });

    const emergency = (name: Name, reason = EMERGENCY_REASON) =>
      send(name, startEmergency, {
        params: party,
        body: { requestId: randomUUID(), reason },
      });

    it("opens an identity to clearance with a reason, uncached, and refuses staff without it, donors and missionaries", async () => {
      const opened = await open("admin");
      expect(opened).toMatchObject({
        status: 200,
        answer: { party_id: id.pK, ...IDENTITY },
      });
      expect(opened.cache).toContain("no-store");

      for (const name of [
        "finance",
        "hr",
        "care",
        "donor",
        "missionary",
      ] as const) {
        const refused = await open(name);
        expect(refused.status, name).toBe(403);
        expect(JSON.stringify(refused.answer)).not.toContain("Kestrel");
      }

      await expect(
        send("admin", reveal, { params: party, body: { reason: " \u200B " } }),
      ).resolves.toMatchObject({ status: 422 });
    });

    it("does not tell staff without clearance whether a worker exists", async () => {
      const known = await open("finance");

      const unknown = await send("finance", reveal, {
        params: { partyId: randomUUID() },
        body: why,
      });

      expect({ ...unknown.answer, requestId: null }).toEqual({
        ...known.answer,
        requestId: null,
      });
      expect(unknown.status).toBe(known.status);
      await expect(
        send("admin", reveal, { params: { partyId: id.pZ }, body: why }),
      ).resolves.toMatchObject({ status: 404 });
    });

    it("takes clearance from administrators and gives it to another role, with a fresh proof", async () => {
      const change = { role: "tenant_admin", holds: false, ...why };
      const put = { method: "PUT", body: change };
      await expect(
        send("admin", setRole, { ...put, proof: false }),
      ).resolves.toMatchObject({
        status: 403,
        answer: { code: "FRESH_PROOF_REQUIRED" },
      });
      await expect(send("finance", setRole, put)).resolves.toMatchObject({
        status: 403,
      });
      await expect(send("admin", setRole, put)).resolves.toMatchObject({
        status: 200,
        answer: { role: "tenant_admin", holds: false, changed: true },
      });
      await expect(open("admin")).resolves.toMatchObject({
        status: 403,
        answer: { code: "SECURITY_CLEARANCE_REQUIRED" },
      });

      const shown = await send("admin", readClearance);
      expect(shown.status).toBe(200);
      expect(rowsOf(shown.answer.roles)).toContainEqual(
        expect.objectContaining({ role: "tenant_admin", holds: false }),
      );
      await expect(send("finance", readClearance)).resolves.toMatchObject({
        status: 403,
      });
    });

    it("lets staff ask, somebody else allow, and either of them end it", async () => {
      const asked = await ask("finance");
      expect(asked.status).toBe(201);
      const grant = { params: { grantId: readRowId(asked.answer) } };
      await expect(open("finance")).resolves.toMatchObject({ status: 403 });
      await expect(ask("finance")).resolves.toMatchObject({
        status: 409,
        answer: { code: "IDENTITY_ACCESS_ALREADY_ASKED" },
      });

      const allow = { ...grant, body: { allow: true, days: 7 } };
      await expect(send("finance", decide, allow)).resolves.toMatchObject({
        status: 403,
      });
      await expect(
        send("admin", decide, { ...allow, proof: false }),
      ).resolves.toMatchObject({
        status: 403,
        answer: { code: "FRESH_PROOF_REQUIRED" },
      });

      const waiting = await send("admin", readAccess);
      expect(waiting).toMatchObject({
        status: 200,
        answer: { clearance: true, queue: { counts: { requests: 1 } } },
      });

      await expect(
        send("admin", readAccess, { search: `?partyId=${id.pV}` }),
      ).resolves.toMatchObject({
        status: 200,
        answer: { queue: { counts: { requests: 0 }, requests: [] } },
      });
      await expect(
        send("finance", readAccess, { search: `?partyId=${id.pV}` }),
      ).resolves.toMatchObject({
        status: 200,
        answer: { own: [] },
      });
      await expect(
        send("admin", readAccess, { search: "?partyId=bad" }),
      ).resolves.toMatchObject({ status: 422 });
      await expect(
        send("admin", readAccess, {
          search: `?partyId=${id.pV}&partyId=${id.pK}`,
        }),
      ).resolves.toMatchObject({ status: 422 });

      await expect(send("admin", decide, allow)).resolves.toMatchObject({
        status: 200,
        answer: { changed: true },
      });
      await expect(open("finance")).resolves.toMatchObject({
        status: 200,
        answer: IDENTITY,
      });
      await expect(send("finance", readAccess)).resolves.toMatchObject({
        answer: {
          clearance: false,
          own: [{ state: "granted", party_id: id.pK }],
          queue: null,
        },
      });

      await expect(
        send("hr", endAccess, { ...grant, method: "DELETE" }),
      ).resolves.toMatchObject({ status: 404 });
      await expect(
        send("admin", endAccess, { ...grant, method: "DELETE" }),
      ).resolves.toMatchObject({ status: 200, answer: { changed: true } });
      await expect(open("finance")).resolves.toMatchObject({ status: 403 });
    });

    it("starts emergency access, alerts with the organization and nothing else, and has somebody else review it", async () => {
      await expect(emergency("finance", "urgent")).resolves.toMatchObject({
        status: 422,
      });
      await expect(
        send("finance", startEmergency, {
          params: party,
          body: { requestId: randomUUID(), reason: EMERGENCY_REASON },
          proof: false,
        }),
      ).resolves.toMatchObject({ status: 403 });
      expect(capture).not.toHaveBeenCalled();

      const started = await emergency("finance");
      expect(started.status).toBe(201);
      expect(capture.mock.calls).toEqual([
        [
          "Worker identity emergency access started",
          "warning",
          { organizationId: id.TA },
        ],
      ]);
      await expect(open("finance")).resolves.toMatchObject({
        status: 200,
        answer: IDENTITY,
      });

      const grant = { params: { grantId: readRowId(started.answer) } };
      const note = { ...grant, body: { note: "Called the consulate" } };
      await expect(send("admin", review, note)).resolves.toMatchObject({
        status: 409,
        answer: { code: "IDENTITY_ACCESS_STILL_LIVE" },
      });
      await send("finance", endAccess, { ...grant, method: "DELETE" });
      await expect(send("finance", review, note)).resolves.toMatchObject({
        status: 403,
      });
      await expect(send("admin", readAccess)).resolves.toMatchObject({
        answer: {
          queue: {
            counts: { reviews: 1 },
            reviews: [{ reason: EMERGENCY_REASON, reads: 1 }],
          },
        },
      });
      await expect(send("admin", review, note)).resolves.toMatchObject({
        status: 200,
        answer: { changed: true },
      });
    });

    it("identifies the worker by the safe label and shows only openings for the chosen emergency", async () => {
      const grant = readRowId((await emergency("finance")).answer);
      await open("admin");
      await open("finance");
      await send("finance", reveal, {
        params: party,
        body: { reason: "Contact the consulate" },
      });

      const search = `?category=security&grantId=${grant}`;
      const shown = await send("admin", readSensitiveReads, { search });

      expect(shown).toMatchObject({
        status: 200,
        answer: {
          has_more: false,
          reads: [
            { grant_id: grant, reason: "Contact the consulate" },
            { grant_id: grant, reason: "Visa paperwork" },
          ],
        },
      });
      const access = await send("admin", readAccess);
      expect(access).toMatchObject({
        status: 200,
        answer: {
          queue: {
            reviews: [
              { assignment_id: id.wK, worker_label: "Birch", reads: 2 },
            ],
            live: [{ assignment_id: id.wK, worker_label: "Birch" }],
          },
        },
      });
      expect(JSON.stringify([shown.answer, access.answer])).not.toContain(
        "Kestrel",
      );
      await expect(
        send("care", readSensitiveReads, { search }),
      ).resolves.toMatchObject({ status: 403 });
      await expect(
        send("admin", readSensitiveReads, {
          search: `?category=security&grantId=${randomUUID()}`,
        }),
      ).resolves.toMatchObject({ status: 200, answer: { reads: [] } });

      for (const invalid of [
        `${search}&grantId=${grant}`,
        "?category=security&grantId=no",
        `?category=care&grantId=${grant}`,
      ]) {
        await expect(
          send("admin", readSensitiveReads, { search: invalid }),
        ).resolves.toMatchObject({ status: 422 });
      }
    });

    it("shows security reads to clearance and care reads to member care access only", async () => {
      await open("admin");

      const security = { search: "?category=security" };
      const shown = await send("admin", readSensitiveReads, security);
      expect(shown).toMatchObject({
        status: 200,
        answer: {
          has_more: false,
          reads: [{ party_id: id.pK, access_basis: "clearance", ...why }],
        },
      });
      expect(JSON.stringify(shown.answer)).not.toContain("Kestrel");

      const [row] = rowsOf(shown.answer.reads);
      await expect(
        send("admin", readSensitiveReads, {
          search: `?${new URLSearchParams({
            category: "security",
            beforeAt: String(row?.read_at),
            beforeId: String(row?.id),
          })}`,
        }),
      ).resolves.toMatchObject({ status: 200, answer: { reads: [] } });

      for (const [name, category, status] of [
        ["care", "security", 403],
        ["care", "care", 200],
        ["admin", "care", 403],
        ["admin", "other", 422],
        ["donor", "security", 403],
      ] as const) {
        await expect(
          send(name, readSensitiveReads, { search: `?category=${category}` }),
          `${name} ${category}`,
        ).resolves.toMatchObject({ status });
      }
    });
  },
);
