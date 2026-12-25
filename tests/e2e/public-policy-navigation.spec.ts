import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

async function navigateToPolicyIfNeeded(policies: Locator, label: string) {
  if (label !== "Privacy") {
    await policies.getByRole("link", { name: label }).click();
  }
}

for (const path of ["/privacy", "/terms", "/cookies"]) {
  test(`${path} fits a narrow screen with text enlarged to 200%`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(path);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 2 }).first()).toBeVisible();

    const overflow = await main.evaluate(async (element) => {
      document.documentElement.style.fontSize = "200%";
      await document.fonts.ready;

      return element.scrollWidth - element.clientWidth;
    });

    expect(overflow).toBe(0);
  });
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
