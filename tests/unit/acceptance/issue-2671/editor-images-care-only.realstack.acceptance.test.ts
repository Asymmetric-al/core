import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { pgError } from "../issue-2680/harness";
import { fixtureSessionId } from "../shared/provider-session";

const BUCKET = "document-uploads";

type Member = {
  role: "donor" | "missionary" | "staff";
  staffRole?: "finance" | "mobilizer" | "development" | "hr" | "member_care";
  admin?: boolean;
};

const REFUSED: [string, Member][] = [
  ["a donor", { role: "donor" }],
  ["a missionary", { role: "missionary" }],
  ["finance staff", { role: "staff", staffRole: "finance" }],
  ["mobilizer staff", { role: "staff", staffRole: "mobilizer" }],
  ["development staff", { role: "staff", staffRole: "development" }],
  ["hr staff", { role: "staff", staffRole: "hr" }],
  [
    "a tenant administrator outside Member Care",
    { role: "staff", staffRole: "finance", admin: true },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the editor-image storage database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: only Member Care staff, the one class that reaches the uploading editor, may write into their own editor-image folder",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function inTx(body: () => Promise<void>) {
      await db.query("begin");

      try {
        await db.query(
          "grant usage on schema storage to authenticated; grant select, insert, update on storage.objects to authenticated",
        );
        await body();
      } finally {
        await db.query("rollback");
      }
    }

    async function organization() {
      const tenant = randomUUID();
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'Editor probe', 'editor-probe-' || $1::text)",
        [tenant],
      );

      return tenant;
    }

    async function member(tenant: string, who: Member) {
      const user = randomUUID();
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, $1::text || '@example.test', now())",
        [user],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);
      await db.query(
        "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, $3, $4, $5, true)",
        [user, tenant, who.role, who.staffRole ?? null, who.admin ?? false],
      );

      return user;
    }

    async function asStorage<T>(
      user: string,
      tenant: string,
      body: () => Promise<T>,
      session = true,
    ): Promise<{ value: T | null; code: string | null }> {
      const sessionId = session
        ? await fixtureSessionId(db, "authenticated", user, tenant)
        : undefined;

      const claims = new Map([
        ["sub", user],
        ["role", "authenticated"],
      ]);

      if (sessionId) {
        claims.set("session_id", sessionId);
      }

      await db.query("savepoint storage_request");
      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
        [JSON.stringify(Object.fromEntries(claims))],
      );
      await db.query("set local role authenticated");

      try {
        const value = await body();
        await db.query("reset role");
        await db.query("release savepoint storage_request");

        return { value, code: null };
      } catch (error) {
        await db.query("rollback to savepoint storage_request");

        return { value: null, code: pgError(error).code ?? "?" };
      }
    }

    const folder = (tenant: string, user: string) =>
      `editor/${tenant}/${user}/${randomUUID()}.webp`;

    const upload = (user: string, name: string) =>
      db
        .query(
          "insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3) returning name",
          [BUCKET, name, user],
        )
        .then((r) => r.rowCount);

    it("a Member Care worker of each of two organizations uploads into the worker's own folder of the worker's own organization", () =>
      inTx(async () => {
        for (const tenant of [await organization(), await organization()]) {
          const care = await member(tenant, {
            role: "staff",
            staffRole: "member_care",
          });

          await expect(
            asStorage(care, tenant, () => upload(care, folder(tenant, care))),
          ).resolves.toEqual({ value: 1, code: null });
        }
      }));

    it("a tenant administrator whose staff role is Member Care uploads into the administrator's own folder", () =>
      inTx(async () => {
        const tenant = await organization();

        const care = await member(tenant, {
          role: "staff",
          staffRole: "member_care",
          admin: true,
        });

        await expect(
          asStorage(care, tenant, () => upload(care, folder(tenant, care))),
        ).resolves.toEqual({ value: 1, code: null });
      }));

    it.each(REFUSED)(
      "%s of the organization is refused an upload into the member's own folder, with no row written",
      (_label, who) =>
        inTx(async () => {
          const tenant = await organization();
          const user = await member(tenant, who);
          const name = folder(tenant, user);
          await expect(
            asStorage(user, tenant, () => upload(user, name)),
          ).resolves.toEqual({ value: null, code: "42501" });
          expect(
            (
              await db.query(
                "select count(*)::int as n from storage.objects where bucket_id = $1 and name = $2",
                [BUCKET, name],
              )
            ).rows[0],
          ).toEqual({ n: 0 });
        }),
    );

    it("a Member Care worker is refused another organization's folder, another member's folder, and any folder without a current staff session", () =>
      inTx(async () => {
        const tenant = await organization();
        const other = await organization();

        const care = await member(tenant, {
          role: "staff",
          staffRole: "member_care",
        });

        const colleague = await member(tenant, {
          role: "staff",
          staffRole: "member_care",
        });

        await member(other, { role: "staff", staffRole: "member_care" });

        for (const name of [folder(other, care), folder(tenant, colleague)]) {
          await expect(
            asStorage(care, tenant, () => upload(care, name)),
          ).resolves.toEqual({ value: null, code: "42501" });
        }

        await expect(
          asStorage(
            care,
            tenant,
            () => upload(care, folder(tenant, care)),
            false,
          ),
        ).resolves.toEqual({ value: null, code: "42501" });
      }));

    it("the update policy admits the same class: a Member Care worker rewrites the worker's own upload, and a donor's earlier upload in the donor's folder is not rewritten", () =>
      inTx(async () => {
        const tenant = await organization();

        const care = await member(tenant, {
          role: "staff",
          staffRole: "member_care",
        });

        const donor = await member(tenant, { role: "donor" });

        const names = {
          care: folder(tenant, care),
          donor: folder(tenant, donor),
        };

        await db.query(
          "insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3), ($1, $4, $5)",
          [BUCKET, names.care, care, names.donor, donor],
        );

        const rewrite = (name: string) =>
          db
            .query(
              "update storage.objects set metadata = jsonb_build_object('v', 1) where bucket_id = $1 and name = $2",
              [BUCKET, name],
            )
            .then((r) => r.rowCount);

        await expect(
          asStorage(care, tenant, () => rewrite(names.care)),
        ).resolves.toEqual({ value: 1, code: null });
        await expect(
          asStorage(donor, tenant, () => rewrite(names.donor)),
        ).resolves.toEqual({ value: 0, code: null });
      }));
  },
);
