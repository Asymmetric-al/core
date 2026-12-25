import { describe, expect, it } from "vitest";

import { accountingImports, accountingImportsOf } from "./accounting-imports";
import { WHAT_TO_DO_ABOUT_AN_IMPORT } from "./accounting-names";

const ALLOWED = {
  "apps/admin/lib/proxy-pipeline.ts imports @asym/api/admin/accounting/connection-return":
    "The proxy sends a person who comes back from QuickBooks or Xero without a session to the Accounting page. It compares one address and reads no data.",
};

describe("AL-3702: no other part of Core imports the Accounting area", () => {
  it("finds no import but the ones listed with their reason", () => {
    expect(accountingImports(), WHAT_TO_DO_ABOUT_AN_IMPORT).toStrictEqual(
      Object.keys(ALLOWED),
    );
  });

  it.each([
    [
      "apps/admin/app/(app)/contributions/page-client.tsx",
      'import { Moment } from "../accounting/moment";',
      "../accounting/moment",
    ],
    [
      "packages/api/src/donate/checkout.ts",
      'const books = await import("../admin/accounting/service");',
      "../admin/accounting/service",
    ],
    [
      "packages/api/src/donate/checkout.ts",
      'export type { Books } from "@asym/api/admin/accounting/books";',
      "@asym/api/admin/accounting/books",
    ],
  ])("finds a planted import in %s: %s", (file, source, module) => {
    expect(accountingImportsOf(file, source)).toStrictEqual([
      `${file} imports ${module}`,
    ]);
  });

  it("lets the Accounting area import its own files and the rest of Core", () => {
    expect(
      accountingImportsOf(
        "apps/admin/app/(app)/accounting/books.tsx",
        'import { Day } from "./moment"; import { chart } from "@asym/api/admin/accounting/chart-answer";',
      ),
    ).toStrictEqual([]);
    expect(
      accountingImportsOf(
        "apps/admin/app/(app)/contributions/page-client.tsx",
        'import { money } from "@asym/api/money";',
      ),
    ).toStrictEqual([]);
  });
});
