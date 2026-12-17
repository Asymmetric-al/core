import {
  administrator,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";
import { z } from "zod";
import { AuthClient } from "@supabase/supabase-js";
import { receiptRequests } from "./receipt-requests";
import type { JsonObject } from "@asym/database/types";
import { receiptTransport } from "../donor-portal/portal-admin-fake";
import type { ReceiptReply as RpcReply } from "../donor-portal/portal-admin-fake";

import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "@asym/auth/e2e-auth";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const GIFT = "00000000-0000-4000-8000-000000000201";
const FACTS_V1 = "00000000-0000-4000-8000-000000000301";
const FACTS_V2 = "00000000-0000-4000-8000-000000000302";
const FILE_V1 = "00000000-0000-4000-8000-000000000401";
const FILE_V2 = "00000000-0000-4000-8000-000000000402";
const SHA_V1 = "a".repeat(64);
const SHA_V2 = "b".repeat(64);
const PDF_V1 = new TextEncoder().encode("%PDF-1.7 donor receipt v1");
const PDF_V2 = new TextEncoder().encode("%PDF-1.7 donor receipt v2");
const EMPTY_DIGEST = createHash("sha256").update("[]").digest("hex");

const adminAuth = z.object({
  headers: z.object({ apikey: z.literal("receipt-fixture") }),
});

receiptRequests();

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-fixture");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  vi.stubEnv("E2E_AUTH_BYPASS", "");
});

function readyRow(over: JsonObject = {}) {
  return {
    file_state: "ready",
    pending_reason: null,
    facts_id: FACTS_V1,
    facts_version: 1,
    receipt_number: 1042,
    storage_key: `${TENANT_A}/${FILE_V1}.pdf`,
    sha256: SHA_V1,
    byte_size: PDF_V1.byteLength,
    requires_projection_check: false,
    expected_projection_digests: [EMPTY_DIGEST],
    ...over,
  };
}

async function route() {
  return await import("../../../../../packages/api/src/receipt-files/donor-route");
}

function keyOf(fileId: string, tenantId = TENANT_A) {
  return `gift-files/${tenantId}/${fileId}.pdf`;
}

function donorAuth(role: "donor" | "staff" | "missionary" = "donor"): Caller {
  return {
    ...administrator,
    tenantId: TENANT_A,
    role,
    staffRole: role === "staff" ? "finance" : null,
    isTenantAdmin: false,
  };
}

async function runDownload(input: {
  giftId?: string;
  auth?: Caller | { isAuthenticated: false };
  additionalDonor?: boolean;
  sessionReplies?: RpcReply[];
  objects?: Record<string, Uint8Array>;
  metadata?: Record<string, JsonObject>;
  hasSession?: boolean;
  adminClientNull?: boolean;
  missingOnDownload?: boolean;
  url?: string;
}) {
  const auth = input.auth ?? donorAuth();
  const anonymous = "isAuthenticated" in auth;
  const caller = anonymous ? donorAuth() : auth;
  const giftId = input.giftId ?? GIFT;

  if (input.adminClientNull === true) {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    vi.resetModules();
  }

  const clients = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
  const firstClient = clients.mock.calls.length;
  const { GET_DONOR_RECEIPT_FILE } = await route();

  const { storage, sessionCalls, verify } = receiptTransport({
    caller,
    additionalDonor: input.additionalDonor,
    fn: "donor_own_receipt_file_download",
    args: { p_posted_gift_id: giftId },
    replies: input.sessionReplies ?? [{ data: [readyRow()], error: null }],
    objects: input.objects ?? { [keyOf(FILE_V1)]: PDF_V1 },
    metadata: input.metadata,
  });

  if (input.missingOnDownload === true) {
    const send = globalThis.fetch;

    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const previousDownloads = storage.downloads.length;
      const response = await send(...args);

      if (storage.downloads.length > previousDownloads) {
        return Response.json(
          { statusCode: "404", message: "Not found" },
          { status: 404 },
        );
      }

      return response;
    });
  }

  const headers = new Headers(
    anonymous ? {} : callerHeaders(caller, "caller-jwt"),
  );

  if (input.hasSession === false) {
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("E2E_AUTH_SECRET", "offline-receipt-test-secret");

    const value = await createE2EAuthCookieValue({
      userId: caller.userId,
      profileId: caller.profileId,
      tenantId: TENANT_A,
      role: "donor",
      memberships: [
        {
          id: caller.assignmentId,
          tenantId: TENANT_A,
          role: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
      ],
    });

    headers.delete("authorization");
    headers.set("cookie", `${E2E_AUTH_COOKIE_NAMES.donor}=${value}`);
  }

  const response = await GET_DONOR_RECEIPT_FILE(
    new NextRequest(
      input.url ?? `http://localhost:3000/api/donor/receipt-files/${giftId}`,
      { headers },
    ),
    { params: Promise.resolve({ postedGiftId: giftId }) },
  );

  verify();

  const adminCreated = clients.mock.contexts
    .slice(firstClient)
    .some((client) => adminAuth.safeParse(client).success);

  return { response, storage, sessionCalls, adminCreated };
}

describe("AL-2681 RC1-7 donor receipt-file route", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("refuses the former owner and never falls back to version one while the new owner's file is pending", async () => {
    const formerOwner = await runDownload({
      auth: {
        ...donorAuth(),
        userId: "30000000-0000-4000-8000-000000000002",
        profileId: "40000000-0000-4000-8000-000000000002",
        assignmentId: "20000000-0000-4000-8000-000000000002",
      },
      sessionReplies: [{ data: [], error: null }],
    });

    expect(formerOwner.response.status).toBe(404);
    await expect(formerOwner.response.json()).resolves.toEqual({
      error: "Receipt file not found.",
    });
    expect(formerOwner.sessionCalls).toHaveLength(1);
    expect(formerOwner.storage.inspections).toEqual([]);
    expect(formerOwner.storage.downloads).toEqual([]);
    expect(formerOwner.adminCreated).toBe(false);

    const pending = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              facts_id: FACTS_V2,
              facts_version: 2,
              file_state: "pending",
              storage_key: null,
              sha256: null,
              byte_size: null,
            }),
          ],
          error: null,
        },
      ],
    });

    expect(pending.response.status).toBe(409);
    await expect(pending.response.json()).resolves.toMatchObject({
      code: "receipt_file_not_ready",
    });
    expect(pending.sessionCalls).toHaveLength(1);
    expect(pending.storage.inspections).toEqual([]);
    expect(pending.storage.downloads).toEqual([]);
    expect(pending.adminCreated).toBe(false);
  });

  it("downloads the donor's ready PDF via caller-session RPC and reproves currentness before streaming, with zero service-role DB access", async () => {
    const ready = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              facts_id: FACTS_V2,
              facts_version: 2,
              storage_key: `${TENANT_A}/${FILE_V2}.pdf`,
              sha256: SHA_V2,
              byte_size: PDF_V2.byteLength,
            }),
          ],
          error: null,
        },
      ],
      objects: { [keyOf(FILE_V2)]: PDF_V2 },
    });

    const { response, storage, sessionCalls } = ready;

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042-v2.pdf"',
    );
    expect(response.headers.get("content-length")).toBe(
      String(PDF_V2.byteLength),
    );
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("etag")).toBe(`"${SHA_V2}"`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF_V2);
    expect(ready.adminCreated).toBe(true);
    expect(storage.inspections).toEqual([keyOf(FILE_V2)]);
    expect(storage.downloads).toEqual([keyOf(FILE_V2)]);
    expect(storage.adminDbCalls).toEqual([]);
    expect(sessionCalls).toEqual([
      {
        fn: "donor_own_receipt_file_download",
        args: { p_posted_gift_id: GIFT },
      },
      {
        fn: "donor_own_receipt_file_download",
        args: { p_posted_gift_id: GIFT },
      },
    ]);
  });

  it("limits both directions of a cross-tenant request to the caller's own assignment", async () => {
    const secondTenant = "00000000-0000-4000-8000-00000000000b";
    const secondGift = "00000000-0000-4000-8000-000000000202";

    for (const { tenantId, giftId } of [
      { tenantId: TENANT_A, giftId: secondGift },
      { tenantId: secondTenant, giftId: GIFT },
    ]) {
      const { response, storage, sessionCalls } = await runDownload({
        auth: { ...donorAuth(), tenantId },
        giftId,
        sessionReplies: [{ data: [], error: null }],
      });

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({
        error: "Receipt file not found.",
      });
      expect(sessionCalls).toEqual([
        {
          fn: "donor_own_receipt_file_download",
          args: { p_posted_gift_id: giftId },
        },
      ]);
      expect(storage.inspections).toEqual([]);
      expect(storage.downloads).toEqual([]);
    }
  });

  it("answers uniform 404 for malformed IDs, non-donor sessions, unowned/withdrawn gifts, and 21000/42501 RPC refusals", async () => {
    const beforeRpc = [
      await runDownload({ giftId: "not-a-uuid" }),
      await runDownload({ auth: donorAuth("staff") }),
      await runDownload({ auth: donorAuth("missionary") }),
    ];

    const afterRpc = [
      await runDownload({ sessionReplies: [{ data: [], error: null }] }),
      await runDownload({
        sessionReplies: [
          { data: null, error: { code: "21000", message: "multiple" } },
        ],
      }),
      await runDownload({
        sessionReplies: [
          { data: null, error: { code: "42501", message: "denied" } },
        ],
      }),
    ];

    for (const entry of beforeRpc) {
      expect(entry.sessionCalls).toEqual([]);
    }

    for (const entry of afterRpc) {
      expect(entry.sessionCalls).toHaveLength(1);
    }

    const bodies = new Set<string>();

    for (const c of [...beforeRpc, ...afterRpc]) {
      expect(c.adminCreated).toBe(false);
      expect(c.response.status).toBe(404);
      bodies.add(JSON.stringify(await c.response.json()));
      expect(c.storage.inspections).toEqual([]);
      expect(c.storage.downloads).toEqual([]);
      expect(c.storage.adminDbCalls).toEqual([]);
    }

    expect([...bodies]).toEqual([
      JSON.stringify({ error: "Receipt file not found." }),
    ]);
  });

  it("refuses a staff assignment even when the login also has a donor assignment", async () => {
    const refusal = await runDownload({
      auth: donorAuth("staff"),
      additionalDonor: true,
    });

    const { response, storage, sessionCalls } = refusal;
    expect(refusal.adminCreated).toBe(false);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "Receipt file not found.",
    });
    expect(storage.inspections).toEqual([]);
    expect(storage.downloads).toEqual([]);
    expect(sessionCalls).toEqual([]);
  });

  it("never calls RPC or storage for a malformed ID or unauthenticated request", async () => {
    const badId = await runDownload({ giftId: "1 or 1=1" });
    expect(badId.adminCreated).toBe(false);
    expect(badId.response.status).toBe(404);
    expect(badId.sessionCalls).toEqual([]);
    expect(badId.storage.inspections).toEqual([]);
    expect(badId.storage.downloads).toEqual([]);

    const anon = await runDownload({ auth: { isAuthenticated: false } });
    expect(anon.adminCreated).toBe(false);
    expect(anon.response.status).toBe(401);
    expect(anon.sessionCalls).toEqual([]);
    expect(anon.storage.inspections).toEqual([]);
    expect(anon.storage.downloads).toEqual([]);

    const noSession = await runDownload({ hasSession: false });
    expect(noSession.response.status).toBe(401);
    await expect(noSession.response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(noSession.sessionCalls).toEqual([]);
    expect(noSession.storage.inspections).toEqual([]);
    expect(noSession.storage.downloads).toEqual([]);
    expect(noSession.adminCreated).toBe(false);
  });

  it("maps pending, reissuing, and unavailable states to distinct 409 codes before touching storage", async () => {
    const pending = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              file_state: "pending",
              storage_key: null,
              sha256: null,
              byte_size: null,
            }),
          ],
          error: null,
        },
      ],
    });

    expect(pending.adminCreated).toBe(false);
    expect(pending.sessionCalls).toHaveLength(1);
    expect(pending.response.status).toBe(409);
    await expect(pending.response.json()).resolves.toEqual({
      error: "The receipt file is not ready yet.",
      code: "receipt_file_not_ready",
    });
    expect(pending.storage.inspections).toEqual([]);
    expect(pending.storage.downloads).toEqual([]);

    const reissuing = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              file_state: "reissuing",
              storage_key: null,
              sha256: null,
              byte_size: null,
            }),
          ],
          error: null,
        },
      ],
    });

    expect(reissuing.adminCreated).toBe(false);
    expect(reissuing.sessionCalls).toHaveLength(1);
    expect(reissuing.response.status).toBe(409);
    await expect(reissuing.response.json()).resolves.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
    expect(reissuing.storage.inspections).toEqual([]);
    expect(reissuing.storage.downloads).toEqual([]);

    const unavailable = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              file_state: "unavailable",
              pending_reason: "inconsistent",
              storage_key: null,
              sha256: null,
              byte_size: null,
            }),
          ],
          error: null,
        },
      ],
    });

    expect(unavailable.adminCreated).toBe(false);
    expect(unavailable.sessionCalls).toHaveLength(1);
    expect(unavailable.response.status).toBe(409);
    await expect(unavailable.response.json()).resolves.toMatchObject({
      code: "receipt_file_unavailable",
    });
    expect(unavailable.storage.inspections).toEqual([]);
    expect(unavailable.storage.downloads).toEqual([]);
  });

  it("withholds when storage metadata lacks a required receiptProjection or mismatches expected digests", async () => {
    const missingMeta = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              requires_projection_check: true,
              expected_projection_digests: ["expected-digest"],
            }),
          ],
          error: null,
        },
      ],
      metadata: { [keyOf(FILE_V1)]: {} },
    });

    expect(missingMeta.response.status).toBe(409);
    expect(missingMeta.storage.downloads).toEqual([]);

    const wrongMeta = await runDownload({
      sessionReplies: [
        {
          data: [
            readyRow({
              requires_projection_check: true,
              expected_projection_digests: ["expected-digest"],
            }),
          ],
          error: null,
        },
      ],
      metadata: {
        [keyOf(FILE_V1)]: { receiptProjection: "stale-worker-digest" },
      },
    });

    expect(wrongMeta.response.status).toBe(409);
    expect(wrongMeta.storage.downloads).toEqual([]);
  });

  it("cancels the opened stream and refuses when post-storage reproof detects withdrawal or supersession", async () => {
    const withdrawn = await runDownload({
      sessionReplies: [
        { data: [readyRow()], error: null },
        { data: [], error: null },
      ],
    });

    expect(withdrawn.response.status).toBe(404);
    expect(withdrawn.storage.cancelled).toEqual([keyOf(FILE_V1)]);

    const superseded = await runDownload({
      sessionReplies: [
        { data: [readyRow()], error: null },
        {
          data: [
            readyRow({
              facts_id: FACTS_V2,
              facts_version: 2,
              storage_key: `${TENANT_A}/${FILE_V2}.pdf`,
              sha256: SHA_V2,
            }),
          ],
          error: null,
        },
      ],
    });

    expect(superseded.response.status).toBe(409);
    expect(superseded.storage.cancelled).toEqual([keyOf(FILE_V1)]);
  });

  it("reports an unexpected RPC failure before storage or during reproof and cancels any open stream", async () => {
    const failure = {
      data: null,
      error: { code: "XX000", message: "internal" },
    };

    const initial = await runDownload({ sessionReplies: [failure] });
    expect(initial.response.status).toBe(500);
    await expect(initial.response.json()).resolves.toEqual({
      error: "Internal error",
    });
    expect(initial.sessionCalls).toHaveLength(1);
    expect(initial.adminCreated).toBe(false);
    expect(initial.storage.inspections).toEqual([]);
    expect(initial.storage.downloads).toEqual([]);

    const reproof = await runDownload({
      sessionReplies: [{ data: [readyRow()], error: null }, failure],
    });

    expect(reproof.response.status).toBe(500);
    await expect(reproof.response.json()).resolves.toEqual({
      error: "Internal error",
    });
    expect(reproof.sessionCalls).toHaveLength(2);
    expect(reproof.storage.cancelled).toEqual([keyOf(FILE_V1)]);
  });

  it("answers 500 when the stored object is missing and 503 when the storage client is unavailable", async () => {
    const missing = await runDownload({ objects: {} });
    expect(missing.response.status).toBe(500);
    expect(missing.storage.inspections).toEqual([keyOf(FILE_V1)]);
    expect(missing.storage.downloads).toEqual([]);

    const gone = await runDownload({ missingOnDownload: true });
    expect(gone.response.status).toBe(500);
    await expect(gone.response.json()).resolves.toEqual({
      error: "Internal error",
    });
    expect(gone.sessionCalls).toHaveLength(1);
    expect(gone.storage.inspections).toEqual([keyOf(FILE_V1)]);
    expect(gone.storage.downloads).toEqual([keyOf(FILE_V1)]);

    const unavailable = await runDownload({ adminClientNull: true });
    expect(unavailable.response.status).toBe(503);
    expect(unavailable.storage.inspections).toEqual([]);
    expect(unavailable.storage.downloads).toEqual([]);
  });

  it("streams version one for the caller and ignores donor, tenant and gift query parameters", async () => {
    const { response, storage, sessionCalls } = await runDownload({
      url: `https://donor.example.test/api/donor/receipt-files/${GIFT}?tenant_id=other&donor_id=other&posted_gift_id=other`,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042.pdf"',
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-length")).toBe(
      String(PDF_V1.byteLength),
    );
    expect(response.headers.get("etag")).toBe(`"${SHA_V1}"`);
    expect(response.headers.get("location")).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF_V1);
    expect(storage.downloads).toEqual([keyOf(FILE_V1)]);
    expect(sessionCalls).toHaveLength(2);
  });

  it.each([
    ["awaiting_render", "pending", "receipt_file_not_ready"],
    ["renderer_not_configured", "unavailable", "receipt_file_unavailable"],
    ["render_failed", "unavailable", "receipt_file_unavailable"],
    ["template_unknown", "unavailable", "receipt_file_unavailable"],
    [null, "pending", "receipt_file_not_ready"],
  ])(
    "refuses an unready projection (%s, %s) before Storage",
    async (reason, state, code) => {
      const { response, storage } = await runDownload({
        sessionReplies: [
          {
            data: [
              readyRow({
                pending_reason: reason,
                file_state: state,
                storage_key: null,
                sha256: null,
                byte_size: null,
              }),
            ],
            error: null,
          },
        ],
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        code,
        error:
          state === "pending"
            ? "The receipt file is not ready yet."
            : "The receipt file is unavailable. Contact the organization.",
      });
      expect(storage.inspections).toEqual([]);
      expect(storage.downloads).toEqual([]);
    },
  );

  it("cancels a previously permitted worker PDF when publication changes during download", async () => {
    const printed = createHash("sha256")
      .update(JSON.stringify([[1, "Old alias"]]))
      .digest("hex");

    const { response, storage } = await runDownload({
      metadata: { [keyOf(FILE_V1)]: { receiptProjection: printed } },
      sessionReplies: [
        {
          data: [
            readyRow({
              requires_projection_check: true,
              expected_projection_digests: [printed],
            }),
          ],
          error: null,
        },
        {
          data: [
            readyRow({
              requires_projection_check: true,
              expected_projection_digests: [],
            }),
          ],
          error: null,
        },
      ],
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
    expect(storage.cancelled).toEqual([keyOf(FILE_V1)]);
  });

  it("pins the route source: caller-session RPC only, no direct table reads, no writes, and re-export only in the app route", () => {
    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/receipt-files/donor-route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).toContain(
      'sessionClient.rpc(\n    "donor_own_receipt_file_download"',
    );
    expect(source).not.toMatch(/supabaseAdmin\.from\(/);
    expect(source).not.toMatch(/supabaseAdmin\.rpc\(/);
    expect(source).not.toMatch(/\.(insert|update|upsert|delete|upload)\(/);
    expect(source).not.toMatch(
      /searchParams|request\.headers|request\.nextUrl|\.json\(\)|\.formData\(|\.text\(\)/,
    );

    const appRoute = readFileSync(
      new URL(
        "../../../../../apps/donor/app/api/donor/receipt-files/[postedGiftId]/route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(appRoute.trim()).toBe(
      'export { GET_DONOR_RECEIPT_FILE as GET } from "@asym/api/receipt-files/donor-route";',
    );
  });
});
