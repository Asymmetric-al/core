import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  readFund,
  type CoreSession,
} from "../../../../apps/admin/src/cms/tenancy/core-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe("giving target boundaries", () => {
  it.each(["apps/admin/src/cms/tenancy/core-session.ts"])(
    "%s filters system funds in its project lookup via web_studio_fund_subject (AL-2680 WP7 PR 3)",
    (path) => {
      const source = readFileSync(path, "utf8");
      expect(source).toMatch(/\.rpc\("web_studio_fund_subject"/);
      expect(source).not.toMatch(/\.from\("funds"\)/);
      const migration = readFileSync(
        "supabase/migrations/20261202011100_wp7_3_publish_commands.sql",
        "utf8",
      );
      expect(migration).toMatch(
        /CREATE FUNCTION public\.web_studio_fund_subject[\s\S]*?AND f\.system_purpose IS NULL/,
      );
    },
  );

  it("exposes no direct organization-settings API or package export", () => {
    expect(existsSync("apps/admin/app/api/admin/org-settings/route.ts")).toBe(
      false,
    );
    expect(
      JSON.parse(readFileSync("packages/api/package.json", "utf8")).exports,
    ).not.toHaveProperty("./admin/org-settings");
  });
});

describe.skipIf(!ADMIN_URL)(
  "Web Studio's fund lookup as a staff editor",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const queryAs = asRole(db, id);
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    it("finds the organization's own fund and never its reserved fee-cover fund", async () => {
      const entity = randomUUID();
      const feeCover = randomUUID();
      const general = randomUUID();
      const editor = {
        sub: "UDEV",
        headers: { "x-asym-tenant": id.TA!, "x-asym-assignment": id.mDev! },
      };
      const session: CoreSession = {
        tenantId: id.TA!,
        client: {
          rpc: async (fn: string, args: Record<string, string>) => {
            const answer = await queryAs(
              "authenticated",
              editor,
              `select * from public.${fn}(p_tenant_id => '${args.p_tenant_id}', p_fund_id => '${args.p_fund_id}')`,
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
