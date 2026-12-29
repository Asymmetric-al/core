import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  lockedReads,
  lockedReadsInSource,
} from "../../integration/api-contract/locked-column-reads";

const SERVICE_KEY_CLIENT = "AdminSupabaseClient";

const SERVICE_KEY_READERS = {
  "packages/api/src/admin/contribution-operations/operations.ts maybeFetchAgreement input.supabaseAdmin: null":
    ["donations.pledge_id", "donor_pledges.stripe_subscription_id"],
  "packages/api/src/admin/contribution-operations/operations.ts readDetailDonation reader: TableReader":
    [
      "donations.donor_id",
      "donations.pledge_id",
      "donations.provider_account_ref",
      "donations.stripe_charge_id",
      "donations.stripe_payment_intent_id",
      "donations.stripe_refund_ids",
    ],
  "packages/api/src/giving/receipt-attempt.ts readGiftReceiptAttempt.read client: AdminSupabaseClient":
    ["email_send_logs.recipient_id"],
  "packages/api/src/giving/receipts.ts sendStagedGiftReceipt input.supabaseAdmin: null":
    ["gift_receipt_facts.fact_reason"],
  "packages/api/src/receipt-files/mail-attachment.ts currentReceiptPayload client: AdminSupabaseClient":
    [
      "gift_receipt_facts.donor_id",
      "gift_receipt_facts.donor_legal_name",
      "gift_receipt_facts.fact_reason",
    ],
  "packages/api/src/receipt-files/mail-attachment.ts pinnedReceiptPayload client: AdminSupabaseClient":
    [
      "gift_receipt_facts.donor_id",
      "gift_receipt_facts.donor_legal_name",
      "gift_receipt_facts.fact_reason",
    ],
  "packages/api/src/shared/queries.ts readOwnDonor supabase: AdminSupabaseClient":
    ["donors.?"],
};

const REVIEWED_DYNAMIC_SELECTS = {
  "packages/api/src/admin/crm/service.ts fetchFilteredDonorRows sessionClient: RequestSessionClient":
    ["donors.?"],
};

const columnsIn = (body: string, client = "RequestSessionClient") =>
  lockedReadsInSource(
    "pkg/file.ts",
    `async function read(client: ${client}, id: string) {\n  ${body}\n}`,
  ).map((read) => read.column);

describe("the reads of locked columns in one source text", () => {
  it.each([
    [
      "an embedded receipt filter",
      'client.from("posted_gifts").select("id, gift_receipt_facts(id)").eq("gift_receipt_facts.fact_reason", id)',
      ["gift_receipt_facts.fact_reason"],
    ],
    [
      "a literal wildcard on donors",
      'client.from("donors").select("*")',
      ["donors.*"],
    ],
    [
      "the pending audit details",
      'client.from("audit_logs").select("id, details")',
      ["audit_logs.details"],
    ],
    [
      "a select list",
      'client.from("posted_gifts").select("id, donor_id")',
      ["posted_gifts.donor_id"],
    ],
    [
      "a renamed or cast column",
      'client.from("gift_receipt_facts").select("name:donor_legal_name, donor_address::text")',
      [
        "gift_receipt_facts.donor_address",
        "gift_receipt_facts.donor_legal_name",
      ],
    ],
    [
      "a whole-row select",
      'client.from("donor_pledges").select("*")',
      ["donor_pledges.*"],
    ],
    [
      "a select without a list",
      'client.from("donor_pledges").select()',
      ["donor_pledges.*"],
    ],
    [
      "a list that is not static",
      'client.from("posted_gifts").select(id)',
      ["posted_gifts.?"],
    ],
    [
      "a filter",
      'client.from("posted_gifts").select("id").eq("donor_id", id)',
      ["posted_gifts.donor_id"],
    ],
    [
      "a filter string with a value in it",
      `client.from("posted_gifts").select("id").or(\`donation_id.is.null,donor_id.eq.\${id}\`)`,
      ["posted_gifts.donor_id"],
    ],
    [
      "a match object",
      'client.from("posted_gifts").select("id").match({ donor_id: id })',
      ["posted_gifts.donor_id"],
    ],
    [
      "a sort",
      'client.from("donor_pledges").select("id").order("stripe_payment_method_id")',
      ["donor_pledges.stripe_payment_method_id"],
    ],
    [
      "a filter added to a query held in a variable",
      'let query = client.from("posted_gifts").select("id"); if (id) { query = query.limit(5).eq("donor_id", id); } await query;',
      ["posted_gifts.donor_id"],
    ],
    [
      "a select on a query a branch put in a variable",
      'let query; if (id) { query = client.from("donors"); } await query.select(id);',
      ["donors.?"],
    ],
    [
      "an embed",
      'client.from("donations").select("id, gift:posted_gifts(id, donor_id)")',
      ["posted_gifts.donor_id"],
    ],
    [
      "a nested embed by its key",
      'client.from("donations").select("id, posted_gifts(id, facts:gift_receipt_facts!gift_receipt_facts_posted_gift_id_fkey(id, donor_legal_name))")',
      ["gift_receipt_facts.donor_legal_name"],
    ],
    [
      "an embed joined on the column",
      'client.from("posted_gifts").select("id, donors(id)")',
      ["posted_gifts.donor_id"],
    ],
    [
      "a table embedded in its donor",
      'client.from("donors").select("id, gift_receipt_facts(id)")',
      ["gift_receipt_facts.donor_id"],
    ],
    [
      "a filter on an embedded table",
      'client.from("donations").select("id, posted_gifts!inner(id)").eq("posted_gifts.donor_id", id)',
      ["posted_gifts.donor_id"],
    ],
  ])("finds %s", (_title, body, columns) => {
    expect(columnsIn(body).sort()).toEqual(columns);
  });

  it.each([
    'client.from("posted_gifts").select("id, donation_id").eq("donation_id", id).order("posted_at")',
    'client.from("donor_pledges").select("id, amount").eq("missionary_id", id)',
    'client.from("staged_gifts").select("id, donor_id, donor:donors(id, name)").eq("donor_id", id)',
    'client.from("donations").select("id, posted_gifts(id, amount)")',
    "Array.from(id)",
  ])("leaves %s alone", (body) => {
    expect(columnsIn(body)).toEqual([]);
  });

  it("distinguishes helpers with the same name in different readers", () => {
    const source = ["first", "second"].map(
      (name) =>
        `function ${name}(client) { const read = () => client.from("donors").select("*"); return read(); }`,
    );

    expect(
      lockedReadsInSource("pkg/file.ts", source.join("\n")).map(
        (read) => read.functionName,
      ),
    ).toEqual(["first.read", "second.read"]);
  });

  it("names the client and its declared type, and null when the function declares none", () => {
    const body = 'client.from("posted_gifts").select("donor_id")';

    expect(
      lockedReadsInSource(
        "pkg/file.ts",
        `const a = (client: ${SERVICE_KEY_CLIENT}) => ${body};\nconst b = (client) => ${body};\nconst c = () => ${body};\nconst d = (input) => input.${body};`,
      ),
    ).toEqual([
      {
        file: "pkg/file.ts",
        line: 1,
        functionName: "a",
        column: "posted_gifts.donor_id",
        receiver: "client",
        client: SERVICE_KEY_CLIENT,
      },
      ...["client", "client", "input.client"].map((receiver, index) => ({
        file: "pkg/file.ts",
        line: index + 2,
        functionName: ["b", "c", "d"][index],
        column: "posted_gifts.donor_id",
        receiver,
        client: null,
      })),
    ]);
  });
});

describe("the reads of locked columns in apps and packages", () => {
  it("are the ones on the service key, and no signed-in session's", () => {
    const readers: Record<string, string[]> = {};

    for (const { file, functionName, receiver, client, column } of lockedReads({
      repoRoot: path.resolve(import.meta.dirname, "../../.."),
      roots: ["apps", "packages"],
    })) {
      const key = `${file} ${functionName} ${receiver}: ${client}`;
      readers[key] = [...new Set([...(readers[key] ?? []), column])].sort();
    }

    expect(readers).toEqual({
      ...SERVICE_KEY_READERS,
      ...REVIEWED_DYNAMIC_SELECTS,
    });
  });
});
