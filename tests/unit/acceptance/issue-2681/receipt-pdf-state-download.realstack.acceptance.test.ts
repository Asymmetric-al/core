import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { getAdminClient } from "@asym/database/supabase/admin";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import type { JsonObject, StaffSubrole } from "@asym/database/types";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";
import { callerFetch } from "../../packages/api/admin/organization-funds-fixture";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  claimEvent,
  giftIntake,
  giftOf,
  pay,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";
import { receiptAuditRequest, serviceClient } from "./wp8b-3-p3-harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  donorReceiptFileProjectionsArgs,
  loadDonorReceiptFiles,
} from "../../../../packages/api/src/receipt-files/donor-file-states";
import {
  donorReceiptFileDownloadArgs,
  GET_DONOR_RECEIPT_FILE,
} from "../../../../packages/api/src/receipt-files/donor-route";
import { runReceiptFileJob } from "../../../../packages/api/src/receipt-files/render-job";
import type {
  ReceiptFileJobClient,
  ReceiptRenderer,
} from "../../../../packages/api/src/receipt-files/render-job";
import {
  GET_RECEIPT_FILE_PDF,
  GET_RECEIPT_FILE_STATE,
  staffReceiptFileProjectionArgs,
} from "../../../../packages/api/src/receipt-files/staff-route";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "receipt-public");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-service");
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the receipt PDF state and download database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATION = "20270216010000_al2681_receipt_pdf_state_download.sql";
const AUDIT_COMMAND = "record_export_audit";

const sha = (bytes: Uint8Array | null) =>
  createHash("sha256").update(requiredFixture(bytes)).digest("hex");

type SessionActor = {
  user: Staff["user"];
  tenant: string;
  assignment: string;
  role: "donor" | "staff";
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
  email: string;
};

type GiftRecord = {
  side: Side;
  donationId: string;
  stagedGiftId: string;
  postedGiftId: string;
  donorId: string;
  partyId: string;
  pi: string;
};

const renderer: ReceiptRenderer = {
  render: async ({ html, fileId }) =>
    new TextEncoder().encode(`%PDF-1.7\n${fileId}\n${html}\n%%EOF`),
};

function memoryBucket(url: string) {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const metadata = new Map<string, Record<string, string>>();
  let beforeStreamHook: ((key: string) => Promise<void>) | null = null;
  const cancelledKeys: string[] = [];

  const storage = {
    from: (bucket: string) => ({
      upload: async (
        key: string,
        bytes: Uint8Array,
        options: { metadata?: Record<string, string> } = {},
      ) => {
        const full = `${bucket}/${key}`;

        if (objects.has(full)) {
          return { data: null, error: { statusCode: "409" } };
        }

        const c = new Client({ connectionString: url });
        await c.connect();

        try {
          await c.query(
            `INSERT INTO storage.objects (bucket_id, name, metadata)
             VALUES ($1, $2, jsonb_build_object('size', $3::bigint) || $4::jsonb)`,
            [
              bucket,
              key,
              bytes.byteLength,
              JSON.stringify(options.metadata ?? {}),
            ],
          );
        } finally {
          await c.end();
        }

        objects.set(full, new Uint8Array(bytes));
        metadata.set(full, options.metadata ?? {});

        return { data: { path: key }, error: null };
      },
      info: async (key: string) => {
        const full = `${bucket}/${key}`;

        return objects.has(full)
          ? { data: { metadata: metadata.get(full) ?? {} }, error: null }
          : { data: null, error: { statusCode: "404", message: "Not found" } };
      },
      download: (key: string) => {
        const full = `${bucket}/${key}`;
        const bytes = objects.get(full);
        const blob = bytes ? new Blob([bytes]) : null;

        const answer = blob
          ? { data: blob, error: null }
          : { data: null, error: { statusCode: "404", message: "Not found" } };

        return Object.assign(Promise.resolve(answer), {
          asStream: async () => {
            if (beforeStreamHook) {
              const hook = beforeStreamHook;
              beforeStreamHook = null;
              await hook(key);
            }

            if (!bytes) {
              return {
                data: null,
                error: { statusCode: "404", message: "Not found" },
              };
            }

            const stream = new ReadableStream<Uint8Array>({
              type: "bytes",
              pull(controller) {
                controller.enqueue(new Uint8Array(bytes));
                controller.close();
              },
              cancel() {
                cancelledKeys.push(key);
              },
            });

            return { data: stream, error: null };
          },
        });
      },
    }),
  };

  return {
    storage,
    objects,
    metadata,
    cancelledKeys,
    onNextStream(fn: (key: string) => Promise<void>) {
      beforeStreamHook = fn;
    },
  };
}

function workerStorage(bucket: ReturnType<typeof memoryBucket>) {
  return createFakeSupabaseClient(async (input, init) => {
    const { origin, pathname, searchParams } = postgrestRequestUrl(input);
    const match = /^\/storage\/v1\/object\/gift-files\/(.+)$/.exec(pathname);

    if (origin !== FAKE_SUPABASE_URL || !match || searchParams.size !== 0) {
      throw new Error("Unexpected receipt worker storage request");
    }

    const key = decodeURIComponent(readText(match[1]));
    const files = bucket.storage.from("gift-files");

    if (init?.method === "GET") {
      const { data, error } = await files.download(key);

      return error ? Response.json(error, { status: 404 }) : new Response(data);
    }

    const headers = new Headers(init?.headers);

    if (
      init?.method !== "POST" ||
      !(init.body instanceof Uint8Array) ||
      headers.get("content-type") !== "application/pdf" ||
      headers.get("x-upsert") !== "false"
    ) {
      throw new Error("Expected a non-overwriting receipt PDF upload");
    }

    const encoded = headers.get("x-metadata");

    const metadata =
      encoded === null
        ? {}
        : z
            .record(z.string(), z.string())
            .parse(
              JSON.parse(Buffer.from(encoded, "base64").toString("utf-8")),
            );

    const { data, error } = await files.upload(key, init.body, { metadata });

    return error
      ? Response.json(error, { status: 409 })
      : Response.json({ Key: `gift-files/${data.path}` });
  }).storage;
}

function callerSessionClient(url: string, actor: SessionActor) {
  return {
    from() {
      throw new Error("Receipt file session client must use scoped RPCs only.");
    },
    rpc: async (fn: string, args: JsonObject = {}) => {
      const c = new Client({ connectionString: url });
      await c.connect();

      try {
        await c.query("BEGIN");

        const sessionId = await fixtureSessionId(
          c,
          "authenticated",
          actor.user,
          actor.tenant,
        );

        await c.query(
          `SELECT set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true),
                  set_config('app.current_tenant_id', '', true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: actor.user,
              role: "authenticated",
            }),
            JSON.stringify({
              "x-asym-tenant": actor.tenant,
              "x-asym-assignment": actor.assignment,
            }),
          ],
        );
        await c.query("SET LOCAL ROLE authenticated");

        const entries = Object.entries(args);

        const named = entries
          .map(([key], index) => `${key} => $${index + 1}`)
          .join(", ");

        const values = entries.map(([, value]) => value);

        const sql = named
          ? `SELECT * FROM public.${fn}(${named})`
          : `SELECT * FROM public.${fn}()`;

        const res = await c.query(sql, values);
        await c.query("COMMIT");

        return { data: res.rows, error: null };
      } catch (error) {
        await c.query("ROLLBACK").catch(() => undefined);

        const pgErr = isRecord(error) ? error : undefined;

        return {
          data: null,
          error: {
            code: readText(pgErr?.code ?? "P0001"),
            message: readText(pgErr?.message ?? String(error)),
            hint:
              pgErr?.hint === null || pgErr?.hint === undefined
                ? null
                : readText(pgErr.hint),
          },
        };
      } finally {
        await c.end();
      }
    },
  };
}

function projectionClient(url: string, actor: SessionActor) {
  const caller = callerSessionClient(url, actor);

  return createFakeSupabaseClient(async (input, init) => {
    const { origin, pathname, searchParams } = postgrestRequestUrl(input);

    if (
      origin !== FAKE_SUPABASE_URL ||
      pathname !== "/rest/v1/rpc/donor_own_receipt_file_projections" ||
      init?.method !== "POST" ||
      searchParams.size !== 0
    ) {
      throw new Error("Expected a caller-scoped receipt projection RPC");
    }

    const args = await parsePostgrestJsonBody(
      init,
      z.strictObject({
        p_posted_gift_ids: z.array(z.string()),
      }),
    );

    const { data, error } = await caller.rpc(
      "donor_own_receipt_file_projections",
      args,
    );

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  });
}

async function receiptRequest(
  bucket: ReturnType<typeof memoryBucket>,
  actor: SessionActor | null,
  input: RequestInfo | URL,
  init?: RequestInit,
  beforeAudit?: () => Promise<void>,
) {
  const { origin, pathname, searchParams } = postgrestRequestUrl(input);
  const headers = new Headers(init?.headers);

  if (origin !== FAKE_SUPABASE_URL || !actor) {
    throw new Error("Unexpected receipt request");
  }

  if (
    headers.get("apikey") === "receipt-service" &&
    actor.role === "staff" &&
    pathname === `/rest/v1/rpc/${AUDIT_COMMAND}`
  ) {
    await beforeAudit?.();

    return await receiptAuditRequest(ADMIN_URL, "receipt-service", input, init);
  }

  if (headers.get("apikey") === "receipt-service") {
    const object = /^\/storage\/v1\/object\/(info\/)?gift-files\/(.+)$/.exec(
      pathname,
    );

    if (
      !object ||
      headers.get("authorization") !== "Bearer receipt-service" ||
      init?.method !== "GET" ||
      searchParams.size !== 0
    ) {
      throw new Error(
        "The receipt route may only use the service role for Storage reads and the staff download audit",
      );
    }

    const files = bucket.storage.from("gift-files");
    const key = decodeURIComponent(readText(object[2]));

    if (object[1]) {
      const { data, error } = await files.info(key);

      return error
        ? Response.json(error, { status: 404 })
        : Response.json(data);
    }

    const { data, error } = await files.download(key).asStream();

    return error ? Response.json(error, { status: 404 }) : new Response(data);
  }

  if (headers.get("apikey") !== "receipt-public") {
    throw new Error("Unexpected receipt caller key");
  }

  if (headers.has("x-asym-tenant") && !pathname.startsWith("/rest/v1/rpc/")) {
    throw new Error("Receipt file session client must use scoped RPCs only.");
  }

  const session = callerFetch(
    {
      userId: actor.user,
      email: actor.email,
      profileId: actor.user,
      assignmentId: actor.assignment,
      tenantId: actor.tenant,
      role: actor.role,
      staffRole: actor.staffRole,
      isTenantAdmin: actor.isTenantAdmin,
      revision: "2026-11-01T00:00:00Z",
    },
    async (url, request) => {
      const fn =
        actor.role === "staff"
          ? "staff_receipt_file_projection"
          : "donor_own_receipt_file_download";

      if (
        request.method !== "POST" ||
        url.pathname !== `/rest/v1/rpc/${fn}` ||
        url.searchParams.size !== 0
      ) {
        throw new Error(
          "Receipt file session client must use scoped RPCs only.",
        );
      }

      const args =
        actor.role === "staff"
          ? z
              .strictObject({ p_contribution_id: z.string() })
              .parse(await request.json())
          : z
              .strictObject({ p_posted_gift_id: z.string() })
              .parse(await request.json());

      const { data, error } = await callerSessionClient(ADMIN_URL, actor).rpc(
        fn,
        args,
      );

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    },
    "caller-jwt",
  );

  return await session(input, init);
}

function extractInlineDown(sql: string): string {
  const start = sql.indexOf("-- Down begins");
  const end = sql.indexOf("-- Down ends");

  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Missing inline Down block");
  }

  return sql
    .slice(start + "-- Down begins".length, end)
    .split(/\r?\n/)
    .map((line) => line.replace(/^--\s?/, ""))
    .join("\n")
    .trim();
}

describe.skipIf(!ADMIN_URL)(
  "AL-2681 RC1-7: receipt PDF state and download through caller sessions",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const bucket = memoryBucket(ADMIN_URL);
    let A!: Side;
    let B!: Side;
    let staffA!: SessionActor;
    let staffB!: SessionActor;
    let staffAReadOnly!: SessionActor;
    const users: string[] = [];
    const tenants: string[] = [];
    let activeActor: SessionActor | null = null;
    let beforeAudit: (() => Promise<void>) | undefined;
    const transportFailures: unknown[] = [];

    function beginRequest(actor: SessionActor | null) {
      activeActor = actor;

      const admin: Pick<SupabaseClient, "from" | "rpc"> = requiredFixture(
        getAdminClient().client,
      );

      const from = vi.spyOn(admin, "from").mockClear();
      const rpc = vi.spyOn(admin, "rpc").mockClear();

      const headers = new Headers();

      if (actor) {
        headers.set("authorization", "Bearer caller-jwt");
        headers.set("x-asym-role-class", actor.role);
        headers.set("x-asym-tenant", actor.tenant);
        headers.set("x-asym-assignment", actor.assignment);
      }

      return {
        headers,
        adminDbCalls: () =>
          [
            ...from.mock.calls.map(([table], i) => ({
              name: `from:${table}`,
              order: requiredFixture(from.mock.invocationCallOrder[i]),
            })),
            ...rpc.mock.calls.map(([fn], i) => ({
              name: `rpc:${fn}`,
              order: requiredFixture(rpc.mock.invocationCallOrder[i]),
            })),
          ]
            .sort((a, b) => a.order - b.order)
            .map(({ name }) => name),
      };
    }

    const jobClient = (): ReceiptFileJobClient => ({
      rpc: (fn, args) => serviceClient(ADMIN_URL).rpc(fn, args),
      storage: workerStorage(bucket),
    });

    async function runWorkerForTenant(tenantId: string) {
      await role(db, null);
      await db.query(
        `UPDATE public.gift_receipt_files
            SET created_at = timestamptz '1900-01-01', next_attempt_at = NULL
          WHERE tenant_id = $1 AND status <> 'ready'`,
        [tenantId],
      );

      return await runReceiptFileJob({
        client: jobClient(),
        resolveRenderer: async () => renderer,
        limit: 10,
      });
    }

    async function createStaffActor(
      side: Side,
      staffRole: "finance" | "member_care" | "development",
      isTenantAdmin = false,
    ): Promise<SessionActor> {
      const s = await staff(db, side, staffRole);
      users.push(s.user);

      if (isTenantAdmin) {
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
          [s.assignment],
        );
      }

      return {
        user: s.user,
        tenant: s.tenant,
        assignment: s.assignment,
        role: "staff",
        staffRole,
        isTenantAdmin,
        email: uniqueEmail(staffRole),
      };
    }

    async function createStandaloneParty(side: Side, name: string) {
      await role(db, null);
      const partyId = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
        [partyId, side.tenant, name],
      );
      await db.query(
        "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, $3)",
        [side.tenant, partyId, name],
      );

      return partyId;
    }

    async function createDonorLoginForParty(
      side: Side,
      partyId: string,
      existingUserId?: Staff["user"],
    ): Promise<SessionActor> {
      await role(db, null);
      const userId = existingUserId ?? randomUUID();
      const email = uniqueEmail("donor-login");

      if (!existingUserId) {
        await db.query(
          `INSERT INTO auth.users (id, email, email_confirmed_at)
           VALUES ($1, $2, now())`,
          [userId, email],
        );
        await db.query(
          `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name)
           VALUES ($1, $1, $2, 'Pat', 'Donor', 'Pat Donor')
           ON CONFLICT (id) DO NOTHING`,
          [userId, email],
        );
        users.push(userId);
      }

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
           VALUES ($1, $2, 'donor', true) RETURNING id`,
            [side.tenant, userId],
          )
        ).rows[0],
      );

      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'account_claim')
         ON CONFLICT DO NOTHING`,
        [side.tenant, userId, partyId],
      );

      return {
        user: userId,
        tenant: side.tenant,
        assignment,
        role: "donor",
        staffRole: null,
        isTenantAdmin: false,
        email,
      };
    }

    async function postOnlineGift(
      side: Side,
      options: {
        lines?: Line[];
        anonymous?: boolean;
        contact?: { email?: string | null; first?: string; last?: string };
      } = {},
    ): Promise<GiftRecord> {
      await db.query("BEGIN");

      try {
        await role(db, null);

        const intake = await giftIntake(db, side, {
          lines: options.lines ?? [{ amount: 10_000 }],
          anonymous: options.anonymous ?? false,
          contact: {
            email: uniqueEmail("gift"),
            first: "Giver",
            last: randomUUID().slice(0, 6),
            ...options.contact,
          },
        });

        const paid = await pay(db, intake);
        const staged = await giftOf(db, intake.donationId);
        await role(db, null);

        const stagedId = readRowId(staged);

        const openHolds = readRows(
          (
            await db.query(
              `SELECT id FROM public.staged_gift_holds
              WHERE tenant_id = $1 AND staged_gift_id = $2 AND resolved_at IS NULL
              ORDER BY id`,
              [side.tenant, stagedId],
            )
          ).rows,
        );

        const approver = side.tenant === A.tenant ? staffA : staffB;

        for (const hold of openHolds) {
          const resolved = await asCaller(
            db,
            {
              user: approver.user,
              tenant: approver.tenant,
              assignment: approver.assignment,
            },
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [side.tenant, readRowId(hold), "Reviewed pre-post hold"],
          );

          expect(resolved.ok).toBe(true);
        }

        await role(db, null);

        const revision = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text FROM public.staged_gifts WHERE id = $1",
                [stagedId],
              )
            ).rows[0],
          ).updated_at,
        );

        const approved = await asCaller(
          db,
          {
            user: approver.user,
            tenant: approver.tenant,
            assignment: approver.assignment,
          },
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [side.tenant, stagedId, revision, randomUUID(), "Post for RC1-7"],
        );

        expect(approved.message).toBeUndefined();
        expect(approved.ok).toBe(true);

        await role(db, null);

        const row = readRow(
          (
            await db.query(
              `SELECT g.id AS posted_gift_id, g.donor_id, d.party_id
               FROM public.posted_gifts AS g
               JOIN public.donors AS d
                 ON (d.tenant_id, d.id) = (g.tenant_id, g.donor_id)
              WHERE g.tenant_id = $1 AND g.donation_id = $2`,
              [side.tenant, intake.donationId],
            )
          ).rows[0],
        );

        await db.query("COMMIT");

        return {
          side,
          donationId: intake.donationId,
          stagedGiftId: stagedId,
          postedGiftId: readText(row.posted_gift_id),
          donorId: readText(row.donor_id),
          partyId: readText(row.party_id),
          pi: paid.pi,
        };
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    async function applyFinancialEvent(
      gift: GiftRecord,
      kind: "refund" | "dispute",
      status: string,
      amount: number,
      id = `${kind === "refund" ? "re" : "dp"}_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
    ) {
      await role(db, null);

      let eventType = "charge.dispute.updated";

      if (kind === "refund") {
        eventType = status === "failed" ? "refund.failed" : "refund.updated";
      }

      await db.query("BEGIN");

      let eventId: string;
      let claimedAttempt: number;

      try {
        await role(db, null);

        const event = await storeEvent(db, gift.side, {
          type: eventType,
          payload: (base) => ({
            ...base,
            data: {
              object: {
                object: kind,
                id,
                amount,
                status,
                currency: "usd",
                livemode: false,
                payment_intent: gift.pi,
              },
            },
          }),
        });

        const claimed = await claimEvent(db, event.id);
        eventId = event.id;
        claimedAttempt = readInteger(claimed.attempt);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }

      const svc = serviceClient(ADMIN_URL);

      const deferred = await svc.rpc("defer_payment_event", {
        p_event_id: eventId,
        p_attempt: claimedAttempt,
      });

      expect(deferred.error).toBeNull();

      const work = await svc.rpc(`claim_deferred_${kind}`, {
        p_event_id: eventId,
      });

      expect(work.error).toBeNull();
      const attemptNo = readInteger(readRow(work.data).attempt);

      const reduced = await svc.rpc(`reduce_deferred_${kind}`, {
        p_event_id: eventId,
        p_attempt: attemptNo,
      });

      expect(reduced.error).toBeNull();

      return id;
    }

    async function callDonorDownload(
      actor: SessionActor | null,
      postedGiftId: string,
    ) {
      const { headers, adminDbCalls } = beginRequest(actor);

      const response = await GET_DONOR_RECEIPT_FILE(
        new NextRequest(
          `https://donor.example.test/api/donor/receipt-files/${postedGiftId}`,
          { headers },
        ),
        { params: Promise.resolve({ postedGiftId }) },
      );

      const bytes =
        response.headers.get("content-type") === "application/pdf"
          ? new Uint8Array(await response.arrayBuffer())
          : null;

      const json: unknown = bytes ? null : await response.json();

      return {
        status: response.status,
        headers: response.headers,
        bytes,
        json,
        adminDbCalls: adminDbCalls(),
      };
    }

    async function callStaffState(actor: SessionActor, contributionId: string) {
      const { headers, adminDbCalls } = beginRequest(actor);

      const response = await GET_RECEIPT_FILE_STATE(
        new NextRequest(
          `https://admin.example.test/api/admin/contributions/${contributionId}/receipt-file`,
          { headers },
        ),
        { params: Promise.resolve({ contributionId }) },
      );

      const json: unknown = await response.json();

      return {
        status: response.status,
        json,
        adminDbCalls: adminDbCalls(),
      };
    }

    async function receiptAudits(contributionId: string) {
      const c = new Client({ connectionString: ADMIN_URL });
      await c.connect();

      try {
        return readRows(
          (
            await c.query(
              `SELECT tenant_id, user_id, action, resource_type, resource_id,
                      details, ip_address, user_agent
                 FROM public.audit_logs
                WHERE details ->> 'contributionId' = $1
                ORDER BY created_at, id`,
              [contributionId],
            )
          ).rows,
        );
      } finally {
        await c.end();
      }
    }

    async function callStaffPdf(actor: SessionActor, contributionId: string) {
      const { headers, adminDbCalls } = beginRequest(actor);
      const recorded = (await receiptAudits(contributionId)).length;

      const response = await GET_RECEIPT_FILE_PDF(
        new NextRequest(
          `https://admin.example.test/api/admin/contributions/${contributionId}/receipt-file/pdf`,
          { headers },
        ),
        { params: Promise.resolve({ contributionId }) },
      );

      const bytes =
        response.headers.get("content-type") === "application/pdf"
          ? new Uint8Array(await response.arrayBuffer())
          : null;

      const json: unknown = bytes ? null : await response.json();
      const audits = (await receiptAudits(contributionId)).slice(recorded);
      expect(audits).toHaveLength(bytes ? 1 : 0);
      expect(adminDbCalls()).toEqual(
        bytes || beforeAudit ? [`rpc:${AUDIT_COMMAND}`] : [],
      );

      return {
        status: response.status,
        headers: response.headers,
        bytes,
        json,
        audits,
        adminDbCalls: adminDbCalls(),
      };
    }

    beforeAll(async () => {
      const transport: typeof fetch = async (input, init) => {
        try {
          return await receiptRequest(
            bucket,
            activeActor,
            input,
            init,
            beforeAudit,
          );
        } catch (error) {
          transportFailures.push(error);
          throw error;
        }
      };

      vi.stubGlobal("fetch", transport);
      await db.connect();
      const fx = await seedTwoTenants(db);
      A = fx.A;
      B = fx.B;
      tenants.push(A.tenant, B.tenant);
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-1122334' WHERE id = ANY($1::uuid[])",
        [[A.entity, B.entity]],
      );
      staffA = await createStaffActor(A, "finance");
      staffB = await createStaffActor(B, "finance");
      staffAReadOnly = await createStaffActor(A, "member_care");
    }, 60_000);

    afterEach(() => {
      activeActor = null;
      beforeAudit = undefined;
      vi.restoreAllMocks();

      if (transportFailures.length > 0) {
        throw new AggregateError(
          transportFailures.splice(0),
          "Unexpected Supabase requests",
        );
      }
    });

    afterAll(async () => {
      await role(db, null);
      await db.query(
        `DELETE FROM storage.objects
          WHERE bucket_id = 'gift-files'
            AND split_part(name, '/', 1) = ANY($1::text[])`,
        [tenants],
      );
      await removeTenantsAndLogins(db, { tenants, users });
      await db.end();
    }, 60_000);

    it("Case 04 & caller isolation: two partial returns exhaust the balance to withdrawn (not_due, uniform 404, zero service-role DB calls) while org B control stays downloadable", async () => {
      const giftA = await postOnlineGift(A, { lines: [{ amount: 10_000 }] });
      const giftB = await postOnlineGift(B, { lines: [{ amount: 7500 }] });
      const donorA = await createDonorLoginForParty(A, giftA.partyId);
      const donorB = await createDonorLoginForParty(B, giftB.partyId);

      await runWorkerForTenant(A.tenant);
      await runWorkerForTenant(B.tenant);

      const firstDownload = await callDonorDownload(donorA, giftA.postedGiftId);
      expect(firstDownload.status).toBe(200);
      expect(firstDownload.adminDbCalls).toEqual([]);
      expect(firstDownload.bytes).not.toBeNull();

      const firstStaffState = await callStaffState(staffA, giftA.donationId);
      expect(firstStaffState.status).toBe(200);
      expect(firstStaffState.json).toMatchObject({
        state: "ready",
        factsVersion: 1,
      });
      expect(firstStaffState.adminDbCalls).toEqual([]);

      await applyFinancialEvent(giftA, "refund", "succeeded", 4000);

      const pendingAfterPartial = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, donorA),
        { postedGiftIds: [giftA.postedGiftId] },
      );

      expect(pendingAfterPartial.get(giftA.postedGiftId)).toEqual({
        state: "pending",
      });

      const donorWhileV2Pending = await callDonorDownload(
        donorA,
        giftA.postedGiftId,
      );

      expect(donorWhileV2Pending.status).toBe(409);
      expect(donorWhileV2Pending.adminDbCalls).toEqual([]);

      await runWorkerForTenant(A.tenant);

      const v2Download = await callDonorDownload(donorA, giftA.postedGiftId);
      expect(v2Download.status).toBe(200);
      expect(v2Download.headers.get("content-disposition")).toMatch(
        /-v2\.pdf"/,
      );
      expect(sha(v2Download.bytes)).not.toBe(sha(firstDownload.bytes));
      expect(v2Download.adminDbCalls).toEqual([]);

      await applyFinancialEvent(giftA, "refund", "succeeded", 6000);

      const donorStates = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, donorA),
        { postedGiftIds: [giftA.postedGiftId] },
      );

      expect(donorStates.get(giftA.postedGiftId)).toEqual({
        state: "not_due",
      });

      const legacyStates = await callerSessionClient(ADMIN_URL, donorA).rpc(
        "donor_own_receipt_file_states",
        { p_posted_gift_ids: [giftA.postedGiftId] },
      );

      expect(legacyStates.error).toBeNull();
      expect(legacyStates.data).toEqual([]);

      const withdrawnDonor = await callDonorDownload(
        donorA,
        giftA.postedGiftId,
      );

      const withdrawnStaffState = await callStaffState(
        staffA,
        giftA.donationId,
      );

      const withdrawnStaffPdf = await callStaffPdf(staffA, giftA.donationId);

      expect(withdrawnDonor.status).toBe(404);
      expect(withdrawnDonor.json).toEqual({ error: "Receipt file not found." });
      expect(withdrawnDonor.adminDbCalls).toEqual([]);

      expect(withdrawnStaffState.status).toBe(404);
      expect(withdrawnStaffState.json).toMatchObject({
        error: "Receipt file not found.",
      });
      expect(withdrawnStaffState.adminDbCalls).toEqual([]);

      expect(withdrawnStaffPdf.status).toBe(404);
      expect(withdrawnStaffPdf.json).toMatchObject({
        error: "Receipt file not found.",
      });
      expect(withdrawnStaffPdf.adminDbCalls).toEqual([]);

      const controlB = await callDonorDownload(donorB, giftB.postedGiftId);
      expect(controlB.status).toBe(200);
      expect(controlB.adminDbCalls).toEqual([]);
      expect(sha(controlB.bytes)).not.toBe(sha(firstDownload.bytes));

      const donorProjRpc = await callerSessionClient(ADMIN_URL, donorB).rpc(
        "donor_own_receipt_file_projections",
        donorReceiptFileProjectionsArgs([giftB.postedGiftId]),
      );

      expect(donorProjRpc.error).toBeNull();
      expect(donorProjRpc.data).toEqual([
        expect.objectContaining({
          posted_gift_id: giftB.postedGiftId,
          file_state: "ready",
        }),
      ]);

      const donorDlRpc = await callerSessionClient(ADMIN_URL, donorB).rpc(
        "donor_own_receipt_file_download",
        donorReceiptFileDownloadArgs(giftB.postedGiftId),
      );

      expect(donorDlRpc.error).toBeNull();
      expect(donorDlRpc.data).toEqual([
        expect.objectContaining({ file_state: "ready" }),
      ]);

      const staffProjRpc = await callerSessionClient(ADMIN_URL, staffB).rpc(
        "staff_receipt_file_projection",
        staffReceiptFileProjectionArgs(giftB.donationId),
      );

      expect(staffProjRpc.error).toBeNull();
      expect(staffProjRpc.data).toEqual([
        expect.objectContaining({ file_state: "ready" }),
      ]);
    }, 60_000);

    it("Case 08: full dispute loss blocks downloads through void, genuine win restores v3 without falling back to ready v1, and fake reinstatement is unavailable", async () => {
      const gift = await postOnlineGift(A, { lines: [{ amount: 8000 }] });
      const donor = await createDonorLoginForParty(A, gift.partyId);
      await runWorkerForTenant(A.tenant);

      const v1 = await callDonorDownload(donor, gift.postedGiftId);
      expect(v1.status).toBe(200);

      const disputeId = await applyFinancialEvent(
        gift,
        "dispute",
        "needs_response",
        8000,
      );

      await applyFinancialEvent(gift, "dispute", "lost", 8000, disputeId);

      expect((await callDonorDownload(donor, gift.postedGiftId)).status).toBe(
        404,
      );
      expect((await callStaffState(staffA, gift.donationId)).status).toBe(404);
      expect((await callStaffPdf(staffA, gift.donationId)).status).toBe(404);

      await applyFinancialEvent(gift, "dispute", "won", 8000, disputeId);

      const pendingV3 = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, donor),
        { postedGiftIds: [gift.postedGiftId] },
      );

      expect(pendingV3.get(gift.postedGiftId)).toEqual({ state: "pending" });
      expect((await callDonorDownload(donor, gift.postedGiftId)).status).toBe(
        409,
      );
      expect((await callStaffPdf(staffA, gift.donationId)).status).toBe(409);

      await runWorkerForTenant(A.tenant);

      const v3 = await callDonorDownload(donor, gift.postedGiftId);
      expect(v3.status).toBe(200);
      expect(v3.headers.get("content-disposition")).toMatch(/-v3\.pdf"/);
      expect(sha(v3.bytes)).not.toBe(sha(v1.bytes));

      const v3Staff = await callStaffPdf(staffA, gift.donationId);
      expect(v3Staff.status).toBe(200);
      expect(sha(v3Staff.bytes)).toBe(sha(v3.bytes));

      await role(db, null);
      await db.query(
        "UPDATE public.gift_disputes SET status = 'lost' WHERE tenant_id = $1 AND dispute_id = $2",
        [A.tenant, disputeId],
      );

      const fakeRestoreDonor = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, donor),
        { postedGiftIds: [gift.postedGiftId] },
      );

      expect(fakeRestoreDonor.get(gift.postedGiftId)).toEqual({
        state: "unavailable",
      });
      expect((await callDonorDownload(donor, gift.postedGiftId)).status).toBe(
        409,
      );

      const fakeRestoreStaff = await callStaffState(staffA, gift.donationId);
      expect(fakeRestoreStaff.status).toBe(200);
      expect(fakeRestoreStaff.json).toMatchObject({
        state: "unavailable",
        reason: "inconsistent",
      });
      expect((await callStaffPdf(staffA, gift.donationId)).status).toBe(409);
    }, 60_000);

    it("no fallback to template 1 on v>=2: a v2 head with only a ready template-1 file is unavailable and never streams template-1 bytes", async () => {
      const gift = await postOnlineGift(A, { lines: [{ amount: 9000 }] });
      const donor = await createDonorLoginForParty(A, gift.partyId);
      await applyFinancialEvent(gift, "refund", "succeeded", 2000);

      await role(db, null);

      const v2Id = readRowId(
        (
          await db.query(
            `SELECT id FROM public.gift_receipt_facts
            WHERE tenant_id = $1 AND posted_gift_id = $2 AND facts_version = 2`,
            [A.tenant, gift.postedGiftId],
          )
        ).rows[0],
      );

      await db.query(
        "DELETE FROM public.gift_receipt_files WHERE tenant_id = $1 AND facts_id = $2 AND template_version = 2",
        [A.tenant, v2Id],
      );

      const oldTemplateRow = readRow(
        (
          await db.query(
            `INSERT INTO public.gift_receipt_files
             (tenant_id, facts_id, template_version, status, pending_reason, rendered_at, sha256, byte_size)
           VALUES ($1, $2, 1, 'ready', NULL, now(), $3, 64)
           RETURNING id, storage_key`,
            [A.tenant, v2Id, "a".repeat(64)],
          )
        ).rows[0],
      );

      await bucket.storage
        .from("gift-files")
        .upload(
          readText(oldTemplateRow.storage_key),
          new TextEncoder().encode("%PDF-1.7\nold-template-1-bytes\n%%EOF"),
        );

      const states = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, donor),
        { postedGiftIds: [gift.postedGiftId] },
      );

      expect(states.get(gift.postedGiftId)).toEqual({ state: "unavailable" });

      const donorGet = await callDonorDownload(donor, gift.postedGiftId);
      expect(donorGet.status).toBe(409);
      expect(donorGet.bytes).toBeNull();

      const staffState = await callStaffState(staffA, gift.donationId);
      expect(staffState.status).toBe(200);
      expect(staffState.json).toMatchObject({
        state: "pending",
        reason: "template_unknown",
        factsVersion: 2,
      });

      const staffGet = await callStaffPdf(staffA, gift.donationId);
      expect(staffGet.status).toBe(409);
      expect(staffGet.bytes).toBeNull();
    }, 60_000);

    it("Case 17 & bookmarks: donor downloads own anonymous & claimed gifts, foreign/same-tenant/dual-membership bookmarks get uniform 404, staff policy capability is enforced, and direct table SELECT stays denied", async () => {
      const ownGift = await postOnlineGift(A, {
        lines: [{ amount: 5000 }],
        anonymous: true,
      });

      const guestGift = await postOnlineGift(A, { lines: [{ amount: 6000 }] });
      const donorA = await createDonorLoginForParty(A, ownGift.partyId);

      const otherDonorA = await createDonorLoginForParty(
        A,
        await createStandaloneParty(A, "Other Donor A"),
      );

      const foreignDonorB = await createDonorLoginForParty(
        B,
        await createStandaloneParty(B, "Foreign Donor B"),
      );

      const dualInB = await createDonorLoginForParty(
        B,
        await createStandaloneParty(B, "Dual Member B"),
        donorA.user,
      );

      await runWorkerForTenant(A.tenant);

      expect(
        (await callDonorDownload(null, guestGift.postedGiftId)).status,
      ).toBe(401);

      const claimedGuest = await createDonorLoginForParty(A, guestGift.partyId);
      expect(
        (await callDonorDownload(claimedGuest, guestGift.postedGiftId)).status,
      ).toBe(200);

      const ownAnonymous = await callDonorDownload(
        donorA,
        ownGift.postedGiftId,
      );

      expect(ownAnonymous.status).toBe(200);
      expect(ownAnonymous.adminDbCalls).toEqual([]);

      const sameTenantOther = await callDonorDownload(
        otherDonorA,
        ownGift.postedGiftId,
      );

      const foreignDonor = await callDonorDownload(
        foreignDonorB,
        ownGift.postedGiftId,
      );

      const dualTenantB = await callDonorDownload(
        dualInB,
        ownGift.postedGiftId,
      );

      const unknownGift = await callDonorDownload(donorA, randomUUID());

      for (const refused of [
        sameTenantOther,
        foreignDonor,
        dualTenantB,
        unknownGift,
      ]) {
        expect(refused.status).toBe(404);
        expect(refused.json).toEqual({ error: "Receipt file not found." });
        expect(refused.adminDbCalls).toEqual([]);
      }

      const foreignStaffState = await callStaffState(
        staffB,
        ownGift.donationId,
      );

      const foreignStaffPdf = await callStaffPdf(staffB, ownGift.donationId);
      expect(foreignStaffState.status).toBe(404);
      expect(foreignStaffPdf.status).toBe(404);

      const careState = await callStaffState(
        staffAReadOnly,
        ownGift.donationId,
      );

      const carePdf = await callStaffPdf(staffAReadOnly, ownGift.donationId);
      expect(careState.status).toBe(403);
      expect(carePdf.status).toBe(403);

      await db.query("BEGIN");

      let directTableRead: Awaited<ReturnType<typeof asCaller>>;

      try {
        directTableRead = await asCaller(
          db,
          {
            user: donorA.user,
            tenant: donorA.tenant,
            assignment: donorA.assignment,
          },
          "SELECT id FROM public.gift_receipt_files LIMIT 1",
        );
      } finally {
        await db.query("ROLLBACK");
      }

      expect(directTableRead.ok).toBe(false);
      expect(directTableRead.code).toBe("42501");
    }, 120_000);

    it("Case 15: the owner sees no receipt due for a gift recorded outside Asym and cannot download it", async () => {
      const party = await createStandaloneParty(A, "Imported donor");
      const donor = await createDonorLoginForParty(A, party);
      const id = randomUUID();
      await role(db, null);
      await db.query("BEGIN");

      try {
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `INSERT INTO public.posted_gifts
             (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
              amount, currency, gift_date, recorded_outside_asym, import_batch_id,
              receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
           SELECT $1::uuid, $2, $1::uuid::text, 'import', id, $3, 1000, 'usd',
                  current_date, true, $4, 'recorded_outside_asym', 'recorded_outside_asym', 'import'
             FROM public.donors WHERE tenant_id = $2 AND party_id = $5`,
          [id, A.tenant, A.entity, randomUUID(), party],
        );
        await db.query(
          `INSERT INTO public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
           VALUES ($1, $2, $3, 'usd', 1, $4, 1000)`,
          [A.tenant, id, A.entity, A.fund],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      const states = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, donor),
        { postedGiftIds: [id] },
      );

      expect(states.get(id)).toEqual({ state: "not_due" });
      expect((await callDonorDownload(donor, id)).status).toBe(404);
      expect((await callStaffPdf(staffA, id)).status).toBe(404);
    });

    it("Cases 16, 18, 19: ineligible gifts are not due, email suppression leaves files ready, failed renders are unavailable and restricted PDFs require safe labels", async () => {
      const noEmailGift = await postOnlineGift(A, {
        lines: [{ amount: 4500 }],
      });

      await role(db, null);
      await db.query(
        "UPDATE public.donors SET do_not_email = true, email = NULL WHERE tenant_id = $1 AND id = $2",
        [A.tenant, noEmailGift.donorId],
      );

      const noEmailDonor = await createDonorLoginForParty(
        A,
        noEmailGift.partyId,
      );

      const restrictedWorker = await worker(db, A, "restricted");
      await role(db, null);
      await db.query(
        `UPDATE public.parties AS p
            SET do_not_publish = true
           FROM public.missionaries AS m
          WHERE m.id = $1 AND (p.tenant_id, p.id) = (m.tenant_id, m.party_id)`,
        [restrictedWorker],
      );

      const b1Gift = await postOnlineGift(A, {
        lines: [{ missionary: restrictedWorker, amount: 5500 }],
      });

      const b1Donor = await createDonorLoginForParty(A, b1Gift.partyId);

      const failedGift = await postOnlineGift(A, {
        lines: [{ amount: 3500 }],
      });

      const failedDonor = await createDonorLoginForParty(A, failedGift.partyId);
      await role(db, null);
      await db.query(
        `UPDATE public.gift_receipt_files AS r
            SET status = 'pending', pending_reason = 'render_failed', attempts = 3
           FROM public.gift_receipt_facts AS f
          WHERE (f.tenant_id, f.id) = (r.tenant_id, r.facts_id)
            AND f.posted_gift_id = $1`,
        [failedGift.postedGiftId],
      );

      await runWorkerForTenant(A.tenant);

      expect(
        (await callDonorDownload(noEmailDonor, noEmailGift.postedGiftId))
          .status,
      ).toBe(200);
      expect((await callStaffPdf(staffA, noEmailGift.donationId)).status).toBe(
        200,
      );

      await role(db, null);
      await db.query(
        `DELETE FROM storage.objects o USING public.gift_receipt_files r, public.gift_receipt_facts f
          WHERE (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
            AND (f.tenant_id, f.posted_gift_id) = ($1, $2)
            AND o.bucket_id = 'gift-files' AND o.name = r.storage_key`,
        [A.tenant, noEmailGift.postedGiftId],
      );

      const missing = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, noEmailDonor),
        { postedGiftIds: [noEmailGift.postedGiftId] },
      );

      expect(missing.get(noEmailGift.postedGiftId)).toEqual({
        state: "unavailable",
      });
      expect(
        (await callStaffState(staffA, noEmailGift.donationId)).json,
      ).toMatchObject({ state: "unavailable", reason: "storage_unavailable" });
      expect(
        (await callDonorDownload(noEmailDonor, noEmailGift.postedGiftId))
          .status,
      ).toBe(409);
      expect((await callStaffPdf(staffA, noEmailGift.donationId)).status).toBe(
        409,
      );

      const b1Download = await callDonorDownload(b1Donor, b1Gift.postedGiftId);
      expect(b1Download.status).toBe(200);
      const b1Staff = await callStaffPdf(staffA, b1Gift.donationId);
      expect(b1Staff.status).toBe(200);

      await role(db, null);

      const b1Key = readText(
        readRow(
          (
            await db.query(
              `SELECT r.storage_key
             FROM public.gift_receipt_files AS r
             JOIN public.gift_receipt_facts AS f
               ON (f.tenant_id, f.id) = (r.tenant_id, r.facts_id)
            WHERE f.posted_gift_id = $1`,
              [b1Gift.postedGiftId],
            )
          ).rows[0],
        ).storage_key,
      );

      const badDigest = createHash("sha256")
        .update(JSON.stringify([[1, "Leaked Name"]]))
        .digest("hex");

      await db.query(
        `UPDATE storage.objects
            SET metadata = metadata || jsonb_build_object('receiptProjection', $2::text)
          WHERE bucket_id = 'gift-files' AND name = $1`,
        [b1Key, badDigest],
      );
      bucket.metadata.set(`gift-files/${b1Key}`, {
        receiptProjection: badDigest,
      });

      const b1Withheld = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, b1Donor),
        { postedGiftIds: [b1Gift.postedGiftId] },
      );

      expect(b1Withheld.get(b1Gift.postedGiftId)).toEqual({
        state: "reissuing",
      });
      expect(
        (await callDonorDownload(b1Donor, b1Gift.postedGiftId)).status,
      ).toBe(409);
      expect(
        (await callStaffState(staffA, b1Gift.donationId)).json,
      ).toMatchObject({
        state: "pending",
        reason: "awaiting_safe_reissue",
      });

      const failedState = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, failedDonor),
        { postedGiftIds: [failedGift.postedGiftId] },
      );

      expect(failedState.get(failedGift.postedGiftId)).toEqual({
        state: "unavailable",
      });
      expect(
        (await callDonorDownload(failedDonor, failedGift.postedGiftId)).status,
      ).toBe(409);

      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = NULL WHERE id = $1",
        [A.entity],
      );

      const ineligibleGift = await postOnlineGift(A, {
        lines: [{ amount: 2500 }],
      });

      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-1122334' WHERE id = $1",
        [A.entity],
      );

      const ineligibleDonor = await createDonorLoginForParty(
        A,
        ineligibleGift.partyId,
      );

      const ineligibleMap = await loadDonorReceiptFiles(
        projectionClient(ADMIN_URL, ineligibleDonor),
        { postedGiftIds: [ineligibleGift.postedGiftId] },
      );

      expect(ineligibleMap.get(ineligibleGift.postedGiftId)).toEqual({
        state: "not_due",
      });
      expect(
        (await callDonorDownload(ineligibleDonor, ineligibleGift.postedGiftId))
          .status,
      ).toBe(404);
      expect(
        (await callStaffState(staffA, ineligibleGift.donationId)).status,
      ).toBe(404);
    }, 60_000);

    it("records each staff download in the caller's organization before the file leaves, records no donor detail, and sends nothing when the record is refused", async () => {
      const contact = {
        email: uniqueEmail("audited"),
        first: "Audited",
        last: "Giver",
      };

      const gift = await postOnlineGift(A, {
        lines: [{ amount: 4200 }],
        contact,
      });

      await runWorkerForTenant(A.tenant);

      await role(db, null);

      const facts = readRow(
        (
          await db.query(
            `SELECT id, receipt_number, facts_version
               FROM public.gift_receipt_facts
              WHERE tenant_id = $1 AND posted_gift_id = $2`,
            [A.tenant, gift.postedGiftId],
          )
        ).rows[0],
      );

      const expected = {
        tenant_id: A.tenant,
        user_id: staffA.user,
        action: "receipt_file_downloaded",
        resource_type: "receipt_file",
        resource_id: readText(facts.id),
        details: {
          contributionId: gift.donationId,
          receiptNumber: Number(readText(facts.receipt_number)),
          factsVersion: readInteger(facts.facts_version),
        },
        ip_address: null,
        user_agent: null,
      };

      const first = await callStaffPdf(staffA, gift.donationId);
      const second = await callStaffPdf(staffA, gift.donationId);
      expect(first.status).toBe(200);
      expect(first.audits).toEqual([expected]);
      expect(second.audits).toEqual([expected]);

      for (const detail of [contact.email, contact.first, contact.last]) {
        expect(JSON.stringify(first.audits)).not.toContain(detail);
      }

      expect((await callStaffPdf(staffB, gift.donationId)).status).toBe(404);
      expect((await callStaffPdf(staffAReadOnly, gift.donationId)).status).toBe(
        403,
      );

      const removed = await createStaffActor(A, "finance");
      const cancelled = bucket.cancelledKeys.length;

      beforeAudit = async () => {
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [removed.assignment],
        );
      };

      const refused = await callStaffPdf(removed, gift.donationId);
      expect(refused.status).toBe(500);
      expect(refused.bytes).toBeNull();
      expect(refused.json).toMatchObject({ error: "Internal error" });
      expect(Object.keys(readRow(refused.json))).toEqual([
        "error",
        "requestId",
      ]);
      expect(bucket.cancelledKeys).toHaveLength(cancelled + 1);
      await expect(receiptAudits(gift.donationId)).resolves.toEqual([
        expected,
        expected,
      ]);
    }, 60_000);

    it("reproves currentness after storage lookup before releasing the stream on both donor and staff download routes", async () => {
      const donorRaceGift = await postOnlineGift(A, {
        lines: [{ amount: 5000 }],
      });

      const staffRaceGift = await postOnlineGift(A, {
        lines: [{ amount: 6000 }],
      });

      const donor = await createDonorLoginForParty(A, donorRaceGift.partyId);
      await runWorkerForTenant(A.tenant);

      bucket.onNextStream(async () => {
        await applyFinancialEvent(donorRaceGift, "refund", "succeeded", 5000);
      });

      const donorRes = await callDonorDownload(
        donor,
        donorRaceGift.postedGiftId,
      );

      expect(donorRes.status).toBe(404);
      expect(donorRes.bytes).toBeNull();
      expect(bucket.cancelledKeys.length).toBeGreaterThanOrEqual(1);

      const cancelledBeforeStaff = bucket.cancelledKeys.length;
      bucket.onNextStream(async () => {
        await applyFinancialEvent(staffRaceGift, "refund", "succeeded", 2000);
      });
      const staffRes = await callStaffPdf(staffA, staffRaceGift.donationId);
      expect(staffRes.status).toBe(409);
      expect(staffRes.bytes).toBeNull();
      expect(bucket.cancelledKeys.length).toBeGreaterThan(cancelledBeforeStaff);
    }, 60_000);

    it("migration grants, catalog marks, and inline Down cleanly restore donor_own_receipt_file_states", async () => {
      const migrationPath = path.resolve("supabase/migrations", MIGRATION);
      const migrationSql = readFileSync(migrationPath, "utf-8");

      const downBody = extractInlineDown(migrationSql)
        .replace(/^BEGIN;\s*/m, "")
        .replace(/\s*COMMIT;[\s\S]*$/m, "")
        .trim();

      await role(db, null);

      const afterMarks = readRows(
        (
          await db.query(
            `SELECT n.nspname AS schema_name,
                  p.oid::regprocedure::text AS sig,
                  pg_get_userbyid(p.proowner) AS owner,
                  p.provolatile,
                  p.proparallel,
                  p.prosecdef,
                  p.proconfig,
                  p.proacl::text AS acl
             FROM pg_proc AS p
             JOIN pg_namespace AS n ON n.oid = p.pronamespace
            WHERE p.oid IN (
              'private.receipt_file_projection_proof(uuid,jsonb)'::regprocedure,
              'private.current_receipt_file_projection(uuid,uuid)'::regprocedure,
              'public.donor_own_receipt_file_states(uuid[])'::regprocedure,
              'public.donor_own_receipt_file_projections(uuid[])'::regprocedure,
              'public.donor_own_receipt_file_download(uuid)'::regprocedure,
              'public.staff_receipt_file_projection(uuid)'::regprocedure
            )
            ORDER BY 1, 2`,
          )
        ).rows,
      );

      expect(afterMarks).toHaveLength(6);

      for (const row of afterMarks) {
        const sig = readText(row.sig);
        expect(row.owner, sig).toBe("postgres");
        expect(row.provolatile, sig).toBe("s");
        expect(row.proparallel, sig).toBe("u");
        expect(row.proconfig, sig).toEqual(['search_path=""']);

        const isPublic = row.schema_name === "public";
        expect(row.prosecdef, sig).toBe(isPublic);
        expect(row.acl, sig).toBe(
          isPublic
            ? "{postgres=X/postgres,authenticated=X/postgres}"
            : "{postgres=X/postgres}",
        );
      }

      await db.query("BEGIN");

      try {
        await db.query(downBody);

        const restored = readRow(
          (
            await db.query(
              `SELECT pg_get_userbyid(proowner) AS owner, provolatile, proparallel, prosecdef,
                    proconfig, proacl::text AS acl, pg_get_functiondef(oid) AS def
               FROM pg_proc
              WHERE oid = 'public.donor_own_receipt_file_states(uuid[])'::regprocedure`,
            )
          ).rows[0],
        );

        expect(restored.owner).toBe("postgres");
        expect(restored.provolatile).toBe("s");
        expect(restored.proparallel).toBe("u");
        expect(restored.prosecdef).toBe(true);
        expect(restored.proconfig).toEqual(['search_path=""']);
        expect(restored.acl).toBe(
          "{postgres=X/postgres,authenticated=X/postgres}",
        );
        expect(restored.def).toContain("private.require_caller_donor_scope()");
        expect(restored.def).not.toContain("current_receipt_file_projection");

        const droppedCount = readRow(
          (
            await db.query(
              `SELECT count(*)::int AS n
               FROM pg_proc p
               JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE (n.nspname = 'public' AND p.proname IN (
                'donor_own_receipt_file_projections',
                'donor_own_receipt_file_download',
                'staff_receipt_file_projection'
              ))
                 OR (n.nspname = 'private' AND p.proname IN (
                'receipt_file_projection_proof',
                'current_receipt_file_projection'
              ))`,
            )
          ).rows[0],
        ).n;

        expect(droppedCount).toBe(0);
      } finally {
        await db.query("ROLLBACK");
      }
    }, 60_000);
  },
);
