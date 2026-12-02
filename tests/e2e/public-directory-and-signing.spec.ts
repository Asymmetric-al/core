import { expect, test } from "@playwright/test";

test("directory search and single-choice filters recover to the same search field", async ({
  page,
}) => {
  await page.goto("/workers");
  const search = page.getByRole("textbox", { name: /Search missionaries/ });
  await expect(
    page.getByRole("heading", { name: "Missionary directory" }),
  ).toBeVisible();
  const missionFocus = page.getByRole("button", { name: /^Mission focus/ });
  const label = missionFocus.getByText("Mission focus", { exact: true });
  await expect(label).toBeVisible();
  expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await search.fill("Medical Mission");
  await expect(
    page.getByRole("heading", { name: "Dr. Sarah Smith" }),
  ).toBeVisible();
  await expect(page.locator("article")).toHaveCount(1);
  await search.clear();
  await missionFocus.click();
  const item = page.getByRole("menuitemradio").nth(1);
  await item.click();
  await page.keyboard.press("Escape");
  await search.fill("ไม่มีผลลัพธ์-xyz");
  await expect(
    page.getByRole("heading", { name: "No matches found" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Show all missionaries" }).focus();
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(page.locator("article").first()).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: /missionar/ }),
  ).toHaveText(/\d+ missionaries/);
});

test("a recipient can preview a sample signature without a claim of execution or delivery", async ({
  page,
}) => {
  await page.goto("/sign/example");
  await expect(
    page.getByRole("heading", { name: "Document signing preview" }),
  ).toBeVisible();
  const preview = page.getByRole("button", { name: "Preview signature" });
  await preview.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Preview a sample signature",
  });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Apply sample signature" }).click();
  await expect(
    page.getByRole("heading", { name: "Preview complete" }),
  ).toBeFocused();
  await expect(page.getByText(/no document was signed or sent/i)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Download signed copy/i }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Return home" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("a missing public page leads back to the missionary directory", async ({
  page,
}) => {
  await page.goto("/missing-public-page-fixture");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  const directory = main.getByRole("link", { name: "Missionary directory" });
  await directory.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Missionary directory" }),
  ).toBeVisible();
});

test("the map heading and directory link stay above the footer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/where-we-work");
  const main = page.getByRole("main");
  const heading = main.getByRole("heading", { name: "Where we work" });
  await expect(heading).toBeVisible();
  const map = await main.boundingBox();
  const footer = await page.getByRole("contentinfo").boundingBox();
  expect(map!.height).toBeGreaterThan(0);
  expect(footer!.y).toBeGreaterThanOrEqual(map!.y + map!.height - 1);
  await main.getByRole("link", { name: "Missionary directory" }).click();
  await expect(
    page.getByRole("heading", { name: "Missionary directory" }),
  ).toBeVisible();
});
