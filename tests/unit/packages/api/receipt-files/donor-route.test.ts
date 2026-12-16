import { isDeepStrictEqual } from "node:util";
import { AuthClient, SupabaseClient } from "@supabase/supabase-js";
import { strictReadFetch } from "../admin/organization-funds-fixture";
import type { Json } from "@asym/database/types";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
}));

vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: h.getAuthContext,
}));

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";
const GIFT = "00000000-0000-4000-8000-000000000201";
const GIFT_B = "00000000-0000-4000-8000-000000000202";
const FACTS_V1 = "00000000-0000-4000-8000-000000000301";
const FACTS_V2 = "00000000-0000-4000-8000-000000000302";
const FACTS_B = "00000000-0000-4000-8000-000000000303";
const FILE_V1 = "00000000-0000-4000-8000-000000000401";
const FILE_V2 = "00000000-0000-4000-8000-000000000402";
const FILE_B = "00000000-0000-4000-8000-000000000409";
const SHA_V1 = "a".repeat(64);
const SHA_V2 = "b".repeat(64);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7 stored receipt");

type Row = Record<string, Json | undefined> & {
  id?: string | null;
  party_id?: string | null;
  fact_reason?: string;
};

type Person = {
  key: string;
  tenantId: string;
  profileId: string;
  userId: string;
  donorId: string | null;
  roleClass: "donor" | "staff" | "missionary";
};

const DONOR_A: Person = {
  key: "a",
  tenantId: TENANT_A,
  profileId: "00000000-0000-4000-8000-0000000000a1",
  userId: "00000000-0000-4000-8000-0000000000a2",
  donorId: "00000000-0000-4000-8000-0000000000a3",
  roleClass: "donor",
};

const DONOR_B: Person = {
  key: "b",
  tenantId: TENANT_A,
  profileId: "00000000-0000-4000-8000-0000000000b1",
  userId: "00000000-0000-4000-8000-0000000000b2",
  donorId: "00000000-0000-4000-8000-0000000000b3",
  roleClass: "donor",
};

const OTHER_ORG_DONOR: Person = {
  key: "c",
  tenantId: TENANT_B,
  profileId: "00000000-0000-4000-8000-0000000000c1",
  userId: "00000000-0000-4000-8000-0000000000c2",
  donorId: "00000000-0000-4000-8000-0000000000c3",
  roleClass: "donor",
};

const NO_DONOR_RECORD: Person = {
  key: "d",
  tenantId: TENANT_A,
  profileId: "00000000-0000-4000-8000-0000000000d1",
  userId: "00000000-0000-4000-8000-0000000000d2",
  donorId: null,
  roleClass: "donor",
};

const STAFF: Person = {
  key: "e",
  tenantId: TENANT_A,
  profileId: "00000000-0000-4000-8000-0000000000e1",
  userId: "00000000-0000-4000-8000-0000000000e2",
  donorId: null,
  roleClass: "staff",
};

const WORKER: Person = {
  key: "f",
  tenantId: TENANT_A,
  profileId: "00000000-0000-4000-8000-0000000000f1",
  userId: "00000000-0000-4000-8000-0000000000f2",
  donorId: null,
  roleClass: "missionary",
};

const PEOPLE = [
  DONOR_A,
  DONOR_B,
  OTHER_ORG_DONOR,
  NO_DONOR_RECORD,
  STAFF,
  WORKER,
];

function people(list: Person[] = PEOPLE) {
  const linked = list.filter((person) => person.donorId);

  return {
    profiles: list.map((person) => ({
      id: person.profileId,
      user_id: person.userId,
      email: null,
      first_name: null,
      last_name: null,
      full_name: null,
      display_name: null,
      phone: null,
      avatar_url: null,
    })),
    account_links: linked.map((person) => ({
      tenant_id: person.tenantId,
      user_id: person.userId,
      party_id: `party-${person.key}`,
    })),
    donors: linked.map((person) => ({
      id: person.donorId,
      tenant_id: person.tenantId,
      party_id: `party-${person.key}`,
    })),
  };
}

function facts(input: {
  id: string;
  tenantId?: string;
  giftId?: string;
  version: number;
  donorId: string | null;
}) {
  return {
    id: input.id,
    tenant_id: input.tenantId ?? TENANT_A,
    posted_gift_id: input.giftId ?? GIFT,
    lines_snapshot: [{ line_number: 1, label: "General fund" }],
    facts_version: input.version,
    receipt_number: 1042,
    donor_id: input.donorId,
  };
}

function fileRow(input: {
  id: string;
  tenantId?: string;
  factsId: string;
  status: "pending" | "rendering" | "ready";
  reason?: string | null;
  sha?: string;
}) {
  const tenantId = input.tenantId ?? TENANT_A;
  const ready = input.status === "ready";

  return {
    id: input.id,
    tenant_id: tenantId,
    facts_id: input.factsId,
    template_version: 1,
    status: input.status,
    pending_reason:
      input.status === "pending" ? (input.reason ?? "awaiting_render") : null,
    storage_key: `${tenantId}/${input.id}.pdf`,
    sha256: ready ? (input.sha ?? SHA_V1) : null,
    byte_size: ready ? PDF_BYTES.byteLength : null,
  };
}

const keyOf = (fileId: string, tenantId = TENANT_A) =>
  `gift-files/${tenantId}/${fileId}.pdf`;

type ReceiptTables = Record<string, Row[]> &
  ReturnType<typeof people> & {
    gift_receipt_facts: Row[];
    gift_receipt_files: Row[];
  };

function world(extra: { facts?: Row[]; files?: Row[] } = {}): ReceiptTables {
  return {
    ...people(),
    gift_receipt_facts: [
      facts({ id: FACTS_V1, version: 1, donorId: DONOR_A.donorId }),
      facts({
        id: FACTS_B,
        tenantId: TENANT_B,
        giftId: GIFT_B,
        version: 1,
        donorId: OTHER_ORG_DONOR.donorId,
      }),
      ...(extra.facts ?? []),
    ],
    gift_receipt_files: [
      fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "ready" }),
      fileRow({
        id: FILE_B,
        tenantId: TENANT_B,
        factsId: FACTS_B,
        status: "ready",
      }),
      ...(extra.files ?? []),
    ],
  };
}

function reassigned() {
  const tables = world({
    facts: [facts({ id: FACTS_V2, version: 2, donorId: DONOR_B.donorId })],
    files: [
      fileRow({ id: FILE_V2, factsId: FACTS_V2, status: "ready", sha: SHA_V2 }),
    ],
  });

  return tables;
}

function objects() {
  return {
    [keyOf(FILE_V1)]: PDF_BYTES,
    [keyOf(FILE_V2)]: PDF_BYTES,
    [keyOf(FILE_B, TENANT_B)]: PDF_BYTES,
  };
}

function fakeClient(input: {
  tables: Record<string, Row[]>;
  objects?: Record<string, Uint8Array<ArrayBuffer>>;
  receiptProjection?: string;
}) {
  const reads: {
    table: string;
    filters: Record<string, Json | readonly string[] | undefined>;
  }[] = [];

  const downloads: string[] = [];
  const calls: string[] = [];

  const read = strictReadFetch(input.tables);
  const start = observed.from.mock.calls.length;

  transport.mockImplementation(async (resource, init) => {
    const request = new Request(resource, init);
    const { origin, pathname, searchParams } = new URL(request.url);

    if (
      origin !== "http://127.0.0.1:54321" ||
      request.headers.get("apikey") !== "receipt-fixture" ||
      request.headers.get("authorization") !== "Bearer receipt-fixture" ||
      request.method !== "GET"
    ) {
      calls.push(`${request.method}:${pathname}`);
      throw new Error("Unexpected receipt request");
    }

    if (pathname.startsWith("/rest/v1/")) {
      const table = pathname.slice("/rest/v1/".length);
      const filters: Record<string, string | string[]> = {};

      for (const [column, term] of searchParams) {
        if (term.startsWith("eq.")) {
          filters[column] = term.slice(3);
        } else if (term.startsWith("in.(") && term.endsWith(")")) {
          filters[column] = term.slice(4, -1).split(",");
        }
      }

      reads.push({ table, filters });
      readNames.push(table);

      return await read(resource, init);
    }

    const info = pathname.startsWith("/storage/v1/object/info/");

    const key = pathname.slice(
      info ? "/storage/v1/object/info/".length : "/storage/v1/object/".length,
    );

    if (
      !pathname.startsWith("/storage/v1/object/") ||
      !Object.hasOwn(objects(), key) ||
      searchParams.size !== 0
    ) {
      throw new Error(`Unexpected storage read ${pathname}`);
    }

    if (info) {
      return Response.json({
        metadata: { receiptProjection: input.receiptProjection },
      });
    }

    downloads.push(key);
    const bytes = input.objects?.[key];

    return bytes
      ? new Response(new Blob([bytes]).stream())
      : Response.json(
          { statusCode: "404", message: "Object not found" },
          { status: 404 },
        );
  });

  return {
    reads,
    downloads,
    calls,
    verifyReads() {
      expect(observed.from.mock.calls.slice(start)).toEqual(
        reads.map(({ table }) => [table]),
      );
    },
  };
}

const receiptAuth = z.object({
  headers: z.object({ apikey: z.literal("receipt-fixture") }),
});

const observe = () => ({
  auth: vi.spyOn(AuthClient.prototype, "onAuthStateChange"),
  from: vi.spyOn(SupabaseClient.prototype, "from"),
  rpc: vi.spyOn(SupabaseClient.prototype, "rpc"),
});

let observed: ReturnType<typeof observe>;
const readNames: string[] = [];
const transport = vi.fn<typeof fetch>();

function authOf(person: Person) {
  return {
    isAuthenticated: true,
    userId: person.userId,
    email: null,
    tenantId: person.tenantId,
    role: person.roleClass,
    profileId: person.profileId,
    memberships: [
      {
        tenantId: person.tenantId,
        role: person.roleClass,
        staffRole: person.roleClass === "staff" ? "development" : null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignmentDenial: null,
  };
}

async function route() {
  vi.resetModules();

  return await import("../../../../../packages/api/src/receipt-files/donor-route");
}

async function download(input: {
  person: Person | null;
  giftId: string;
  tables: Record<string, Row[]>;
  url?: string;
  auth?: unknown;
  receiptProjection?: string;
}) {
  const client = fakeClient({
    tables: input.tables,
    objects: objects(),
    receiptProjection: input.receiptProjection,
  });

  h.getAuthContext.mockResolvedValue(
    input.auth ??
      (input.person
        ? authOf(input.person)
        : {
            isAuthenticated: false,
            userId: null,
            email: null,
            tenantId: null,
            role: null,
            profileId: null,
            memberships: [],
          }),
  );
  const { GET_DONOR_RECEIPT_FILE } = await route();

  const response = await GET_DONOR_RECEIPT_FILE(
    new NextRequest(
      input.url ??
        `https://donor.example.test/api/donor/receipt-files/${input.giftId}`,
    ),
    { params: Promise.resolve({ postedGiftId: input.giftId }) },
  );

  client.verifyReads();

  return { response, client };
}

const readTables = (client: ReturnType<typeof fakeClient>) =>
  client.reads.map((read) => read.table);

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-fixture");
  observed = observe();
  readNames.length = 0;
  vi.stubGlobal("fetch", transport);
  h.getAuthContext.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  const clients = [...observed.auth.mock.contexts];
  const reads = [...observed.from.mock.calls];
  const calls = [...observed.rpc.mock.calls];
  vi.restoreAllMocks();

  const failed = transport.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected offline request", { cause: failed });
  }

  if (clients.some((client) => !receiptAuth.safeParse(client).success)) {
    throw new Error("Unexpected receipt client");
  }

  if (
    calls.length > 0 ||
    !isDeepStrictEqual(
      reads,
      readNames.map((table) => [table]),
    )
  ) {
    throw new Error(
      "Receipt client attempted an RPC or opened an unexpected table",
    );
  }
});

describe("AL-2681 P4b donor receipt-file route", () => {
  it("holds a ready PDF for safe reissue if the worker on the old receipt is now private", async () => {
    const tables = world();
    const worker = "00000000-0000-4000-8000-000000000777";
    const party = "00000000-0000-4000-8000-000000000779";
    const fund = "00000000-0000-4000-8000-000000000778";
    tables.funds = [{ tenant_id: TENANT_A, id: fund, missionary_id: worker }];
    const entry1 = tables.gift_receipt_facts[0];
    assert.isDefined(entry1);
    entry1.lines_snapshot = [
      {
        line_number: 1,
        fund_id: fund,
        label: "Historical private name",
      },
    ];
    tables.missionaries = [
      {
        tenant_id: TENANT_A,
        id: worker,
        party_id: party,
        worker_public_name: "Old alias",
      },
    ];
    tables.parties = [{ tenant_id: TENANT_A, id: party, do_not_publish: true }];

    const { response, client } = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables,
      receiptProjection: createHash("sha256")
        .update(JSON.stringify([[1, "Old alias"]]))
        .digest("hex"),
    });

    expect(response.status).toBe(409);
    expect(client.reads.slice(-3)).toEqual([
      { table: "funds", filters: { tenant_id: TENANT_A, id: [fund] } },
      { table: "missionaries", filters: { tenant_id: TENANT_A, id: [worker] } },
      { table: "parties", filters: { tenant_id: TENANT_A, id: [party] } },
    ]);
    expect(client.downloads).toEqual([]);
  });

  it("streams the donor's own current file with private headers, its hash as ETag and no signed address", async () => {
    const { response, client } = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables: world(),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042.pdf"',
    );
    expect(response.headers.get("content-length")).toBe(
      String(PDF_BYTES.byteLength),
    );
    expect(response.headers.get("etag")).toBe(`"${SHA_V1}"`);
    expect(response.headers.get("location")).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF_BYTES);
    expect(client.downloads).toEqual([keyOf(FILE_V1)]);

    for (const read of client.reads.filter(
      (entry) => entry.table !== "profiles",
    )) {
      expect(read.filters.tenant_id, read.table).toBe(TENANT_A);
    }
  });

  it("(rule 1) a gift whose earlier version was donor A's and whose current version is donor B's: A gets the unknown-id 404, B gets the current file", async () => {
    const asA = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables: reassigned(),
    });

    expect(asA.response.status).toBe(404);
    expect(readTables(asA.client)).not.toContain("gift_receipt_files");
    expect(asA.client.downloads).toEqual([]);

    const asB = await download({
      person: DONOR_B,
      giftId: GIFT,
      tables: reassigned(),
    });

    expect(asB.response.status).toBe(200);
    expect(asB.response.headers.get("content-disposition")).toBe(
      'attachment; filename="receipt-1042-v2.pdf"',
    );
    expect(asB.response.headers.get("etag")).toBe(`"${SHA_V2}"`);
    expect(asB.client.downloads).toEqual([keyOf(FILE_V2)]);
  });

  it("(rule 1) takes the current version first: the donor's own v1 is ready, their v2 is being made, so the answer is 409 and never v1's file", async () => {
    const { response, client } = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables: world({
        facts: [facts({ id: FACTS_V2, version: 2, donorId: DONOR_A.donorId })],
        files: [fileRow({ id: FILE_V2, factsId: FACTS_V2, status: "pending" })],
      }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "receipt_file_not_ready",
    });
    expect(client.downloads).toEqual([]);
  });

  it("(rule 1) another organization's donor, in either direction, gets the unknown-id 404", async () => {
    for (const [person, giftId] of [
      [OTHER_ORG_DONOR, GIFT],
      [DONOR_A, GIFT_B],
    ] as const) {
      const { response, client } = await download({
        person,
        giftId,
        tables: world(),
      });

      expect(response.status).toBe(404);
      expect(readTables(client)).not.toContain("gift_receipt_files");
      expect(client.downloads).toEqual([]);
    }
  });

  it("(rule 1) a login with no donor record, with two, or with no profile gets the unknown-id 404", async () => {
    const twoDonors = world();
    twoDonors.donors.push({
      id: "00000000-0000-4000-8000-0000000000a9",
      tenant_id: TENANT_A,
      party_id: "party-a",
    });
    const noProfile = world();
    noProfile.profiles = noProfile.profiles.filter(
      (row) => row.id !== DONOR_A.profileId,
    );

    for (const [person, tables] of [
      [NO_DONOR_RECORD, world()],
      [DONOR_A, twoDonors],
      [DONOR_A, noProfile],
    ] as const) {
      const { response, client } = await download({
        person,
        giftId: GIFT,
        tables,
      });

      expect(response.status).toBe(404);
      expect(readTables(client)).not.toContain("gift_receipt_facts");
      expect(readTables(client)).not.toContain("gift_receipt_files");
      expect(client.downloads).toEqual([]);
    }
  });

  it("(rule 1) a worker or staff login with no donor record of that gift gets the unknown-id 404 and reads nothing", async () => {
    for (const person of [STAFF, WORKER]) {
      const { response, client } = await download({
        person,
        giftId: GIFT,
        tables: world(),
      });

      expect(response.status).toBe(404);
      expect(client.reads).toEqual([]);
      expect(client.downloads).toEqual([]);
    }

    const staffWhoGives: Person = {
      ...STAFF,
      donorId: "00000000-0000-4000-8000-0000000000e3",
    };

    const auth = authOf(staffWhoGives);
    auth.memberships.push({
      tenantId: TENANT_A,
      role: "donor",
      staffRole: null,
      isActive: true,
      isTenantAdmin: false,
    });

    const { response, client } = await download({
      person: staffWhoGives,
      giftId: GIFT,
      tables: {
        ...world(),
        ...people([
          ...PEOPLE.filter((person) => person !== STAFF),
          staffWhoGives,
        ]),
      },
      auth,
    });

    expect(response.status).toBe(404);
    expect(readTables(client)).not.toContain("gift_receipt_files");
    expect(client.downloads).toEqual([]);
  });

  it("answers every refusal with the same status and body as an unknown or malformed id", async () => {
    const cases = [
      { person: DONOR_A, giftId: "00000000-0000-4000-8000-000000000999" },
      { person: DONOR_A, giftId: "not-a-uuid" },
      { person: DONOR_A, giftId: GIFT_B },
      { person: OTHER_ORG_DONOR, giftId: GIFT },
      { person: NO_DONOR_RECORD, giftId: GIFT },
      { person: STAFF, giftId: GIFT },
      { person: WORKER, giftId: GIFT },
    ];

    const bodies = new Set<string>();

    for (const entry of cases) {
      const { response } = await download({ ...entry, tables: world() });
      expect(response.status, JSON.stringify(entry.giftId)).toBe(404);
      bodies.add(JSON.stringify(await response.json()));
    }

    const asA = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables: reassigned(),
    });

    bodies.add(JSON.stringify(await asA.response.json()));
    expect([...bodies]).toEqual([
      JSON.stringify({ error: "Receipt file not found." }),
    ]);
  });

  it("never queries with a malformed gift id", async () => {
    const { response, client } = await download({
      person: DONOR_A,
      giftId: "1 or 1=1",
      tables: world(),
    });

    expect(response.status).toBe(404);
    expect(client.reads).toEqual([]);
  });

  it.each([
    ["awaiting_render", "pending"],
    ["renderer_not_configured", "pending"],
    ["render_failed", "pending"],
    ["template_unknown", "pending"],
    [null, "rendering"],
    [null, "none"],
  ] as const)(
    "answers the owner of a file not made (%s, %s) with one 409, never the bucket",
    async (reason, status) => {
      const tables = world();
      tables.gift_receipt_files = tables.gift_receipt_files.filter(
        (row) => row.id !== FILE_V1,
      );

      if (status !== "none") {
        tables.gift_receipt_files.push(
          fileRow({ id: FILE_V1, factsId: FACTS_V1, status, reason }),
        );
      }

      const { response, client } = await download({
        person: DONOR_A,
        giftId: GIFT,
        tables,
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "The receipt file is not ready yet.",
        code: "receipt_file_not_ready",
      });
      expect(client.downloads).toEqual([]);
    },
  );

  it("answers 500 when a ready row's stored object is missing, and reads no other object", async () => {
    const client = fakeClient({ tables: world(), objects: {} });
    h.getAuthContext.mockResolvedValue(authOf(DONOR_A));
    const { GET_DONOR_RECEIPT_FILE } = await route();

    const response = await GET_DONOR_RECEIPT_FILE(
      new NextRequest(
        `https://donor.example.test/api/donor/receipt-files/${GIFT}`,
      ),
      { params: Promise.resolve({ postedGiftId: GIFT }) },
    );

    expect(response.status).toBe(500);
    expect(client.downloads).toEqual([keyOf(FILE_V1)]);
  });

  it("answers a request with no login 401, and with no server client 503", async () => {
    const anonymous = await download({
      person: null,
      giftId: GIFT,
      tables: world(),
    });

    expect(anonymous.response.status).toBe(401);
    expect(anonymous.client.reads).toEqual([]);

    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    h.getAuthContext.mockResolvedValue(authOf(DONOR_A));
    const { GET_DONOR_RECEIPT_FILE } = await route();

    const response = await GET_DONOR_RECEIPT_FILE(
      new NextRequest(
        `https://donor.example.test/api/donor/receipt-files/${GIFT}`,
      ),
      { params: Promise.resolve({ postedGiftId: GIFT }) },
    );

    expect(response.status).toBe(503);
  });

  it("takes nothing from a query string: another organization or donor named there changes nothing", async () => {
    const { response, client } = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables: world(),
      url: `https://donor.example.test/api/donor/receipt-files/${GIFT}?tenantId=${TENANT_B}&donorId=${DONOR_B.donorId}`,
    });

    expect(response.status).toBe(200);

    for (const read of client.reads.filter(
      (entry) => entry.table !== "profiles",
    )) {
      expect(read.filters.tenant_id).toBe(TENANT_A);
    }
  });

  it("pins the route's reach for a gift without a worker or fund (W8-R45): five tables, the gift-files bucket at the row's key, no function and no write", async () => {
    const { response, client } = await download({
      person: DONOR_A,
      giftId: GIFT,
      tables: world(),
    });

    expect(response.status).toBe(200);
    expect([...new Set(readTables(client))].sort()).toEqual([
      "account_links",
      "donors",
      "gift_receipt_facts",
      "gift_receipt_files",
      "profiles",
    ]);
    expect(client.downloads).toEqual([keyOf(FILE_V1)]);
    expect(client.calls).toEqual([]);

    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/receipt-files/donor-route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).not.toMatch(/\.(insert|update|upsert|delete|upload)\(/);
    expect(source).not.toMatch(/\.rpc\(/);
  });

  it("(note 6) each refusal, the 409 and the download read exactly the tables their own path permits, with no function and no write", async () => {
    const twoDonors = world();
    twoDonors.donors.push({
      id: "00000000-0000-4000-8000-0000000000a9",
      tenant_id: TENANT_A,
      party_id: "party-a",
    });
    const noProfile = world();
    noProfile.profiles = noProfile.profiles.filter(
      (row) => row.id !== DONOR_A.profileId,
    );
    const notMade = world();
    notMade.gift_receipt_files = notMade.gift_receipt_files.filter(
      (row) => row.id !== FILE_V1,
    );
    notMade.gift_receipt_files.push(
      fileRow({ id: FILE_V1, factsId: FACTS_V1, status: "rendering" }),
    );
    const who = ["profiles", "account_links", "donors"];

    const cases: {
      name: string;
      person: Person | null;
      giftId?: string;
      tables?: Record<string, Row[]>;
      status: number;
      reads: string[];
    }[] = [
      {
        name: "a malformed id",
        person: DONOR_A,
        giftId: "x",
        status: 404,
        reads: [],
      },
      { name: "no login", person: null, status: 401, reads: [] },
      { name: "a staff login", person: STAFF, status: 404, reads: [] },
      { name: "a worker login", person: WORKER, status: 404, reads: [] },
      {
        name: "no profile",
        person: DONOR_A,
        tables: noProfile,
        status: 404,
        reads: ["profiles"],
      },
      {
        name: "no donor record",
        person: NO_DONOR_RECORD,
        status: 404,
        reads: ["profiles", "account_links"],
      },
      {
        name: "two donor records",
        person: DONOR_A,
        tables: twoDonors,
        status: 404,
        reads: who,
      },
      {
        name: "an unknown gift",
        person: DONOR_A,
        giftId: "00000000-0000-4000-8000-000000000999",
        status: 404,
        reads: [...who, "gift_receipt_facts"],
      },
      {
        name: "another organization's gift",
        person: DONOR_A,
        giftId: GIFT_B,
        status: 404,
        reads: [...who, "gift_receipt_facts"],
      },
      {
        name: "another organization's donor",
        person: OTHER_ORG_DONOR,
        status: 404,
        reads: [...who, "gift_receipt_facts"],
      },
      {
        name: "a gift now another donor's",
        person: DONOR_A,
        tables: reassigned(),
        status: 404,
        reads: [...who, "gift_receipt_facts"],
      },
      {
        name: "a file not made",
        person: DONOR_A,
        tables: notMade,
        status: 409,
        reads: [...who, "gift_receipt_facts", "gift_receipt_files"],
      },
      {
        name: "the download",
        person: DONOR_A,
        status: 200,
        reads: [...who, "gift_receipt_facts", "gift_receipt_files"],
      },
    ];

    for (const entry of cases) {
      const { response, client } = await download({
        person: entry.person,
        giftId: entry.giftId ?? GIFT,
        tables: entry.tables ?? world(),
      });

      expect(response.status, entry.name).toBe(entry.status);
      expect(readTables(client), entry.name).toEqual(entry.reads);
      expect(client.calls, entry.name).toEqual([]);
      expect(client.downloads, entry.name).toEqual(
        entry.status === 200 ? [keyOf(FILE_V1)] : [],
      );
    }
  });

  it("takes the donor record and organization only from resolveDonorPortalContext, and the gift only from the route's parameter (W8-R45)", () => {
    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/receipt-files/donor-route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).toMatch(/resolveDonorPortalContext\(/);
    expect(source.match(/auth\.tenantId/g)).toHaveLength(1);
    expect(source).toMatch(/donor\.tenant_id/);
    expect(source).toMatch(/params/);
    expect(source).not.toMatch(
      /searchParams|request\.headers|request\.nextUrl|\.json\(\)|\.formData\(|\.text\(\)/,
    );
  });

  it("is served at the donor app route by re-export only", () => {
    const source = readFileSync(
      new URL(
        "../../../../../apps/donor/app/api/donor/receipt-files/[postedGiftId]/route.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source.trim()).toBe(
      'export { GET_DONOR_RECEIPT_FILE as GET } from "@asym/api/receipt-files/donor-route";',
    );
  });
});
