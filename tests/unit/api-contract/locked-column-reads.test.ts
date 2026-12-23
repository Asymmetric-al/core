import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  lockedReads,
  lockedReadsInSource,
} from "../../integration/api-contract/locked-column-reads";

const SERVICE_KEY_CLIENT = "AdminSupabaseClient";

const columnsIn = (body: string, client = "RequestSessionClient") =>
  lockedReadsInSource(
    "pkg/file.ts",
    `async function read(client: ${client}, id: string) {\n  ${body}\n}`,
  ).map((read) => read.column);

describe("the reads of locked columns in one source text", () => {
  it.each([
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
      ["posted_gifts.*"],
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
    'client.from("donor_pledges").select("id, donor_id, amount").eq("donor_id", id)',
    'client.from("donations").select("id, donor_id, donor:donors(id, name)").eq("donor_id", id)',
    'client.from("donations").select("id, posted_gifts(id, amount)")',
    "Array.from(id)",
  ])("leaves %s alone", (body) => {
    expect(columnsIn(body)).toEqual([]);
  });

  it("names the client's declared type, and null when the function declares none", () => {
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
        column: "posted_gifts.donor_id",
        client: SERVICE_KEY_CLIENT,
      },
      ...[2, 3, 4].map((line) => ({
        file: "pkg/file.ts",
        line,
        column: "posted_gifts.donor_id",
        client: null,
      })),
    ]);
  });
});

describe("the reads of locked columns in apps and packages", () => {
  it("are the receipt mail's alone, on the service key", () => {
    const reads = lockedReads({
      repoRoot: path.resolve(import.meta.dirname, "../../.."),
      roots: ["apps", "packages"],
    });

    expect(
      reads
        .map(({ file, column, client }) => `${file} ${column} ${client}`)
        .sort(),
    ).toEqual(
      [
        "gift_receipt_facts.donor_id",
        "gift_receipt_facts.donor_id",
        "gift_receipt_facts.donor_legal_name",
        "gift_receipt_facts.donor_legal_name",
      ].map(
        (column) =>
          `packages/api/src/receipt-files/mail-attachment.ts ${column} ${SERVICE_KEY_CLIENT}`,
      ),
    );
  });
});
