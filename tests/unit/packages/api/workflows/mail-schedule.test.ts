import { SupabaseClient } from "@supabase/supabase-js";
import { isDeepStrictEqual } from "node:util";
import { getAdminClient } from "@asym/database/supabase/admin";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { EMAIL_CONSENT_RULE_VERSION } from "../../../../../packages/api/src/email/consent";
import { isString } from "../../../helpers/workflow-values";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { beforeEach, assert, describe, expect, it, vi } from "vitest";
import { runMailPart } from "../../../../../packages/api/src/email/mail-part";
import {
  mailSchedule,
  mailScheduleHandler,
  runMailParts,
} from "../../../../../packages/api/src/workflows/functions/mail-schedule";
import type { MailDependencies } from "../../../../../packages/api/src/email/gateway";
import { SUPPORT_MAIL_EVENT } from "../../../../../packages/api/src/workflows/events";

import { encryptResendApiKey } from "../../../../../packages/api/src/email/crypto";

vi.hoisted(() => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "schedule-fixture"));

const KEPT_MAIL = ["support_mail_page", "expire_support_mail"];

const otherPartOf = (url: URL) =>
  KEPT_MAIL.find((name) => url.pathname === `/rest/v1/rpc/${name}`);

let failingPart: string | undefined;

const answerOf = (part: string) =>
  part === failingPart
    ? Response.json({ message: "no connection" }, { status: 500 })
    : Response.json(
        part === "support_mail_page" ? { next: null, messages: [] } : 0,
      );

const adminClient = {
  rpc: vi.fn<(fn: string, args: JsonObject) => void>(),
  from: vi.fn<(table: string) => void>(),
};

let active: Recording | undefined;

const emailRequest = z.looseObject({
  text: z.string(),
  html: z.string(),
  tags: z.array(z.looseObject({ name: z.string(), value: z.string() })),
  attachments: z
    .array(z.looseObject({ content: z.unknown(), content_type: z.string() }))
    .optional(),
});

const delivered =
  vi.fn<(key: string | null, message: z.infer<typeof emailRequest>) => void>();

const provider = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  const url = new URL(request.url);

  if (url.origin === process.env.NEXT_PUBLIC_SUPABASE_URL) {
    if (
      request.headers.get("authorization") !== "Bearer schedule-fixture" ||
      request.headers.get("apikey") !== "schedule-fixture"
    ) {
      throw new Error("Expected workflow credentials");
    }

    if (active) {
      return await active.respond(request, url);
    }

    if (
      request.method === "POST" &&
      url.pathname === "/rest/v1/rpc/mail_delivery_sweep"
    ) {
      adminClient.rpc(
        "mail_delivery_sweep",
        jsonObjectSchema.parse(await request.json()),
      );

      return Response.json({ expired: 0, rows: [] });
    }

    const part = otherPartOf(url);

    if (part !== undefined) {
      adminClient.rpc(part, jsonObjectSchema.parse(await request.json()));

      return answerOf(part);
    }

    adminClient.from(url.pathname);
    throw new Error("An empty sweep reads no table");
  }

  if (
    request.method !== "POST" ||
    request.url !== "https://api.resend.com/emails" ||
    request.headers.get("authorization") !== "Bearer fixture-not-a-key"
  ) {
    throw new Error("Unexpected mail request");
  }

  if (delivered.mock.calls.length !== 0) {
    throw new Error("Unexpected duplicate send");
  }

  const message = emailRequest.parse(await request.json());
  delivered(request.headers.get("idempotency-key"), message);

  return Response.json({ id: "msg_1" });
});

beforeEach(() => {
  failingPart = undefined;
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "offline-fixture-sealing-key");

  vi.stubGlobal("fetch", provider);

  return () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    for (const result of provider.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected mail request", { cause: result.value });
      }
    }
  };
});

const TENANT = "11111111-1111-4111-8111-111111111111";
const GIFT = "22222222-2222-4222-8222-222222222222";
const RECORD = "33333333-3333-4333-8333-333333333333";
const DONOR = "44444444-4444-4444-8444-444444444444";
const PROFILE = "55555555-5555-4555-8555-555555555555";
const OTHER_DONOR = "66666666-6666-4666-8666-666666666666";
const MOVED = "77777777-7777-4777-8777-777777777777";
const NOTICE = "88888888-8888-4888-8888-888888888888";
const UPDATED = "99999999-9999-4999-8999-999999999999";
const WRONG_PURPOSE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WRONG_SOURCE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const KEY = `donation-receipt/${TENANT}/d/${GIFT}`;
const WRITES = new Set(["insert", "update", "upsert", "delete"]);

function sweepRow(overrides: {
  submission_key?: string;
  resend_of?: string;
  status?: string;
  requested_at?: string;
  id?: string;
  recipient_id?: string;
  purpose?: string;
  source_kind?: string;
  staged_gift_id?: string | null;
  recipient_kind?: string;
}) {
  return {
    id: RECORD,
    tenant_id: TENANT,
    purpose: "receipt",
    source_kind: "staged_gift",
    source_id: GIFT,
    staged_gift_id: GIFT,
    recipient_kind: "donor",
    recipient_id: DONOR,
    submission_key: KEY,
    status: "pending",
    requested_at: "2026-12-03T10:00:00.000Z",
    resend_of: null,
    ...overrides,
  };
}

function deps() {
  return {
    sendEmail: vi.fn<MailDependencies["sendEmail"]>(),
    readSender: vi.fn(async () => null),
    evaluateConsent: vi.fn<MailDependencies["evaluateConsent"]>(),
  } satisfies MailDependencies;
}

const FUND = "720b11ba-4287-cd78-10b8-4470f0de5ef4";
const WORKER = "21000000-0000-0000-0000-000000000001";
const PARTY = "21000000-0000-0000-0000-000000000002";
const DONOR_PARTY = "21000000-0000-0000-0000-000000000003";
const FILE_ID = "81000000-0000-0000-0000-000000000001";
const FILE_KEY = `${TENANT}/${FILE_ID}.pdf`;
const PDF = new TextEncoder().encode("%PDF-1.7 stored schedule fixture");

const digest = (input: string | Uint8Array) =>
  createHash("sha256").update(input).digest("hex");

type FileCase =
  | "ready"
  | "bigint"
  | "renamed"
  | "missing"
  | "private"
  | "foreign key"
  | "missing delivery";

function wireRead(table: string, search: string, accept: string | null = null) {
  return { table, params: [...new URLSearchParams(search)], accept };
}

const tenantFilter = `tenant_id=eq.${TENANT}`;
const singleRow = "application/vnd.pgrst.object+json";

function receiptQueries(targetKey?: string) {
  const facts = targetKey
    ? `id=eq.${FACTS}`
    : "posted_gift_id=eq.posted&order=facts_version.desc&limit=1";

  const file = targetKey
    ? `id=eq.${FILE_ID}`
    : "facts_id=eq.facts&order=template_version.desc&limit=1";

  return [
    wireRead(
      "staged_gifts",
      `select=*&id=eq.${GIFT}&${tenantFilter}`,
      singleRow,
    ),
    wireRead(
      "contribution_adjustments",
      `select=id,status,effective_values,created_at&${tenantFilter}&donation_id=eq.d&status=eq.applied&order=created_at.asc`,
    ),
    wireRead(
      "donors",
      `select=id,party_id,name,email&${tenantFilter}&id=eq.${DONOR}`,
      singleRow,
    ),
    wireRead(
      "account_links",
      `select=party_id,user_id&${tenantFilter}&party_id=in.(${DONOR_PARTY})&order=user_id.asc`,
    ),
    wireRead(
      "profiles",
      `select=display_name,first_name,last_name&id=eq.${PROFILE}`,
    ),
    wireRead(
      "donors",
      `select=do_not_email,do_not_contact&id=eq.${DONOR}&${tenantFilter}&limit=1`,
    ),
    wireRead(
      "email_suppressions",
      `select=id,suppression_type,group_id&${tenantFilter}&email=eq.giver@example.test&limit=151`,
    ),
    wireRead(
      "email_send_logs",
      `select=id,status,idempotency_key,resend_of,metadata&${tenantFilter}&purpose=eq.receipt&staged_gift_id=eq.${GIFT}&source_kind=eq.staged_gift&source_id=eq.${GIFT}&idempotency_key=eq.${targetKey ?? KEY}&order=requested_at.desc,id.desc&limit=1`,
    ),
    wireRead(
      "posted_gifts",
      `select=id&${tenantFilter}&donation_id=eq.d&staged_gift_id=eq.${GIFT}`,
    ),
    wireRead(
      "gift_receipt_facts",
      `select=id,donor_id,receipt_number,facts_version,fact_reason,donor_legal_name,currency,gift_date,total_amount_cents,lines_snapshot&${tenantFilter}&${facts}`,
    ),
    wireRead(
      "gift_receipt_files",
      `select=id,facts_id,template_version,status,storage_key,sha256,byte_size,receipt_file_reissue_pending,prior_delivery_event_id,prior_delivery_checked_at&${tenantFilter}&${file}`,
    ),
    wireRead(
      "funds",
      `select=id,missionary_id&${tenantFilter}&id=in.(${FUND})`,
    ),
    wireRead(
      "missionaries",
      `select=id,party_id,worker_public_name&${tenantFilter}&id=in.(${WORKER})`,
    ),
    wireRead(
      "parties",
      `select=id,security_level,do_not_publish&${tenantFilter}&id=in.(${PARTY})`,
    ),
    wireRead(
      "gift_receipt_files",
      `select=receipt_file_frozen_projection&${tenantFilter}&storage_key=eq.${FILE_KEY}`,
    ),
  ];
}

type QueryCalls = [string, unknown[]][];

function recordingClient(
  rows: ReturnType<typeof sweepRow>[],
  overrides: {
    file?: FileCase;
    targetKey?: string;
    tables?: JsonObject;
    answers?: Record<string, JsonObject | string>;
    sender?: boolean;
  } = {},
) {
  const rpcs: [string, JsonObject][] = [];
  const reads: { table: string; calls: [string, unknown[]][] }[] = [];
  const wireReads: ReturnType<typeof wireRead>[] = [];
  const objectReads: [string, string, string][] = [];

  const tableRows: JsonObject = {
    tenant_email_settings: {
      id: "settings",
      tenant_id: TENANT,
      is_connected: true,
      domain_authenticated: true,
      resend_api_key_encrypted: encryptResendApiKey("fixture-not-a-key"),
      default_from_email: "receipts@example.test",
      default_from_name: "Receipts",
      reply_to_email: null,
    },
    staged_gifts: {
      id: GIFT,
      tenant_id: TENANT,
      donation_id: "d",
      donor_id: DONOR,
      amount: 2500,
      currency: "usd",
      intake_format: overrides.file ? "line_based" : "legacy_header",
      status: overrides.file ? "posted" : "received",
    },
    donors: {
      id: DONOR,
      party_id: DONOR_PARTY,
      name: null,
      email: "giver@example.test",
      do_not_email: false,
      do_not_contact: false,
    },
    account_links: [{ party_id: DONOR_PARTY, user_id: PROFILE }],
    profiles: { email: "giver.before@example.test", display_name: "Giver" },
    email_suppressions: [],
    contribution_adjustments: [],
    email_send_logs:
      overrides.file === "missing delivery"
        ? null
        : {
            id: RECORD,
            status: "pending",
            idempotency_key: KEY,
            metadata: overrides.file ? { receipt_attachment_version: 1 } : {},
          },
    posted_gifts: { id: "posted" },
    gift_receipt_facts: {
      id: "facts",
      donor_id: DONOR,
      receipt_number: 1,
      facts_version: 1,
      fact_reason: "initial",
      donor_legal_name: "Giver",
      currency: "usd",
      gift_date: "2026-12-03",
      total_amount_cents: 2500,
      lines_snapshot:
        overrides.file === "renamed"
          ? [{ line_number: 1, missionary_id: WORKER, label: "Public name" }]
          : [{ line_number: 1, fund_id: FUND }],
    },
    gift_receipt_files: {
      id: FILE_ID,
      status: "ready",
      receipt_file_frozen_projection:
        overrides.file === "renamed"
          ? digest(JSON.stringify([[1, "Public name"]]))
          : null,
      sha256: digest(PDF),
      byte_size: overrides.file === "bigint" ? String(PDF.length) : PDF.length,
      storage_key:
        overrides.file === "foreign key"
          ? `${OTHER_DONOR}/${FILE_ID}.pdf`
          : FILE_KEY,
    },
    funds: [{ id: FUND, missionary_id: WORKER }],
    missionaries: [
      {
        id: WORKER,
        party_id: PARTY,
        worker_public_name:
          overrides.file === "renamed" ? "Changed public name" : "Public name",
      },
    ],
    parties: [
      {
        id: PARTY,
        security_level: "standard",
        do_not_publish: overrides.file === "private",
      },
    ],
    ...overrides.tables,
  };

  if (overrides.sender === false) {
    tableRows.tenant_email_settings = null;
  }

  const answers = new Map<string, JsonObject | string>(
    Object.entries({
      mail_delivery_sweep: { expired: 1, rows },
      mail_delivery_open_anchored: {
        id: RECORD,
        status: "pending",
        created: false,
        requested_at: "2026-12-03T10:00:00.000Z",
      },
      mail_delivery_claim_anchored: {
        id: RECORD,
        claimed: true,
        status: "submitting",
        submission_key: KEY,
      },
      mail_delivery_settle_anchored: {
        id: RECORD,
        status: "sent",
        message_id: "msg_1",
      },
      ...overrides.answers,
    }),
  );

  function rpc(fn: string, args: JsonObject) {
    rpcs.push([fn, args]);

    if (fn === "mail_suppression_key") {
      return {
        data: z.string().parse(args.raw).trim().toLowerCase(),
        error: null,
      };
    }

    if (fn === "mail_read_tenant_sender") {
      return { data: tableRows.tenant_email_settings ?? null, error: null };
    }

    if (fn === "record_mail_suppression_audit") {
      return { data: "audit", error: null };
    }

    const data = answers.get(fn);

    if (data !== undefined && !isString(data) && "refusedWith" in data) {
      return { data: null, error: data.refusedWith };
    }

    if (data === undefined || data === "") {
      throw new Error(`Unexpected mail RPC ${fn}`);
    }

    return { data, error: null };
  }

  async function respond(request: Request, url: URL) {
    const part = otherPartOf(url);

    if (part !== undefined) {
      return answerOf(part);
    }

    if (url.pathname.startsWith("/rest/v1/rpc/") && request.method === "POST") {
      const fn = url.pathname.slice("/rest/v1/rpc/".length);
      const result = rpc(fn, jsonObjectSchema.parse(await request.json()));

      return Response.json(result.error ?? result.data, {
        status: result.error === null ? 200 : 400,
      });
    }

    if (request.method !== "GET") {
      throw new Error("Unexpected mail write");
    }

    if (url.pathname === `/storage/v1/object/info/gift-files/${FILE_KEY}`) {
      objectReads.push(["info", "gift-files", FILE_KEY]);

      if (overrides.file === "missing") {
        return Response.json({ statusCode: "404" }, { status: 404 });
      }

      return Response.json({
        metadata: {
          receiptProjection: digest(JSON.stringify([[1, "Public name"]])),
        },
      });
    }

    if (url.pathname === `/storage/v1/object/gift-files/${FILE_KEY}`) {
      objectReads.push(["download", "gift-files", FILE_KEY]);

      return new Response(PDF);
    }

    const table = url.pathname.slice("/rest/v1/".length);

    if (
      !url.pathname.startsWith("/rest/v1/") ||
      !Object.hasOwn(tableRows, table)
    ) {
      throw new Error(`Unexpected schedule read ${url.pathname}`);
    }

    wireReads.push({
      table,
      params: [...url.searchParams],
      accept: request.headers.get("accept"),
    });

    for (const [key, value] of url.searchParams) {
      if (
        !["select", "limit", "order"].includes(key) &&
        !value.startsWith("eq.") &&
        !value.startsWith("in.(")
      ) {
        throw new Error(`Unexpected mail predicate ${key}`);
      }
    }

    const read = defined(reads.findLast((entry) => entry.table === table));
    const data = tableRows[table] ?? null;

    if (read.calls.some(([name]) => name === "maybeSingle")) {
      return Response.json(data === null ? [] : [data]);
    }

    return Response.json(data);
  }

  return {
    rpcs,
    reads,
    objectReads,
    respond,
    wireReads,
    queries: receiptQueries(overrides.targetKey),
  };
}

const unique = (values: unknown[]) =>
  [...new Set(values)].sort((left, right) => {
    const a = String(left);
    const b = String(right);

    if (a === b) {
      return 0;
    }

    return a < b ? -1 : 1;
  });

const READ_TABLES = [
  "account_links",
  "contribution_adjustments",
  "donors",
  "email_send_logs",
  "email_suppressions",
  "profiles",
  "staged_gifts",
];

type Recording = ReturnType<typeof recordingClient>;

const methodsOf = (client: Recording) =>
  client.reads.flatMap((read) => read.calls.map(([m]) => m));

const writesOf = (client: Recording) =>
  client.reads.flatMap((read) =>
    read.calls
      .filter(([m]) => WRITES.has(m))
      .map(([m, args]) => ({ table: read.table, method: m, row: args[0] })),
  );

async function underAdmin(client: Recording, dependencies?: MailDependencies) {
  const sdk = defined(getAdminClient().client);
  const from = sdk.from.bind(sdk);
  const expectedReads: (ReturnType<typeof wireRead> | undefined)[] = [];

  const procedures = vi.spyOn(SupabaseClient.prototype, "rpc");

  const observation = vi.spyOn(sdk, "from").mockImplementation((table) => {
    const calls: QueryCalls = [];
    const read = { table, calls, predicates: (): QueryCalls => [] };
    const query = from(table);

    const writes = {
      insert: vi.spyOn(query, "insert"),
      update: vi.spyOn(query, "update"),
      upsert: vi.spyOn(query, "upsert"),
      delete: vi.spyOn(query, "delete"),
    };

    client.reads.push({
      table,
      get calls() {
        return [
          ...read.calls,
          ...read.predicates(),
          ...Object.entries(writes).flatMap(([method, spy]) =>
            spy.mock.calls.map((values): QueryCalls[number] => [
              method,
              values,
            ]),
          ),
        ];
      },
    });

    const select = query.select.bind(query);
    vi.spyOn(query, "select").mockImplementation((...args) => {
      calls.push(["select", args]);
      const filters = select<string, unknown>(...args);

      const projection = (args[0] ?? "*").replaceAll(" ", "");
      expectedReads.push(
        client.queries.find(
          (expected) =>
            expected.table === table && expected.params[0]?.[1] === projection,
        ),
      );

      const observed = {
        neq: vi.spyOn(filters, "neq"),
        is: vi.spyOn(filters, "is"),
        not: vi.spyOn(filters, "not"),
        or: vi.spyOn(filters, "or"),
        filter: vi.spyOn(filters, "filter"),
        range: vi.spyOn(filters, "range"),
        eq: vi.spyOn(filters, "eq"),
        in: vi.spyOn(filters, "in"),
        limit: vi.spyOn(filters, "limit"),
        order: vi.spyOn(filters, "order"),
        single: vi.spyOn(filters, "single"),
        maybeSingle: vi.spyOn(filters, "maybeSingle"),
      };

      read.predicates = () =>
        Object.entries(observed)
          .flatMap(([method, spy]) =>
            spy.mock.calls.map((values, index) => ({
              method,
              values,
              order: defined(spy.mock.invocationCallOrder[index]),
            })),
          )
          .sort((left, right) => left.order - right.order)
          .map(({ method, values }): QueryCalls[number] => [method, values]);

      return filters;
    });

    return query;
  });

  active = client;

  try {
    const result = dependencies
      ? await runMailPart({ supabaseAdmin: sdk, deps: dependencies })
      : await mailScheduleHandler();

    assert.deepEqual(writesOf(client), []);
    assert.lengthOf(expectedReads, observation.mock.calls.length);
    assert.deepEqual(client.wireReads, expectedReads);

    if (
      procedures.mock.contexts.some((context) => context !== sdk) ||
      !isDeepStrictEqual(
        procedures.mock.calls.map(([name]) => name),
        [
          ...(dependencies ? [] : KEPT_MAIL),
          ...client.rpcs.map(([name]) => name),
        ],
      )
    ) {
      throw new Error("Unmatched SDK mail RPC");
    }

    return result;
  } finally {
    active = undefined;
    procedures.mockRestore();
    observation.mockRestore();
  }
}

async function allowedRun(file?: FileCase) {
  const client = recordingClient(
    [
      sweepRow({}),
      sweepRow({ id: MOVED, recipient_id: OTHER_DONOR }),
      sweepRow({
        id: NOTICE,
        purpose: "correction_notice",
        source_kind: "operation_audit_event",
        staged_gift_id: null,
        recipient_kind: "profile",
      }),
      sweepRow({
        id: UPDATED,
        purpose: "updated_receipt",
        source_kind: "receipt_snapshot",
      }),
      sweepRow({ id: WRONG_PURPOSE, purpose: "updated_receipt" }),
      sweepRow({ id: WRONG_SOURCE, source_kind: "receipt_snapshot" }),
    ],
    { file },
  );

  delivered.mockClear();

  return { client, result: await underAdmin(client) };
}

async function refusedRun() {
  const client = recordingClient([sweepRow({})], {
    tables: {
      donors: {
        id: DONOR,
        party_id: DONOR_PARTY,
        name: null,
        email: "giver@example.test",
        do_not_email: false,
        do_not_contact: true,
      },
    },
    answers: {
      mail_delivery_claim_anchored: {
        id: RECORD,
        claimed: false,
        refused: true,
        status: "suppressed",
        error_code: "do_not_contact",
      },
    },
  });

  delivered.mockReset();

  return { client, result: await underAdmin(client) };
}

const FACTS = "f1000000-0000-4000-8000-000000000001";
const TARGET_KEY = `receipt-reissue/${FACTS}`;
const REPLACES = "This receipt replaces any earlier receipt for this gift.";
const CLOCK = "2026-12-03T10:00:00.000Z";

const PINS = {
  receipt_target: FACTS,
  receipt_facts_id: FACTS,
  receipt_facts_version: "2",
  receipt_file_id: FILE_ID,
  receipt_template_version: "2",
  receipt_sha256: digest(PDF),
};

function dueTarget(overrides: JsonObject = {}) {
  return {
    tenant_id: TENANT,
    staged_gift_id: GIFT,
    posted_gift_id: "posted",
    donor_id: DONOR,
    mail_reason: "money",
    facts_id: FACTS,
    facts_version: 2,
    file_id: FILE_ID,
    template_version: 2,
    sha256: digest(PDF),
    ...overrides,
  };
}

function targetClient(
  input: {
    rows?: ReturnType<typeof sweepRow>[];
    targets?: JsonObject[];
    sender?: boolean;
    prior?: boolean;
    fileSha?: string;
    log?: JsonObject | null;
    answers?: Record<string, JsonObject>;
  } = {},
) {
  return recordingClient(input.rows ?? [], {
    file: "ready",
    sender: input.sender,
    targetKey: input.rows?.[0]?.submission_key ?? TARGET_KEY,
    tables: {
      email_send_logs: input.log ?? null,
      gift_receipt_facts: {
        id: FACTS,
        donor_id: DONOR,
        receipt_number: 7,
        facts_version: 2,
        fact_reason: "refund",
        donor_legal_name: "Giver",
        currency: "usd",
        gift_date: "2026-12-03",
        total_amount_cents: 1500,
        lines_snapshot: [{ line_number: 1, fund_id: FUND }],
      },
      gift_receipt_files: {
        id: FILE_ID,
        facts_id: FACTS,
        template_version: 2,
        status: "ready",
        receipt_file_frozen_projection: null,
        sha256: input.fileSha ?? digest(PDF),
        byte_size: PDF.length,
        storage_key: FILE_KEY,
        prior_delivery_event_id: input.prior === false ? null : "evt-1",
        prior_delivery_checked_at: "2026-12-03T09:00:00.000Z",
      },
    },
    answers: {
      mail_delivery_sweep: {
        expired: 0,
        rows: input.rows ?? [],
        targets: input.targets ?? [dueTarget()],
      },
      mail_receipt_clock: CLOCK,
      mail_delivery_open_anchored: {
        id: RECORD,
        status: "pending",
        created: true,
        requested_at: CLOCK,
      },
      mail_delivery_claim_anchored: {
        id: RECORD,
        claimed: true,
        status: "submitting",
        submission_key: TARGET_KEY,
      },
      mail_delivery_defer_target_anchored: { deferred: true },
      ...input.answers,
    },
  });
}

async function targetRun(input: Parameters<typeof targetClient>[0] = {}) {
  const client = targetClient(input);

  delivered.mockClear();

  return { client, result: await underAdmin(client) };
}

async function takeoverRun() {
  return await targetRun({
    rows: [sweepRow({ submission_key: TARGET_KEY })],
    targets: [],
    log: {
      id: RECORD,
      status: "pending",
      idempotency_key: TARGET_KEY,
      metadata: { ...PINS, receipt_attachment_version: 1 },
    },
    answers: {
      mail_delivery_open_anchored: {
        id: RECORD,
        status: "pending",
        created: false,
        requested_at: CLOCK,
      },
    },
  });
}

const callsOn = (client: Recording, table: string) =>
  client.reads.filter((r) => r.table === table).flatMap((r) => r.calls);

const deferArgs = (reason: string) => [
  "mail_delivery_defer_target_anchored",
  {
    p_expected_tenant_id: TENANT,
    p_source_id: GIFT,
    p_facts_id: FACTS,
    p_reason: reason,
  },
];

describe("AL-2681 P3: the mail schedule takes up delivery records that ended part way", () => {
  const step = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("the mail schedule takes no step");
      },
    },
  );

  const { fn: handler } = z
    .object({
      fn: z.function({
        input: [
          z.object({
            event: z.object({ name: z.string() }),
            step: z.unknown(),
          }),
        ],
      }),
    })
    .parse(mailSchedule);

  it("runs every 30 minutes or when Support asks, once at a time, with no retries of its own", () => {
    expect(mailSchedule.opts.id).toBe("mail-schedule");
    expect(mailSchedule.opts.triggers).toEqual([
      { cron: "*/30 * * * *" },
      { event: SUPPORT_MAIL_EVENT },
    ]);
    expect(mailSchedule.opts.retries).toBe(0);
    expect(mailSchedule.opts.concurrency).toEqual([{ limit: 1 }]);
  });

  it("W8-R42: its registered handler takes no step", async () => {
    adminClient.rpc.mockClear();
    const sdk = defined(getAdminClient().client);
    const tables = vi.spyOn(sdk, "from");
    const procedures = vi.spyOn(SupabaseClient.prototype, "rpc");

    await expect(
      handler({ event: { name: "inngest/scheduled.timer" }, step }),
    ).resolves.toMatchObject({ listed: 0 });
    expect(tables).not.toHaveBeenCalled();
    expect(procedures.mock.calls.map(([name]) => name)).toEqual([
      ...KEPT_MAIL,
      "mail_delivery_sweep",
    ]);
    expect(adminClient.rpc.mock.calls.map((call) => call[0])).toEqual([
      ...KEPT_MAIL,
      "mail_delivery_sweep",
    ]);
  });

  it.each(KEPT_MAIL)(
    "still lists the mail when %s fails for the mail that Support keeps, and reports that afterwards",
    async (part) => {
      adminClient.rpc.mockClear();
      failingPart = part;

      await expect(mailScheduleHandler()).rejects.toThrow(
        `${part}: no connection`,
      );
      expect(adminClient.rpc.mock.calls.map(([name]) => name)).toEqual([
        ...KEPT_MAIL,
        "mail_delivery_sweep",
      ]);
    },
  );

  it("its handler returns what the run returns", async () => {
    const run = vi.fn(async () => ({ expired: 0, listed: 0 }));
    await expect(mailScheduleHandler(run)).resolves.toEqual({
      expired: 0,
      listed: 0,
    });
    expect(run).toHaveBeenCalledOnce();
  });

  it("AL-1743: takes up support replies also when the receipts stop with an error, and reports that error", async () => {
    const supportReplies = vi.fn(async () => ({ listed: 1 }));

    await expect(
      runMailParts({
        receipts: () => Promise.reject(new Error("The receipts stopped")),
        supportReplies,
      }),
    ).rejects.toThrow("The receipts stopped");
    expect(supportReplies).toHaveBeenCalledOnce();
  });

  it("its default run asks the sweep for a bounded list with the workflow's admin client and calls nothing when the list is empty", async () => {
    adminClient.rpc.mockClear();
    const sdk = defined(getAdminClient().client);
    const tables = vi.spyOn(sdk, "from");
    const procedures = vi.spyOn(SupabaseClient.prototype, "rpc");
    const result = await mailScheduleHandler();
    expect(adminClient.rpc.mock.calls).toEqual([
      ["support_mail_page", { p_limit: 100, p_asked: [], p_since: null }],
      ["expire_support_mail", { p_limit: 1000 }],
      [
        "mail_delivery_sweep",
        { p_limit: 100, p_purpose: "receipt", p_source_kind: "staged_gift" },
      ],
    ]);
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(tables).not.toHaveBeenCalled();
    expect(procedures.mock.calls).toEqual(adminClient.rpc.mock.calls);
    expect(result).toMatchObject({
      expired: 0,
      listed: 0,
      failures: 0,
      supportMail: { asked: 0, delivered: 0, failed: 0, finished: true },
      supportMailEmptied: 0,
    });
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    vi.resetModules();

    const { mailScheduleHandler: unavailable } =
      await import("../../../../../packages/api/src/workflows/functions/mail-schedule");

    await expect(unavailable()).rejects.toThrow(
      "mail_schedule_admin_client_unavailable: Admin endpoints are disabled because SUPABASE_SERVICE_ROLE_KEY is not configured.",
    );
  });

  it("W8-R42a pin: with its default dependencies the run calls only the mail_delivery functions sweep, open, claim and settle, the sender reader public.mail_read_tenant_sender and the address key public.mail_suppression_key, writes nothing, and rebuilds an older attachment-free delivery under the swept record's organization; a notice, an updated receipt, a wrong purpose and a wrong source kind each reach nothing (D-18: AL-2677 WP4b Wave 3: the sender is read through the mail hub's service_role reader, not a tenant_email_settings select; D-18, AL-2678 WP5-Expand: the rebuild finds the donor's login through the account link on the donor's Party, never donors.profile_id, so it also reads account_links)", async () => {
    const { client, result } = await allowedRun();

    expect(client.objectReads).toEqual([]);
    expect(
      client.reads.find((r) => r.table === "email_send_logs")?.calls,
    ).toEqual(
      expect.arrayContaining([
        ["eq", ["tenant_id", TENANT]],
        ["eq", ["staged_gift_id", GIFT]],
        ["eq", ["source_kind", "staged_gift"]],
        ["eq", ["source_id", GIFT]],
        ["eq", ["purpose", "receipt"]],
        ["eq", ["idempotency_key", KEY]],
      ]),
    );
    expect(writesOf(client)).toEqual([]);
    expect(client.rpcs[0]).toEqual([
      "mail_delivery_sweep",
      { p_limit: 100, p_purpose: "receipt", p_source_kind: "staged_gift" },
    ]);
    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_read_tenant_sender",
      "mail_suppression_key",
      "mail_delivery_open_anchored",
      "mail_delivery_claim_anchored",
      "mail_delivery_settle_anchored",
      "mail_delivery_claim_anchored",
    ]);
    expect(unique(client.rpcs.map(([fn]) => fn))).toEqual([
      "mail_delivery_claim_anchored",
      "mail_delivery_open_anchored",
      "mail_delivery_settle_anchored",
      "mail_delivery_sweep",
      "mail_read_tenant_sender",
      "mail_suppression_key",
    ]);
    expect(client.rpcs[1]).toEqual([
      "mail_read_tenant_sender",
      { p_tenant_id: TENANT },
    ]);
    expect(client.rpcs[2]).toEqual([
      "mail_suppression_key",
      { raw: "giver@example.test" },
    ]);
    expect(unique(client.reads.map((read) => read.table))).toEqual(READ_TABLES);
    expect(unique(methodsOf(client))).toEqual([
      "eq",
      "in",
      "limit",
      "maybeSingle",
      "order",
      "select",
      "single",
    ]);
    expect(client.reads.every((read) => read.calls[0]?.[0] === "select")).toBe(
      true,
    );

    for (const read of client.reads.filter((r) => r.table !== "profiles")) {
      expect(read.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
    }

    for (const read of client.reads.filter((r) => r.table === "profiles")) {
      expect(read.calls.filter(([m]) => m === "eq")).toEqual([
        ["eq", ["id", PROFILE]],
      ]);
    }

    const tenantFilters = client.reads.flatMap((read) =>
      read.calls
        .filter(([m, args]) => m === "eq" && args[0] === "tenant_id")
        .map(([, args]) => args[1]),
    );

    expect(unique(tenantFilters)).toEqual([TENANT]);
    expect(
      unique(
        client.rpcs
          .slice(1)
          .filter(
            ([fn]) =>
              fn !== "mail_suppression_key" &&
              fn !== "mail_read_tenant_sender" &&
              fn !== "record_mail_suppression_audit",
          )
          .map(([, args]) => args.p_expected_tenant_id),
      ),
    ).toEqual([TENANT]);
    expect(client.rpcs[6]).toEqual([
      "mail_delivery_claim_anchored",
      {
        p_expected_tenant_id: TENANT,
        p_id: MOVED,
        p_source_id: GIFT,
        p_request_digest: "",
        p_take_up: false,
        p_withhold: null,
        p_refusal_message: null,
        p_consent: null,
      },
    ]);
    const reached = JSON.stringify([client.rpcs, client.reads]);

    for (const id of [NOTICE, UPDATED, WRONG_PURPOSE, WRONG_SOURCE]) {
      expect(reached).not.toContain(id);
    }

    expect(delivered).toHaveBeenCalledOnce();
    const firstCall = delivered.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toBe(KEY);
    expect(firstCall[1]).toMatchObject({
      tags: [{ name: "asym_record", value: "1" }],
    });
    expect(result).toMatchObject({
      expired: 1,
      listed: 6,
      skipped: 4,
      called: 1,
      sent: 1,
      abandoned: 1,
      failures: 0,
    });
  });

  it("uses the numeric value of the stored BIGINT byte length", async () => {
    const { result } = await allowedRun("bigint");
    expect(result).toMatchObject({ called: 1, sent: 1, failures: 0 });
    const firstCall1 = delivered.mock.calls[0];
    assert.isDefined(firstCall1);
    const attachments = firstCall1[1].attachments;
    assert.isDefined(attachments);
    const [attachment] = attachments;
    assert.isDefined(attachment);
    expect(attachment.content).toEqual(Buffer.from(PDF).toJSON());
  });

  it("returns a first claim to pending when its deferred PDF cannot be read before the provider call", async () => {
    const client = recordingClient([sweepRow({})], {
      file: "missing",
      tables: {
        contribution_adjustments: [
          {
            id: "change",
            status: "applied",
            created_at: "2026-12-04T00:00:00Z",
            effective_values: { amountCents: 1000 },
          },
        ],
      },
      answers: {
        mail_delivery_claim_anchored: {
          id: RECORD,
          claimed: true,
          repeat: false,
          claimed_at: "2026-12-05T00:00:00Z",
          submission_key: KEY,
        },
      },
    });

    delivered.mockClear();
    await expect(underAdmin(client)).resolves.toMatchObject({
      called: 0,
      failures: 1,
    });
    expect(client.rpcs).toContainEqual([
      "mail_delivery_settle_anchored",
      expect.objectContaining({
        p_id: RECORD,
        p_outcome: "preflight_failed",
        p_claimed_at: "2026-12-05T00:00:00Z",
      }),
    ]);
    expect(delivered).not.toHaveBeenCalled();
  });

  it("lets the anchored claim end a superseded active PDF before any provider call", async () => {
    const client = recordingClient([sweepRow({})], {
      file: "ready",
      tables: {
        contribution_adjustments: [
          {
            id: "correction",
            status: "applied",
            created_at: "2026-12-04T00:00:00Z",
            effective_values: { amountCents: 1000 },
          },
        ],
      },
      answers: {
        mail_delivery_claim_anchored: {
          id: RECORD,
          claimed: false,
          withheld: true,
          status: "not_sent",
          error_code: "receipt_superseded",
        },
      },
    });

    delivered.mockClear();
    await expect(underAdmin(client)).resolves.toMatchObject({
      called: 0,
      withheld: 1,
      failures: 0,
    });
    expect(
      client.rpcs.filter(([n]) => n === "mail_delivery_claim_anchored"),
    ).toHaveLength(1);
    expect(client.objectReads).toEqual([]);
    expect(delivered).not.toHaveBeenCalled();
  });

  it("W8-R42a: PDF recovery follows the stored gift, file and publication references inside the swept organization (D-18, AL-2678 WP5-Expand: and the account link on the donor's Party; D-18, AL-2681 RC1-9: the file read also takes the file's facts, template and frozen proof of an earlier delivery, which decides the replacement sentence)", async () => {
    const { client, result } = await allowedRun("ready");
    expect(result).toMatchObject({ sent: 1, failures: 0 });
    const firstCall2 = delivered.mock.calls[0];
    assert.isDefined(firstCall2);
    expect(firstCall2[0]).toBe(KEY);
    expect(firstCall2[1]).toMatchObject({
      attachments: [
        { content: Buffer.from(PDF).toJSON(), content_type: "application/pdf" },
      ],
    });

    const projected = {
      email_send_logs: [
        ["select", ["id,status,idempotency_key,resend_of,metadata"]],
        ["eq", ["purpose", "receipt"]],
        ["eq", ["staged_gift_id", GIFT]],
        ["eq", ["source_kind", "staged_gift"]],
        ["eq", ["source_id", GIFT]],
        ["eq", ["idempotency_key", KEY]],
        ["order", ["requested_at", { ascending: false }]],
        ["order", ["id", { ascending: false }]],
        ["limit", [1]],
        ["maybeSingle", []],
      ],
      posted_gifts: [
        ["select", ["id"]],
        ["eq", ["donation_id", "d"]],
        ["eq", ["staged_gift_id", GIFT]],
        ["maybeSingle", []],
      ],
      gift_receipt_facts: [
        [
          "select",
          [
            "id, donor_id, receipt_number, facts_version, fact_reason, donor_legal_name, currency, gift_date, total_amount_cents, lines_snapshot",
          ],
        ],
        ["eq", ["posted_gift_id", "posted"]],
        ["order", ["facts_version", { ascending: false }]],
        ["limit", [1]],
        ["maybeSingle", []],
      ],
      gift_receipt_files: [
        [
          "select",
          [
            "id, facts_id, template_version, status, storage_key, sha256, byte_size, receipt_file_reissue_pending, prior_delivery_event_id, prior_delivery_checked_at",
          ],
        ],
        ["eq", ["facts_id", "facts"]],
        ["order", ["template_version", { ascending: false }]],
        ["limit", [1]],
        ["maybeSingle", []],
      ],
      funds: [
        ["select", ["id, missionary_id"]],
        ["in", ["id", [FUND]]],
      ],
      missionaries: [
        ["select", ["id, party_id, worker_public_name"]],
        ["in", ["id", [WORKER]]],
      ],
      parties: [
        ["select", ["id, security_level, do_not_publish"]],
        ["in", ["id", [PARTY]]],
      ],
    } satisfies Record<string, [string, unknown[]][]>;

    expect(unique(client.reads.map((r) => r.table))).toEqual(
      unique([...READ_TABLES, ...Object.keys(projected)]),
    );

    for (const [table, predicates] of Object.entries(projected)) {
      const reads = client.reads.filter((r) => r.table === table);
      expect(reads).toHaveLength(1);
      const [select, ...filters] = predicates;
      const read1 = reads[0];
      assert.isDefined(read1);
      expect(read1.calls).toEqual([
        select,
        ["eq", ["tenant_id", TENANT]],
        ...filters,
      ]);
    }

    expect(client.objectReads).toEqual([
      ["info", "gift-files", FILE_KEY],
      ["download", "gift-files", FILE_KEY],
    ]);
    expect(writesOf(client)).toEqual([]);
  });

  it("takes up a renamed worker's PDF only after checking the stored file in the swept tenant", async () => {
    const { client, result } = await allowedRun("renamed");
    expect(result).toMatchObject({ called: 1, sent: 1 });

    const frozen = client.reads.filter((read) =>
      read.calls.some(
        ([op, args]) =>
          op === "select" && args[0] === "receipt_file_frozen_projection",
      ),
    );

    expect(frozen).toEqual([
      {
        table: "gift_receipt_files",
        calls: [
          ["select", ["receipt_file_frozen_projection"]],
          ["eq", ["tenant_id", TENANT]],
          ["eq", ["storage_key", FILE_KEY]],
          ["maybeSingle", []],
        ],
      },
    ]);
  });

  it.each(["missing", "private", "foreign key", "missing delivery"] as const)(
    "makes no provider call for a PDF attempt with %s evidence",
    async (problem) => {
      const { client, result } = await allowedRun(problem);

      if (problem === "private") {
        assert.notDeepInclude(
          client.reads.flatMap((read) => read.calls),
          ["select", ["receipt_file_frozen_projection"]],
        );
      }

      expect(delivered).not.toHaveBeenCalled();
      expect(result).toMatchObject({ called: 0, sent: 0 });
      expect(client.objectReads).toEqual(
        problem === "missing" || problem === "private"
          ? [["info", "gift-files", FILE_KEY]]
          : [],
      );
      expect(writesOf(client)).toEqual([]);
    },
  );

  it.each([
    ["restricted", false, null, 0],
    ["high_risk", false, null, 0],
    ["restricted", true, "Public name", 0],
    ["high_risk", true, "Public name", 0],
    ["restricted", false, "Public name", 1],
    ["high_risk", false, "Public name", 1],
  ])(
    "for a %s worker with do_not_publish %s and the public name %s, mails %i PDFs that print that name",
    async (level, doNotPublish, publicName, sent) => {
      const client = recordingClient([sweepRow({})], {
        file: "ready",
        tables: {
          missionaries: [
            { id: WORKER, party_id: PARTY, worker_public_name: publicName },
          ],
          parties: [
            { id: PARTY, security_level: level, do_not_publish: doNotPublish },
          ],
        },
      });

      delivered.mockClear();

      await expect(underAdmin(client)).resolves.toMatchObject({
        called: sent,
        sent,
      });
      expect(delivered).toHaveBeenCalledTimes(sent);
      expect(client.objectReads).toEqual([
        ["info", "gift-files", FILE_KEY],
        ...(sent ? [["download", "gift-files", FILE_KEY]] : []),
      ]);
    },
  );

  it("W8-R42a pin: a refusal at take-up makes no call and writes one audit_logs row through public.record_mail_suppression_audit, anchored on the suppressed record; it reads only what an allowed run reads (D-18: AL-2677 WP4b Wave 3 ruling 2: the suppression audit is a service_role command, not a system audit logger insert)", async () => {
    const { client, result } = await refusedRun();

    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_read_tenant_sender",
      "mail_suppression_key",
      "mail_delivery_open_anchored",
      "mail_delivery_claim_anchored",
      "record_mail_suppression_audit",
    ]);
    expect(delivered).not.toHaveBeenCalled();
    expect(writesOf(client)).toEqual([]);

    const audit = client.rpcs.find(
      ([fn]) => fn === "record_mail_suppression_audit",
    );

    assert.isDefined(audit);
    const [, auditArgs] = audit;

    expect(auditArgs).toMatchObject({
      p_email_send_log_id: RECORD,
      p_details: {
        source: "receipt",
        channel: "email",
        reason: "do_not_contact",
      },
    });
    assert.hasAllKeys(auditArgs, ["p_email_send_log_id", "p_details"]);
    expect(JSON.stringify(audit)).not.toMatch(/@/);
    const read = client.reads;
    expect(read.every((r) => READ_TABLES.includes(r.table))).toBe(true);
    expect(read.every((r) => r.calls[0]?.[0] === "select")).toBe(true);

    for (const entry of read.filter((r) => r.table !== "profiles")) {
      expect(entry.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
    }

    expect(
      unique(
        client.rpcs
          .slice(1)
          .filter(
            ([fn]) =>
              fn !== "mail_suppression_key" &&
              fn !== "mail_read_tenant_sender" &&
              fn !== "record_mail_suppression_audit",
          )
          .map(([, args]) => args.p_expected_tenant_id),
      ),
    ).toEqual([TENANT]);
    expect(result).toMatchObject({ listed: 1, called: 0, failures: 0 });
  });

  it("W8-R42a: the allowlist entry's reason names every function the mail schedule calls and every table it reads or writes", async () => {
    const runs = [
      (await allowedRun()).client,
      (await allowedRun("ready")).client,
      (await refusedRun()).client,
      (await targetRun()).client,
      (await targetRun({ sender: false })).client,
      (await takeoverRun()).client,
    ];

    const names = unique([
      ...runs.flatMap((c) => c.rpcs.map(([fn]) => `public.${fn}`)),
      ...runs.flatMap((c) => c.reads.map((read) => read.table)),
    ]);

    const { entries } = z
      .object({
        entries: z.array(z.object({ file: z.string(), reason: z.string() })),
      })
      .parse(
        JSON.parse(
          readFileSync(
            new URL(
              "../../../../../docs/security/service-role-client-allowlist.json",
              import.meta.url,
            ),
            "utf-8",
          ),
        ),
      );

    const reason = entries.find(
      (entry) =>
        entry.file === "packages/api/src/workflows/functions/mail-schedule.ts",
    )?.reason;

    expect(names).toContain("public.mail_delivery_defer_target_anchored");
    expect(names).toContain("gift_receipt_files");
    expect(names).toContain("public.record_mail_suppression_audit");
    expect(names).toContain("public.mail_read_tenant_sender");

    for (const name of names) {
      expect(reason).toContain(String(name));
    }
  });

  it("a notice or an updated receipt is not taken up in P3, and a receipt whose source cannot be read stays for the next run: nothing is called or changed", async () => {
    const calls: [string, unknown][] = [];

    const client = {
      rpc: vi.fn(async (fn: string, args: unknown) => {
        calls.push([fn, args]);

        return fn === "mail_delivery_sweep"
          ? {
              data: {
                expired: 2,
                rows: [
                  sweepRow({
                    purpose: "correction_notice",
                    source_kind: "operation_audit_event",
                    staged_gift_id: null,
                    recipient_kind: "profile",
                  }),
                  sweepRow({
                    purpose: "updated_receipt",
                    source_kind: "receipt_snapshot",
                  }),
                  sweepRow({}),
                ],
              },
              error: null,
            }
          : { data: null, error: { message: "unexpected" } };
      }),
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: async () => ({
                data: null,
                error: { message: "canceling statement" },
              }),
            }),
          }),
        }),
      })),
    };

    const d = deps();

    const result = await runMailPart({
      supabaseAdmin: client,
      deps: d,
      limit: 10,
    });

    expect(calls).toEqual([
      [
        "mail_delivery_sweep",
        { p_limit: 10, p_purpose: "receipt", p_source_kind: "staged_gift" },
      ],
    ]);
    expect(d.sendEmail).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      expired: 2,
      listed: 3,
      skipped: 2,
      failures: 1,
      called: 0,
    });
  });

  it("F2: at take-up a line-based gift that is not posted, or a refunded gift of either format, makes no call; the claim takes the record out of the sweep with a code that says why, and nothing past the gift is read or written", async () => {
    const cases = [
      [
        { intake_format: "line_based", status: "ready_to_post" },
        "gift_not_posted",
      ],
      [{ intake_format: "line_based", status: "refunded" }, "gift_refunded"],
      [{ intake_format: "legacy_header", status: "refunded" }, "gift_refunded"],
    ] as const;

    for (const [gift, code] of cases) {
      const client = recordingClient([sweepRow({})], {
        tables: {
          staged_gifts: {
            id: GIFT,
            tenant_id: TENANT,
            donation_id: "d",
            donor_id: DONOR,
            amount: 2500,
            currency: "usd",
            ...gift,
          },
        },
        answers: {
          mail_delivery_claim_anchored: {
            id: RECORD,
            claimed: false,
            withheld: true,
            status: "not_sent",
            error_code: code,
          },
        },
      });

      delivered.mockReset();
      const result = await underAdmin(client);
      expect(delivered).not.toHaveBeenCalled();
      expect(client.rpcs.slice(1)).toEqual([
        [
          "mail_delivery_claim_anchored",
          {
            p_expected_tenant_id: TENANT,
            p_id: RECORD,
            p_source_id: GIFT,
            p_consent: null,
            p_take_up: false,
            p_refusal_message: null,
            p_request_digest: "",
            p_withhold: code,
          },
        ],
      ]);
      expect(writesOf(client)).toEqual([]);
      expect(unique(client.reads.map((read) => read.table))).toEqual([
        "contribution_adjustments",
        "staged_gifts",
      ]);
      expect(result).toMatchObject({
        listed: 1,
        called: 0,
        withheld: 1,
        abandoned: 0,
        failures: 0,
      });
    }
  });

  it("a sweep the database refuses is reported as the part's error, and nothing is called", async () => {
    const client = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "42501", message: "permission denied" },
      })),
      from: vi.fn(),
    };

    const d = deps();

    const result = await runMailPart({
      supabaseAdmin: client,
      deps: d,
    });

    expect(result).toMatchObject({
      listed: 0,
      error: "mail_delivery_sweep: permission denied",
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(d.sendEmail).not.toHaveBeenCalled();
  });

  it("AL-2671: leaves an organization's other mails after five in a row that the provider refuses, and a sent one starts the count again", async () => {
    const settled = { id: RECORD, status: "failed", message_id: null };

    const mails = Array.from({ length: 12 }, (_, n) =>
      sweepRow({
        id: `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`,
      }),
    );

    const client = recordingClient(mails, {
      answers: { mail_delivery_settle_anchored: settled },
    });

    let calls = 0;

    const sendEmail: MailDependencies["sendEmail"] = async () => {
      calls += 1;
      const success = calls === 5;
      settled.status = success ? "sent" : "failed";

      return {
        success,
        correlationId: RECORD,
        recipientCount: 1,
        ...(!success && { providerStatus: 401 }),
      };
    };

    const result = await underAdmin(client, {
      sendEmail,
      readSender: async () => ({
        apiKey: "fixture-not-a-key",
        fromEmail: "receipts@example.test",
        fromName: "Receipts",
        replyToEmail: null,
      }),
      evaluateConsent: async () => ({
        allowed: true,
        reason: null,
        flags: {
          donor_found: true,
          do_not_contact: false,
          do_not_email: false,
        },
        suppression_type: null,
        rule_version: EMAIL_CONSENT_RULE_VERSION,
        message_type: "transactional",
        suppressions: [],
      }),
    });

    expect(calls).toBe(10);
    expect(result).toMatchObject({ called: 10, sent: 1, left: 2 });
  });

  it("AL-2671: a receipt issued again that is no longer due (40001) is skipped and is no failure", async () => {
    const client = recordingClient([], {
      file: "ready",
      tables: { email_send_logs: null },
      answers: {
        mail_delivery_sweep: {
          expired: 0,
          rows: [],
          reissues: [
            { tenant_id: TENANT, staged_gift_id: GIFT, facts_id: MOVED },
          ],
        },
        mail_receipt_clock: "2026-12-03T10:00:00.000Z",
        mail_delivery_open_anchored: {
          refusedWith: {
            code: "40001",
            message: "Receipt mail is no longer due.",
          },
        },
      },
    });

    const result = await underAdmin(client, {
      ...deps(),
      evaluateConsent: async () => ({
        allowed: false,
        reason: "do_not_contact",
        flags: { donor_found: true, do_not_contact: true, do_not_email: false },
        suppression_type: null,
        rule_version: EMAIL_CONSENT_RULE_VERSION,
        message_type: "transactional",
        suppressions: [],
      }),
    });

    expect(client.rpcs.map(([fn]) => fn)).toContain(
      "mail_delivery_open_anchored",
    );
    expect(result).toMatchObject({ called: 0, skipped: 1, failures: 0 });
  });

  it("does not open or consume a restriction reissue when the sender is disconnected, while still recording consent denials", async () => {
    const factsId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const allowedClient = recordingClient([], {
      file: "ready",
      tables: {
        tenant_email_settings: null,
        email_send_logs: null,
      },
      answers: {
        mail_delivery_sweep: {
          expired: 0,
          rows: [],
          reissues: [
            { tenant_id: TENANT, staged_gift_id: GIFT, facts_id: factsId },
          ],
        },
        mail_receipt_clock: "2026-12-03T10:00:00.000Z",
      },
    });

    const allowedResult = await underAdmin(allowedClient, {
      sendEmail: vi.fn<MailDependencies["sendEmail"]>(),
      readSender: vi.fn(async () => null),
      evaluateConsent: async () => ({
        allowed: true,
        reason: null,
        flags: {
          donor_found: true,
          do_not_contact: false,
          do_not_email: false,
        },
        suppression_type: null,
        rule_version: EMAIL_CONSENT_RULE_VERSION,
        message_type: "transactional",
        suppressions: [],
      }),
      audit: vi.fn(async () => {}),
    });

    expect(allowedResult).toMatchObject({
      listed: 1,
      called: 0,
      sent: 0,
      failures: 0,
    });
    expect(allowedClient.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_receipt_clock",
    ]);

    const deniedClient = recordingClient([], {
      file: "ready",
      tables: {
        tenant_email_settings: null,
        email_send_logs: null,
      },
      answers: {
        mail_delivery_sweep: {
          expired: 0,
          rows: [],
          reissues: [
            { tenant_id: TENANT, staged_gift_id: GIFT, facts_id: factsId },
          ],
        },
        mail_receipt_clock: "2026-12-03T10:00:00.000Z",
        mail_delivery_open_anchored: {
          id: RECORD,
          status: "suppressed",
          created: true,
          requested_at: "2026-12-03T10:00:00.000Z",
        },
      },
    });

    const deniedResult = await underAdmin(deniedClient, {
      sendEmail: vi.fn<MailDependencies["sendEmail"]>(),
      readSender: vi.fn(async () => null),
      evaluateConsent: async () => ({
        allowed: false,
        reason: "do_not_contact",
        flags: { donor_found: true, do_not_contact: true, do_not_email: false },
        suppression_type: null,
        rule_version: EMAIL_CONSENT_RULE_VERSION,
        message_type: "transactional",
        suppressions: [],
      }),
      audit: vi.fn(async () => {}),
    });

    expect(deniedResult).toMatchObject({
      listed: 1,
      called: 0,
      sent: 0,
      failures: 0,
    });
    expect(deniedClient.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_receipt_clock",
      "mail_delivery_open_anchored",
    ]);
  });
});

describe("AL-2681 RC1-9: the mail schedule mails a released receipt target under its own key and exact pins", () => {
  it("W8-R42a pin: mails a released target under receipt-reissue/<facts> with every pin and the pinned file read by id, adds the replacement sentence only with frozen proof of an earlier delivery, and calls only the sweep, clock, sender, address key, open, claim and settle", async () => {
    const { client, result } = await targetRun();

    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_receipt_clock",
      "mail_read_tenant_sender",
      "mail_suppression_key",
      "mail_delivery_open_anchored",
      "mail_delivery_claim_anchored",
      "mail_receipt_clock",
      "mail_delivery_settle_anchored",
    ]);

    const request = jsonObjectSchema.parse(
      defined(client.rpcs[4])[1].p_request,
    );

    expect(defined(client.rpcs[4])[1]).toMatchObject({
      p_expected_tenant_id: TENANT,
      p_source_id: GIFT,
    });
    expect(request).toMatchObject({
      submission_key: TARGET_KEY,
      follow_up: false,
      resend_of: null,
      recipient_kind: "donor",
      recipient_id: DONOR,
      staged_gift_id: GIFT,
    });
    expect(request.metadata).toMatchObject({
      ...PINS,
      receipt_facts_version: 2,
      receipt_attachment_version: 1,
    });
    expect(request.metadata).not.toHaveProperty("restriction_reissue");
    expect(callsOn(client, "gift_receipt_files")).toEqual(
      expect.arrayContaining([
        ["eq", ["tenant_id", TENANT]],
        ["eq", ["id", FILE_ID]],
      ]),
    );
    expect(callsOn(client, "gift_receipt_facts")).toEqual(
      expect.arrayContaining([
        ["eq", ["tenant_id", TENANT]],
        ["eq", ["id", FACTS]],
      ]),
    );
    expect(callsOn(client, "gift_receipt_facts").map(([m]) => m)).not.toContain(
      "order",
    );
    expect(writesOf(client)).toEqual([]);
    expect(client.objectReads).toEqual([
      ["info", "gift-files", FILE_KEY],
      ["download", "gift-files", FILE_KEY],
    ]);

    const [sentKey, sent] = defined(delivered.mock.calls[0]);

    expect(sentKey).toBe(TARGET_KEY);
    expect(defined(sent.attachments?.[0]).content).toEqual(
      Buffer.from(PDF).toJSON(),
    );
    expect(sent.text).toContain(REPLACES);
    expect(sent.html).toContain(REPLACES);
    expect(result).toMatchObject({
      listed: 1,
      called: 1,
      sent: 1,
      deferred: 0,
      failures: 0,
    });

    const plain = await targetRun({ prior: false });

    expect(plain.result).toMatchObject({ called: 1, sent: 1 });
    expect(defined(delivered.mock.calls[0])[1].text).not.toContain(REPLACES);
    expect(defined(delivered.mock.calls[0])[1].html).not.toContain(REPLACES);
  });

  it("records a target with no connected sender through the anchored defer command and opens nothing", async () => {
    const { client, result } = await targetRun({ sender: false });

    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_receipt_clock",
      "mail_read_tenant_sender",
      "mail_suppression_key",
      "mail_delivery_defer_target_anchored",
    ]);
    expect(client.rpcs[4]).toEqual(deferArgs("sender_missing"));
    expect(delivered).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      listed: 1,
      called: 0,
      deferred: 1,
      failures: 0,
    });
  });

  it("records a target whose stored file no longer matches its pinned digest as receipt_file_not_ready and opens nothing", async () => {
    const { client, result } = await targetRun({ fileSha: "0".repeat(64) });

    expect(client.rpcs.map(([fn]) => fn)).not.toContain(
      "mail_delivery_open_anchored",
    );
    expect(client.rpcs.at(-1)).toEqual(deferArgs("receipt_file_not_ready"));
    expect(client.objectReads).toEqual([]);
    expect(delivered).not.toHaveBeenCalled();
    expect(result).toMatchObject({ called: 0, deferred: 1, failures: 0 });
  });

  it("records a target whose gift now names another donor as recipient_changed before reading the sender, and opens nothing", async () => {
    const { client, result } = await targetRun({
      targets: [dueTarget({ donor_id: OTHER_DONOR })],
    });

    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_receipt_clock",
      "mail_delivery_defer_target_anchored",
    ]);
    expect(client.rpcs[2]).toEqual(deferArgs("recipient_changed"));
    expect(result).toMatchObject({ called: 0, deferred: 1, failures: 0 });
  });

  it("counts an open the database refuses as no longer due (40001) as skipped and records no failure", async () => {
    const { client, result } = await targetRun({
      answers: {
        mail_delivery_open_anchored: {
          refusedWith: {
            code: "40001",
            message: "Receipt mail is no longer due.",
          },
        },
      },
    });

    expect(client.rpcs.map(([fn]) => fn)).not.toContain(
      "mail_delivery_defer_target_anchored",
    );
    expect(delivered).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      listed: 1,
      called: 0,
      skipped: 1,
      deferred: 0,
      failures: 0,
    });
  });

  async function childDelivery(requestedAt: string) {
    const key = `${TARGET_KEY}/resend/${MOVED}`;

    const { client, result } = await targetRun({
      rows: [
        sweepRow({
          submission_key: key,
          resend_of: MOVED,
          status: "submitting",
          requested_at: requestedAt,
        }),
      ],
      targets: [],
      log: {
        id: RECORD,
        status: "submitting",
        resend_of: MOVED,
        idempotency_key: key,
        metadata: { ...PINS, receipt_attachment_version: 1 },
      },
      answers: {
        mail_delivery_open_anchored: {
          id: RECORD,
          status: "submitting",
          created: false,
          requested_at: requestedAt,
        },
        mail_delivery_claim_anchored: {
          id: RECORD,
          claimed: true,
          repeat: true,
          status: "submitting",
          submission_key: key,
          address_format: 2,
        },
      },
    });

    return { client, result, key };
  }

  it("takes up the exact child key past 23 hours", async () => {
    const { result } = await childDelivery("2026-12-02T11:00:00.000Z");
    expect(result).toMatchObject({ failures: 0, called: 0 });
    expect(delivered).not.toHaveBeenCalled();
  });

  it("takes up the exact child key within the window", async () => {
    const { client, result, key } = await childDelivery(
      "2026-12-03T09:49:00.000Z",
    );

    expect(result).toMatchObject({ failures: 0, called: 1 });
    expect(delivered).toHaveBeenCalledOnce();
    expect(
      client.rpcs.find(([name]) => name === "mail_delivery_open_anchored")?.[1]
        .p_request,
    ).toMatchObject({
      submission_key: key,
      resend_of: null,
      follow_up: false,
    });
    expect(defined(delivered.mock.calls[0])[0]).toBe(key);
    expect(defined(delivered.mock.calls[0])[1]).toMatchObject({
      attachments: [{ content: Buffer.from(PDF).toJSON() }],
    });
  });

  it("takes over a stalled target delivery from its stored key and pins, never from the gift's latest version", async () => {
    const { client, result } = await takeoverRun();

    expect(client.rpcs.map(([fn]) => fn)).toEqual([
      "mail_delivery_sweep",
      "mail_receipt_clock",
      "mail_read_tenant_sender",
      "mail_suppression_key",
      "mail_delivery_open_anchored",
      "mail_delivery_claim_anchored",
      "mail_receipt_clock",
      "mail_delivery_settle_anchored",
    ]);
    expect(defined(client.rpcs[4])[1].p_request).toMatchObject({
      submission_key: TARGET_KEY,
      follow_up: false,
      metadata: { ...PINS, receipt_facts_version: 2 },
    });
    expect(defined(client.rpcs[5])[1]).toMatchObject({ p_take_up: true });
    expect(callsOn(client, "email_send_logs")).toEqual(
      expect.arrayContaining([["eq", ["idempotency_key", TARGET_KEY]]]),
    );
    expect(callsOn(client, "gift_receipt_files")).toEqual(
      expect.arrayContaining([["eq", ["id", FILE_ID]]]),
    );
    expect(callsOn(client, "gift_receipt_facts").map(([m]) => m)).not.toContain(
      "order",
    );
    expect(defined(delivered.mock.calls[0])[0]).toBe(TARGET_KEY);
    expect(result).toMatchObject({
      listed: 1,
      called: 1,
      sent: 1,
      failures: 0,
    });
  });
});
