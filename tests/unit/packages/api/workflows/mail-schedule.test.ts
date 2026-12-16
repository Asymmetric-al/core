import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

const adminClient = vi.hoisted(() => ({
  rpc: vi.fn(async (fn: string) =>
    fn === "mail_delivery_sweep"
      ? { data: { expired: 0, rows: [] }, error: null }
      : { data: null, error: { message: "unexpected" } },
  ),
  from: vi.fn(() => {
    throw new Error("an empty sweep reads no table");
  }),
}));

const admin = vi.hoisted(() => ({ client: null as unknown }));
const sendEmailMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: (name: string) => {
    expect(name).toBe("mail_schedule");

    return admin.client ?? adminClient;
  },
}));

vi.mock("@asym/database/supabase/admin", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAdminClient: () => ({ client: admin.client ?? adminClient, error: null }),
  createAdminClient: () => admin.client ?? adminClient,
}));

vi.mock("@asym/email", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendEmail: sendEmailMock,
}));

vi.mock(
  "../../../../../packages/api/src/email/crypto",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    decryptResendApiKey: () => "fixture-not-a-key",
  }),
);

import { runMailPart } from "../../../../../packages/api/src/email/mail-part";
import {
  mailSchedule,
  mailScheduleHandler,
} from "../../../../../packages/api/src/workflows/functions/mail-schedule";

import type { MailDependencies } from "../../../../../packages/api/src/email/gateway";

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

function sweepRow(overrides: Record<string, unknown>) {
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

function deps(): MailDependencies & { sendEmail: ReturnType<typeof vi.fn> } {
  return {
    sendEmail: vi.fn(),
    readSender: vi.fn(async () => null),
    evaluateConsent: vi.fn(),
  } as never;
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

function recordingClient(
  rows: unknown[],
  overrides: {
    file?: FileCase;
    tables?: Record<string, unknown>;
    answers?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const rpcs: [string, Record<string, unknown>][] = [];
  const reads: { table: string; calls: [string, unknown[]][] }[] = [];
  const objectReads: [string, string, string][] = [];

  const tableRows: Record<string, unknown> = {
    tenant_email_settings: {
      id: "settings",
      tenant_id: TENANT,
      is_connected: true,
      domain_authenticated: true,
      resend_api_key_encrypted: "fixture-sealed",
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
    profiles: { email: "giver@example.test", display_name: "Giver" },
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
    parties: [{ id: PARTY, do_not_publish: overrides.file === "private" }],
    ...overrides.tables,
  };

  const answers: Record<string, Record<string, unknown>> = {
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
  };

  return {
    objectReads,
    storage: {
      from: (bucket: string) => ({
        info: async (key: string) => {
          objectReads.push(["info", bucket, key]);

          return overrides.file === "missing"
            ? { data: null, error: { statusCode: "404" } }
            : {
                data: {
                  metadata: {
                    receiptProjection: digest(
                      JSON.stringify([[1, "Public name"]]),
                    ),
                  },
                },
                error: null,
              };
        },
        download: async (key: string) => {
          objectReads.push(["download", bucket, key]);

          return { data: new Blob([PDF]), error: null };
        },
      }),
    },
    rpcs,
    reads,
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      rpcs.push([fn, args]);

      if (fn === "mail_suppression_key") {
        return { data: String(args.raw).trim().toLowerCase(), error: null };
      }

      if (fn === "mail_read_tenant_sender") {
        return { data: tableRows.tenant_email_settings ?? null, error: null };
      }

      if (fn === "record_mail_suppression_audit") {
        return { data: "audit", error: null };
      }

      const data = answers[fn];

      if (typeof data === "object" && data && "refusedWith" in data) {
        return { data: null, error: data.refusedWith };
      }

      return data
        ? { data, error: null }
        : { data: null, error: { message: "unexpected" } };
    }),
    from: vi.fn((table: string) => {
      const read = { table, calls: [] as [string, unknown[]][] };
      reads.push(read);
      const answer = { data: tableRows[table] ?? null, error: null };

      const chain: object = new Proxy(
        {},
        {
          get: (_target, name) => {
            if (name === "then") {
              return (resolve: (value: unknown) => void) => resolve(answer);
            }

            return (...args: unknown[]) => {
              read.calls.push([String(name), args]);

              return name === "single" || name === "maybeSingle"
                ? Promise.resolve(answer)
                : chain;
            };
          },
        },
      );

      return chain;
    }),
  };
}

const unique = (values: unknown[]) => [...new Set(values)].sort();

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

async function underAdmin(client: Recording) {
  admin.client = client;

  try {
    return await mailScheduleHandler();
  } finally {
    admin.client = null;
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

  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValueOnce({
    success: true,
    messageId: "msg_1",
    correlationId: "c",
    recipientCount: 1,
  });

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

  sendEmailMock.mockReset();

  return { client, result: await underAdmin(client) };
}

describe("AL-2681 P3: the mail schedule takes up delivery records that ended part way", () => {
  it("runs every 30 minutes, once at a time, with no retries of its own", () => {
    expect(mailSchedule.opts.id).toBe("mail-schedule");
    expect(mailSchedule.opts.triggers).toEqual([{ cron: "*/30 * * * *" }]);
    expect(mailSchedule.opts.retries).toBe(0);
    expect(mailSchedule.opts.concurrency).toEqual([{ limit: 1 }]);
  });

  it("W8-R42: its registered handler takes no step", async () => {
    adminClient.rpc.mockClear();

    const step = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("the mail schedule takes no step");
        },
      },
    );

    const handler = Reflect.get(mailSchedule, "fn") as (context: {
      step: unknown;
    }) => Promise<unknown>;

    await expect(handler({ step })).resolves.toMatchObject({ listed: 0 });
    expect(adminClient.rpc.mock.calls.map((call) => call[0])).toEqual([
      "mail_delivery_sweep",
    ]);
  });

  it("its handler returns what the run returns", async () => {
    const run = vi.fn(async () => ({ expired: 0, listed: 0 }));
    await expect(mailScheduleHandler(run)).resolves.toEqual({
      expired: 0,
      listed: 0,
    });
    expect(run).toHaveBeenCalledOnce();
  });

  it("its default run asks the sweep for a bounded list with the workflow's admin client and calls nothing when the list is empty", async () => {
    adminClient.rpc.mockClear();
    const result = await mailScheduleHandler();
    expect(adminClient.rpc.mock.calls).toEqual([
      [
        "mail_delivery_sweep",
        { p_limit: 25, p_purpose: "receipt", p_source_kind: "staged_gift" },
      ],
    ]);
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(result).toMatchObject({ expired: 0, listed: 0, failures: 0 });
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
      { p_limit: 25, p_purpose: "receipt", p_source_kind: "staged_gift" },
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

    expect(sendEmailMock).toHaveBeenCalledOnce();
    expect(sendEmailMock.mock.calls[0]![1]).toMatchObject({
      idempotencyKey: KEY,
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
    expect(sendEmailMock.mock.calls[0]![1].attachments[0].content).toEqual(PDF);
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

    sendEmailMock.mockClear();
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
    expect(sendEmailMock).not.toHaveBeenCalled();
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

    sendEmailMock.mockClear();
    await expect(underAdmin(client)).resolves.toMatchObject({
      called: 0,
      withheld: 1,
      failures: 0,
    });
    expect(
      client.rpcs.filter(([n]) => n === "mail_delivery_claim_anchored"),
    ).toHaveLength(1);
    expect(client.objectReads).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("W8-R42a: PDF recovery follows the stored gift, file and publication references inside the swept organization (D-18, AL-2678 WP5-Expand: and the account link on the donor's Party; D-18, AL-2681 RC1-9: the file read also takes the file's facts, template and frozen proof of an earlier delivery, which decides the replacement sentence)", async () => {
    const { client, result } = await allowedRun("ready");
    expect(result).toMatchObject({ sent: 1, failures: 0 });
    expect(sendEmailMock.mock.calls[0]![1]).toMatchObject({
      idempotencyKey: KEY,
      attachments: [{ content: PDF, contentType: "application/pdf" }],
    });

    const projected: Record<string, [string, unknown[]][]> = {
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
        ["select", ["id, do_not_publish"]],
        ["in", ["id", [PARTY]]],
      ],
    };

    expect(unique(client.reads.map((r) => r.table))).toEqual(
      unique([...READ_TABLES, ...Object.keys(projected)]),
    );

    for (const [table, predicates] of Object.entries(projected)) {
      const reads = client.reads.filter((r) => r.table === table);
      expect(reads).toHaveLength(1);
      const [select, ...filters] = predicates;
      expect(reads[0]!.calls).toEqual([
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
        expect(client.reads.flatMap((read) => read.calls)).not.toContainEqual([
          "select",
          ["receipt_file_frozen_projection"],
        ]);
      }

      expect(sendEmailMock).not.toHaveBeenCalled();
      expect(result).toMatchObject({ called: 0, sent: 0 });
      expect(client.objectReads).toEqual(
        problem === "missing" || problem === "private"
          ? [["info", "gift-files", FILE_KEY]]
          : [],
      );
      expect(writesOf(client)).toEqual([]);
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
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(writesOf(client)).toEqual([]);

    const audit = client.rpcs.find(
      ([fn]) => fn === "record_mail_suppression_audit",
    );

    expect(audit?.[1]).toEqual({
      p_email_send_log_id: RECORD,
      p_details: expect.objectContaining({
        source: "receipt",
        channel: "email",
        reason: "do_not_contact",
      }),
    });
    expect(JSON.stringify(audit)).not.toMatch(/@/);
    const read = client.reads;
    expect(read.every((r) => READ_TABLES.includes(r.table))).toBe(true);
    expect(read.every((r) => r.calls[0]?.[0] === "select")).toBe(true);

    for (const r of read.filter((r) => r.table !== "profiles")) {
      expect(r.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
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

    const { entries } = JSON.parse(
      readFileSync(
        new URL(
          "../../../../../docs/security/service-role-client-allowlist.json",
          import.meta.url,
        ),
        "utf-8",
      ),
    ) as { entries: { file: string; reason: string }[] };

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
      supabaseAdmin: client as never,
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

      sendEmailMock.mockReset();
      const result = await underAdmin(client);
      expect(sendEmailMock).not.toHaveBeenCalled();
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
      supabaseAdmin: client as never,
      deps: d,
    });

    expect(result).toMatchObject({
      listed: 0,
      error: "mail_delivery_sweep: permission denied",
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(d.sendEmail).not.toHaveBeenCalled();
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
        mail_receipt_clock: "2026-12-03T10:00:00.000Z" as never,
      },
    });

    const allowedResult = await runMailPart({
      supabaseAdmin: allowedClient,
      deps: {
        sendEmail: vi.fn(),
        readSender: vi.fn(async () => null),
        evaluateConsent: vi.fn(async () => ({
          allowed: true,
          reason: "transactional_allowed",
          ruleVersion: 1,
          checkedAt: "2026-12-03T10:00:00.000Z",
          messageType: "transactional",
          suppressions: [],
        })),
      } as never,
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
        mail_receipt_clock: "2026-12-03T10:00:00.000Z" as never,
        mail_delivery_open_anchored: {
          id: RECORD,
          status: "suppressed",
          created: true,
          requested_at: "2026-12-03T10:00:00.000Z",
        },
      },
    });

    const deniedResult = await runMailPart({
      supabaseAdmin: deniedClient,
      deps: {
        sendEmail: vi.fn(),
        readSender: vi.fn(async () => null),
        evaluateConsent: vi.fn(async () => ({
          allowed: false,
          reason: "do_not_contact",
          ruleVersion: 1,
          checkedAt: "2026-12-03T10:00:00.000Z",
          messageType: "transactional",
          suppressions: [],
        })),
        writeAudit: vi.fn(async () => undefined),
      } as never,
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

function dueTarget(overrides: Record<string, unknown> = {}) {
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
    rows?: unknown[];
    targets?: unknown[];
    sender?: boolean;
    prior?: boolean;
    fileSha?: string;
    log?: Record<string, unknown> | null;
    answers?: Record<string, Record<string, unknown>>;
  } = {},
) {
  return recordingClient(input.rows ?? [], {
    file: "ready",
    tables: {
      ...(input.sender === false ? { tenant_email_settings: null } : {}),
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
      mail_receipt_clock: CLOCK as never,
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

  sendEmailMock.mockReset();
  sendEmailMock.mockResolvedValueOnce({
    success: true,
    messageId: "msg_1",
    correlationId: "c",
    recipientCount: 1,
  });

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

    const request = client.rpcs[4]![1].p_request as Record<string, unknown>;

    expect(client.rpcs[4]![1]).toMatchObject({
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

    const sent = sendEmailMock.mock.calls[0]![1];

    expect(sent).toMatchObject({ idempotencyKey: TARGET_KEY });
    expect(sent.attachments[0].content).toEqual(PDF);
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
    expect(sendEmailMock.mock.calls[0]![1].text).not.toContain(REPLACES);
    expect(sendEmailMock.mock.calls[0]![1].html).not.toContain(REPLACES);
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
    expect(sendEmailMock).not.toHaveBeenCalled();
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
    expect(sendEmailMock).not.toHaveBeenCalled();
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
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      listed: 1,
      called: 0,
      skipped: 1,
      deferred: 0,
      failures: 0,
    });
  });

  it.each([
    ["within the window", "2026-12-03T09:49:00.000Z", 1],
    ["past 23 hours", "2026-12-02T11:00:00.000Z", 0],
  ] as const)(
    "takes up the exact child key %s",
    async (_, requestedAt, calls) => {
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

      expect(result).toMatchObject({ failures: 0, called: calls });
      expect(sendEmailMock).toHaveBeenCalledTimes(calls);

      if (calls) {
        expect(
          client.rpcs.find(
            ([name]) => name === "mail_delivery_open_anchored",
          )?.[1].p_request,
        ).toMatchObject({
          submission_key: key,
          resend_of: null,
          follow_up: false,
        });
        expect(sendEmailMock.mock.calls[0]![1]).toMatchObject({
          idempotencyKey: key,
          attachments: [{ content: PDF }],
        });
      }
    },
  );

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
    expect(client.rpcs[4]![1].p_request).toMatchObject({
      submission_key: TARGET_KEY,
      follow_up: false,
      metadata: { ...PINS, receipt_facts_version: 2 },
    });
    expect(client.rpcs[5]![1]).toMatchObject({ p_take_up: true });
    expect(callsOn(client, "email_send_logs")).toEqual(
      expect.arrayContaining([["eq", ["idempotency_key", TARGET_KEY]]]),
    );
    expect(callsOn(client, "gift_receipt_files")).toEqual(
      expect.arrayContaining([["eq", ["id", FILE_ID]]]),
    );
    expect(callsOn(client, "gift_receipt_facts").map(([m]) => m)).not.toContain(
      "order",
    );
    expect(sendEmailMock.mock.calls[0]![1]).toMatchObject({
      idempotencyKey: TARGET_KEY,
    });
    expect(result).toMatchObject({
      listed: 1,
      called: 1,
      sent: 1,
      failures: 0,
    });
  });
});
