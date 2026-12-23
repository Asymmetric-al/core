import { AuthClient, SupabaseClient } from "@supabase/supabase-js";
import { isDeepStrictEqual } from "node:util";
import { vi } from "vitest";
import { callerFetch } from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import type { JsonObject } from "../../../../../packages/database/types/json";

export const PORTAL_DONOR = "00000000-0000-4000-8000-000000000001";

export const receiptFixtureId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const PORTAL_DONORS = [
  { id: PORTAL_DONOR, tenant_id: "t-1", party_id: "party-1" },
  { id: receiptFixtureId(2), tenant_id: "t-2", party_id: "party-2" },
  { id: receiptFixtureId(3), tenant_id: "t-1", party_id: "party-3" },
];

export type Row = JsonObject & {
  status?: string;
  receipt_file_reissue_pending?: boolean;
  id?: string;
  tenant_id?: string;
  donor_id?: string | null;
  donation_id?: string | null;
  posted_gift_id?: string;
  p_posted_gift_ids?: string[];
  p_after?: string;
  facts_id?: string;
};

export function fixtureGiftPage(
  donations: Row[],
  postedLines: Row[],
  args: Row,
) {
  const rows = new Map<
    string,
    {
      gift_key: string;
      donation: Row | null;
      posted_lines: Row[];
      intakes_complete: boolean;
    }
  >();

  function row(key: string): NonNullable<ReturnType<typeof rows.get>> {
    const existing = rows.get(key);

    if (existing) {
      return existing;
    }

    const next = {
      gift_key: key,
      donation: null,
      posted_lines: [],
      intakes_complete: donations.length <= 250,
    };

    rows.set(key, next);

    return next;
  }

  for (const donation of donations.slice(0, 250)) {
    row(`i:${String(donation.id)}`).donation = donation;
  }

  for (const line of postedLines) {
    row(
      line.donation_id
        ? `i:${line.donation_id}`
        : `p:${String(line.posted_gift_id)}`,
    ).posted_lines.push(line);
  }

  return [...rows.values()]
    .filter((r) => r.gift_key > String(args.p_after))
    .sort((a, b) => (a.gift_key < b.gift_key ? -1 : 1))
    .slice(0, Number(args.p_limit));
}

const portalRpcBody = z.object({
  p_after: z.string().optional(),
  p_limit: z.number().optional(),
  p_posted_gift_ids: z.array(z.string()).optional(),
});

export function portalClient(
  rpc: (
    name: string,
    args: z.infer<typeof portalRpcBody>,
    params: URLSearchParams,
  ) => PromiseLike<{ data: unknown }>,
  read: (
    table: string,
    params: URLSearchParams,
    headers: Headers,
    head: boolean,
  ) => Promise<Response> | Response,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const name = defined(url.pathname.split("/").at(-1));

    if (url.pathname.includes("/rpc/")) {
      const args = portalRpcBody.parse(await new Response(init?.body).json());

      const result = await rpc(name, args, url.searchParams);

      return Response.json(result.data);
    }

    return await read(
      name,
      url.searchParams,
      new Headers(init?.headers),
      init?.method === "HEAD",
    );
  });
}

function projectedState(
  file: {
    receipt_file_reissue_pending?: JsonObject[string];
    status?: string;
  },
  reason: string | null,
) {
  if (file.receipt_file_reissue_pending === true) {
    return "reissuing";
  }

  if (file.status === "ready") {
    return "ready";
  }

  if (
    file.status === "pending" &&
    (reason === "render_failed" ||
      reason === "template_unknown" ||
      reason === "renderer_not_configured")
  ) {
    return "unavailable";
  }

  return "pending";
}

export function fixtureReceiptProjection<
  T extends {
    tenant_id?: string;
    facts_id?: string;
    status?: string;
    receipt_file_reissue_pending?: JsonObject[string];
    template_version?: JsonObject[string];
    pending_reason?: JsonObject[string];
  },
>(files: readonly T[], tenant: string, facts: string, version: unknown) {
  const template = z.number().int().positive().parse(version) > 1 ? 2 : 1;

  const matching = files.filter(
    (row) => row.tenant_id === tenant && row.facts_id === facts,
  );

  const file = matching.find((row) => row.template_version === template);

  if (!file) {
    const olderReady =
      template > 1 &&
      matching.some(
        (row) => row.template_version === 1 && row.status === "ready",
      );

    return {
      file,
      template,
      fileState: olderReady ? "unavailable" : "pending",
      reason: olderReady ? "template_unknown" : "awaiting_render",
    };
  }

  const reason = z.string().nullish().parse(file.pending_reason) ?? null;
  const fileState = projectedState(file, reason);

  return { file, template, fileState, reason };
}

export function fakeAdmin(input: {
  donations: Row[];
  postedLines: Row[];
  tables: Record<string, Row[]>;
}) {
  const reads: {
    table: string;
    filters: Record<string, string>;
    lists: Record<string, string[]>;
  }[] = [];

  let linkedParty: Row["party_id"];

  const client = portalClient(
    (fn, args) => {
      if (fn === "donor_own_record") {
        return Promise.resolve({
          data: PORTAL_DONORS.filter((row) => row.party_id === linkedParty),
        });
      }

      if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
        const donations = input.donations.filter(
          (r) =>
            (!r.tenant_id || r.tenant_id === "t-1") &&
            (!r.donor_id || r.donor_id === PORTAL_DONOR),
        );

        const postedLines = input.postedLines.filter(
          (r) =>
            (!r.tenant_id || r.tenant_id === "t-1") &&
            (!r.donor_id || r.donor_id === PORTAL_DONOR),
        );

        return Promise.resolve({
          data: fixtureGiftPage(donations, postedLines, args),
          error: null,
        });
      }

      if (fn === "donor_own_refund_entry_count") {
        return Promise.resolve({ data: 0, error: null });
      }

      if (fn === "donor_own_pledges") {
        return Promise.resolve({ data: [], error: null });
      }

      if (fn === "donor_own_news_opt_out") {
        return Promise.resolve({ data: false, error: null });
      }

      if (fn === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      if (
        fn === "donor_own_receipt_file_states" ||
        fn === "donor_own_receipt_file_projections"
      ) {
        const ids = args.p_posted_gift_ids ?? [];
        reads.push({
          table: fn,
          filters: { tenant_id: "t-1" },
          lists: { posted_gift_id: ids },
        });
        const idSet = new Set(ids);
        const latestFacts = new Map<string, Row>();

        for (const row of input.tables.gift_receipt_facts ?? []) {
          if (row.tenant_id !== "t-1") {
            continue;
          }

          const gId = String(row.posted_gift_id);

          if (!idSet.has(gId)) {
            continue;
          }

          const seen = latestFacts.get(gId);

          if (!seen || Number(row.facts_version) > Number(seen.facts_version)) {
            latestFacts.set(gId, row);
          }
        }

        const ownFacts = new Map<string, Row>();

        for (const f of latestFacts.values()) {
          if (f.donor_id === PORTAL_DONOR) {
            ownFacts.set(String(f.id), f);
          }
        }

        const rows: Row[] = [];

        for (const [fId, f] of ownFacts) {
          const { file, template, fileState, reason } =
            fixtureReceiptProjection(
              input.tables.gift_receipt_files ?? [],
              "t-1",
              fId,
              f.facts_version,
            );

          if (fn === "donor_own_receipt_file_states") {
            if (fileState === "unavailable") {
              continue;
            }

            rows.push({
              posted_gift_id: f.posted_gift_id,
              facts_id: f.id,
              facts_version: f.facts_version,
              template_version: template,
              status: file?.status ?? "pending",
              claimed_at: file?.claimed_at ?? null,
              receipt_file_reissue_pending: fileState === "reissuing",
            });
            continue;
          }

          rows.push({
            posted_gift_id: f.posted_gift_id,
            file_state: fileState,
            pending_reason: fileState === "ready" ? null : reason,
            facts_id: f.id,
            facts_version: f.facts_version,
            template_version: template,
            file_status: file ? file.status : null,
            claimed_at: file?.claimed_at ?? null,
            receipt_file_reissue_pending:
              file?.receipt_file_reissue_pending === true,
          });
        }

        return Promise.resolve({ data: rows, error: null });
      }

      return Promise.resolve({
        data:
          fn === "donor_own_lifetime" ||
          fn === "donor_portal_lifetime" ||
          fn === "donor_portal_login_lifetime"
            ? [{ given_cents: 0, gift_count: 0 }]
            : [],
        error: null,
      });
    },
    (table, params, headers, head) => {
      const filters: Record<string, string> = {};
      const lists: Record<string, string[]> = {};
      reads.push({ table, filters, lists });

      const identities = new Map(
        Object.entries({
          profiles: [
            { id: "p-1", display_name: "Dana", user_id: "u-1" },
            { id: "p-2", user_id: "u-2" },
          ],
          account_links: [
            { tenant_id: "t-1", user_id: "u-1", party_id: "party-1" },
            { tenant_id: "t-2", user_id: "u-1", party_id: "party-2" },
            { tenant_id: "t-1", user_id: "u-2", party_id: "party-3" },
          ],
        }),
      );

      const source = input.tables[table] ?? identities.get(table);
      let rows: Row[] | null = source ? [...source] : null;

      for (const [column, filter] of params) {
        if (filter.startsWith("eq.")) {
          const value = filter.slice(3);

          filters[column] = value;
          rows = rows?.filter((entry) => entry[column] === value) ?? null;
        } else if (filter.startsWith("in.(")) {
          const values = filter.slice(4, -1).split(",");

          lists[column] = values;
          rows =
            rows?.filter((entry) =>
              values.some((value) => entry[column] === value),
            ) ?? null;
        }
      }

      if (head && headers.get("prefer")?.includes("count=exact")) {
        return new Response(null, {
          headers: { "Content-Range": `*/${rows?.length ?? "*"}` },
        });
      }

      if (table === "profiles") {
        return Response.json(rows?.[0] ?? null);
      }

      if (table === "account_links") {
        linkedParty = rows?.[0]?.party_id;

        return Response.json(rows?.slice(0, 1) ?? []);
      }

      if (table === "donations") {
        return Response.json(input.donations);
      }

      const offset = params.get("offset");
      const limit = params.get("limit");

      if (rows && offset !== null && limit !== null) {
        return Response.json(
          rows.slice(Number(offset), Number(offset) + Number(limit)),
        );
      }

      return Response.json(rows);
    },
  );

  return { client, reads };
}

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

export function fileStateCases() {
  return {
    live: {
      status: "rendering",
      pending_reason: null,
      claimed_at: minutesAgo(2),
    },
    lapsed: {
      status: "rendering",
      pending_reason: null,
      claimed_at: minutesAgo(11),
    },
    unclaimed: { status: "rendering", pending_reason: null, claimed_at: null },
    waiting: {
      status: "pending",
      pending_reason: "awaiting_render",
      claimed_at: null,
    },
    held: {
      status: "pending",
      pending_reason: "renderer_not_configured",
      claimed_at: null,
    },
    failed: {
      status: "pending",
      pending_reason: "render_failed",
      claimed_at: null,
    },
    unknown: {
      status: "pending",
      pending_reason: "template_unknown",
      claimed_at: null,
    },
    norow: null,
    ready: { status: "ready", pending_reason: null, claimed_at: null },
  };
}

export const EXPECTED_FILE_STATES = {
  [receiptFixtureId(100)]: { state: "pending" },
  [receiptFixtureId(101)]: { state: "pending" },
  [receiptFixtureId(102)]: { state: "pending" },
  [receiptFixtureId(103)]: { state: "pending" },
  [receiptFixtureId(104)]: { state: "unavailable" },
  [receiptFixtureId(105)]: { state: "unavailable" },
  [receiptFixtureId(106)]: { state: "unavailable" },
  [receiptFixtureId(107)]: { state: "pending" },
  [receiptFixtureId(108)]: {
    state: "ready",
    url: `/api/donor/receipt-files/${receiptFixtureId(108)}`,
  },
};

export function portalWithFiles(cases: Record<string, Row | null>) {
  const names = Object.keys(cases);

  return fakeAdmin({
    donations: [],
    postedLines: names.map((_name, index) => ({
      tenant_id: "t-1",
      donor_id: PORTAL_DONOR,
      donation_id: null,
      posted_gift_id: receiptFixtureId(100 + index),
      legal_entity_id: "entity-1",
      fund_id: null,
      missionary_id: null,
      gift_date: "2026-03-01",
      currency: "usd",
      effective_amount_cents: 1000,
      recorded_outside_asym: false,
      is_anonymous: false,
      posted_at: "2026-03-01T00:00:00Z",
    })),
    tables: {
      gift_receipt_facts: names.map((_name, index) => ({
        id: receiptFixtureId(200 + index),
        tenant_id: "t-1",
        posted_gift_id: receiptFixtureId(100 + index),
        facts_version: 1,
        donor_id: PORTAL_DONOR,
      })),
      gift_receipt_files: names.flatMap((name, index) => {
        const file = cases[name];

        return file
          ? [
              {
                tenant_id: "t-1",
                facts_id: receiptFixtureId(200 + index),
                template_version: 1,
                receipt_file_reissue_pending: false,
                ...file,
              },
            ]
          : [];
      }),
    },
  });
}

export function fileStatesOf(snapshot: {
  donations: readonly { id: string; receiptFile?: unknown }[];
}) {
  return Object.fromEntries(
    snapshot.donations
      .filter((donation) => donation.receiptFile !== undefined)
      .map((donation) => [donation.id, donation.receiptFile]),
  );
}

export interface ReceiptReply {
  data: JsonObject[] | null;
  error: { code: string; message: string } | null;
}

interface ReceiptTransport {
  caller: Caller;
  additionalDonor?: boolean;
  fn: "staff_receipt_file_projection" | "donor_own_receipt_file_download";
  args: JsonObject;
  replies: ReceiptReply[];
  objects: Record<string, Uint8Array>;
  metadata?: Record<string, JsonObject>;
  auditError?: { code: string; message: string };
}

const AUDIT_COMMAND = "record_export_audit";

const sharedSdk =
  createFakeSupabaseClient(async () => {
    throw new Error("SDK identity check makes no requests");
  }) instanceof SupabaseClient;

export function receiptTransport(input: ReceiptTransport) {
  const cancelled: string[] = [];
  const downloads: string[] = [];
  const inspections: string[] = [];
  const sessionCalls: { fn: string; args: JsonObject }[] = [];
  const adminDbCalls: string[] = [];
  const audits: JsonObject[] = [];
  const tableNames: string[] = [];
  const rpcNames: string[] = [];

  const auth = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
  const tables = vi.spyOn(SupabaseClient.prototype, "from");
  const rpcs = vi.spyOn(SupabaseClient.prototype, "rpc");
  const startAuth = auth.mock.calls.length;
  const startTables = tables.mock.calls.length;
  const startRpc = rpcs.mock.calls.length;

  const session = callerFetch(
    input.caller,
    async (url, request) => {
      if (
        request.method !== "POST" ||
        url.pathname !== `/rest/v1/rpc/${input.fn}`
      ) {
        throw new Error(`Unexpected session request ${url.pathname}`);
      }

      const args = z.record(z.string(), z.json()).parse(await request.json());

      if (!isDeepStrictEqual(input.args, args)) {
        throw new Error("Unexpected receipt arguments");
      }

      const reply = defined(
        input.replies[Math.min(sessionCalls.length, input.replies.length - 1)],
      );

      sessionCalls.push({ fn: input.fn, args });

      return Response.json(reply.error ?? reply.data, {
        status: reply.error === null ? 200 : 400,
      });
    },
    "caller-jwt",
  );

  const transport = vi.fn<typeof fetch>(async (source, init) => {
    const request = new Request(source, init);
    const url = new URL(request.url);

    if (url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
      throw new Error("Unexpected database destination");
    }

    const key = request.headers.get("apikey");

    if (request.headers.get("authorization") !== "Bearer receipt-fixture") {
      if (key !== process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
        throw new Error("Unexpected caller key");
      }

      if (
        url.pathname === "/rest/v1/rpc/current_user_assignments" ||
        (sharedSdk && url.pathname === `/rest/v1/rpc/${input.fn}`)
      ) {
        rpcNames.push(defined(url.pathname.split("/").at(-1)));
      }

      if (url.pathname === "/rest/v1/profiles") {
        tableNames.push("profiles");
      }

      const response = await session(request);

      if (
        input.additionalDonor === true &&
        url.pathname === "/rest/v1/rpc/current_user_assignments"
      ) {
        const rows = z
          .array(z.record(z.string(), z.json()))
          .parse(await response.json());

        return Response.json([
          ...rows,
          {
            ...defined(rows[0]),
            id: "20000000-0000-4000-8000-000000000002",
            role: "donor",
            staff_role: null,
          },
        ]);
      }

      return response;
    }

    if (
      input.fn === "staff_receipt_file_projection" &&
      key === "receipt-fixture" &&
      request.method === "POST" &&
      url.pathname === `/rest/v1/rpc/${AUDIT_COMMAND}` &&
      url.searchParams.size === 0
    ) {
      audits.push(z.record(z.string(), z.json()).parse(await request.json()));

      return input.auditError
        ? Response.json(input.auditError, { status: 400 })
        : Response.json(receiptFixtureId(900 + audits.length));
    }

    if (url.pathname.startsWith("/rest/v1/")) {
      adminDbCalls.push(url.pathname);
    }

    if (key !== "receipt-fixture" || request.method !== "GET") {
      throw new Error("Unexpected privileged request");
    }

    const info = "/storage/v1/object/info/";
    const object = "/storage/v1/object/";
    const metadata = url.pathname.startsWith(`${info}gift-files/`);

    if (!metadata && !url.pathname.startsWith(`${object}gift-files/`)) {
      throw new Error(`Unexpected storage request ${url.pathname}`);
    }

    const name = url.pathname.slice(metadata ? info.length : object.length);

    if (!name.startsWith(`gift-files/${input.caller.tenantId}/`)) {
      throw new Error("Unexpected receipt tenant");
    }

    const bytes = input.objects[name];

    if (metadata) {
      inspections.push(name);
    } else {
      downloads.push(name);
    }

    if (!bytes) {
      return Response.json(
        { statusCode: "404", message: "Not found" },
        { status: 404 },
      );
    }

    if (metadata) {
      return Response.json({ metadata: input.metadata?.[name] ?? {} });
    }

    return new Response(
      new ReadableStream<Uint8Array>({
        type: "bytes",
        pull(controller) {
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
        cancel() {
          cancelled.push(name);
        },
      }),
    );
  });

  vi.stubGlobal("fetch", transport);

  function verify() {
    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline receipt request", {
          cause: result.value,
        });
      }
    }

    const callerKey = z.object({ supabaseKey: z.literal("test-anon-key") });
    const auditKey = z.object({ supabaseKey: z.literal("receipt-fixture") });

    const rpcCalls = rpcs.mock.calls.slice(startRpc).map(([name], index) => ({
      name,
      client: rpcs.mock.contexts[startRpc + index],
    }));

    for (const client of tables.mock.contexts.slice(startTables)) {
      callerKey.parse(client);
    }

    for (const { name, client } of rpcCalls) {
      (name === AUDIT_COMMAND ? auditKey : callerKey).parse(client);
    }

    const expectedKey = z.object({
      headers: z.object({
        apikey: z.union([
          z.literal("receipt-fixture"),
          z.literal("test-anon-key"),
        ]),
      }),
    });

    for (const client of auth.mock.contexts.slice(startAuth)) {
      expectedKey.parse(client);
    }

    if (
      !isDeepStrictEqual(
        tables.mock.calls.slice(startTables),
        tableNames.map((name) => [name]),
      ) ||
      !isDeepStrictEqual(
        rpcCalls
          .map(({ name }) => name)
          .filter((name) => name !== AUDIT_COMMAND),
        rpcNames,
      ) ||
      adminDbCalls.length !== 0
    ) {
      throw new Error("Unexpected SDK receipt table or RPC access");
    }
  }

  return {
    storage: { downloads, inspections, cancelled, adminDbCalls },
    audits,
    sessionCalls,
    verify,
  };
}
