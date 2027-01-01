import type { JsonObject, Tables } from "@asym/database/types";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { custodyImagePath } from "@asym/database/media-address";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  CALLER_MAIL_HUB_ALLOWED_EXPORTS,
  CALLER_MEDIA_STORE_ALLOWED_EXPORTS,
  CALLER_PRIVILEGED_IMPORT_EXCEPTIONS,
  CEILING,
  scanSource,
} from "../../../../scripts/verify/service-role-client-gate.mjs";
import {
  AUTHENTICATED_DEFINERS,
  RETIRED_RLS_EXCEPTIONS,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  asRoleInTx,
  caller,
  eveOrg,
  humanContext,
  inTx,
  suspend,
} from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";
import {
  readColumn,
  readInteger,
  readOptionalColumn,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const MIGRATION =
  "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql";

const HUB = "packages/api/src/email/sender-secrets.ts";

const RETIRED_CALLERS = [
  "packages/api/src/admin/comments/comment.ts",
  "packages/api/src/admin/comments/index.ts",
  "packages/api/src/admin/locations/index.ts",
  "packages/api/src/admin/mission-control-automations/route.ts",
  "packages/api/src/admin/workflows/notification-policy.ts",
  "packages/api/src/admin/workflows/summaries.ts",
  "packages/api/src/email/assets.ts",
  "packages/api/src/email/settings-store.ts",
  "packages/api/src/email/template-store.ts",
  "packages/api/src/email/template-test-send.ts",
  "packages/api/src/email/test-send.ts",
  "packages/api/src/pdf-templates/store.ts",
] as const;

const RETIRED_TABLES = [
  "email_template_system_bindings",
  "email_template_versions",
  "email_templates",
  "locations",
  "mission_control_automation_activity_logs",
  "mission_control_automation_rules",
  "workflow_notification_policies",
] as const;

const STAFF_READ_TABLES = [
  "locations",
  "workflow_notification_policies",
  "post_comments",
] as const;

const ISOLATED_TABLES = [
  ...RETIRED_TABLES.filter(
    (table) => table !== "mission_control_automation_activity_logs",
  ),
  "pdf_templates",
  "post_comments",
] as const;

const SESSION_SETTINGS = {
  default_from_email: "team@example.test",
  default_from_name: "Team",
  resend_api_key_encrypted: "enc:v1:fixture",
  resend_api_key_hint: "re_...1234",
} as const;

const PROVIDER_FACTS = {
  domain_authenticated: true,
  dkim_verified: true,
  spf_verified: true,
  deliverability_score: 90,
  validation_snapshot: {},
  inbound_domain_proven: "example.test",
} as const;

const SETTINGS_ROW = `SELECT is_connected, connection_verified_at::text AS connection_verified_at,
         last_error, default_from_email, inbound_domain_proven,
         inbound_domain_proven_at::text AS inbound_domain_proven_at,
         domain_authenticated, dkim_verified, spf_verified,
         deliverability_score, validation_snapshot
    FROM public.tenant_email_settings WHERE tenant_id = $1`;

function readAllowlist() {
  return z
    .object({
      entries: z.array(
        z.object({
          file: z.string(),
          kind: z.string(),
          count: z.number(),
          reason: z.string(),
        }),
      ),
    })
    .parse(
      JSON.parse(
        readFileSync(
          "docs/security/service-role-client-allowlist.json",
          "utf-8",
        ),
      ),
    );
}

function outsideFunctionBodies(sql: string) {
  return sql
    .replaceAll(/\$\$[\s\S]*?\$\$/g, "$$$$")
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .join("\n");
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe("AL-2677 WP4b Wave 3: settings and ops leave the service-role allowlist", () => {
  it("retires the twelve settings and ops caller entries (D-18, ADR 0012: the 52-entry, 72-site totals moved to the gate's shrink-only check; AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, so packages/graphql/handler.ts, 2 admin_client sites, holds no allowlist entry and no ceiling row)", () => {
    const entries = readAllowlist().entries;
    const files = new Set(entries.map((entry) => entry.file));

    for (const file of RETIRED_CALLERS) {
      expect(files.has(file), file).toBe(false);
      expect(CEILING.has(`${file} admin_client`), file).toBe(false);
      expect(readFileSync(file, "utf-8")).not.toMatch(
        /\b(?:getAdminClient|createAdminClient)\b/,
      );
    }

    expect(files.has("packages/graphql/handler.ts")).toBe(false);
    expect(
      [...CEILING.keys()].filter((key) => key.startsWith("packages/graphql/")),
    ).toEqual([]);
  });

  it.each(RETIRED_CALLERS)(
    "%s holds no service-role site of any kind, no allowlist entry and no ceiling row (D-18, ADR 0012)",
    (file) => {
      expect(scanSource(file, readFileSync(file, "utf-8")).sites).toEqual([]);
      expect(
        readAllowlist().entries.filter((entry) => entry.file === file),
      ).toEqual([]);
      expect(
        [...CEILING.keys()].filter((key) => key.startsWith(`${file} `)),
      ).toEqual([]);
    },
  );

  it("admits the mail hub as one ruled admin_client site", () => {
    const hub = readAllowlist().entries.filter((entry) => entry.file === HUB);
    expect(hub.map((entry) => [entry.kind, entry.count])).toEqual([
      ["admin_client", 1],
    ]);
    expect(readRequiredRow(hub[0]).reason).toMatch(/W4b-R26/);
    expect(CEILING.get(`${HUB} admin_client`)).toBe(1);
  }, 120_000);

  it("pins the hub's value surface and the caller exceptions that reach it", () => {
    const source = readFileSync(HUB, "utf-8");

    const exported = [
      ...source.matchAll(
        /^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm,
      ),
    ]
      .map((match) => readText(match[1]))
      .sort();

    expect(exported).toEqual([
      "deliverAuthorizedTestSend",
      "deliverFrozenMailNow",
      "deliverReplyCheck",
      "frozenMailDependencies",
      "openReplyCheckLetters",
      "readSystemTenantSender",
      "receivingIngress",
      "receivingMail",
      "recordVerifiedProviderFacts",
      "storedReceivingSecrets",
      "storedTenantEmailKeys",
      "tryReplyMailboxCode",
    ]);
    expect(source.match(/\bgetAdminClient\(/g)).toHaveLength(1);
    expect([...CALLER_PRIVILEGED_IMPORT_EXCEPTIONS].sort()).toEqual([
      "packages/api/src/email/sender-secrets",
      "packages/api/src/storage/media-store",
    ]);
    expect([...CALLER_MAIL_HUB_ALLOWED_EXPORTS]).toEqual([
      "deliverAuthorizedTestSend",
      "deliverReplyCheck",
      "openReplyCheckLetters",
      "receivingMail",
      "recordVerifiedProviderFacts",
      "tryReplyMailboxCode",
    ]);
    expect(CALLER_MEDIA_STORE_ALLOWED_EXPORTS).toContain("uploadEmailAsset");
  });

  it("records each retired table's closure and keeps the deny-by-default list one entry a line (D-18, ADR 0012: the list's own absence check moved to the real-stack gate case)", () => {
    const raw = readFileSync(
      "docs/security/rls-deny-by-default-exceptions.json",
      "utf-8",
    );

    for (const line of raw.split("\n").filter((l) => l.includes('"table"'))) {
      expect(line.trim().startsWith('{"table"'), line).toBe(true);
    }

    const retired = new Map(
      RETIRED_RLS_EXCEPTIONS.map((entry) => [entry.table, entry]),
    );

    for (const table of RETIRED_TABLES) {
      expect(retired.get(table)?.closedByMigration, table).toBe(
        "20270144010000_wp4b_wave3_settings_ops.sql",
      );
    }

    expect(AUTHENTICATED_DEFINERS).toContain(
      "public.admin_comment_authors(p_user_ids uuid[])",
    );
    expect(AUTHENTICATED_DEFINERS).not.toContain(
      "public.admin_workflow_run_summaries()",
    );
  });

  it("keeps the migration expand-only and free of custom app parameters", () => {
    const sql = readFileSync(MIGRATION, "utf-8");
    const ddl = outsideFunctionBodies(sql);
    expect(ddl).not.toMatch(
      /\bDROP\s+(?:TABLE|COLUMN|FUNCTION|TYPE|SCHEMA|VIEW|INDEX|TRIGGER)\b/i,
    );
    expect(ddl).not.toMatch(/\b(?:TRUNCATE|ALTER\s+COLUMN|RENAME\s+COLUMN)\b/i);
    expect(
      [...ddl.matchAll(/\bDROP\s+POLICY\b[^;]*;/gi)].map((m) => m[0]),
    ).toEqual([
      'DROP POLICY "authz staff tenant select pdf_templates" ON public.pdf_templates;',
    ]);
    expect(ddl).not.toMatch(
      /\b(?:GRANT|REVOKE)\b[^;]*\bON\s+(?:TABLE\s+)?public\.posts\b/i,
    );
    expect(sql).not.toMatch(/\bSET\s+(?:LOCAL\s+)?app\./i);
    expect(sql).not.toMatch(/set_config\(\s*'app\./i);
  });

  it("deletes the dead staff inbound retry dispatcher (M3)", () => {
    const adapter = readFileSync(
      "packages/api/src/workflows/adapters/inbound-email.ts",
      "utf-8",
    );

    expect(adapter).not.toMatch(/requestInboundEmailRetryDispatch/);
    expect(adapter).not.toMatch(/InboundRetryKind/);
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b Wave 3: settings and ops commands (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function asService(sql: string, params: unknown[] = []) {
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");

      return await asRoleInTx(db, "service_role", sql, params);
    }

    async function detailOf(
      who: Caller,
      sql: string,
      params: unknown[],
    ): Promise<{ code?: string; detail?: string }> {
      const ctx = await humanContext(db, who);
      await db.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [ctx.claims, ctx.headers],
      );
      await db.query("SAVEPOINT wave3_detail");
      await db.query("SET LOCAL ROLE authenticated");

      try {
        await db.query(sql, params);

        return {};
      } catch (error) {
        const e = z
          .object({
            code: z.string().optional(),
            detail: z.string().optional(),
          })
          .parse(error);

        return { code: e.code, detail: e.detail };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT wave3_detail");
        await db.query("RESET ROLE");
      }
    }

    function expectRefused(answer: Answer, code: string) {
      expect(answer.ok, answer.message ?? "").toBe(false);
      expect(answer.code, answer.message ?? "").toBe(code);
    }

    async function readsNothing(read: Promise<Answer>) {
      const answer = await read;
      expect(answer.ok, answer.message ?? answer.code ?? "").toBe(true);
      expect(answer.rows).toEqual([]);
    }

    it("gives the retired tables tenant_guard isolation (D-18, ADR 0012: the staff_read text check moved to the per-role read case)", async () => {
      for (const table of ISOLATED_TABLES) {
        const isolation = await db.query(
          `SELECT 1 FROM pg_policies
            WHERE schemaname = 'public' AND tablename = $1
              AND policyname = 'tenant_guard_isolation'
              AND 'tenant_guard' = ANY (roles)`,
          [table],
        );

        expect(isolation.rowCount, table).toBe(1);
      }

      const settings = await db.query(
        `SELECT policyname, cmd FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'tenant_email_settings'
            AND 'tenant_guard' = ANY (roles)
          ORDER BY policyname`,
      );

      expect(settings.rows).toEqual([
        { policyname: "tenant_guard_isolation", cmd: "SELECT" },
        { policyname: "tenant_guard_isolation_insert", cmd: "INSERT" },
        { policyname: "tenant_guard_isolation_update", cmd: "UPDATE" },
      ]);
    });

    async function member(
      tenant: string,
      role: "staff" | "donor" | "missionary",
      staffRole: string | null = null,
    ): Promise<Caller> {
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, `wave3-${role}-${user.slice(0, 8)}@example.test`],
      );
      await db.query(
        "UPDATE public.profiles SET tenant_id = $2 WHERE id = $1",
        [user, tenant],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, $3::authz.membership_role, $4::authz.staff_role, true, false) RETURNING id`,
            [user, tenant, role, staffRole],
          )
        ).rows[0],
      );

      return { user, tenant, assignment };
    }

    it.each(STAFF_READ_TABLES)(
      "lets every staff subrole of the organization read an unpublished %s row, each from its own fixture, and refuses staff of another organization and a donor or missionary of either (D-18, ADR 0012)",
      (table) =>
        inTx(db, async () => {
          const subroles = (
            await db.query(
              "SELECT unnest(enum_range(NULL::authz.staff_role))::text AS subrole",
            )
          ).rows.map((row) => readText(readColumn(row, "subrole")));

          expect(subroles).toEqual(
            expect.arrayContaining(["development", "finance", "member_care"]),
          );
          const A = await eveOrg(db, `Wave3 ${table} A`);
          const B = await eveOrg(db, `Wave3 ${table} B`);

          if (table === "locations") {
            await db.query(
              "INSERT INTO public.locations (tenant_id, title, lat, lng, status) VALUES ($1, 'Base', 1, 2, 'draft')",
              [A],
            );
          }

          if (table === "workflow_notification_policies") {
            await db.query(
              "INSERT INTO public.workflow_notification_policies (tenant_id) VALUES ($1)",
              [A],
            );
          }

          if (table === "post_comments") {
            const author = await member(A, "staff", "development");
            const post = randomUUID();
            await db.query(
              "INSERT INTO public.posts (id, tenant_id, content, status, review_state) VALUES ($1, $2, 'Wave3 unreviewed draft', 'draft', 'submitted')",
              [post, A],
            );
            await db.query(
              "INSERT INTO public.post_comments (post_id, user_id, content) VALUES ($1, $2, 'staff note')",
              [post, author.user],
            );
          }

          const read = `SELECT tenant_id::text AS tenant FROM public.${table}`;

          const rowsFor = async (who: Caller) => {
            const answer = await asCaller(db, who, read);
            expect(answer.ok, answer.message ?? "").toBe(true);

            return answer.rows;
          };

          for (const subrole of subroles) {
            await expect(
              rowsFor(await member(A, "staff", subrole)),
              `${subrole} staff of the organization`,
            ).resolves.toEqual([{ tenant: A }]);
            await expect(
              rowsFor(await member(B, "staff", subrole)),
              `${subrole} staff of another organization`,
            ).resolves.toEqual([]);
          }

          for (const role of ["donor", "missionary"] as const) {
            for (const [tenant, where] of [
              [A, "the organization"],
              [B, "another organization"],
            ] as const) {
              await expect(
                rowsFor(await member(tenant, role)),
                `${role} of ${where}`,
              ).resolves.toEqual([]);
            }
          }
        }),
    );

    it("passes the seven retired tables on the committed deny-by-default list and fails each one put back on it (D-18, ADR 0012)", async () => {
      const exceptions = z
        .looseObject({ entries: z.array(z.looseObject({ table: z.string() })) })
        .parse(
          JSON.parse(
            readFileSync(
              "docs/security/rls-deny-by-default-exceptions.json",
              "utf-8",
            ),
          ),
        );

      const {
        rows: [row],
      } = z
        .object({ rows: z.tuple([z.looseObject({})]) })
        .parse(await queryTenantRlsCatalog(db));

      const snapshot: unknown = JSON.parse(readText(Object.values(row)[0]));
      const retired = new Set<string>(RETIRED_TABLES);

      const retiredFailures = (list: typeof exceptions) =>
        readRows(evaluateTenantRlsCatalog(snapshot, list).failures)
          .filter((failure) => retired.has(readText(failure.table ?? "")))
          .map((failure) => [failure.table, failure.code]);

      expect(retiredFailures(exceptions)).toEqual([]);

      for (const table of RETIRED_TABLES) {
        expect(
          retiredFailures({
            ...exceptions,
            entries: [...exceptions.entries, { table }],
          }),
          table,
        ).toEqual([[table, "STALE_HAS_POLICY"]]);
      }
    });

    it("never lets a session read the stored Resend key", async () => {
      const columns = await db.query(
        `SELECT has_column_privilege('authenticated', 'public.tenant_email_settings', 'resend_api_key_encrypted', 'SELECT') AS key,
                has_column_privilege('authenticated', 'public.tenant_email_settings', 'default_from_email', 'SELECT') AS sender`,
      );

      expect(columns.rows[0]).toEqual({ key: false, sender: true });

      await inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 settings");
        const admin = await caller(db, T, "admin");
        const staff = await caller(db, T, "staff");

        const saved = await asCaller(
          db,
          admin,
          "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r",
          [T, JSON.stringify(SESSION_SETTINGS)],
        );

        expect(saved.ok, saved.message ?? "").toBe(true);
        expect(JSON.stringify(saved.rows[0]?.r)).not.toContain("enc:v1");

        expectRefused(
          await asCaller(
            db,
            admin,
            "SELECT resend_api_key_encrypted FROM public.tenant_email_settings",
          ),
          "42501",
        );

        const adminRead = await asCaller(
          db,
          admin,
          "SELECT default_from_email FROM public.tenant_email_settings",
        );

        expect(adminRead.rows).toEqual([
          { default_from_email: "team@example.test" },
        ]);
        await readsNothing(
          asCaller(
            db,
            staff,
            "SELECT default_from_email FROM public.tenant_email_settings",
          ),
        );
        expectRefused(
          await asCaller(
            db,
            staff,
            "SELECT public.disconnect_tenant_email_settings($1::uuid)",
            [T],
          ),
          "42501",
        );

        const disconnected = await asCaller(
          db,
          admin,
          "SELECT public.disconnect_tenant_email_settings($1::uuid) AS r",
          [T],
        );

        expect(disconnected.ok, disconnected.message ?? "").toBe(true);
        expect(
          (
            await db.query(
              "SELECT is_connected FROM public.tenant_email_settings WHERE tenant_id = $1",
              [T],
            )
          ).rows,
        ).toEqual([{ is_connected: false }]);
      });
    });

    it("W1 (review B1, N1): an administrator's session that sends any provider fact is refused and changes nothing, so another organization's inbound domain stays unowned", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 inbound claimant");
        const B = await eveOrg(db, "Wave3 inbound owner");
        const adminA = await caller(db, A, "admin");
        const victim = `${randomUUID()}.example.test`;
        await db.query(
          `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, default_from_email)
           VALUES ($1, true, $2)`,
          [B, `help@${victim}`],
        );

        const upsert =
          "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r";

        const claim = {
          ...SESSION_SETTINGS,
          default_from_email: `x@${victim}`,
        };

        const saved = await asCaller(db, adminA, upsert, [
          A,
          JSON.stringify(claim),
        ]);

        expect(saved.ok, saved.message ?? "").toBe(true);
        const before = (await db.query(SETTINGS_ROW, [A])).rows;
        expect(before).toEqual([
          expect.objectContaining({
            is_connected: true,
            last_error: null,
            inbound_domain_proven: null,
            inbound_domain_proven_at: null,
            domain_authenticated: false,
            dkim_verified: false,
            spf_verified: false,
            deliverability_score: null,
            validation_snapshot: null,
          }),
        ]);

        const asserted = {
          ...PROVIDER_FACTS,
          inbound_domain_proven: victim,
        };

        for (const [key, value] of Object.entries(asserted)) {
          expectRefused(
            await asCaller(db, adminA, upsert, [
              A,
              JSON.stringify({ ...claim, [key]: value }),
            ]),
            "22023",
          );
          expect((await db.query(SETTINGS_ROW, [A])).rows, key).toEqual(before);
        }

        expectRefused(
          await asCaller(db, adminA, upsert, [
            A,
            JSON.stringify({ ...claim, ...asserted }),
          ]),
          "22023",
        );
        expect((await db.query(SETTINGS_ROW, [A])).rows).toEqual(before);

        const routed = await db.query(
          "SELECT public.mail_inbound_store($1::jsonb) AS result",
          [
            {
              resend_email_id: randomUUID(),
              event_id: randomUUID(),
              to_recipients: [`help@${victim}`],
            },
          ],
        );

        expect(readColumn(routed.rows[0], "result")).toMatchObject({
          stored: false,
          held: true,
          cause: "inbound_domain_unproved",
        });
      }));

    it("W1 (review B1): only the service command records provider facts, for a live administrator's own organization and the connection it was asked about", async () => {
      const record =
        "SELECT public.record_tenant_email_provider_facts($1::uuid, $2::uuid, $3::timestamptz, $4::jsonb) AS r";

      const facts = JSON.stringify(PROVIDER_FACTS);
      await inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 provider facts");
        const U = await eveOrg(db, "Wave3 provider facts other");
        const admin = await caller(db, T, "admin");
        const adminU = await caller(db, U, "admin");

        const saved = await asCaller(
          db,
          admin,
          "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r",
          [T, JSON.stringify(SESSION_SETTINGS)],
        );

        expect(saved.ok, saved.message ?? "").toBe(true);

        const before = readRequiredRow(
          (
            await db.query<{ connection_verified_at: string | null }>(
              SETTINGS_ROW,
              [T],
            )
          ).rows[0],
        );

        const elsewhere = await asService(record, [
          adminU.assignment,
          adminU.user,
          before.connection_verified_at,
          facts,
        ]);

        expect(elsewhere.ok, elsewhere.message ?? "").toBe(true);
        expect(elsewhere.rows[0]?.r).toBeNull();
        expect((await db.query(SETTINGS_ROW, [T])).rows).toEqual([before]);
      });
      await inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 provider facts");
        const U = await eveOrg(db, "Wave3 provider facts other");
        const admin = await caller(db, T, "admin");
        const staff = await caller(db, T, "staff");
        const adminU = await caller(db, U, "admin");

        const saved = await asCaller(
          db,
          admin,
          "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r",
          [T, JSON.stringify(SESSION_SETTINGS)],
        );

        expect(saved.ok, saved.message ?? "").toBe(true);

        const before = readRequiredRow(
          (
            await db.query<{ connection_verified_at: string | null }>(
              SETTINGS_ROW,
              [T],
            )
          ).rows[0],
        );

        const unchanged = async () =>
          expect((await db.query(SETTINGS_ROW, [T])).rows).toEqual([before]);

        expectRefused(
          await asCaller(db, admin, record, [
            admin.assignment,
            admin.user,
            before.connection_verified_at,
            facts,
          ]),
          "42501",
        );
        expectRefused(
          await asService(record, [
            staff.assignment,
            staff.user,
            before.connection_verified_at,
            facts,
          ]),
          "42501",
        );
        expectRefused(
          await asService(record, [
            admin.assignment,
            adminU.user,
            before.connection_verified_at,
            facts,
          ]),
          "42501",
        );
        expectRefused(
          await asService(record, [
            randomUUID(),
            admin.user,
            before.connection_verified_at,
            facts,
          ]),
          "42501",
        );
        await unchanged();

        const stale = await asService(record, [
          admin.assignment,
          admin.user,
          "2001-01-01T00:00:00Z",
          facts,
        ]);

        expect(stale.ok, stale.message ?? "").toBe(true);
        expect(stale.rows[0]?.r).toBeNull();
        await unchanged();

        for (const wrong of [
          { ...PROVIDER_FACTS, inbound_domain_proven: "other.example.test" },
          { ...PROVIDER_FACTS, default_from_email: "x@example.test" },
          { ...PROVIDER_FACTS, deliverability_score: "90" },
          Object.fromEntries(
            Object.entries(PROVIDER_FACTS).filter(
              ([key]) => key !== "inbound_domain_proven",
            ),
          ),
        ]) {
          expectRefused(
            await asService(record, [
              admin.assignment,
              admin.user,
              before.connection_verified_at,
              JSON.stringify(wrong),
            ]),
            "22023",
          );
          await unchanged();
        }

        const recorded = await asService(record, [
          admin.assignment,
          admin.user,
          before.connection_verified_at,
          facts,
        ]);

        expect(recorded.ok, recorded.message ?? "").toBe(true);
        expect(recorded.rows[0]?.r).toMatchObject({
          tenant_id: T,
          inbound_domain_proven: "example.test",
          last_error: "inbound_recovery_pending",
          domain_authenticated: true,
        });
        const provenAt: unknown = expect.any(String);

        expect((await db.query(SETTINGS_ROW, [T])).rows).toEqual([
          expect.objectContaining({
            connection_verified_at: before.connection_verified_at,
            last_error: "inbound_recovery_pending",
            inbound_domain_proven: "example.test",
            inbound_domain_proven_at: provenAt,
            domain_authenticated: true,
            dkim_verified: true,
            spf_verified: true,
            deliverability_score: 90,
            validation_snapshot: {},
          }),
        ]);
      });
    });

    it("lets staff write locations only in their own tenant", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 locations A");
        const B = await eveOrg(db, "Wave3 locations B");
        const staffA = await caller(db, A, "staff");
        const staffB = await caller(db, B, "staff");
        const donorA = await caller(db, A, "donor");

        const upsert =
          "SELECT public.upsert_admin_location($1::uuid, $2::uuid, 'Base', 1, 2, 'custom', NULL, NULL, 'draft') AS r";

        const created = await asCaller(db, staffA, upsert, [A, null]);
        expect(created.ok, created.message ?? "").toBe(true);
        const id = readRowId(created.rows[0]?.r);

        const ownRead = await asCaller(
          db,
          staffA,
          "SELECT id FROM public.locations",
        );

        expect(ownRead.rows).toEqual([{ id }]);
        await readsNothing(
          asCaller(db, staffB, "SELECT id FROM public.locations"),
        );
        await readsNothing(
          asCaller(db, donorA, "SELECT id FROM public.locations"),
        );

        expectRefused(await asCaller(db, staffB, upsert, [B, id]), "P0002");
        expectRefused(
          await asCaller(
            db,
            staffB,
            "SELECT public.delete_admin_location($1::uuid, $2::uuid)",
            [B, id],
          ),
          "P0002",
        );
        expectRefused(await asCaller(db, staffB, upsert, [A, null]), "42501");
        expectRefused(await asCaller(db, donorA, upsert, [A, null]), "42501");

        const deleted = await asCaller(
          db,
          staffA,
          "SELECT public.delete_admin_location($1::uuid, $2::uuid) AS r",
          [A, id],
        );

        expect(deleted.ok, deleted.message ?? "").toBe(true);
      }));

    it("names the locations picker's workers from the Party, with or without a login, not from the login's profile or missionaries.profile_id", async () => {
      const handler = readFileSync(
        "packages/api/src/admin/locations/index.ts",
        "utf-8",
      );

      expect(handler).toContain("admin_missionary_directory_rows");
      expect(handler).not.toMatch(
        /profile_id|profiles!|\.from\("missionaries"\)/,
      );

      await inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 picker A");
        const B = await eveOrg(db, "Wave3 picker B");
        const staffA = await caller(db, A, "staff");
        const staffB = await caller(db, B, "staff");
        await db.query(
          "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Wave3 LE', 'US', 'usd', 'Wave3 LE')",
          [A],
        );
        const login = randomUUID();
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [login, `wave3-worker-${login.slice(0, 8)}@example.test`],
        );
        await db.query(
          "UPDATE public.profiles SET full_name = 'Linked Worker Wave3' WHERE user_id = $1",
          [login],
        );

        const worker = async (label: string, linkTo: string | null) => {
          const party = readRowId(
            (
              await db.query(
                "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, $2) RETURNING id",
                [A, label],
              )
            ).rows[0],
          );

          if (linkTo) {
            await db.query(
              "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
              [A, linkTo, party],
            );
          }

          return readRowId(
            (
              await db.query(
                "INSERT INTO public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) VALUES ($1, $2, NULL, $1) RETURNING id",
                [A, party],
              )
            ).rows[0],
          );
        };

        const linked = await worker("Party Linked Wave3", login);
        const unlinked = await worker("Party Unlinked Wave3", null);

        const read =
          "SELECT id, full_name FROM public.admin_missionary_directory_rows(200, 0)";

        const rows = (await asCaller(db, staffA, read)).rows;

        expect(rows).toEqual(
          expect.arrayContaining([
            { id: linked, full_name: "Party Linked Wave3" },
            { id: unlinked, full_name: "Party Unlinked Wave3" },
          ]),
        );
        await readsNothing(asCaller(db, staffB, read));

        const partner = await asCaller(
          db,
          staffA,
          "SELECT public.upsert_admin_location($1::uuid, NULL, 'Partner', 1, 2, 'partner', $2, NULL, 'draft') AS r",
          [A, linked],
        );

        expect(partner.ok, partner.message ?? "").toBe(true);
        expect(partner.rows[0]?.r).toMatchObject({
          tenant_id: A,
          type: "partner",
          linked_id: null,
        });
      });
    });

    it("keeps automations, the notification policy and PDF templates with the tenant administrator", () =>
      inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 admin only");
        const admin = await caller(db, T, "admin");
        const staff = await caller(db, T, "staff");

        const commands: [string, unknown[]][] = [
          [
            "SELECT public.save_mission_control_automation_rule($1::uuid, NULL, 'Rule', 'simple', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, 'review_first', false, 'draft') AS r",
            [T],
          ],
          [
            `SELECT public.upsert_workflow_notification_policy($1::uuid, '{"urgentOnRetry":["giving"]}'::jsonb) AS r`,
            [T],
          ],
          [
            `SELECT public.create_pdf_template($1::uuid, '{"name":"Receipt","design":{}}'::jsonb) AS r`,
            [T],
          ],
        ];

        for (const [sql, params] of commands) {
          expectRefused(await asCaller(db, staff, sql, params), "42501");
          const answer = await asCaller(db, admin, sql, params);
          expect(answer.ok, `${sql}: ${answer.message ?? ""}`).toBe(true);
        }

        expect(
          (
            await asCaller(
              db,
              staff,
              "SELECT overrides FROM public.workflow_notification_policies",
            )
          ).rows,
        ).toEqual([{ overrides: { urgentOnRetry: ["giving"] } }]);
        await readsNothing(
          asCaller(db, staff, "SELECT id FROM public.pdf_templates"),
        );
        expect(
          (await asCaller(db, admin, "SELECT id FROM public.pdf_templates"))
            .rows,
        ).toHaveLength(1);
      }));

    it("W2 (review N2): the PDF commands refuse another tenant's template id and version pointers", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 pdf A");
        const B = await eveOrg(db, "Wave3 pdf B");
        const admin = await caller(db, A, "admin");

        const [templateA, templateB, versionA, versionB] = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ];

        await db.query(
          `INSERT INTO public.pdf_templates (id, tenant_id, name, design)
           VALUES ($1, $2, 'A receipt', '{}'::jsonb), ($3, $4, 'B receipt', '{}'::jsonb)`,
          [templateA, A, templateB, B],
        );
        await db.query(
          `INSERT INTO public.pdf_template_versions
             (id, tenant_id, template_id, version_number, native_template, content_hash)
           VALUES ($1, $2, $3, 1, '{}'::jsonb, 'a'), ($4, $5, $6, 1, '{}'::jsonb, 'b')`,
          [versionA, A, templateA, versionB, B, templateB],
        );

        const create = (payload: JsonObject) =>
          asCaller(
            db,
            admin,
            "SELECT public.create_pdf_template($1::uuid, $2::jsonb) AS r",
            [A, JSON.stringify({ name: "Copy", design: {}, ...payload })],
          );

        const update = (patch: JsonObject) =>
          asCaller(
            db,
            admin,
            "SELECT public.update_pdf_template($1::uuid, $2::uuid, $3::jsonb) AS r",
            [A, templateA, JSON.stringify(patch)],
          );

        const pointers = [
          "native_template_current_draft_version_id",
          "native_template_current_published_version_id",
        ];

        expectRefused(await create({ id: templateB }), "22023");
        expectRefused(await create({ id: templateA }), "22023");

        for (const pointer of pointers) {
          expectRefused(await create({ [pointer]: versionB }), "22023");
          expectRefused(await update({ [pointer]: versionB }), "22023");
        }

        const rows = await db.query(
          `SELECT id, tenant_id, name, native_template_current_draft_version_id AS draft,
                  native_template_current_published_version_id AS published
             FROM public.pdf_templates WHERE tenant_id = ANY ($1::uuid[]) ORDER BY name`,
          [[A, B]],
        );

        expect(rows.rows).toEqual([
          {
            id: templateA,
            tenant_id: A,
            name: "A receipt",
            draft: null,
            published: null,
          },
          {
            id: templateB,
            tenant_id: B,
            name: "B receipt",
            draft: null,
            published: null,
          },
        ]);

        const copied = await create({
          native_template_current_published_version_id: versionA,
        });

        expect(copied.ok, copied.message ?? "").toBe(true);

        const moved = await update({
          native_template_current_draft_version_id: versionA,
        });

        expect(moved.ok, moved.message ?? "").toBe(true);
        expect(
          (
            await db.query(
              "SELECT native_template_current_draft_version_id AS draft FROM public.pdf_templates WHERE id = $1",
              [templateA],
            )
          ).rows,
        ).toEqual([{ draft: versionA }]);
      }));

    it("edits and deletes comment threads in the caller's tenant and refuses other tenants with not-found", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 comments A");
        const B = await eveOrg(db, "Wave3 comments B");
        const staffA = await caller(db, A, "staff");
        const staffB = await caller(db, B, "staff");
        const post = randomUUID();
        await db.query(
          `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
           VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
          [post, A],
        );

        const parent = readRowId(
          (
            await db.query(
              `INSERT INTO public.post_comments (post_id, user_id, content)
             VALUES ($1, $2, 'parent') RETURNING id`,
              [post, staffA.user],
            )
          ).rows[0],
        );

        await db.query(
          `INSERT INTO public.post_comments (post_id, user_id, parent_id, content)
           VALUES ($1, $2, $3, 'reply')`,
          [post, staffA.user, parent],
        );

        const edited = await asCaller(
          db,
          staffA,
          "SELECT public.update_admin_post_comment($1::uuid, $2::uuid, 'edited') AS r",
          [A, parent],
        );

        expect(edited.ok, edited.message ?? "").toBe(true);
        expect(readColumn(edited.rows[0], "r", "content")).toBe("edited");

        expectRefused(
          await asCaller(
            db,
            staffB,
            "SELECT public.update_admin_post_comment($1::uuid, $2::uuid, 'forged')",
            [B, parent],
          ),
          "P0002",
        );
        expectRefused(
          await asCaller(
            db,
            staffB,
            "SELECT public.delete_admin_post_comment_thread($1::uuid, $2::uuid, NULL, NULL)",
            [B, parent],
          ),
          "P0002",
        );

        const deleted = await asCaller(
          db,
          staffA,
          "SELECT public.delete_admin_post_comment_thread($1::uuid, $2::uuid, '203.0.113.7', 'vitest') AS r",
          [A, parent],
        );

        expect(deleted.ok, deleted.message ?? "").toBe(true);
        expect(deleted.rows[0]?.r).toMatchObject({
          deleted: true,
          deleted_count: 2,
        });
        expect(
          readInteger(
            readColumn(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.post_comments WHERE post_id = $1",
                  [post],
                )
              ).rows[0],
              "n",
            ),
          ),
        ).toBe(0);
        expect(
          (
            await db.query(
              `SELECT user_id, action FROM public.audit_logs
                WHERE tenant_id = $1 AND resource_id = $2`,
              [A, parent],
            )
          ).rows,
        ).toEqual([
          { user_id: staffA.user, action: "comment_deleted_by_admin" },
        ]);
      }));

    it("refuses stale email template writes and missing restore versions", () =>
      inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 templates");
        const admin = await caller(db, T, "admin");
        const staff = await caller(db, T, "staff");

        const create =
          "SELECT public.create_email_template($1::uuid, $2::jsonb, NULL) AS r";

        const payload = JSON.stringify({
          name: "Welcome",
          builder: "react_email",
          design_json: {},
        });

        expectRefused(await asCaller(db, staff, create, [T, payload]), "42501");
        const created = await asCaller(db, admin, create, [T, payload]);
        expect(created.ok, created.message ?? "").toBe(true);

        const template = readRow(readColumn(created.rows[0], "r", "template"));

        expect(template.version).toBe(1);

        expectRefused(
          await asCaller(
            db,
            admin,
            `SELECT public.update_email_template($1::uuid, $2::uuid, 99, '{"name":"Late"}'::jsonb, NULL, false)`,
            [T, template.id],
          ),
          "40001",
        );
        await expect(
          detailOf(
            admin,
            "SELECT public.restore_email_template_version($1::uuid, $2::uuid, 42, 1, NULL, false)",
            [T, template.id],
          ),
        ).resolves.toEqual({ code: "P0002", detail: "version_not_found" });
        await expect(
          detailOf(
            admin,
            "SELECT public.update_email_template($1::uuid, $2::uuid, 1, '{}'::jsonb, NULL, false)",
            [T, randomUUID()],
          ),
        ).resolves.toEqual({ code: "P0002", detail: "template_not_found" });

        const missing = await asCaller(
          db,
          admin,
          "SELECT public.delete_email_template($1::uuid, $2::uuid) AS r",
          [T, randomUUID()],
        );

        expect(missing.rows[0]?.r).toMatchObject({ deleted: false });
      }));

    it("runs the mail and export workers on service_role only, anchored on their rows", () =>
      inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 workers");
        const admin = await caller(db, T, "admin");
        const staff = await caller(db, T, "staff");
        const donor = await caller(db, T, "donor");

        const settings = await asCaller(
          db,
          admin,
          "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r",
          [T, JSON.stringify(SESSION_SETTINGS)],
        );

        expect(settings.ok, settings.message ?? "").toBe(true);

        const saved = readRequiredRow(
          (
            await db.query<
              Pick<
                Tables<"tenant_email_settings">,
                "id" | "connection_verified_at" | "last_error"
              >
            >(
              "SELECT id, connection_verified_at::text AS connection_verified_at, last_error FROM public.tenant_email_settings WHERE tenant_id = $1",
              [T],
            )
          ).rows[0],
        );

        expect(saved.last_error).toBeNull();

        const facts = await asService(
          "SELECT public.record_tenant_email_provider_facts($1::uuid, $2::uuid, $3::timestamptz, $4::jsonb) AS r",
          [
            admin.assignment,
            admin.user,
            saved.connection_verified_at,
            JSON.stringify(PROVIDER_FACTS),
          ],
        );

        expect(facts.ok, facts.message ?? "").toBe(true);

        const row = readRequiredRow(
          (
            await db.query<
              Pick<
                Tables<"tenant_email_settings">,
                "id" | "connection_verified_at" | "last_error"
              >
            >(
              "SELECT id, connection_verified_at::text AS connection_verified_at, last_error FROM public.tenant_email_settings WHERE tenant_id = $1",
              [T],
            )
          ).rows[0],
        );

        expect(row.last_error).toBe("inbound_recovery_pending");

        for (const [sql, params] of [
          [
            "SELECT public.mark_tenant_email_settings_inbound_proven($1::uuid, $2::timestamptz, 'recovered')",
            [row.id, row.connection_verified_at],
          ],
          [
            "SELECT public.mail_read_test_sender($1::uuid, $2::uuid)",
            [admin.assignment, admin.user],
          ],
          ["SELECT public.mail_read_tenant_sender($1::uuid)", [T]],
          [
            "SELECT public.record_tenant_email_provider_facts($1::uuid, $2::uuid, $3::timestamptz, $4::jsonb)",
            [
              admin.assignment,
              admin.user,
              row.connection_verified_at,
              JSON.stringify(PROVIDER_FACTS),
            ],
          ],
        ] satisfies [string, unknown[]][]) {
          expectRefused(await asCaller(db, admin, sql, params), "42501");
        }

        const marked = await asService(
          "SELECT public.mark_tenant_email_settings_inbound_proven($1::uuid, $2::timestamptz, 'recovered') AS r",
          [row.id, row.connection_verified_at],
        );

        expect(marked.rows[0]?.r).toBe(true);
        expect(
          readColumn(
            (
              await db.query(
                "SELECT last_error FROM public.tenant_email_settings WHERE id = $1",
                [row.id],
              )
            ).rows[0],
            "last_error",
          ),
        ).toBeNull();

        const sender = await asService(
          "SELECT public.mail_read_test_sender($1::uuid, $2::uuid) AS r",
          [admin.assignment, admin.user],
        );

        expect(sender.rows[0]?.r).toMatchObject({
          default_from_email: "team@example.test",
          resend_api_key_encrypted: "enc:v1:fixture",
        });
        expectRefused(
          await asService(
            "SELECT public.mail_read_test_sender($1::uuid, $2::uuid)",
            [staff.assignment, staff.user],
          ),
          "42501",
        );

        const system = await asService(
          "SELECT public.mail_read_tenant_sender($1::uuid) AS r",
          [T],
        );

        expect(system.rows[0]?.r).toMatchObject({
          tenant_id: T,
          domain_authenticated: true,
        });

        const exportAudit =
          "SELECT public.record_export_audit($1::uuid, $2::uuid, $3, 'crm_export', NULL, '{}'::jsonb, NULL, NULL) AS r";

        expectRefused(
          await asService(exportAudit, [
            staff.assignment,
            staff.user,
            "crm_export_deleted",
          ]),
          "22023",
        );
        expectRefused(
          await asService(exportAudit, [
            donor.assignment,
            donor.user,
            "crm_export_created",
          ]),
          "42501",
        );
        expectRefused(
          await asService(exportAudit, [
            staff.assignment,
            admin.user,
            "crm_export_created",
          ]),
          "42501",
        );

        const audited = await asService(exportAudit, [
          staff.assignment,
          staff.user,
          "crm_export_created",
        ]);

        expect(audited.ok, audited.message ?? "").toBe(true);
        expect(
          (
            await db.query(
              "SELECT tenant_id, user_id, action FROM public.audit_logs WHERE id = $1",
              [audited.rows[0]?.r],
            )
          ).rows,
        ).toEqual([
          { tenant_id: T, user_id: staff.user, action: "crm_export_created" },
        ]);

        const sends = (
          await db.query<{ id: string; status: string }>(
            `INSERT INTO public.email_send_logs (tenant_id, idempotency_key, correlation_id, status)
             VALUES ($1, $2, $2, 'sent'), ($1, $3, $3, 'suppressed')
             RETURNING id, status`,
            [T, `wave3-${randomUUID()}`, `wave3-${randomUUID()}`],
          )
        ).rows;

        const sent = readRowId(sends.find((s) => s.status === "sent"));

        const suppressed = readRowId(
          sends.find((s) => s.status === "suppressed"),
        );

        const suppression =
          "SELECT public.record_mail_suppression_audit($1::uuid, '{}'::jsonb) AS r";

        expectRefused(await asService(suppression, [sent]), "P0002");
        expectRefused(await asService(suppression, [randomUUID()]), "P0002");
        expectRefused(
          await asCaller(db, admin, suppression, [suppressed]),
          "42501",
        );
        const recorded = await asService(suppression, [suppressed]);
        expect(recorded.ok, recorded.message ?? "").toBe(true);
      }));

    it("W5 (review N7): a send refused after its provider call is audited as suppressed, and no other unknown send is", () =>
      inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 refused after call");

        const sends = (
          await db.query<{ id: string; status: string; error_code: string }>(
            `INSERT INTO public.email_send_logs (tenant_id, idempotency_key, correlation_id, status, error_code)
             VALUES ($1, $2, $2, 'unknown', 'refused_after_call'),
                    ($1, $3, $3, 'unknown', 'request_changed'),
                    ($1, $4, $4, 'failed', 'refused_after_call')
             RETURNING id, status, error_code`,
            [
              T,
              `wave3-${randomUUID()}`,
              `wave3-${randomUUID()}`,
              `wave3-${randomUUID()}`,
            ],
          )
        ).rows;

        const [refused, changed, failed] = sends.map((row) => row.id);

        const suppression =
          "SELECT public.record_mail_suppression_audit($1::uuid, $2::jsonb) AS r";

        expectRefused(await asService(suppression, [changed, "{}"]), "P0002");
        expectRefused(await asService(suppression, [failed, "{}"]), "P0002");

        const recorded = await asService(suppression, [
          refused,
          JSON.stringify({ reason: "do_not_contact" }),
        ]);

        expect(recorded.ok, recorded.message ?? "").toBe(true);
        expect(
          (
            await db.query(
              `SELECT tenant_id, user_id, action, resource_type, resource_id, details
                 FROM public.audit_logs WHERE id = $1`,
              [recorded.rows[0]?.r],
            )
          ).rows,
        ).toEqual([
          {
            tenant_id: T,
            user_id: null,
            action: "email_send_suppressed",
            resource_type: "email_send",
            resource_id: refused,
            details: { reason: "do_not_contact" },
          },
        ]);
      }));

    it("bounds the comment author and workflow summary readers to the caller's tenant", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 readers A");
        const B = await eveOrg(db, "Wave3 readers B");
        const staffA = await caller(db, A, "staff");
        const staffB = await caller(db, B, "staff");
        const donorA = await caller(db, A, "donor");

        const authors =
          "SELECT user_id FROM public.admin_comment_authors($1::uuid[])";

        expect(
          (await asCaller(db, staffA, authors, [[staffA.user, staffB.user]]))
            .rows,
        ).toEqual([{ user_id: staffA.user }]);
        expectRefused(
          await asCaller(db, staffA, authors, [
            Array.from({ length: 151 }, () => randomUUID()),
          ]),
          "22023",
        );
        expectRefused(
          await asCaller(db, donorA, authors, [[staffA.user]]),
          "42501",
        );

        await db.query(
          `INSERT INTO public.workflow_dispatch_requests
             (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
           VALUES ($1, 'giving', 'giving/test', 'fixture', 'a', $3),
                  ($2, 'giving', 'giving/test', 'fixture', 'b', $4)`,
          [A, B, `wave3-${randomUUID()}`, `wave3-${randomUUID()}`],
        );

        const summaries = await asCaller(
          db,
          staffA,
          "SELECT subject_id, state FROM public.admin_workflow_run_summaries()",
        );

        expect(summaries.rows).toEqual([
          { subject_id: "a", state: "dispatching" },
        ]);
        expectRefused(
          await asCaller(
            db,
            donorA,
            "SELECT * FROM public.admin_workflow_run_summaries()",
          ),
          "42501",
        );
      }));

    it("keeps pre-capture attachment retries unconfirmed even when the message now has attachments", () =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "Attachment history");
        const staff = await caller(db, tenant, "staff");
        const email = randomUUID();

        await db.query(
          `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, body_retrieval_status, support_message_id,
              attachment_retrieval_status, attachment_retrieval_attempts, attachment_count, attachments_retrieved_at)
           VALUES ($1, $2, $3, 'sender@example.test', 'available', 'routed', 'available', 2, 1, now())`,
          [email, tenant, randomUUID()],
        );
        await db.query(
          `INSERT INTO public.workflow_dispatch_requests
             (tenant_id, product_area, workflow_name, subject_type, subject_id, status,
              idempotency_key, context, created_at, dispatched_at)
           VALUES ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
                   $2, 'dispatched', 'inbound-email-row/' || $2, '{}', '2020-01-01', '2020-01-01'),
                  ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
                   $2, 'dispatched', 'inbound-email-retry/' || $2 || '/attachments/attempt-1',
                   '{"retryKind":"attachments"}', '2020-01-02', '2020-01-02')`,
          [tenant, email],
        );

        const history = async () => {
          const result = await asCaller(
            db,
            staff,
            "SELECT state, last_error_code FROM public.admin_workflow_run_summaries() ORDER BY created_at",
          );

          return result.rows;
        };

        const initial = { state: "completed", last_error_code: null };
        await expect(history()).resolves.toEqual([
          initial,
          {
            state: "processing",
            last_error_code: "attachment_retry_unconfirmed_available",
          },
        ]);
        await db.query(
          "UPDATE public.email_inbound_messages SET attachment_retrieval_status='none', attachment_count=0 WHERE id=$1",
          [email],
        );
        await expect(history()).resolves.toEqual([
          initial,
          {
            state: "processing",
            last_error_code: "attachment_retry_unconfirmed_none",
          },
        ]);
        await db.query(
          "UPDATE public.email_inbound_messages SET attachments_retrieved_at=null WHERE id=$1",
          [email],
        );
        await expect(history()).resolves.toEqual([
          initial,
          {
            state: "processing",
            last_error_code: "attachment_retry_unconfirmed",
          },
        ]);
        await db.query(
          "UPDATE public.workflow_dispatch_requests SET last_error_code='workflow_execution_failed' WHERE tenant_id=$1 AND subject_id=$2 AND context->>'retryKind'='attachments'",
          [tenant, email],
        );
        await expect(history()).resolves.toEqual([
          initial,
          { state: "processing", last_error_code: "workflow_execution_failed" },
        ]);
      }));

    it("shows attachment retry progress independently of the already routed inbound email", () =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "Attachment retry");
        const staff = await caller(db, tenant, "staff");
        const email = randomUUID();
        await db.query(
          `INSERT INTO public.email_inbound_messages
             (id, tenant_id, resend_email_id, from_email, body_retrieval_status,
              support_message_id, attachment_retrieval_status, attachment_retrieval_attempts)
           VALUES ($1, $2, $3, 'sender@example.test', 'available', 'routed', 'failed', 1)`,
          [email, tenant, randomUUID()],
        );

        const routed = await db.query(
          `INSERT INTO public.workflow_dispatch_requests
             (tenant_id, product_area, workflow_name, subject_type, subject_id, status, idempotency_key)
           VALUES ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
                   $2, 'dispatched', 'inbound-email-row/' || $2) RETURNING id`,
          [tenant, email],
        );

        const retry = async (rejected = false) => {
          const queued = await asCaller(
            db,
            staff,
            "SELECT public.support_request_inbound_retry($1, $2, 'attachments') AS result",
            [tenant, email],
          );

          expect(queued.ok, queued.message).toBe(true);

          const id = readText(
            readColumn(queued.rows[0], "result", "request", "id"),
          );

          const claim = readText(
            readColumn(queued.rows[0], "result", "claim_id"),
          );

          const released = await asCaller(
            db,
            staff,
            "SELECT public.support_finish_inbound_dispatch($1, $4, $2, $3, 'attachments', null, null) AS result",
            [tenant, claim, email, rejected ? id : null],
          );

          expect(released.rows).toMatchObject([
            { result: { claim_released: true } },
          ]);

          if (rejected) {
            return id;
          }

          const dispatched = await asService(
            "SELECT public.record_workflow_dispatch_outcome($1, true, ARRAY['accepted'], null, null, null)",
            [id],
          );

          expect(dispatched.ok, dispatched.message).toBe(true);

          return id;
        };

        const record = async (status: string, attempts: number) => {
          const recorded = await asService(
            "SELECT public.inbound_email_record_attachments($1, $2, $3, $4, 0, null)",
            [tenant, email, status, attempts],
          );

          expect(recorded.ok, recorded.message).toBe(true);
        };

        const summaries = async () => {
          const answer = await asCaller(
            db,
            staff,
            "SELECT dispatch_request_id, state FROM public.admin_workflow_run_summaries()",
          );

          return Object.fromEntries(
            answer.rows.map((row) => [
              readText(row.dispatch_request_id),
              row.state,
            ]),
          );
        };

        const initial = readRowId(routed.rows[0]);
        const first = await retry(true);
        await expect(summaries()).resolves.toEqual({
          [initial]: "completed",
          [first]: "retrying",
        });
        await expect(retry()).resolves.toBe(first);
        await expect(summaries()).resolves.toEqual({
          [initial]: "completed",
          [first]: "processing",
        });
        await record("failed", 2);
        await expect(summaries()).resolves.toEqual({
          [initial]: "completed",
          [first]: "failed",
        });
        const second = await retry();
        expect(second).not.toBe(first);
        await expect(summaries()).resolves.toEqual({
          [initial]: "completed",
          [first]: "failed",
          [second]: "processing",
        });
        await record("failed", 2);
        await expect(summaries()).resolves.toMatchObject({
          [second]: "processing",
        });
        await record("none", 3);
        await record("failed", 2);
        await expect(summaries()).resolves.toEqual({
          [initial]: "completed",
          [first]: "failed",
          [second]: "completed",
        });

        const other = await caller(
          db,
          await eveOrg(db, "Other inbound tenant"),
          "staff",
        );

        const elsewhere = await asCaller(
          db,
          other,
          "SELECT * FROM public.admin_workflow_run_summaries()",
        );

        expect(elsewhere.rows).toEqual([]);
        expectRefused(
          await asCaller(
            db,
            staff,
            "SELECT * FROM private.workflow_mail_outcomes",
          ),
          "42501",
        );
        expectRefused(
          await asService("SELECT * FROM private.workflow_mail_outcomes"),
          "42501",
        );

        await db.query(
          "DELETE FROM public.workflow_dispatch_requests WHERE tenant_id=$1 AND id=$2",
          [tenant, first],
        );

        const retained = await db.query(
          "SELECT dispatch_id FROM private.workflow_mail_outcomes WHERE tenant_id=$1",
          [tenant],
        );

        expect(retained.rows).toEqual([{ dispatch_id: second }]);
      }));

    it("W4 (review N5): the workflow summary reader gates on the admin.dashboard.access capability", () =>
      inTx(db, async () => {
        const body = await db.query(
          "SELECT prosrc FROM pg_catalog.pg_proc WHERE oid = 'public.admin_workflow_run_summaries()'::regprocedure",
        );

        const source = String(readOptionalColumn(body.rows[0], "prosrc"));
        expect(source).toContain(
          "authz.assignment_holds('admin.dashboard.access')",
        );
        expect(source).not.toContain("staff_read");

        const A = await eveOrg(db, "Wave3 summaries");
        const staff = await caller(db, A, "staff");
        const admin = await caller(db, A, "admin");
        const donor = await caller(db, A, "donor");
        await db.query(
          `INSERT INTO public.workflow_dispatch_requests
             (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
           VALUES ($1, 'giving', 'giving/test', 'fixture', 'w4', $2)`,
          [A, `wave3-${randomUUID()}`],
        );

        const summaries =
          "SELECT subject_id FROM public.admin_workflow_run_summaries()";

        for (const who of [staff, admin]) {
          expect((await asCaller(db, who, summaries)).rows).toEqual([
            { subject_id: "w4" },
          ]);
        }

        expectRefused(await asCaller(db, donor, summaries), "42501");
      }));

    it("shows a run's dispatch state until it is dispatched, then the state of the organization's own record", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 run states A");
        const B = await eveOrg(db, "Wave3 run states B");
        const staff = await caller(db, A, "staff");

        const run = async (
          status: string,
          subjectType: string,
          subjectId: string = randomUUID(),
        ) => {
          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
             VALUES ($1, 'giving', 'giving/test', $2, $3, $4, $5)`,
            [A, subjectType, subjectId, `wave3-${randomUUID()}`, status],
          );

          return subjectId;
        };

        const saga = async (tenant: string, status: string) => {
          const id = randomUUID();
          await db.query(
            `INSERT INTO public.donation_saga_outbox
               (id, tenant_id, donation_id, donor_id, amount, idempotency_key, status, kind)
             VALUES ($1, $2, $3, $4, 100, $5, $6, 'legacy_saga')`,
            [id, tenant, randomUUID(), randomUUID(), `wave3-${id}`, status],
          );

          return id;
        };

        const stripeEvent = async (status: string) => {
          const id = randomUUID();
          await db.query(
            `INSERT INTO public.stripe_raw_events
               (id, tenant_id, stripe_event_id, event_type, payload_sha256, processing_status)
             VALUES ($1, $2, $3, 'fixture', 'fixture', $4)`,
            [id, A, `evt_${id}`, status],
          );

          return id;
        };

        const email = async (bodyStatus: string, messageId: string | null) => {
          const id = randomUUID();
          await db.query(
            `INSERT INTO public.email_inbound_messages
               (id, tenant_id, resend_email_id, event_type, from_email, payload, body_retrieval_status, support_message_id)
             VALUES ($1, $2, $3, 'email.received', 'giver@example.test', '{}'::jsonb, $4, $5)`,
            [id, A, `re_${id}`, bodyStatus, messageId],
          );

          return id;
        };

        await db.query("SET LOCAL session_replication_role = replica");

        const held = await email("available", null);
        const released = await email("available", null);
        const delivered = await email("available", "message-1");
        await db.query(
          `INSERT INTO public.support_inbound_routing_reviews
             (tenant_id, inbound_email_id, status, reason, candidate_inbox_ids)
           VALUES ($1, $2, 'pending', 'no_route', '{}'),
                  ($1, $3, 'resolved', 'no_route', '{}'),
                  ($1, $4, 'pending', 'no_route', '{}')`,
          [A, held, released, delivered],
        );

        const outbox = "donation_saga_outbox";
        const raw = "stripe_raw_event";
        const inbound = "email_inbound_message";
        const finished = await saga(A, "completed");

        const expected = [
          [await run("pending", outbox, finished), "dispatching"],
          [await run("failed", "fixture"), "retrying"],
          [await run("dead_letter", "fixture"), "dead_letter"],
          [await run("dispatched", "fixture"), "processing"],
          [
            await run("dispatched", outbox, await saga(A, "completed")),
            "completed",
          ],
          [
            await run("dispatched", outbox, await saga(A, "failed")),
            "retrying",
          ],
          [
            await run("dispatched", outbox, await saga(A, "dead_letter")),
            "dead_letter",
          ],
          [
            await run("dispatched", outbox, await saga(A, "pending")),
            "processing",
          ],
          [
            await run("dispatched", outbox, await saga(B, "completed")),
            "processing",
          ],
          [
            await run("dispatched", raw, await stripeEvent("processed")),
            "completed",
          ],
          [
            await run("dispatched", raw, await stripeEvent("ignored")),
            "completed",
          ],
          [
            await run("dispatched", raw, await stripeEvent("failed")),
            "retrying",
          ],
          [
            await run("dispatched", raw, await stripeEvent("dead_letter")),
            "dead_letter",
          ],
          [
            await run("dispatched", raw, await stripeEvent("received")),
            "processing",
          ],
          [await run("dispatched", inbound, delivered), "completed"],
          [await run("dispatched", inbound, held), "action_required"],
          [await run("dispatched", inbound, released), "processing"],
          [
            await run("dispatched", inbound, await email("failed", null)),
            "failed",
          ],
        ];

        await db.query("SET LOCAL session_replication_role = origin");

        const summaries = await asCaller(
          db,
          staff,
          "SELECT subject_id, state FROM public.admin_workflow_run_summaries()",
        );

        expect(summaries.ok, summaries.message ?? "").toBe(true);
        expect(
          new Map(
            summaries.rows.map((row) => [
              readText(readColumn(row, "subject_id")),
              readText(readColumn(row, "state")),
            ]),
          ),
        ).toEqual(new Map(expected.map(([id, state]) => [id, state])));
      }));

    it("never takes a run's state from another organization's saga, Stripe event, inbound email or routing review, even when the request or the review names it", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 run states A");
        const B = await eveOrg(db, "Wave3 run states B");
        const staffA = await caller(db, A, "staff");

        const inserted = async (sql: string, params: unknown[]) =>
          readRowId((await db.query(sql, params)).rows[0]);

        const inboundEmail = (tenant: string, bodyStatus: string) =>
          inserted(
            `INSERT INTO public.email_inbound_messages
               (tenant_id, resend_email_id, from_email, body_retrieval_status)
             VALUES ($1, gen_random_uuid()::text, 'sender@example.test', $2)
             RETURNING id`,
            [tenant, bodyStatus],
          );

        const finishedRuns = async (tenant: string) => {
          await db.query("SET LOCAL session_replication_role = replica");

          const saga = await inserted(
            `INSERT INTO public.donation_saga_outbox
               (tenant_id, donation_id, donor_id, amount, idempotency_key, status, kind)
             VALUES ($1, gen_random_uuid(), gen_random_uuid(), 1050, gen_random_uuid()::text, 'dead_letter', 'legacy_saga')
             RETURNING id`,
            [tenant],
          );

          const stripe = await inserted(
            `INSERT INTO public.stripe_raw_events
               (tenant_id, stripe_event_id, event_type, payload_sha256, processing_status)
             VALUES ($1, gen_random_uuid()::text, 'charge.succeeded', repeat('a', 64), 'processed')
             RETURNING id`,
            [tenant],
          );

          await db.query("SET LOCAL session_replication_role = origin");

          return {
            saga,
            stripe,
            inbound: await inboundEmail(tenant, "failed"),
          };
        };

        const own = await finishedRuns(A);
        const other = await finishedRuns(B);
        const heldByA = await inboundEmail(A, "available");
        const heldByB = await inboundEmail(A, "available");

        await db.query("SET LOCAL session_replication_role = replica");

        await db.query(
          `INSERT INTO public.support_inbound_routing_reviews
             (tenant_id, inbound_email_id, reason)
           VALUES ($1, $3, 'no_route'), ($2, $4, 'no_route')`,
          [A, B, heldByA, heldByB],
        );

        await db.query("SET LOCAL session_replication_role = origin");

        const runs = [
          ["A's saga", "donation_saga_outbox", own.saga],
          ["B's saga", "donation_saga_outbox", other.saga],
          ["A's Stripe event", "stripe_raw_event", own.stripe],
          ["B's Stripe event", "stripe_raw_event", other.stripe],
          ["A's inbound email", "email_inbound_message", own.inbound],
          ["B's inbound email", "email_inbound_message", other.inbound],
          ["A's email held by A's review", "email_inbound_message", heldByA],
          ["A's email held by B's review", "email_inbound_message", heldByB],
        ] as const;

        for (const [, subjectType, subjectId] of runs) {
          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
             VALUES ($1, 'operations', 'operations/test', $2, $3, $3, 'dispatched')`,
            [A, subjectType, subjectId],
          );
        }

        const summaries = await asCaller(
          db,
          staffA,
          "SELECT subject_id, state FROM public.admin_workflow_run_summaries()",
        );

        const states = new Map(
          summaries.rows.map((row) => [row.subject_id, row.state]),
        );

        expect(
          Object.fromEntries(runs.map(([run, , id]) => [run, states.get(id)])),
          summaries.message,
        ).toEqual({
          "A's saga": "dead_letter",
          "B's saga": "processing",
          "A's Stripe event": "completed",
          "B's Stripe event": "processing",
          "A's inbound email": "failed",
          "B's inbound email": "processing",
          "A's email held by A's review": "action_required",
          "A's email held by B's review": "processing",
        });
      }));

    it("W3 (review N3): the comment author reader strips custody media paths from avatars, as the route does", () =>
      inTx(db, async () => {
        const A = await eveOrg(db, "Wave3 avatars");
        const reader = await caller(db, A, "staff");
        const media = randomUUID();

        const avatars = [
          `/api/media/${media}`,
          `/admin/api/media/${media}?variant=w320`,
          `/missionary/api/media/${media.toUpperCase()}?variant=`,
          `/ADMIN/API/MEDIA/${media}?VARIANT=W1600`,
          `/api/media/${media}?variant=w2000`,
          `/donor/api/media/${media}`,
          "https://cdn.example.test/avatar.png",
        ];

        const authors = [];

        for (const avatar of avatars) {
          const who = await caller(db, A, "staff");
          await db.query(
            "UPDATE public.profiles SET avatar_url = $2 WHERE user_id = $1",
            [who.user, avatar],
          );
          authors.push({ user: who.user, avatar });
        }

        const answer = await asCaller(
          db,
          reader,
          "SELECT user_id, avatar_url FROM public.admin_comment_authors($1::uuid[])",
          [authors.map((a) => a.user)],
        );

        expect(answer.ok, answer.message ?? "").toBe(true);

        const byUser = new Map(
          answer.rows.map((row) => [row.user_id, row.avatar_url]),
        );

        for (const { user, avatar } of authors) {
          expect(byUser.get(user), avatar).toBe(
            custodyImagePath(avatar) ? null : avatar,
          );
        }

        expect(
          avatars.filter((avatar) => custodyImagePath(avatar)),
        ).toHaveLength(4);
      }));

    it("keeps the dispatch insert allowlist restrictive and admits the inbound retry and resume shapes (L2)", async () => {
      const policy = await db.query<{
        permissive: string;
        cmd: string;
        roles: string[];
        with_check: string | null;
      }>(
        `SELECT permissive, cmd, roles::text[] AS roles, with_check
           FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'workflow_dispatch_requests'
            AND policyname = 'tenant_guard_dispatch_insert_allowlist'`,
      );

      expect(policy.rows).toHaveLength(1);

      const row = readRequiredRow(policy.rows[0]);

      expect([row.permissive, row.cmd, row.roles]).toEqual([
        "RESTRICTIVE",
        "INSERT",
        ["tenant_guard"],
      ]);
      expect(row.with_check).toContain("membership/invitation.requested");
      expect(row.with_check).toContain("inbound-email-retry/");
      expect(row.with_check).toContain("inbound-email-route-resume/");
      expect(
        (
          await db.query(
            `SELECT 1 FROM pg_policies
              WHERE tablename = 'workflow_dispatch_requests'
                AND policyname = 'member_invitation_dispatch_insert'`,
          )
        ).rowCount,
      ).toBe(0);
    });

    it("refuses a role change that omits or nulls the expected version token (L4)", () =>
      inTx(db, async () => {
        const T = await eveOrg(db, "Wave3 role token");
        const admin = await caller(db, T, "admin");
        const target = await caller(db, T, "staff");
        expectRefused(
          await asCaller(
            db,
            admin,
            "SELECT public.change_membership_role($1::uuid, $2::uuid, 'staff', 'hr', false, 'Omitted token')",
            [T, target.assignment],
          ),
          "22004",
        );
        expectRefused(
          await asCaller(
            db,
            admin,
            "SELECT public.change_membership_role($1::uuid, $2::uuid, 'staff', 'hr', false, 'Null token', NULL)",
            [T, target.assignment],
          ),
          "22004",
        );

        const token = readText(
          readColumn(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM authz.memberships WHERE id = $1",
                [target.assignment],
              )
            ).rows[0],
            "updated_at",
          ),
        );

        const changed = await asCaller(
          db,
          admin,
          "SELECT public.change_membership_role($1::uuid, $2::uuid, 'staff', 'hr', false, 'With token', $3::timestamptz)",
          [T, target.assignment, token],
        );

        expect(changed.ok, changed.message ?? "").toBe(true);
      }));

    describe("plan :970, AL-2677 WP4b PR 9: with the tenant suspended, the reads each moved handler makes return nothing and its commands write nothing, run as the caller on the database (D-18: these cases run the handlers' SQL, not the handlers; wp4b-wave3-suspended-handlers.postgrest runs each handler on a real stack)", () => {
      const ASSIGNMENTS =
        "SELECT tenant_id FROM public.current_user_assignments()";

      async function rowsOf(sql: string, params: unknown[]) {
        return readRows((await db.query(sql, params)).rows);
      }

      it("admin/comments/comment.ts: the comment edit and thread delete refuse, and the comment and its audit trail stay as they were", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended comment");
          const staff = await caller(db, T, "staff");
          const post = randomUUID();
          await db.query(
            `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
             VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
            [post, T],
          );

          const comment = readRowId(
            (
              await db.query(
                `INSERT INTO public.post_comments (post_id, user_id, content)
               VALUES ($1, $2, 'before') RETURNING id`,
                [post, staff.user],
              )
            ).rows[0],
          );

          const edit =
            "SELECT public.update_admin_post_comment($1::uuid, $2::uuid, $3) AS r";

          const edited = await asCaller(db, staff, edit, [
            T,
            comment,
            "edited",
          ]);

          expect(edited.ok, edited.message ?? "").toBe(true);

          const state = () =>
            rowsOf(
              `SELECT c.content,
                      (SELECT count(*)::int FROM public.audit_logs a WHERE a.tenant_id = $2 AND a.resource_id = c.id::text) AS audits
                 FROM public.post_comments c WHERE c.post_id = $1`,
              [post, T],
            );

          const before = await state();
          const audits: unknown = expect.any(Number);

          expect(before).toEqual([{ content: "edited", audits }]);

          await suspend(db, T);
          expectRefused(
            await asCaller(db, staff, edit, [T, comment, "after"]),
            "42501",
          );
          expectRefused(
            await asCaller(
              db,
              staff,
              "SELECT public.delete_admin_post_comment_thread($1::uuid, $2::uuid, NULL, NULL) AS r",
              [T, comment],
            ),
            "42501",
          );
          await expect(state()).resolves.toEqual(before);
        }));

      it("admin/comments/index.ts: the comment list returns nothing, and its author reader refuses with 42501", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended comment list");
          const staff = await caller(db, T, "staff");
          const post = randomUUID();
          await db.query(
            `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
             VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
            [post, T],
          );

          const comment = readRowId(
            (
              await db.query(
                `INSERT INTO public.post_comments (post_id, user_id, content)
               VALUES ($1, $2, 'listed') RETURNING id`,
                [post, staff.user],
              )
            ).rows[0],
          );

          const list = "SELECT id FROM public.post_comments WHERE post_id = $1";

          const authors =
            "SELECT user_id FROM public.admin_comment_authors($1::uuid[])";

          expect((await asCaller(db, staff, list, [post])).rows).toEqual([
            { id: comment },
          ]);
          expect(
            (await asCaller(db, staff, authors, [[staff.user]])).rows,
          ).toEqual([{ user_id: staff.user }]);

          await suspend(db, T);
          await readsNothing(asCaller(db, staff, list, [post]));
          expectRefused(
            await asCaller(db, staff, authors, [[staff.user]]),
            "42501",
          );
        }));

      it("admin/locations/index.ts: the location list and worker picker return nothing, and the upsert and delete leave the location as it was", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended locations");
          const staff = await caller(db, T, "staff");
          await db.query(
            "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Wave3 LE', 'US', 'usd', 'Wave3 LE')",
            [T],
          );

          const party = readRowId(
            (
              await db.query(
                "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Party Suspended Wave3') RETURNING id",
                [T],
              )
            ).rows[0],
          );

          const worker = readRowId(
            (
              await db.query(
                "INSERT INTO public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) VALUES ($1, $2, NULL, $1) RETURNING id",
                [T, party],
              )
            ).rows[0],
          );

          const upsert =
            "SELECT public.upsert_admin_location($1::uuid, $2::uuid, $3, 1, 2, 'custom', NULL, NULL, 'draft') AS r";

          const created = await asCaller(db, staff, upsert, [T, null, "Base"]);
          expect(created.ok, created.message ?? "").toBe(true);
          const id = readRowId(created.rows[0]?.r);
          const list = "SELECT id FROM public.locations";

          const picker =
            "SELECT id FROM public.admin_missionary_directory_rows(200, 0)";

          expect((await asCaller(db, staff, list)).rows).toEqual([{ id }]);
          expect((await asCaller(db, staff, picker)).rows).toEqual([
            { id: worker },
          ]);

          const state = () =>
            rowsOf(
              "SELECT id, title, status, updated_at::text AS updated_at FROM public.locations WHERE tenant_id = $1",
              [T],
            );

          const before = await state();

          await suspend(db, T);
          await readsNothing(asCaller(db, staff, list));
          await readsNothing(asCaller(db, staff, picker));
          expectRefused(
            await asCaller(db, staff, upsert, [T, null, "New"]),
            "42501",
          );
          expectRefused(
            await asCaller(db, staff, upsert, [T, id, "Renamed"]),
            "42501",
          );
          expectRefused(
            await asCaller(
              db,
              staff,
              "SELECT public.delete_admin_location($1::uuid, $2::uuid)",
              [T, id],
            ),
            "42501",
          );
          await expect(state()).resolves.toEqual(before);
        }));

      it("admin/mission-control-automations/route.ts: the rule and activity reads return nothing, and the rule save leaves the rules as they were", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended automations");
          const admin = await caller(db, T, "admin");

          const save =
            "SELECT public.save_mission_control_automation_rule($1::uuid, NULL, $2, 'simple', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, 'review_first', false, 'draft') AS r";

          const saved = await asCaller(db, admin, save, [T, "Rule"]);
          expect(saved.ok, saved.message ?? "").toBe(true);

          const rule = readRowId(
            (
              await db.query(
                "SELECT id FROM public.mission_control_automation_rules WHERE tenant_id = $1",
                [T],
              )
            ).rows[0],
          );

          const log = readRowId(
            (
              await db.query(
                "INSERT INTO public.mission_control_automation_activity_logs (tenant_id, rule_id) VALUES ($1, $2) RETURNING id",
                [T, rule],
              )
            ).rows[0],
          );

          const rules =
            "SELECT id FROM public.mission_control_automation_rules";

          const logs =
            "SELECT id FROM public.mission_control_automation_activity_logs";

          expect((await asCaller(db, admin, rules)).rows).toEqual([
            { id: rule },
          ]);
          expect((await asCaller(db, admin, logs)).rows).toEqual([{ id: log }]);

          const state = () =>
            rowsOf(
              "SELECT id, name, version FROM public.mission_control_automation_rules WHERE tenant_id = $1",
              [T],
            );

          const before = await state();

          await suspend(db, T);
          await readsNothing(asCaller(db, admin, rules));
          await readsNothing(asCaller(db, admin, logs));
          expectRefused(
            await asCaller(db, admin, save, [T, "Second"]),
            "42501",
          );
          await expect(state()).resolves.toEqual(before);
        }));

      it("admin/workflows/notification-policy.ts: the policy read returns nothing, and the policy upsert leaves the policy as it was", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended policy");
          const admin = await caller(db, T, "admin");
          const staff = await caller(db, T, "staff");

          const upsert =
            "SELECT public.upsert_workflow_notification_policy($1::uuid, $2::jsonb) AS r";

          const saved = await asCaller(db, admin, upsert, [
            T,
            JSON.stringify({ urgentOnRetry: ["giving"] }),
          ]);

          expect(saved.ok, saved.message ?? "").toBe(true);

          const read =
            "SELECT overrides FROM public.workflow_notification_policies";

          expect((await asCaller(db, staff, read)).rows).toEqual([
            { overrides: { urgentOnRetry: ["giving"] } },
          ]);

          const state = () =>
            rowsOf(
              "SELECT overrides, updated_at::text AS updated_at FROM public.workflow_notification_policies WHERE tenant_id = $1",
              [T],
            );

          const before = await state();

          await suspend(db, T);

          for (const who of [staff, admin]) {
            await readsNothing(asCaller(db, who, read));
          }

          expectRefused(
            await asCaller(db, admin, upsert, [
              T,
              JSON.stringify({ urgentOnRetry: [] }),
            ]),
            "42501",
          );
          await expect(state()).resolves.toEqual(before);
        }));

      it("admin/workflows/summaries.ts: the run summaries refuse with 42501, and the policy they read returns nothing", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended summaries");
          const admin = await caller(db, T, "admin");
          const staff = await caller(db, T, "staff");
          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
             VALUES ($1, 'giving', 'giving/test', 'fixture', 'suspended', $2)`,
            [T, `wave3-${randomUUID()}`],
          );

          const saved = await asCaller(
            db,
            admin,
            "SELECT public.upsert_workflow_notification_policy($1::uuid, '{}'::jsonb) AS r",
            [T],
          );

          expect(saved.ok, saved.message ?? "").toBe(true);

          const summaries =
            "SELECT subject_id FROM public.admin_workflow_run_summaries()";

          const policy =
            "SELECT tenant_id FROM public.workflow_notification_policies";

          expect((await asCaller(db, staff, summaries)).rows).toEqual([
            { subject_id: "suspended" },
          ]);
          expect((await asCaller(db, staff, policy)).rows).toEqual([
            { tenant_id: T },
          ]);

          await suspend(db, T);

          for (const who of [staff, admin]) {
            expectRefused(await asCaller(db, who, summaries), "42501");
            await readsNothing(asCaller(db, who, policy));
          }
        }));

      it("email/assets.ts: the upload's caller holds no assignment, so the operation that gates the media store admits nobody", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended assets");
          const admin = await caller(db, T, "admin");
          expect((await asCaller(db, admin, ASSIGNMENTS)).rows).toEqual([
            { tenant_id: T },
          ]);

          await suspend(db, T);
          await readsNothing(asCaller(db, admin, ASSIGNMENTS));
        }));

      it("email/settings-store.ts: the settings read returns nothing, and the upsert and disconnect leave the settings as they were", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended settings");
          const admin = await caller(db, T, "admin");

          const upsert =
            "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r";

          const saved = await asCaller(db, admin, upsert, [
            T,
            JSON.stringify(SESSION_SETTINGS),
          ]);

          expect(saved.ok, saved.message ?? "").toBe(true);

          const read =
            "SELECT default_from_email FROM public.tenant_email_settings";

          expect((await asCaller(db, admin, read)).rows).toEqual([
            { default_from_email: "team@example.test" },
          ]);
          const before = await rowsOf(SETTINGS_ROW, [T]);

          await suspend(db, T);
          await readsNothing(asCaller(db, admin, read));
          expectRefused(
            await asCaller(db, admin, upsert, [
              T,
              JSON.stringify({
                ...SESSION_SETTINGS,
                default_from_email: "late@example.test",
              }),
            ]),
            "42501",
          );
          expectRefused(
            await asCaller(
              db,
              admin,
              "SELECT public.disconnect_tenant_email_settings($1::uuid)",
              [T],
            ),
            "42501",
          );
          await expect(rowsOf(SETTINGS_ROW, [T])).resolves.toEqual(before);
        }));

      it("email/template-store.ts: the template and version reads return nothing, and create, update, delete, duplicate and restore leave the templates as they were", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended templates");
          const admin = await caller(db, T, "admin");

          const create =
            "SELECT public.create_email_template($1::uuid, $2::jsonb, NULL) AS r";

          const payload = JSON.stringify({
            name: "Welcome",
            builder: "react_email",
            design_json: {},
          });

          const created = await asCaller(db, admin, create, [T, payload]);
          expect(created.ok, created.message ?? "").toBe(true);

          const template = readRow(
            readColumn(created.rows[0], "r", "template"),
          );

          const templates = "SELECT id FROM public.email_templates";

          const versions =
            "SELECT template_id FROM public.email_template_versions";

          expect((await asCaller(db, admin, templates)).rows).toEqual([
            { id: template.id },
          ]);
          expect(
            (await asCaller(db, admin, versions)).rows.length,
          ).toBeGreaterThan(0);

          const state = () =>
            rowsOf(
              `SELECT t.id, t.name, t.version,
                      (SELECT count(*)::int FROM public.email_template_versions v WHERE v.template_id = t.id) AS versions
                 FROM public.email_templates t WHERE t.tenant_id = $1`,
              [T],
            );

          const before = await state();

          await suspend(db, T);
          await readsNothing(asCaller(db, admin, templates));
          await readsNothing(asCaller(db, admin, versions));

          for (const [sql, params] of [
            [create, [T, payload]],
            [
              `SELECT public.update_email_template($1::uuid, $2::uuid, $3, '{"name":"Late"}'::jsonb, NULL, false)`,
              [T, template.id, template.version],
            ],
            [
              "SELECT public.delete_email_template($1::uuid, $2::uuid)",
              [T, template.id],
            ],
            [
              "SELECT public.duplicate_email_template($1::uuid, $2::uuid, $3, NULL)",
              [T, template.id, template.version],
            ],
            [
              "SELECT public.restore_email_template_version($1::uuid, $2::uuid, 1, $3, NULL, false)",
              [T, template.id, template.version],
            ],
          ] satisfies [string, unknown[]][]) {
            expectRefused(await asCaller(db, admin, sql, params), "42501");
          }

          await expect(state()).resolves.toEqual(before);
        }));

      it.each(["email/test-send.ts", "email/template-test-send.ts"])(
        "%s: the caller holds no assignment, and the mail hub refuses to read the test sender for the suspended tenant's membership",
        (handler) =>
          inTx(db, async () => {
            const T = await eveOrg(db, `Wave3 suspended ${handler}`);
            const admin = await caller(db, T, "admin");

            const saved = await asCaller(
              db,
              admin,
              "SELECT public.upsert_tenant_email_settings($1::uuid, $2::jsonb) AS r",
              [T, JSON.stringify(SESSION_SETTINGS)],
            );

            expect(saved.ok, saved.message ?? "").toBe(true);

            const sender =
              "SELECT public.mail_read_test_sender($1::uuid, $2::uuid) AS r";

            const read = await asService(sender, [
              admin.assignment,
              admin.user,
            ]);

            expect(read.ok, read.message ?? "").toBe(true);
            expect((await asCaller(db, admin, ASSIGNMENTS)).rows).toEqual([
              { tenant_id: T },
            ]);

            await suspend(db, T);
            await readsNothing(asCaller(db, admin, ASSIGNMENTS));
            expectRefused(
              await asService(sender, [admin.assignment, admin.user]),
              "42501",
            );
          }),
      );

      it("pdf-templates/store.ts: the template read returns nothing, and create, update and archive leave the templates as they were", () =>
        inTx(db, async () => {
          const T = await eveOrg(db, "Wave3 suspended pdf");
          const admin = await caller(db, T, "admin");

          const create =
            "SELECT public.create_pdf_template($1::uuid, $2::jsonb) AS r";

          const payload = JSON.stringify({ name: "Receipt", design: {} });
          const created = await asCaller(db, admin, create, [T, payload]);
          expect(created.ok, created.message ?? "").toBe(true);

          const template = readRowId(
            (
              await db.query(
                "SELECT id FROM public.pdf_templates WHERE tenant_id = $1",
                [T],
              )
            ).rows[0],
          );

          const read = "SELECT id FROM public.pdf_templates";
          expect((await asCaller(db, admin, read)).rows).toEqual([
            { id: template },
          ]);

          const state = () =>
            rowsOf(
              "SELECT id, name, status, updated_at::text AS updated_at FROM public.pdf_templates WHERE tenant_id = $1",
              [T],
            );

          const before = await state();

          await suspend(db, T);
          await readsNothing(asCaller(db, admin, read));

          for (const [sql, params] of [
            [create, [T, payload]],
            [
              `SELECT public.update_pdf_template($1::uuid, $2::uuid, '{"name":"Late"}'::jsonb)`,
              [T, template],
            ],
            [
              "SELECT public.archive_pdf_template($1::uuid, $2::uuid)",
              [T, template],
            ],
          ] satisfies [string, unknown[]][]) {
            expectRefused(await asCaller(db, admin, sql, params), "42501");
          }

          await expect(state()).resolves.toEqual(before);
        }));
    });
  },
);
