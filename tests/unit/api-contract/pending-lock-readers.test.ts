import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { PENDING_LOCK_COLUMNS } from "../../integration/api-contract/pending-lock-columns";
import {
  inventoryModules,
  parseModule,
  resolveString,
} from "../../integration/api-contract/select-inventory";
import type {
  ModuleLoader,
  SourceModule,
} from "../../integration/api-contract/select-inventory";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const PENDING_LOCK_READERS = new Set([
  "packages/api/src/shared/queries.ts donors.?",
]);

const SERVICE_KEY_READERS = {
  "packages/api/src/admin/contribution-operations/operations.ts maybeFetchAgreement input.supabaseAdmin":
    ["donations.pledge_id", "donor_pledges.stripe_subscription_id"],
  "packages/api/src/admin/contribution-operations/operations.ts readDetailDonation reader":
    [
      "donations.donor_id",
      "donations.pledge_id",
      "donations.provider_account_ref",
      "donations.stripe_charge_id",
      "donations.stripe_payment_intent_id",
      "donations.stripe_refund_ids",
    ],
  "packages/api/src/giving/receipt-attempt.ts readGiftReceiptAttempt client": [
    "email_send_logs.recipient_id",
  ],
  "packages/api/src/giving/receipts.ts sendStagedGiftReceipt input.supabaseAdmin":
    ["gift_receipt_facts.fact_reason"],
  "packages/api/src/receipt-files/mail-attachment.ts currentReceiptPayload client":
    ["gift_receipt_facts.fact_reason"],
  "packages/api/src/receipt-files/mail-attachment.ts pinnedReceiptPayload client":
    ["gift_receipt_facts.fact_reason"],
};

const REVIEWED_DYNAMIC_SELECTS = {
  "packages/api/src/admin/crm/service.ts fetchFilteredDonorRows sessionClient":
    ["donors.?"],
};

const PENDING_TABLE = new RegExp(
  String.raw`\b(?:${[...PENDING_LOCK_COLUMNS.keys()].join("|")})\b`,
);

const QUERY_METHODS =
  /^(?:select|eq|neq|gte?|lte?|like|ilike|i[ns]|isDistinct|contain(?:s|edBy)|overlaps|textSearch|match|not|or|filter|order)$/;

type Read = { file: string; reader: string; name: string };

const named = (text: string, table: string, column: string) =>
  new RegExp(String.raw`(?<![\w.])(?:${table}\.)?${column}\b`).test(text);

function methodOf(call: ts.CallExpression) {
  return ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : "";
}

function tablesIn(node: ts.CallExpression, text: string | null) {
  if (methodOf(node) === "from") {
    return text !== null && PENDING_LOCK_COLUMNS.has(text) ? [text] : [];
  }

  return methodOf(node) === "select" && text !== null
    ? [...PENDING_LOCK_COLUMNS.keys()].filter((table) =>
        new RegExp(String.raw`\b${table}\b[^,()]*\(`).test(text),
      )
    : [];
}

function functionAround(node: ts.Node): ts.Node {
  let around = node.parent;

  while (!ts.isFunctionLike(around) && !ts.isSourceFile(around)) {
    around = around.parent;
  }

  return around;
}

function readerOf(node: ts.CallExpression) {
  let declared: ts.Node = node;

  while (!ts.isSourceFile(declared.parent)) {
    declared = declared.parent;
  }

  let client: ts.Expression = node;

  while (
    ts.isCallExpression(client) &&
    ts.isPropertyAccessExpression(client.expression)
  ) {
    client = client.expression.expression;
  }

  const name = ts.isFunctionDeclaration(declared)
    ? declared.name?.text
    : undefined;

  return `${name ?? "module"} ${client.getText().replaceAll(/\s+/g, "")}`;
}

function columnsNamed(
  scope: ts.Node,
  table: string,
  read: (argument: ts.Expression) => string | null,
) {
  const columns = new Set<string>();

  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);

    if (!ts.isCallExpression(node) || !QUERY_METHODS.test(methodOf(node))) {
      return;
    }

    const argument = node.arguments[0];
    const select = methodOf(node) === "select";
    const text = argument ? read(argument) : "*";

    if (select && text === null) {
      columns.add("?");
    }

    if (select && /(?:^|[,(])\s*\*/.test(text ?? "")) {
      columns.add("*");
    }

    for (const column of PENDING_LOCK_COLUMNS.get(table) ?? []) {
      if (named(text ?? argument?.getText() ?? "", table, column)) {
        columns.add(column);
      }
    }
  };

  visit(scope);

  return columns;
}

function readsOf(module: SourceModule, load: ModuleLoader): Read[] {
  const reads: Read[] = [];

  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);

    if (!ts.isCallExpression(node) || !node.arguments[0]) {
      return;
    }

    const read = (argument: ts.Expression) =>
      resolveString(argument, module, load);

    for (const table of tablesIn(node, read(node.arguments[0]))) {
      for (const column of columnsNamed(functionAround(node), table, read)) {
        reads.push({
          file: module.file,
          reader: readerOf(node),
          name: `${table}.${column}`,
        });
      }
    }
  };

  if (PENDING_TABLE.test(module.sourceFile.text)) {
    visit(module.sourceFile);
  }

  return reads;
}

function byReader(reads: Read[]) {
  const readers: Record<string, string[]> = {};

  for (const { file, reader, name } of reads) {
    const key = `${file} ${reader}`;
    readers[key] = [...new Set([...(readers[key] ?? []), name])].sort();
  }

  return readers;
}

const readsIn = (source: string) =>
  readsOf(parseModule("probe.ts", source), () => null)
    .map(({ name }) => name)
    .sort();

describe("reads of the columns a later migration closes to signed-in sessions", () => {
  it("are at most the listed ones: staff gifts come from the gated functions", () => {
    const reads = inventoryModules(
      {
        repoRoot: REPO_ROOT,
        roots: ["apps", "packages"],
      },
      readsOf,
    );

    const found = new Set(reads.map(({ file, name }) => `${file} ${name}`));

    expect(
      [...PENDING_LOCK_READERS].filter((read) => !found.has(read)),
    ).toEqual([]);

    const settled = reads.filter(
      ({ file, name }) => !PENDING_LOCK_READERS.has(`${file} ${name}`),
    );

    expect(byReader(settled)).toEqual({
      ...SERVICE_KEY_READERS,
      ...REVIEWED_DYNAMIC_SELECTS,
    });
  });

  it.each([
    [
      "a select",
      `client.from("donations").select("id, donor_id")`,
      ["donations.donor_id"],
    ],
    [
      "a constant select",
      `const COLUMNS = "id, pledge_id"; client.from("donations").select(COLUMNS)`,
      ["donations.pledge_id"],
    ],
    [
      "a filter on a query built in steps",
      `function read() { let query = client.from("donations").select("id"); query = query.eq("donor_id", id); return query; }`,
      ["donations.donor_id"],
    ],
    [
      "an order",
      `client.from("email_send_logs").select("id").order("recipient_id")`,
      ["email_send_logs.recipient_id"],
    ],
    [
      "an embed",
      `client.from("posted_gifts").select("id, donations!inner(id, stripe_charge_id)")`,
      ["donations.stripe_charge_id"],
    ],
    [
      "an activity filter",
      `client.from("donor_activities").select("id").eq("donor_id", id)`,
      ["donor_activities.donor_id"],
    ],
    [
      "a pledge and its payment method",
      `client.from("donor_pledges").select("donor_id, payment_method")`,
      ["donor_pledges.donor_id", "donor_pledges.payment_method"],
    ],
    [
      "a receipt fact in an embed",
      `client.from("posted_gifts").select("id, facts:gift_receipt_facts!inner(fact_reason)")`,
      ["gift_receipt_facts.fact_reason"],
    ],
    [
      "a posted entry with an order",
      `client.from("posted_gift_entries").select("entry_kind, entry_reason").order("source_key")`,
      [
        "posted_gift_entries.entry_kind",
        "posted_gift_entries.entry_reason",
        "posted_gift_entries.source_key",
      ],
    ],
    [
      "a filter on an embedded table",
      `client.from("posted_gifts").select("id, gift_receipt_facts(id)").eq("gift_receipt_facts.fact_reason", reason)`,
      ["gift_receipt_facts.fact_reason"],
    ],
    ["every column", `client.from("donors").select("*")`, ["donors.*"]],
    [
      "a select that is not static",
      `client.from("donor_pledges").select(columns)`,
      ["donor_pledges.?"],
    ],
  ])("are seen in %s", (_case, source, expected) => {
    expect(readsIn(source)).toEqual(expected);
  });

  it("are told apart by client: a session's read beside the service key's in one function is another reader", () => {
    const source = `function agreement(input) {
      if (input.sessionClient) return input.sessionClient.from("donor_pledges").select("stripe_subscription_id");
      return input.supabaseAdmin.from("donor_pledges").select("stripe_subscription_id");
    }`;

    expect(
      byReader(readsOf(parseModule("probe.ts", source), () => null)),
    ).toEqual({
      "probe.ts agreement input.sessionClient": [
        "donor_pledges.stripe_subscription_id",
      ],
      "probe.ts agreement input.supabaseAdmin": [
        "donor_pledges.stripe_subscription_id",
      ],
    });
  });

  it("are not claimed for the columns that stay open", () => {
    expect(
      readsIn(
        `client.from("donations").select("id, amount, donors(id)").eq("missionary_id", id)`,
      ),
    ).toEqual([]);
  });
});
