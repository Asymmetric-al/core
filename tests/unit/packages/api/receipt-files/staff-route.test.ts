import { NextRequest } from "next/server";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { Json } from "@asym/database/types";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { receiptFileStateSchema } from "../../../../../packages/api/src/receipt-files/staff-state";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-file-fixture");
});

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";
const DONATION = "00000000-0000-4000-8000-000000000101";
const OTHER_DONATION = "00000000-0000-4000-8000-000000000102";
const GIFT = "00000000-0000-4000-8000-000000000201";
const GIFT_B = "00000000-0000-4000-8000-000000000202";
const FACTS_V1 = "00000000-0000-4000-8000-000000000301";
const FACTS_V2 = "00000000-0000-4000-8000-000000000302";
const FACTS_B = "00000000-0000-4000-8000-000000000303";
const FILE_V1 = "00000000-0000-4000-8000-000000000401";
const FILE_V2 = "00000000-0000-4000-8000-000000000402";
const SHA_V1 = "a".repeat(64);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7 stored receipt");

type Row = Record<string, Json | undefined>;

function fakeClient(input: {
  printedWorker?: string | null;
  tables: Record<string, Row[]>;
  objects?: Record<string, Uint8Array>;
}) {
  const strict = strictTableClient(input.tables);

  const reads: { table: string; filters: Record<string, Json | undefined> }[] =
    [];

  const downloads: string[] = [];

  async function readTable(url: URL) {
    const table = url.pathname.slice("/rest/v1/".length);
    const filters: Record<string, Json | undefined> = {};
    reads.push({ table, filters });
    const query = strict.from(table);

    for (const [column, value] of url.searchParams) {
      if (column === "select") {
        query.select(value);
      } else if (
        column === "order" &&
        (value === "facts_version.desc" || value === "template_version.desc")
      ) {
        query.order(value.slice(0, -5), { ascending: false });
      } else if (column === "limit" && value === "1") {
        query.limit(1);
      } else if (value.startsWith("eq.")) {
        filters[column] = value.slice(3);
        query.eq(column, value.slice(3));
      } else if (
        column === "id" &&
        value.startsWith("in.(") &&
        value.endsWith(")")
      ) {
        query.in(column, value.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected receipt filter ${column}`);
      }
    }

    const { data, error } = await query;

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  }

  async function read(url: URL) {
    if (url.pathname.startsWith("/rest/v1/")) {
      return await readTable(url);
    }

    const infoPath = "/storage/v1/object/info/gift-files/";

    if (url.pathname.startsWith(infoPath)) {
      return Response.json({
        metadata:
          input.printedWorker === undefined
            ? {}
            : {
                receiptProjection: createHash("sha256")
                  .update(
                    JSON.stringify(
                      input.printedWorker === null
                        ? []
                        : [[1, input.printedWorker]],
                    ),
                  )
                  .digest("hex"),
              },
      });
    }

    if (url.pathname.startsWith("/storage/v1/object/gift-files/")) {
      const key = url.pathname.slice("/storage/v1/object/".length);
      downloads.push(key);
      const bytes = input.objects?.[key];

      return bytes
        ? new Response(new Uint8Array(bytes))
        : Response.json(
            { statusCode: "404", message: "Object not found" },
            { status: 404 },
          );
    }

    throw new Error(`Unexpected receipt read ${url.pathname}`);
  }

  return { reads, downloads, read };
}

function policy(tenantId: string, pdfCapability: string | null = null) {
  return {
    tenant_id: tenantId,
    default_choice: null,
    allow_defer: null,
    defer_reason_required: null,
    require_delivery_action: null,
    email_capability: null,
    pdf_capability: pdfCapability,
  };
}

function fileRow(input: {
  id: string;
  tenantId?: string;
  factsId: string;
  status: "pending" | "rendering" | "ready";
  reason?: string | null;
  templateVersion?: number;
}) {
  const tenantId = input.tenantId ?? TENANT_A;
  const ready = input.status === "ready";

  return {
    id: input.id,
    tenant_id: tenantId,
    facts_id: input.factsId,
    template_version: input.templateVersion ?? 1,
    status: input.status,
    pending_reason:
      input.status === "pending" ? (input.reason ?? "awaiting_render") : null,
    storage_key: `${tenantId}/${input.id}.pdf`,
    sha256: ready ? SHA_V1 : null,
    byte_size: ready ? PDF_BYTES.byteLength : null,
  };
}

function baseTables(files: Row[], pdfCapability: string | null = null) {
  return {
    posted_gifts: [
      { id: GIFT, tenant_id: TENANT_A, donation_id: DONATION },
      { id: GIFT_B, tenant_id: TENANT_B, donation_id: OTHER_DONATION },
    ],
    gift_receipt_facts: [
      {
        id: FACTS_V1,
        tenant_id: TENANT_A,
        lines_snapshot: [{ line_number: 1, label: "General fund" }],
        posted_gift_id: GIFT,
        facts_version: 1,
        receipt_number: 1042,
      },
      {
        id: FACTS_B,
        tenant_id: TENANT_B,
        lines_snapshot: [{ line_number: 1, label: "General fund" }],
        posted_gift_id: GIFT_B,
        facts_version: 1,
        receipt_number: 7,
      },
    ],
    gift_receipt_files: [
      ...files,
      fileRow({
        id: "00000000-0000-4000-8000-000000000409",
        tenantId: TENANT_B,
        factsId: FACTS_B,
        status: "ready",
      }),
    ],
    contribution_receipt_delivery_policies: [
      policy(TENANT_A, pdfCapability),
      policy(TENANT_B),
    ],
  };
}

function withVersionTwo(tables: ReturnType<typeof baseTables>) {
  tables.gift_receipt_facts.push({
    id: FACTS_V2,
    tenant_id: TENANT_A,
    lines_snapshot: [{ line_number: 1, label: "General fund" }],
    posted_gift_id: GIFT,
    facts_version: 2,
    receipt_number: 1042,
  });

  return tables;
}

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

async function routes() {
  return await import("../../../../../packages/api/src/receipt-files/staff-route");
}

async function call(
  handler: Awaited<ReturnType<typeof routes>>["GET_RECEIPT_FILE_STATE"],
  input: { client: ReturnType<typeof fakeClient>; contributionId: string },
) {
  const caller: Caller = {
    ...administrator,
    tenantId: TENANT_A,
    profileId: "profile_1",
    email: null,
    staffRole: "development",
  };

  const authenticate = callerFetch(caller, async (url) => {
    throw new Error(`Unexpected session read ${url.pathname}`);
  });

  const transport = vi.fn<typeof fetch>(async (source, init) => {
    const request = new Request(source, init);

    if (new URL(request.url).origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
      throw new Error("Unexpected database destination");
    }

    if (
      request.headers.get("authorization") !== "Bearer receipt-file-fixture"
    ) {
      return await authenticate(request);
    }

    if (request.method !== "GET") {
      throw new Error("Receipts allow only reads");
    }

    return await input.client.read(new URL(request.url));
  });

  vi.stubGlobal("fetch", transport);

  const request = new NextRequest(
    `https://admin.test/api/admin/contributions/${input.contributionId}/receipt`,
    { headers: callerHeaders(caller) },
  );

  const response = await handler(request, {
    params: Promise.resolve({ contributionId: input.contributionId }),
  });

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error(`Unexpected receipt request: ${String(result.value)}`, {
        cause: result.value,
      });
    }
  }

  return response;
}

describe("AL-2681 P4a staff receipt-file route", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("holds the receipts capability the default tenant policy names", async () => {
    const { resolveContributionCapabilities } =
      await import("../../../../../packages/api/src/admin/contribution-operations/permissions");

    expect(resolveContributionCapabilities(staffAuth())).toContain(
      "contributions.manage_receipts",
    );
  });

  it.each([
    ["fund_id", "720b11ba-4287-cd78-10b8-4470f0de5ef4", 200],
    ["missionary_id", "21000000-0000-0000-0000-000000000001", 200],
    ["fund_id", "malformed-fund", 409],
    ["missionary_id", "malformed-worker", 409],
  ] as const)(
    "checks the stored PDF for %s %s and returns %i",
    async (field, id, status) => {
      const { GET_RECEIPT_FILE_PDF } = await routes();

      const tables: Record<string, Row[]> & { gift_receipt_facts: Row[] } =
        baseTables([
          fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
        ]);

      const entry1 = tables.gift_receipt_facts[0];
      assert.isDefined(entry1);
      entry1.lines_snapshot = [{ line_number: 1, [field]: id }];
      tables.funds = [{ tenant_id: TENANT_A, id, missionary_id: null }];
      tables.missionaries = [
        { tenant_id: TENANT_A, id, party_id: null, worker_public_name: null },
      ];
      const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

      const client = fakeClient({
        tables,
        objects: { [key]: PDF_BYTES },
        printedWorker: field === "fund_id" ? null : "Project",
      });

      const response = await call(GET_RECEIPT_FILE_PDF, {
        client,
        contributionId: DONATION,
      });

      expect(response.status).toBe(status);
      expect(client.downloads).toEqual(status === 200 ? [key] : []);
    },
  );

  it("withholds an older worker-fund PDF when its rendered name cannot be proved safe", async () => {
    const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();
    const worker = "00000000-0000-4000-8000-000000000777";
    const fund = "00000000-0000-4000-8000-000000000778";
    const party = "00000000-0000-4000-8000-000000000779";

    const tables: Record<string, Row[]> & { gift_receipt_facts: Row[] } =
      baseTables([
        fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
      ]);

    const entry2 = tables.gift_receipt_facts[0];
    assert.isDefined(entry2);
    entry2.lines_snapshot = [
      { line_number: 1, fund_id: fund, label: "Historical private name" },
    ];
    tables.funds = [{ tenant_id: TENANT_A, id: fund, missionary_id: worker }];
    tables.missionaries = [
      {
        tenant_id: TENANT_A,
        id: worker,
        party_id: party,
        worker_public_name: "Old alias",
      },
    ];
    tables.parties = [{ tenant_id: TENANT_A, id: party, do_not_publish: true }];
    const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;
    const client = fakeClient({ tables, objects: { [key]: PDF_BYTES } });
    await expect(
      (
        await call(GET_RECEIPT_FILE_STATE, { client, contributionId: DONATION })
      ).json(),
    ).resolves.toMatchObject({
      state: "pending",
      reason: "awaiting_safe_reissue",
    });
    expect(
      (await call(GET_RECEIPT_FILE_PDF, { client, contributionId: DONATION }))
        .status,
    ).toBe(409);
    expect(client.downloads).toEqual([]);
  });

  it.each([undefined, "Former worker"])(
    "holds a PDF when ownership at render cannot be established from the fund today (recorded name %s)",
    async (printedWorker) => {
      const { GET_RECEIPT_FILE_PDF } = await routes();
      const fund = "00000000-0000-4000-8000-000000000778";

      const tables: Record<string, Row[]> & { gift_receipt_facts: Row[] } =
        baseTables([
          fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
        ]);

      const entry3 = tables.gift_receipt_facts[0];
      assert.isDefined(entry3);
      entry3.lines_snapshot = [
        { line_number: 1, fund_id: fund, restriction_class: "unrestricted" },
      ];
      tables.funds = [{ tenant_id: TENANT_A, id: fund, missionary_id: null }];
      const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

      const client = fakeClient({
        tables,
        objects: { [key]: PDF_BYTES },
        printedWorker,
      });

      expect(
        (await call(GET_RECEIPT_FILE_PDF, { client, contributionId: DONATION }))
          .status,
      ).toBe(409);
      expect(client.downloads).toEqual([]);
    },
  );

  it("releases a file rendered with the permitted worker alias, then withholds exactly those bytes after publication is withdrawn", async () => {
    const { GET_RECEIPT_FILE_PDF } = await routes();

    const worker = "00000000-0000-4000-8000-000000000777";
    const party = "00000000-0000-4000-8000-000000000779";

    const tables: Record<string, Row[]> & { gift_receipt_facts: Row[] } =
      baseTables([
        fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
      ]);

    const entry4 = tables.gift_receipt_facts[0];
    assert.isDefined(entry4);
    entry4.lines_snapshot = [{ line_number: 1, missionary_id: worker }];
    tables.missionaries = [
      {
        tenant_id: TENANT_A,
        id: worker,
        party_id: party,
        worker_public_name: "Field worker",
      },
    ];
    tables.parties = [
      { tenant_id: TENANT_A, id: party, do_not_publish: false },
    ];
    const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

    const opts = {
      tables,
      objects: { [key]: PDF_BYTES },
      printedWorker: "Field worker",
    };

    expect(
      (
        await call(GET_RECEIPT_FILE_PDF, {
          client: fakeClient(opts),
          contributionId: DONATION,
        })
      ).status,
    ).toBe(200);
    const party1 = tables.parties[0];
    assert.isDefined(party1);
    party1.do_not_publish = true;
    const denied = fakeClient(opts);
    expect(
      (
        await call(GET_RECEIPT_FILE_PDF, {
          client: denied,
          contributionId: DONATION,
        })
      ).status,
    ).toBe(409);
    expect(denied.downloads).toEqual([]);
    expect(denied.reads.slice(-2)).toEqual([
      { table: "missionaries", filters: { tenant_id: TENANT_A } },
      { table: "parties", filters: { tenant_id: TENANT_A } },
    ]);
    expect(
      (
        await call(GET_RECEIPT_FILE_PDF, {
          client: fakeClient({ ...opts, printedWorker: "Project" }),
          contributionId: DONATION,
        })
      ).status,
    ).toBe(200);
  });

  it("states a ready file and streams the stored bytes with private headers", async () => {
    const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();
    const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

    const tables = baseTables([
      fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
    ]);

    const state = await call(GET_RECEIPT_FILE_STATE, {
      client: fakeClient({ tables }),
      contributionId: DONATION,
    });

    expect(state.status).toBe(200);
    const body: unknown = await state.json();
    expect(body).toEqual({
      state: "ready",
      receiptNumber: 1042,
      factsVersion: 1,
      byteSize: PDF_BYTES.byteLength,
    });
    expect(receiptFileStateSchema.parse(body)).toEqual(body);

    const client = fakeClient({ tables, objects: { [key]: PDF_BYTES } });

    const pdf = await call(GET_RECEIPT_FILE_PDF, {
      client,
      contributionId: DONATION,
    });

    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("cache-control")).toBe("private, no-store");
    expect(pdf.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042.pdf"',
    );
    expect(pdf.headers.get("etag")).toBe(`"${SHA_V1}"`);
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(PDF_BYTES);
    expect(client.downloads).toEqual([key]);

    for (const read of client.reads) {
      expect(read.filters.tenant_id).toBe(TENANT_A);
    }
  });

  it("(b) takes the gift's current facts version first: v1 ready, v2 pending gives pending and 409, never v1's file; with rendering off it reads renderer_not_configured", async () => {
    vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "");
    const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();
    const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

    const tables = withVersionTwo(
      baseTables([
        fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
        fileRow({ id: FILE_V2, factsId: FACTS_V2, status: "pending" }),
      ]),
    );

    const state = await call(GET_RECEIPT_FILE_STATE, {
      client: fakeClient({ tables }),
      contributionId: DONATION,
    });

    expect(state.status).toBe(200);
    await expect(state.json()).resolves.toEqual({
      state: "pending",
      reason: "renderer_not_configured",
      receiptNumber: 1042,
      factsVersion: 2,
    });

    const client = fakeClient({ tables, objects: { [key]: PDF_BYTES } });

    const pdf = await call(GET_RECEIPT_FILE_PDF, {
      client,
      contributionId: DONATION,
    });

    expect(pdf.status).toBe(409);
    await expect(pdf.json()).resolves.toMatchObject({
      code: "renderer_not_configured",
    });
    expect(client.downloads).toEqual([]);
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

  it("(note 2) with rendering off, a current version with no file row yet, or a lease nobody holds, reads renderer_not_configured, never being made", async () => {
    vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "");
    const { GET_RECEIPT_FILE_STATE } = await routes();

    for (const files of [
      [fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" })],
      [
        fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
        fileRow({ id: FILE_V2, factsId: FACTS_V2, status: "rendering" }),
      ],
    ]) {
      const state = await call(GET_RECEIPT_FILE_STATE, {
        client: fakeClient({ tables: withVersionTwo(baseTables(files)) }),
        contributionId: DONATION,
      });

      await expect(state.json()).resolves.toEqual({
        state: "pending",
        reason: "renderer_not_configured",
        receiptNumber: 1042,
        factsVersion: 2,
      });
    }
  });

  it.each(["renderer_not_configured", "render_failed", "template_unknown"])(
    "states and refuses a file pending for %s",
    async (reason) => {
      const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();

      const tables = baseTables([
        fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "pending", reason }),
      ]);

      const state = await call(GET_RECEIPT_FILE_STATE, {
        client: fakeClient({ tables }),
        contributionId: DONATION,
      });

      await expect(state.json()).resolves.toEqual({
        state: "pending",
        reason,
        receiptNumber: 1042,
        factsVersion: 1,
      });
      const client = fakeClient({ tables });

      const pdf = await call(GET_RECEIPT_FILE_PDF, {
        client,
        contributionId: DONATION,
      });

      expect(pdf.status).toBe(409);
      const body: unknown = await pdf.json();
      expect(body).toHaveProperty("code", reason);
      expect(body).toHaveProperty(
        "error",
        expect.stringMatching(/receipt file/i),
      );
      expect(client.downloads).toEqual([]);
    },
  );

  it("answers an unknown, another organization's, a factless or a malformed contribution with the same 404", async () => {
    const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();

    const tables = baseTables([
      fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
    ]);

    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );
    const factless = baseTables([]);
    factless.gift_receipt_facts = factless.gift_receipt_facts.filter(
      (row) => row.tenant_id !== TENANT_A,
    );

    const cases = [
      { tables, contributionId: "00000000-0000-4000-8000-000000000999" },
      { tables, contributionId: OTHER_DONATION },
      { tables: factless, contributionId: DONATION },
      { tables, contributionId: "not-a-uuid" },
    ];

    for (const handler of [GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF]) {
      const bodies: unknown[] = [];

      for (const entry of cases) {
        const client = fakeClient({ tables: entry.tables });

        const response = await call(handler, {
          client,
          contributionId: entry.contributionId,
        });

        expect(response.status).toBe(404);
        bodies.push(await response.json());
        expect(client.downloads).toEqual([]);
      }

      expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    }
  });

  it("never queries with a malformed contribution id", async () => {
    const { GET_RECEIPT_FILE_PDF } = await routes();
    const client = fakeClient({ tables: baseTables([]) });
    await call(GET_RECEIPT_FILE_PDF, { client, contributionId: "1 or 1=1" });
    expect(client.reads).toEqual([]);
  });

  it("asks for the tenant policy's PDF capability only after the current version is found", async () => {
    const { GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF } = await routes();

    const files = [
      fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
    ];

    for (const handler of [GET_RECEIPT_FILE_STATE, GET_RECEIPT_FILE_PDF]) {
      const refused = fakeClient({
        tables: baseTables(files, "contributions.capability_nobody_holds"),
        objects: {
          [`gift-files/${TENANT_A}/${FILE_V1}.pdf`]: PDF_BYTES,
        },
      });

      const response = await call(handler, {
        client: refused,
        contributionId: DONATION,
      });

      expect(response.status).toBe(403);
      expect(refused.downloads).toEqual([]);
      expect(refused.reads.map((read) => read.table)).not.toContain(
        "gift_receipt_files",
      );

      const unknown = await call(handler, {
        client: fakeClient({
          tables: baseTables(files, "contributions.capability_nobody_holds"),
        }),
        contributionId: "00000000-0000-4000-8000-000000000999",
      });

      expect(unknown.status).toBe(404);
    }
  });

  it("pins the route's reach for a gift without a worker or fund: four tables, the gift-files bucket, no function and no write", async () => {
    const { GET_RECEIPT_FILE_PDF } = await routes();
    const key = `gift-files/${TENANT_A}/${FILE_V1}.pdf`;

    const client = fakeClient({
      tables: baseTables([
        fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
      ]),
      objects: { [key]: PDF_BYTES },
    });

    const response = await call(GET_RECEIPT_FILE_PDF, {
      client,
      contributionId: DONATION,
    });

    expect(response.status).toBe(200);
    expect([...new Set(client.reads.map((read) => read.table))].sort()).toEqual(
      [
        "contribution_receipt_delivery_policies",
        "gift_receipt_facts",
        "gift_receipt_files",
        "posted_gifts",
      ],
    );
    expect(client.downloads).toEqual([key]);

    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/receipt-files/staff-route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).not.toMatch(/\.(insert|update|upsert|delete|upload)\(/);
  });

  it("takes the organization from the session, never from the request", () => {
    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/receipt-files/staff-route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).toContain("auth.tenantId");
    expect(source).not.toMatch(/searchParams|request\.headers|\.json\(\)/);
    expect(source).toContain('capability: "admin.gifts.manage"');
    expect(source).not.toMatch(/\.rpc\(/);
  });

  it("is served at the admin contribution routes by re-export only", () => {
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
      const source = readFileSync(
        new URL(`../../../../../${path}`, import.meta.url),
        "utf-8",
      );

      expect(source.trim()).toBe(
        `export { ${name} as GET } from "@asym/api/receipt-files/staff-route";`,
      );
    }
  });
});
