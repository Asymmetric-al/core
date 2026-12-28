import { expect, test } from "vitest";

import { CMS_SCOPE } from "../../../scripts/cms/lib/local-data.mjs";
import {
  checkLedger,
  checkScopeRows,
  requireStrictSettings,
} from "../../../scripts/cms/lib/strict-scope.mjs";

const db = "postgresql://postgres@localhost:3901/postgres";

const settings = {
  PAYLOAD_DATABASE_URI: db,
  SUPABASE_DB_URL: db,
  NEXT_PUBLIC_SUPABASE_URL: "http://localhost:3900",
  CMS_BASE_URL: "http://localhost:3902",
  PLAYWRIGHT_BASE_URL: "http://localhost:3903",
  PLAYWRIGHT_MISSIONARY_BASE_URL: "http://localhost:3904",
  E2E_AUTH_BYPASS: "false",
  DEMO_ADMIN_EMAIL: "demo-owner@givehope.test",
  DEMO_PASSWORD: "demo-password",
};

test("requires live sign-in and the same local database before probing anything", () => {
  expect(() => requireStrictSettings(settings)).not.toThrow("Strict CMS");

  for (const [key, value] of [
    ["SUPABASE_DB_URL", db.replace("3901", "3909")],
    ["CMS_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_MISSIONARY_BASE_URL", "https://example.org"],
    ["E2E_AUTH_BYPASS", "true"],
    ["E2E_SUPABASE_STUB_URL", "http://localhost:9000"],
    ["PLAYWRIGHT_ADMIN_BASE_URL", "https://example.org"],
    ["DEMO_PASSWORD", " "],
    ["DEMO_ADMIN_EMAIL", undefined],
  ] as const) {
    expect(() => requireStrictSettings({ ...settings, [key]: value })).toThrow(
      key,
    );
  }
});

test.each(["Core", "Payload"])(
  "a missing middle migration stops %s even when the latest ran",
  (side) => {
    expect(() => checkLedger(side, ["a", "b", "c"], ["a", "c"])).toThrow(
      `${side} migration b`,
    );
  },
);

test("two sites in one organization and one in another cannot trade documents or lose a menu", () => {
  const { A1, A2, B1 } = CMS_SCOPE.sites;
  expect(A1.tenantId).toBe(A2.tenantId);
  expect(B1.tenantId).not.toBe(A1.tenantId);
  expect(new Set([A1.siteId, A2.siteId, B1.siteId]).size).toBe(3);

  const rows = Object.values(CMS_SCOPE.sites).map((site) => ({
    ...site,
    pageId: crypto.randomUUID(),
    menuId: crypto.randomUUID(),
  }));

  expect(() => checkScopeRows(rows)).not.toThrow("Strict CMS");
  expect(() => checkScopeRows(rows.slice(1))).toThrow("A1");
  expect(() => checkScopeRows([...rows, rows[0]])).toThrow("A1");
  expect(() =>
    checkScopeRows(rows.map((row) => ({ ...row, tenantId: B1.tenantId }))),
  ).toThrow("A1");
  expect(() =>
    checkScopeRows(rows.map((row) => ({ ...row, menuId: null }))),
  ).toThrow("A1");
});

test("the strict runner rejects a missing, skipped, filtered, duplicated or misdirected case", async () => {
  const { requiredCases, checkCaseResults } =
    await import("../../../scripts/cms/lib/strict-cases.mjs");

  const passed = requiredCases.map(({ file, name }) => ({
    file,
    title: name,
    status: "passed",
    project: "auth-mail-admin",
  }));

  expect(() => checkCaseResults(passed)).not.toThrow("Strict CMS");

  for (const change of [
    { status: "skipped" },
    { status: "failed" },
    { project: "auth-mail-donor" },
    { title: "different case" },
  ]) {
    expect(() =>
      checkCaseResults(
        passed.map((row, index) => (index === 0 ? { ...row, ...change } : row)),
      ),
    ).toThrow("Strict CMS");
  }

  expect(() =>
    checkCaseResults([
      ...passed,
      { ...passed[0], title: "a new case", status: "skipped" },
    ]),
  ).toThrow("Strict CMS");

  expect(() => checkCaseResults(passed.slice(1))).toThrow("Strict CMS");
  expect(() => checkCaseResults([...passed, ...passed])).toThrow("Strict CMS");
});
