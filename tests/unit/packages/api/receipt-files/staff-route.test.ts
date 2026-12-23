import type { AuthenticatedContext } from "@asym/auth/context";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { receiptFileStateSchema } from "../../../../../packages/api/src/receipt-files/staff-state";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import {
  administrator,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";
import { receiptTransport } from "../donor-portal/portal-admin-fake";
import type { ReceiptReply as RpcReply } from "../donor-portal/portal-admin-fake";

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-fixture");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  vi.stubEnv("E2E_AUTH_BYPASS", "");
});

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const DONATION = "00000000-0000-4000-8000-000000000101";
const FACTS_V1 = "00000000-0000-4000-8000-000000000301";
const FACTS_V2 = "00000000-0000-4000-8000-000000000302";
const FILE_V1 = "00000000-0000-4000-8000-000000000401";
const FILE_V2 = "00000000-0000-4000-8000-000000000402";
const SHA_V1 = "a".repeat(64);
const SHA_V2 = "b".repeat(64);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7 stored receipt");
const EMPTY_DIGEST = createHash("sha256").update("[]").digest("hex");

function staffAuth(tenantId = TENANT_A): AuthenticatedContext {
  return {
    tenantId,
    profileId: "profile_1",
    userId: "user_1",
    email: null,
    role: "admin",
    isAuthenticated: true,
    memberships: membershipsForRole("admin", tenantId),
  };
}

function readyRow(over: JsonObject = {}) {
  return {
    file_state: "ready",
    pending_reason: null,
    facts_id: FACTS_V1,
    facts_version: 1,
    receipt_number: 1042,
    file_status: "ready",
    storage_key: `${TENANT_A}/${FILE_V1}.pdf`,
    sha256: SHA_V1,
    byte_size: PDF_BYTES.byteLength,
    requires_projection_check: false,
    expected_projection_digests: [EMPTY_DIGEST],
    ...over,
  };
}

async function routes() {
  return await import("../../../../../packages/api/src/receipt-files/staff-route");
}

interface CallInput {
  contributionId: string;
  sessionReplies: RpcReply[];
  objects?: Record<string, Uint8Array>;
  metadata?: Record<string, JsonObject>;
  auditError?: { code: string; message: string };
  headers?: Record<string, string>;
}

const caller: Caller = {
  ...administrator,
  tenantId: TENANT_A,
  profileId: "profile_1",
  email: null,
  staffRole: "development",
};

async function call(input: CallInput, pdf: boolean) {
  const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();

  const { audits, storage, sessionCalls, verify } = receiptTransport({
    caller,
    fn: "staff_receipt_file_projection",
    args: { p_contribution_id: input.contributionId },
    replies: input.sessionReplies,
    objects: input.objects ?? {
      [`gift-files/${TENANT_A}/${FILE_V1}.pdf`]: PDF_BYTES,
    },
    metadata: input.metadata,
    auditError: input.auditError,
  });

  const request = new NextRequest(
    `https://admin.example.test/api/admin/contributions/${input.contributionId}/receipt-file${pdf ? "/pdf" : ""}`,
    { headers: { ...callerHeaders(caller, "caller-jwt"), ...input.headers } },
  );

  const handler = pdf ? GET_RECEIPT_FILE_PDF : GET_RECEIPT_FILE_STATE;

  const response = await handler(request, {
    params: Promise.resolve({ contributionId: input.contributionId }),
  });

  verify();

  if (!input.auditError) {
    expect(audits).toHaveLength(pdf && response.ok ? 1 : 0);
  }

  return { response, audits, storage, sessionCalls };
}

const callState = (input: CallInput) => call(input, false);
const callPdf = (input: CallInput) => call(input, true);

describe("AL-2681 RC1-7 staff receipt-file routes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("holds the receipts capability the default tenant policy names", async () => {
    const { resolveContributionCapabilities } =
      await import("../../../../../packages/api/src/admin/contribution-operations/permissions");

    expect(resolveContributionCapabilities(staffAuth())).toContain(
      "contributions.manage_receipts",
    );
  });

  it("reads state via caller-session withOperation and streams PDF with storage-only admin client and post-storage reproof", async () => {
    const state = await callState({
      contributionId: DONATION,
      sessionReplies: [{ data: [readyRow()], error: null }],
    });

    expect(state.response.status).toBe(200);
    const body: unknown = await state.response.json();
    const parsed = receiptFileStateSchema.parse(body);
    expect(parsed).toEqual(body);
    expect(parsed).toEqual({
      state: "ready",
      receiptNumber: 1042,
      factsVersion: 1,
      byteSize: PDF_BYTES.byteLength,
    });
    expect(state.storage.inspections).toEqual([]);
    expect(state.storage.downloads).toEqual([]);
    expect(state.sessionCalls).toEqual([
      {
        fn: "staff_receipt_file_projection",
        args: { p_contribution_id: DONATION },
      },
    ]);

    const pdf = await callPdf({
      contributionId: DONATION,
      sessionReplies: [{ data: [readyRow()], error: null }],
    });

    expect(pdf.response.status).toBe(200);
    expect(pdf.response.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.response.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042.pdf"',
    );
    expect(pdf.response.headers.get("content-length")).toBe(
      String(PDF_BYTES.byteLength),
    );
    expect(pdf.response.headers.get("cache-control")).toBe("private, no-store");
    expect(pdf.response.headers.get("location")).toBeNull();
    expect(pdf.response.headers.get("etag")).toBe(`"${SHA_V1}"`);
    expect(pdf.response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await pdf.response.arrayBuffer())).toEqual(PDF_BYTES);
    expect(pdf.storage.adminDbCalls).toEqual([]);
    expect(pdf.storage.downloads).toEqual([
      `gift-files/${TENANT_A}/${FILE_V1}.pdf`,
    ]);
    expect(pdf.sessionCalls).toEqual([
      ...state.sessionCalls,
      ...state.sessionCalls,
    ]);
  });

  it("exposes unavailable inconsistent/missing_facts as state unavailable and refuses PDF with 409", async () => {
    for (const reason of ["inconsistent", "missing_facts"] as const) {
      const reply: RpcReply = {
        data: [
          readyRow({
            file_state: "unavailable",
            pending_reason: reason,
            file_status: null,
            storage_key: null,
            sha256: null,
            byte_size: null,
          }),
        ],
        error: null,
      };

      const state = await callState({
        contributionId: DONATION,
        sessionReplies: [reply],
      });

      expect(state.response.status).toBe(200);
      expect(receiptFileStateSchema.parse(await state.response.json())).toEqual(
        {
          state: "unavailable",
          reason,
          receiptNumber: 1042,
          factsVersion: 1,
        },
      );

      const pdf = await callPdf({
        contributionId: DONATION,
        sessionReplies: [reply],
      });

      expect(pdf.response.status).toBe(409);
      await expect(pdf.response.json()).resolves.toMatchObject({
        code: reason,
        error: "Needs review · receipt facts disagree.",
      });
      expect(pdf.storage.inspections).toEqual([]);
      expect(pdf.storage.downloads).toEqual([]);
    }
  });

  it.each([
    "awaiting_answer",
    "awaiting_safe_reissue",
    "renderer_not_configured",
    "render_failed",
    "template_unknown",
  ] as const)(
    "states and refuses a file withheld or pending for %s",
    async (reason) => {
      vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "false");

      const reply: RpcReply = {
        data: [
          readyRow({
            file_state:
              reason === "awaiting_safe_reissue" ? "reissuing" : "unavailable",
            pending_reason: reason,
            file_status: "pending",
            storage_key: null,
            sha256: null,
            byte_size: null,
          }),
        ],
        error: null,
      };

      const state = await callState({
        contributionId: DONATION,
        sessionReplies: [reply],
      });

      expect(state.response.status).toBe(200);
      await expect(state.response.json()).resolves.toEqual({
        state: "pending",
        reason,
        receiptNumber: 1042,
        factsVersion: 1,
      });

      const pdf = await callPdf({
        contributionId: DONATION,
        sessionReplies: [reply],
      });

      expect(pdf.response.status).toBe(409);

      const errors = {
        awaiting_answer:
          "The receipt waits until staff say what the donor received.",
        awaiting_safe_reissue:
          "The receipt is waiting for a safe replacement PDF.",
        renderer_not_configured:
          "The receipt file is not made: PDF rendering is not turned on.",
        render_failed:
          "The receipt file is not made: rendering failed three times.",
        template_unknown:
          "The receipt file is not made: its template version is not known.",
      };

      await expect(pdf.response.json()).resolves.toMatchObject({
        code: reason,
        error: errors[reason],
      });
      expect(pdf.storage.inspections).toEqual([]);
      expect(pdf.storage.downloads).toEqual([]);
    },
  );

  it("maps SQL 42501 capability refusal to 403 and empty/malformed results to uniform 404", async () => {
    const forbiddenState = await callState({
      contributionId: DONATION,
      sessionReplies: [
        {
          data: null,
          error: {
            code: "42501",
            message: "Forbidden: requires contributions.manage_receipts",
          },
        },
      ],
    });

    expect(forbiddenState.response.status).toBe(403);

    const forbiddenPdf = await callPdf({
      contributionId: DONATION,
      sessionReplies: [
        {
          data: null,
          error: {
            code: "42501",
            message: "Forbidden: requires contributions.manage_receipts",
          },
        },
      ],
    });

    expect(forbiddenPdf.response.status).toBe(403);
    expect(forbiddenPdf.storage.inspections).toEqual([]);
    expect(forbiddenPdf.storage.downloads).toEqual([]);

    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );

    const missing = await callState({
      contributionId: DONATION,
      sessionReplies: [{ data: [], error: null }],
    });

    const malformed = await callState({
      contributionId: "1 or 1=1",
      sessionReplies: [{ data: [readyRow()], error: null }],
    });

    expect(missing.response.status).toBe(404);
    expect(malformed.response.status).toBe(404);
    expect(malformed.sessionCalls).toEqual([]);
    await expect(missing.response.json()).resolves.toEqual(
      await malformed.response.json(),
    );
  });

  it("records who downloaded which receipt, in whose organization, before the file is sent, and nothing of its content", async () => {
    const { audits, response } = await callPdf({
      contributionId: DONATION,
      sessionReplies: [
        {
          data: [readyRow({ facts_id: FACTS_V2, facts_version: 2 })],
          error: null,
        },
      ],
      headers: { "user-agent": "receipt-test" },
    });

    expect(audits).toEqual([
      {
        p_membership_id: caller.assignmentId,
        p_actor_user_id: caller.userId,
        p_action: "receipt_file_downloaded",
        p_resource_type: "receipt_file",
        p_resource_id: FACTS_V2,
        p_details: {
          contributionId: DONATION,
          receiptNumber: 1042,
          factsVersion: 2,
        },
        p_ip_address: null,
        p_user_agent: "receipt-test",
      },
    ]);
    expect(response.status).toBe(200);
  });

  it("sends no byte and cancels the opened file when the download cannot be recorded", async () => {
    const { audits, response, storage } = await callPdf({
      contributionId: DONATION,
      sessionReplies: [{ data: [readyRow()], error: null }],
      auditError: { code: "42501", message: "private database detail" },
    });

    expect(audits).toHaveLength(1);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-disposition")).toBeNull();
    const body = await response.text();
    expect(body).toMatch(
      /^\{"error":"Internal error","requestId":"[\da-f-]+"\}$/,
    );
    expect(storage.cancelled).toEqual([
      `gift-files/${TENANT_A}/${FILE_V1}.pdf`,
    ]);
  });

  it("cancels the opened stream when post-storage reproof sees withdrawal or a newer facts version", async () => {
    const withdrawn = await callPdf({
      contributionId: DONATION,
      sessionReplies: [
        { data: [readyRow()], error: null },
        { data: [], error: null },
      ],
    });

    expect(withdrawn.response.status).toBe(404);
    expect(withdrawn.storage.cancelled).toEqual([
      `gift-files/${TENANT_A}/${FILE_V1}.pdf`,
    ]);

    const superseded = await callPdf({
      contributionId: DONATION,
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
    expect(superseded.storage.cancelled).toEqual([
      `gift-files/${TENANT_A}/${FILE_V1}.pdf`,
    ]);
  });

  it("(note 2) the waiting reason: with rendering off, a missing row, a lease or a file awaiting its render read renderer_not_configured; with it on, they and a held file await the render; a parked file keeps its reason", async () => {
    const { receiptFileWaitingReason } = await routes();

    const rows = [
      null,
      { status: "rendering", pending_reason: null },
      { status: "pending", pending_reason: "awaiting_render" },
      { status: "pending", pending_reason: "renderer_not_configured" },
      { status: "pending", pending_reason: "render_failed" },
      { status: "pending", pending_reason: "template_unknown" },
    ];

    expect(rows.map((row) => receiptFileWaitingReason(row, false))).toEqual([
      "renderer_not_configured",
      "renderer_not_configured",
      "renderer_not_configured",
      "renderer_not_configured",
      "render_failed",
      "template_unknown",
    ]);
    expect(rows.map((row) => receiptFileWaitingReason(row, true))).toEqual([
      "awaiting_render",
      "awaiting_render",
      "awaiting_render",
      "awaiting_render",
      "render_failed",
      "template_unknown",
    ]);
  });

  it.each([null, "rendering", "pending"])(
    "refuses the current v2 file with status %s when rendering is off without falling back to v1",
    async (status) => {
      vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "");

      const input = {
        contributionId: DONATION,
        sessionReplies: [
          {
            data: [
              readyRow({
                file_state: "pending",
                file_status: status,
                facts_id: FACTS_V2,
                facts_version: 2,
                storage_key: null,
                sha256: null,
                byte_size: null,
              }),
            ],
            error: null,
          },
        ],
      };

      const state = await callState(input);
      expect(state.response.status).toBe(200);
      await expect(state.response.json()).resolves.toEqual({
        state: "pending",
        reason: "renderer_not_configured",
        receiptNumber: 1042,
        factsVersion: 2,
      });
      const pdf = await callPdf(input);
      expect(pdf.response.status).toBe(409);
      await expect(pdf.response.json()).resolves.toMatchObject({
        code: "renderer_not_configured",
      });
      expect(pdf.storage.inspections).toEqual([]);
      expect(pdf.storage.inspections).toEqual([]);
      expect(pdf.storage.downloads).toEqual([]);
    },
  );

  it.each([undefined, "Former worker", "Project"])(
    "checks a protected worker projection against the printed alias %s",
    async (alias) => {
      const digest = (name: string) =>
        createHash("sha256")
          .update(JSON.stringify([[1, name]]))
          .digest("hex");

      const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

      const input = {
        contributionId: DONATION,
        sessionReplies: [
          {
            data: [
              readyRow({
                requires_projection_check: true,
                expected_projection_digests: [digest("Project")],
              }),
            ],
            error: null,
          },
        ],
        metadata: {
          [key]:
            alias === undefined ? {} : { receiptProjection: digest(alias) },
        },
      };

      const pdf = await callPdf(input);
      const permitted = alias === "Project";
      expect(pdf.response.status).toBe(permitted ? 200 : 409);
      expect(pdf.storage.downloads).toEqual(permitted ? [key] : []);

      const withdrawn = await callPdf({
        ...input,
        sessionReplies: [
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

      expect(withdrawn.response.status).toBe(409);
      await expect(withdrawn.response.json()).resolves.toMatchObject({
        code: "awaiting_safe_reissue",
      });
      expect(withdrawn.storage.downloads).toEqual([]);
    },
  );

  it("returns the same refusal for an unknown or malformed PDF and never reads Storage", async () => {
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );
    const replies = [{ data: [], error: null }];

    const missing = await callPdf({
      contributionId: DONATION,
      sessionReplies: replies,
    });

    const malformed = await callPdf({
      contributionId: "not-a-uuid",
      sessionReplies: replies,
    });

    expect(missing.response.status).toBe(404);
    expect(malformed.response.status).toBe(404);
    expect(malformed.sessionCalls).toEqual([]);
    expect(missing.storage.inspections).toEqual([]);
    expect(malformed.storage.inspections).toEqual([]);
    await expect(missing.response.json()).resolves.toEqual(
      await malformed.response.json(),
    );
  });

  it("pins the route source: state uses withOperation, PDF uses caller-session RPC + storage-only admin client, and app routes re-export only", () => {
    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/receipt-files/staff-route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).toContain(
      "export const GET_RECEIPT_FILE_STATE = withOperation(",
    );
    expect(source).toContain(
      "export const GET_RECEIPT_FILE_PDF = withPlatformOperation(",
    );
    expect(source).toContain('"staff_receipt_file_projection"');
    expect(source).toContain('capability: "admin.gifts.manage"');
    expect(source).not.toMatch(/supabaseAdmin\.from\(/);
    expect(source).not.toMatch(/supabaseAdmin\.rpc\(/);
    expect(source).not.toMatch(/\.(insert|update|upsert|delete|upload)\(/);
    expect(source).not.toMatch(/searchParams|request\.headers|\.json\(\)/);

    for (const [path, name] of [
      [
        "apps/admin/app/api/admin/contributions/[contributionId]/receipt-file/route.ts",
        "GET_RECEIPT_FILE_STATE",
      ],
      [
        "apps/admin/app/api/admin/contributions/[contributionId]/receipt-file/pdf/route.ts",
        "GET_RECEIPT_FILE_PDF",
      ],
    ] as const) {
      const appRoute = readFileSync(
        new URL(`../../../../../${path}`, import.meta.url),
        "utf-8",
      );

      expect(appRoute.trim()).toBe(
        `export { ${name} as GET } from "@asym/api/receipt-files/staff-route";`,
      );
    }
  });
});
