import { expect, test } from "@playwright/test";

import { FIXTURE, panel, ready } from "./helpers";

test("admission capacity counts held and leased unsettled issues like the selector", async ({
  page,
  request,
}) => {
  expect((await request.post(`${FIXTURE}/fixture/reset`)).ok()).toBe(true);
  await ready(page, "/#health");
  const health = panel(page);

  await expect(
    health.getByText("Admitted 3 of 2", { exact: true }),
  ).toBeVisible();
  await expect(health.getByText("Above the configured limit.")).toHaveCount(1);
  await expect(
    health
      .getByRole("list", { name: "Issues counted against capacity" })
      .getByRole("button", { name: "#107", exact: true }),
  ).toBeVisible();
  await expect(health.getByText(/Held issues still count/)).toBeVisible();
  await expect(
    health.getByText(/Held and stopped issues do not count/),
  ).toHaveCount(0);
});

function labels(issue: number) {
  return {
    "core.archon.executor": "candidate-check",
    "core.archon.attempt": "1",
    "core.archon.run": "run-cleanup",
    "core.archon.issue": String(issue),
  };
}

type CleanupFields = {
  cleanup: ReturnType<typeof cleanup>;
  cleanupReconciliation: {
    confirmed: boolean;
    evidence?: {
      ok: boolean;
      cleanupConfirmed: boolean;
      reusable: boolean;
      remaining: string[];
      labels: ReturnType<typeof labels>;
    };
  };
};

function cleanup(issue: number) {
  return {
    runId: "run-cleanup",
    issue,
    receipt: {
      path: "/srv/core-factory/runs/run-cleanup/receipt.json",
      labels: labels(issue),
    },
  };
}

test("admission capacity counts a settled issue until its cleanup is confirmed", async ({
  page,
  request,
}) => {
  expect((await request.post(`${FIXTURE}/fixture/reset`)).ok()).toBe(true);

  const set = async (issue: number, fields: CleanupFields) => {
    const response = await request.post(`${FIXTURE}/fixture/issue-fields`, {
      data: { issue, fields },
    });

    expect(response.ok()).toBe(true);
  };

  await set(103, {
    cleanup: cleanup(103),
    cleanupReconciliation: { confirmed: false },
  });
  await set(104, {
    cleanup: cleanup(104),
    cleanupReconciliation: {
      confirmed: true,
      evidence: {
        ok: true,
        cleanupConfirmed: true,
        reusable: true,
        remaining: [],
        labels: labels(104),
      },
    },
  });

  const snapshot = page.waitForResponse("**/api/console/snapshot?**");
  await ready(page, "/#health");
  const body = await (await snapshot).text();
  expect(body).not.toContain("receipt.json");
  expect(body).not.toContain("core.archon.executor");

  const health = panel(page);

  const counted = health.getByRole("list", {
    name: "Issues counted against capacity",
  });

  await expect(
    health.getByText("Admitted 4 of 2", { exact: true }),
  ).toBeVisible();
  await expect(
    counted.getByRole("button", { name: "#103", exact: true }),
  ).toBeVisible();
  await expect(
    counted.getByRole("button", { name: "#104", exact: true }),
  ).toHaveCount(0);
  await expect(
    health.getByText(
      /until its run releases the lease and its cleanup is confirmed/,
    ),
  ).toBeVisible();
});
