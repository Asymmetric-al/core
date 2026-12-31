import { globSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, test } from "vitest";

const readers = {
  "apps/admin/app/(app)/contributions/contribution-detail-overlay.tsx: organization":
    "Contribution details still present the donor organization.",
  "apps/admin/app/(app)/crm/types.ts: organization, type":
    "Mission Control builds the previous CRM record shape.",
  "packages/api/src/admin/contribution-operations/detail-read-model.ts: organization, organization":
    "Contribution operations still use the recorded donor label and details.",
  "packages/api/src/admin/contribution-operations/operations.ts: organization, organization":
    "Contribution operations load the donor attached to the gift.",
  "packages/api/src/admin/contributions/model.ts: organization, type":
    "Contribution list rows still show the CRM donor type and organization.",
  "packages/api/src/admin/contributions/service.ts: organization, organization, type":
    "Contribution search still filters and selects donor organization.",
  "packages/api/src/admin/crm/detail/person-record.ts: staff_crm_person_record.*":
    "The staff record includes the current donor fields.",
  "packages/api/src/admin/crm/relationships/service.ts: crm_relationships_page.*":
    "Existing CRM relationships still include spouse and organization.",
  "packages/api/src/admin/crm/reports/snapshot.ts: staff_giving_report_snapshot.*":
    "Staff giving reports use the saved donor label.",
  "packages/database/types/database.ts: organization, spouse, type":
    "The compatibility interface describes the stored donor row.",
  "packages/api/src/admin/crm/detail/service.ts: organization, organization, organization, organization, type":
    "CRM detail and merge candidates still use organization labels.",
  "packages/api/src/admin/crm/model.ts: organization, type":
    "CRM grid rows still display both legacy fields.",
  "packages/api/src/admin/crm/service.ts: crm_donor_rows.*, crm_donor_text_page.*, crm_donors_list.*, organization, organization, search_crm_donors.*, type, type":
    "The current CRM list still selects both legacy fields.",
};

const donorRpcs = new Set([
  "missionary_own_partners",
  "staff_crm_person_record",
  "crm_relationships_page",
  "staff_giving_report_snapshot",
  "crm_donor_rows",
  "crm_donor_text_page",
  "crm_donors_by_giving",
  "crm_donors_list",
  "search_crm_donors",
]);

function reads(source: string, path: string) {
  if (
    !/donor|spouse|missionary_own_partners|staff_crm_person_record|crm_relationships_page|staff_giving_report_snapshot/i.test(
      source,
    ) ||
    !/\b(?:spouse|organization|type|select|rpc|donors)\b/i.test(source)
  ) {
    return [];
  }

  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const fields: string[] = [];

  const aliases = new Map<string, string>();

  const rpcAliases = new Map<string, string>();
  const donorQuery = /\.from\(\s*["'`]donors["'`]/;

  function resolve(node: ts.Node) {
    const text = node.getText(file);

    return aliases.get(text) ?? text;
  }

  function recordColumns(node?: ts.Node) {
    let value = node ? resolve(node) : "*";

    if (node && ts.isTemplateExpression(node)) {
      value = [
        node.head.text,
        ...node.templateSpans.flatMap((span) => [
          resolve(span.expression),
          span.literal.text,
        ]),
      ].join("");
    }

    fields.push(...(value.match(/\b(?:organization|spouse|type)\b|\*/g) ?? []));
  }

  function recordRpc(node: ts.Node, rpc: string) {
    let current = node;

    while (
      ts.isPropertyAccessExpression(current.parent) &&
      current.parent.expression === current &&
      ts.isCallExpression(current.parent.parent)
    ) {
      const call = current.parent.parent;

      if (current.parent.name.text === "select") {
        recordColumns(call.arguments[0]);

        return;
      }

      current = call;
    }

    if (
      ts.isVariableDeclaration(current.parent) &&
      ts.isIdentifier(current.parent.name)
    ) {
      rpcAliases.set(current.parent.name.text, rpc);

      return;
    }

    fields.push(`${rpc}.*`);
  }

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "rpc" &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      donorRpcs.has(node.arguments[0].text)
    ) {
      recordRpc(node, node.arguments[0].text);
    }

    if (
      ts.isIdentifier(node) &&
      !ts.isVariableDeclaration(node.parent) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      const rpc = rpcAliases.get(node.text);

      if (rpc) {
        recordRpc(node, rpc);
      }
    }

    if (
      ts.isStringLiteralLike(node) &&
      node.text === "donors" &&
      ts.isLiteralTypeNode(node.parent) &&
      ((ts.isIndexedAccessTypeNode(node.parent.parent) &&
        node.parent.parent.objectType.getText(file).includes("Database[")) ||
        (ts.isTypeReferenceNode(node.parent.parent) &&
          node.parent.parent.typeName.getText(file) === "Tables"))
    ) {
      fields.push("donors row type");
    }

    if (
      ts.isInterfaceDeclaration(node) &&
      node.name.text === "Donor" &&
      node.members.some((member) => member.name?.getText(file) === "spouse")
    ) {
      for (const member of node.members) {
        const key = member.name?.getText(file);

        if (key && /^(?:type|organization|spouse)$/.test(key)) {
          fields.push(key);
        }
      }
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      aliases.set(node.name.text, resolve(node.initializer));
    }

    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : node.argumentExpression.getText(file).replaceAll(/['"]/g, "");

      const receiver = /donor/i.test(node.expression.getText(file))
        ? node.expression.getText(file)
        : resolve(node.expression);

      if (
        key === "spouse" ||
        (key === "organization" && /donor|^other$/i.test(receiver)) ||
        (key === "type" && /\b(?:donor|donorRow|donors\[.+\])$/i.test(receiver))
      ) {
        fields.push(key);
      }
    }

    if (
      ts.isObjectBindingPattern(node) &&
      ts.isVariableDeclaration(node.parent) &&
      node.parent.initializer &&
      /donor/i.test(resolve(node.parent.initializer))
    ) {
      for (const element of node.elements) {
        const key = (element.propertyName ?? element.name).getText(file);

        if (/^(?:type|organization|spouse)$/.test(key)) {
          fields.push(key);
        }
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      donorQuery.test(resolve(node.expression.expression))
    ) {
      const method = node.expression.name.text;

      if (
        [
          "select",
          "eq",
          "neq",
          "ilike",
          "filter",
          "in",
          "order",
          "or",
        ].includes(method)
      ) {
        recordColumns(node.arguments[0]);
      }
    }

    if (
      ts.isStringLiteralLike(node) &&
      /(?:\b(?:from|join)\s+(?:public\.)?donors\b|\bdonors(?:!\w+)*(?:\s*\(|\.\w)|\bname,.*email,.*(?:type|organization|spouse)\s*,)/i.test(
        node.text,
      ) &&
      !donorQuery.test(node.parent.getText(file))
    ) {
      if (/\bdonors(?:!\w+)*\s*\(\s*\*/i.test(node.text)) {
        fields.push("*");
      }

      fields.push(
        ...(node.text.match(/\b(?:organization|spouse|type)\b/g) ?? []),
      );
    }

    ts.forEachChild(node, visit);
  }

  visit(file);

  return fields.sort();
}

test.each([
  ['client.rpc("missionary_own_partners", {})', "missionary_own_partners.*"],
  [
    'const q=client.rpc("missionary_own_partners").order("id"); const a = other ? q.select("name") : q',
    "missionary_own_partners.*",
  ],
  ['client.rpc("staff_crm_person_record")', "staff_crm_person_record.*"],
  ['client.rpc("crm_relationships_page")', "crm_relationships_page.*"],
  [
    'client.rpc("staff_giving_report_snapshot")',
    "staff_giving_report_snapshot.*",
  ],
  ['client.rpc("crm_donors_list").select("name,type")', "type"],
  ['client.from("gifts").select("donors (organization)")', "organization"],
  [
    `const fields = "type"; client.rpc("crm_donors_by_giving").select(\`ready, \${fields}\`)`,
    "type",
  ],
  ['client.from("gifts").select("donors (*)")', "*"],
  [
    'client.from("gifts").select("donors!key!inner(organization)")',
    "organization",
  ],
  ['client.from("gifts").select("donors!key!inner(*)")', "*"],
  ['client.from(`donors`).select("id, type")', "type"],
  [
    'const source = client.from(`donors`); source.select("organization")',
    "organization",
  ],
  ['type D = Tables<"donors">', "donors row type"],
  ['type D = Database["public"]["Tables"]["donors"]["Row"]', "donors row type"],

  ["donor?.organization", "organization"],
  ['row.donor["type"]', "type"],
  ["const {spouse: name} = donor", "spouse"],
  ['client.from("donors").select("id,type")', "type"],
  ['client.from("gifts").select("donors(organization)")', "organization"],
  ['client.from("donors").eq("type", "church")', "type"],
  ['client.from("donors").select()', "*"],
  ['const fields = "id, type"; client.from("donors").select(fields)', "type"],
  [
    'const source = client.from("donors"); source.select("organization")',
    "organization",
  ],
  ['const query = "select d.type from public.donors as d"', "type"],
  ["const alias = donor; alias.type", "type"],
  ['client.rpc("missionary_own_partners").select("id, spouse")', "spouse"],
])("finds a new reader in %s", (code, field) => {
  expect(reads(code, "reader.ts")).toEqual([field]);
});

test("explicit projections exclude legacy columns", () => {
  expect(
    reads(
      'client.rpc("missionary_own_partners").select("id,name")',
      "reader.ts",
    ),
  ).toEqual([]);
});

test('inventories named donor reads in application code. Cannot see aliases built elsewhere, destructured parameters, an embed under another name (donor:donor_id(...)), or Database[...]["Returns"].', () => {
  const actual: string[] = [];

  for (const path of globSync(
    [
      "apps/**/*.{ts,tsx,js,jsx,mjs,mts}",
      "packages/**/*.{ts,tsx,js,jsx,mjs,mts}",
    ],
    {
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/.next/**",
        "**/tests/**",
        "**/*.test.*",
        "**/*.generated.ts",
      ],
    },
  )) {
    const fields = reads(readFileSync(path, "utf-8"), path);

    if (fields.length) {
      actual.push(`${path}: ${fields.join(", ")}`);
    }
  }

  expect(actual.sort()).toEqual(Object.keys(readers).sort());
}, 60_000);
