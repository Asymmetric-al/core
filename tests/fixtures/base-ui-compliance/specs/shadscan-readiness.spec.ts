import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "./test";

test("shared names, field relationships, pending feedback and Base UI cropper labels work", async ({
  page,
}) => {
  const region = page.getByRole("region", {
    name: "Shadscan accessibility contracts",
  });

  await region
    .getByRole("textbox", { name: "Search", exact: true })
    .fill("Conrad");
  const field = region.getByRole("textbox", { name: "Fixture first name" });
  await field.fill("invalid");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(region.getByRole("alert")).toHaveText(
    "Choose a valid first name",
  );
  await field.fill("Conrad");
  await region.getByRole("button", { name: "Demo Access" }).click();
  await expect(region.getByRole("alert")).toHaveText("Demo access unavailable");
  await region.getByRole("button", { name: "Fail fixture chart" }).click();
  await expect(
    region.getByRole("alert").filter({ hasText: "Giving data unavailable" }),
  ).toBeVisible();
  const archive = page.getByRole("button", { name: "Archive selected" });
  await archive.focus();
  await page.keyboard.press("Enter");
  await expect(
    region.getByRole("status", { name: "Archived rows" }),
  ).toHaveText("1");
  expect(
    (
      await new AxeBuilder({ page })
        .include('[aria-label="Shadscan accessibility contracts"]')
        .withTags(["wcag2a", "wcag2aa"])
        .analyze()
    ).violations,
  ).toEqual([]);

  await region.getByRole("button", { name: "Open fixture comments" }).click();
  const comments = page.getByRole("dialog", { name: "Comments" });
  await comments.getByRole("textbox", { name: "Comment text" }).fill("Thanks");
  await comments.getByRole("button", { name: "Send comment" }).click();
  await expect(comments.getByRole("status")).toHaveText("Sending comment…");
  await expect(
    comments.getByRole("button", { name: "Send comment" }),
  ).toBeDisabled();
  await page.evaluate(() =>
    document.dispatchEvent(new Event("fixture-comment-accept")),
  );
  await expect(comments.getByRole("status")).toHaveText("");
  await page.keyboard.press("Escape");
  await expect(comments).toBeHidden();
  await region.getByRole("button", { name: "Open labeled cropper" }).click();
  const cropper = page.getByRole("dialog");
  const zoom = cropper.getByRole("slider", { name: "Zoom" });
  const rotation = cropper.getByRole("slider", { name: "Rotation" });
  await zoom.focus();
  await page.keyboard.press("ArrowRight");
  await expect(zoom).toHaveAttribute("aria-valuenow", "1.1");
  await rotation.focus();
  await page.keyboard.press("ArrowRight");
  await expect(rotation).toHaveAttribute("aria-valuenow", "1");
  expect(
    (
      await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .withTags(["wcag2a", "wcag2aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(cropper).toBeHidden();
});

test("mobile public navigation traps focus, dismisses on Escape and restores its trigger", async ({
  page,
}, testInfo) => {
  test.skip(
    (testInfo.project.use.viewport?.width ?? 1280) >= 768,
    "Mobile navigation is hidden at desktop widths",
  );
  await page.getByRole("button", { name: "Show public navigation" }).click();
  const trigger = page.getByRole("button", { name: "Open menu", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Main navigation" });
  await expect(dialog).toBeVisible();

  const workers = dialog.getByRole("link", { name: "Workers", exact: true });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(workers).toBeFocused();

  for (const next of [close, workers, close, workers, close]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }

  expect(
    (
      await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .withTags(["wcag2a", "wcag2aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.locator("#mobile-menu")).toHaveCount(0);
});

test("modal mutation toast escapes the app isolation layer and stays above the backdrop", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Open modal toast" }).click();
  const dialog = page.getByRole("dialog", { name: "Fixture toast layer" });
  await dialog.getByRole("button", { name: "Save in modal" }).click();

  const toast = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Saved in modal" });

  await expect(toast).toBeVisible();
  await expect(page.locator(".app-root [data-sonner-toaster]")).toHaveCount(0);
  await expect
    .poll(() =>
      toast.evaluate((element) => {
        const box = element.getBoundingClientRect();

        const painted = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );

        return painted?.closest("[data-sonner-toast]") === element;
      }),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
