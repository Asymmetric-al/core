import { expect, test } from "@playwright/test";
import type { Page, Request, Route } from "@playwright/test";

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
    ...overrides,
  };
}

interface Seen {
  method: string;
  url: URL;
  tenant: string | undefined;
  body: unknown;
}

async function serveImports(
  page: Page,
  reads: (Status | { refused: number })[],
  commands: Partial<
    Record<string, Status | { batch_id: string; signedUrl: string }>
  > = {},
) {
  const seen: Seen[] = [];
  let last: Status | { refused: number } = reads[0] ?? status();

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

    const method = (body as { method: string }).method;
    const answer = commands[method];

    if (!answer) {
      await route.fulfill({ status: 409, json: { error: "Not expected" } });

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

  await page.goto(batchPage.toString());

  const progress = page.getByRole("status");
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
    page.getByRole("button", { name: "Reverse this import" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-slot="badge"]')).toHaveText("Imported");
  await expect(page.getByText("In progress")).toHaveCount(0);

  const gets = seen.filter((request) => request.method === "GET");
  expect(gets.length).toBeGreaterThanOrEqual(3);

  for (const request of gets) {
    expect(request.url.searchParams.get("batch_id")).toBe(BATCH_ID);
    expect(request.url.searchParams.get("after")).toBe("0");
    expect(request.tenant).toBe(DEMO_TENANT_ID);
  }
});

test("Another organization's batch shows nothing of it", async ({ page }) => {
  const seen = await serveImports(page, [{ refused: 404 }]);

  await page.goto(batchPage.toString());

  await expect(page.getByText("This import was not found")).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "What the file holds" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Import these records" }),
  ).toHaveCount(0);
  expect(seen[0]?.tenant).toBe(DEMO_TENANT_ID);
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
        errors: [{ row_no: 3, code: "gift_target_missing" }],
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

  await page.goto(imports.toString());

  await page.getByLabel("Source system").fill("old-crm");
  await page.getByLabel("Import file").setInputFiles({
    name: "history.ndjson",
    mimeType: "application/x-ndjson",
    buffer: Buffer.from(
      '{"kind":"donor","source":"old-crm","external_id":"d1","name":"Ada"}\n',
    ),
  });
  await page.getByRole("button", { name: "Upload and check" }).click();

  await expect(page).toHaveURL(new RegExp(`batch=${BATCH_ID}`));
  await expect(page.getByText("File rejected", { exact: true })).toBeVisible({
    timeout: 15_000,
  });

  const rejects = page.getByRole("table", { name: "Rejected rows" });
  await expect(
    rejects.getByRole("row", { name: /3 gift_target_missing/ }),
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

  await page.goto(batchPage.toString());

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

  await expect(page.getByRole("status")).toContainText("In progress");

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

  await page.goto(batchPage.toString());

  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await expect(page.getByText("assignment_revoked")).toBeVisible();

  await page
    .getByLabel("Reason for resuming")
    .fill("I hold the import role now");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("status")).toContainText("In progress");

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

test("An imported batch reverses with a reason inside its window", async ({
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
        state: "reversing",
        phase: "reverse",
        cursor: 0,
        actual: EXPECTED,
      }),
    },
  );

  await page.goto(batchPage.toString());

  await expect(page.getByText("Imported", { exact: true })).toBeVisible();
  await page.getByLabel("Reason for reversing").fill("Wrong file");
  await page.getByRole("button", { name: "Reverse this import" }).click();
  await expect(page.getByRole("status")).toContainText("In progress");

  expect(
    seen
      .filter((request) => request.method === "POST")
      .map((request) => request.body),
  ).toEqual([
    {
      method: "reverse_import",
      args: { p_batch_id: BATCH_ID, p_reason: "Wrong file" },
    },
  ]);
});
