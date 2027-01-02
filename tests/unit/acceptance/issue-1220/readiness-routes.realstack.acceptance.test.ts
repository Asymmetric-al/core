import {
  preparedReadinessSchema,
  readinessSchema,
} from "@asym/api/field-accounts/readiness/answer";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/readiness";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
} from "../issue-1133/field-accounts-harness";
import { publish } from "../issue-1153/support-publication-harness";
import {
  begun,
  prepared,
  scope,
  serviceFor,
  shadowOrg,
  workedThrough,
  withdrawn,
} from "../issue-1219/opening-shadow-harness";
import type { ShadowOrg } from "../issue-1219/opening-shadow-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const BASE = "https://admin.example.test/api/admin/field-accounts/readiness";

describe.skipIf(!ADMIN_URL)(
  "AL-1220 first start through Mission Control",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let org: ShadowOrg;

    const requests = staffRequests("caller-token", async (url, request) => {
      const who = org.finance;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callFieldAccounts(db, who, name, args),
      );
    });

    const get = () =>
      GET(
        new NextRequest(`${BASE}?legalEntityId=${org.entity}&currency=usd`, {
          headers: requests.headers(),
        }),
      );

    const post = (body: unknown) =>
      POST(
        new NextRequest(BASE, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("shows the entity’s current missionary view without disclosing its proof", () =>
      inTx(db, async () => {
        org = await shadowOrg(db);
        requests.select(fieldAccountCallerOf(org.finance, "finance"));

        const current = async () =>
          readinessSchema.parse(await (await get()).json());

        expect((await current()).publication).toEqual({
          version: 0,
          profile: null,
          effectiveAt: null,
        });

        for (const profile of [
          "activity_only",
          "balance_and_activity",
          "hidden",
        ]) {
          const version = await publish(db, org.finance, org.entity, profile);
          const view = await current();
          expect(view.publication).toMatchObject({ version, profile });
          expect(view.publication.effectiveAt).toBeTypeOf("string");
          expect(JSON.stringify(view)).not.toMatch(/sha256|digest/iu);
        }
      }));

    it("requires Finance and projects only the current review, including the reason a start is blocked", () =>
      inTx(db, async () => {
        org = await shadowOrg(db);
        requests.select(null);
        await expect(get()).resolves.toMatchObject({ status: 401 });
        requests.select(fieldAccountCallerOf(org.finance, "development"));
        await expect(get()).resolves.toMatchObject({ status: 403 });
        await expect(post({})).resolves.toMatchObject({ status: 403 });
        requests.select(fieldAccountCallerOf(org.finance, "finance"));
        const before = await get();
        expect(before.headers.get("cache-control")).toBe("private, no-store");
        const initial = readinessSchema.parse(await before.json());
        expect(initial.review).toBeNull();
        expect(initial.faults).toContain("opening_missing");

        const opening = await prepared(db, org);
        const shadowId = await begun(db, org, opening);
        await workedThrough(db, org, shadowId);

        const args = scope(org, {
          manifestId: opening.manifestId,
          shadowId,
          expectedVersion: 0,
          commandId: randomUUID(),
        });

        for (const extra of [
          { proofClass: "synthetic" },
          { ready: true },
          { releaseSha256: "a".repeat(64) },
          { publication: { profile: "hidden", version: 1 } },
          { publicationSha256: "a".repeat(64) },
          { optional: [] },
          { faults: [] },
          { tenantId: randomUUID() },
        ]) {
          await expect(post({ ...args, ...extra })).resolves.toMatchObject({
            status: 400,
          });
        }

        await expect(
          post({ ...args, shadowId: randomUUID() }),
        ).resolves.toMatchObject({ status: 404 });
        const saved = await post(args);
        expect(saved.status).toBe(200);

        const { readinessId } = preparedReadinessSchema.parse(
          await saved.json(),
        );

        const result = await get();
        const view: unknown = await result.json();
        expect(view).toMatchObject({
          outcome: "found",
          version: 1,
          accounts: 2,
          optional: [],
          proofClass: "synthetic",
          review: { readinessId },
          changes: [],
          faults: ["no_reviewed_schedule"],
        });
        expect(JSON.stringify(view)).not.toMatch(
          /actorId|assignmentId|sourcesSha256|amount|worker|donor/iu,
        );
        await withdrawn(db, org);

        const later = readinessSchema.parse(
          await serviceFor(db, org.finance).readReadiness(scope(org)),
        );

        expect(later.changes).toContain("manifest_not_current");
      }));
  },
);
