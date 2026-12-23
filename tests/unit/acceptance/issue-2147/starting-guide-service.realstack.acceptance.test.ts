import { randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createStartingGuideService } from "../../../../packages/api/src/starting-guide/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { callGuide, guideOrg, text } from "./starting-guide-harness";

function serviceFor(
  db: Client,
  who: Staff,
  role: "staff" | "missionary",
  tenantId = who.tenant,
) {
  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(
        {
          tenantId: who.tenant,
          userId: who.user,
          profileId: randomUUID(),
          email: "member@example.test",
          assignmentId: who.assignment,
          role,
          staffRole: role === "staff" ? "finance" : null,
          isTenantAdmin: role === "staff",
          revision: "1",
        },
        async (name, args) => await callGuide(db, who, name, args),
      ),
    },
  });

  return createStartingGuideService(
    { tenantId, correlationId: randomUUID() },
    database,
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-2147: the guide's service on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("carries a guide from a first draft to a missionary's page, and away again", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const staff = serviceFor(db, org.curator, "staff");
        const missionary = serviceFor(db, org.missionary, "missionary");
        const guide = text("Welcome 🙂\nsecond line");

        await expect(staff.readForStaff()).resolves.toMatchObject({
          outcome: "found",
          answer: {
            standing: { state: "not_offered", revision: 0 },
            draft: null,
          },
        });
        await expect(
          staff.saveDraft({
            draft: guide,
            expectedRevision: 0,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          standing: { state: "not_offered", unpublishedChanges: true },
        });
        await expect(missionary.readOffered()).resolves.toEqual({
          outcome: "found",
          answer: { state: "not_offered" },
        });
        await expect(
          staff.changeOffer({
            action: "publish",
            expectedRevision: 1,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          standing: {
            state: "available",
            releaseNumber: 1,
            unpublishedChanges: false,
          },
        });
        await expect(missionary.readOffered()).resolves.toEqual({
          outcome: "found",
          answer: { state: "offered", guide },
        });
        await expect(
          staff.changeOffer({
            action: "disable",
            releaseNumber: 1,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          standing: { state: "disabled", releaseNumber: null },
        });
        await expect(missionary.readOffered()).resolves.toEqual({
          outcome: "found",
          answer: { state: "not_offered" },
        });
      });
    });

    it("reports a second writer as stale, with where the guide stands now", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const draft = text("Mine");
        await serviceFor(db, org.curator, "staff").saveDraft({
          draft,
          expectedRevision: 0,
          commandId: randomUUID(),
        });
        await expect(
          serviceFor(db, org.colleague, "staff").saveDraft({
            draft: text("Theirs"),
            expectedRevision: 0,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "stale",
          standing: { revision: 1 },
        });
      });
    });

    it("answers a missionary's write, and any read of another organization, as not permitted", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const other = await guideOrg(db);
        await expect(
          serviceFor(db, org.missionary, "missionary").readForStaff(),
        ).resolves.toEqual({ outcome: "not_permitted" });
        await expect(
          serviceFor(db, org.curator, "staff", other.tenant).readForStaff(),
        ).resolves.toEqual({ outcome: "not_permitted" });
      });
    });
  },
);
