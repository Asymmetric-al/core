import { globSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, test } from "vitest";

const readers = {
  "apps/admin/app/(app)/contributions/contribution-detail-overlay.tsx: organization":
    "Contribution details still present the donor organization.",
  "apps/admin/app/(app)/crm/types.ts: organization, type":
    "Mission Control builds the previous CRM record shape.",
  "apps/missionary/app/donors/donors-page-detail.tsx: type, type, type, type":
    "The badge reads only the projected party kind in the workspace response.",
  "packages/api/src/admin/contribution-operations/detail-read-model.ts: organization, organization":
    "Contribution operations still use the recorded donor label and details.",
  "packages/api/src/admin/contribution-operations/operations.ts: organization, organization":
    "Contribution operations load the donor attached to the gift.",
  "packages/api/src/admin/contributions/model.ts: organization, type":
    "Contribution list rows still show the CRM donor type and organization.",
  "packages/api/src/admin/contributions/service.ts: organization, organization, type":
    "Contribution search still filters and selects donor organization.",
  "packages/api/src/admin/crm/detail/service.ts: organization, organization, organization, organization, type":
    "CRM detail and merge candidates still use organization labels.",
  "packages/api/src/admin/crm/model.ts: organization, type":
    "CRM grid rows still display both legacy fields.",
  "packages/api/src/admin/crm/service.ts: organization, type":
    "The current CRM list still selects both legacy fields.",
};

function reads(source: string, path: string) {
  if (
    !/donor|spouse|missionary_own_partners/i.test(source) ||
    !/\b(?:spouse|organization|type|select)\b/i.test(source)
  ) {
    return [];
  }

  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const fields: string[] = [];

  const aliases = new Map<string, string>();

  const donorQuery =
    /\.(?:from\(\s*["']donors["']|rpc\(\s*["']missionary_own_partners["'])/;

  function resolve(node: ts.Node) {
    const text = node.getText(file);

    return aliases.get(text) ?? text;
  }

  function visit(node: ts.Node) {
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
        (key === "type" && /(?:donor|donorRow|donors\[.+\])$/i.test(receiver))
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
        const value = node.arguments[0] ? resolve(node.arguments[0]) : "*";

        fields.push(
          ...(value.match(/\b(?:organization|spouse|type)\b|\*/g) ?? []),
        );
      }
    }

    if (
      ts.isStringLiteralLike(node) &&
      /(?:\b(?:from|join)\s+(?:public\.)?donors\b|\bdonors(?:!\w+)?(?:\(|\.\w)|\bname,.*email,.*(?:type|organization|spouse)\s*,)/i.test(
        node.text,
      ) &&
      !donorQuery.test(node.parent.getText(file))
    ) {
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

test("reviews each remaining use of legacy donor fields in application code", () => {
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
