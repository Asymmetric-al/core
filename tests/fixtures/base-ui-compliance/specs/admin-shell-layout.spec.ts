import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";

test("the shell mounts the Shift+? help and no Eve assistant (D-18, AL-2910 under ADR-0241: Eve is for platform operators only, so Mission Control's shell mounts no panel and the panel itself is deleted with its cases)", async ({
  page,
}) => {
  await page.goto("/admin-shell.html");
  await expect(
    page.getByRole("button", { name: "Open Eve assistant" }),
  ).toHaveCount(0);
  await page.keyboard.press("Shift+?");
  await expect(
    page.getByRole("dialog", { name: "Keyboard shortcuts" }),
  ).toBeVisible();
});

test("long audit targets stay inside the card on a narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin-shell.html?surface=audit");
  const audit = page.locator("#eve-audit");
  await audit.locator("summary").click();
  const target = audit.getByText(`https://example.test/${"a".repeat(200)}`);
  await expect(target).toBeVisible();
  expect(
    await target.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const auditCard = element.closest("#eve-audit");

      if (!auditCard) {
        throw new Error("Missing audit card");
      }

      const card = auditCard.getBoundingClientRect();

      return [...range.getClientRects()].every(
        (rect) => rect.left >= card.left && rect.right <= card.right,
      );
    }),
  ).toBe(true);
});

test("quick actions keep a full-width row of independent click targets", async ({
  page,
}) => {
  await page.goto("/admin-shell.html?surface=tile");

  // The shortcuts take their own labelled row below the tile text.
  const row = page.getByRole("group", {
    name: "Fixture workspace shortcuts",
    exact: true,
  });

  const first = row.getByRole("link", { name: "First action", exact: true });
  const second = row.getByRole("link", { name: "Second action", exact: true });
  const rowBox = await row.boundingBox();
  assert.ok(rowBox);

  const purposeBox = await page
    .getByText("Exercise independent action targets", { exact: true })
    .boundingBox();

  assert.ok(purposeBox);

  const firstBox = await first.boundingBox();
  assert.ok(firstBox);
  const secondBox = await second.boundingBox();
  assert.ok(secondBox);
  expect(rowBox.width).toBeGreaterThan(250);
  expect(rowBox.y).toBeGreaterThanOrEqual(purposeBox.y + purposeBox.height);

  for (const box of [firstBox, secondBox]) {
    expect(box.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  }

  // Neither target overlaps the other, so each edge belongs to one action.
  expect(
    firstBox.x + firstBox.width <= secondBox.x ||
      secondBox.y >= firstBox.y + firstBox.height,
  ).toBe(true);
  await first.click({
    position: { x: firstBox.width - 4, y: firstBox.height / 2 },
  });
  await expect(page).toHaveURL(/#first$/);
  await second.click({ position: { x: 4, y: secondBox.height / 2 } });
  await expect(page).toHaveURL(/#second$/);
});

test("standalone Studio shell fills a short viewport (D-18: WP6 part 2b removes the Missionaries hub; the starter gallery stands in)", async ({
  page,
}) => {
  await page.goto("/admin-shell.html?surface=studio");
  const shell = page.getByTestId("web-studio-native-shell");
  await expect(
    shell.getByRole("heading", { name: "Template gallery", exact: true }),
  ).toBeVisible();
  const box = await shell.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box && viewport);
  expect(box.height).toBeGreaterThanOrEqual(viewport.height);
});
