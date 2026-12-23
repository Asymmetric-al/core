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

const PENDING_LOCK_READERS = {
  "packages/api/src/admin/crm/reports/service.ts": ["donations.donor_id"],
  "packages/api/src/shared/queries.ts": ["donors.?"],
};

const SERVICE_KEY_READERS = {
  "packages/api/src/admin/contribution-operations/operations.ts": [
    "donations.donor_id",
    "donations.pledge_id",
    "donations.provider_account_ref",
    "donations.stripe_charge_id",
    "donations.stripe_payment_intent_id",
    "donations.stripe_refund_ids",
    "donor_pledges.stripe_subscription_id",
  ],
  "packages/api/src/giving/receipt-attempt.ts": [
    "email_send_logs.recipient_id",
  ],
};

const REVIEWED_DYNAMIC_SELECTS = {
  "packages/api/src/admin/crm/service.ts": ["donors.?"],
};

const PENDING_TABLE = new RegExp(
  String.raw`\b(?:${[...PENDING_LOCK_COLUMNS.keys()].join("|")})\b`,
);

const QUERY_METHODS =
  /^(?:select|eq|neq|gte?|lte?|like|ilike|i[ns]|isDistinct|contain(?:s|edBy)|overlaps|textSearch|match|not|or|filter|order)$/;

type Read = { file: string; name: string };

const named = (text: string, column: string) =>
  new RegExp(String.raw`(?<![\w.])${column}\b`).test(text);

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
      if (named(text ?? argument?.getText() ?? "", column)) {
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
        reads.push({ file: module.file, name: `${table}.${column}` });
      }
    }
  };

  if (PENDING_TABLE.test(module.sourceFile.text)) {
    visit(module.sourceFile);
  }

  return reads;
}

function byFile(reads: Read[]) {
  const files: Record<string, string[]> = {};

  for (const { file, name } of reads) {
    files[file] = [...new Set([...(files[file] ?? []), name])].sort();
  }

  return files;
}

const readsIn = (source: string) =>
  readsOf(parseModule("probe.ts", source), () => null)
    .map(({ name }) => name)
    .sort();

describe("reads of the columns a later migration closes to signed-in sessions", () => {
  it("are the listed ones and no other: staff gifts come from the gated functions", () => {
    const reads = inventoryModules(
      {
        repoRoot: REPO_ROOT,
        roots: [
          "apps/admin",
          "apps/donor",
          "apps/missionary",
          "packages/api/src",
          "packages/auth",
          "packages/database",
        ],
      },
      readsOf,
    );

    expect(byFile(reads)).toEqual({
      ...PENDING_LOCK_READERS,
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
    ["every column", `client.from("donors").select("*")`, ["donors.*"]],
    [
      "a select that is not static",
      `client.from("donor_pledges").select(columns)`,
      ["donor_pledges.?"],
    ],
  ])("are seen in %s", (_case, source, expected) => {
    expect(readsIn(source)).toEqual(expected);
  });

  it("are not claimed for the columns that stay open", () => {
    expect(
      readsIn(
        `client.from("donations").select("id, amount, donors(id)").eq("missionary_id", id)`,
      ),
    ).toEqual([]);
  });
});
