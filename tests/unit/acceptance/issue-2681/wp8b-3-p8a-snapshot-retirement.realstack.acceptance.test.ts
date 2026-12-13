import "next/dist/server/node-environment-baseline";

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  getRedirectUrl,
  getRewrittenUrl,
  unstable_doesMiddlewareMatch,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  SENDER,
  holdMailPart,
  mailDeps,
  mailSide,
  provider,
  recordsOf,
  releaseMailPart,
  removeMailSides,
  serviceClient,
  setReceipt,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../packages/api/src/admin/contribution-operations/catalog";
import { decideContributionCorrectionRequest } from "../../../../packages/api/src/admin/contribution-operations/correction-requests";
import { createContributionActionDependencies } from "../../../../packages/api/src/admin/contribution-operations/dependencies";
import * as contributionOperationsIndex from "../../../../packages/api/src/admin/contribution-operations/index";
import { applyContributionCorrection } from "../../../../packages/api/src/admin/contribution-operations/operations";
import * as receiptDeliveryModule from "../../../../packages/api/src/admin/contribution-operations/receipt-delivery";
import * as contributionOperationsRoute from "../../../../packages/api/src/admin/contribution-operations/route";
import * as viewerProjectionModule from "../../../../packages/api/src/admin/contribution-operations/viewer-projection";
import {
  deliverMail,
  mailClient,
  requestDigest,
} from "../../../../packages/api/src/email/gateway";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import * as givingReceipts from "../../../../packages/api/src/giving/receipts";
import { sessionCookiePolicy } from "../../../../packages/database/session-cookie";

import type { PlatformOperationContext } from "../../../../packages/api/src/shared/with-operation";
import type { NextConfig } from "next";

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: (handler: unknown) => handler,
}));

const signIn = vi.hoisted(() => ({
  as: null as null | { userId: string; sessionId: string },
  calls: [] as string[],
}));

vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<{
    createServerClient: (...args: unknown[]) => unknown;
  }>();

  const createServerClient = (...args: unknown[]) => {
    const who = signIn.as;

    if (!who) {
      return actual.createServerClient(...args);
    }

    return {
      auth: {
        getUser: async () => {
          signIn.calls.push("getUser");

          return { data: { user: { id: who.userId } }, error: null };
        },
        signOut: async () => ({ error: null }),
      },
      rpc: async (name: string) => {
        signIn.calls.push(name);

        return name === "check_staff_session"
          ? {
              data: {
                state: "active",
                user_id: who.userId,
                session_id: who.sessionId,
              },
              error: null,
            }
          : { data: null, error: { message: `unexpected ${name}` } };
      },
    };
  };

  return { ...actual, createServerClient };
});

vi.mock("../../../../scripts/load-workspace-env.mjs", () => ({
  loadWorkspaceEnvironment: () => ({}),
}));

const ROOT = path.resolve(__dirname, "../../../..");

const BOUNDARY_MESSAGE =
  "No corrected receipt is issued for legacy corrections; corrected receipts are issued only with posted corrections";

function adminRequestResolver() {
  const require = createRequire(path.join(ROOT, "apps/admin/package.json"));

  const util = (name: string) =>
    require(`next/dist/shared/lib/router/utils/${name}.js`) as Record<
      string,
      unknown
    >;

  const { normalizeAppPath } = util("app-paths") as {
    normalizeAppPath: (route: string) => string;
  };

  const { getSortedRoutes } = util("sorted-routes") as {
    getSortedRoutes: (routes: readonly string[]) => string[];
  };

  const { getRouteRegex } = util("route-regex") as {
    getRouteRegex: (route: string) => {
      re: RegExp;
      groups: Record<string, unknown>;
    };
  };

  const { getRouteMatcher } = util("route-matcher") as {
    getRouteMatcher: (regex: {
      re: RegExp;
      groups: Record<string, unknown>;
    }) => (pathname: string) => false | Record<string, unknown>;
  };

  const entries: string[] = [];

  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!entry.name.startsWith("_")) {
          walk(path.join(dir, entry.name), `${rel}/${entry.name}`);
        }
      } else if (/^(page|route)\.(tsx?|jsx?|mdx)$/.test(entry.name)) {
        entries.push(`${rel}/${entry.name.replace(/\.[^.]+$/, "")}`);
      }
    }
  };

  walk(path.join(ROOT, "apps/admin/app"), "");
  const routes = getSortedRoutes([...new Set(entries.map(normalizeAppPath))]);

  const matchers = routes.map((route) => ({
    route,
    match: getRouteMatcher(getRouteRegex(route)),
  }));

  return (pathname: string) =>
    matchers.find(({ match }) => match(pathname) !== false)?.route ?? null;
}

type AdminAnswer =
  | { status: number; location?: string | null }
  | { handler: string };

async function adminRouter() {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");

  const exported: unknown = (await import("../../../../apps/admin/next.config"))
    .default;

  const nextConfig = (
    typeof exported === "function"
      ? await exported("phase-production-build", { defaultConfig: {} })
      : exported
  ) as NextConfig;

  const afterProxy: NextConfig = { ...nextConfig, redirects: async () => [] };
  const { config, proxy } = await import("../../../../apps/admin/proxy");
  const resolve = adminRequestResolver();

  return async (url: string, cookie: string): Promise<AdminAnswer> => {
    const headers = { host: new URL(url).host, cookie };

    const configured = await unstable_getResponseFromNextConfig({
      url,
      nextConfig,
      headers,
    });

    const redirect = getRedirectUrl(configured);

    if (redirect) {
      return { status: configured.status, location: redirect };
    }

    let target = new URL(url);

    if (unstable_doesMiddlewareMatch({ config, url, headers, nextConfig })) {
      const answer = await proxy(new NextRequest(url, { headers }));
      const rewritten = answer.headers.get("x-middleware-rewrite");

      if (rewritten) {
        target = new URL(rewritten, url);
      } else if (answer.headers.get("x-middleware-next") !== "1") {
        return {
          status: answer.status,
          location: answer.headers.get("location"),
        };
      }
    }

    const rewrite = getRewrittenUrl(
      await unstable_getResponseFromNextConfig({
        url: target.href,
        nextConfig: afterProxy,
        headers,
      }),
    );

    const handler = resolve(
      rewrite ? new URL(rewrite, target).pathname : target.pathname,
    );

    return handler ? { handler } : { status: 404 };
  };
}

describe("AL-2681 WP8b-3 P8a: retired snapshot route and live TS surface", () => {
  it("removes the retired receipt-snapshots PDF route file and handler export: a signed-in staff request for the retired URL, sent through the admin proxy, the admin next.config's redirects and rewrites, and Next's own route matching over the whole admin tree, is answered 404, while the live receipt handlers beside it are reached (D-18, AL-2681 lane T-B1/T-B2 fix round: the route file's absence stays pinned and the HTTP answer is shown beside it; tests/docs/adr/0010)", async () => {
    expect(CORRECTED_RECEIPT_BOUNDARY_MESSAGE).toBe(BOUNDARY_MESSAGE);
    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/api/admin/contribution-operations/receipt-snapshots/[snapshotId]/pdf/route.ts",
        ),
      ),
    ).toBe(false);
    const origin = "https://admin.asymmetric.al";
    const supabaseUrl = "https://example.supabase.co";
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseUrl);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");

    const policy = sessionCookiePolicy(
      { protocol: "https:", host: new URL(origin).host },
      { url: supabaseUrl, env: {} },
    );

    const cookie = `${policy!.name}=signed-in`;
    signIn.as = { userId: randomUUID(), sessionId: randomUUID() };
    signIn.calls.length = 0;

    try {
      const send = await adminRouter();
      await expect(
        send(
          `${origin}/api/admin/contribution-operations/receipt-snapshots/${randomUUID()}/pdf`,
          cookie,
        ),
      ).resolves.toEqual({ status: 404 });
      expect(signIn.calls).toEqual(["getUser", "check_staff_session"]);
      await expect(
        send(
          `${origin}/api/admin/contributions/${randomUUID()}/receipt-file/pdf`,
          cookie,
        ),
      ).resolves.toEqual({
        handler: "/api/admin/contributions/[contributionId]/receipt-file/pdf",
      });
      await expect(
        send(
          `${origin}/api/admin/contribution-operations/${randomUUID()}`,
          cookie,
        ),
      ).resolves.toEqual({
        handler: "/api/admin/contribution-operations/[contributionId]",
      });
    } finally {
      signIn.as = null;
      vi.unstubAllEnvs();
    }

    expect(adminRequestResolver()("/web-studio/api/globals/site")).toBe(
      "/web-studio/api/[...slug]",
    );
    expect("GET_RECEIPT_SNAPSHOT_PDF" in contributionOperationsRoute).toBe(
      false,
    );
    expect(
      existsSync(
        path.join(
          ROOT,
          "packages/api/src/admin/contribution-operations/receipt-pdf.ts",
        ),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(ROOT, "packages/api/src/receipt-files/legacy-mail.ts"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/(app)/contributions/receipt-snapshot-download.tsx",
        ),
      ),
    ).toBe(false);
    expect("sendUpdatedReceiptSnapshotEmail" in givingReceipts).toBe(false);
    expect("buildUpdatedDonationReceiptEmail" in givingReceipts).toBe(false);
  });

  it("removes the retired snapshot PDF route from runtime-map.md and deletes dead Email/PDF/Defer choice exports (N2/N3)", () => {
    const runtimeMap = readFileSync(
      path.join(ROOT, "docs/guides/architecture/runtime-map.md"),
      "utf-8",
    );

    expect(runtimeMap).not.toContain("receipt-snapshots/[snapshotId]/pdf");

    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/(app)/contributions/receipt-delivery-choice.tsx",
        ),
      ),
    ).toBe(false);

    const deliveryModelSource = readFileSync(
      path.join(
        ROOT,
        "apps/admin/app/(app)/contributions/receipt-delivery-model.ts",
      ),
      "utf-8",
    );

    expect(deliveryModelSource).not.toContain(
      "resolveInitialReceiptDeliveryValue",
    );
    expect(deliveryModelSource).not.toContain("approverChoosesDelivery");
    expect(deliveryModelSource).not.toContain("resolveReceiptDeliveryError");

    expect(
      "buildContributionReceiptDeliveryView" in viewerProjectionModule,
    ).toBe(false);
    expect(
      "buildContributionReceiptDeliveryView" in contributionOperationsIndex,
    ).toBe(false);
    expect("validateReceiptDeliverySelection" in receiptDeliveryModule).toBe(
      false,
    );
    expect(
      "validateReceiptDeliverySelection" in contributionOperationsIndex,
    ).toBe(false);
    expect("resolveConfirmedReceiptDelivery" in receiptDeliveryModule).toBe(
      false,
    );
    expect(
      "resolveConfirmedReceiptDelivery" in contributionOperationsIndex,
    ).toBe(false);
    expect("evaluateReceiptDeliveryOptions" in receiptDeliveryModule).toBe(
      false,
    );
    expect(
      "evaluateReceiptDeliveryOptions" in contributionOperationsIndex,
    ).toBe(false);
  });
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the snapshot retirement database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b-3 P8a: legacy receipt snapshot retirement (real PG17)",
  () => {
    let db: pg.Client;
    const sides: MailSide[] = [];

    beforeAll(async () => {
      db = new pg.Client({ connectionString: ADMIN_URL });
      await db.connect();
    }, 60_000);

    afterAll(async () => {
      if (db && sides.length > 0) {
        const tenants = sides.map((s) => s.tenant);

        try {
          await db.query("BEGIN");

          try {
            await db.query("SET LOCAL session_replication_role = replica");

            for (const table of [
              "contribution_operation_audit_events",
              "contribution_corrections",
              "contribution_correction_requests",
              "contribution_receipt_delivery_policies",
            ]) {
              await db.query(
                `DELETE FROM public.${table} WHERE tenant_id = ANY($1::uuid[])`,
                [tenants],
              );
            }

            await db.query("COMMIT");
          } catch (error) {
            await db.query("ROLLBACK").catch(() => undefined);
            throw error;
          }

          if (sides.length > 0) {
            await db.query(
              "DELETE FROM public.tenant_email_settings WHERE tenant_id = ANY($1::uuid[])",
              [sides.map((side) => side.tenant)],
            );
          }

          await removeMailSides(db, sides);
        } finally {
          await db.end();
        }
      } else {
        await db?.end();
      }
    }, 60_000);

    async function newLegacyGift(label: string) {
      const s = await mailSide(db, label);
      sides.push(s);

      if (!process.env.RESEND_ENCRYPTION_KEY) {
        process.env.RESEND_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
      }

      await db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, resend_api_key_encrypted, default_from_email, default_from_name)
         VALUES ($1, true, $2, 'receipts@example.test', 'Org')`,
        [s.tenant, encryptResendApiKey("re_test_key")],
      );
      await setReceipt(db, s.gift, "sent");

      return s;
    }

    async function countRows(table: string, tenantId: string) {
      const res = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = $1`,
        [tenantId],
      );

      return res.rows[0]!.n;
    }

    function spyMail() {
      const sendSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => {
          throw new Error("unexpected provider send");
        });

      return {
        sendSpy,
        restore: () => {
          sendSpy.mockRestore();
        },
      };
    }

    it.each([
      ["email", { choice: "email" }],
      ["pdf", { choice: "pdf" }],
      ["defer", { choice: "defer", deferReason: "Wait until settled" }],
    ] as const)(
      "replay carrying receiptDelivery=%s returns the same WP8c boundary answer with zero snapshots, zero mail rows, and zero provider calls",
      async (label, receiptDelivery) => {
        const s = await newLegacyGift(`Replay-${label}`);
        const mail = spyMail();
        const client = serviceClient(ADMIN_URL);
        const key = `p8a-replay-${label}-${randomUUID()}`;

        try {
          const first = await applyContributionCorrection({
            supabaseAdmin: client as never,
            tenantId: s.tenant,
            contributionId: s.donation,
            actionType: "amount_correction",
            payload: { amount: 2000, receiptDelivery },
            reason: "Corrected amount",
            actorProfileId: null,
            sourceSurface: "contribution_hub",
            actorCapabilities: ["contributions.manage_receipts"],
            idempotencyKey: key,
          });

          const expectedOutcome = {
            status: "not_required",
            reason: BOUNDARY_MESSAGE,
            snapshotId: null,
            affectedFields: ["amount"],
            requested: null,
            confirmed: null,
          };

          expect(first.idempotentReplay).toBe(false);
          expect(first.receiptOutcome).toEqual(expectedOutcome);

          const replayed = await applyContributionCorrection({
            supabaseAdmin: client as never,
            tenantId: s.tenant,
            contributionId: s.donation,
            actionType: "amount_correction",
            payload: { amount: 2000, receiptDelivery },
            reason: "Corrected amount",
            actorProfileId: null,
            sourceSurface: "contribution_hub",
            actorCapabilities: ["contributions.manage_receipts"],
            idempotencyKey: key,
          });

          expect(replayed.idempotentReplay).toBe(true);
          expect(replayed.adjustmentId).toBe(first.adjustmentId);
          expect(replayed.receiptOutcome).toEqual(expectedOutcome);
          await expect(
            countRows("contribution_receipt_snapshots", s.tenant),
          ).resolves.toBe(0);
          await expect(countRows("email_send_logs", s.tenant)).resolves.toBe(0);
          expect(mail.sendSpy).not.toHaveBeenCalled();
        } finally {
          mail.restore();
        }
      },
    );

    it("replays a pre-existing historical adjustment carrying email, pdf, or defer with zero snapshots, zero mail rows, and zero provider calls", async () => {
      const s = await newLegacyGift("HistoricalReplay");
      const key = `p8a-hist-${randomUUID()}`;

      const seeded = await db.query<{ adjustment_id: string }>(
        `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked(
           $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":2100}'::jsonb,
           'Historical correction', NULL, 'contribution_hub', 'rev-hist',
           $3::text, NULL, NULL, NULL, '{"choice":"email"}'::jsonb
         )`,
        [s.tenant, s.donation, key],
      );

      const adjustmentId = seeded.rows[0]!.adjustment_id;
      const mail = spyMail();
      const client = serviceClient(ADMIN_URL);

      try {
        for (const receiptDelivery of [
          { choice: "email" },
          { choice: "pdf" },
          { choice: "defer", deferReason: "Historical defer" },
        ]) {
          const replayed = await applyContributionCorrection({
            supabaseAdmin: client as never,
            tenantId: s.tenant,
            contributionId: s.donation,
            actionType: "amount_correction",
            payload: { amount: 2100, receiptDelivery },
            reason: "Historical correction",
            actorProfileId: null,
            sourceSurface: "contribution_hub",
            actorCapabilities: ["contributions.manage_receipts"],
            idempotencyKey: key,
          });

          expect(replayed.idempotentReplay).toBe(true);
          expect(replayed.adjustmentId).toBe(adjustmentId);
          expect(replayed.receiptOutcome).toEqual({
            status: "not_required",
            reason: BOUNDARY_MESSAGE,
            snapshotId: null,
            affectedFields: ["amount"],
            requested: null,
            confirmed: null,
          });
        }

        await expect(
          countRows("contribution_receipt_snapshots", s.tenant),
        ).resolves.toBe(0);
        await expect(countRows("email_send_logs", s.tenant)).resolves.toBe(0);
        expect(mail.sendSpy).not.toHaveBeenCalled();
      } finally {
        mail.restore();
      }
    });

    it("correction request approval returns the WP8c boundary message without creating snapshots or sending mail, and replay never reads snapshots", async () => {
      const s = await newLegacyGift("ApprovalBoundary");
      const reqId = randomUUID();
      await db.query(
        `INSERT INTO public.contribution_correction_requests
           (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status, receipt_delivery_proposal)
         VALUES ($1, $2, $3, 'amount_correction', '{"amount":1900}'::jsonb, 'Approve boundary', 'contribution_hub', 'pending', '{"choice":"email"}'::jsonb)`,
        [reqId, s.tenant, s.donation],
      );
      const mail = spyMail();
      const base = serviceClient(ADMIN_URL);
      const queriedTables: string[] = [];

      const tracked = {
        ...base,
        from(table: string) {
          queriedTables.push(table);

          return base.from(table);
        },
      };

      const deps = {
        ...createContributionActionDependencies(tracked as never),
        sendCorrectionNotification: async () => ({
          decision: "not_required" as const,
          taskIds: [],
        }),
      };

      try {
        const approved = await decideContributionCorrectionRequest({
          supabaseAdmin: tracked as never,
          tenantId: s.tenant,
          requestId: reqId,
          decision: "approve",
          reason: "Approved",
          deciderProfileId: null,
          deciderCapabilities: [
            "contributions.apply_corrections",
            "contributions.approve_corrections",
            "contributions.manage_receipts",
          ],
          dependencies: deps,
        });

        expect(approved.request.status).toBe("approved");
        expect(approved.result?.receiptOutcome).toEqual({
          status: "not_required",
          reason: BOUNDARY_MESSAGE,
          snapshotId: null,
          affectedFields: ["amount"],
          requested: null,
          confirmed: null,
        });

        queriedTables.length = 0;

        const replayed = await decideContributionCorrectionRequest({
          supabaseAdmin: tracked as never,
          tenantId: s.tenant,
          requestId: reqId,
          decision: "approve",
          reason: "Approved",
          deciderProfileId: null,
          deciderCapabilities: [
            "contributions.apply_corrections",
            "contributions.approve_corrections",
            "contributions.manage_receipts",
          ],
          dependencies: deps,
        });

        expect(replayed.idempotentReplay).toBe(true);
        expect(queriedTables).not.toContain("contribution_receipt_snapshots");
        await expect(
          countRows("contribution_receipt_snapshots", s.tenant),
        ).resolves.toBe(0);
        await expect(countRows("email_send_logs", s.tenant)).resolves.toBe(0);
        expect(mail.sendSpy).not.toHaveBeenCalled();
      } finally {
        mail.restore();
      }
    });

    it("GET detail gates receiptFileVisible by capability, omits legacyReceipt and receiptDelivery choices, never reads snapshots, and preserves historical read-only delivery outcome", async () => {
      const s = await newLegacyGift("DetailBoundary");
      const snapshotId = randomUUID();
      const logId = randomUUID();
      await db.query(
        `SELECT public.apply_contribution_adjustment_locked(
           $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":2200}'::jsonb,
           'Legacy adjustment', NULL, 'contribution_hub', 'rev-detail',
           $3::text, NULL, NULL, NULL, '{"choice":"email"}'::jsonb
         )`,
        [s.tenant, s.donation, `p8a-detail-${randomUUID()}`],
      );
      await db.query(
        `INSERT INTO public.contribution_receipt_snapshots (id, tenant_id, donation_id, kind, content)
         VALUES ($1, $2, $3, 'email', '{}'::jsonb)`,
        [snapshotId, s.tenant, s.donation],
      );
      await db.query(
        `INSERT INTO public.email_send_logs
           (id, tenant_id, idempotency_key, correlation_id, status, recipient_count, message_type, purpose, source_kind, source_id, staged_gift_id, recipient_kind, recipient_id, consent, request_digest)
         VALUES
           ($1, $2, $3, $4, 'bounced', 1, 'transactional', 'updated_receipt', 'receipt_snapshot', $5, $6, 'donor', $7, '{"allowed":true}'::jsonb, repeat('a', 64))`,
        [
          logId,
          s.tenant,
          `contribution-receipt-snapshot/${s.tenant}/${snapshotId}/email`,
          randomUUID(),
          snapshotId,
          s.gift,
          s.donor,
        ],
      );

      const base = serviceClient(ADMIN_URL);
      const queriedTables: string[] = [];

      const tracked = {
        ...base,
        from(table: string) {
          queriedTables.push(table);

          return base.from(table);
        },
      };

      const getDetail = contributionOperationsRoute.GET as unknown as (
        ctx: Partial<PlatformOperationContext>,
      ) => Promise<Response>;

      const financeMembership = [
        {
          tenantId: s.tenant,
          role: "staff" as const,
          staffRole: "finance" as const,
          isActive: true,
          isTenantAdmin: false,
        },
      ];

      const commsMembership = [
        {
          tenantId: s.tenant,
          role: "staff" as const,
          staffRole: "communications" as const,
          isActive: true,
          isTenantAdmin: false,
        },
      ];

      const financeResponse = await getDetail({
        supabaseAdmin: tracked as never,
        auth: {
          isAuthenticated: true,
          tenantId: s.tenant,
          userId: "user-finance",
          profileId: null,
          role: "staff",
          memberships: financeMembership,
        } as never,
        requestId: "req-finance",
        routeContext: {
          params: Promise.resolve({ contributionId: s.donation }),
        },
      });

      expect(financeResponse.status).toBe(200);

      const financeBody = (await financeResponse.json()) as {
        contribution: Record<string, unknown>;
      };

      expect(financeBody.contribution.receiptFileVisible).toBe(true);
      expect(financeBody.contribution.receiptDelivery).toBeNull();
      expect("legacyReceipt" in financeBody.contribution).toBe(false);
      expect(financeBody.contribution.receiptAttempt).toEqual({
        id: logId,
        status: "bounced",
      });
      expect(queriedTables).not.toContain("contribution_receipt_snapshots");

      const commsResponse = await getDetail({
        supabaseAdmin: tracked as never,
        auth: {
          isAuthenticated: true,
          tenantId: s.tenant,
          userId: "user-comms",
          profileId: null,
          role: "staff",
          memberships: commsMembership,
        } as never,
        requestId: "req-comms",
        routeContext: {
          params: Promise.resolve({ contributionId: s.donation }),
        },
      });

      expect(commsResponse.status).toBe(200);

      const commsBody = (await commsResponse.json()) as {
        contribution: Record<string, unknown>;
      };

      expect(commsBody.contribution.receiptFileVisible).toBe(false);
      expect(commsBody.contribution.receiptDelivery).toBeNull();
      expect("legacyReceipt" in commsBody.contribution).toBe(false);
      expect(commsBody.contribution.receiptAttempt).toBeNull();

      await db.query(
        `INSERT INTO public.contribution_receipt_delivery_policies (tenant_id, pdf_capability)
         VALUES ($1, 'contributions.custom_pdf_only')`,
        [s.tenant],
      );

      const restrictedPolicyResponse = await getDetail({
        supabaseAdmin: tracked as never,
        auth: {
          isAuthenticated: true,
          tenantId: s.tenant,
          userId: "user-finance-2",
          profileId: null,
          role: "staff",
          memberships: financeMembership,
        } as never,
        requestId: "req-policy",
        routeContext: {
          params: Promise.resolve({ contributionId: s.donation }),
        },
      });

      expect(restrictedPolicyResponse.status).toBe(200);

      const restrictedPolicyBody = (await restrictedPolicyResponse.json()) as {
        contribution: Record<string, unknown>;
      };

      expect(restrictedPolicyBody.contribution.receiptFileVisible).toBe(false);
    });

    it("refuses a pending plain-text legacy receipt reservation for $250 after correction to $200 on sweep take-up and sendStagedGiftReceipt (real PG17)", async () => {
      const s = await mailSide(db, "PendingLegacyReservation");
      sides.push(s);
      await db.query(
        "UPDATE public.donations SET amount = 25000 WHERE id = $1",
        [s.donation],
      );
      await db.query(
        "UPDATE public.staged_gifts SET amount = 25000, receipt_status = 'pending' WHERE id = $1",
        [s.gift],
      );

      const client = serviceClient(ADMIN_URL);

      const before = await givingReceipts.rebuildStagedGiftReceipt({
        supabaseAdmin: client as never,
        tenantId: s.tenant,
        stagedGiftId: s.gift,
      });

      expect(before.withheld).toBeNull();
      const pendingSubmission = before.submission!;
      const requestedAt = new Date(Date.now() - 12 * 60_000).toISOString();

      const originalContent = pendingSubmission.content(
        new Date(requestedAt),
        requestedAt,
      );

      expect(originalContent.text).toContain("$250.00");

      const opened = await client.rpc("mail_delivery_open_anchored", {
        p_expected_tenant_id: s.tenant,
        p_source_id: s.gift,
        p_request: {
          purpose: "receipt",
          submission_key: pendingSubmission.submissionKey,
          source_kind: "staged_gift",
          source_id: s.gift,
          staged_gift_id: s.gift,
          recipient_kind: "donor",
          recipient_id: s.donor,
          follow_up: false,
          resend_of: null,
          consent: { allowed: true, reason: null, ruleVersion: 1 },
          sender_ready: true,
          requested_at: requestedAt,
          request_digest: requestDigest(
            pendingSubmission,
            SENDER,
            originalContent,
          ),
          metadata: {
            donationId: s.donation,
            source: "donation_receipt",
            stagedGiftId: s.gift,
            address_format: 2,
          },
          message_type: "transactional",
          template_id: null,
          template_version_id: null,
          artifact_id: null,
          refusal_message: null,
        },
      });

      expect(opened.error).toBeNull();

      const corrected = await applyContributionCorrection({
        supabaseAdmin: client as never,
        tenantId: s.tenant,
        contributionId: s.donation,
        actionType: "amount_correction",
        payload: { amount: 20_000 },
        reason: "Corrected from $250 to $200 before receipt went out",
        actorProfileId: null,
        sourceSurface: "contribution_hub",
        actorCapabilities: ["contributions.manage_receipts"],
        idempotencyKey: `p8a-pending-refuse-${randomUUID()}`,
      });

      expect(corrected.receiptOutcome).toEqual({
        status: "not_required",
        reason: BOUNDARY_MESSAGE,
        snapshotId: null,
        affectedFields: ["amount"],
        requested: null,
        confirmed: null,
      });

      const sink = provider();
      const deps = mailDeps(ADMIN_URL, sink.send);

      const after = await givingReceipts.rebuildStagedGiftReceipt({
        supabaseAdmin: client as never,
        tenantId: s.tenant,
        stagedGiftId: s.gift,
      });

      expect(after.withheld).toBeNull();

      await expect(
        deliverMail(
          mailClient(client),
          {
            ...after.submission!,
            submissionKey: pendingSubmission.submissionKey,
            followUp: false,
            takeUp: true,
            resendOf: null,
          },
          deps,
        ),
      ).rejects.toMatchObject({
        status: 409,
        code: "corrected_receipt_file_unavailable",
      });

      await holdMailPart(db);

      try {
        const part = await runMailPart({
          supabaseAdmin: client,
          deps,
        });

        expect(part.called).toBe(0);
        expect(part.sent).toBe(0);
      } finally {
        await releaseMailPart(db);
      }

      await expect(
        givingReceipts.sendStagedGiftReceipt({
          supabaseAdmin: client as never,
          tenantId: s.tenant,
          stagedGiftId: s.gift,
          mail: deps,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: "corrected_receipt_file_unavailable",
      });

      expect(sink.calls).toHaveLength(0);
      const logs = await recordsOf(db, s.tenant);
      expect(logs).toHaveLength(1);
      expect(logs[0]!.status).toBe("pending");
      expect(logs[0]!.resend_message_id).toBeNull();
    });
  },
);
