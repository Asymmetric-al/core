import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { readFund } from "../../../../apps/admin/src/cms/tenancy/core-session";
import type { CoreSession } from "../../../../apps/admin/src/cms/tenancy/core-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { readMembershipIds } from "./membership-ids";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe("giving target boundaries", () => {
  it("exposes no direct organization-settings API or package export", () => {
    expect(existsSync("apps/admin/app/api/admin/org-settings/route.ts")).toBe(
      false,
    );

    const manifest: unknown = JSON.parse(
      readFileSync("packages/api/package.json", "utf-8"),
    );

    assert(isRecord(manifest));
    expect(manifest.exports).not.toHaveProperty("./admin/org-settings");
  });
});

describe.skipIf(!ADMIN_URL)(
  "Web Studio's fund lookup as a staff editor",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = readMembershipIds(fixtureIds());
    const queryAs = asRole(db, id);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("finds the organization's own fund and never its reserved fee-cover fund", async () => {
      const entity = randomUUID();
      const feeCover = randomUUID();
      const general = randomUUID();

      const editor = {
        sub: "UDEV",
        headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mDev },
      };

      const session: CoreSession = {
        tenantId: id.TA,
        client: {
          rpc: async (fn: string, args: Record<string, string>) => {
            if (
              fn !== "web_studio_fund_subject" ||
              Object.keys(args).sort().join(",") !== "p_fund_id,p_tenant_id"
            ) {
              throw new Error(
                `the fund reader called ${fn}(${Object.keys(args).join(", ")}), not web_studio_fund_subject(p_tenant_id, p_fund_id)`,
              );
            }

            const answer = await queryAs(
              "authenticated",
              editor,
              `select * from public.web_studio_fund_subject(p_tenant_id => '${args.p_tenant_id}', p_fund_id => '${args.p_fund_id}')`,
            );

            return {
              data: answer.code ? null : answer.rows,
              error: answer.code ? { message: answer.message } : null,
            };
          },
        } as unknown as CoreSession["client"],
      };

      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await db.query(
          "insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values ($1,$2,'acc2676 A','US','usd','acc2676 A')",
          [entity, id.TA],
        );
        await db.query(
          "insert into public.funds(id,tenant_id,legal_entity_id,name,fund_kind,system_purpose,public_visibility) values ($1,$3,$4,'Fee Cover','system','fee_cover','hidden'),($2,$3,$4,'General Fund','organization',null,'listed')",
          [feeCover, general, id.TA, entity],
        );

        const kinds = await db.query(
          "select id, fund_kind from public.funds where id = any($1::uuid[]) order by name",
          [[feeCover, general]],
        );

        expect(kinds.rows).toEqual([
          { id: feeCover, fund_kind: "system" },
          { id: general, fund_kind: "organization" },
        ]);

        await expect(readFund(session, general)).resolves.toMatchObject({
          id: general,
          name: "General Fund",
          isActive: true,
        });
        await expect(readFund(session, feeCover)).resolves.toBeNull();
        await expect(
          readFund(session, feeCover.toUpperCase()),
        ).resolves.toBeNull();
      } finally {
        await db.query("rollback");
      }
    });
  },
);
