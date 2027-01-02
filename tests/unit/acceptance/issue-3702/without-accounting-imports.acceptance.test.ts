import { describe, expect, it } from "vitest";

import {
  ACCOUNTING_SCHEDULES,
  accountingImports,
  accountingImportsOf,
} from "./accounting-imports";
import { WHAT_TO_DO_ABOUT_AN_IMPORT } from "./accounting-names";

const REPORT_RESULTS =
  "packages/api/src/agents/database.ts imports ../admin/accounting/reports-results";

const ALLOWED = {
  "apps/admin/app/(app)/settings/funds/page-client.tsx imports ../../accounting/fund-loan-notice":
    "Staff who can read Accounting see outstanding loans before closing a Fund, and closing still works without the notice.",
  "apps/admin/lib/proxy-pipeline.ts imports @asym/api/admin/accounting/connection-return":
    "The proxy sends a person who comes back from QuickBooks or Xero without a session to the Accounting page. It compares one address and reads no data.",
  "packages/api/src/agent-endpoint/tools.ts imports ../admin/accounting/reports-answer":
    "The endpoint for agents tells a program why a report was refused in the words a person reads. It imports those words and asks accounting nothing.",
  "packages/api/src/agent-endpoint/tools.ts imports ../command-registry/accounting":
    "The endpoint for agents offers the same two registry entries as a person's reads. It imports their descriptions; the read itself is agents/database.ts.",
  [REPORT_RESULTS]:
    "The two agent reads import the owner's report and gaps converters and, separately, their answer type. The converters make no database calls.",
  "packages/api/src/agents/database.ts imports ../command-registry/accounting":
    "The agent reads validate report inputs against the same two registry entries as a person's reads.",
  "packages/api/src/command-registry/index.ts imports ./accounting":
    "The list of everything that can be done and read in Core also lists what accounting offers. It holds descriptions: it asks accounting nothing and reads no data.",
};

describe("AL-3702: no other part of Core imports the Accounting area or asks its address (an address or a function name put together at run time is not seen here)", () => {
  it("finds no import but the ones listed with their reason", () => {
    expect(accountingImports(), WHAT_TO_DO_ABOUT_AN_IMPORT).toStrictEqual(
      Object.keys(ALLOWED).flatMap((edge) =>
        edge === REPORT_RESULTS ? [edge, edge] : [edge],
      ),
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
    [
      "packages/api/src/donate/checkout.ts",
      "const books = await import(`../admin/accounting/service`);",
      "../admin/accounting/service",
    ],
    [
      "packages/api/src/donate/checkout.ts",
      'const books = await import(/* webpackChunkName: "books" */ "../admin/accounting/service");',
      "../admin/accounting/service",
    ],
    [
      "packages/api/src/donate/checkout.ts",
      'const books = await import(\n  // the books\n  "../admin/accounting/service"\n);',
      "../admin/accounting/service",
    ],
    [
      "packages/api/src/workflows/functions/money-schedule.ts",
      'import { runBooks } from "../../admin/accounting/books";',
      "../../admin/accounting/books",
    ],
  ])("finds a planted import in %s: %s", (file, source, module) => {
    expect(accountingImportsOf(file, source)).toStrictEqual([
      `${file} imports ${module}`,
    ]);
  });

  it.each([
    'await fetch("/api/admin/accounting/books");',
    `await fetch(\`/api/admin/accounting?entity=\${entity}\`);`,
    `await fetch(\`\${origin}/api/admin/accounting/\${page}\`);`,
    'const address = "/api/admin/accounting";',
  ])("finds a page outside Accounting that asks its address: %s", (source) => {
    const file = "apps/admin/app/(app)/contributions/page-client.tsx";

    expect(accountingImportsOf(file, source)).toStrictEqual([
      `${file} asks /api/admin/accounting`,
    ]);
  });

  it("lets a schedule that belongs to accounting, listed with its reason, import what it runs", () => {
    expect(
      Object.keys(ACCOUNTING_SCHEDULES).filter(
        (file) => !file.startsWith("packages/api/src/workflows/functions/"),
      ),
    ).toStrictEqual([]);
    expect(
      accountingImportsOf(
        "packages/api/src/workflows/functions/settlement-schedule.ts",
        'import { runSettlementSchedule } from "../../admin/accounting/settlement-schedule";',
      ),
    ).toStrictEqual([]);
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
