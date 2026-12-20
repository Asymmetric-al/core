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
