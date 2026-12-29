import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page, Request, Route } from "@playwright/test";
import { z } from "zod";

import { DEMO_TENANT_ID } from "../../packages/auth/constants";
import { adminBaseURL } from "./base-urls";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { demoTenantPath } from "./helpers/tenant-address";

import type { Status, Summary } from "@asym/database/types";

const BATCH_ID = "5c1d0e7a-2f3b-4c4d-8e5f-6a7b8c9d0e1f";
const ENTITY_ID = "8f2e4c6a-1b3d-4e5f-9a7b-0c1d2e3f4a5b";
const DIGEST = "c".repeat(64);
const STORAGE_URL = `https://example.supabase.co/storage/v1/object/upload/sign/core-imports/${DEMO_TENANT_ID}/${BATCH_ID}/input.ndjson?token=signed`;
const imports = new URL(demoTenantPath("/crm/imports"), adminBaseURL);
const batchPage = new URL(`${imports.pathname}?batch=${BATCH_ID}`, imports);

function firstImportRead(page: Page, destination: URL) {
  const batch = destination.searchParams.get("batch");

  return page.waitForResponse((response) => {
    const url = new URL(response.url());

    return (
      url.origin === destination.origin &&
      url.pathname === "/api/admin/crm/imports" &&
      response.request().method() === "GET" &&
      (batch === null
        ? url.searchParams.get("active") === "true"
        : url.searchParams.get("batch_id") === batch)
    );
  });
}

async function openImports(page: Page, destination: URL) {
  const [response] = await Promise.all([
    firstImportRead(page, destination),
    page.goto(destination.toString()),
  ]);

  if (destination.searchParams.has("batch") && response.ok()) {
    await page.getByRole("button", { name: "Copy import ID" }).waitFor();
  }
}

async function expectBatchPage(page: Page) {
  await page.waitForURL(batchPage.toString(), { waitUntil: "commit" });
  await page.getByRole("button", { name: "Copy import ID" }).waitFor();
  await expect(page).toHaveURL(batchPage.toString());
}

function importStatus(page: Page) {
  return page.getByRole("main").getByRole("status");
}

const EXPECTED: Summary = {
  counts: { worker: 1, fund: 1, donor: 2, gift: 3 },
  totals: { [`${ENTITY_ID}/usd`]: "15000" },
  created: 7,
  unchanged: 0,
};

function status(overrides: Partial<Status> = {}): Status {
  return {
    batch_id: BATCH_ID,
    state: "ready",
    phase: null,
    cursor: 7,
    digest: DIGEST,
    expected: EXPECTED,
    actual: null,
    rejected: 0,
    errors: [],
    problem: null,
    reverse_until: null,
    discard_at: null,
    discarded: false,
    purge_problem: null,
    source: "old-crm",
    created_at: "2026-12-22T15:00:00Z",
    legal_entities: { [ENTITY_ID]: "Hope Missions Inc." },
    reversal: null,
    addresses: null,
    ...overrides,
  };
}

const command = z.object({ method: z.string() });

interface Seen {
  method: string;
  url: URL;
  tenant: string | undefined;
  body: unknown;
}

type Answer = Status | { batch_id: string; signedUrl: string } | Refusal;

interface Refusal {
  refused: number;
  error?: string;
}

async function serveImports(
  page: Page,
  reads: (Status | Refusal)[],
  commands: Partial<Record<string, Answer | Answer[]>> = {},
  activeBatchId: string | null = null,
) {
  const seen: Seen[] = [];
  let last: Status | Refusal = reads[0] ?? status();

  await page.route("**/api/admin/crm/imports**", async (route: Route) => {
    const request: Request = route.request();
    const url = new URL(request.url());

    const body: unknown =
      request.method() === "POST" ? request.postDataJSON() : null;

    seen.push({
      method: request.method(),
      url,
      tenant: request.headers()["x-asym-tenant"],
      body,
    });

    if (request.method() === "GET") {
      if (url.searchParams.get("active") === "true") {
        await route.fulfill({ json: { batch_id: activeBatchId } });

        return;
      }

      last = reads.shift() ?? last;

      if ("refused" in last) {
        await route.fulfill({
          status: last.refused,
          json: { error: "Import batch not found" },
          headers: { "cache-control": "no-store" },
        });

        return;
      }

      await route.fulfill({
        json: last,
        headers: { "cache-control": "no-store" },
      });

      return;
    }

    const method = command.parse(body).method;
    const planned = commands[method];

    let answer: Answer | undefined;

    if (Array.isArray(planned)) {
      answer = planned.length > 1 ? planned.shift() : planned[0];
    } else {
      answer = planned;
    }

    if (!answer) {
      await route.fulfill({ status: 409, json: { error: "Not expected" } });

      return;
    }

    if ("refused" in answer) {
      await route.fulfill({
        status: answer.refused,
        json: { error: answer.error ?? "Import request refused." },
        headers: { "cache-control": "no-store" },
      });

      return;
    }

    if ("state" in answer) {
      last = answer;
    }

    await route.fulfill({ json: answer });
  });

  return seen;
}

test.use({ reducedMotion: "reduce" });

test.beforeEach(async ({ page, context }) => {
  await hideNextDevOverlay(context);

  const session = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  expect(session).toMatchObject({ ok: true, synthetic: true });
});

test("A batch in progress is shown as in progress until its counts match", async ({
  page,
}) => {
  const reads: Status[] = [
    status({
      state: "committing",
      phase: "apply",
      cursor: 2,
      actual: {
        ...EXPECTED,
        counts: { worker: 1, fund: 1, donor: 0, gift: 0 },
        created: 2,
        totals: {},
      },
    }),
  ];

  const seen = await serveImports(page, reads);

  await openImports(page, batchPage);

  const progress = importStatus(page);

  const timing = page.getByText(
    "Core works through imports in turns, at least every 10 minutes. You can leave this page.",
    { exact: true },
  );

  await expect(timing).toBeVisible();
  await expect(progress).toContainText("In progress");
  await expect(progress).toContainText("2 of 7 rows imported");
  await expect(page.getByText("Importing", { exact: true })).toBeVisible();

  reads.push(
    status({
      state: "committing",
      phase: "apply",
      cursor: 5,
      actual: {
        ...EXPECTED,
        counts: { worker: 1, fund: 1, donor: 2, gift: 1 },
        created: 5,
        totals: { [`${ENTITY_ID}/usd`]: "5000" },
      },
    }),
  );

  await expect(progress).toContainText("5 of 7 rows imported", {
    timeout: 15_000,
  });

  reads.push(
    status({
      state: "committed",
      cursor: 7,
      actual: EXPECTED,
      reverse_until: "2099-01-01T00:00:00Z",
    }),
  );

  await expect(
    page.getByRole("button", { name: "Prepare reversal" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-slot="badge"]')).toHaveText("Imported");
  await expect(page.getByText("In progress")).toHaveCount(0);
  await expect(timing).toHaveCount(0);

  const gets = seen.filter((request) => request.method === "GET");
  expect(gets.length).toBeGreaterThanOrEqual(3);

  for (const request of gets) {
    expect(request.url.searchParams.get("batch_id")).toBe(BATCH_ID);
    expect(request.url.searchParams.get("after")).toBe("0");
    expect(request.tenant).toBe(DEMO_TENANT_ID);
  }
});

for (const batch of ["", "bad", "11111111-1111-1111-1111-11111111111"]) {
  test(`An invalid batch link (?batch=${batch}) offers a fresh start without a lookup`, async ({
    page,
  }) => {
    const seen = await serveImports(page, [{ refused: 400 }]);
    const start = new URL("?from=crm", imports);

    await page.goto(`${start}&batch=${batch}`);

    await expect(page.getByText("This import was not found")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
    expect(seen).toEqual([]);

    await Promise.all([
      firstImportRead(page, start),
      page.getByRole("button", { name: "Start another import" }).press("Enter"),
    ]);
    expect(
      seen.every(({ url }) => url.searchParams.get("active") === "true"),
    ).toBe(true);
    await expect(page).toHaveURL(start.toString());
    await expect(page.getByLabel("Source system")).toBeVisible();
  });
}

for (const refused of [403, 404]) {
  test(`Another organization's batch shows nothing of it (${refused})`, async ({
    page,
  }) => {
    const seen = await serveImports(page, [{ refused }]);

    await openImports(page, batchPage);

    await expect(page.getByText("This import was not found")).toBeVisible();
    await expect(importStatus(page)).toHaveCount(0);
    await expect(
      page.getByRole("table", { name: "What the file holds" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Import these records" }),
    ).toHaveCount(0);
    expect(seen[0]?.tenant).toBe(DEMO_TENANT_ID);
  });
}

for (const source of ["", "   "]) {
  test(`UI-116 a blank source system is required (${JSON.stringify(source)})`, async ({
    page,
  }) => {
    const seen = await serveImports(page, []);

    await openImports(page, imports);
    await page.getByLabel("Source system").fill(source);
    await page.getByRole("button", { name: "Upload and check" }).click();

    await expect(page.getByText("Enter the source system.")).toBeVisible();
    await expect(
      page.getByText("Use letters, numbers, dashes or underscores, up to 100."),
    ).toHaveCount(0);
    await expect(page.getByLabel("Source system")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(
      page.getByText(
        /Use demo data only\. An uploaded file and its checked rows can be deleted/,
      ),
    ).toBeVisible();
    expect(seen.filter((request) => request.method === "POST")).toEqual([]);
  });
}

test("UI-116 a malformed source system explains the allowed characters", async ({
  page,
}) => {
  const seen = await serveImports(page, []);

  await openImports(page, imports);
  await page.getByLabel("Source system").fill("old crm");
  await page.getByRole("button", { name: "Upload and check" }).click();

  await expect(
    page.getByText("Use letters, numbers, dashes or underscores, up to 100."),
  ).toBeVisible();
  await expect(page.getByText("Enter the source system.")).toHaveCount(0);
  expect(seen.filter((request) => request.method === "POST")).toEqual([]);
});

test("The file goes straight to storage and its rejected rows block the import", async ({
  page,
}) => {
  const seen = await serveImports(
    page,
    [
      status({
        state: "validating",
        phase: "validate",
        cursor: 1,
        digest: null,
        expected: null,
      }),
      status({
        state: "rejected",
        cursor: 4,
        rejected: 1,
        errors: [
          {
            row_no: 3,
            code: "invalid_gift",
            detail: { field: "amount", reason: "amount_format", value: "-500" },
          },
        ],
      }),
    ],
    {
      issue_import_upload: { batch_id: BATCH_ID, signedUrl: STORAGE_URL },
      start_import_dry_run: status({
        state: "validating",
        phase: "validate",
        cursor: 0,
        digest: null,
        expected: null,
      }),
    },
  );

  const stored: { method: string; body: string | null }[] = [];

  await page.route(
    "**/storage/v1/object/upload/sign/core-imports/**",
    async (route) => {
      stored.push({
        method: route.request().method(),
        body: route.request().postData(),
      });
      await route.fulfill({ status: 200, json: { Key: "input.ndjson" } });
    },
  );

  await openImports(page, imports);
  await expect(
    page.getByText(
      "Use demo data only. An uploaded file and its checked rows can be deleted from 24 hours after the last upload attempt if the file is never checked, from 14 days after the check last changed if it is never fully imported, or from 30 days after it is imported. Deletion may come later, and never happens while an import is on hold or paused partway through importing or reversing.",
    ),
  ).toBeVisible();

  const file = page.getByLabel("Import file");
  await expect(file).toHaveAccessibleDescription(
    /UTF-8.*\.ndjson.*\.jsonl.*one JSON record per line/i,
  );
  await expect(file).toHaveAccessibleDescription(
    /16,384 bytes, excluding the line break/i,
  );
  await expect(page.getByText(/last record.*line break/i)).toBeVisible();

  await page.getByLabel("Source system").fill("old-crm");
  await file.setInputFiles({
    name: "history.ndjson",
    mimeType: "application/x-ndjson",
    buffer: Buffer.from(
      '{"kind":"donor","source":"old-crm","external_id":"d1","name":"Ada"}\n',
    ),
  });
  await page.getByRole("button", { name: "Upload and check" }).click();

  await expectBatchPage(page);
  await expect(page.getByText("File rejected", { exact: true })).toBeVisible({
    timeout: 15_000,
  });

  const rejects = page.getByRole("table", { name: "Rejected rows" });
  await expect(
    rejects.getByRole("row", {
      name: /^3 "amount" must be a whole number .* In the file: -500 invalid_gift$/,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Import these records" }),
  ).toHaveCount(0);

  expect(stored).toEqual([
    {
      method: "PUT",
      body: '{"kind":"donor","source":"old-crm","external_id":"d1","name":"Ada"}\n',
    },
  ]);

  const posts = seen.filter((request) => request.method === "POST");
  expect(posts.map((request) => request.body)).toEqual([
    {
      method: "issue_import_upload",
      args: {
        p_source: "old-crm",
        p_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    },
    { method: "start_import_dry_run", args: { p_batch_id: BATCH_ID } },
  ]);
  expect(seen.every((request) => request.tenant === DEMO_TENANT_ID)).toBe(true);
});

test("A clean dry run imports with a reason and the sealed digest and counts", async ({
  page,
}) => {
  const seen = await serveImports(page, [status()], {
    commit_import: status({
      state: "committing",
      phase: "apply",
      cursor: 0,
      actual: null,
    }),
  });

  await openImports(page, batchPage);

  await expect(
    page.getByText("Ready to import", { exact: true }),
  ).toBeVisible();
  const table = page.getByRole("table", { name: "What the file holds" });
  await expect(table.getByRole("row", { name: /Gifts 3/ })).toBeVisible();
  await expect(page.getByText("$150.00")).toBeVisible();

  const commit = page.getByRole("button", { name: "Import these records" });
  await commit.click();
  await expect(page.getByText("Give a reason")).toBeVisible();
  expect(seen.some((request) => request.method === "POST")).toBe(false);

  await page
    .getByLabel("Reason for importing")
    .fill("Moving from the old system");
  await commit.click();

  await expect(importStatus(page)).toContainText("In progress");

  const posts = seen.filter((request) => request.method === "POST");
  expect(posts.map((request) => request.body)).toEqual([
    {
      method: "commit_import",
      args: {
        p_batch_id: BATCH_ID,
        p_digest: DIGEST,
        p_expected: EXPECTED,
        p_reason: "Moving from the old system",
      },
    },
  ]);
});

for (const state of ["rejected", "paused"] as const) {
  test(`Gift total limit in a ${state} batch explains what was posted`, async ({
    page,
  }) => {
    const paused = state === "paused";

    const seen = await serveImports(page, [
      status({
        state,
        phase: paused ? "apply" : null,
        problem: "gift_total_overflow",
      }),
    ]);

    await openImports(page, batchPage);

    const message = page.getByText(
      paused ? /already posted/i : /nothing was posted/i,
    );

    await expect(message).toBeVisible();
    await expect(message).toContainText(
      paused ? /resume or stop/i : /check the file again/i,
    );
    await expect(
      page.getByRole("table", { name: "Rejected rows" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Import these records" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Resume" })).toHaveCount(
      paused ? 1 : 0,
    );
    expect(seen.filter((request) => request.method === "POST")).toEqual([]);
  });
}

for (const phase of ["apply", "reverse"] as const) {
  test(`An administrator can reopen a paused ${phase} after starting another import or returning without the URL`, async ({
    page,
  }) => {
    const seen = await serveImports(
      page,
      [status({ state: "paused", phase, problem: "authority_revoked" })],
      {},
      BATCH_ID,
    );

    await openImports(page, batchPage);
    await expect(page.getByLabel("Reason for resuming")).toBeVisible();
    await Promise.all([
      firstImportRead(page, imports),
      page.getByRole("button", { name: "Start another import" }).click(),
    ]);
    await expect(page).toHaveURL(imports.toString());
    const reopen = page.getByRole("link", { name: "Open current import" });
    await expect(reopen).toBeVisible();
    await expect(page.getByLabel("Source system")).toBeVisible();

    await Promise.all([firstImportRead(page, imports), page.reload()]);
    await expect(reopen).toBeVisible();
    await reopen.focus();
    await Promise.all([
      firstImportRead(page, batchPage),
      reopen.press("Enter"),
    ]);
    await expectBatchPage(page);
    await expect(page.getByLabel("Reason for resuming")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Stop this import" }),
    ).toHaveCount(phase === "apply" ? 1 : 0);
    expect(
      seen.filter(({ url }) => url.searchParams.has("active")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      seen.every(
        ({ method, tenant }) => method === "GET" && tenant === DEMO_TENANT_ID,
      ),
    ).toBe(true);
  });
}

test("A paused batch resumes in its phase with a reason", async ({ page }) => {
  const seen = await serveImports(
    page,
    [
      status({
        state: "paused",
        phase: "apply",
        cursor: 3,
        problem: "assignment_revoked",
      }),
    ],
    {
      resume_import: status({ state: "committing", phase: "apply", cursor: 3 }),
    },
  );

  await openImports(page, batchPage);

  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await expect(page.getByText("assignment_revoked")).toBeVisible();

  await page
    .getByLabel("Reason for resuming")
    .fill("I hold the import role now");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(importStatus(page)).toContainText("In progress");

  expect(
    seen
      .filter((request) => request.method === "POST")
      .map((request) => request.body),
  ).toEqual([
    {
      method: "resume_import",
      args: {
        p_batch_id: BATCH_ID,
        p_phase: "apply",
        p_reason: "I hold the import role now",
      },
    },
  ]);
});

test("The keyboard alone archives an import's people, after a dialog that changes nothing by itself", async ({
  page,
}) => {
  const seen = await serveImports(
    page,
    [
      status({
        state: "committed",
        actual: EXPECTED,
        reverse_until: "2099-01-01T00:00:00Z",
      }),
    ],
    {
      reverse_import: status({
        state: "reversed",
        actual: EXPECTED,
        reversal: {
          people_archived: 2,
          people_kept: 1,
          gifts_stay: 3,
          funds_stay: 1,
        },
      }),
    },
  );

  const posts = () =>
    seen
      .filter((request) => request.method === "POST")
      .map((request) => request.body);

  await openImports(page, batchPage);

  const prepare = page.getByRole("button", { name: "Prepare reversal" });

  const dialog = page.getByRole("alertdialog", {
    name: "Archive the people this import added?",
  });

  await prepare.focus();
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("heading", {
      name: "Archive the people this import added?",
    }),
  ).toBeFocused();

  const { violations } = await new AxeBuilder({ page })
    .include('[data-slot="alert-dialog-content"]')
    .analyze();

  expect(violations).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(prepare).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Reason")).toBeFocused();
  await page.keyboard.type("Wrong file");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(prepare).toBeFocused();
  expect(posts()).toEqual([]);

  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Reason")).toHaveValue("");
  await page.keyboard.type("Wrong file");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(
    dialog.getByRole("button", { name: "Archive untouched people" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");

  const result = page.getByRole("table", {
    name: "What happened to its records",
  });

  await expect(
    result.getByRole("row", { name: "People archived 2" }),
  ).toBeVisible();
  await expect(
    result.getByRole("row", { name: "Gifts that stay 3" }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Import from old-crm")).toBeFocused();

  expect(posts()).toEqual([
    {
      method: "reverse_import",
      args: {
        p_batch_id: BATCH_ID,
        p_action: "reverse",
        p_reason: "Wrong file",
      },
    },
  ]);
});

test("Rejected rows, account claims and the reversal dialog fit a 320 pixel screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });

  const sidewaysScroll = () =>
    page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

  await serveImports(page, [
    status({
      state: "rejected",
      rejected: 2,
      errors: [
        {
          row_no: 5,
          code: "target_unavailable",
          detail: { field: "lines.2.target_ref", reason: "not_found" },
        },
        {
          row_no: 104_857,
          code: "invalid_gift",
          detail: {
            field: "amount",
            reason: "amount_format",
            value: "-999999999999.999",
          },
        },
      ],
    }),
  ]);

  await openImports(page, batchPage);

  const rejects = page.getByRole("table", { name: "Rejected rows" });

  await expect(
    rejects.getByText(/^Line 2 names a worker or fund/),
  ).toBeVisible();
  expect(await sidewaysScroll()).toBeLessThanOrEqual(0);
  expect(
    await rejects.evaluate(
      (table) => table.scrollWidth - (table.parentElement?.clientWidth ?? 0),
    ),
  ).toBeLessThanOrEqual(0);

  await page.unroute("**/api/admin/crm/imports**");
  await serveImports(page, [
    status({
      state: "committed",
      actual: EXPECTED,
      reverse_until: "2099-01-01T00:00:00Z",
    }),
  ]);
  await Promise.all([firstImportRead(page, batchPage), page.reload()]);

  const accounts = page.getByRole("region", {
    name: "Online accounts for these donors",
  });

  await expect(
    accounts.getByRole("button", {
      name: "Let these donors claim their records",
    }),
  ).toBeVisible();
  expect(
    await accounts.evaluate(
      (region) => region.scrollWidth - region.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Prepare reversal" }).click();

  const dialog = page.getByRole("alertdialog");

  await expect(
    dialog.getByRole("button", { name: "Archive untouched people" }),
  ).toBeInViewport({ ratio: 1 });
  expect(await sidewaysScroll()).toBeLessThanOrEqual(0);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test("A refused import says so and reads the batch again", async ({ page }) => {
  const blocker = "deb843ff-a38c-4269-b50a-d159ac314a4d";

  const seen = await serveImports(
    page,
    [status(), status()],
    {
      commit_import: { refused: 409 },
    },
    blocker,
  );

  await openImports(page, batchPage);

  await page
    .getByLabel("Reason for importing")
    .fill("Moving from the old system");
  await page.getByRole("button", { name: "Import these records" }).click();

  await expect(page.getByText("Import request refused.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open current import" }),
  ).toHaveAttribute("href", `${imports.pathname}?batch=${blocker}`);

  await expect
    .poll(() => {
      const post = seen.findIndex((request) => request.method === "POST");

      return (
        post !== -1 &&
        seen
          .slice(post + 1)
          .some(
            (r) =>
              r.method === "GET" &&
              r.url.searchParams.get("batch_id") === BATCH_ID,
          )
      );
    })
    .toBe(true);
});

test("A check that failed to start starts again without storing the file twice", async ({
  page,
}) => {
  const seen = await serveImports(
    page,
    [
      status({
        state: "uploading",
        cursor: 0,
        digest: null,
        expected: null,
      }),
      status({
        state: "validating",
        phase: "validate",
        cursor: 0,
        digest: null,
        expected: null,
      }),
    ],
    {
      issue_import_upload: { batch_id: BATCH_ID, signedUrl: STORAGE_URL },
      start_import_dry_run: [
        { refused: 503, error: "Import unavailable." },
        status({
          state: "validating",
          phase: "validate",
          cursor: 0,
          digest: null,
          expected: null,
        }),
      ],
    },
  );

  const stored: string[] = [];

  await page.route(
    "**/storage/v1/object/upload/sign/core-imports/**",
    async (route) => {
      stored.push(route.request().method());
      await route.fulfill({ status: 200, json: { Key: "input.ndjson" } });
    },
  );

  await openImports(page, imports);

  await page.getByLabel("Source system").fill("old-crm");
  await page.getByLabel("Import file").setInputFiles({
    name: "history.ndjson",
    mimeType: "application/x-ndjson",
    buffer: Buffer.from(
      '{"kind":"donor","source":"old-crm","external_id":"d1","name":"Ada"}\n',
    ),
  });

  const start = page.getByRole("button", { name: "Upload and check" });
  await start.click();
  await expect(page.getByText("Import unavailable.")).toBeVisible();

  await start.click();
  await expectBatchPage(page);

  expect(stored).toEqual(["PUT"]);
  expect(
    seen
      .filter((request) => request.method === "POST")
      .map((request) => command.parse(request.body).method),
  ).toEqual([
    "issue_import_upload",
    "start_import_dry_run",
    "start_import_dry_run",
  ]);
});

test("A retry opens the finished check if its first response went missing", async ({
  page,
}) => {
  const seen = await serveImports(page, [status()], {
    issue_import_upload: { batch_id: BATCH_ID, signedUrl: STORAGE_URL },
    start_import_dry_run: { refused: 503, error: "Import unavailable." },
  });

  const stored: string[] = [];

  await page.route(
    "**/storage/v1/object/upload/sign/core-imports/**",
    async (route) => {
      stored.push(route.request().method());
      await route.fulfill({ status: 200, json: { Key: "input.ndjson" } });
    },
  );

  await openImports(page, imports);
  await page.getByLabel("Source system").fill("old-crm");
  await page.getByLabel("Import file").setInputFiles({
    name: "history.ndjson",
    mimeType: "application/x-ndjson",
    buffer: Buffer.from(
      '{"kind":"donor","source":"old-crm","external_id":"d1","name":"Ada"}\n',
    ),
  });

  const submit = page.getByRole("button", { name: "Upload and check" });
  await submit.click();
  await expect(page.getByText("Import unavailable.")).toBeVisible();
  await submit.click();
  await expectBatchPage(page);
  await expect(
    page.getByRole("button", { name: "Import these records" }),
  ).toBeVisible();

  expect(stored).toEqual(["PUT"]);
  expect(
    seen
      .filter((r) => r.method === "POST")
      .map((r) => command.parse(r.body).method),
  ).toEqual(["issue_import_upload", "start_import_dry_run"]);
});

test("A batch stuck while importing stops with a reason", async ({ page }) => {
  const seen = await serveImports(
    page,
    [
      status({
        state: "paused",
        phase: "apply",
        cursor: 3,
        problem: "gift_target_unavailable",
      }),
    ],
    {
      reverse_import: status({
        state: "reversing",
        phase: "reverse",
        cursor: 0,
      }),
    },
  );

  await openImports(page, batchPage);

  await expect(page.getByText("gift_target_unavailable")).toBeVisible();
  await expect(page.getByLabel("Reason for resuming")).toBeVisible();

  await page.getByRole("button", { name: "Stop this import" }).click();

  const dialog = page.getByRole("alertdialog", {
    name: "Stop this import for good?",
  });

  await dialog.getByLabel("Reason").fill("The fund was closed");
  expect(seen.some((request) => request.method === "POST")).toBe(false);
  await dialog.getByRole("button", { name: "Stop import" }).click();
  await expect(importStatus(page)).toContainText("In progress");

  expect(
    seen
      .filter((request) => request.method === "POST")
      .map((request) => request.body),
  ).toEqual([
    {
      method: "reverse_import",
      args: {
        p_batch_id: BATCH_ID,
        p_action: "stop",
        p_reason: "The fund was closed",
      },
    },
  ]);
});

test("A stopped batch says what happened and offers nothing more", async ({
  page,
}) => {
  await serveImports(page, [status({ state: "stopped", actual: EXPECTED })]);

  await openImports(page, batchPage);

  await expect(page.locator('[data-slot="badge"]')).toHaveText("Stopped");
  await expect(
    page.getByText("This import was stopped", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Import|Resume|Reverse|Stop/ }),
  ).toHaveCount(0);
});
