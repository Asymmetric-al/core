import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

async function navigateToPolicyIfNeeded(policies: Locator, label: string) {
  if (label !== "Privacy") {
    await policies.getByRole("link", { name: label }).click();
  }
}

test("policy navigation keeps the current document and its heading in view", async ({
  page,
}) => {
  await page.goto("/privacy");

  for (const [label, title] of [
    ["Privacy", "Privacy Policy"],
    ["Terms", "Terms of Service"],
    ["Cookies", "Cookie Policy"],
  ] as const) {
    const policies = page.getByRole("navigation", { name: "Policies" });
    await navigateToPolicyIfNeeded(policies, label);

    const heading = page.getByRole("heading", { level: 1, name: title });
    await expect(heading).toBeVisible();
    await expect(policies.getByRole("link", { name: label })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect
      .poll(async () => {
        const nav = await page
          .getByRole("banner")
          .locator(":scope > :not(a)")
          .boundingBox();

        const box = await heading.boundingBox();

        return Boolean(nav && box && box.y >= nav.y + nav.height);
      })
      .toBe(true);
  }
});
