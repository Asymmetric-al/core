import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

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

const h = vi.hoisted(() => ({
  getAdminClient: vi.fn(),
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(() => true),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: h.getAdminClient,
}));

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: h.getAuthContext,
}));

vi.mock(
  import("../../../../../packages/api/src/shared/request-session-client"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    createRequestSessionClient: h.createRequestSessionClient,
    requestCarriesSupabaseSession: h.requestCarriesSupabaseSession,
  }),
);

async function route() {
  return await import("../../../../../packages/api/src/receipt-files/donor-route");
}

function keyOf(fileId: string, tenantId = TENANT_A) {
  return `gift-files/${tenantId}/${fileId}.pdf`;
}

function donorAuth(role: "donor" | "staff" | "missionary" = "donor") {
  return {
    isAuthenticated: true as const,
    userId: "00000000-0000-4000-8000-0000000000a1",
    profileId: "00000000-0000-4000-8000-0000000000a2",
    tenantId: TENANT_A,
    role,
    assignment: {
      tenantId: TENANT_A,
      assignmentId: "00000000-0000-4000-8000-0000000000a5",
      role,
      staffRole: role === "staff" ? "finance" : null,
      isTenantAdmin: false,
    },
    memberships: [
      {
        id: "00000000-0000-4000-8000-0000000000a5",
        tenantId: TENANT_A,
        role,
        staffRole: role === "staff" ? "finance" : null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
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
    storage_key: `${TENANT_A}/${FILE_V1}.pdf`,
    sha256: SHA_V1,
    byte_size: PDF_V1.byteLength,
    requires_projection_check: false,
    expected_projection_digests: [EMPTY_DIGEST],
    ...over,
  };
}

function fakeStorage(input: {
  objects?: Record<string, Uint8Array>;
  metadata?: Record<string, Record<string, unknown>>;
  onStream?: () => Promise<void>;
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

                if (input.onStream) {
                  await input.onStream();
                }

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

async function runDownload(input: {
  giftId?: string;
  auth?: ReturnType<typeof donorAuth> | { isAuthenticated: false };
  sessionReplies?: RpcReply[];
  objects?: Record<string, Uint8Array>;
  metadata?: Record<string, Record<string, unknown>>;
  onStream?: () => Promise<void>;
  hasSession?: boolean;
  adminClientNull?: boolean;
  url?: string;
}) {
  const replies = [
    ...(input.sessionReplies ?? [{ data: [readyRow()], error: null }]),
  ];

  const sessionCalls: { fn: string; args: unknown }[] = [];

  const sessionClient = {
    rpc: async (fn: string, args: unknown) => {
      sessionCalls.push({ fn, args });

      return replies.length > 1 ? replies.shift()! : replies[0]!;
    },
  };

  const storage = fakeStorage({
    objects: input.objects ?? { [keyOf(FILE_V1)]: PDF_V1 },
    metadata: input.metadata,
    onStream: input.onStream,
  });

  h.getAuthContext.mockResolvedValue(input.auth ?? donorAuth());
  h.requestCarriesSupabaseSession.mockReturnValue(input.hasSession ?? true);
  h.createRequestSessionClient.mockResolvedValue(sessionClient);
  h.getAdminClient.mockReturnValue(
    input.adminClientNull
      ? { client: null, error: "not set" }
      : { client: storage, error: null },
  );

  const giftId = input.giftId ?? GIFT;
  const { GET_DONOR_RECEIPT_FILE } = await route();

  const response = await GET_DONOR_RECEIPT_FILE(
    new NextRequest(
      input.url ??
        `https://donor.example.test/api/donor/receipt-files/${giftId}`,
      { headers: { authorization: "Bearer caller-jwt" } },
    ),
    { params: Promise.resolve({ postedGiftId: giftId }) },
  );

  return { response, storage, sessionCalls };
}

describe("AL-2681 RC1-7 donor receipt-file route", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("downloads the donor's ready PDF via caller-session RPC and reproves currentness before streaming, with zero service-role DB access", async () => {
    const { response, storage, sessionCalls } = await runDownload({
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

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042-v2.pdf"',
    );
    expect(response.headers.get("etag")).toBe(`"${SHA_V2}"`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF_V2);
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

  it("answers uniform 404 for malformed IDs, non-donor sessions, unowned/withdrawn gifts, and 21000/42501 RPC refusals", async () => {
    const cases = [
      await runDownload({ giftId: "not-a-uuid" }),
      await runDownload({ auth: donorAuth("staff") }),
      await runDownload({ auth: donorAuth("missionary") }),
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

    const bodies = new Set<string>();

    for (const c of cases) {
      expect(c.response.status).toBe(404);
      bodies.add(JSON.stringify(await c.response.json()));
      expect(c.storage.downloads).toEqual([]);
      expect(c.storage.adminDbCalls).toEqual([]);
    }

    expect([...bodies]).toEqual([
      JSON.stringify({ error: "Receipt file not found." }),
    ]);
  });

  it("never calls RPC or storage for a malformed ID or unauthenticated request", async () => {
    const badId = await runDownload({ giftId: "1 or 1=1" });
    expect(badId.response.status).toBe(404);
    expect(badId.sessionCalls).toEqual([]);
    expect(badId.storage.downloads).toEqual([]);

    const anon = await runDownload({ auth: { isAuthenticated: false } });
    expect(anon.response.status).toBe(401);
    expect(anon.sessionCalls).toEqual([]);

    const noSession = await runDownload({ hasSession: false });
    expect(noSession.response.status).toBe(401);
    expect(noSession.sessionCalls).toEqual([]);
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

    expect(pending.response.status).toBe(409);
    await expect(pending.response.json()).resolves.toEqual({
      error: "The receipt file is not ready yet.",
      code: "receipt_file_not_ready",
    });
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

    expect(reissuing.response.status).toBe(409);
    await expect(reissuing.response.json()).resolves.toMatchObject({
      code: "receipt_awaiting_safe_reissue",
    });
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

    expect(unavailable.response.status).toBe(409);
    await expect(unavailable.response.json()).resolves.toMatchObject({
      code: "receipt_file_unavailable",
    });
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

  it("answers 500 when the stored object is missing and 503 when the storage client is unavailable", async () => {
    const missing = await runDownload({ objects: {} });
    expect(missing.response.status).toBe(500);

    const unavailable = await runDownload({ adminClientNull: true });
    expect(unavailable.response.status).toBe(503);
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
