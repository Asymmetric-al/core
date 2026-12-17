import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { receiptFileStateSchema } from "../../../../../packages/api/src/receipt-files/staff-state";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

const h = vi.hoisted(() => ({
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(() => true),
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: (handler: unknown) => handler,
}));

vi.mock(
  import("../../../../../packages/api/src/shared/request-session-client"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    createRequestSessionClient: h.createRequestSessionClient,
    requestCarriesSupabaseSession: h.requestCarriesSupabaseSession,
  }),
);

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

function staffAuth(tenantId = TENANT_A) {
  return {
    tenantId,
    profileId: "profile_1",
    userId: "user_1",
    role: "admin",
    assignment: {
      tenantId,
      assignmentId: "assignment_1",
      role: "staff" as const,
      staffRole: "finance" as const,
      isTenantAdmin: true,
    },
    isAuthenticated: true as const,
    memberships: membershipsForRole("admin", tenantId),
  };
}

type RpcReply = {
  data: unknown;
  error: { code?: string; message?: string } | null;
};

function readyRow(
  over: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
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

function fakeStorage(input: {
  objects?: Record<string, Uint8Array>;
  metadata?: Record<string, Record<string, unknown>>;
}) {
  const adminDbCalls: string[] = [];
  const downloads: string[] = [];
  const cancelled: string[] = [];

  return {
    adminDbCalls,
    downloads,
    cancelled,
    from(table: string) {
      adminDbCalls.push(`from:${table}`);
      throw new Error(`admin client must not read table ${table}`);
    },
    rpc(fn: string) {
      adminDbCalls.push(`rpc:${fn}`);
      throw new Error(`admin client must not call rpc ${fn}`);
    },
    storage: {
      from(bucket: string) {
        return {
          info: async (key: string) => {
            const full = `${bucket}/${key}`;

            if (!input.objects?.[full]) {
              return {
                data: null,
                error: { statusCode: "404", message: "Not found" },
              };
            }

            return {
              data: { metadata: input.metadata?.[full] ?? {} },
              error: null,
            };
          },
          download(key: string) {
            return {
              asStream: async () => {
                const full = `${bucket}/${key}`;
                downloads.push(full);
                const bytes = input.objects?.[full];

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
                    cancelled.push(full);
                  },
                });

                return { data: stream, error: null };
              },
            };
          },
        };
      },
    },
  };
}

async function routes() {
  return await import("../../../../../packages/api/src/receipt-files/staff-route");
}

async function callState(input: {
  contributionId: string;
  sessionReplies: RpcReply[];
}) {
  const { GET_RECEIPT_FILE_STATE } = await routes();
  const replies = [...input.sessionReplies];
  const sessionCalls: { fn: string; args: unknown }[] = [];

  const sessionClient = {
    rpc: async (fn: string, args: unknown) => {
      sessionCalls.push({ fn, args });

      return replies.length > 1 ? replies.shift()! : replies[0]!;
    },
  };

  const run = GET_RECEIPT_FILE_STATE as unknown as (context: {
    sessionClient: unknown;
    auth: unknown;
    requestId: string;
    routeContext: { params: Promise<Record<string, string>> };
  }) => Promise<Response>;

  const response = await run({
    sessionClient,
    auth: staffAuth(),
    requestId: "req_state",
    routeContext: {
      params: Promise.resolve({ contributionId: input.contributionId }),
    },
  });

  return { response, sessionCalls };
}

async function callPdf(input: {
  contributionId: string;
  sessionReplies: RpcReply[];
  objects?: Record<string, Uint8Array>;
  metadata?: Record<string, Record<string, unknown>>;
  hasSession?: boolean;
}) {
  const { GET_RECEIPT_FILE_PDF } = await routes();
  const replies = [...input.sessionReplies];
  const sessionCalls: { fn: string; args: unknown }[] = [];

  const sessionClient = {
    rpc: async (fn: string, args: unknown) => {
      sessionCalls.push({ fn, args });

      return replies.length > 1 ? replies.shift()! : replies[0]!;
    },
  };

  const storage = fakeStorage({
    objects: input.objects ?? {
      [`gift-files/${TENANT_A}/${FILE_V1}.pdf`]: PDF_BYTES,
    },
    metadata: input.metadata,
  });

  h.requestCarriesSupabaseSession.mockReturnValue(input.hasSession ?? true);
  h.createRequestSessionClient.mockResolvedValue(sessionClient);

  const run = GET_RECEIPT_FILE_PDF as unknown as (context: {
    supabaseAdmin: unknown;
    auth: unknown;
    request: NextRequest;
    requestId: string;
    routeContext: { params: Promise<Record<string, string>> };
  }) => Promise<Response>;

  const response = await run({
    supabaseAdmin: storage,
    auth: staffAuth(),
    request: new NextRequest(
      `https://admin.example.test/api/admin/contributions/${input.contributionId}/receipt-file/pdf`,
      { headers: { authorization: "Bearer caller-jwt" } },
    ),
    requestId: "req_pdf",
    routeContext: {
      params: Promise.resolve({ contributionId: input.contributionId }),
    },
  });

  return { response, storage, sessionCalls };
}

describe("AL-2681 RC1-7 staff receipt-file routes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("reads state via caller-session withOperation and streams PDF with storage-only admin client and post-storage reproof", async () => {
    const state = await callState({
      contributionId: DONATION,
      sessionReplies: [{ data: [readyRow()], error: null }],
    });

    expect(state.response.status).toBe(200);
    expect(receiptFileStateSchema.parse(await state.response.json())).toEqual({
      state: "ready",
      receiptNumber: 1042,
      factsVersion: 1,
      byteSize: PDF_BYTES.byteLength,
    });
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
    expect(pdf.response.headers.get("etag")).toBe(`"${SHA_V1}"`);
    expect(pdf.response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await pdf.response.arrayBuffer())).toEqual(PDF_BYTES);
    expect(pdf.storage.adminDbCalls).toEqual([]);
    expect(pdf.storage.downloads).toEqual([
      `gift-files/${TENANT_A}/${FILE_V1}.pdf`,
    ]);
    expect(pdf.sessionCalls).toHaveLength(2);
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
      expect(pdf.storage.downloads).toEqual([]);
    }
  });

  it.each([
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
      await expect(pdf.response.json()).resolves.toMatchObject({
        code: reason,
      });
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
    expect(forbiddenPdf.storage.downloads).toEqual([]);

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
    expect(await missing.response.json()).toEqual(
      await malformed.response.json(),
    );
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
