import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMAIL_CONSENT_RULE_VERSION } from "../../../../../packages/api/src/email/consent";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../../../../packages/api/src/workflows/events";
import {
  processReceiptResend,
  receiptResendDispatch,
} from "../../../../../packages/api/src/workflows/functions/mail-schedule";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import type { MailDependencies } from "../../../../../packages/api/src/email/gateway";

const sendEmailMock = vi.fn<MailDependencies["sendEmail"]>();

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "12121212-1212-4212-8212-121212121212";
const GIFT = "22222222-2222-4222-8222-222222222222";
const DONATION = "23232323-2323-4323-8323-232323232323";
const DISPATCH = "33333333-3333-4333-8333-333333333333";
const DONOR = "44444444-4444-4444-8444-444444444444";
const OTHER_DONOR = "45454545-4545-4545-8545-454545454545";
const PARENT = "55555555-5555-4555-8555-555555555555";
const CHILD = "56565656-5656-4656-8656-565656565656";
const ASSIGNMENT = "66666666-6666-4666-8666-666666666666";
const EVENT_ID = `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${DISPATCH}`;

type DispatchArgs = JsonObject & {
  p_request_id?: string;
  p_attempt_already_counted?: boolean;
};

const FOREIGN_DELIVERY = "58585858-5858-4858-8858-585858585858";

function recordOutcome(ledger: JsonObject[], args: DispatchArgs) {
  const row = ledger.find(
    (candidate) =>
      candidate.id === args.p_request_id &&
      candidate.tenant_id !== OTHER_TENANT,
  );

  if (!row) {
    return {
      data: { outcome: "unknown_anchor", request_id: args.p_request_id },
      error: null,
    };
  }

  if (row.status !== "pending" && row.status !== "failed") {
    return { data: { outcome: "unchanged" }, error: null };
  }

  const attempts = Number(row.dispatch_attempts ?? 0);

  if (args.p_attempt_already_counted === true && attempts < 1) {
    return {
      data: null,
      error: {
        code: "22023",
        message: "An already-counted dispatch requires a recorded attempt",
      },
    };
  }

  row.status = "dispatched";
  row.dispatch_attempts =
    args.p_attempt_already_counted === true ? attempts : attempts + 1;

  return { data: { outcome: "recorded" }, error: null };
}

function fakeClient(
  tables: Record<string, JsonObject[]>,
  answers: Record<string, Json> = {},
) {
  const strict = strictTableClient(tables);
  const rpcs: [string, DispatchArgs][] = [];
  const reads: string[] = [];

  const client = createFakeSupabaseClient(
    checkedFetch(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = pathname.slice("/rest/v1/".length);

      if (table.startsWith("rpc/")) {
        const fn = table.slice(4);
        const args = await parsePostgrestJsonBody(init, jsonObjectSchema);
        rpcs.push([fn, args]);

        if (fn === "record_workflow_dispatch_outcome") {
          const result = recordOutcome(
            tables.workflow_dispatch_requests ?? [],
            args,
          );

          return result.error
            ? Response.json(result.error, { status: 400 })
            : Response.json(result.data);
        }

        if (fn in answers) {
          return Response.json(answers[fn]);
        }

        throw new Error(`Unexpected resend RPC ${fn}`);
      }

      reads.push(table);

      if (init?.method !== "GET") {
        throw new Error(`unexpected write to ${table}`);
      }

      const query = strict.from(table);

      for (const [column, value] of searchParams) {
        if (column === "select") {
          query.select(value);
        } else if (column === "order") {
          for (const sort of value.split(",")) {
            const [key, direction] = sort.split(".");

            if (!key) {
              throw new Error("Missing receipt order column");
            }

            query.order(key, { ascending: direction !== "desc" });
          }
        } else if (column === "limit") {
          query.limit(Number(value));
        } else if (value.startsWith("eq.")) {
          query.eq(column, value.slice(3));
        } else if (value.startsWith("in.(")) {
          query.in(column, value.slice(4, -1).split(","));
        } else if (value === "is.null") {
          query.is(column, null);
        } else {
          throw new Error(`Unexpected receipt filter ${column}`);
        }
      }

      if (
        new Headers(init.headers).get("accept") ===
        "application/vnd.pgrst.object+json"
      ) {
        query.single();
      }

      const { data, error } = await query;

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    }),
  );

  return { client, rpcs, reads };
}

type Fake = ReturnType<typeof fakeClient>;

function ledgerRow(overrides: JsonObject = {}) {
  return {
    id: DISPATCH,
    tenant_id: TENANT,
    product_area: "contributions",
    workflow_name: CONTRIBUTION_RECEIPT_RESEND_EVENT,
    subject_type: "staged_gift",
    subject_id: GIFT,
    status: "pending",
    dispatch_attempts: 0,
    context: {
      donationId: DONATION,
      resendOf: PARENT,
      requestedBy: ASSIGNMENT,
    },
    ...overrides,
  };
}

function giftRow(overrides: JsonObject = {}) {
  return {
    id: GIFT,
    tenant_id: TENANT,
    donation_id: DONATION,
    donor_id: DONOR,
    amount: 2500,
    currency: "usd",
    intake_format: "legacy_header",
    status: "received",
    ...overrides,
  };
}

function delivery(overrides: JsonObject = {}) {
  return {
    id: PARENT,
    tenant_id: TENANT,
    staged_gift_id: GIFT,
    source_id: GIFT,
    purpose: "receipt",
    recipient_id: DONOR,
    status: "sent",
    resend_of: null,
    idempotency_key: `donation-receipt/${TENANT}/${DONATION}/${GIFT}`,
    requested_at: "2026-12-01T10:00:00.000Z",
    error_code: null,
    metadata: {},
    ...overrides,
  };
}

function world(
  overrides: {
    ledger?: JsonObject[];
    gifts?: JsonObject[];
    deliveries?: JsonObject[];
    adjustments?: JsonObject[];
    donors?: JsonObject[];
    answers?: Record<string, Json>;
  } = {},
) {
  return fakeClient(
    {
      workflow_dispatch_requests: [
        ...(overrides.ledger ?? [ledgerRow()]),
        ledgerRow({ tenant_id: OTHER_TENANT }),
      ],
      staged_gifts: [
        ...(overrides.gifts ?? [giftRow()]),
        giftRow({ tenant_id: OTHER_TENANT }),
      ],
      email_send_logs: [
        ...(overrides.deliveries ?? [delivery()]),
        delivery({
          id: FOREIGN_DELIVERY,
          tenant_id: OTHER_TENANT,
          requested_at: "2026-12-20T10:00:00.000Z",
          idempotency_key: `donation-receipt/${OTHER_TENANT}/${DONATION}/${GIFT}`,
        }),
      ],
      contribution_adjustments: [
        ...(overrides.adjustments ?? []),
        {
          id: "foreign-adjustment",
          tenant_id: OTHER_TENANT,
          donation_id: DONATION,
          status: "applied",
          effective_values: { amountCents: 9999 },
          created_at: "2026-12-03T10:00:00.000Z",
        },
      ],
      donors: [
        ...(overrides.donors ?? [
          {
            id: DONOR,
            tenant_id: TENANT,
            party_id: null,
            name: "Giver",
            email: "giver@example.test",
          },
        ]),
        {
          id: DONOR,
          tenant_id: OTHER_TENANT,
          party_id: null,
          name: "Foreign Giver",
          email: "foreign@example.test",
        },
      ],
    },
    {
      mail_receipt_clock: "2026-12-15T10:00:00.000Z",
      mail_delivery_receipt_request_anchored: { outcome: "failed" },
      receipt_resend_authorized: false,
      mail_delivery_open_anchored: {
        id: CHILD,
        status: "sent",
        created: false,
        requested_at: "2026-12-15T10:00:00.000Z",
      },
      ...overrides.answers,
    },
  );
}

type ConsentRecord = Awaited<ReturnType<MailDependencies["evaluateConsent"]>>;

const ALLOWED_CONSENT: ConsentRecord = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: {
    donor_found: true,
    do_not_contact: false,
    do_not_email: false,
  },
  suppressions: [],
  message_type: "transactional",
  rule_version: EMAIL_CONSENT_RULE_VERSION,
};

const SUPPRESSED_CONSENT: ConsentRecord = {
  ...ALLOWED_CONSENT,
  allowed: false,
  reason: "suppressed",
  suppression_type: "bounce",
  suppressions: [{ id: "suppression-1", type: "bounce" }],
};

function mail(overrides: Partial<MailDependencies> = {}): MailDependencies {
  return {
    sendEmail: sendEmailMock,
    readSender: vi.fn(async () => null),
    evaluateConsent: vi.fn(async () => ALLOWED_CONSENT),
    audit: vi.fn(async () => {}),
    ...overrides,
  };
}

const SENDER = {
  apiKey: "fixture-key",
  fromEmail: "receipts@example.test",
  fromName: "Receipts",
  replyToEmail: null,
};

function envelope(overrides: JsonObject = {}): JsonObject {
  return {
    tenantId: TENANT,
    workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
    schemaVersion: 1,
    subject: { type: "staged_gift", id: GIFT },
    dispatchRequestId: DISPATCH,
    context: {
      donationId: DONATION,
      resendOf: PARENT,
      requestedBy: ASSIGNMENT,
    },
    ...overrides,
  };
}

async function run(
  client: Fake,
  data: JsonObject = envelope(),
  id = EVENT_ID,
  deps: MailDependencies = mail(),
) {
  return await processReceiptResend(data, id, {
    client: client.client,
    mail: deps,
  });
}

const providerCalls = () => sendEmailMock.mock.calls.length;

const RECORDED_FAILURE = [
  "mail_delivery_receipt_request_anchored",
  {
    p_expected_tenant_id: TENANT,
    p_source_id: GIFT,
    p_dispatch_id: DISPATCH,
    p_failure_code: "receipt_preparation_failed",
  },
];

beforeEach(() => {
  sendEmailMock.mockReset();
});

afterEach(() => {
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("the receipt resend worker", () => {
  it("is triggered by the queued event, one run per dispatch request at a time, with bounded retries", () => {
    expect(receiptResendDispatch.opts.id).toBe("receipt-resend-dispatch");
    expect(receiptResendDispatch.opts.triggers).toEqual([
      { event: "contributions/receipt-resend.requested" },
    ]);
    expect(receiptResendDispatch.opts.concurrency).toEqual([
      { key: "event.data.dispatchRequestId", limit: 1 },
    ]);
    expect(receiptResendDispatch.opts.retries).toBeGreaterThan(0);
    expect(receiptResendDispatch.opts.retries).toBeLessThanOrEqual(5);
  });

  it("refuses a malformed envelope or an event id that is not the dispatch request's as non-retriable, reading nothing", async () => {
    for (const [data, id] of [
      [envelope({ subject: { type: "donation", id: GIFT } }), EVENT_ID],
      [envelope({ dispatchRequestId: undefined }), EVENT_ID],
      [envelope({ extra: "field" }), EVENT_ID],
      [envelope({ tenantId: "not-a-tenant" }), EVENT_ID],
      [envelope(), `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:other`],
      [envelope(), undefined],
    ] as const) {
      const client = world();

      await expect(
        processReceiptResend(data, id, { client: client.client, mail: mail() }),
      ).rejects.toMatchObject({
        name: "NonRetriableError",
      });
      expect(client.reads).toEqual([]);
      expect(client.rpcs).toEqual([]);
    }

    expect(providerCalls()).toBe(0);
  });

  it("answers inactive and sends nothing when the ledger row is missing, belongs to another organization or names another subject", async () => {
    for (const ledger of [
      [],
      [ledgerRow({ tenant_id: OTHER_TENANT })],
      [ledgerRow({ subject_id: OTHER_DONOR })],
      [ledgerRow({ workflow_name: "membership/invitation.requested" })],
      [ledgerRow({ product_area: "email" })],
      [ledgerRow({ status: "dead_letter" })],
    ]) {
      const client = world({ ledger });

      await expect(run(client)).resolves.toBe("inactive");
      expect(client.rpcs.map(([fn]) => fn)).toEqual([]);
    }

    expect(providerCalls()).toBe(0);
  });

  it("marks the ledger row dispatched through record_workflow_dispatch_outcome before it reads any mail record, so the recovery scan stops sending the event", async () => {
    const client = world();

    await run(client);

    expect(client.rpcs[0]).toEqual([
      "record_workflow_dispatch_outcome",
      {
        p_request_id: DISPATCH,
        p_dispatched: true,
        p_event_ids: [EVENT_ID],
        p_error_code: null,
        p_error_message: null,
        p_retry_backoff_seconds: null,
        p_attempt_already_counted: false,
      },
    ]);
    expect(client.reads[0]).toBe("workflow_dispatch_requests");
    expect(client.reads.indexOf("email_send_logs")).toBeGreaterThan(0);
  });

  it("never falls back to the gift's latest delivery after the bound version was superseded", async () => {
    const client = world({
      ledger: [
        ledgerRow({
          context: {
            donationId: DONATION,
            requestedBy: ASSIGNMENT,
            resendOf: PARENT,
            factsId: CHILD,
            factsVersion: 2,
            donorId: DONOR,
            intent: "copy",
          },
        }),
      ],
      answers: {
        mail_delivery_receipt_request_anchored: { outcome: "superseded" },
      },
    });

    await expect(run(client)).resolves.toBe("superseded");
    expect(client.rpcs).toContainEqual([
      "mail_delivery_receipt_request_anchored",
      {
        p_expected_tenant_id: TENANT,
        p_source_id: GIFT,
        p_dispatch_id: DISPATCH,
        p_failure_code: null,
      },
    ]);
    expect(client.rpcs.map(([name]) => name)).not.toContain(
      "mail_delivery_open_anchored",
    );
    expect(providerCalls()).toBe(0);
  });

  it("picks up a freshly queued row, which has no attempt yet, by counting its own attempt, and goes on to open the receipt delivery", async () => {
    const ledger = [ledgerRow({ dispatch_attempts: 0 })];
    const client = world({ ledger });

    await expect(run(client)).resolves.toBe("already_sent");
    expect(ledger[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 1,
    });
    expect(client.rpcs.map(([fn]) => fn)).toContain(
      "mail_delivery_open_anchored",
    );
  });

  it("a second delivery of the same event reaches the mail ledger under the first send's key and makes no provider call", async () => {
    const client = world({
      deliveries: [
        delivery(),
        delivery({
          id: CHILD,
          resend_of: PARENT,
          idempotency_key: "receipt-resend-child-key",
          requested_at: "2026-12-15T10:00:00.000Z",
        }),
      ],
    });

    await run(client);
    await run(client);

    const opens = client.rpcs.filter(
      ([fn]) => fn === "mail_delivery_open_anchored",
    );

    expect(opens.length).toBeGreaterThan(0);

    for (const [, args] of opens) {
      expect(args).toMatchObject({
        p_expected_tenant_id: TENANT,
        p_request: {
          submission_key: "receipt-resend-child-key",
          consent: ALLOWED_CONSENT,
        },
      });
    }

    expect(providerCalls()).toBe(0);
  });

  it("takes the gift, donation and parent delivery from the ledger row, not from the event's context", async () => {
    const client = world({
      deliveries: [delivery({ status: "unknown" })],
    });

    await run(
      client,
      envelope({
        context: { donationId: DONATION, resendOf: CHILD, requestedBy: null },
      }),
    );

    expect(client.rpcs).toContainEqual([
      "receipt_resend_authorized",
      { p_tenant_id: TENANT, p_delivery_id: PARENT, p_gift_id: GIFT },
    ]);
    expect(providerCalls()).toBe(0);
  });
});

describe("the receipt resend worker refuses everything the immediate send refused", () => {
  const refusals: [string, Parameters<typeof world>[0]][] = [
    [
      "a held line-based gift that is not posted",
      {
        gifts: [
          giftRow({ intake_format: "line_based", status: "needs_review" }),
        ],
      },
    ],
    [
      "a refunded gift whose unknown delivery was reconciled (withheld receipt)",
      {
        gifts: [giftRow({ status: "refunded" })],
        deliveries: [delivery({ status: "unknown" })],
        answers: { receipt_resend_authorized: true },
      },
    ],
    [
      "a gift whose applied correction needs a corrected receipt file, for a reconciled unknown delivery",
      {
        deliveries: [delivery({ status: "unknown" })],
        adjustments: [
          {
            id: "adjustment-1",
            tenant_id: TENANT,
            donation_id: DONATION,
            status: "applied",
            effective_values: { amountCents: 1500 },
            created_at: "2026-12-02T10:00:00.000Z",
          },
        ],
        answers: { receipt_resend_authorized: true },
      },
    ],
    [
      "an unknown delivery that was never reconciled",
      { deliveries: [delivery({ status: "unknown" })] },
    ],
    ["a parent delivery that does not exist", { deliveries: [] }],
    [
      "a parent delivery addressed to another donor",
      { deliveries: [delivery({ recipient_id: OTHER_DONOR })] },
    ],
    [
      "a parent delivery that was an updated receipt",
      { deliveries: [delivery({ purpose: "updated_receipt" })] },
    ],
    [
      "a gift that lives in another organization",
      { gifts: [giftRow({ tenant_id: OTHER_TENANT })] },
    ],
    ["a gift with no donor", { gifts: [giftRow({ donor_id: null })] }],
  ];

  it.each(refusals)(
    "%s: refused and recorded for its own request (FR-146), with no provider call",
    async (_name, setup) => {
      const client = world(setup);

      await expect(run(client)).resolves.toBe("refused");
      expect(client.rpcs.at(-1)).toEqual(RECORDED_FAILURE);
      expect(
        client.rpcs.filter(([fn]) => fn === "mail_delivery_claim_anchored"),
      ).toEqual([]);
      expect(providerCalls()).toBe(0);
    },
  );
});

describe("the receipt resend worker refuses the rest of what the immediate send refuses, with no call to the mail function", () => {
  const NEWER = "57575757-5757-4757-8757-575757575757";

  const correction = {
    id: "adjustment-1",
    tenant_id: TENANT,
    donation_id: DONATION,
    status: "applied",
    effective_values: { amountCents: 1500 },
    created_at: "2026-12-02T10:00:00.000Z",
  };

  const opened = (overrides: JsonObject) => ({
    mail_delivery_open_anchored: {
      id: CHILD,
      created: true,
      requested_at: "2026-12-15T10:00:00.000Z",
      ...overrides,
    },
  });

  const cases: [
    string,
    Parameters<typeof world>[0],
    Partial<MailDependencies>,
    string,
  ][] = [
    [
      "a parent delivery that a later first send made stale",
      {
        deliveries: [
          delivery(),
          delivery({
            id: NEWER,
            requested_at: "2026-12-05T10:00:00.000Z",
            idempotency_key: "donation-receipt/later",
          }),
        ],
      },
      {},
      "refused",
    ],
    [
      "a parent delivery superseded by a resend of another delivery",
      {
        deliveries: [
          delivery(),
          delivery({
            id: NEWER,
            requested_at: "2026-12-05T10:00:00.000Z",
            resend_of: OTHER_DONOR,
            idempotency_key: "donation-receipt/other-chain",
          }),
        ],
      },
      {},
      "refused",
    ],
    [
      "a resend of this parent whose own outcome is unresolved",
      {
        deliveries: [
          delivery(),
          delivery({
            id: NEWER,
            requested_at: "2026-12-05T10:00:00.000Z",
            resend_of: PARENT,
            status: "unknown",
            idempotency_key: "donation-receipt/child",
          }),
        ],
      },
      {},
      "refused",
    ],
    [
      "a resend of this parent that is being sent now",
      {
        deliveries: [
          delivery(),
          delivery({
            id: NEWER,
            requested_at: "2026-12-05T10:00:00.000Z",
            resend_of: PARENT,
            status: "submitting",
            idempotency_key: "donation-receipt/child",
          }),
        ],
      },
      {},
      "in_progress",
    ],
    ["a donor row that is missing", { donors: [] }, {}, "refused"],
    [
      "a donor without an email address",
      {
        donors: [
          {
            id: DONOR,
            tenant_id: TENANT,
            party_id: null,
            name: "Giver",
            email: null,
          },
        ],
      },
      {},
      "refused",
    ],
    [
      "a donor whose consent suppresses the send",
      { answers: opened({ status: "suppressed" }) },
      {
        readSender: vi.fn(async () => SENDER),
        evaluateConsent: vi.fn(async () => SUPPRESSED_CONSENT),
      },
      "suppressed",
    ],
    [
      "an organization with no sender",
      {
        answers: opened({ status: "not_sent", error_code: "sender_missing" }),
      },
      {},
      "refused",
    ],
    [
      "a gift whose applied correction needs a corrected receipt file, for a parent that was delivered",
      { adjustments: [correction] },
      { readSender: vi.fn(async () => SENDER) },
      "refused",
    ],
  ];

  it.each(
    cases.map<
      [string, string, Parameters<typeof world>[0], Partial<MailDependencies>]
    >(([name, setup, deps, outcome]) => [name, outcome, setup, deps]),
  )(
    "%s: %s, with no call to the mail function",
    async (_name, outcome, setup, deps) => {
      const client = world(setup);

      await expect(run(client, envelope(), EVENT_ID, mail(deps))).resolves.toBe(
        outcome,
      );
      expect(
        client.rpcs.filter(([fn]) => fn === "mail_delivery_claim_anchored"),
      ).toEqual([]);
      expect(
        client.rpcs.filter(
          ([fn]) => fn === "mail_delivery_receipt_request_anchored",
        ),
        "FR-146: a refusal is recorded once, and nothing else is",
      ).toEqual(outcome === "refused" ? [RECORDED_FAILURE] : []);
      expect(providerCalls()).toBe(0);

      if (outcome !== "suppressed") {
        return;
      }

      const opens = client.rpcs.filter(
        ([fn]) => fn === "mail_delivery_open_anchored",
      );

      expect(opens).toHaveLength(1);
      expect(opens[0]?.[1]).toMatchObject({
        p_expected_tenant_id: TENANT,
        p_request: { consent: SUPPRESSED_CONSENT },
      });
    },
  );
});

describe("the mail schedule's service-role site", () => {
  const source = readFileSync(
    new URL(
      "../../../../../packages/api/src/workflows/functions/mail-schedule.ts",
      import.meta.url,
    ),
    "utf-8",
  );

  it("still takes the workflow admin client in one place, now shared by the schedule and the resend worker", () => {
    expect(source.match(/requireWorkflowAdminClient\(/g)).toHaveLength(1);
    expect(source).toContain('requireWorkflowAdminClient("mail_schedule")');
  });

  it("its allowlist reason names the resend worker, the ledger table and every command the worker adds", () => {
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

    for (const name of [
      "receiptResendDispatch",
      "workflow_dispatch_requests",
      "public.record_workflow_dispatch_outcome",
      "public.receipt_resend_authorized",
      "public.mail_delivery_receipt_request_anchored",
      "public.mail_receipt_clock",
    ]) {
      expect(reason).toContain(name);
    }
  });
});
